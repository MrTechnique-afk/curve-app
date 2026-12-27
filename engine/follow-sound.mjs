// Lines that follow a sound: its loudness, its bass, its brightness or its hits. audio.mjs measures the sound.
import { slice } from './curve.mjs';
import { fitBends } from './fit.mjs';
import { followNotes } from './follow.mjs';
import { MAX_POINTS, repeatPoints } from './lanes.mjs';

/** @typedef {import('./curve.mjs').Point} Point */
/** @typedef {import('./audio.mjs').Heard} Heard */

export const SOUND_SHAPES = [
  { id: 'loud', label: 'Follow how loud it is' },
  { id: 'low', label: 'Follow how loud its bass is' },
  { id: 'bright', label: 'Follow how bright it is' },
  { id: 'dip', label: 'Dip on each hit, then recover' },
  { id: 'hit', label: 'Jump up on each hit, then fall back' },
];
export const isHits = (shape) => shape === 'dip' || shape === 'hit';

/** Quieter than this is silence. */
const SILENT_DB = -70;
const LEAST_SPAN_DB = 6;
/** More points than this for each beat are hard to edit by hand. */
const POINTS_PER_BEAT = 6;

/**
 * A line from 0 to 1 that follows a sound. A sound shorter than the lane repeats.
 * @param {Heard} heard
 * @param {{shape:string, lengthBeats:number, smooth?:number, range?:number, opposite?:boolean, lowOnly?:boolean, beats?:number, bend?:number, byStrength?:boolean}} options
 *   `smooth`: beats that a level takes to fall; `range`: how many dB below its loudest the sound is at 0; `opposite`: down where the sound goes up;
 *   `lowOnly`: only kicks and other low hits; `beats`, `bend`: as for notes; `byStrength`: softer hits move it less
 * @returns {Point[]|null} null when there is nothing to follow
 */
export function followSound(heard, { shape, lengthBeats, smooth = 0.25, range = 36, opposite = false, lowOnly = false, beats = 1, bend = 0, byStrength = false }) {
  if (isHits(shape)) {
    const notes = heard.hits.filter((hit) => hit.low || !lowOnly).map((hit) => ({ t: hit.t, pitch: 60, velocity: Math.max(1, 127 * hit.strength), length: 0.1 }));
    return followNotes(notes, { shape, clipBeats: heard.lengthBeats, lengthBeats, beats, bend, byVelocity: byStrength });
  }
  const levels = shape === 'bright' ? brightness(heard) : loudness(heard[shape], range);
  if (!levels) return null;
  const line = smoothed(levels, smooth / heard.step);
  return toPoints((opposite ? line.map((v) => 1 - v) : line), heard, lengthBeats);
}

