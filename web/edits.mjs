/**
 * Pure edits for the page: changes to a stretch of a lane, drawing, pasting, moving several points,
 * and moving curves between lanes. Everything returns new objects. No DOM.
 */
import { applySong, songLine } from '../engine/song.mjs';
import { levelsOf, relevel, sliceLevels, startOf } from '../engine/song-memory.mjs';
import { fitBends } from '../engine/fit.mjs';
import { simplify, slice, splice, valueAt, valueBefore } from '../engine/curve.mjs';
import { copyShape, normaliseRanges, removePoint, repeatPoints, stepCount, tidyPoints, vary } from '../engine/lanes.mjs';
import { rng } from '../engine/random.mjs';
import { isLocked } from './format.mjs';

/** @typedef {{start:number, end:number}|null} TimeRange null means the whole lane */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mix = (a, b, amount) => a + (b - a) * amount;
const MIN_GAP = 0.001;
const MIN_VIEW_BEATS = 1;

// --- The visible part of the lanes ---

/** Zooms around a time. A factor below 1 shows less. */
export function zoomView({ from, to }, factor, at, total) {
  const span = clamp((to - from) * factor, Math.min(MIN_VIEW_BEATS, total), total);
  const share = clamp((at - from) / (to - from), 0, 1);
  return panView({ from: at - span * share, to: at + span * (1 - share) }, 0, total);
}

/** Moves the view by some beats without leaving the lanes. */
export function panView({ from, to }, beats, total) {
  const span = Math.min(to - from, total);
  const start = clamp(from + beats, 0, total - span);
  return { from: start, to: start + span };
}

// --- Changing only part of a lane ---

/** A change of value at one moment that counts as a jump, as a part of the whole range. */
const JUMP = 0.02;

/**
 * Runs an engine function that leaves locked bars alone, so that it also leaves alone everything outside `range`.
 * @param {(lane:object) => object} change
 */
export function within(lane, session, range, change) {
  if (!range) return change(lane);
  const outside = [{ start: 0, end: range.start }, { start: range.end, end: session.lengthBeats }];
  const cuts = [range.start, range.end].filter((t) => t > 0 && t < session.lengthBeats && Math.abs(valueAt(lane.points, t) - valueBefore(lane.points, t)) > JUMP);
  const held = { ...lane, part: { ...range, cuts }, lockedRanges: normaliseRanges([...lane.lockedRanges, ...outside], session.lengthBeats) };
  const next = change(held);
  if (next === held) return lane;
  const { part, ...rest } = next;
  return { ...rest, lockedRanges: lane.lockedRanges };
}

/** Puts the locked bars of `lane` back into `points`. Everything else stays as it is in `points`. */
export function restoreLocked(lane, points) {
  return lane.lockedRanges.reduce((result, { start, end }) => {
    const [kept, now] = [slice(lane.points, start, end), slice(result, start, end)];
    if (JSON.stringify(kept) === JSON.stringify(now)) return result;
    return splice(result, kept.map((p) => ({ ...p, t: p.t + start })), start, end);
  }, points);
}

/** True when nothing in the range may change. */
export const allLocked = (lane, session, range) =>
  lane.locked || isLocked(lane.lockedRanges, range?.start ?? 0, range?.end ?? session.lengthBeats);

/**
 * Changes the points in `range`. Locked lanes and locked bars stay as they are.
 * @param {(points:Array<object>, length:number, lane:object) => Array<object>|null} change
 *   gets the points of the stretch with times from 0; null leaves the lane as it is
 */
export function editPoints(lane, session, range, change) {
  if (allLocked(lane, session, range)) return lane;
  const { start, end } = range ?? { start: 0, end: session.lengthBeats };
  const part = range ? slice(lane.points, start, end) : lane.points;
  const changed = change(part, end - start, lane);
  if (!changed || changed === part) return lane;
  const steps = stepCount(lane.target);
  // A stepped lane gets held values here, so that the bars around the stretch are not worked out again.
  const fitted = steps ? tidyPoints(changed, end - start, steps, lane.recipe.grid) : changed;
  const whole = range ? splice(lane.points, fitted.map((p) => ({ ...p, t: p.t + start })), start, end) : fitted;
  const tidy = tidyPoints(whole, session.lengthBeats, steps, lane.recipe.grid);
  if (!tidy) return lane;
  const points = tidyPoints(restoreLocked(lane, tidy), session.lengthBeats, steps, lane.recipe.grid);
  return JSON.stringify(points) === JSON.stringify(lane.points) ? lane : { ...lane, points };
}

