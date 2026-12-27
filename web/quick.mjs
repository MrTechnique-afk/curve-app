/**
 * What the buttons on the Curve device in Live do. The page runs this when it is open, and Curve's server when it is not,
 * so a button has the same result either way. No DOM.
 */
import { defaultRecipe, METHODS } from '../engine/generators.mjs';
import { barLength, regenerate, reroll, vary } from '../engine/lanes.mjs';
import { updateFollowers } from '../engine/links.mjs';
import { stretchLoop, updateLoops } from '../engine/loops.mjs';
import { rng } from '../engine/random.mjs';
import { movementFor, rematch, rematchCandidates, resize } from '../engine/session.mjs';
import { allLocked, doubleSpeed, editPoints, halfSpeed, oppositePairs, swapLines } from './edits.mjs';
import { count, nameOf, readReport } from './format.mjs';
import { packWrite } from './last-write.mjs';

/** The words that the device may send. The last four below are not changes to the lanes, so whoever runs this handles them. */
export const QUICK_METHODS = ['together', 'drift', 'arcs', 'steps', 'wander', 'pulses', 'motif'];
export const QUICK_BARS = [2, 4, 8, 16, 32];
const CHANGES = ['reroll', 'vary', 'swap', 'opposites', 'slower', 'faster'];
/** The names that the device's buttons have in Live. Tested against device/build-amxd.mjs. */
export const OWN_BUTTONS = new Set(['Open Curve', 'Add Knobs', 'Together', 'Drift', 'Arcs', 'Steps', 'Wander', 'Pulses', 'Riff',
  'Reroll', 'Vary', 'Swap', 'Opposites', 'Half Speed', 'Double Speed', 'Undo', '2 Bars', '4 Bars', '8 Bars', '16 Bars', '32 Bars', 'Write', 'Auto Write']);

/** Clicking a button on the Curve device can select it in Live. */
export const isOwnButton = ({ deviceName, paramName }) => deviceName === 'Curve' && OWN_BUTTONS.has(paramName);

export const isQuickAction = (action) => typeof action === 'string'
  && [...QUICK_METHODS, ...CHANGES, ...QUICK_BARS.map((bars) => `bars ${bars}`), 'undo', 'write', 'auto', 'knobs'].includes(action);

export const NO_LANES = 'There are no lanes yet. Press Add Knobs, then click the knobs in Live that you want to automate.';
/**
 * Where a session is written to and how long it is. Writing every change keeps to the place where it was turned on or where
 * Write was pressed last, so that Undo or another scene cannot overwrite a clip.
 */
export const placeKey = (s) => JSON.stringify([s.destination, s.lengthBeats]);
/** Said when a change waits for the Write button. `wroteTo`: the place of the last write, if there was one. */
export function autoWaits(session, wroteTo) {
  const name = (destination) => (destination.kind === 'session' ? placeOf({ destination }) : `bar ${Number((destination.startBeat / barLength(session.meter) + 1).toFixed(3))} of the Arrangement`);
  const now = name(session.destination);
  const last = wroteTo && name(wroteTo);
  const isSame = JSON.stringify(wroteTo) === JSON.stringify(session.destination);
  if (!last) return `Not written yet. Press Write to replace what these controls have in ${now}. After that, each change is written there.`;
  const why = isSame ? `Something changed since the last write to ${now}, such as the length, the lanes or the clip in Live.` : `The last write went to ${last}, and Write now goes to ${now}.`;
  return `Not written yet. ${why} Press Write to replace what these controls have in ${now}.`;
}
/**
 * Which controls have Curve's own line in the Arrangement, so that it may be replaced without a question.
 * `clipIds`: the clips that the write left there. After Undo in Live they are gone, and the user's own line is back.
 */
export function ownLines(session, laneIds, { clipIds = [] }) {
  if (session.destination.kind !== 'arrangement' || !clipIds.length) return null;
  return { place: placeKey(session), keys: session.lanes.filter((l) => laneIds.includes(l.id)).map((l) => l.target.key), clipIds, time: Date.now() };
}
/** @returns {Promise<object|null>} `own` while that write is still in Live */
export const stillOwn = async (link, own) => (own?.clipIds?.length && await link.isInLive({ clipIds: own.clipIds }).catch(() => false) ? own : null);
/** The lanes that the user has to be asked about before a write to the Arrangement. */
export function lanesToAsk(session, plan, own) {
  const known = own?.place === placeKey(session) ? own.keys : [];
  return session.lanes.filter((l) => plan.mayReplace?.includes(l.id) && !known.includes(l.target.key));
}
export const autoText = (on, session) => (on ? `Auto is on. Each change from now on is written to ${placeOf(session)}.` : 'Auto is off. Press Write to put changes into Live.');
const refuse = (text) => ({ session: null, text });

