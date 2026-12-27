// Automation as Live stores it: a list of events. A curve belongs to the event that starts
// the segment. A jump is two events at one time: the old value, then the new one.

/** @typedef {[number,number,number,number]} Curve x1, y1, x2, y2 inside a unit box */
/** @typedef {{time:number, value:number, curve?:Curve}} Event no `curve` means a straight line */

const EPS = 1e-9;
const SLOW_START = (t) => [0.25 + 0.75 * t, 0.25 - 0.25 * t, 0.75 + 0.25 * t, 0.75 - 0.75 * t];
const FAST_START = (t) => [0.25 - 0.25 * t, 0.25 + 0.75 * t, 0.75 - 0.75 * t, 0.75 + 0.25 * t];
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** Producer Pal's `~N` as Live's curve. Positive is above the straight line. */
export function bendToCurve(bend, rising) {
  const shape = bend > 0 !== rising ? SLOW_START : FAST_START;
  return /** @type {Curve} */ (shape(Math.abs(bend)).map(round6));
}

const bezier = (a, b, u) => 3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u ** 2 * b + u ** 3;

/** The curve parameter at which the curve has covered `x` of the segment's time. */
function solve(curve, x) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (bezier(curve[0], curve[2], mid) < x) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Exact at both ends, so a value never drifts when a segment is read at one of its events. */
function curveAt(curve, x) {
  if (x < EPS) return 0;
  if (x > 1 - EPS) return 1;
  return curve ? bezier(curve[1], curve[3], solve(curve, x)) : x;
}

/**
 * The value at a time. At a jump, the value after it, or before it when `before` is true.
 * @param {Event[]} events @param {number} t @param {boolean} [before]
 */
export function eventValue(events, t, before = false) {
  if (events.length === 0) return undefined;
  const after = events.findIndex((e) => (before ? e.time >= t - EPS : e.time > t + EPS));
  if (after === 0) return events[0].value;
  if (after < 0) return events.at(-1).value;
  const [a, b] = [events[after - 1], events[after]];
  return a.value + (b.value - a.value) * curveAt(a.curve, (t - a.time) / (b.time - a.time));
}

/** Cut the segment a..b at time t: the curves of the two halves (none for a straight line). */
function splitCurve(a, b, t) {
  if (!a.curve) return [undefined, undefined];
  const [x1, y1, x2, y2] = a.curve;
  const u = solve(a.curve, (t - a.time) / (b.time - a.time));
  const mix = (p, q) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
  const [p0, p1, p2, p3] = [[0, 0], [x1, y1], [x2, y2], [1, 1]];
  const [q0, q1, q2] = [mix(p0, p1), mix(p1, p2), mix(p2, p3)];
  const [r0, r1] = [mix(q0, q1), mix(q1, q2)];
  const s = mix(r0, r1);
  const box = (from, to, c1, c2) => {
    const w = to[0] - from[0];
    const h = to[1] - from[1];
    if (w < EPS || h < EPS) return undefined;
    return /** @type {Curve} */ ([(c1[0] - from[0]) / w, (c1[1] - from[1]) / h, (c2[0] - from[0]) / w, (c2[1] - from[1]) / h]);
  };
  return [box(p0, s, q0, r0), box(s, p3, r1, q2)];
}

const event = (time, value, curve) => (curve ? { time, value, curve } : { time, value });

/** Everything up to `t`, ending on an event at t that has the value just before t. */
export function cutBefore(events, t) {
  const kept = events.filter((e) => e.time < t - EPS).map((e) => ({ ...e }));
  const next = events[kept.length];
  const value = eventValue(events, t, true);
  if (kept.length === 0) return [event(t, value)];
  if (next) {
    const last = kept.at(-1);
    const curve = next.time > t + EPS ? splitCurve(last, next, t)[0] : last.curve;
    kept[kept.length - 1] = event(last.time, last.value, curve);
  }
  return [...kept, event(t, value)];
}

