// Lines that follow the notes of a clip, such as a dip on every kick.
import { slice } from './curve.mjs';

/** @typedef {import('./curve.mjs').Point} Point */
/** @typedef {{t:number, pitch:number, velocity:number, length:number}} Note `t` and `length` in beats, `velocity` 1..127 */

export const FOLLOW_SHAPES = [
  { id: 'dip', label: 'Dip on each note, then recover' },
  { id: 'hit', label: 'Jump up on each note, then fall back' },
  { id: 'pitch', label: 'Level follows how high the note is' },
  { id: 'velocity', label: 'Level follows how hard the note is played' },
];
const SAME_TIME = 1e-4;

/**
 * A line from 0 to 1 that follows notes. The clip repeats until the line is full, as it does in Live.
 * @param {Note[]} notes from the start of the clip's loop
 * @param {{shape:string, clipBeats:number, lengthBeats:number, beats?:number, bend?:number, byVelocity?:boolean}} options
 *   `beats`: how long a dip or a hit takes; `bend`: -1 = slow at first, 1 = fast at first; `byVelocity`: softer notes move it less
 * @returns {Point[]|null} null without notes
 */
export function followNotes(notes, { shape, clipBeats, lengthBeats, beats = 1, bend = 0, byVelocity = false }) {
  const inClip = notes.filter((note) => note.t >= 0 && note.t < clipBeats);
  if (!inClip.length) return null;
  const isLevel = shape === 'pitch' || shape === 'velocity';
  const hits = repeated(isLevel ? levels(inClip, shape) : strengths(inClip, byVelocity), clipBeats, lengthBeats);
  if (isLevel) return slice(steps(hits, lengthBeats), 0, lengthBeats);
  const dips = slice(recoveries(hits, { beats, bend, end: lengthBeats }), 0, lengthBeats);
  return shape === 'dip' ? dips : dips.map((p) => ({ ...p, v: 1 - p.v, ...(p.join === 'bend' && { bend: -p.bend }) }));
}

/** One entry for each time. Of notes that start together, the one with the highest value counts. */
function together(notes, valueOf) {
  const hits = [];
  for (const note of [...notes].sort((a, b) => a.t - b.t)) {
    const last = hits.at(-1);
    if (last && note.t - last.t < SAME_TIME) last.value = Math.max(last.value, valueOf(note));
    else hits.push({ t: note.t, value: valueOf(note) });
  }
  return hits;
}

function strengths(notes, byVelocity) {
  const loudest = Math.max(...notes.map((note) => note.velocity));
  return together(notes, (note) => (byVelocity ? note.velocity / loudest : 1));
}

/** The lowest note or softest hit is 0 and the highest is 1. */
function levels(notes, field) {
  const hits = together(notes, (note) => note[field]);
  const values = hits.map((hit) => hit.value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return hits.map((hit) => ({ ...hit, value: high > low ? (hit.value - low) / (high - low) : 1 }));
}

/** Starts one round early, because the last notes of the clip still count when it starts again. */
function repeated(hits, clipBeats, lengthBeats) {
  const rounds = Math.ceil(lengthBeats / clipBeats) + 1;
  return Array.from({ length: rounds }, (_, i) => hits.map((hit) => ({ ...hit, t: hit.t + (i - 1) * clipBeats }))).flat()
    .filter((hit) => hit.t < lengthBeats - SAME_TIME);
}

function steps(hits, end) {
  const points = hits.map(({ t, value }, i) => ({ t, v: value, join: i ? 'hold' : 'line' }));
  return [...points, { t: end, v: hits.at(-1).value, join: 'hold' }];
}

/** At 1, drops by the strength of each hit, and goes back to 1. The next hit can cut that short. */
function recoveries(hits, { beats, bend, end }) {
  /** @type {Point[]} */
  const points = [{ t: hits[0].t, v: 1 - hits[0].value, join: 'line' }];
  hits.forEach(({ t, value }, i) => {
    const low = 1 - value;
    if (i) points.push({ t, v: low, join: 'hold' });
    const space = (hits[i + 1]?.t ?? Math.max(end, t + beats)) - t;
    const back = [{ t: 0, v: low, join: 'line' }, { t: beats, v: 1, ...(bend ? { join: 'bend', bend } : { join: 'line' }) }];
    points.push(...(beats <= space ? back : slice(back, 0, space)).slice(1).map((p) => ({ ...p, t: p.t + t })));
  });
  const last = points.at(-1);
  if (last.t < end) points.push({ t: end, v: last.v, join: 'line' });
  return points;
}