/**
 * Changes every lane that is on, not locked, and does not follow another one.
 * @param {object} session
 * @param {string} action
 * @param {{seed:number, amount?:number}} options `amount`: how much Vary changes
 * @returns {{session:object|null, label?:string, text:string}} `session` is null when nothing changed, and `text` says why
 */
export function quickChange(session, action, { seed, amount = 0.3 }) {
  if (!session.lanes.length) return refuse(NO_LANES);
  if (action.startsWith('bars ')) return changeLength(session, Number(action.slice(5)));
  const free = session.lanes.filter((l) => l.on && !l.follow && !allLocked(l, session, null));
  if (!free.length) return refuse('Nothing was changed. Every lane is locked, turned off or follows another lane.');
  if (['swap', 'opposites'].includes(action) && free.length < 2) return refuse('This needs at least two unlocked lanes.');
  const { label, change } = CHANGE[action] ?? generateWith(action);
  const next = new Map(change(free, session, (l) => rng(seed).fork(l.id).int(0, 999999), { seed, amount }).map((l) => [l.id, l]));
  const lanes = session.lanes.map((l) => next.get(l.id) ?? l);
  const changed = lanes.filter((l, i) => l !== session.lanes[i]).length;
  if (!changed) return refuse(action === 'reroll' ? 'No lane was rerolled. Drawn lanes have no random settings. Choose a method first.' : 'Nothing was changed.');
  return { session: { ...session, lanes }, label: `${label}: ${count(changed, 'lane')}`, text: `${label}: ${count(changed, 'lane')} changed.` };
}

const CHANGE = {
  reroll: { label: 'Reroll', change: (lanes, s, seedOf, { seed }) => lanes.map((l) => reroll(l, s, seedOf(l), { movement: movementFor(seed) })) },
  vary: { label: 'Vary', change: (lanes, s, seedOf, { amount }) => lanes.map((l) => vary(l, s, { amount, seed: seedOf(l) })) },
  swap: { label: 'Swap lanes', change: (lanes, s, _, { seed }) => swapLines(lanes, s, null, seed) },
  opposites: { label: 'Opposite pairs', change: (lanes, s) => oppositePairs(lanes, s, null) },
  slower: { label: 'Half speed', change: (lanes, s) => lanes.map((l) => stretchLoop(l, 2, s) ?? editPoints(l, s, null, halfSpeed)) },
  faster: { label: 'Double speed', change: (lanes, s) => lanes.map((l) => stretchLoop(l, 0.5, s) ?? editPoints(l, s, null, doubleSpeed)) },
};

function generateWith(method) {
  return {
    label: METHODS.find((m) => m.id === method).label,
    change: (lanes, s, seedOf, { seed }) => lanes.map((l) => {
      const { lo, hi, repeatBeats, weights } = l.recipe;
      return regenerate({ ...l, recipe: defaultRecipe({ method, seed: seedOf(l), movement: movementFor(seed), lo, hi, repeatBeats, weights }) }, s);
    }),
  };
}

function changeLength(session, bars) {
  const next = resize(session, bars * barLength(session.meter));
  if (next === session) return refuse(`The length is ${count(bars, 'bar')} already.`);
  return { session: next, label: `Length: ${count(bars, 'bar')}`, text: `The length is ${count(bars, 'bar')} now.` };
}

/** Works out the lanes that depend on a changed one, as the page does after every change. */
export const settle = (next, before) => updateFollowers(updateLoops(next, before), before).session;

// --- Writing ---

/** The parameters in the open Set that the lanes may belong to. */
export async function readCandidates(link, session, set) {
  const { devicePaths, mixerTrackPaths } = rematchCandidates(session, set);
  const targets = [];
  const read = async (get) => {
    try { targets.push(...await get()); } catch (error) { if (!['no-parameters', 'missing', 'not-automatable'].includes(error.code)) throw error; }
  };
  for (const path of devicePaths) await read(() => link.targets(path));
  for (const path of mixerTrackPaths) await read(() => link.mixerTargets(path));
  return targets;
}

/** Where a session is written to, in words. */
export const placeOf = ({ destination }) => (destination.kind === 'session' ? `scene ${destination.scene + 1}` : 'the Arrangement');

/** The bar from which an Arrangement write goes, as a number. */
const barOf = ({ destination, meter }) => Number((destination.startBeat / barLength(meter) + 1).toFixed(3));
/** Where Write puts the lanes that are on, with the word that Live uses for it. */
export function targetText(session) {
  if (session.destination.kind !== 'session') return `the Arrangement from bar ${barOf(session)}`;
  const tracks = new Map(session.lanes.filter((l) => l.on).map((l) => [l.target.trackPath, l.target.trackName]));
  const scene = placeOf(session);
  if (tracks.size !== 1) return `${tracks.size} clips in ${scene}`;
  const [name] = tracks.values();
  return name?.length <= 16 ? `the ${scene} clip on ${name}` : `the clip in ${scene}`;
}

