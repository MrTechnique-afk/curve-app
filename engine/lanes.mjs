// Lanes: one automated parameter each. Every function returns new objects and leaves its inputs alone.
import { rng } from './random.mjs';
import { METHODS, defaultRecipe, generate } from './generators.mjs';
import { slice, simplify, valueAt, valueBefore } from './curve.mjs';

/** @typedef {{t:number, v:number, join:'line'|'hold'|'bend', bend?:number}} Point */
/** @typedef {{t0:number, t1:number, a:number, b:number, join:'line'|'hold'|'bend', bend?:number}} Segment */
/** @typedef {{start:number, end:number}} Range */

export const MAX_POINTS = 1000;
const SAME_TIME = 1e-6;
const SAME_VALUE = 1e-9;
/** Smallest distance in beats between two points placed by hand. */
const MIN_GAP = 0.001;

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const clamp01 = (x) => clamp(x, 0, 1);
const seedInt = (seed) => ((Math.round(Number(seed) || 0) % 1000000) + 1000000) % 1000000;

/** Length of a bar in beats (quarter notes). */
export const barLength = (meter) => (meter.num * 4) / meter.den;

/** Number of steps between the lowest and highest value of a stepped parameter; 0 for a smooth one. */
export const stepCount = (target) => (target.quantized ? Math.max(1, Math.round(target.max - target.min)) : 0);

const snap = (v, steps) => (steps ? Math.round(clamp01(v) * steps) / steps : clamp01(v));

// --- Creating and generating ---

/**
 * @param {object} target
 * @param {object} session
 * @param {object} [recipeOverrides]
 */
export function makeLane(target, session, recipeOverrides = {}) {
  const id = nextLaneId(session.lanes);
  const seed = recipeOverrides.seed ?? rng(0).fork(`${target.key} ${id}`).int(0, 999999);
  const lane = {
    id,
    target: { ...target },
    recipe: defaultRecipe({ ...recipeOverrides, seed: seedInt(seed) }),
    points: flatPoints(target, session.lengthBeats),
    on: true,
    locked: false,
    lockedRanges: [],
    tolerance: 0.01,
  };
  return regenerate(lane, session);
}

/** Works the points out again from the recipe. Locked lanes, locked bars and drawn lanes keep their points. */
export function regenerate(lane, session) {
  if (lane.locked) return lane;
  const { part } = lane;
  // A rise covers the chosen bars, not a part of a rise over the whole lane.
  const fresh = part && fillsLength(lane)
    ? generatePoints(lane, { ...session, lengthBeats: part.end - part.start })?.map((p) => ({ ...p, t: p.t + part.start }))
    : generatePoints(lane, session);
  if (!fresh) return lane;
  if (part?.start > 0 && lane.recipe.method === 'build') riseFrom(fresh, valueBefore(lane.points, part.start), lane);
  return { ...lane, points: keepLocked(lane, fresh, session) };
}

/** Makes a build start at the present value instead of the bottom of the range, unless that is near the top already. */
function riseFrom(points, value, { recipe: { lo, hi }, target }) {
  if (value <= lo || value > lo + 0.9 * (hi - lo)) return;
  const steps = stepCount(target);
  const first = points[0].v;
  if (first >= hi) return;
  for (const p of points) p.v = snap(clamp(value + ((p.v - first) / (hi - first)) * (hi - value), lo, hi), steps);
}

/**
 * New seed, new points. Locked lanes, fully locked lanes and drawn lanes are returned as they are.
 * With `movement`, a lane made with “Together”, “Glide loop” or “Waves” also gets that shared movement. Without, it keeps the one it has.
 */
export function reroll(lane, session, seed = rng(lane.recipe.seed).int(0, 999999), { movement = lane.recipe.movement } = {}) {
  if (!canReroll(lane, session)) return lane;
  return regenerate({ ...lane, recipe: { ...lane.recipe, seed: seedInt(seed), movement } }, session);
}

const fillsLength = ({ recipe }) => Boolean(METHODS.find((m) => m.id === recipe.method)?.fillsLength);

/** False when a reroll would leave the lane as it is. */
export function canReroll(lane, session) {
  return !lane.locked && lane.recipe.method !== 'drawn' && !isFullyLocked(lane, session);
}

function isFullyLocked(lane, session) {
  const [first] = normaliseRanges(lane.lockedRanges, session.lengthBeats);
  return Boolean(first) && first.start === 0 && first.end === session.lengthBeats;
}