/** The value below which a share of the list lies. */
function percentile(list, share) {
  const sorted = Float32Array.from(list).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function loudness(decibels, range) {
  const sounding = decibels.filter((x) => x > SILENT_DB);
  if (!sounding.length) return null;
  // One click must not push the rest of the sound down.
  const top = percentile(sounding, 0.98);
  // A held sound that only swells a little still uses the whole range of the lane.
  const span = Math.max(LEAST_SPAN_DB, Math.min(range, top - percentile(decibels, 0.02)));
  return decibels.map((x) => Math.min(1, Math.max(0, (x - top + span) / span)));
}

/** Silence and noise far below the sound have no brightness of their own, so there the last one stays. */
function brightness({ bright: measured, loud }) {
  const top = percentile(loud, 0.98);
  const bright = measured.map((x, i) => (loud[i] > top - 40 ? x : NaN));
  const known = bright.filter((x) => !Number.isNaN(x));
  if (!known.length) return null;
  const [low, high] = [percentile(known, 0.03), percentile(known, 0.97)];
  let last = bright.find((x) => !Number.isNaN(x));
  return bright.map((x) => {
    if (!Number.isNaN(x)) last = x;
    return high - low > 0.05 ? Math.min(1, Math.max(0, (last - low) / (high - low))) : 0.5;
  });
}

/** Rises at once and falls slowly, then rounds the corners a little. The sound is taken as a loop. */
function smoothed(levels, steps) {
  const count = levels.length;
  const fall = 1 - Math.exp(-1 / Math.max(0.5, steps / 2));
  const held = new Float32Array(count);
  let now = 0;
  // The second round starts from where the first one ended.
  for (let i = 0; i < 2 * count; i++) {
    const v = levels[i % count];
    now = v > now ? v : now + (v - now) * fall;
    held[i % count] = now;
  }
  return average(average(held, Math.max(1, steps / 8)), Math.max(1, steps / 8));
}

/** Each value becomes the mean of those up to `reach` before and after it. */
function average(values, reach) {
  const r = Math.min(Math.round(reach), Math.floor((values.length - 1) / 2));
  const count = values.length;
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += values[(i + count) % count];
  return values.map((_, i) => {
    const mean = sum / (2 * r + 1);
    sum += values[(i + r + 1) % count] - values[(i - r + count) % count];
    return Math.min(1, Math.max(0, mean));
  });
}

function toPoints(values, { step, lengthBeats: soundBeats }, lengthBeats) {
  const end = Math.min(soundBeats, lengthBeats);
  const f = (t) => {
    const at = Math.min(values.length - 1, t / step);
    const i = Math.min(values.length - 2, Math.floor(at));
    return values[i] + (values[i + 1] - values[i]) * (at - i);
  };
  const rounds = Math.ceil(lengthBeats / end - 1e-6);
  const most = Math.max(4, Math.min(Math.floor((MAX_POINTS - 10) / rounds) - 2, Math.ceil(POINTS_PER_BEAT * end) + 8));
  let points;
  for (let tolerance = 0.02; tolerance < 0.6; tolerance *= 1.35) {
    points = fitBends(f, { start: 0, end, tolerance, maxPoints: Infinity });
    if (points.length <= most) break;
  }
  if (points.length > most) points = [{ t: 0, v: f(0), join: 'line' }, { t: end, v: f(end), join: 'line' }];
  return end < lengthBeats ? repeatPoints(points, lengthBeats) : slice(points, 0, lengthBeats);
}

/** Quieter than this counts as silence, in dB. */
const AUDIBLE = -60;

/**
 * Where a sound can be heard, in whole beats. A bar line that is one beat away is used instead.
 * @param {import('./audio.mjs').Heard} heard
 * @param {number} bar beats in a bar. A silence shorter than this is part of the sound
 * @returns {{start:number, end:number}[]} in order
 */
export function soundStretches({ loud, step, lengthBeats }, bar) {
  const stretches = [];
  for (let i = 0; i < loud.length && i * step < lengthBeats - 1e-6; i++) {
    if (!(loud[i] > AUDIBLE)) continue;
    const start = Math.floor(i * step + 1e-6);
    const last = stretches.at(-1);
    if (last && start - last.end < bar) last.end = Math.max(last.end, start + 1);
    else stretches.push({ start, end: start + 1 });
  }
  const near = (t, line) => (Math.abs(t - line) <= 1 ? line : t);
  return stretches.map(({ start, end }) => ({ start: near(start, Math.floor(start / bar) * bar), end: Math.min(lengthBeats, near(end, Math.ceil(end / bar) * bar)) }));
}

/** The outline of a sound for a picture: heights from 0 to 1, one for each column. */
export function soundOutline({ loud, step, lengthBeats }, columns) {
  return Array.from({ length: columns }, (_, x) => {
    const [from, to] = [x, x + 1].map((n) => Math.floor((n * lengthBeats) / columns / step));
    let most = AUDIBLE;
    for (let i = from; i < Math.min(loud.length, Math.max(to, from + 1)); i++) most = Math.max(most, loud[i]);
    return Math.min(1, 1 - most / AUDIBLE);
  });
}
