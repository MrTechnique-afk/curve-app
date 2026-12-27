/**
 * Lanes that repeat a stretch from their start, such as 3 bars in a clip of 4. The length of the stretch is
 * `recipe.repeatBeats`. All repeats are stored as ordinary points, so writing needs nothing extra.
 */
import { simplify, slice, splice, valueAt, valueBefore } from './curve.mjs';
import { isAsGenerated, regenerate, repeatPoints, stepCount } from './lanes.mjs';

const SAME_VALUE = 0.002;
const SAME_TIME = 1e-6;
const READINGS = 96;
const MAX_POINTS = 1000;
/** The shortest loop, a 1/32 note. */
export const SHORTEST_LOOP = 0.125;

/** @returns {number} beats, or 0 when the lane does not repeat within its length */
export function loopLength({ recipe }, lengthBeats) {
  const { repeatBeats } = recipe;
  return repeatBeats >= SHORTEST_LOOP && repeatBeats < lengthBeats - SAME_TIME ? repeatBeats : 0;
}

/** True when every repeat has the same line. Locked bars may differ. */
export function doesLoop(lane, { lengthBeats }) {
  const loop = loopLength(lane, lengthBeats);
  if (!loop) return false;
  const isLocked = (t) => lane.lockedRanges.some(({ start, end }) => t >= start && t < end);
  for (let i = 0; i < READINGS; i += 1) {
    let v = null;
    for (let t = ((i + 0.37) / READINGS) * loop; t < lengthBeats; t += loop) {
      if (isLocked(t)) continue;
      const here = valueAt(lane.points, t);
      if (v === null) v = here;
      else if (Math.abs(here - v) > SAME_VALUE) return false;
    }
  }
  return true;
}

const countOf = (loop, lengthBeats) => Math.ceil(lengthBeats / loop - SAME_TIME);

/** True when this many repeats fit in a lane. Each one can need one point more, for the jump back to the start. */
export const canRepeat = (once, lengthBeats) => (once.length + 1) * countOf(once.at(-1).t, lengthBeats) <= MAX_POINTS;

/**
 * One repeat of a looped lane, from time 0. Locked bars can have a line of their own, which must not go into the other
 * repeats, so for those bars it takes `source`'s line in a repeat where they are not locked.
 * @param {object[]} points the line to take repeat `k` from
 */
function oneRepeat(points, k, { lane: { points: source, lockedRanges }, loop, lengthBeats }) {
  const from = k * loop;
  const to = Math.min(lengthBeats, from + loop);
  let once = slice(points, from, to);
  for (const range of lockedRanges) {
    const [start, end] = [Math.max(range.start, from) - from, Math.min(range.end, to) - from];
    if (end - start < SAME_TIME) continue;
    const isFree = (n) => n * loop + end <= lengthBeats + SAME_TIME
      && !lockedRanges.some((r) => r.start < n * loop + end - SAME_TIME && r.end > n * loop + start + SAME_TIME);
    const free = Array.from({ length: countOf(loop, lengthBeats) }, (_, n) => n).find(isFree);
    if (free !== undefined) once = splice(once, slice(source, free * loop, Math.min(lengthBeats, (free + 1) * loop)), start, end);
  }
  return once;
}

/**
 * Turns the setting off for a line without a method that does not repeat. Curve 0.3.0 left the setting of an earlier
 * method in drawn lines, where it did nothing.
 */
export function withoutUnusedLoop(lane, session) {
  const { recipe } = lane;
  if (recipe.method !== 'drawn' || !recipe.repeatBeats || doesLoop(lane, session)) return lane;
  return { ...lane, recipe: { ...recipe, repeatBeats: 0 } };
}

/** The lane with `once` repeated over its whole length, or null when that takes too many points. Locked bars stay. */
function fill(lane, once, { lengthBeats }) {
  if (!canRepeat(once, lengthBeats)) return null;
  // Bending the line towards the locked bars would make the repeats different, so it starts and stops at them.
  const old = lane.points.at(-1).t;
  let points = repeatPoints(once, lengthBeats, stepCount(lane.target));
  for (const { start, end } of lane.lockedRanges) {
    if (start < old) points = splice(points, lane.points, start, Math.min(end, old));
  }
  return points.length > MAX_POINTS ? null : { ...lane, points };
}

/**
 * Makes the lane repeat its first `beats`, or stops that with 0. The line then stays as it is.
 * A line that is still as its method made it is worked out again.
 * @returns {object|null} null when the repeats need more points than a lane can have
 */
export function setLoop(lane, beats, session) {
  if (lane.locked || lane.recipe.repeatBeats === beats) return lane;
  const next = { ...lane, recipe: { ...lane.recipe, repeatBeats: beats } };
  const loop = loopLength(next, session.lengthBeats);
  if (lane.recipe.method !== 'drawn' && isAsGenerated(lane, session)) {
    if (!loop) return regenerate(next, session);
    const made = regenerate({ ...next, lockedRanges: [] }, session);
    // A method makes the stretch longer when the repeats would need too many points.
    if (!doesLoop(made, session)) return null;
    return lane.lockedRanges.length ? fill(next, slice(made.points, 0, loop), session) : made;
  }
  return loop ? fill(next, slice(lane.points, 0, loop), session) : next;
}

/**
 * Plays a looped lane slower or faster by making its loop longer or shorter.
 * @param {number} factor 2 takes twice as long
 * @returns {object|null} null when the lane does not loop, or the new loop would be too short or too full
 */
