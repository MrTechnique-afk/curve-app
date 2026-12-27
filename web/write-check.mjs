/** When Write has to ask first, and what it asks. The page and the device use the same rules and words. No DOM. */
import { count, rangeText } from './format.mjs';
import { shortOf } from './last-write.mjs';

const SAME_BEAT = 0.001;
const MOST_KEPT = 300;

/** A control by Live's ids, which are never used twice while Live is open. */
const controlOf = ({ target }) => `${target.trackId ?? target.trackName}/${target.writeTarget}`;
/** The name without the rack's own numbering, such as "(Macro 4)". */
const shortName = ({ target }) => target.paramName.replace(/ \(Macro \d+\)$/, '');
const isArrangement = (session) => session.destination.kind === 'arrangement';

/**
 * What may be replaced in the Arrangement without a question. `lines`: what Curve wrote, for as long as the clip that it left
 * is in Live, because after Undo in Live the user's own line is back. `answers`: where the user said yes, which stays
 * valid after Undo, until Live or the Set is opened again.
 * @typedef {{start:string, lines:{clip:string, control:string, from:number, to:number}[], answers:{control:string, from:number, to:number}[]}} Own
 */

/** @returns {Own|null} */
export function parseOwn(raw) {
  const isPlace = (x) => typeof x?.control === 'string' && Number.isFinite(x.from) && Number.isFinite(x.to);
  if (!Array.isArray(raw?.lines) || !Array.isArray(raw.answers)) return null;
  return { start: String(raw.start ?? ''), lines: raw.lines.filter((x) => isPlace(x) && typeof x.clip === 'string'), answers: raw.answers.filter(isPlace) };
}

/** What is still true of `own` in Live now. @returns {Promise<Own|null>} */
export async function stillOwn(link, own) {
  if (!own) return null;
  const { start, live } = await link.status();
  if (!live || start !== own.start) return null;
  const there = await link.clipsInLive([...new Set(own.lines.map(({ clip }) => clip))]);
  return { ...own, lines: own.lines.filter(({ clip }) => there.has(clip)) };
}

/**
 * `own` after a write. A clip gets another id with each write, and keeps the lines that it had.
 * A control that had no automation before the write has only Curve's now, so an older yes for it has ended.
 * @param {object} report from link.write()
 * @param {{lane:object, from:number, to:number}[]} [asked] what the user said yes to
 * @returns {Own|null}
 */
export function ownAfter(own, session, plan, report, asked = []) {
  if (!isArrangement(session)) return own;
  const start = report.start ?? '';
  const before = own?.start === start ? own : { start, lines: [], answers: [] };
  const lines = [...before.lines];
  for (const { id, was, startBeat, endBeat, laneIds } of report.clips ?? []) {
    const controls = new Set(session.lanes.filter((l) => laneIds.includes(l.id)).map(controlOf));
    const kept = lines.filter((x) => x.clip === was && x.from < endBeat && x.to > startBeat && !controls.has(x.control))
      .map((x) => ({ clip: id, control: x.control, from: Math.max(x.from, startBeat), to: Math.min(x.to, endBeat) }));
    lines.push(...kept, ...[...controls].map((control) => ({ clip: id, control, from: startBeat, to: endBeat })));
  }
  const hadNone = new Set(session.lanes.filter((l) => l.on && !plan.mayReplace.includes(l.id)).map(controlOf));
  const answers = [...before.answers.filter(({ control }) => !hadNone.has(control)), ...asked.map(({ lane, from, to }) => ({ control: controlOf(lane), from, to }))];
  return { start, lines: lines.slice(-MOST_KEPT), answers: answers.slice(-MOST_KEPT) };
}

/** True when the places together have all of `from` to `to`. */
function covers(places, from, to) {
  let end = from;
  for (const place of [...places].sort((a, b) => a.from - b.from)) {
    if (place.from > end + SAME_BEAT) break;
    end = Math.max(end, place.to);
  }
  return end >= to - SAME_BEAT;
}

/** The lanes that could replace automation that is not Curve's, with the beats where. */
export function unknownPlaces(session, plan, own) {
  if (!isArrangement(session)) return [];
  const known = [...(own?.lines ?? []), ...(own?.answers ?? [])];
  return session.lanes.filter((l) => plan.mayReplace?.includes(l.id)).flatMap((lane) => {
    const places = known.filter(({ control }) => control === controlOf(lane));
    const open = plan.steps.filter((step) => step.action === 'write' && step.laneIds.includes(lane.id) && !covers(places, step.startBeat, step.endBeat));
    return open.length ? [{ lane, from: Math.min(...open.map((s) => s.startBeat)), to: Math.max(...open.map((s) => s.endBeat)) }] : [];
  });
}

const joined = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

/**
 * What the user has to say yes to before this write, or null when it can go ahead.
 * @returns {{key:string, text:string, asked:{lane:object, from:number, to:number}[]}|null}
 *   `key` changes with the question, so that a yes is only used for the question that was shown
 */
export function questionFor(session, plan, own) {
  if (!plan.steps.some((step) => step.action === 'write')) return null;
  const asked = unknownPlaces(session, plan, own);
  const splits = plan.splits ?? [];
  if (!asked.length && !splits.length) return null;
  const said = [];
  if (asked.length) {
    const names = [...new Set(asked.map(({ lane }) => shortName(lane)))];
    const bars = rangeText(Math.min(...asked.map((x) => x.from)), Math.max(...asked.map((x) => x.to)), plan.meter).replace(/^(Bars?|From) /, (word) => word.toLowerCase());
    said.push(`This replaces any automation that ${names.length > 3 ? count(names.length, 'control') : joined(names)} already ${names.length > 1 ? 'have' : 'has'} in ${bars}.`.replace(' in from ', ' from '));
  }
  if (splits.length > 1) said.push(`${splits.length} clips are cut where the lanes start or end. Their notes and sound stay.`);
  else if (splits.length) said.push(`${splits[0].name ? `The clip “${splits[0].name}”` : 'A clip'} is cut at ${splits[0].at}. Its notes and sound stay.`);
  const key = String(shortOf(JSON.stringify([asked.map(({ lane, from, to }) => [controlOf(lane), from, to]), splits.map(({ clipId, at }) => [clipId, at])])));
  return { key, text: said.join(' '), asked };
}

export const ARE_YOU_SURE = 'Are you sure?';
/** Said instead of a question while every change is written. */
export const AUTO_ASKS = 'Not written. Auto needs your yes once for this place, so press Write.';