/**
 * Makes a lane go along with the parts of a song. Its loop length ends, because every bar is now different.
 * @param {{parts:import('../engine/song.mjs').Part[], role:string, bar:number, seed:number, keep:boolean, start?:import('../engine/song-memory.mjs').Start}} options
 *   `keep`: the present line stays, and the parts set how high it goes. `start`: the line to do that with, and the levels it has already
 */
export function followSong(lane, session, range, { parts, role, bar, seed, keep, start }) {
  if (role === 'none') return lane;
  const line = songLine(parts, role, { bar, seed, lane: lane.id });
  const { lo, hi } = lane.recipe;
  const base = songBase(lane, role);
  const next = editPoints(lane, session, range, (points) => {
    if (!keep) return applySong(line, role === 'build' ? { lo, hi, usual: base } : { lo: Math.min(lo, base), hi: base });
    const from = !start ? startOf(undefined, { ...lane, points }, bar).start
      : range ? { points: slice(start.points, range.start, range.end), ref: sliceLevels(start.ref, range) } : start;
    return relevel(from, levelsOf(role, line), { lo, hi });
  });
  if (next === lane) return lane;
  return { ...next, recipe: { ...next.recipe, repeatBeats: 0, ...(!range && !keep && { method: 'drawn' }) } };
}

/** The value of a new line where the parts leave it as it is. */
export function songBase({ target, recipe: { lo, hi } }, role) {
  // A volume stays where it is in Live, and does not go up to the top of the lane.
  if (role === 'gap') return presentLevel(target, hi);
  if (role !== 'build') return hi;
  // Outside the builds a lane has the level that Live has now, if there is room above it.
  const level = presentLevel(target, lo);
  return level > lo && level < hi - (hi - lo) * 0.15 ? level : lo;
}

function presentLevel({ value, min, max }, otherwise) {
  const level = (value - min) / (max - min);
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : otherwise;
}

// --- Changes for editPoints ---

/** Twice as slow: the first half of the stretch fills all of it. */
export const halfSpeed = (points, length) => slice(points.map((p) => ({ ...p, t: p.t * 2 })), 0, length);

/** Twice as fast, played twice. */
export const doubleSpeed = (points, length, lane) =>
  repeatPoints(points.map((p) => ({ ...p, t: p.t / 2 })), length, stepCount(lane.target));

/** Moves what happens on every second grid step later, by up to a third of a step. */
export const swing = (amount, grid) => (points, length) => points.map((p) => {
  const pair = grid * 2;
  const start = Math.floor(p.t / pair + 1e-9) * pair;
  const x = p.t - start;
  const middle = grid * (1 + amount / 3);
  const moved = x <= grid ? (x / grid) * middle : middle + ((x - grid) / grid) * (pair - middle);
  return { ...p, t: Math.min(length, start + moved) };
});

/** Below 0 flattens the line towards its middle. Above 0 stretches it to fill the lane's range. */
export const depth = (amount) => (points, length, { recipe }) => {
  const values = points.map((p) => p.v);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  if (max - min < 1e-6) return null;
  const middle = (min + max) / 2;
  const full = (v) => recipe.lo + ((v - min) / (max - min)) * (recipe.hi - recipe.lo);
  return points.map((p) => ({ ...p, v: amount < 0 ? mix(p.v, middle, -amount) : mix(p.v, full(p.v), amount) }));
};

/** Bends every ramp. Above 0 moves fast and then settles, below 0 starts slowly. */
export const bendAll = (amount) => (points) => points.map((p, i) => {
  const before = points[i - 1];
  if (!before || p.join === 'hold' || Math.abs(p.v - before.v) < 0.004) return p;
  const bend = clamp(Math.round(((p.bend ?? 0) + (p.v > before.v ? amount : -amount)) * 100) / 100, -1, 1);
  return bend ? { t: p.t, v: p.v, join: 'bend', bend } : { t: p.t, v: p.v, join: 'line' };
});

const [SMOOTH_PER_BEAT, MIN_SAMPLES, MAX_SAMPLES] = [32, 1024, 8192];