function generatePoints(lane, { lengthBeats, meter }) {
  const steps = stepCount(lane.target);
  const points = generate(lane.recipe, {
    lengthBeats,
    meter,
    quantized: steps > 0,
    valueCount: steps ? steps + 1 : 0,
    tolerance: lane.tolerance,
  });
  // If no step lies in the range, the generator returns a level between two steps.
  return points && steps ? points.map((p) => ({ ...p, v: snap(p.v, steps) })) : points;
}

/** A level line at the parameter's current value. */
function flatPoints(target, lengthBeats) {
  const v = snap((target.value - target.min) / (target.max - target.min) || 0, stepCount(target));
  return [
    { t: 0, v, join: 'line' },
    { t: lengthBeats, v, join: target.quantized ? 'hold' : 'line' },
  ];
}

function nextLaneId(lanes) {
  const numbers = lanes.map((lane) => Number(/^lane-(\d{1,9})$/.exec(lane.id)?.[1] ?? 0));
  return `lane-${Math.max(0, ...numbers) + 1}`;
}

// --- Locked bars ---

/**
 * Limits ranges to the lane, drops empty ones, sorts them, and joins those that overlap or touch.
 * @param {Range[]} ranges
 * @param {number} lengthBeats
 * @returns {Range[]}
 */
export function normaliseRanges(ranges, lengthBeats) {
  const snapEdge = (x) => (x < SAME_TIME ? 0 : x > lengthBeats - SAME_TIME ? lengthBeats : x);
  const usable = (ranges ?? [])
    .filter((r) => r && !Number.isNaN(Number(r.start)) && !Number.isNaN(Number(r.end)))
    .map((r) => ({ start: snapEdge(Number(r.start)), end: snapEdge(Number(r.end)) }))
    .filter((r) => r.end - r.start > SAME_TIME)
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of usable) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + SAME_TIME) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

/** Locks a range of beats. */
export function lockRange(lane, start, end, session) {
  return { ...lane, lockedRanges: normaliseRanges([...lane.lockedRanges, { start, end }], session.lengthBeats) };
}

/** Unlocks a range of beats, leaving what is locked on either side of it. */
export function unlockRange(lane, start, end, session) {
  const left = lane.lockedRanges.map((r) => ({ start: r.start, end: Math.min(r.end, start) }));
  const right = lane.lockedRanges.map((r) => ({ start: Math.max(r.start, end), end: r.end }));
  return { ...lane, lockedRanges: normaliseRanges([...left, ...right], session.lengthBeats) };
}

/**
 * `fresh` outside the lane's locked bars, the lane's present points inside them.
 * While only some bars are changed, `lane.part` has them as `{start, end, cuts}`. Where the line jumped at their
 * edges it still jumps there, and a shape that covers these bars starts and ends at its own values.
 */
export function keepLocked(lane, fresh, session) {
  const ranges = normaliseRanges(lane.lockedRanges, session.lengthBeats);
  const cuts = !lane.part ? [] : fillsLength(lane) ? [lane.part.start, lane.part.end] : lane.part.cuts;
  return ranges.length ? compose(lane.points, fresh, ranges, { ...lane.recipe, cuts }, session) : fresh;
}

/** Combines the two sets of points, using fewer unlocked points if the total would pass the limit. */
function compose(kept, fresh, ranges, limits, session) {
  let points = composeOnce(kept, fresh, ranges, limits, session);
  for (const tolerance of [0.01, 0.02, 0.05, 0.1, 0.2]) {
    if (points.length <= MAX_POINTS) return points;
    points = composeOnce(kept, simplify(fresh, { tolerance }), ranges, limits, session);
  }
  if (points.length <= MAX_POINTS) return points;
  const level = [fresh[0], { t: session.lengthBeats, v: fresh[0].v, join: 'hold' }];
  return composeOnce(kept, level, ranges, limits, session);
}

