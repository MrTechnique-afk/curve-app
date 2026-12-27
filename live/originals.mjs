// Remembers what the Session clips had before Curve wrote into them, and puts that back.
// The Arrangement is left out, because Live does not let anyone read its automation.
//
// Clips get other ids when Live or a Set is opened again. A clip is then known by its track and by the line that
// Curve wrote into it. A clip whose line was changed since cannot be known again.
import { LinkError } from './api.mjs';
import { valueAt } from '../engine/curve.mjs';
import { sameParameter } from '../engine/session.mjs';
import { envelopesText } from './plan.mjs';

/**
 * What one control had in one clip.
 * @typedef {{clipId:string, target:import('./link.mjs').Target, lengthBeats:number, meter:{num:number, den:number}|null, points:Point[]|null, unreadable?:boolean, wrote:number[][], isBack?:boolean, place?:Place, was?:{clipId:string, target:object}}} Original
 *   `points`: from the start of the clip's loop; null when the clip had no automation for it. `unreadable`: it had some that Curve could not read.
 *   `wrote`: heights of every line that Curve wrote there, to know them again. `isBack`: it was put back. It is still kept, because Undo in Live can bring Curve's line back
 *   `place`: where the clip was. `was`: only on the way into a keeper, the entry that this one takes the place of
 * @typedef {{trackPath:string, trackName:string, scene:number, name:string, start:string}} Place `start`: of the control surface, see status() in link.mjs
 * @typedef {import('../engine/curve.mjs').Point} Point
 * @typedef {{list:() => Promise<Original[]>, set:(originals:Original[]) => Promise<void>}} Keeper `set` replaces the ones for the same control in the same clip
 */

const MOST = 2000;
const MOST_WRITES = 200;
const SAMPLES = 32;
const same = (a, clipId, target) => a.clipId === clipId && sameParameter(a.target, target);

/** Keeps the originals in memory. @param {Original[]} [first] those from before @returns {Keeper} */
export function createKeeper(first = []) {
  /** @type {Original[]} */
  let kept = first;
  return {
    list: async () => structuredClone(kept),
    async set(originals) {
      const isReplaced = (one) => originals.some(({ clipId, target, was }) => same(one, clipId, target) || (was && same(one, was.clipId, was.target)));
      kept = [...kept.filter((one) => !isReplaced(one)), ...structuredClone(originals).map(({ was, ...one }) => one)].slice(-MOST);
    },
  };
}

/**
 * Keeps them in Curve's server, so that the page and the buttons on the device share one list.
 * @param {{fetch?:typeof fetch}} [options]
 * @returns {Keeper}
 */
export function createRemoteKeeper({ fetch: send = (...args) => globalThis.fetch(...args) } = {}) {
  const ask = async (set) => {
    const response = await send('/originals', set ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ set }) } : {}).catch(() => null);
    if (!response?.ok) throw new LinkError('curve-offline', 'Curve\'s own server does not answer. Start Curve again. This page reconnects by itself.');
    return (await response.json()).originals;
  };
  return { list: () => ask(), set: async (originals) => { await ask(originals); } };
}

const isLine = (points) => Array.isArray(points) && points.every((p) => Number.isFinite(p?.t) && Number.isFinite(p.v));

const isPlace = (place) => Number.isInteger(place?.scene) && ['trackPath', 'trackName', 'name', 'start'].every((name) => typeof place[name] === 'string');

/** Whether something from outside may go into a keeper. */
export const isOriginal = (one) => Boolean(one) && /^\d+$/.test(one.clipId) && typeof one.target?.key === 'string' && typeof one.target.writeTarget === 'string'
  && Number.isFinite(one.lengthBeats) && (one.points === null || isLine(one.points)) && (one.place === undefined || isPlace(one.place))
  && (one.was === undefined || (typeof one.was?.clipId === 'string' && typeof one.was.target?.key === 'string'))
  && Array.isArray(one.wrote) && one.wrote.every((heights) => Array.isArray(heights) && heights.every(Number.isFinite));

// --- Knowing a line again ---

/** Heights between the grid lines, where jumps are rare. */
const heightsOf = (points, lengthBeats) => Array.from({ length: SAMPLES }, (_, i) => Math.round(valueAt(points, ((i + 0.37) * lengthBeats) / SAMPLES) * 1e4) / 1e4);
/** A jump right at one of the places may differ, because Live rounds times. */
const isAlike = (a, b) => a.filter((height, i) => Math.abs(height - b[i]) > 0.01).length <= 1;
const isOriginalLine = (one, points) => (one.points === null || points === null ? one.points === points
  : isAlike(heightsOf(one.points, one.lengthBeats), heightsOf(points, one.lengthBeats)));
/** Exactly the original, as far as Live gives it back. */
const isUntouched = (one, points) => (one.points === null || !points ? one.points === points
  : points.length === one.points.length && points.every((p, i) => Math.abs(p.t - one.points[i].t) < 1e-3 && Math.abs(p.v - one.points[i].v) < 1e-3 && p.join === one.points[i].join && Math.abs((p.bend ?? 0) - (one.points[i].bend ?? 0)) < 0.02));