/** Everything from `t` on, starting on an event at t that has the value just after t. */
export function cutAfter(events, t) {
  const from = events.findIndex((e) => e.time > t + EPS);
  if (from < 0) return [event(t, eventValue(events, t))];
  const rest = events.slice(from).map((e) => ({ ...e }));
  const before = events[from - 1];
  if (!before) return [event(t, rest[0].value), ...rest];
  const curve = before.time < t - EPS ? splitCurve(before, rest[0], t)[1] : before.curve;
  return [event(t, eventValue(events, t), curve), ...rest];
}

/** Join lists that meet at one time, dropping an event that repeats the one before it. */
function join(...lists) {
  const out = [];
  for (const e of lists.flat()) {
    const last = out.at(-1);
    if (last && Math.abs(last.time - e.time) < EPS && Math.abs(last.value - e.value) < 1e-12) {
      if (e.curve) last.curve = e.curve;
      continue;
    }
    out.push({ ...e });
  }
  return out;
}

/**
 * What Live does when a clip that carries an envelope lands in the arrangement: the lane takes the
 * envelope over the clip's span only, and keeps its old values before and after it.
 * @param {Event[]|undefined} lane @param {Event[]} envelope from the clip's start
 * @param {number} start @param {number} end @param {number} resting value where there is no lane yet
 */
export function stamp(lane, envelope, start, end, resting) {
  const length = end - start;
  const inside = cutBefore(cutAfter(envelope, 0), length).map((e) => ({ ...e, time: e.time + start }));
  const old = lane?.length ? lane : [{ time: 0, value: resting }];
  const before = start > EPS ? cutBefore(old, start) : [];
  return join(before, inside, cutAfter(old, end));
}

/** @param {import('./text.mjs').NotationPoint[]} points @returns {Event[]} */
export function eventsFromNotation(points) {
  const out = [];
  points.forEach((p, i) => {
    const next = points[i + 1];
    const bent = next?.curve != null && !next.jump && next.value !== p.value;
    const added = event(p.time, p.value, bent ? bendToCurve(next.curve, next.value > p.value) : undefined);
    out.push(p.jump && i > 0 ? [event(p.time, points[i - 1].value), added] : [added]);
  });
  return join(...out);
}

/** The `~N` that comes closest to a curve: exact for a curve written with one, near for a cut one. */
export function curveToBend(curve, rising) {
  if (!curve || curve.every((c) => c === 0.5)) return 0;
  let best = { bend: 0, error: curve.reduce((sum, c) => sum + (c - 0.5) ** 2, 0) };
  for (let i = -100; i <= 100; i++) {
    if (i === 0) continue;
    const error = bendToCurve(i / 100, rising).reduce((sum, c, k) => sum + (c - curve[k]) ** 2, 0);
    if (error < best.error) best = { bend: i / 100, error };
  }
  return best.bend;
}

/**
 * Events as Curve's points (see CONTRACT.md), with values from 0 to 1.
 * @param {Event[]} events @param {{min:number, max:number}} range
 */
export function eventsToPoints(events, { min, max }) {
  const v = (raw) => Math.min(1, Math.max(0, (raw - min) / (max - min || 1)));
  const at = (i, j) => Math.abs(events[i].time - events[j].time) < EPS;
  const points = [];
  events.forEach((e, i) => {
    const previous = events[i - 1];
    if (!previous) return points.push({ t: e.time, v: v(e.value), join: 'line' });
    // The first event of a jump only repeats the held value, so the point after it says 'hold'.
    const holds = events[i + 1] && at(i, i + 1) && !at(i - 1, i) && previous.value === e.value;
    if (holds) return undefined;
    if (at(i - 1, i)) return points.push({ t: e.time, v: v(e.value), join: 'hold' });
    const bend = previous.value === e.value ? 0 : curveToBend(previous.curve, e.value > previous.value);
    return points.push({ t: e.time, v: v(e.value), ...(bend ? { join: 'bend', bend } : { join: 'line' }) });
  });
  return points;
}