function composeOnce(kept, fresh, ranges, limits, { lengthBeats, meter }) {
  const pieces = [];
  let from = 0;
  for (const { start, end } of ranges) {
    if (start > from) pieces.push({ locked: false, segments: cutSegments(fresh, from, start) });
    pieces.push({ locked: true, segments: cutSegments(kept, start, end) });
    from = end;
  }
  if (from < lengthBeats) pieces.push({ locked: false, segments: cutSegments(fresh, from, lengthBeats) });

  pieces.forEach((piece, i) => {
    if (piece.locked) return;
    const isCut = (t) => limits.cuts?.some((cut) => Math.abs(cut - t) < SAME_TIME);
    const before = isCut(piece.segments[0].t0) ? undefined : pieces[i - 1]?.segments.at(-1).b;
    const after = isCut(piece.segments.at(-1).t1) ? undefined : pieces[i + 1]?.segments[0].a;
    piece.segments = joinToLocked(piece.segments, before, after, limits, barLength(meter));
  });
  const lastSource = pieces.at(-1).locked ? kept : fresh;
  const segments = pieces.flatMap((piece) => piece.segments);
  const lastPoint = lastSource.at(-1);
  const tail = Math.abs(lastPoint.t - lengthBeats) < SAME_TIME && lastPoint.join === 'hold' ? lastPoint.v : segments.at(-1).b;
  return fromSegments(segments, tail);
}

/**
 * Moves the ends of an unlocked ramp towards the locked values next to it, so a smooth lane does not jump
 * at the lock edge. The change fades out over at most a bar. Held steps are left alone, and nothing
 * is moved out of the lane's range: if the locked value is outside the range, a smaller jump remains.
 */
function joinToLocked(segments, before, after, { lo, hi }, bar) {
  const first = segments[0];
  const last = segments.at(-1);
  const reach = Math.min(bar, (last.t1 - first.t0) / 2);
  const startShift = before === undefined || first.join === 'hold' ? 0 : clamp(before, lo, hi) - first.a;
  const endShift = after === undefined || last.join === 'hold' ? 0 : clamp(after, lo, hi) - last.b;
  const shifted = (v, t) => {
    const nearStart = Math.max(0, 1 - (t - first.t0) / reach);
    const nearEnd = Math.max(0, 1 - (last.t1 - t) / reach);
    // A value drawn outside the range may stay there. Steps are not shifted, so they stay whole steps.
    return clamp(v + startShift * nearStart + endShift * nearEnd, Math.min(lo, v), Math.max(hi, v));
  };
  return segments.map((s) => {
    const a = shifted(s.a, s.t0);
    if (s.join === 'hold') return { ...s, a, b: a };
    const b = shifted(s.b, s.t1);
    return Math.abs(a - b) < SAME_VALUE ? { t0: s.t0, t1: s.t1, a, b, join: 'line' } : { ...s, a, b };
  });
}

// --- Segments: the stretch between two points, easier to cut and join than points ---

/** @param {Point[]} points @returns {Segment[]} */
function toSegments(points) {
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1];
    const q = points[i];
    if (q.t <= p.t) continue;
    const segment = { t0: p.t, t1: q.t, a: p.v, b: q.join === 'hold' ? p.v : q.v, join: q.join };
    if (q.join === 'bend') segment.bend = q.bend;
    segments.push(segment);
  }
  return segments;
}

/** @param {Segment[]} segments @param {number} tail value after the last segment @returns {Point[]} */
function fromSegments(segments, tail) {
  const points = [{ t: segments[0].t0, v: segments[0].a, join: 'line' }];
  segments.forEach((s, i) => {
    const next = segments[i + 1]?.a ?? tail;
    if (s.join === 'hold') {
      points.push({ t: s.t1, v: next, join: 'hold' });
      return;
    }
    points.push({ t: s.t1, v: s.b, join: s.join, ...(s.join === 'bend' ? { bend: s.bend } : {}) });
    if (Math.abs(next - s.b) > SAME_VALUE) points.push({ t: s.t1, v: next, join: 'hold' });
  });
  return points;
}

/** The segments between two times, at their original times. Only a bend that is cut through is refitted. */
function cutSegments(points, start, end) {
  const result = [];
  for (const s of toSegments(points)) {
    if (s.t1 <= start + SAME_TIME || s.t0 >= end - SAME_TIME) continue;
    const from = s.t0 < start - SAME_TIME ? start : s.t0;
    const to = s.t1 > end + SAME_TIME ? end : s.t1;
    result.push(...(from === s.t0 && to === s.t1 ? [s] : cutSegment(s, from, to)));
  }
  const last = result.at(-1);
  if (!last || last.t1 < end - SAME_TIME) {
    const v = points.at(-1).v;
    result.push({ t0: last?.t1 ?? start, t1: end, a: v, b: v, join: 'hold' });
  }
  result[0] = { ...result[0], t0: start };
  result[result.length - 1] = { ...result.at(-1), t1: end };
  return result;
}