/**
 * Says which lanes Live does not have yet and where Write puts them. The page and the device both show it.
 * @param {object} session
 * @param {{place:string, points:Map<string, object[]|null>}|null} written the last write, where null stands for a lane that has changed since
 * @returns {string}
 */
export function writeText(session, written) {
  const on = session.lanes.filter((l) => l.on);
  if (!session.lanes.length) return '';
  if (!on.length) return 'Every lane is turned off, so there is nothing to write.';
  const known = written?.place === placeKey(session) ? written.points : new Map();
  const missing = on.filter((l) => known.get(l.id) !== l.points).length;
  const to = targetText(session);
  if (!missing) return `Written to ${to}.`;
  const what = on.some((l) => known.has(l.id)) ? (missing < on.length ? `${missing} of ${count(on.length, 'lane')} ${missing === 1 ? 'is' : 'are'} not in Live yet.` : `The changes to ${missing === 1 ? 'this lane' : `these ${missing} lanes`} are not in Live yet.`)
    : on.length === 1 ? 'This lane is only in Curve.' : `These ${on.length} lanes are only in Curve.`;
  return `${what} Write puts ${missing === 1 ? 'it' : 'them'} into ${to}.`;
}

/** How to look at what was written, in Live. */
export const whereToSee = ({ destination }) => (destination.kind === 'session'
  ? `To see it in Live, double-click the clip in scene ${destination.scene + 1} and open its Envelopes tab.`
  : 'To see it in Live, press A in the Arrangement.');

/**
 * Writes a saved session to Live without the page. What the page would ask about first is left to the page.
 * @returns {Promise<{ok:boolean, outcome?:'first'|'partly', text:string}>} `first`: the person has to do something before a write can work
 */
export async function writeWithoutPage(link, saved, onReport, own = []) {
  if (!saved.lanes.length) return { ok: false, outcome: 'first', text: NO_LANES };
  if (!saved.lanes.some((l) => l.on)) return { ok: false, outcome: 'first', text: 'Every lane is turned off, so there is nothing to write. Click Open Curve and turn one on.' };
  const set = await link.readSet();
  if (set.meter.num !== saved.meter.num || set.meter.den !== saved.meter.den) {
    return { ok: false, outcome: 'first', text: 'Nothing was written. The time signature in Live is not the one of the lanes. Click Open Curve and look at the lanes first.' };
  }
  // The addresses of parameters change each time Live opens a Set.
  const { session, problems } = rematch(saved, await readCandidates(link, saved, set));
  if (problems.some((p) => p.reason === 'changed')) {
    return { ok: false, outcome: 'first', text: 'Nothing was written. A parameter has other values in Live now. Click Open Curve and look at the lanes first.' };
  }
  const plan = await link.plan(session);
  if (plan.needsConfirm.length) return { ok: false, outcome: 'first', text: 'Nothing was written. A clip would have to be split. Click Open Curve and write from there to decide.' };
  let toAsk = lanesToAsk(session, plan, null);
  for (const lines of toAsk.length ? own : []) {
    if (toAsk.length) toAsk = lanesToAsk(session, plan, await stillOwn(link, lines));
  }
  if (toAsk.length) return { ok: false, outcome: 'first', text: 'Nothing was written. These controls have automation in Live that could be replaced. Click Open Curve and write from there to decide.' };
  if (!plan.steps.some((step) => step.action === 'write')) {
    const [first] = plan.blocked;
    return { ok: false, text: `Nothing was written. ${first ? `${nameOf(session.lanes.find((l) => l.id === first.laneId).target)}: ${first.reason}` : ''}`.trim() };
  }
  const report = await link.write(plan);
  const { written, failed } = readReport(session, plan, report);
  onReport?.(report, ownLines(session, written.map(({ lane }) => lane.id), report), packWrite({ place: placeKey(session), points: new Map(written.map(({ lane }) => [lane.id, lane.points])) }, report));
  const total = count(written.length + failed.length, 'lane');
  if (failed.length) return { ok: false, ...(written.length && { outcome: 'partly' }), text: `${written.length} of ${total} written to ${placeOf(session)}. Click Open Curve and write from there to see why.` };
  const isOther = (step) => step.action === 'write' && Math.abs(step.endBeat - step.startBeat - session.lengthBeats) > 0.001;
  const notes = [session.destination.kind === 'session' && plan.steps.some(isOther) && 'A clip there is not as long as the lanes.', report.warnings[0]];
  return { ok: true, text: [`${total} written into ${targetText(session)}.`, ...notes.filter(Boolean)].join(' ') };
}
