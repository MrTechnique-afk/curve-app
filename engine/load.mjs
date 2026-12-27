// Turns automation that was read from Live into lanes.
import { simplify, splice, valueAt } from './curve.mjs';
import { stopFollowing } from './links.mjs';
import { canRepeat } from './loops.mjs';
import { repeatPoints, setPoints, stepCount } from './lanes.mjs';
import { addTarget, replaceLane, resize, sameParameter } from './session.mjs';

/** Largest change that cleaning up may make, as a share of the parameter's range. */
export const CLEAN_TOLERANCE = 0.01;
/** The range for later rerolls is at least this wide, so that a level lane can still move. */
const SMALLEST_RANGE = 0.1;

/** The same curve in fewer points, never further than CLEAN_TOLERANCE away. */
export const cleanUp = (points) => simplify(points, { tolerance: CLEAN_TOLERANCE });

/**
 * Adds a drawn lane for each parameter. A parameter that already has a lane gets the new points, unless
 * something in that lane is locked. An empty session takes the clip's length. Otherwise the clip is repeated
 * or cut to fit. A line whose repeats need too many points is cleaned up first, and left out if that is not enough.
 * @param {object} session
 * @param {{lengthBeats:number, lanes:{target:object, points:object[]}[]}} clip
 * @param {{clean?:boolean, at?:number|null}} [options] at: the beat of the lanes at which the line starts. Then it is not repeated, and other bars stay as they are.
 *   startBeat: where the line is in the Arrangement, to be remembered with the lane
 * @returns {{session:object, laneIds:string[], locked:object[], cleaned:object[], tooLong:object[], incomplete:object[]}} `locked`: targets that were left as
 *   they are; `cleaned`: those cleaned up without being asked to; `tooLong`: those left out;
 *   `incomplete`: left out too, because a new lane would hide what the control does in the other bars
 */
export function loadLanes(session, { lengthBeats, lanes }, { clean = false, at = null, startBeat, clipName = '' } = {}) {
  let next = session.lanes.length ? session : resize(session, lengthBeats);
  const laneIds = [];
  const [locked, cleaned, tooLong, incomplete] = [[], [], [], []];
  for (const { target, points } of lanes) {
    const old = next.lanes.find((lane) => sameParameter(lane.target, target));
    if (old?.locked || old?.lockedRanges.length) {
      locked.push(target);
      continue;
    }
    if (at !== null && !old && isPart(session, lengthBeats)) {
      incomplete.push(target);
      continue;
    }
    let once = clean ? cleanUp(points) : points;
    if (at !== null && old) once = splice(old.points, once.map((p) => ({ ...p, t: p.t + at })), at, Math.min(next.lengthBeats, at + lengthBeats));
    if (at === null && next.lengthBeats > lengthBeats && !canRepeat(once, next.lengthBeats)) {
      once = cleanUp(points);
      if (!canRepeat(once, next.lengthBeats)) { tooLong.push(target); continue; }
      cleaned.push(target);
    }
    if (!old) next = addTarget(next, target);
    const lane = old ?? next.lanes.at(-1);
    const fitted = repeatPoints(once, next.lengthBeats, stepCount(target));
    // The line from the clip counts, also when the lane that this one follows is loaded in the same step.
    const drawn = stopFollowing(setPoints(lane, fitted));
    next = replaceLane(next, { ...drawn, recipe: { ...drawn.recipe, repeatBeats: 0, ...rangeOf(drawn.points) } });
    const { loaded, ...plain } = next.lanes.find(({ id }) => id === lane.id);
    const origin = { key: target.key, startBeat: startBeat ?? null, clipName, lengthBeats: Math.min(lengthBeats, next.lengthBeats), at: at ?? 0 };
    next = replaceLane(next, { ...plain, loaded: { ...origin, heights: heightsOf(plain.points, origin) } });
    laneIds.push(lane.id);
  }
  return { session: next, laneIds, locked, cleaned, tooLong, incomplete };
}