const isFromCurve = (one, points) => points !== null && one.wrote.some((heights) => isAlike(heights, heightsOf(points, one.lengthBeats)));

/** What a clip has now for a control: its points, null for nothing, or undefined when that is not known. */
function lineIn(found, target) {
  const lane = found?.lanes.find((one) => sameParameter(one.target, target));
  if (lane) return lane.points;
  return !found || found.notes.some((note) => note.startsWith(`${target.paramName} `)) ? undefined : null;
}

// --- Knowing a clip again after Live was opened again ---

const isFlat = (points) => Math.max(...points.map((p) => p.v)) - Math.min(...points.map((p) => p.v)) < 0.02;
const samePlace = (a, b) => a.trackPath === b.trackPath && a.scene === b.scene && a.name === b.name;

/** Those of other clips on a track with this name, from before Live or the Set was opened again. The clip can have been moved or renamed. */
const mayBe = (kept, clipId, place) => kept.filter((one) => one.clipId !== clipId && one.place?.trackName === place.trackName && one.place.start !== place.start);

/**
 * What is kept for a clip under an id that Live does not have any more.
 * @param {Original[]} kept
 * @param {{clipId:string, place:Place, clipIds:Set<string>, found:{lengthBeats:number, lanes:object[]}|null}} clip `clipIds`: every Session clip that there is; `found`: the automation the clip has now
 * @returns {Original[]} with the id and the controls that the clip has now
 */
function knownAgain(kept, { clipId, place, clipIds, found }) {
  if (!found) return [];
  const groups = new Map();
  for (const one of mayBe(kept, clipId, place)) if (!clipIds.has(one.clipId)) groups.set(one.clipId, [...(groups.get(one.clipId) ?? []), one]);
  const matches = [...groups.values()].map((group) => {
    const isExact = samePlace(group[0].place, place);
    const originals = group.flatMap((one) => {
      if (Math.abs(one.lengthBeats - found.lengthBeats) > 0.001) return [];
      // Any flat line looks like another one, so it only counts in the same place.
      const lanes = found.lanes.filter(({ target, points }) => target.paramName === one.target.paramName && target.deviceName === one.target.deviceName
        && (isExact || !isFlat(points)) && isFromCurve(one, points));
      const lane = lanes.find(({ target }) => target.key === one.target.key) ?? (lanes.length === 1 ? lanes[0] : null);
      return lane ? [{ ...one, clipId, place, target: lane.target, was: { clipId: one.clipId, target: one.target } }] : [];
    });
    return { isExact, originals };
  }).filter(({ originals }) => originals.length);
  const exact = matches.filter(({ isExact }) => isExact);
  if (exact.length) return exact.at(-1).originals;
  // Copies of a clip have the same line. When they had different lines before, it is not known which one this is.
  const before = ({ originals }) => JSON.stringify(originals.map((one) => [one.target.key, one.points]));
  return matches.every((match) => before(match) === before(matches[0])) ? matches[0]?.originals ?? [] : [];
}

// --- Keeping ---

/**
 * Called before a write into a Session clip.
 * @param {Keeper} keeper
 * @param {{clip:object, place:{trackPath:string, trackName:string, scene:number, start:string}, lines:{target:object, points:Point[]|null}[], isNew:boolean, clipIds:() => Promise<Set<string>>,
 *   readClip:() => Promise<{lanes:object[], notes:string[]}>}} options
 *   lines: what will be written, from the start of the clip's loop; isNew: Curve made the clip just now; clipIds: those of every Session clip
 */
export async function keepOriginals(keeper, { clip, place: where, lines, isNew, clipIds, readClip }) {
  let kept = await keeper.list();
  const place = { ...where, name: clip.name };
  const isMissing = ({ target }) => !kept.some((one) => same(one, clip.id, target));
  let found = null;
  if (!isNew && lines.some(isMissing) && mayBe(kept, clip.id, place).length) {
    found = await readClip().catch(() => null);
    const again = knownAgain(kept, { clipId: clip.id, place, clipIds: await clipIds(), found }).filter(isMissing);
    if (again.length) {
      await keeper.set(again);
      kept = await keeper.list();
    }
  }
  const entries = lines.map((line) => ({ ...line, old: kept.find((one) => same(one, clip.id, line.target)) }));
  const isKnown = ({ old }) => old && !old.isBack;
  if (isNew) found = { lanes: [], notes: [] };
  else if (!entries.every(isKnown)) found ??= await readClip().catch(() => null);
  await keeper.set(entries.map(({ target, points, old }) => {
    const now = isKnown({ old }) ? undefined : lineIn(found, target);
    // After putting back, only a line that the person made since then counts as a new original.
    const isSame = old && (!old.isBack || now === undefined || isOriginalLine(old, now) || isFromCurve(old, now));
    const base = isSame ? old : { clipId: clip.id, target, lengthBeats: clip.lengthBeats, meter: clip.meter, points: now ?? null, ...(now === undefined && { unreadable: true }), wrote: [] };
    return { ...base, place, isBack: false, wrote: points ? [...base.wrote, heightsOf(points, base.lengthBeats)].slice(-MOST_WRITES) : base.wrote };
  }));
}

