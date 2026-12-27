// Curves: reading, drawing, cutting and joining lists of points.
// A bend is Live's own curve, a cubic Bezier in a unit box. The control points
// follow Producer Pal's envelope-curves.ts (MIT, Adam Murray).

import { fitBends } from './fit.mjs';

/** @typedef {{t:number, v:number, join:'line'|'hold'|'bend', bend?:number}} Point */

/** Two values closer than this count as the same. */
const SAME = 1e-9;
/** Largest value error allowed when a bend is cut and has to be drawn again. */
const CUT_TOLERANCE = 0.002;
const MAX_POINTS = 1000;

/**
 * Control points `[x1, y1, x2, y2]` of a bend.
 * @param {number} bend -1..1, positive = above the straight line
 * @param {boolean} rising whether the segment ends higher than it starts
 * @returns {[number, number, number, number]}
 */
export function bendCoefficients(bend, rising) {
  if (bend === 0) return [0.5, 0.5, 0.5, 0.5];
  const a = Math.abs(bend);
  const slowStart = bend > 0 !== rising;
  const c = slowStart
    ? [0.25 + 0.75 * a, 0.25 - 0.25 * a, 0.75 + 0.25 * a, 0.75 - 0.75 * a]
    : [0.25 - 0.25 * a, 0.25 + 0.75 * a, 0.75 - 0.75 * a, 0.75 + 0.25 * a];
  return /** @type {any} */ (c.map((n) => Math.round(n * 1e6) / 1e6));
}

/**
 * Fraction of the value change reached after fraction `x` of the time.
 * @param {number} shape -1..1: positive = fast start, negative = slow start
 * @param {number} x 0..1
 * @returns {number} 0..1
 */
export function bendShape(shape, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (shape === 0) return x;
  // The fast curve is the slow one turned by half a turn.
  return shape < 0 ? slowStart(-shape, x) : 1 - slowStart(shape, 1 - x);
}

/** Solve x(s) = x for the slow-start curve, then return y(s). */
function slowStart(a, x) {
  const x1 = 0.25 + 0.75 * a;
  const x2 = 0.75 + 0.25 * a;
  const c = 3 * x1;
  const b = 3 * (x2 - 2 * x1);
  const d = 1 + 3 * x1 - 3 * x2;
  let lo = 0;
  let hi = 1;
  let s = x;
  for (let i = 0; i < 80; i++) {
    const miss = ((d * s + b) * s + c) * s - x;
    if (miss > 0) hi = s;
    else lo = s;
    const slope = (3 * d * s + 2 * b) * s + c;
    let next = s - miss / slope;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    const moved = Math.abs(next - s);
    s = next;
    if (moved < 1e-11) break;
  }
  const r = 1 - s;
  return s * (r * (3 * r * (0.25 - 0.25 * a) + 3 * s * (0.75 - 0.75 * a)) + s * s);
}

/** Value inside the segment from p to q, at time t. */
function segmentValue(p, q, t) {
  if (q.join === 'hold') return p.v;
  const x = (t - p.t) / (q.t - p.t);
  const change = q.v - p.v;
  if (q.join !== 'bend' || !q.bend || change === 0) return p.v + change * x;
  return p.v + change * bendShape(change > 0 ? q.bend : -q.bend, x);
}

