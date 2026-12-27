/** Keeps the bars that a shorter length cuts off, so that a longer length brings them back. No DOM. */
import { slice, splice } from '../engine/curve.mjs';

const text = (points, start, end) => JSON.stringify(slice(points, start, end));

/** After another method or seed the line is a new idea, and the old bars do not belong to it. Edits by hand keep both. */
const isSameMethod = (a, b) => a.method === b.method && a.seed === b.seed;

export function createTails() {
  /** The longest line of each lane that was cut, by lane id. */
  const cut = new Map();

  /**
   * @param {object} next the session with another length, as `resize` made it
   * @param {object} before
   * @returns {object} `next`, with the bars that were cut off earlier back in their places
   */
  function keep(next, before) {
    const [now, wanted] = [before.lengthBeats, next.lengthBeats];
    if (wanted < now) {
      for (const { id, points, target, recipe } of before.lanes) {
        if (!cut.has(id) || cut.get(id).lengthBeats <= now || cut.get(id).key !== target.key || !isSameMethod(cut.get(id).recipe, recipe)) {
          cut.set(id, { lengthBeats: now, points, key: target.key, recipe });
        }
      }
      return next;
    }
    if (wanted === now) return next;
    const old = new Map(before.lanes.map((l) => [l.id, l]));
    const lanes = next.lanes.map((lane) => {
      const kept = cut.get(lane.id);
      const last = old.get(lane.id);
      if (!kept || !last || kept.key !== lane.target.key || !isSameMethod(kept.recipe, lane.recipe) || kept.lengthBeats <= now) return lane;
      // A lane with a loop repeats what it has now. A line that changed in another way than its length is left alone too.
      if (lane.recipe.repeatBeats > 0 || text(lane.points, 0, now) !== text(last.points, 0, now)) return lane;
      const end = Math.min(wanted, kept.lengthBeats);
      if (wanted === kept.lengthBeats && text(kept.points, 0, now) === text(last.points, 0, now)) return { ...lane, points: kept.points };
      return { ...lane, points: splice(lane.points, slice(kept.points, now, end).map((p) => ({ ...p, t: p.t + now })), now, end) };
    });
    return { ...next, lanes };
  }

  return { keep, clear: () => cut.clear() };
}
