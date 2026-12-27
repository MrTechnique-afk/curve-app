/**
 * Lanes that follow another lane. The line of a follower is worked out from the line of its source and fitted
 * to the follower's own range. It is stored in the follower like any other line, so writing needs nothing extra.
 */
import { copyShape, keepLocked, stepCount } from './lanes.mjs';

/** @typedef {{laneId:string, opposite:boolean, amount:number}} Follow amount: 0..1 of the follower's range, around its middle */

const SAME_VALUE = 1e-6;

/** Takes the link off a lane. The line stays as it is. */
export function stopFollowing(lane) {
  if (!lane.follow) return lane;
  const { follow, ...rest } = lane;
  return rest;
}

/** False when the source is missing, or already follows this lane, directly or through others. */
export function canFollow(lanes, laneId, sourceId) {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const seen = new Set();
  let id = sourceId;
  if (!byId.has(id)) return false;
  while (id && !seen.has(id)) {
    if (id === laneId) return false;
    seen.add(id);
    id = byId.get(id)?.follow?.laneId;
  }
  return true;
}

/** Removes links to lanes that do not exist, and one link of every loop. `stopped` lists the lanes that lost theirs. */
export function removeBrokenLinks(lanes) {
  let result = lanes;
  const stopped = [];
  for (const { id, follow } of lanes) {
    if (!follow || canFollow(result, id, follow.laneId)) continue;
    result = result.map((l) => (l.id === id ? stopFollowing(l) : l));
    stopped.push(id);
  }
  return { lanes: result, stopped };
}

/** The follower with its line worked out again. Locked lanes and locked bars keep theirs. */
export function followSource(lane, source, session) {
  if (!lane.follow || lane.locked) return lane;
  const { opposite, amount } = lane.follow;
  const { lo, hi } = lane.recipe;
  const middle = (lo + hi) / 2;
  const reach = ((hi - lo) / 2) * amount;
  const narrowed = { ...lane, lockedRanges: [], recipe: { ...lane.recipe, lo: middle - reach, hi: middle + reach } };
  const line = copyShape(source, narrowed, session, { opposite }).points;
  const points = keepLocked(lane, stepCount(lane.target) ? toAllowed(line, lane) : line, session);
  return JSON.stringify(points) === JSON.stringify(lane.points) ? lane : { ...lane, points };
}

/** Moves every held value to the nearest one that the range and the weights allow. */
function toAllowed(points, { target, recipe }) {
  const steps = stepCount(target);
  const all = Array.from({ length: steps + 1 }, (_, i) => i / steps);
  const inRange = all.filter((v) => v >= recipe.lo - SAME_VALUE && v <= recipe.hi + SAME_VALUE);
  const used = inRange.filter((v) => !recipe.weights || recipe.weights[Math.round(v * steps)] > 0);
  const allowed = [used, inRange, all].find((list) => list.length);
  const nearest = (v) => allowed.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) - SAME_VALUE ? x : best));
  const moved = points.map((p) => ({ ...p, v: nearest(p.v) }));
  return moved.filter((p, i) => i === 0 || i === moved.length - 1 || p.v !== moved[i - 1].v);
}

/**
 * Brings every follower up to date after a change. Call it once for each user action.
 * - A follower whose own line was changed by the action stops following, unless its source was changed by the same action.
 * - A follower whose source was removed keeps its line and stops following.
 * @param {object} session after the change
 * @param {object|null} [before] the session before the change. Followers are then only worked out where something changed.
 * @returns {{session:object, stopped:string[]}} stopped: ids of the lanes that no longer follow. The same session when nothing had to change
 */
export function updateFollowers(session, before = null) {
  if (!session.lanes.some((l) => l.follow)) return { session, stopped: [] };
  const old = new Map((before?.lanes ?? []).map((l) => [l.id, l]));
  const now = new Map(session.lanes.map((l) => [l.id, l]));
  const sameLength = before?.lengthBeats === session.lengthBeats;
  const isEdited = (lane) => {
    const was = old.get(lane?.id);
    // Points also change when the parameter is replaced or the length changes. That is not an edit of the line.
    return Boolean(was) && sameLength && was.target === lane.target
      && (was.points !== lane.points || was.recipe.method !== lane.recipe.method);
  };
  const stopped = [];
  const linked = removeBrokenLinks(session.lanes);
  stopped.push(...linked.stopped);
  const lanes = linked.lanes.map((l) => {
    if (!l.follow || old.get(l.id)?.follow !== l.follow || !isEdited(l) || isEdited(now.get(l.follow.laneId))) return l;
    stopped.push(l.id);
    return stopFollowing(l);
  });

  const byId = new Map(lanes.map((l) => [l.id, l]));
  const done = new Map();
  const settle = (lane) => {
    if (done.has(lane.id)) return done.get(lane.id);
    let next = lane;
    if (lane.follow) {
      const source = settle(byId.get(lane.follow.laneId));
      const untouched = sameLength && old.get(lane.id) === lane && old.get(source.id) === source;
      if (!untouched) next = followSource(lane, source, session);
    }
    done.set(lane.id, next);
    return next;
  };
  const result = lanes.map(settle);
  const same = result.every((l, i) => l === session.lanes[i]);
  return { session: same ? session : { ...session, lanes: result }, stopped };
}
