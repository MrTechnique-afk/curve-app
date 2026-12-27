// Lines for the parts of a song: levels for a verse or a break, a build that rises, a cut at the drop. One set of parts
// shapes many lanes, on any track, and each lane has a way of going along with it.
import { tidyPattern } from './pattern.mjs';
import { rng } from './random.mjs';

/** @typedef {import('./curve.mjs').Point} Point */
/** @typedef {{type:string, beats:number, name?:string}} Part a stretch of the song. `name` is what Live calls it */

/** `energy`: how much happens at the start and at the end of the part. A build goes higher than the drop, so that the drop is a cut. */
export const PARTS = [
  { id: 'intro', label: 'Intro', energy: [0.15, 0.35] },
  { id: 'verse', label: 'Verse', energy: [0.45, 0.5] },
  { id: 'build', label: 'Build', energy: [0.3, 1] },
  { id: 'drop', label: 'Drop', energy: [0.75, 0.7] },
  { id: 'break', label: 'Break', energy: [0.25, 0.2] },
  { id: 'outro', label: 'Outro', energy: [0.5, 0.05] },
];

/** The ways in which a lane goes along with the song. */
export const ROLES = [
  { id: 'up', label: 'Up with the energy, cut at the drop' },
  { id: 'down', label: 'Down with the energy' },
  { id: 'build', label: 'Rise only in builds, then back' },
  { id: 'gap', label: 'Lowest just before a drop' },
  { id: 'none', label: 'Leave this lane as it is' },
];

const partOf = (id) => PARTS.find((part) => part.id === id) ?? PARTS[1];

/** @param {string} name such as the name of a locator @returns {string} the id of the part it most likely means */
export function partFromName(name) {
  const words = String(name).toLowerCase();
  const found = [
    ['build', /build|riser?\b|pre.?(?:drop|chorus|hook)|lift|tension/], ['intro', /intro|start/], ['outro', /outro|\bend\b|ending|fade/],
    ['break', /break|bridge|down|interlude|quiet/], ['drop', /drop|chorus|hook|peak|main|refrain/], ['verse', /verse|groove|part|theme/],
  ].find(([, pattern]) => pattern.test(words));
  return found?.[0] ?? 'verse';
}

/** What fits a control best, going by its name. The person can choose another. */
export function roleOf({ paramName, deviceName, key, quantized }) {
  if (quantized) return 'none';
  const end = key.split('/').at(-1);
  if (end === 'pan' || /\bpan\b|balance/i.test(paramName)) return 'none';
  if (/^send\d/.test(end)) return 'build';
  if (end === 'volume' || /volume|\bgain\b|output/i.test(paramName)) return 'gap';
  const name = `${paramName} ${deviceName ?? ''}`;
  if (/high.?pass|\bhp\b|low.?cut|lo.?cut|resonance|\bres\b|noise|riser|transpose|pitch|feedback/i.test(paramName)) return 'build';
  return /reverb|delay|echo|throw/i.test(name) ? 'build' : 'up';
}

/**
 * Parts from Live's locators.
 * @param {{name:string, beat:number}[]} locators
 * @param {{startBeat:number, lengthBeats:number}} range the part of the Arrangement that the lanes cover
 * @returns {Part[]} they fill the range. Empty without a locator inside it
 */
export function partsFromLocators(locators, { startBeat, lengthBeats }) {
  const end = startBeat + lengthBeats;
  const sorted = [...locators].sort((a, b) => a.beat - b.beat);
  if (!sorted.some(({ beat }) => beat >= startBeat - 0.01 && beat < end - 0.01)) return [];
  const starts = sorted.map(({ name, beat }, i) => ({ name, from: Math.max(startBeat, beat), to: Math.min(end, sorted[i + 1]?.beat ?? end) }))
    .filter(({ from, to }) => to - from > 0.01);
  if (starts[0].from > startBeat + 0.01) starts.unshift({ name: '', from: startBeat, to: starts[0].from, first: true });
  return starts.map(({ name, from, to, first }) => ({ type: first ? 'intro' : partFromName(name), beats: to - from, ...(name && { name }) }));
}

/**
 * Parts to begin with, when nothing is known about the song.
 * @param {number} lengthBeats
 * @param {number} bar beats in a bar
 * @returns {Part[]}
 */
