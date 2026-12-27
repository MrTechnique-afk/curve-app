// Turns the moves of a knob, recorded in real time, into a line with few points.
import { simplify } from './curve.mjs';

/** @typedef {import('./curve.mjs').Point} Point */
/** @typedef {{source:string, label:string, value:number, steps:number}} KnobMessage `value` is 0 to `steps` */

/** Knobs send whole steps from 0 to this. */
const STEPS = 127;
/** The fitted line may be this far from the recorded values. A step is 1/127, so the steps do not show. */
export const RECORD_TOLERANCE = 1.5 / STEPS;
/** Values that differ by no more than this belong to one slow move, however long the pause between them. */
const SLOW_MOVE = 2.5 / STEPS;
/** After a pause of this many seconds the knob was standing still. */
const PAUSE = 0.12;
/** A change of at least this much after a pause is a jump. A smaller one gets a short slope. */
const JUMP = 0.15;
const SLOPE = 0.05;

// --- Knobs ---

/**
 * Reads one MIDI message: a control change, or the pitch bend that a joystick sends.
 * @param {ArrayLike<number>|null|undefined} data
 * @returns {KnobMessage|null} null for everything else, such as notes
 */
export function readMidi(data) {
  if (!data || data.length < 3) return null;
  const [status, first, second] = [data[0], data[1], data[2]];
  const channel = (status & 0x0f) + 1;
  const kind = status & 0xf0;
  // From 120 on these are commands such as "all notes off".
  if (kind === 0xb0 && first < 120) return { source: `cc ${channel} ${first}`, label: `control ${first}, channel ${channel}`, value: second, steps: STEPS };
  if (kind === 0xe0) return { source: `bend ${channel}`, label: `pitch bend, channel ${channel}`, value: first + second * 128, steps: 16383 };
  return null;
}

/**
 * Follows the first knob that moves and ignores the others.
 * A knob sends its position, or only steps up and down (1 and 127, as an MPK mini does when it is set to relative).
 * @param {{mode?:'auto'|'position'|'steps', level?:number}} [options] `level`: where a knob that sends steps begins
 */
export function createKnob({ mode = 'auto', level = 0.5 } = {}) {
  let chosen = mode;
  /** @type {KnobMessage|null} */
  let last = null;
  let sendsSteps = mode === 'steps';
  let decided = mode !== 'auto';
  let now = level;
  /** True once a value came that no knob sends as a step, however fast it turns. */
  let isPosition = false;

  const isEdge = ({ value }) => value === 1 || value === STEPS;
  const move = ({ value }) => { now = Math.min(1, Math.max(0, now + (value < 64 ? value : value - 128) / STEPS)); };

  /** @param {KnobMessage|null} message @returns {number|null} the level from 0 to 1, or null when it says nothing yet */
  function take(message) {
    if (!message || (last && message.source !== last.source)) return null;
    const before = last;
    last = message;
    if (message.steps !== STEPS) decided = true;
    if (message.value > 16 && message.value < 112) isPosition = true;
    if (!decided) {
      // A position hardly ever goes from one end straight to the other, or repeats. So two such values are steps.
      if (isEdge(message) && !before) return null;
      sendsSteps = isEdge(message) && isEdge(before);
      decided = true;
      if (sendsSteps) move(before);
    } else if (chosen === 'auto' && !sendsSteps && !isPosition && message.steps === STEPS && before && before.value === message.value && isEdge(message)) {
      sendsSteps = true;
    }
    if (sendsSteps && message.steps === STEPS) move(message);
    else now = message.value / message.steps;
    return now;
  }

  return {
    take,
    /** The knob that is followed, or null before one has moved. */
    get label() { return last && decided ? last.label : null; },
    get sendsSteps() { return sendsSteps; },
    /** Changes how the knob is read. @param {'auto'|'position'|'steps'} to */
    setMode(to) { chosen = to; decided = to !== 'auto'; sendsSteps = to === 'steps'; isPosition = false; if (to === 'auto') last = null; },
    /** Forgets the knob, so that the next one that moves is followed. */
    forget() { last = null; decided = chosen !== 'auto'; sendsSteps = chosen === 'steps'; isPosition = false; },
    /** Where steps continue from, for example after the slider on the page was moved. */
    setLevel(to) { now = to; },
  };
}

// --- One recording ---

/**
 * One recording. Times are in milliseconds, from any clock that only goes forward.
 * @param {{tempo:number, beats:number, countIn:number, onMove?:boolean, now:number, level:number}} options
 *   `beats`: length in quarter notes; `countIn`: quarter notes before it starts; `onMove`: start at the first move instead
 */
export function createTake({ tempo, beats, countIn, onMove = false, now, level }) {
  const beatMs = 60000 / tempo;
  let start = onMove ? null : now + countIn * beatMs;
  let first = level;
  /** @type {{t:number, v:number}[]} */
  const moves = [];
  const beatAt = (time) => (time - start) / beatMs;

  return {
    /** @param {number} v 0..1 @param {number} time */
    add(v, time) {
      if (start === null) start = time;
      const t = beatAt(time);
      if (t <= 0 && !onMove) first = v;
      else if (t < beats) moves.push({ t, v });
    },
    /** `beat` is negative during the count-in. @returns {{phase:'waiting'|'count-in'|'recording'|'done', beat:number}} */
    at(time) {
      if (start === null) return { phase: 'waiting', beat: 0 };
      const beat = beatAt(time);
      return { phase: beat < 0 ? 'count-in' : beat < beats ? 'recording' : 'done', beat };
    },
    get moved() { return moves.length > 0; },
    /** The line so far, up to a beat, with every recorded value. */
    lineTo: (beat) => recordedLine(moves, { first, beats: Math.min(beats, Math.max(beat, 1e-3)), beatsPerSecond: tempo / 60 }),
    /** The whole recording in few points. */
    finish: () => simplify(recordedLine(moves, { first, beats, beatsPerSecond: tempo / 60 }), { tolerance: RECORD_TOLERANCE }),
  };
}

/**
 * Recorded values as points. Slow moves become slopes between the steps. A value that changes a lot after a pause
 * holds until then, because the knob stood still.
 * @param {{t:number, v:number}[]} moves in order
 * @param {{first:number, beats:number, beatsPerSecond:number}} options `first`: the level at the start
 * @returns {Point[]}
 */
export function recordedLine(moves, { first, beats, beatsPerSecond }) {
  /** @type {Point[]} */
  const points = [{ t: 0, v: first, join: 'line' }];
  for (const { t, v } of moves) {
    if (t >= beats) break;
    const last = points.at(-1);
    if (t - last.t < 1e-6) { last.v = v; continue; }
    const change = Math.abs(v - last.v);
    const stoodStill = change > SLOW_MOVE && t - last.t > PAUSE * beatsPerSecond;
    if (stoodStill && change >= JUMP) { points.push({ t, v, join: 'hold' }); continue; }
    if (stoodStill) points.push({ t: t - SLOPE * beatsPerSecond, v: last.v, join: 'line' });
    points.push({ t, v, join: 'line' });
  }
  points.push({ t: beats, v: points.at(-1).v, join: 'line' });
  return points;
}
