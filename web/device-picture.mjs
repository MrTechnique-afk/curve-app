/** The small picture of the lanes on the Curve device. `device/curve-picture.js` draws it inside Max. No DOM. */
import { valueAt, valueBefore } from '../engine/curve.mjs';
import { barLength } from '../engine/lanes.mjs';
import { placeKey } from './quick.mjs';

/** The rows that fit with a readable name in each. */
const MOST_ROWS = 12;
/** The columns of a line. Each has two values, so that a fast line does not lose its peaks. */
const COLUMNS = 140;
const TOP = 1000;

/**
 * The lanes that Write puts into Live: those that are on.
 * @param {object} session
 * @param {{place:string, points:Map<string, object[]|null>}|null} written as for `writeText` in quick.mjs
 * @returns {{bars:number, more:number, lanes:{name:string, isWritten:boolean, values:number[]}[]}}
 *   `more`: lanes that have no row; `values`: from 0 to 1000, two for each column
 */
export function pictureOf(session, written) {
  const on = session.lanes.filter((l) => l.on);
  const shown = on.length > MOST_ROWS ? on.slice(0, MOST_ROWS - 1) : on;
  const known = written?.place === placeKey(session) ? written.points : new Map();
  const isTwice = ({ target }) => on.some((l) => l.target !== target && l.target.paramName === target.paramName);
  return {
    bars: session.lengthBeats / barLength(session.meter),
    more: on.length - shown.length,
    lanes: shown.map((lane) => ({
      name: isTwice(lane) ? `${lane.target.trackName} ${lane.target.paramName}` : lane.target.paramName,
      isWritten: known.get(lane.id) === lane.points,
      values: columnsOf(lane.points, session.lengthBeats),
    })),
  };
}

/** The lowest and the highest value in each column, in the order in which they come. */
function columnsOf(points, length) {
  const values = [];
  let next = 0;
  for (let i = 0; i < COLUMNS; i += 1) {
    const [start, end] = [(i / COLUMNS) * length, ((i + 1) / COLUMNS) * length];
    const seen = [valueAt(points, start)];
    while (next < points.length && points[next].t < end) {
      const { t, v } = points[next];
      if (t > start) seen.push(valueBefore(points, t), v);
      next += 1;
    }
    seen.push(valueBefore(points, end));
    const [low, high] = [Math.min(...seen), Math.max(...seen)];
    const pair = seen.indexOf(low) <= seen.indexOf(high) ? [low, high] : [high, low];
    values.push(...pair.map((v) => Math.round(v * TOP)));
  }
  return values;
}