function cutSegment(s, from, to) {
  if (s.join !== 'bend') {
    const at = (t) => s.a + ((s.b - s.a) * (t - s.t0)) / (s.t1 - s.t0);
    return [{ ...s, t0: from, t1: to, a: from === s.t0 ? s.a : at(from), b: to === s.t1 ? s.b : at(to) }];
  }
  const alone = [{ t: 0, v: s.a, join: 'line' }, { t: s.t1 - s.t0, v: s.b, join: 'bend', bend: s.bend }];
  const parts = toSegments(slice(alone, from - s.t0, to - s.t0));
  return parts.map((p, i) => ({
    ...p,
    t0: p.t0 + from,
    t1: i === parts.length - 1 ? to : p.t1 + from,
  }));
}

// --- Vary ---

/**
 * A related version: turning points stay where they are and highs stay high, but the levels, bends and
 * steps change. Amount 0 changes nothing. Locked bars stay the same.
 * @param {object} lane
 * @param {object} session
 * @param {{amount?:number, seed?:number}} [options]
 */
export function vary(lane, session, { amount = 0.3, seed = 0 } = {}) {
  const size = clamp01(Number(amount) || 0);
  if (size === 0 || lane.locked || isFullyLocked(lane, session)) return lane;
  const { repeatBeats } = lane.recipe;
  const source = rng(seedInt(seed));
  // Bars that repeat get the same changes each time round.
  const random = (kind, t) => {
    const place = repeatBeats > 0 ? t % repeatBeats : t;
    return source.fork(`${kind} ${Math.round(place * 1000)}`).next();
  };
  const points = lane.target.quantized
    ? varySteps(lane, size, random)
    : varyLevels(lane.points, size, random, lane.recipe);
  return { ...lane, points: keepLocked(lane, points, session) };
}

function varyLevels(points, amount, random, { lo, hi }) {
  const values = points.map((p) => p.v);
  const span = Math.max(...values) - Math.min(...values);
  if (span < SAME_TIME) return points;
  const pivots = turningPoints(values, span * 0.1);
  const rest = restingLevel(points, pivots);
  const bounded = (v, i) => clamp(v, Math.min(lo, values[i]), Math.max(hi, values[i]));

  const moved = pivots.map((index, k) => {
    const v = values[index];
    if (rest !== null && Math.abs(v - rest) < SAME_TIME) return v;
    const heights = [pivots[k - 1], pivots[k + 1]].filter((n) => n !== undefined).map((n) => Math.abs(values[n] - v));
    // Less than half the distance to each neighbour, so a high point stays above the low ones beside it.
    const limit = 0.45 * Math.min(...heights);
    const kind = `level${points[index].join === 'hold' ? ' jump' : ''}`;
    const r = random(kind, points[index].t) * 2 - 1;
    const wanted = Math.min(limit, amount * 0.4 * span * (0.4 + 0.6 * Math.abs(r)));
    const up = Math.max(0, hi - v);
    const down = Math.max(0, v - lo);
    const goUp = (r >= 0 ? up : down) >= wanted ? r >= 0 : up > down;
    return goUp ? v + Math.min(wanted, up) : v - Math.min(wanted, down);
  });

  const result = [...values];
  for (let k = 1; k < pivots.length; k++) {
    const [from, to] = [pivots[k - 1], pivots[k]];
    const height = values[to] - values[from];
    for (let i = from; i <= to; i++) {
      // Stretching values rather than sliding them keeps the tops and bottoms of smooth curves level.
      const share = Math.abs(height) < SAME_VALUE ? 0 : (values[i] - values[from]) / height;
      result[i] = bounded(moved[k - 1] + share * (moved[k] - moved[k - 1]), i);
    }
  }
  const isPivot = new Set(pivots);
  return points.map((p, i) => {
    const point = { ...p, v: result[i] };
    // Bends that make up part of a longer smooth curve are kept, or corners would appear.
    if (p.join === 'bend' && isPivot.has(i) && isPivot.has(i - 1)) {
      const size = clamp(Math.abs(p.bend) + amount * 0.3 * (random('bend', p.t) * 2 - 1), 0.01, 1);
      point.bend = Math.round(Math.sign(p.bend) * size * 100) / 100;
    }
    return point;
  });
}