/** Rounds off corners and jumps with a moving average, then fits as few bendable lines as possible. */
export const smooth = (amount) => (points, length, lane) => {
  if (amount <= 0 || stepCount(lane.target)) return null;
  const samples = clamp(Math.ceil(length * SMOOTH_PER_BEAT), MIN_SAMPLES, MAX_SAMPLES);
  const step = length / samples;
  const values = Array.from({ length: samples + 1 }, (_, i) => valueAt(points, i * step));
  const sums = [0];
  values.forEach((v) => sums.push(sums.at(-1) + v));
  const wanted = (amount * amount * Math.min(length / 6, 4)) / step;
  if (wanted < 0.25) return null;
  const reach = Math.max(1, Math.round(wanted));
  const share = Math.min(1, wanted);
  // The window gets narrower at both ends, so the first and last values stay.
  const averaged = values.map((v, i) => {
    const r = Math.min(reach, i, samples - i);
    return mix(v, (sums[i + r + 1] - sums[i - r]) / (2 * r + 1), share);
  });
  const read = (t) => {
    const x = clamp(t / step, 0, samples);
    const i = Math.min(samples - 1, Math.floor(x));
    return clamp(mix(averaged[i], averaged[i + 1], x - i), 0, 1);
  };
  // A very busy line needs more points than a lane can have, so it is then followed less closely.
  for (const tolerance of [0.015, 0.03, 0.06, 0.12]) {
    try { return fitBends(read, { start: 0, end: length, tolerance }); } catch (error) { if (tolerance === 0.12) throw error; }
  }
  return null;
};

// --- Drawing ---

/**
 * Collects a stroke. Going back over a part replaces it.
 * @param {{step:number, steps:boolean}} options step: beats between readings, or the grid when `steps` draws held levels
 */
export function createStroke({ step, steps }) {
  const cells = new Map();
  let last = null;
  const put = (t, v) => cells.set(steps ? Math.floor(t / step + 1e-9) : Math.round(t / step), v);
  return {
    add(t, v) {
      if (last) {
        const parts = Math.max(1, Math.ceil(Math.abs(t - last.t) / step) * 2);
        for (let i = 1; i < parts; i++) put(mix(last.t, t, i / parts), mix(last.v, v, i / parts));
      }
      put(t, v);
      last = { t, v };
    },
    /** @returns {{points:Array<object>, start:number, end:number}|null} in lane time */
    result(total) {
      const order = [...cells.keys()].filter((i) => i * step < total || !steps).sort((a, b) => a - b);
      if (!order.length) return null;
      const start = order[0] * step;
      if (steps) {
        const end = Math.min(total, (order.at(-1) + 1) * step);
        const points = order.map((i, n) => ({ t: i * step, v: cells.get(i), join: n ? 'hold' : 'line' }));
        return { start, end, points: [...points, { t: end, v: points.at(-1).v, join: 'hold' }] };
      }
      const end = Math.min(total, order.at(-1) * step);
      if (end - start < step / 2) return null;
      const points = order.map((i) => ({ t: Math.min(total, i * step), v: cells.get(i), join: 'line' }));
      return { start, end, points: simplify(points.filter((p, n) => n === 0 || p.t > points[n - 1].t), { tolerance: 0.015 }) };
    },
  };
}

/** The part of a stroke that lies in the chosen bars, or null. */
function strokeIn(stroke, range) {
  if (!stroke || !range) return stroke;
  const [start, end] = [Math.max(stroke.start, range.start), Math.min(stroke.end, range.end)];
  if (end - start < MIN_GAP) return null;
  const own = stroke.points.map((p) => ({ ...p, t: p.t - stroke.start }));
  return { start, end, points: slice(own, start - stroke.start, end - stroke.start).map((p) => ({ ...p, t: p.t + start })) };
}

/** Puts a drawn stretch into the lane's points. With `range`, only the part in those bars. */
export function drawInto(lane, session, drawn, range = null) {
  const stroke = strokeIn(drawn, range);
  if (!stroke || stroke.end - stroke.start < MIN_GAP) return lane.points;
  const points = splice(lane.points, stroke.points, stroke.start, stroke.end);
  const tidy = tidyPoints(points, session.lengthBeats, stepCount(lane.target), lane.recipe.grid);
  return restoreLocked(lane, tidy);
}

// --- Copy and paste ---

/** What Copy keeps: the line, its length, and the range it belongs to. */
export function copyPoints(lane, session, range) {
  const { start, end } = range ?? { start: 0, end: session.lengthBeats };
  const points = slice(lane.points, start, end);
  const values = points.map((p) => p.v);
  return { points, start, isWhole: !range, length: end - start, lo: Math.min(lane.recipe.lo, ...values), hi: Math.max(lane.recipe.hi, ...values), from: lane.id, key: lane.target.key };
}

/** Where in the copied line a paste starts. */
export const pasteFrom = (copied, range) => (copied.isWhole && range && range.start < copied.length ? range.start : 0);

