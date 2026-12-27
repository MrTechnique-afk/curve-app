// Helpers shared by the methods in generators.mjs and phrases.mjs: values, bends and lists of points.

/** @typedef {{t:number, v:number, join:'line'|'hold'|'bend', bend?:number}} Point */
/**
 * What a method needs to know besides the recipe.
 * @typedef {object} Pattern
 * @property {number} length beats in one repeat
 * @property {number} grid beats per grid step
 * @property {{num:number, den:number}} meter
 * @property {number} budget most points one repeat may have
 * @property {boolean} [stepped] true when the result is for a parameter that only jumps
 * @property {number} tolerance largest error when fitting bends
 * @property {import('./random.mjs').Rng} random
 */

/** Points closer than this (beats) are treated as being at the same time. */
export const SAME_TIME = 0.002;
/** The bend that comes closest to a quarter of a sine wave: within 2.6% of the range. */
export const ROUND = 0.26;

export function limit(x, min, max, fallback) {
  return typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fallback;
}

/** Start time of grid step i. Swing delays every second step by up to a third of a step. */
export function stepTime(i, grid, swing) {
  return i * grid + (i % 2 ? (swing * grid) / 3 : 0);
}

// --- Values ---

/** Leans a 0..1 value low or high. 0 and 1 stay where they are. */
export function lean(v, bias) {
  const b = 0.5 + 0.42 * bias;
  return v / ((1 / b - 2) * (1 - v) + 1);
}

/** Moves v so that it is at least `gap` from `other`, still within 0..1. */
export function away(v, other, gap) {
  if (Math.abs(v - other) >= gap) return v;
  const direction = v >= other ? 1 : -1;
  const moved = other + direction * gap;
  return moved >= 0 && moved <= 1 ? moved : other - direction * gap;
}

/** A function that stretches values from min..max so that they cover at least 85% of 0..1. */
export function stretch(min, max, random) {
  const cover = 0.85 + 0.15 * random.next();
  const place = random.next();
  const span = max - min;
  if (span < 1e-9 || span >= cover) return (v) => v;
  return (v) => clamp01((1 - cover) * place + ((v - min) / span) * cover);
}

export function stretchAll(values, random) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return values.map(stretch(min, max, random));
}

export const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Moves a bend from its usual amount towards 1 or -1. */
export function adjustBend(usual, amount) {
  return usual + (amount >= 0 ? 1 - usual : 1 + usual) * amount;
}

// --- Point helpers ---

/** @returns {Point} */
export function bendTo(t, v, bend) {
  return { t, v, join: 'bend', bend };
}

/** An S-shaped move: two bends that meet halfway. `lift` (-1..1) raises or lowers the meeting point. */
export function sCurve(t0, v0, t1, v1, amount, lift) {
  const start = v1 >= v0 ? -amount : amount;
  const middle = (v0 + v1) / 2 + 0.3 * lift * Math.abs(v1 - v0);
  return [bendTo((t0 + t1) / 2, middle, start), bendTo(t1, v1, -start)];
}

/** Indexes of the `count` lowest scores (at least one), in order. */
export function pickLowest(scores, count) {
  const order = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b] || a - b);
  return order.slice(0, Math.max(1, count)).sort((a, b) => a - b);
}

/**
 * Makes sure of the point rules: starts at 0, ends at `length`, in order, no more than two points at a time.
 * @param {Point[]} points
 * @param {number} length
 */
export function tidyPattern(points, length) {
  const groups = [];
  for (const p of points) {
    const group = groups[groups.length - 1];
    if (group && p.t - group[0].t < SAME_TIME) group.push(p);
    else groups.push([p]);
  }
  const out = [];
  groups.forEach((group, i) => {
    const arrive = group[0];
    const leave = group[group.length - 1];
    if (i === 0) out.push({ t: 0, v: leave.v, join: 'line' });
    else if (i === groups.length - 1) out.push({ ...arrive, t: length });
    else {
      out.push(arrive);
      if (arrive.join === 'hold') out[out.length - 1] = { ...arrive, v: leave.v };
      else if (Math.abs(leave.v - arrive.v) > 1e-6) out.push({ t: arrive.t, v: leave.v, join: 'hold' });
    }
  });
  if (out.length === 1) out.push({ t: length, v: out[0].v, join: 'hold' });
  return out.map(tidyPoint);
}

export function tidyPoint({ t, v, join, bend }) {
  const point = { t: roundTo(t, 1e6), v: roundTo(clamp01(v), 1e6), join };
  if (join !== 'bend') return point;
  const amount = roundTo(limit(bend, -1, 1, 0), 100);
  return amount === 0 ? { ...point, join: 'line' } : { ...point, bend: amount };
}

export const roundTo = (x, places) => Math.round(x * places) / places;