/** Indexes of the first and last value and of every high and low that stands out by at least `threshold`. */
function turningPoints(values, threshold) {
  const found = [0];
  let direction = 0;
  let high = 0;
  let low = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] > values[high]) high = i;
    if (values[i] < values[low]) low = i;
    if (direction >= 0 && values[high] - values[i] >= threshold) {
      if (high !== found.at(-1)) found.push(high);
      direction = -1;
      low = i;
    } else if (direction <= 0 && values[i] - values[low] >= threshold) {
      if (low !== found.at(-1)) found.push(low);
      direction = 1;
      high = i;
    }
  }
  const lastExtreme = direction > 0 ? high : low;
  if (direction !== 0 && lastExtreme > found.at(-1)) found.push(lastExtreme);
  if (found.at(-1) !== values.length - 1) found.push(values.length - 1);
  return found;
}

/** The level a pulsing lane returns to (a gate's closed level, for example), or null. It is kept by `vary`. */
function restingLevel(points, pivots) {
  const time = new Map();
  for (const s of toSegments(points)) {
    if (Math.abs(s.a - s.b) < SAME_VALUE) {
      const level = Math.round(s.a / SAME_TIME);
      time.set(level, (time.get(level) ?? 0) + s.t1 - s.t0);
    }
  }
  const visits = (level) => pivots.filter((i) => Math.round(points[i].v / SAME_TIME) === level).length;
  const levels = [...time].filter(([level, beats]) => beats > points.at(-1).t * 0.2 && visits(level) >= 3);
  levels.sort((a, b) => (Math.abs(b[1] - a[1]) > SAME_TIME ? b[1] - a[1] : a[0] - b[0]));
  return levels.length ? levels[0][0] * SAME_TIME : null;
}

function varySteps(lane, amount, random) {
  const steps = stepCount(lane.target);
  const { points, recipe } = lane;
  const runs = [];
  for (const s of toSegments(points)) {
    const step = Math.round(s.a * steps);
    if (runs.at(-1)?.step !== step) runs.push({ t: s.t0, step });
  }
  if (runs.length < 2) return points;
  const allowed = [];
  for (let step = 0; step <= steps; step++) {
    const inRange = step / steps >= recipe.lo - SAME_TIME && step / steps <= recipe.hi + SAME_TIME;
    if (inRange && (!recipe.weights || recipe.weights[step] > 0)) allowed.push(step);
  }

  const end = points.at(-1).t;
  const order = runs.map((run, i) => ({ i, draw: random('change', run.t) })).sort((a, b) => a.draw - b.draw || a.i - b.i);
  let changed = 0;
  for (const { i, draw } of order) {
    // At least one step changes, so a small amount on a sparse lane still does something.
    if (draw >= amount * 0.6 && changed > 0) break;
    if (changeRun(runs, i, { allowed, amount, end, grid: recipe.grid, random })) changed++;
  }
  const segments = runs.map((run, i) => {
    const v = run.step / steps;
    return { t0: run.t, t1: runs[i + 1]?.t ?? end, a: v, b: v, join: 'hold' };
  });
  return fromSegments(segments, segments.at(-1).b);
}

/** Gives one step another value, or moves it by a grid step when there is no other value to use. */
function changeRun(runs, i, { allowed, amount, end, grid, random }) {
  const run = runs[i];
  const taken = [run.step, runs[i - 1]?.step, runs[i + 1]?.step];
  const choices = allowed
    .filter((step) => !taken.includes(step))
    .sort((a, b) => Math.abs(a - run.step) - Math.abs(b - run.step) || a - b);
  if (choices.length) {
    const reach = Math.min(choices.length, 1 + Math.ceil((amount * choices.length) / 2));
    run.step = choices[Math.min(reach - 1, Math.floor(random('value', run.t) * reach))];
    return true;
  }
  if (i === 0) return false;
  const later = random('move', run.t) < 0.5;
  for (const t of later ? [run.t + grid, run.t - grid] : [run.t - grid, run.t + grid]) {
    if (t > runs[i - 1].t + MIN_GAP && t < (runs[i + 1]?.t ?? end) - MIN_GAP) {
      run.t = t;
      return true;
    }
  }
  return false;
}