/**
 * The clips that can be put back.
 * @param {Keeper} keeper
 * @param {import('./existing.mjs').SessionClip[]} clips every Session clip there is now
 * @param {(path:string) => Promise<{lanes:object[], notes:string[]}>} readClip
 * @param {string} start as in Place
 * @returns {Promise<{clip:object, originals:Original[]}[]>} in the order of the scenes. Clips that were deleted are left out
 */
export async function changedClips(keeper, clips, readClip, start = '') {
  const kept = await keeper.list();
  const clipIds = new Set(clips.map(({ id }) => id));
  const changed = [];
  for (const clip of clips) {
    let originals = kept.filter((one) => one.clipId === clip.id);
    const place = { trackPath: clip.trackPath, trackName: clip.trackName, scene: clip.scene, name: clip.name, start };
    if (originals.length || mayBe(kept, clip.id, place).some((one) => !clipIds.has(one.clipId))) {
      const found = await readClip(clip.path).catch(() => null);
      const again = knownAgain(kept, { clipId: clip.id, place, clipIds, found }).filter((one) => !originals.some((other) => same(other, clip.id, one.target)));
      if (again.length) await keeper.set(again);
      originals = [...originals, ...again.map(({ was, ...one }) => one)];
      // Undo in Live may have brought the original back, or Curve's line after the original was put back.
      originals = originals.filter((one) => {
        const now = lineIn(found, one.target);
        if (isUntouched(one, now)) return false;
        return !one.isBack || now === undefined || (!isOriginalLine(one, now) && isFromCurve(one, now));
      });
    }
    if (originals.length) changed.push({ clip, originals });
  }
  return changed.sort((a, b) => a.clip.scene - b.clip.scene);
}

/**
 * @param {object} link
 * @param {Keeper} keeper
 * @param {{clip:object, originals:Original[]}[]} chosen from changedClips
 * @returns {Promise<{done:number, problems:string[], report:object}>} `done`: how many clips are as they were; `report`: for link.undo()
 */
export async function putBack(link, keeper, chosen) {
  const reports = [];
  const problems = [];
  let done = 0;
  for (const { clip, originals } of chosen) {
    const label = `${clip.trackName}, scene ${clip.scene + 1}`;
    try {
      const failed = await putClipBack(link, keeper, clip, originals, reports);
      failed.forEach((text) => problems.push(`${label}: ${text}`));
      if (!failed.length) done += 1;
    } catch (error) {
      problems.push(`${label}: ${error.message}`);
      if (['offline', 'curve-offline', 'timeout'].includes(error.code)) break;
    }
    if (reports.at(-1)?.stopped) break;
  }
  const join = (name) => reports.flatMap((report) => report[name] ?? []);
  return { done, problems, report: {
    undoSteps: reports.reduce((sum, report) => sum + report.undoSteps, 0), originals: chosen.flatMap((one) => one.originals),
    clipIds: join('clipIds'), madeIds: join('madeIds'), changedClips: join('changedClips'), places: join('places'), unsure: reports.some((report) => report.unsure), warnings: [...new Set(join('warnings'))],
  } };
}

/** @returns {Promise<string[]>} what could not be put back */
async function putClipBack(link, keeper, clip, originals, reports) {
  const unreadable = originals.filter((one) => one.unreadable);
  const problems = unreadable.map((one) => `Curve could not read what “${one.target.paramName}” had, so it stays as it is. Use Undo in Live for it.`);
  const now = await link.clipAutomation(clip.path);
  const readable = originals.filter((one) => !one.unreadable);
  // These have their original already. Without a write there is no step for Undo either.
  const isClear = readable.filter((one) => isUntouched(one, lineIn(now, one.target)));
  const todo = readable.filter((one) => !isClear.includes(one));
  const done = [...isClear];
  if (todo.length) {
    const { lengthBeats, meter } = todo[0];
    const flat = [{ t: 0, v: 0, join: 'line' }, { t: lengthBeats, v: 0, join: 'line' }];
    const plan = await link.plan({
      lengthBeats, meter: meter ?? now.meter, destination: { kind: 'session', scene: clip.scene },
      lanes: todo.map((one, i) => ({ id: `original${i}`, on: true, target: one.target, points: one.points ?? flat })),
    });
    const originalOf = (laneId) => todo[Number(laneId.slice('original'.length))];
    problems.push(...plan.blocked.map(({ reason }) => reason));
    for (const step of plan.steps) {
      // A line without points clears the control in the clip.
      step.lines.forEach((line) => { if (originalOf(line.laneId).points === null) line.text = `${line.target.writeTarget}:`; });
      step.args.envelopes = envelopesText(step.lines);
    }
    const report = await link.write(plan);
    reports.push(report);
    for (const { ok, laneIds, message } of report.writes) {
      if (ok) done.push(...laneIds.map(originalOf));
      else if (!plan.blocked.some(({ reason }) => reason === message)) problems.push(message);
    }
  }
  await keeper.set(done.map((one) => ({ ...one, isBack: true })));
  return problems;
}