export function stretchLoop(lane, factor, session) {
  const loop = loopLength(lane, session.lengthBeats);
  if (lane.locked || !loop || !doesLoop(lane, session)) return null;
  const beats = loop * factor;
  if (beats < SHORTEST_LOOP) return null;
  const once = oneRepeat(lane.points, 0, { lane, loop, lengthBeats: session.lengthBeats }).map((p) => ({ ...p, t: p.t * factor }));
  const next = { ...lane, recipe: { ...lane.recipe, repeatBeats: beats } };
  return fill(next, beats > session.lengthBeats ? slice(once, 0, session.lengthBeats) : once, session);
}

/** A longer lane goes on with its loop where the old end cuts it. Null when `resizeLane` can do it. */
export function lengthenLoop(lane, session, lengthBeats) {
  if (lengthBeats <= session.lengthBeats || !doesLoop(lane, session)) return null;
  const loop = loopLength(lane, session.lengthBeats);
  if (isAsGenerated(lane, session)) {
    // With more repeats a method can have fewer points for each one. The loop must not get another line because of that.
    const longer = { ...session, lengthBeats };
    const made = regenerate({ ...lane, locked: false, lockedRanges: [] }, longer);
    if (!lane.lockedRanges.length && doesLoop(made, longer) && isSameLine(slice(made.points, 0, loop), slice(lane.points, 0, loop))) return { ...lane, points: made.points };
  }
  const once = oneRepeat(lane.points, 0, { lane, loop, lengthBeats: session.lengthBeats });
  for (const tolerance of [0, 0.005, 0.01, 0.02, 0.05, 0.1]) {
    const filled = fill(lane, tolerance ? simplify(once, { tolerance }) : once, { lengthBeats });
    if (filled) return filled;
  }
  return null;
}

/**
 * A longer session in which every lane plays what it played before, again and again. Clips in Live do the same.
 * @param {number} lengthBeats a multiple of the present length
 * @returns {object|null} null when the repeats need more points than a lane can have
 */
export function repeatSession(session, lengthBeats) {
  const lanes = session.lanes.map((lane) => {
    if (doesLoop(lane, session)) return lengthenLoop(lane, session, lengthBeats);
    const next = { ...lane, recipe: { ...lane.recipe, repeatBeats: session.lengthBeats } };
    return canRepeat(lane.points, lengthBeats) ? { ...next, points: repeatPoints(lane.points, lengthBeats, stepCount(lane.target)) } : null;
  });
  return lanes.includes(null) ? null : { ...session, lengthBeats, lanes };
}

/** True when a lane plays the same in a shorter clip as over its whole length. */
export function fitsClip(lane, session, clipBeats) {
  const loop = loopLength(lane, session.lengthBeats);
  const times = clipBeats / loop;
  return clipBeats < session.lengthBeats && loop > 0 && Math.abs(times - Math.round(times)) < SAME_TIME && doesLoop(lane, session);
}

/**
 * After an edit of a looped lane, gives every repeat the line of the one that was edited.
 * A lane whose repeats were different already is left alone.
 */
function spreadEdit(before, after, session) {
  const { lengthBeats } = session;
  const loop = loopLength(after, lengthBeats);
  if (!loop || !doesLoop(before, session)) return after;
  const stretch = (points, k) => slice(points, k * loop, Math.min(lengthBeats, (k + 1) * loop));
  const edited = Array.from({ length: countOf(loop, lengthBeats) }, (_, k) => k)
    .find((k) => !isSameLine(stretch(before.points, k), stretch(after.points, k)));
  if (edited === undefined) return after;
  const place = { lane: before, loop, lengthBeats };
  let once = oneRepeat(after.points, edited, place);
  // The last repeat can be cut off by the end of the lane. The rest then comes from the first one.
  if (once.at(-1).t < loop - SAME_TIME) once = splice(oneRepeat(before.points, 0, place), once, 0, once.at(-1).t);
  once = moveSeam(once, before.points, after.points, edited, loop, lengthBeats);
  return fill(after, once, session) ?? after;
}

/** A point where one repeat ends and the next starts belongs to both, so moving it must not leave a jump there. */
function moveSeam(once, before, after, k, loop, lengthBeats) {
  const seam = (k + 1) * loop;
  if (seam > lengthBeats - SAME_TIME) return once;
  const joined = (points) => Math.abs(valueAt(points, seam) - valueBefore(points, seam)) < SAME_VALUE;
  if (!joined(before) || !joined(after) || Math.abs(valueAt(before, seam) - valueAt(after, seam)) < 1e-9) return once;
  return once.map((p, i) => (i === 0 ? { ...p, v: valueAt(after, seam) } : p));
}

/** Slices through a bend are fitted again, so tiny differences do not count. */
function isSameLine(a, b) {
  if (a.length !== b.length) return false;
  return a.every((p, i) => Math.abs(p.t - b[i].t) < 1e-4 && Math.abs(p.v - b[i].v) < 1e-5 && p.join === b[i].join
    && Math.abs((p.bend ?? 0) - (b[i].bend ?? 0)) < 0.005);
}

/**
 * Call it once for each user action, before the followers are updated. Results of a method are left alone, because
 * methods repeat by themselves.
 * @param {object} session after the change
 * @param {object} before the session before the change
 */
export function updateLoops(session, before) {
  if (session.lengthBeats !== before.lengthBeats) return session;
  const old = new Map(before.lanes.map((lane) => [lane.id, lane]));
  const lanes = session.lanes.map((lane) => {
    const was = old.get(lane.id);
    const isEdit = was && was !== lane && was.points !== lane.points && was.recipe === lane.recipe && was.target === lane.target;
    return isEdit ? spreadEdit(was, lane, session) : lane;
  });
  return lanes.every((lane, i) => lane === session.lanes[i]) ? session : { ...session, lanes };
}