// --- Editing by hand ---
// These accept a list of points and return a list, or accept a lane and return a lane.

const editor = (edit) => (subject, ...args) =>
  Array.isArray(subject) ? edit(subject, ...args) : setPoints(subject, edit(subject.points, ...args));

/**
 * Replaces a lane's points with ones made by hand. The method becomes 'drawn', so a reroll leaves them alone.
 * Points are sorted, limited to 0..1, and carried to both ends of the lane.
 */
export function setPoints(lane, points) {
  const lengthBeats = lane.points.at(-1).t;
  return {
    ...lane,
    recipe: { ...lane.recipe, method: 'drawn' },
    points: tidyPoints(points, lengthBeats, stepCount(lane.target), lane.recipe.grid) ?? lane.points,
  };
}

/** Makes any list of points follow the rules for points; null if there is nothing usable in it. */
export function tidyPoints(points, lengthBeats, steps = 0, grid = 0.25) {
  const usable = points
    .filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.v))
    .map((p, i) => ({ p: cleanPoint(p), i }))
    .sort((a, b) => a.p.t - b.p.t || a.i - b.i)
    .map(({ p }) => p);
  if (!usable.length) return null;
  const start = usable.filter((p) => p.t <= SAME_TIME).at(-1);
  const inside = usable.filter((p) => p.t > SAME_TIME && p.t <= lengthBeats + SAME_TIME);
  let result = [{ t: 0, v: (start ?? usable[0]).v, join: 'line' }];
  for (const p of inside) {
    const t = Math.abs(p.t - lengthBeats) < SAME_TIME ? lengthBeats : p.t;
    const last = result.at(-1);
    if (t - last.t >= SAME_TIME) result.push({ ...p, t });
    else if (result.at(-2)?.t === last.t || last.join === 'hold') last.v = p.v;
    else if (Math.abs(p.v - last.v) > SAME_VALUE) result.push({ t: last.t, v: p.v, join: 'hold' });
  }
  if (result.at(-1).t < lengthBeats) result.push({ t: lengthBeats, v: result.at(-1).v, join: steps ? 'hold' : 'line' });
  if (steps) result = toSteps(result, steps, grid);
  return limitPoints(result);
}

function cleanPoint(p) {
  const base = { t: Math.max(0, p.t), v: clamp01(p.v) };
  const bend = Math.round(clamp(Number(p.bend) || 0, -1, 1) * 100) / 100;
  if (p.join === 'hold') return { ...base, join: 'hold' };
  return p.join === 'bend' && bend !== 0 ? { ...base, join: 'bend', bend } : { ...base, join: 'line' };
}

function limitPoints(points) {
  let result = points;
  for (const tolerance of [0.005, 0.01, 0.02, 0.05, 0.1]) {
    if (result.length <= MAX_POINTS) return result;
    result = simplify(points, { tolerance });
  }
  if (result.length <= MAX_POINTS) return result;
  const every = (points.length - 1) / (MAX_POINTS / 2);
  const last = points.length - 1;
  return points.filter((p, i) => i === 0 || i === last || (Math.floor(i / every) !== Math.floor((i - 1) / every) && p.t > points[i - 1].t && p.t < points[last].t));
}

/** Held values only. Lines and bends are read once per grid step. */
function toSteps(points, steps, grid) {
  const allHeld = points.every((p, i) => i === 0 || p.join === 'hold');
  if (allHeld) return points.map((p) => ({ ...p, v: snap(p.v, steps) }));
  const end = points.at(-1).t;
  const step = Math.max(grid, end / (MAX_POINTS - 10));
  const result = [{ t: 0, v: snap(points[0].v, steps), join: 'line' }];
  for (let i = 1; i * step < end - SAME_TIME; i++) {
    const v = snap(valueAt(points, i * step), steps);
    if (v !== result.at(-1).v) result.push({ t: i * step, v, join: 'hold' });
  }
  return [...result, { t: end, v: result.at(-1).v, join: 'hold' }];
}

/**
 * Moves a point. It cannot pass its neighbours, and the first and last points only move up and down.
 * @param {Point[]|object} subject points or a lane
 * @param {number} index
 * @param {{t?:number, v?:number}} to
 */
