// What Song parts keeps with a session: the parts, and for each lane its line without them. With that, the parts can be used
// again without making the lines lower each time, also when the lane was edited in between.
import { slice, splice, valueAt } from './curve.mjs';
import { combineAll } from './fit.mjs';
import { repeatPoints } from './lanes.mjs';
import { clamp01, tidyPattern } from './pattern.mjs';
import { PARTS, ROLES } from './song.mjs';

/** @typedef {import('./curve.mjs').Point} Point */
/** @typedef {import('./song.mjs').Part} Part */
/**
 * @typedef {{scale:Point[], lift:Point[]}} Levels what the parts do to a line, for all bars of a lane.
 *   `scale`: 1 leaves the line, 0 takes it to the lane's lowest value. `lift`: 0 leaves the line, 1 takes it to the highest
 * @typedef {{points:Point[], ref:Levels}} Start a line, and the levels that it was drawn at. Bars that were edited after the
 *   parts were used are drawn at the levels of those parts
 * @typedef {{before:Point[], refScale:Point[], refLift:Point[], after:Point[], scale:Point[], lift:Point[]}} Kept
 *   `before` with its levels: the start; `after`: what the parts made of it; `scale`, `lift`: the levels of the parts
 * @typedef {{parts:{type:string, start:number, end:number, name?:string}[], roles:[string, string][], keep:boolean, seed?:number,
 *   lines?:[string, Kept][]}} Song `start` and `end` in beats of the lanes; `roles` and `lines` by lane
 */
const LINES = ['before', 'refScale', 'refLift', 'after', 'scale', 'lift'];
/** Under this level a line cannot be told from the lowest value any more. */
const LOWEST = 0.05;

// --- Parts ---

/**
 * The parts that were chosen before for some bars.
 * @param {Song|undefined} song
 * @param {number} start in beats
 * @param {number} end
 * @returns {Part[]} they fill the bars. Empty when the beginning or something in the middle is not known
 */
export function rememberedParts(song, start, end) {
  const parts = cut(song?.parts ?? [], start, end);
  let at = start;
  for (const part of parts) {
    if (Math.abs(part.start - at) > 0.01) return [];
    at = part.end;
  }
  if (!parts.length) return [];
  parts.at(-1).end = end;
  return parts.map(({ start: from, end: to, ...part }) => ({ ...part, beats: to - from }));
}

/** Remembers parts from the beat `start`. What is known about other bars stays. @returns {Song} */
export function rememberParts(song, start, parts, { roles, keep }) {
  let at = start;
  const fresh = parts.map(({ beats, ...part }) => ({ ...part, start: at, end: (at += beats) }));
  const known = song?.parts ?? [];
  const wanted = new Map([...(song?.roles ?? []), ...roles]);
  return { ...song, parts: [...cut(known, 0, start), ...fresh, ...cut(known, at, Infinity)], roles: [...wanted], keep };
}

const cut = (parts, start, end) => parts.map((part) => ({ ...part, start: Math.max(start, part.start), end: Math.min(end, part.end) }))
  .filter((part) => part.end - part.start > 0.01);


// --- Lines ---

const flat = (v, length) => [{ t: 0, v, join: 'line' }, { t: length, v, join: 'line' }];
const shifted = (points, by) => points.map((p) => ({ ...p, t: p.t + by }));

/** @param {string} role @param {Point[]} line from songLine @returns {Levels} */
export function levelsOf(role, line) {
  const same = flat(role === 'build' ? 1 : 0, line.at(-1).t);
  return role === 'build' ? { scale: same, lift: line } : { scale: line, lift: same };
}

/** Puts new levels into some bars. @param {Levels} levels @param {Levels} patch @param {{start:number, end:number}} range @returns {Levels} */
export const spliceLevels = (levels, patch, { start, end }) => ({
  scale: splice(levels.scale, shifted(patch.scale, start), start, end), lift: splice(levels.lift, shifted(patch.lift, start), start, end),
});
export const sliceLevels = ({ scale, lift }, { start, end }) => ({ scale: slice(scale, start, end), lift: slice(lift, start, end) });

/** Levels for lanes that were made longer or shorter. A drawn line repeats then, and its levels do too. @returns {Levels} */
export function resizeLevels({ scale, lift }, length, repeats) {
  const fit = (line, v) => {
    const old = line.at(-1).t;
    return length <= old || repeats ? repeatPoints(line, length) : splice(flat(v, length), line, 0, old);
  };
  return { scale: fit(scale, 1), lift: fit(lift, 0) };
}

/**
 * From what the parts change a lane when they are used again.
 * @param {Song|undefined} song
 * @param {{id:string, points:Point[], recipe:object}} lane
 * @param {number} bar beats in a bar
 * @param {boolean} [isFresh] the whole line was generated after the parts were used, so nothing of them is left in it
 * @returns {{start:Start, levels:Levels, edited:boolean}} `levels`: those that the lane has now. `edited`: the lane was changed after the parts were used, or they were not used yet
 */