/** Pastes at the start of `range`, or of the lane. From a whole lane, the chosen bars take the same bars. The line is fitted to the range of the lane it goes to. */
export function pastePoints(lane, session, copied, range) {
  const start = range?.start ?? 0;
  const from = pasteFrom(copied, range);
  const end = Math.min(range?.end ?? session.lengthBeats, start + copied.length - from);
  if (lane.locked || end - start < MIN_GAP) return lane;
  // Pasting back into the lane it came from must not change the values.
  const { lo, hi } = copied.from === lane.id && copied.key === lane.target.key ? copied : lane.recipe;
  const scale = copied.hi - copied.lo > 1e-9 ? (hi - lo) / (copied.hi - copied.lo) : 0;
  const part = slice(copied.points, from, from + end - start).map((p) => ({ ...p, v: clamp(scale ? lo + (p.v - copied.lo) * scale : p.v, 0, 1) }));
  return editPoints(lane, session, { start, end }, () => part);
}

// --- Several points ---

/**
 * Moves points together. They keep their distances, cannot pass the points between them that stay,
 * and stop when one of them reaches the top or bottom. The first and last points of the lane keep their time.
 * @param {Set<number>} indexes
 */
export function movePoints(points, indexes, { dt = 0, dv = 0 }) {
  const last = points.length - 1;
  const movesInTime = (i) => i > 0 && i < last && indexes.has(i);
  let [early, late, down, up] = [-Infinity, Infinity, -Infinity, Infinity];
  const gap = (a, b) => (Math.abs(a.t - b.t) < MIN_GAP ? 0 : MIN_GAP);
  for (const i of indexes) {
    const p = points[i];
    if (!p) continue;
    down = Math.max(down, -p.v);
    up = Math.min(up, 1 - p.v);
    if (!movesInTime(i)) continue;
    if (!movesInTime(i - 1)) early = Math.max(early, points[i - 1].t - p.t + gap(points[i - 1], p));
    if (!movesInTime(i + 1)) late = Math.min(late, points[i + 1].t - p.t - gap(points[i + 1], p));
  }
  const time = early <= late ? clamp(dt, early, late) : 0;
  const value = clamp(dv, down, up);
  return points.map((p, i) => (indexes.has(i) ? { ...p, t: movesInTime(i) ? p.t + time : p.t, v: clamp(p.v + value, 0, 1) } : p));
}

/** Removes points. The first and last points of the lane stay. */
export const removePoints = (points, indexes) =>
  [...indexes].sort((a, b) => b - a).reduce((rest, index) => removePoint(rest, index), points);

// --- Between lanes ---

/** `to` with the line of `from`. The method stays, so Reroll still works. */
export const withLineOf = (from, to, session, range, options) =>
  within(to, session, range, (lane) => {
    const next = copyShape(from, lane, session, options);
    if (next === lane) return lane;
    // A whole line brings its own repeats. Some bars of it do not.
    return { ...next, recipe: range ? lane.recipe : { ...lane.recipe, repeatBeats: next.recipe.repeatBeats } };
  });

/** Lanes trade lines. No unlocked lane keeps its own when there are two or more. */
export function swapLines(lanes, session, range, seed) {
  const free = lanes.filter((l) => !l.locked);
  if (free.length < 2) return lanes;
  const random = rng(seed);
  const order = free.map((_, i) => i);
  // This way of shuffling makes one long circle, so every line ends up in another lane.
  for (let i = order.length - 1; i > 0; i--) {
    const j = random.int(0, i - 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const source = new Map(free.map((l, i) => [l.id, free[order[i]]]));
  return lanes.map((l) => {
    const from = source.get(l.id);
    if (!from) return l;
    const next = withLineOf(from, l, session, range);
    if (range || next === l) return next;
    // The settings go with the line, so that the controls describe what is shown.
    const { lo, hi, weights } = l.recipe;
    return { ...next, recipe: { ...from.recipe, lo, hi, weights } };
  });
}

/** Every second lane goes down where the lane above it goes up. */
export const oppositePairs = (lanes, session, range) =>
  lanes.map((l, i) => (i % 2 ? withLineOf(lanes[i - 1], l, session, range, { opposite: true }) : l));

/** Every other lane gets its own variation of the line of `source`. */
export const spreadLine = (source, lanes, session, range, { amount, seed }) => lanes.map((l) => {
  if (l.id === source.id) return l;
  const varied = vary({ ...source, locked: false, lockedRanges: [] }, session, { amount, seed: rng(seed).fork(l.id).int(0, 999999) });
  return withLineOf(varied, l, session, range);
});
