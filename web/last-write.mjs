/** Keeps what the last write did with the saved lanes, so that Curve still knows it after its window was closed. No DOM. */

/** A write of many dense lines into clips that had dense lines. Keeping it would make every save slow. */
const MOST_CHARACTERS = 400000;
/** A number for a long text, to see later whether it is still the same. */
export const shortOf = (text) => [...text].reduce((sum, c) => (Math.imul(sum, 31) + c.codePointAt(0)) | 0, text.length);
const lineOf = (points) => shortOf(JSON.stringify(points));
const strings = (list) => Array.isArray(list) && list.every((x) => typeof x === 'string');

/**
 * @param {{place:string, points:Map<string, object[]>}} written the points of each lane as they were written, and where
 * @param {object|null} report from link.write()
 * @returns {object|null} null when there is nothing to keep, or too much
 */
export function packWrite({ place, points }, report) {
  if (!report || !points.size) return null;
  const { clipIds = [], madeIds = [], changedClips = [], places = [], undoSteps = 0, unsure = false, start } = report;
  if ([...changedClips, ...places].reduce((sum, { before, after }) => sum + (before?.length ?? 0) + (after?.length ?? 0), 0) > MOST_CHARACTERS) return null;
  return { place, lines: [...points].map(([id, line]) => [id, lineOf(line)]), report: { clipIds, madeIds, changedClips, places, undoSteps, unsure, ...(start && { start }) } };
}

/**
 * @param {unknown} kept from packWrite, as it was in the file
 * @param {object[]} lanes
 * @returns {{written:{place:string, points:Map<string, object[]>}, report:object}|null} lanes that have changed since are not among `points`
 */
export function unpackWrite(kept, lanes) {
  const { place, lines, report } = kept ?? {};
  if (typeof place !== 'string' || !Array.isArray(lines) || !strings(report?.clipIds) || !strings(report.madeIds) || !Array.isArray(report.changedClips)
    || !(report.places ?? []).every?.((x) => typeof x?.key === 'string')
    || !report.changedClips.every((clip) => typeof clip?.path === 'string') || !Number.isInteger(report.undoSteps)) return null;
  const known = new Map(lines);
  return { written: { place, points: new Map(lanes.filter((l) => known.has(l.id)).map((l) => [l.id, known.get(l.id) === lineOf(l.points) ? l.points : null])) }, report };
}