export function startOf(song, { id, points, recipe }, bar, isFresh = false) {
  const length = points.at(-1).t;
  const kept = new Map(song?.lines).get(id);
  const none = { scale: flat(1, length), lift: flat(0, length) };
  if (!kept || isFresh) return { start: { points, ref: none }, levels: none, edited: true };
  const repeats = recipe.method === 'drawn';
  const levels = resizeLevels(kept, length, repeats);
  let ref = resizeLevels({ scale: kept.refScale, lift: kept.refLift }, length, repeats);
  const [before, after] = [kept.before, kept.after].map((line) => repeatPoints(line, length));
  let line = before;
  let edited = false;
  for (let from = 0; from < length - 1e-6; from += bar) {
    const range = { start: from, end: Math.min(length, from + bar) };
    if (isAlike(points, after, range, 0.004)) continue;
    edited = true;
    line = splice(line, shifted(slice(points, range.start, range.end), from), range.start, range.end);
    ref = spliceLevels(ref, sliceLevels(levels, range), range);
  }
  return { start: { points: line, ref }, levels, edited };
}

/** Whether two lines look the same in some bars. */
export function isAlike(a, b, { start, end }, most = 0.012) {
  const steps = Math.ceil((end - start) * 8);
  return Array.from({ length: steps }, (_, i) => start + ((i + 0.43) * (end - start)) / steps).every((t) => Math.abs(valueAt(a, t) - valueAt(b, t)) <= most);
}

/**
 * Gives a line other levels.
 * @param {Start} start
 * @param {Levels} levels as long as the line
 * @param {{lo:number, hi:number}} options the lane's lowest and highest value
 * @returns {Point[]}
 */
export function relevel({ points, ref }, levels, { lo, hi }) {
  const length = points.at(-1).t;
  const by = (now, then) => (Math.abs(now - then) < 1e-3 ? 1 : now / Math.max(LOWEST, then));
  const mix = (v, scale, lift, oldScale, oldLift) => {
    const scaled = v > lo ? lo + (v - lo) * by(scale, oldScale) : v;
    return clamp01(scaled < hi ? hi - (hi - scaled) * by(1 - lift, 1 - oldLift) : scaled);
  };
  return tidyPattern(combineAll([points, levels.scale, levels.lift, ref.scale, ref.lift], mix, { length, budget: 990 }), length);
}

/** @param {Song} song @param {{id:string, start:Start, levels:Levels, after:Point[]}[]} changes @returns {Song} */
export function rememberLines(song, changes) {
  const lines = new Map(song.lines);
  for (const { id, start: { points, ref }, levels, after } of changes) lines.set(id, { before: points, refScale: ref.scale, refLift: ref.lift, after, ...levels });
  return { ...song, lines: [...lines] };
}

/** The start for a lane that got a new line in some bars: `base` is its value where the parts leave it as it is. @returns {Start} */
export const newStart = ({ points, ref }, base, range) => ({
  points: splice(points, shifted(flat(base, range.end - range.start), range.start), range.start, range.end),
  ref: spliceLevels(ref, { scale: flat(1, range.end - range.start), lift: flat(0, range.end - range.start) }, range),
});

// --- Files ---

/** Song parts from a file, or undefined when they cannot be used. `cleanPoints` gives null for a damaged line. @returns {Song|undefined} */
export function cleanSong(raw, lengthBeats, cleanPoints) {
  if (!Array.isArray(raw?.parts) || !Array.isArray(raw.roles)) return undefined;
  const parts = raw.parts.slice(0, 200).filter((part) => PARTS.some(({ id }) => id === part?.type) && Number.isFinite(part.start) && Number.isFinite(part.end))
    .map(({ type, start, end, name }) => ({ type, start, end, ...(typeof name === 'string' && name && { name: name.slice(0, 200) }) }));
  const roles = raw.roles.slice(0, 1000).filter((pair) => Array.isArray(pair) && typeof pair[0] === 'string' && ROLES.some(({ id }) => id === pair[1])).map(([id, role]) => [id, role]);
  const lines = (Array.isArray(raw.lines) ? raw.lines.slice(0, 1000) : []).filter((pair) => Array.isArray(pair) && typeof pair[0] === 'string' && pair[1])
    .map(([id, kept]) => [id, Object.fromEntries(LINES.map((name) => [name, Array.isArray(kept[name]) ? cleanPoints(kept[name], kept[name].at(-1)?.t) : null]))])
    .filter(([, kept]) => LINES.every((name) => kept[name]));
  return { parts: cut(parts, 0, lengthBeats).sort((a, b) => a.start - b.start), roles, keep: raw.keep === true, ...(Number.isFinite(raw.seed) && { seed: raw.seed }), ...(lines.length && { lines }) };
}