export const movePoint = editor((points, index, { t, v } = {}) => {
  const point = points[index];
  if (!point) return points;
  const moved = { ...point, v: Number.isFinite(v) ? clamp01(v) : point.v };
  if (Number.isFinite(t) && index > 0 && index < points.length - 1) {
    const [earliest, latest] = timeLimits(points, index);
    moved.t = earliest <= latest ? clamp(t, earliest, latest) : point.t;
  }
  return points.map((p, i) => (i === index ? moved : p));
});

/** A jump may share the time of the ramp before it; all other neighbours are kept a small distance apart. */
function timeLimits(points, index) {
  const canShare = (i) => i > 1 && points[i].join === 'hold' && points[i - 1].join !== 'hold';
  const prev = points[index - 1];
  const next = points[index + 1];
  const sharesPrev = canShare(index) && points[index - 2].t < prev.t;
  const sharesNext = canShare(index + 1) && (points[index + 2]?.t ?? Infinity) > next.t;
  return [prev.t + (sharesPrev ? 0 : MIN_GAP), next.t - (sharesNext ? 0 : MIN_GAP)];
}

/**
 * Adds a point. Without `v` it is placed on the present line. Without `join` it continues the kind of line it is added to.
 * If there is already a point at that time, that point takes the new value.
 */
export const addPoint = editor((points, { t, v, join, bend } = {}) => {
  if (!Number.isFinite(t)) return points;
  const time = clamp(t, 0, points.at(-1).t);
  const value = clamp01(Number.isFinite(v) ? v : valueAt(points, time));
  const near = points.findLastIndex((p) => Math.abs(p.t - time) < MIN_GAP);
  if (near >= 0) return points.map((p, i) => (i === near ? { ...p, v: value } : p));
  const index = points.findIndex((p) => p.t > time);
  const next = points[index];
  const added = cleanPoint({ t: time, v: value, join: join ?? next.join, bend: bend ?? (next.bend ?? 0) / 2 });
  const after = next.join === 'bend' ? cleanPoint({ ...next, bend: next.bend / 2 }) : next;
  return [...points.slice(0, index), added, after, ...points.slice(index + 1)];
});

/** Removes a point. The first and last points cannot be removed. */
export const removePoint = editor((points, index) =>
  index > 0 && index < points.length - 1 ? points.filter((_, i) => i !== index) : points);

/** Bends the line that arrives at the point at `index`; 0 makes it straight. */
export const bendSegment = editor((points, index, bend) => {
  const point = points[index];
  if (!(index > 0) || !point || points[index - 1].t === point.t) return points;
  return points.map((p, i) => (i === index ? cleanPoint({ t: p.t, v: p.v, join: 'bend', bend }) : p));
});

// --- Whole-lane changes: locked lanes and locked bars stay the same ---

/** Turns the lane upside down within its range. Also accepts points, with `{lo, hi}`. */
export function invert(subject, options = {}) {
  if (Array.isArray(subject)) return invertPoints(subject, options.lo ?? 0, options.hi ?? 1);
  return transform(subject, (points, { lo, hi }) => invertPoints(points, lo, hi));
}

/** Plays the lane backwards. Also accepts points. */
export function reverse(subject) {
  return Array.isArray(subject) ? reversePoints(subject) : transform(subject, reversePoints);
}

/** Fits the lane into a new range and makes that the range for later rerolls. Also accepts points. */
export function scaleToRange(subject, lo, hi) {
  const [low, high] = [clamp01(Math.min(lo, hi)), clamp01(Math.max(lo, hi))];
  if (Array.isArray(subject)) return mapRange(subject, extent(subject), [low, high]);
  if (subject.locked) return subject;
  const [min, max] = extent(subject.points);
  const from = [Math.min(min, subject.recipe.lo), Math.max(max, subject.recipe.hi)];
  const lane = { ...subject, recipe: { ...subject.recipe, lo: low, hi: high } };
  return transform(lane, (points) => mapRange(points, from, [low, high]));
}

/**
 * Gives one lane the movement of another, fitted to its own range.
 * @param {object} fromLane
 * @param {object} toLane
 * @param {object} session
 * @param {{opposite?:boolean}} [options] opposite: goes down where the other goes up
 */
