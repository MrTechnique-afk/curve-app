/**
 * Shapes that the user saved from a line. A shape has no range and no parameter of its own: it goes from 0 to 1 and
 * takes the lowest and highest value of the lane it is used on.
 */
import { slice, splice } from './curve.mjs';
import { keepLocked, repeatPoints, stepCount, tidyPoints } from './lanes.mjs';
import { canRepeat, doesLoop, loopLength } from './loops.mjs';
import { cleanPoints, own, text } from './session.mjs';

const FLAT = 0.005;
const [SHORTEST, LONGEST] = [0.125, 16384];

/** @typedef {{version:1, kind:'shape', name:string, lengthBeats:number, points:object[]}} Shape */

/**
 * @param {{start:number, end:number}|null} [range] only these beats of the lane. Without them, a lane that repeats gives one repeat.
 * @returns {Shape|null} null when the line is flat
 */
export function makeShape(lane, name, session, range = null) {
  const end = doesLoop(lane, session) ? loopLength(lane, session.lengthBeats) : session.lengthBeats;
  const points = slice(lane.points, range?.start ?? 0, range?.end ?? end);
  const values = points.map((p) => p.v);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  if (max - min < FLAT) return null;
  return { version: 1, kind: 'shape', name, lengthBeats: points.at(-1).t, points: points.map((p) => ({ ...p, v: (p.v - min) / (max - min) })) };
}

/**
 * Gives a lane the shape, between its lowest and highest value. Over the whole lane the shape keeps its length and
 * repeats. In chosen bars it is stretched to fill them. Locked bars stay.
 * @param {{start:number, end:number}|null} [range]
 * @returns {object|null} null when the repeats need more points than a lane can have
 */
export function applyShape(shape, lane, session, range = null) {
  if (lane.locked) return lane;
  const { lo, hi } = lane.recipe;
  const { lengthBeats } = session;
  const steps = stepCount(lane.target);
  const points = shape.points.map((p) => ({ ...p, v: lo + p.v * (hi - lo) }));
  if (!range) {
    if (!canRepeat(points, lengthBeats)) return null;
    // The steps of a stepped control are found on the whole length, so that they fall on the grid.
    const line = tidyPoints(repeatPoints(points, lengthBeats, steps), lengthBeats, steps, lane.recipe.grid);
    const recipe = { ...lane.recipe, method: 'drawn', repeatBeats: shape.lengthBeats < lengthBeats ? shape.lengthBeats : 0 };
    return { ...lane, recipe, points: keepLocked(lane, line, session) };
  }
  const times = (range.end - range.start) / shape.lengthBeats;
  const placed = splice(lane.points, points.map((p) => ({ ...p, t: range.start + p.t * times })), range.start, range.end);
  const line = tidyPoints(placed, lengthBeats, steps, lane.recipe.grid);
  return { ...lane, points: keepLocked(lane, line, session) };
}

/** Reads a saved shape. Only known fields are copied. @returns {Shape|null} null when it is not a shape or damaged */
export function parseShape(raw) {
  if (own(raw, 'version') !== 1 || own(raw, 'kind') !== 'shape') return null;
  const lengthBeats = own(raw, 'lengthBeats');
  if (!(lengthBeats >= SHORTEST && lengthBeats <= LONGEST)) return null;
  const points = cleanPoints(own(raw, 'points'), lengthBeats);
  return points && { version: 1, kind: 'shape', name: text(own(raw, 'name')) || 'Untitled', lengthBeats, points };
}