/**
 * Where automation from the Arrangement belongs in the lanes.
 * @param {{lengthBeats:number, destination:{kind:string, startBeat?:number}}} session
 * @param {{startBeat:number, lengthBeats:number}} part
 * @returns {number|null} beats from the start of the lanes, or null when the part is not completely inside them
 */
export function offsetIn({ lengthBeats, destination }, part) {
  const offset = part.startBeat - destination.startBeat;
  return destination.kind === 'arrangement' && offset > -0.001 && offset + part.lengthBeats < lengthBeats + 0.001 ? Math.max(0, offset) : null;
}

/** Whether automation of this length leaves out some bars of the lanes. */
export const isPart = (session, lengthBeats) => lengthBeats < session.lengthBeats - 0.001;

/**
 * Loaded lines that a write would put into other bars of the Arrangement than they came from. A line from a Session clip has no bars there, so it always counts.
 * @param {{lanes:object[], lengthBeats:number, destination:{kind:string, startBeat?:number}}} session
 * @returns {{lane:object, lengthBeats:number, from:number|null, to:number, repeats:{start:number, end:number}|null}[]} beats of the Arrangement.
 *   `repeats`: bars after the line that have the same line again, because the lanes were made longer
 */
export function movedLines({ lanes, lengthBeats, destination }) {
  if (destination.kind !== 'arrangement') return [];
  return lanes.flatMap((lane) => {
    const { loaded, recipe, target, points } = lane;
    // A lane with another control has nothing left of what was loaded. After another method, some bars can still have it.
    if (!loaded || loaded.key !== target.key || (recipe.method !== 'drawn' && !hasLoadedBars(points, loaded, lengthBeats))) return [];
    const to = destination.startBeat + loaded.at;
    const end = loaded.at + loaded.lengthBeats;
    const samples = Array.from({ length: 64 }, (_, i) => end + ((i + 0.37) * Math.min(loaded.lengthBeats, lengthBeats - end)) / 64);
    const isRepeated = loaded.at === 0 && end < lengthBeats - 0.01 && samples.every((t) => Math.abs(valueAt(points, t) - valueAt(points, t - loaded.lengthBeats)) < 0.002);
    const repeats = isRepeated ? { start: destination.startBeat + end, end: destination.startBeat + lengthBeats } : null;
    return repeats || loaded.startBeat === null || Math.abs(to - loaded.startBeat) > 0.001 ? [{ lane, lengthBeats: loaded.lengthBeats, from: loaded.startBeat, to, repeats }] : [];
  });
}

const SAMPLES = 64;
/** So many heights in a row that are the same are not by chance. */
const IN_A_ROW = 3;
const sampleTime = (i, { at, lengthBeats }) => at + ((i + 0.37) * lengthBeats) / SAMPLES;
/** The line as it was loaded, in a few numbers, to know its bars again later. */
const heightsOf = (points, origin) => Array.from({ length: SAMPLES }, (_, i) => Math.round(valueAt(points, sampleTime(i, origin)) * 1e4) / 1e4);

function hasLoadedBars(points, loaded, lengthBeats) {
  let row = 0;
  return loaded.heights.some((height, i) => {
    const t = sampleTime(i, loaded);
    row = t < lengthBeats && Math.abs(valueAt(points, t) - height) < 0.002 ? row + 1 : 0;
    return row >= IN_A_ROW;
  });
}

/** Rerolls and variations stay between the lowest and highest value that was loaded. */
function rangeOf(points) {
  const values = points.map((point) => point.v);
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  if (hi - lo >= SMALLEST_RANGE) return { lo, hi };
  const start = Math.min(1 - SMALLEST_RANGE, Math.max(0, (lo + hi - SMALLEST_RANGE) / 2));
  return { lo: start, hi: start + SMALLEST_RANGE };
}