export function copyShape(fromLane, toLane, session, { opposite = false } = {}) {
  if (toLane.locked) return toLane;
  const [min, max] = extent(fromLane.points);
  const from = [Math.min(min, fromLane.recipe.lo), Math.max(max, fromLane.recipe.hi)];
  const { lo, hi } = toLane.recipe;
  const mapped = mapRange(fromLane.points, from, [lo, hi]);
  const wanted = opposite ? invertPoints(mapped, lo, hi) : mapped;
  const tidy = tidyPoints(wanted, session.lengthBeats, stepCount(toLane.target), toLane.recipe.grid);
  // The line brings its own repeats.
  const recipe = { ...toLane.recipe, method: 'drawn', repeatBeats: fromLane.recipe.repeatBeats ?? 0 };
  return { ...toLane, recipe, points: keepLocked(toLane, tidy, session) };
}

function transform(lane, change) {
  if (lane.locked) return lane;
  const lengthBeats = lane.points.at(-1).t;
  const steps = stepCount(lane.target);
  const changed = change(lane.points, lane.recipe).map((p) => ({ ...p, v: snap(p.v, steps) }));
  // The bar length only sets how far a ramp is adjusted beside a locked bar.
  return { ...lane, points: keepLocked(lane, changed, { lengthBeats, meter: { num: 4, den: 4 } }) };
}

function invertPoints(points, lo, hi) {
  return points.map((p) => ({ ...p, v: clamp01(lo + hi - p.v), ...(p.join === 'bend' ? { bend: -p.bend } : {}) }));
}

function reversePoints(points) {
  const end = points.at(-1).t;
  const segments = toSegments(points)
    .reverse()
    .map((s) => ({ ...s, t0: end - s.t1, t1: end - s.t0, a: s.b, b: s.a }));
  // Where a hold meets a line, the other direction can need one point more.
  return limitPoints(fromSegments(segments, segments.at(-1).b));
}

function mapRange(points, [min, max], [lo, hi]) {
  const scale = max - min < SAME_VALUE ? 0 : (hi - lo) / (max - min);
  return points.map((p) => ({ ...p, v: scale ? clamp(lo + (p.v - min) * scale, lo, hi) : clamp(p.v, lo, hi) }));
}

function extent(points) {
  const values = points.map((p) => p.v);
  return [Math.min(...values), Math.max(...values)];
}

// --- Length ---

/** Keeps the lane's points when the length changes: cuts the end off, or adds more after them. */
export function resizeLane(lane, session, lengthBeats) {
  const longer = { ...session, lengthBeats };
  const lockedRanges = normaliseRanges(lane.lockedRanges, lengthBeats);
  if (lengthBeats <= session.lengthBeats) {
    return { ...lane, lockedRanges, points: cutPoints(lane.points, lengthBeats) };
  }
  const fresh = generatePoints(lane, longer);
  if (!fresh) return { ...lane, lockedRanges, points: repeatPoints(lane.points, lengthBeats, stepCount(lane.target)) };
  // An untouched shape such as a build-up has to cover the new length, not start again after the old one.
  if (fillsLength(lane) && !lane.locked && !lockedRanges.length && isAsGenerated(lane, session)) {
    return { ...lane, points: fresh };
  }
  const kept = [{ start: 0, end: session.lengthBeats }];
  return { ...lane, lockedRanges, points: compose(lane.points, fresh, kept, lane.recipe, longer) };
}

/** True when the recipe alone reproduces the lane's points. */
export function isAsGenerated(lane, session) {
  const points = generatePoints(lane, session);
  return points !== null && JSON.stringify(points) === JSON.stringify(lane.points);
}

function cutPoints(points, lengthBeats) {
  const segments = cutSegments(points, 0, lengthBeats);
  const last = points.at(-1);
  return fromSegments(segments, Math.abs(last.t - lengthBeats) < SAME_TIME && last.join === 'hold' ? last.v : segments.at(-1).b);
}

/** Cuts the points, or repeats them from the start, to fill `lengthBeats`. */
export function repeatPoints(points, lengthBeats, steps = 0) {
  const loop = points.at(-1).t;
  if (lengthBeats <= loop) return cutPoints(points, lengthBeats);
  const once = toSegments(points);
  const copies = Math.ceil(lengthBeats / loop - SAME_TIME);
  const segments = Array.from({ length: copies }, (_, n) =>
    once.map((s) => ({ ...s, t0: s.t0 + n * loop, t1: s.t1 + n * loop }))).flat();
  return tidyPoints(cutPoints(fromSegments(segments, segments.at(-1).b), lengthBeats), lengthBeats, steps);
}