export function suggestParts(lengthBeats, bar) {
  const bars = lengthBeats / bar;
  if (bars < 8) return [{ type: 'build', beats: lengthBeats }];
  const unit = 2 ** Math.floor(Math.log2(bars / 4));
  const types = bars / unit >= 7 ? ['intro', 'verse', 'build', 'drop', 'break', 'build', 'drop'] : ['verse', 'build', 'drop'];
  const parts = types.map((type) => ({ type, beats: unit * bar }));
  parts.at(-1).beats += lengthBeats - parts.length * unit * bar;
  return parts;
}

/**
 * The line of one lane over all parts, from 0 to 1. For the role `build` it is how far a lane goes from its usual level to its highest value.
 * @param {Part[]} parts
 * @param {string} role
 * @param {{bar:number, seed?:number, lane?:string}} options with another seed the builds rise in another way.
 *   Lanes with different names rise in the same way, but not all as steeply
 * @returns {Point[]}
 */
export function songLine(parts, role, { bar, seed = 0, lane = '' }) {
  const random = rng(seed);
  const steepness = 0.2 + 0.45 * random.fork(lane).next();
  /** @type {Point[]} */
  const points = [];
  let start = 0;
  parts.forEach((part, i) => {
    const end = start + part.beats;
    const next = parts[i + 1];
    const [from, to] = levels(part.type, role);
    points.push({ t: start, v: from, join: points.length ? 'hold' : 'line' });
    if (role === 'gap') points.push(...gapLine({ start, end, to, beforeDrop: next?.type === 'drop' || (!next && part.type === 'build'), bar }));
    else if (part.type === 'build') points.push(...rise({ start, end, from, to, bar, kind: random.fork(i).next(), steepness }));
    else {
      const [after] = next ? levels(next.type, role) : [to];
      // A drop and what comes after a build start at once. Other changes take a bar.
      const glide = next && next.type !== 'drop' && Math.abs(after - to) > 0.01 ? Math.min(bar, part.beats / 2) : 0;
      if (glide) points.push({ t: end - glide, v: to, join: 'line' }, { t: end, v: after, join: 'bend', bend: after > to ? -0.3 : 0.3 });
      else points.push({ t: end, v: to, join: 'line' });
    }
    start = end;
  });
  return tidyPattern(points, start);
}

/** The value at the start and at the end of a part. */
function levels(type, role) {
  const { energy: [from, to] } = partOf(type);
  if (role === 'down') return [1 - from, 1 - to];
  if (role === 'gap') return type === 'outro' ? [1, 0] : [1, 1];
  if (role === 'build') return type === 'build' ? [0, 1] : [0, 0];
  return [from, to];
}

/** A build rises in one curve, in one that starts late, or bar by bar. */
function rise({ start, end, from, to, bar, kind, steepness }) {
  const bend = steepness * (to > from ? -1 : 1);
  const bars = Math.round((end - start) / bar);
  if (kind < 0.2 && bars >= 4) {
    return Array.from({ length: bars }, (_, i) => {
      const t0 = start + i * bar;
      const t1 = i === bars - 1 ? end : t0 + bar;
      const level = (x) => from + (to - from) * x * (0.4 + 0.6 * x);
      return [...(i ? [{ t: t0, v: level(i / bars) + (level((i + 1) / bars) - level(i / bars)) * 0.4, join: 'hold' }] : []), { t: t1, v: level((i + 1) / bars), join: 'line' }];
    }).flat();
  }
  if (kind < 0.45) {
    const middle = start + (end - start) / 2;
    return [{ t: middle, v: from + (to - from) * 0.2, join: 'line' }, { t: end, v: to, join: 'bend', bend }];
  }
  return [{ t: end, v: to, join: 'bend', bend }];
}

/** Stays up, and goes to the lowest value for the last beat before a drop, or the last two of a long part. */
function gapLine({ start, end, to, beforeDrop, bar }) {
  if (!beforeDrop) return [{ t: end, v: to, join: to < 1 ? 'bend' : 'line', bend: -0.2 }];
  const gap = Math.min((end - start) / 2, end - start >= 8 * bar ? bar / 2 : bar / 4);
  return [{ t: end - gap, v: 1, join: 'line' }, { t: end - gap, v: 0, join: 'hold' }, { t: end, v: 0, join: 'line' }];
}

/**
 * A new line for a lane, between its lowest and highest value.
 * @param {Point[]} song from songLine
 * @param {{lo:number, hi:number, usual?:number|null}} options `usual`: only for the role `build`, the level outside the builds
 * @returns {Point[]}
 */
export function applySong(song, { lo, hi, usual = null }) {
  const low = usual ?? lo;
  return song.map((p) => ({ ...p, v: low + p.v * (hi - low) }));
}