/** How many points have a time below t (or, with `orAt`, at or below t). */
function countBefore(points, t, orAt) {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t || (orAt && points[mid].t === t)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Value at time t. At a jump this is the value after the jump.
 * Outside the points, the nearest end value continues.
 * @param {Point[]} points
 * @param {number} t
 */
export function valueAt(points, t) {
  if (points.length === 0) return 0;
  const n = countBefore(points, t, true);
  if (n === 0) return points[0].v;
  const p = points[n - 1];
  return n === points.length || p.t === t ? p.v : segmentValue(p, points[n], t);
}

/**
 * Value just before time t. Only differs from `valueAt` at a jump.
 * @param {Point[]} points
 * @param {number} t
 */
export function valueBefore(points, t) {
  if (points.length === 0) return 0;
  const n = countBefore(points, t, false);
  if (n === 0) return points[0].v;
  if (n === points.length) return points[n - 1].v;
  const q = points[n];
  return q.t === t && q.join !== 'hold' ? q.v : segmentValue(points[n - 1], q, t);
}

/**
 * n evenly spaced readings, from the first point's time to the last point's.
 * @param {Point[]} points
 * @param {number} n
 * @returns {{t:number, v:number}[]}
 */
export function sample(points, n) {
  if (points.length === 0 || n <= 0) return [];
  const start = points[0].t;
  const span = points[points.length - 1].t - start;
  return Array.from({ length: n }, (_, i) => {
    const t = i === n - 1 && n > 1 ? start + span : start + (span * i) / Math.max(1, n - 1);
    return { t, v: valueAt(points, t) };
  });
}

/**
 * SVG path of a lane. v = 1 is at the top.
 * @param {Point[]} points
 * @param {{width:number, height:number, lengthBeats:number}} box
 */
export function toPath(points, { width, height, lengthBeats }) {
  if (points.length === 0) return '';
  const num = (n) => String(Math.round(n * 1000) / 1000 || 0);
  const x = (t) => num((t / lengthBeats) * width);
  const y = (v) => num((1 - v) * height);
  const parts = [`M${x(points[0].t)} ${y(points[0].v)}`];
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1];
    const q = points[i];
    if (q.join === 'hold') {
      if (q.t > p.t) parts.push(`H${x(q.t)}`);
      parts.push(`V${y(q.v)}`);
    } else if (q.join === 'bend' && q.bend && q.v !== p.v) {
      const [x1, y1, x2, y2] = bendCoefficients(q.bend, q.v > p.v);
      const at = (cx, cy) => `${x(p.t + (q.t - p.t) * cx)} ${y(p.v + (q.v - p.v) * cy)}`;
      parts.push(`C${at(x1, y1)} ${at(x2, y2)} ${x(q.t)} ${y(q.v)}`);
    } else {
      parts.push(`L${x(q.t)} ${y(q.v)}`);
    }
  }
  return parts.join(' ');
}

/** The points of the segment p-q between times a and b, without the one at a. */
function cutSegment(p, q, a, b) {
  const wholeSegment = a <= p.t && b >= q.t;
  if (wholeSegment) return [{ ...q }];
  const endValue = b >= q.t ? q.v : segmentValue(p, q, b);
  if (q.join === 'hold') {
    return b >= q.t ? [{ ...q }] : [{ t: b, v: p.v, join: 'hold' }];
  }
  if (q.join !== 'bend' || !q.bend || q.v === p.v) {
    return [{ t: b, v: endValue, join: 'line' }];
  }
  const f = (t) => (t >= q.t ? q.v : t <= p.t ? p.v : segmentValue(p, q, t));
  return fitBends(f, { start: a, end: b, tolerance: CUT_TOLERANCE }).slice(1);
}

/**
 * Points between two times, still in the original time. The first point holds
 * the value after any jump at `start`, the last one the value before any jump
 * at `end`. A jump at the very end of the whole list is kept.
 */
function between(points, start, end) {
  const out = [{ t: start, v: valueAt(points, start), join: 'line' }];
  if (points.length === 0 || end <= start) return out;
  const last = points[points.length - 1];
  for (let i = Math.max(1, countBefore(points, start, true)); i < points.length; i++) {
    const p = points[i - 1];
    const q = points[i];
    if (p.t >= end && !(q.t === end && end === last.t)) break;
    if (q.t === end && q.join === 'hold' && end !== last.t) {
      if (p.t < end) out.push({ t: end, v: p.v, join: 'hold' });
      break;
    }
    // Before the first point its value simply continues.
    if (i === 1 && p.t > start) out.push({ t: Math.min(p.t, end), v: p.v, join: 'line' });
    if (p.t < end || q.t === end) {
      out.push(...cutSegment(p, q, Math.max(p.t, start), Math.min(q.t, end)));
    }
  }
  const tail = out[out.length - 1];
  if (tail.t < end) out.push({ t: end, v: tail.v, join: tail.join === 'hold' ? 'hold' : 'line' });
  return out;
}

/**
 * The part of a lane between two times, moved so that it starts at t = 0.
 * Values at both edges are exact. A bend that is cut is drawn again within 0.002.
 * @param {Point[]} points
 * @param {number} start
 * @param {number} end
 * @returns {Point[]}
 */
export function slice(points, start, end) {
  return between(points, start, end).map((p) => ({ ...p, t: p.t - start }));
}

/** Add a jump to value v at time t, given that `out` already reaches t. */
function pushJump(out, t, v) {
  const last = out[out.length - 1];
  if (Math.abs(last.v - v) < SAME) return;
  const before = out[out.length - 2];
  // "Keep the value, then jump" needs one point, not two.
  if (before && (last.join === 'hold' ? before.t < t : before.v === last.v)) out.pop();
  if (out.length === 0) out.push({ t, v, join: 'line' });
  else out.push({ t, v, join: 'hold' });
}

/**
 * Put `patch` into `base` between two times. Outside them the values of `base`
 * stay as they were; a difference at an edge becomes a jump.
 * @param {Point[]} base
 * @param {Point[]} patch in the same time as `base`
 * @param {number} start
 * @param {number} end
 * @returns {Point[]}
 */
export function splice(base, patch, start, end) {
  if (base.length === 0) return patch.map((p) => ({ ...p }));
  const first = base[0].t;
  const last = base[base.length - 1].t;
  const from = Math.max(first, start);
  const to = Math.min(last, end);
  if (to <= from || patch.length === 0) return base.map((p) => ({ ...p }));

  const middle = between(patch, from, to);
  const out = from > first ? between(base, first, from) : [middle[0]];
  if (from > first) pushJump(out, from, middle[0].v);
  out.push(...middle.slice(1));
  if (to < last) {
    const after = between(base, to, last);
    // The patch may end on its own jump at this time; the base's value replaces it.
    if (out[out.length - 1].t === to && out[out.length - 2]?.t === to) out.pop();
    pushJump(out, to, after[0].v);
    out.push(...after.slice(1));
  }
  return out;
}

/**
 * The same curve with fewer points, never further than `tolerance` away.
 * Returns a copy of the input when nothing can be saved.
 * @param {Point[]} points
 * @param {{tolerance?:number}} [options]
 * @returns {Point[]}
 */
export function simplify(points, { tolerance = 0.01 } = {}) {
  const copy = points.map((p) => ({ ...p }));
  if (points.length < 3) return copy;
  const breaks = points
    .filter((p, i) => i > 0 && p.join === 'hold' && Math.abs(p.v - valueBefore(points, p.t)) > tolerance / 4)
    .map((p) => p.t);
  const onlySteps = points.every((p, i) => i === 0 || p.join === 'hold');
  const start = points[0].t;
  const end = points[points.length - 1].t;
  if (end <= start) return copy;
  const fitted = fitBends((t) => valueAt(points, t), { start, end, tolerance, breaks, maxPoints: Infinity });
  if (fitted.length >= points.length) return copy;
  if (!onlySteps) return fitted;
  // Joining two steps must not turn them into a slope.
  const stepped = fitted.every((p, i) => i === 0 || p.join === 'hold' || p.v === fitted[i - 1].v);
  return stepped ? fitted.map((p, i) => (i === 0 ? p : { t: p.t, v: p.v, join: 'hold' })) : copy;
}

/**
 * Everything wrong with a list of points, in plain words. Empty when it is fine.
 * @param {Point[]} points
 * @param {number} lengthBeats
 * @param {number} [maxPoints]
 * @returns {string[]}
 */
export function validate(points, lengthBeats, maxPoints = MAX_POINTS) {
  if (!Array.isArray(points) || points.length === 0) return ['There are no points.'];
  const problems = [];
  if (points.length > maxPoints) {
    problems.push(`There are ${points.length} points. The most allowed is ${maxPoints}.`);
  }
  points.forEach((p, i) => problems.push(...pointProblems(points, p, i)));
  if (points[0]?.t !== 0) problems.push('The first point must be at the very start.');
  if (points[0]?.join !== 'line') problems.push('The first point must be marked "line".');
  const last = points[points.length - 1];
  if (!(Math.abs(last?.t - lengthBeats) < 1e-6)) {
    problems.push(`The last point must be at the end, ${lengthBeats} beats.`);
  }
  return problems;
}

function pointProblems(points, p, i) {
  const name = `Point ${i + 1}`;
  if (!p || !Number.isFinite(p.t) || !Number.isFinite(p.v)) return [`${name} has a time or value that is not a number.`];
  const problems = [];
  if (p.v < 0 || p.v > 1) problems.push(`${name} has a value outside 0 to 1.`);
  if (!['line', 'hold', 'bend'].includes(p.join)) problems.push(`${name} must be a line, a hold or a bend.`);
  if (p.join === 'bend' && !(Number.isFinite(p.bend) && p.bend !== 0 && Math.abs(p.bend) <= 1)) {
    problems.push(`${name} has a bend amount that is not between -1 and 1, or is 0.`);
  }
  const before = points[i - 1];
  if (i === 0 || !before) return problems;
  if (p.t < before.t) problems.push(`${name} is earlier than the point before it.`);
  if (p.t === before.t) {
    if (p.join !== 'hold') problems.push(`${name} is at the same time as the point before it, so it must be a hold.`);
    if (points[i - 2]?.t === p.t) problems.push(`${name} is the third point at the same time. Only two are allowed.`);
  }
  return problems;
}
