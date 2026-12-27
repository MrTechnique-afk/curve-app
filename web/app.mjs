/** The Curve page: holds the session, connects the controls to the engine, and talks to Live. */
import { defaultRecipe, GRIDS, METHODS, SHAPES } from '../engine/generators.mjs';
import { copyShape, invert, isAsGenerated, regenerate, reroll, reverse, scaleToRange, vary } from '../engine/lanes.mjs';
import { rng } from '../engine/random.mjs';
import {
  addTarget, MAX_BEATS, movementFor, newSession, parse, rematch, removeLane, replaceLane, resize, retarget, sameParameter, serialise,
} from '../engine/session.mjs';
import { createHistory } from '../engine/history.mjs';
import { applyPreset, BUILT_IN_PRESETS, makePreset, parsePreset, startingTop } from '../engine/presets.mjs';
import { canFollow, stopFollowing, updateFollowers } from '../engine/links.mjs';
import { fitsClip, loopLength, repeatSession, setLoop, SHORTEST_LOOP, stretchLoop, updateLoops } from '../engine/loops.mjs';
import { applyShape, makeShape, parseShape } from '../engine/shapes.mjs';
import { barBeatToBeats } from '../engine/notation.mjs';
import { connectTransport } from './transport.mjs';
import { createLaneView } from './lane-view.mjs';
import { controlsFor, createInspector, gridIndex } from './inspector.mjs';
import { createRuler } from './ruler.mjs';
import { createPlayhead, createPlayheadLine } from './playhead.mjs';
import {
  bendAll, copyPoints, depth, doubleSpeed, editPoints, halfSpeed, oppositePairs, panView, pasteFrom, pastePoints, restoreLocked, smooth, spreadLine, swapLines,
  swing, within, withLineOf, zoomView, allLocked,
} from './edits.mjs';
import { icon, linePicture, recipePicture } from './icons.mjs';
import { exampleTargets } from './example.mjs';
import { createDemoPanel } from './demo-panel.mjs';
import { loadLanes, movedLines, offsetIn } from '../engine/load.mjs';
import { chooseExisting } from './existing.mjs';
import { chooseNotes } from './follow-notes.mjs';
import { chooseSound } from './follow-sound.mjs';
import { packWrite, shortOf, unpackWrite } from './last-write.mjs';
import { createLineChoice, lineRecipe, LINES, watchSelected } from './line-choice.mjs';
import { connectMapMode } from './map-mode.mjs';
import { chooseTargets } from './picker.mjs';
import { choosePreset } from './preset-picker.mjs';
import { askFollow } from './follow.mjs';
import { listenToDevice, stepsWithoutPage, stopAdding } from './device-tasks.mjs';
import { clipToFit, loadFirst, selectedAutomation, startingRecipe } from './knobs.mjs';
import { createTails } from './tails.mjs';
import { NO_LANES, autoText, autoWaits, isOwnButton, lanesToAsk, ownLines, placeKey, quickChange, readCandidates, stillOwn, targetText, whereToSee, writeText } from './quick.mjs';
import { chooseSongParts } from './song-parts.mjs';
import { outcomeOf, variationsReport, writeVariations } from './variations.mjs';
import { recordKnob } from './record.mjs';
import { createEventList, namesIn, sessionInReport } from '../live/problem-report.mjs';
import { reportProblem } from './report-problem.mjs';
import { connectToolbars } from './toolbar.mjs';
import { createUpdates } from './update.mjs';
import { COMMAND, askText, closeMenu, copyField, copyText, h, setOptions, setText, showDialog, toggleMenu } from './dom.mjs';
import { finerValue, learnScale, scaleOf } from './scales.mjs';
import { barLength, count, formatValue, isLocked, nameOf, parseValue, positionText, rangeText, readBars, readReport, setLock, snapValue, valueCount } from './format.mjs';

const $ = (id) => document.getElementById(id);
const DEFAULT_UI = {
  theme: 'auto', graph: 'fit', snap: true, grid: 0.25, varyAmount: 0.3, writeFirst: false, autoWrite: false, autoPlace: '', wroteTo: null, own: null, loadedLines: null,
  scope: 'all', tool: 'point', settings: true, panel: 'generate', tools: true, playhead: true, makers: 'random',
};
const MAX_POINTS = 1000;
const TOOLS = [
  { id: 'point', icon: 'points', label: 'Points', hint: 'Move and bend points. Double-click adds one (1)' },
  { id: 'draw', icon: 'draw', label: 'Draw', hint: 'Draw a line by hand (2)' },
  { id: 'steps', icon: 'steps', label: 'Steps', hint: 'Draw held levels on the snap grid (3)' },
];
const SWING_AMOUNT = 0.5;
const [MIN_LANE, MAX_LANE, NARROW_LANE, LOW_LANE] = [30, 170, 72, 40];
/** From this many lanes on, there is a field to find one. */
const MANY_LANES = 9;
const CHECK_WHEN_OFFLINE_MS = 4000;
const CHECK_WHEN_ONLINE_MS = 15000;
const MESSAGE_MS = 6000;

let transport;
let link;
let store;
let demoPanel = null;
let history;
/** Name, where to write, and what Live says about time. Kept out of undo. */
let details = { name: 'Untitled', destination: { kind: 'session', scene: 0 }, meter: { num: 4, den: 4 }, tempo: 120 };
/** Parameters as found in the open Set, by lane id. Undo can bring back older addresses, which are replaced from here. */
let found = new Map();
/** What is on screen. During a drag it differs from current(). */
let session;
let ui = { ...DEFAULT_UI };
/** The active lane: the settings panel shows it, and Copy and Spread start from it. It is always one of the selected lanes. */
let selectedId = null;
let selectedIds = new Set();
/** Bars chosen on the ruler, in beats. Generate and Edit then only change those. */
let timeRange = null;
/** The part of the length that is visible, or null for all of it. */
let zoom = null;
/** The lane that fills the page, if any. */
let enlargedId = null;
/** Tracks whose lanes are folded away, by path and name. */
let folded = new Set();
/** What was typed in “Find lanes”. Only lanes with all these words are shown. */
let laneFilter = '';
let copied = null;
let ruler;
let playhead;
let playheadLine;
/** After a render: keeps one button of each row of tools within reach of the Tab key. */
let updateToolbars;
let inspector;
/** Problems with finding a lane's parameter, by lane id. */
let issues = new Map();
let presets = [];
let savedSessions = [];
/** Saved presets that this version cannot read. They are kept in the file as they are. */
let unreadPresets = [];
/** Lines the user saved as shapes. The file has them among the presets, because earlier versions keep the presets that they cannot read. */
let shapes = [];
/** The name under which the session on the page was saved or opened, so that only its own copy is replaced without asking. */
let savedAs = null;
/** Live's answer to the last status check, or null before the first. */
let status = null;
let scenes = [];
/** The tracks of the Set as last read. */
let liveNames = [];
/** The points of each lane as last written, and where. */
let written = { place: '', points: new Map() };
/** What the last write reported, to see whether it is still in Live, and what is known when it is not. */
let lastWrite = null;
let writeNote = '';
/** The last write that was gone from Live. Redo there can bring it back. */
let goneWrite = null;
function forgetWrite(note = '') { written = { place: '', points: new Map() }; lastWrite = null; lastPutBack = null; writeNote = note; }
/** The report of putting clips back, for as long as the status says so. */
let lastPutBack = null;
/** Differences in length between lanes and clips that the user has already agreed to. */
const acceptedLengths = new Set();
let masterSeed = randomSeed();
let playing = false;
let busy = false;
/** Only when the page comes from Curve's own server. */
let updates = null;
let writing = false;
let lastRead = 0;
const views = new Map();

/** The bars that a shorter length cut off. */
const tails = createTails();
function randomSeed() { return Math.floor(Math.random() * 1000000); }

// --- State ---

const memo = {};

/** The session as recorded, with today's details and parameter addresses. Same object until something changes. */
function current() {
  const base = history.current;
  if (memo.base !== base || memo.details !== details || memo.found !== found) {
    Object.assign(memo, { base, details, found, value: { ...base, ...details, lanes: withFoundTargets(base.lanes) } });
  }
  return memo.value;
}

function withFoundTargets(lanes) {
  let changed = false;
  const next = lanes.map((l) => {
    const now = found.get(l.id);
    const same = now && now !== l.target && nameOf(now) === nameOf(l.target)
      && now.min === l.target.min && now.max === l.target.max && now.quantized === l.target.quantized;
    if (!same) return l;
    changed = true;
    return { ...l, target: now };
  });
  return changed ? next : lanes;
}

const laneById = (id) => session.lanes.find((l) => l.id === id);
/** Tells for a parameter whether one of these lanes has it. */
const takenBy = (lanes) => (target) => lanes.some((l) => sameParameter(l.target, target));
const trackKey = ({ trackPath, trackName }) => `${trackPath} ${trackName}`;

/** Lanes in the order they are shown: tracks in the order they were first added, each with all its lanes. */
function shownLanes(lanes = session.lanes) {
  const tracks = new Map();
  for (const l of lanes) {
    const key = trackKey(l.target);
    if (!tracks.has(key)) tracks.set(key, []);
    tracks.get(key).push(l);
  }
  return [...tracks.values()].flat();
}

const wholeView = () => ({ from: 0, to: session.lengthBeats });

/** Show a change without recording it. Used while dragging. */
function draft(next) {
  ({ session } = updateFollowers(next, current()));
  renderLanes();
}

/** True when nothing is different, such as after a point was dragged back to its place. */
function isUnchanged(next) {
  const now = current();
  if (next === now) return true;
  if (next.lengthBeats !== now.lengthBeats || next.lanes.length !== now.lanes.length) return false;
  return JSON.stringify({ ...next, lanes: next.lanes.filter((l, i) => l !== now.lanes[i]) }) === JSON.stringify({ ...now, lanes: now.lanes.filter((l, i) => l !== next.lanes[i]) });
}

/** Record a change as one undo step, show it and save it. Lanes that follow a changed lane change in the same step. */
function commit(next, label, seed = null) {
  if (isUnchanged(next)) { cancel(); return; }
  const { session: settled, stopped } = updateFollowers(updateLoops(tails.keep(next, current()), current()), current());
  history.push(settled, { label, seed });
  originOf.set(history.currentId, origin);
  if (!goneWrite) writeNote = '';
  setText($('message'), '');
  // A result that needs no attention is out of date after the next change.
  if ($('report').dataset.done) hideReport();
  refresh();
  if (stopped.length) sayStopped(stopped);
  writeSoon();
}

function cancel() { session = current(); render(); }

function refresh() { session = current(); render(); save(); }

function setDetails(changes) {
  // It can name the place that Write went to before.
  if (changes.destination) setText($('message'), '');
  details = { ...details, ...changes };
  refresh();
  if (changes.destination) playhead.changed(null);
}

function changeLane(id, change, label, options = {}) {
  const name = laneById(id)?.target.paramName;
  if (name) changeLanes([id], change, `${label}: ${name}`, options);
}

/**
 * Changes several lanes as one undo step.
 * @returns {number} how many lanes changed
 */
function changeLanes(ids, change, label, { final = true, seed = null } = {}) {
  const base = current();
  const wanted = new Set(ids);
  let changed = 0;
  const lanes = base.lanes.map((l) => {
    const next = wanted.has(l.id) ? change(l, base) : l;
    if (next !== l) changed += 1;
    return next;
  });
  if (!changed) { if (final) cancel(); return 0; }
  const next = { ...base, lanes };
  if (final) commit(next, label, seed);
  else draft(next);
  return changed;
}

/** The lanes an action is for: one lane by id, or every selected lane when the id is null. */
const idsFor = (id) => (id === null ? [...selectedIds] : [id]);
const labelFor = (text, ids) => (ids.length === 1 ? `${text}: ${laneById(ids[0])?.target.paramName ?? ''}` : `${text}: ${count(ids.length, 'lane')}`);
const inRange = () => (timeRange ? ` in ${rangeText(timeRange.start, timeRange.end, session.meter).toLowerCase()}` : '');

let packed = { written: null, report: null, value: null };
/** The last write as it is saved. Made only once for each write, because it can be long. */
function keptWrite() {
  if (packed.written !== written || packed.report !== lastWrite) packed = { written, report: lastWrite, value: packWrite(written, lastWrite) };
  return packed.value;
}

function save() {
  store.set({ version: 1, session: current(), sessions: savedSessions, presets: [...presets, ...shapes, ...unreadPresets], ui: { ...ui, selected: [selectedId, ...selectedIds], lastWrite: keptWrite() } });
}

function setUi(changes) { ui = { ...ui, ...changes }; applyLook(); render(); save(); }

// --- Messages ---

let messageTimer = null;
/** What a problem report says about the time before it. */
const events = createEventList();
/** Which lanes stopped following in the present action. The action's own message then has this added. */
let stoppedText = '';
function say(text, long = false) {
  setText($('message'), [text, stoppedText].filter(Boolean).join(' '));
  events.add('Message', $('message').textContent);
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => setText($('message'), ''), long ? MESSAGE_MS * 2 : MESSAGE_MS);
}
function sayStopped(ids) {
  stoppedText = ids.length === 1 ? `${laneById(ids[0])?.target.paramName} no longer follows another lane.` : `${ids.length} lanes no longer follow another lane.`;
  say('', true);
  queueMicrotask(() => { stoppedText = ''; });
}
const sayError = (error) => say(error?.message || 'Something went wrong. Try again.', true);

async function copySeed(seed) {
  const back = document.activeElement;
  const field = h('input', { type: 'text', class: 'sr-only', value: seed, 'aria-hidden': 'true' });
  document.body.append(field);
  let copied = copyField(field);
  field.remove();
  back?.focus?.({ preventScroll: true });
  if (!copied) copied = await navigator.clipboard?.writeText(seed).then(() => true, () => false);
  say(copied ? `Copied the seed ${seed}.` : `The seed could not be copied. It is ${seed}.`);
}

// --- What the lanes can do ---

/** Selects a lane, and maybe others with it. The same words as `actions.select`. */
function choose(id, { toggle, upTo, add }) {
  let next = new Set([id]);
  let active = id;
  if (toggle) {
    next = new Set(selectedIds);
    if (!next.delete(id)) next.add(id);
    else if (!next.size) return;
    else active = next.has(selectedId) ? selectedId : [...next].at(-1);
  } else if (upTo) {
    const order = visibleLanes().map((l) => l.id);
    const [a, b] = [order.indexOf(selectedId), order.indexOf(id)].sort((x, y) => x - y);
    next = new Set(order.slice(Math.max(0, a), b + 1));
  } else if (add && selectedIds.has(id)) next = selectedIds;
  if (active === selectedId && next.size === selectedIds.size && [...next].every((x) => selectedIds.has(x))) return;
  selectedId = active;
  selectedIds = next;
  render();
}

const actions = {
  say,
  cancel,
  copy: copySeed,
  /**
   * @param {{toggle?:boolean, upTo?:boolean, add?:boolean}} [how] toggle: add or take away this lane;
   *   upTo: every lane from the active one to this one; add: keep the other selected lanes
   */
  select(id, { toggle = false, upTo = false, add = false } = {}) {
    const { scope } = ui;
    const before = [selectedId, selectedIds];
    choose(id, { toggle, upTo, add });
    ui = { ...ui, scope: selectedIds.size === session.lanes.length ? 'all' : 'selected' };
    if (ui.scope !== scope) render();
    if (ui.scope !== scope || before[0] !== selectedId || before[1] !== selectedIds) save();
  },
  enlarge(id) {
    enlargedId = enlargedId === id ? null : id;
    actions.select(id);
    render();
  },
  toggleOn(id) { changeLane(id, (l) => ({ ...l, on: !l.on }), laneById(id).on ? 'Turn off' : 'Turn on'); },
  toggleLock(id) {
    const ids = idsFor(id);
    const locked = !ids.every((x) => laneById(x).locked);
    changeLanes(ids, (l) => (l.locked === locked ? l : { ...l, locked }), labelFor(locked ? 'Lock' : 'Unlock', ids));
  },
  setMethod(id, method, more = {}) {
    const ids = idsFor(id);
    changeLanes(ids, (l, s) => {
      if (allLocked(l, s, timeRange)) return l;
      if (method === 'drawn') return { ...l, recipe: { ...l.recipe, method } };
      const { seed, lo, hi, repeatBeats, weights } = l.recipe;
      // A lane that is given this method alone joins the movement of the lanes that have it already.
      const { movement } = (s.lanes.find((x) => x.id !== l.id && x.recipe.method === 'together') ?? l).recipe;
      const recipe = defaultRecipe({ method, seed, movement, lo, hi, repeatBeats, weights, ...more });
      return within(l, s, timeRange, (x) => regenerate({ ...x, recipe }, s));
    }, labelFor('Method', ids));
  },
  /** A flat line at the parameter's present value, to draw on. Locked bars stay. */
  flatten(id) {
    const ids = idsFor(id);
    const changed = changeLanes(ids, (l, s) => {
      const { min, max, value } = l.target;
      const v = Math.min(l.recipe.hi, Math.max(l.recipe.lo, (value - min) / (max - min) || 0));
      const join = l.target.quantized ? 'hold' : 'line';
      const next = editPoints(l, s, timeRange, (_, length) => [{ t: 0, v, join: 'line' }, { t: length, v, join }]);
      return next === l || timeRange ? next : { ...next, recipe: { ...l.recipe, method: 'drawn' } };
    }, labelFor('Flat line', ids));
    if (!changed) say('Nothing was changed. The lane is locked or already flat.');
  },
  /** Locks everything but the bars that are to change, in one lane or in all. */
  async lockExcept(id) {
    const every = h('input', { type: 'checkbox' });
    const { meter, lengthBeats } = session;
    const typed = await askText('Lock all bars except some', 'Bars to leave unlocked, for example 9-12', { accept: 'Lock the others',
      more: session.lanes.length > 1 ? [h('label', { class: 'picker-row' }, every, h('span', { text: 'Do this in every lane' }))] : [] });
    if (!typed) return;
    const open = readBars(typed, meter, lengthBeats);
    if (!open) { say(`Nothing was locked. Type bars from 1 to ${Math.ceil(barsLong())}, for example 9-12.`, true); return; }
    const lockedRanges = open.reduce((ranges, { start, end }) => setLock(ranges, start, end, false), [{ start: 0, end: lengthBeats }]);
    const base = current();
    commit({ ...base, lanes: base.lanes.map((l) => (every.checked || l.id === id ? { ...l, lockedRanges } : l)) }, `Lock all bars except ${typed}`);
    say(`Reroll and Vary now change only ${/^\d+$/.test(typed) ? 'bar' : 'bars'} ${typed}.`);
  },
  setRecipe(id, changes, final) {
    const ids = idsFor(id);
    const edited = current().lanes.some((l) => ids.includes(l.id) && !l.locked && !l.lockedRanges.length && l.recipe.method !== 'drawn' && !generatedAsIs(l, current()));
    const fits = (l) => id !== null || Object.keys(changes).every((key) => controlsFor(l.recipe, l.target.quantized).has(key)
      && (key !== 'weights' || changes.weights.length === valueCount(l.target)));
    changeLanes(ids, (l, s) => (allLocked(l, s, timeRange) || !fits(l) ? l : within(l, s, timeRange, (x) => regenerate({ ...x, recipe: { ...x.recipe, ...changes } }, s))),
      labelFor('Settings', ids), { final });
    if (final && edited) say('The setting made a new line, so your own changes to it are gone. Undo brings them back.', true);
  },
  /** Repeats the first beats of the selected lanes, or stops that with 0. */
  setLoop(beats) {
    const ids = idsFor(null);
    let full = 0;
    changeLanes(ids, (l, s) => {
      const next = setLoop(l, beats, s);
      if (!next) full += 1;
      return next ?? l;
    }, labelFor(beats ? 'Repeat' : 'Stop repeating', ids));
    if (full) { say(`${count(full, 'lane')} not changed, because the repeats would need more than ${MAX_POINTS} points.`, true); return; }
    const loop = loopLength({ recipe: { repeatBeats: beats } }, session.lengthBeats);
    const isWhole = (n) => Math.abs(n - Math.round(n)) < 1e-6;
    if (loop && !isWhole(session.lengthBeats / loop)) {
      const times = [2, 3, 4, 5, 6, 7, 8].find((n) => isWhole((n * session.lengthBeats) / loop) && n * session.lengthBeats <= MAX_BEATS);
      const longer = times ? ` With a Length of ${count(times * barsLong(), 'bar')} the repeats fit evenly.` : '';
      say(`The last repeat is cut off when the clip starts again.${longer}`);
    }
  },
  async askLoop() {
    const perBeat = 4 / session.meter.den;
    const inBeats = (length) => Number((length / perBeat).toFixed(3));
    const typed = await askText('Repeat every', `Length in beats, from ${inBeats(SHORTEST_LOOP)} to less than ${inBeats(session.lengthBeats)}`, { accept: 'Repeat' });
    if (!typed) return;
    const beats = Number(typed.replace(',', '.')) * perBeat;
    if (!(beats >= SHORTEST_LOOP && beats < session.lengthBeats)) { say('Nothing was changed. Type a number of beats that is shorter than the lane.', true); return; }
    actions.setLoop(beats);
  },
  /** A generated line is worked out again for the new range. One that was edited, varied or partly locked is fitted to it. */
  setRange(id, lo, hi, final) {
    const ids = idsFor(id);
    changeLanes(ids, (l, s) => {
      // The slider gives only one end. It stops at the other end of each lane.
      const low = lo === null ? l.recipe.lo : Math.min(snapValue(l.target, lo), hi ?? l.recipe.hi);
      const high = hi === null ? l.recipe.hi : Math.max(snapValue(l.target, hi), lo ?? l.recipe.lo);
      if (l.locked || (l.recipe.lo === low && l.recipe.hi === high)) return l;
      // The line of a follower is fitted to the new range from its source.
      if (l.follow) return { ...l, recipe: { ...l.recipe, lo: low, hi: high } };
      return generatedAsIs(l, s) ? regenerate({ ...l, recipe: { ...l.recipe, lo: low, hi: high } }, s) : scaleToRange(l, low, high);
    }, labelFor('Range', ids), { final });
  },
  /** @param {'lo'|'hi'} end */
  async typeRange(end) {
    const lane = laneById(selectedId);
    const v = lane && await actions.askValue(lane.id, lane.recipe[end], undefined, end === 'lo' ? 'Lowest value' : 'Highest value');
    if (typeof v === 'number') actions.setRange(null, end === 'lo' ? v : null, end === 'hi' ? v : null, true);
  },
  /**
   * Asks for a value as Live shows it, such as "500 Hz".
   * @returns {Promise<number|null>} 0..1, or null when nothing should change
   */
  async askValue(id, v, typed, title = 'Value') {
    const { target } = laneById(id);
    const [low, high] = [formatValue(target, 0), formatValue(target, 1)];
    const ask = (answer, more, typing) => askText(`${title} of ${target.paramName}`, `From ${low} to ${high}`, { value: answer, typing, accept: 'Set', more });
    let text = await ask(typed ?? formatValue(target, v), [], typed !== undefined);
    let value = text === null ? null : parseValue(target, text);
    // The question stays open, or the next keys would be taken as shortcuts.
    while (text !== null && value === null) {
      text = await ask(text, [h('p', { role: 'alert', text: `“${text}” is not a value of ${target.paramName}.` })], false);
      value = text === null ? null : parseValue(target, text);
    }
    if (text === null) return null;
    return exactValue(target, text, value);
  },
  /** Changes the lines as they are. While a slider is dragged, every step starts from the line before the drag. */
  adjust(kind, amount, final) {
    const ids = idsFor(null);
    const change = { smooth, depth, bend: bendAll }[kind](amount);
    changeLanes(ids, (l, s) => (amount === 0 ? l : editPoints(l, s, timeRange, change)), labelFor({ smooth: 'Smooth', depth: 'Depth', bend: 'Bend' }[kind], ids), { final });
  },
  /** Edits by hand keep the method, so that Reroll still works for the bars that are not locked. */
  setPoints(id, points, label, final) {
    if (points.length > MAX_POINTS) { cancel(); say(`A lane can have at most ${MAX_POINTS} points. Nothing was added.`, true); return; }
    let kept = false;
    changeLane(id, (l) => {
      if (points === l.points) return l;
      const allowed = restoreLocked(l, points);
      kept = allowed !== points;
      return JSON.stringify(allowed) === JSON.stringify(l.points) ? l : { ...l, points: allowed };
    }, label, { final });
    if (final && kept) say('Locked bars were not changed. Unlock them first to edit them.');
  },
  setLocks(id, lockedRanges) { changeLane(id, (l) => ({ ...l, lockedRanges }), 'Lock bars'); },
  reroll(id, seed = randomSeed()) {
    const before = JSON.stringify(laneById(id).points);
    const changed = changeLanes([id], (l, s) => within(l, s, timeRange, (x) => reroll(x, s, seed)), labelFor('Reroll', [id]), { seed });
    if (changed && JSON.stringify(laneById(id).points) === before) say(`${laneById(id).target.paramName} repeats a fixed shape, so Reroll gives the same line. Use Vary, or choose another method.`, true);
    if (!changed) say(laneById(id).recipe.method === 'drawn' ? 'A drawn lane has no random settings. Choose a method to reroll it.' : 'This lane is locked, so it was not rerolled.');
  },
  applyPreset(id, choice) {
    const [kind, key] = [choice.slice(0, choice.indexOf(':')), choice.slice(choice.indexOf(':') + 1)];
    const preset = kind === 'saved' ? presets[Number(key)] : BUILT_IN_PRESETS.find((p) => p.id === key);
    if (!preset) return;
    const ids = idsFor(id);
    const shownId = id ?? selectedId;
    const before = laneById(shownId).recipe;
    const suits = (l) => (preset.for === 'stepped') === l.target.quantized;
    changeLanes(ids, (l, s) => (allLocked(l, s, timeRange) || !suits(l) ? l : within(l, s, timeRange, (x) => applyPreset(preset, x, s))), labelFor(`Preset ${preset.name}`, ids));
    const { lo, hi } = laneById(shownId).recipe;
    const kept = lo === before.lo && hi === before.hi && (lo !== preset.recipe.lo || hi !== preset.recipe.hi);
    say(`${preset.description ? `${preset.name}: ${preset.description}` : `Applied ${preset.name}.`}${kept ? ' The lane keeps its own range.' : ''}`, true);
  },
  async choosePreset() {
    const l = laneById(selectedId);
    const choice = l && await choosePreset({ target: l.target, presets, lanes: selectedIds.size });
    if (choice) actions.applyPreset(null, choice);
  },
  async follow(id) {
    const follow = await askFollow(laneById(id), shownLanes(), selectedId);
    const source = follow && laneById(follow.laneId);
    if (!source || !laneById(id)) return;
    changeLane(id, (l) => ({ ...l, follow, recipe: { ...l.recipe, repeatBeats: 0 } }), 'Follow');
    say(`${laneById(id).target.paramName} now follows ${nameOf(source.target)}. It changes whenever that lane changes.`, true);
  },
  /** Changes the link of every selected lane that has one. Locked lanes stay as they are, and a change that would make a loop is left out. */
  setFollow(changes, final) {
    const ids = idsFor(null).filter((id) => laneById(id).follow);
    let lanes = session.lanes;
    changeLanes(ids, (l) => {
      const follow = { ...l.follow, ...changes };
      if (l.locked || !canFollow(lanes, l.id, follow.laneId)) return l;
      const next = { ...l, follow };
      lanes = lanes.map((x) => (x.id === l.id ? next : x));
      return next;
    }, labelFor('Follow', ids), { final });
  },
  stopFollowing(id) {
    const ids = idsFor(id).filter((x) => laneById(x).follow);
    changeLanes(ids, stopFollowing, labelFor('Stop following', ids));
    say(ids.length === 1 ? `${laneById(ids[0]).target.paramName} keeps its line and no longer changes with the other lane.` : `${ids.length} lanes keep their lines and no longer change with other lanes.`);
  },
  async savePreset(id) {
    const name = await askText('Save as preset', 'Preset name');
    if (!name || !await mayReplace(presets, name, 'preset') || !laneById(id)) return;
    presets = [...presets.filter((p) => p.name !== name), makePreset(laneById(id), name, { session: current() })];
    refresh();
    say(`Saved the preset “${name}”.`);
  },
  async chooseTarget(id) {
    const l = laneById(id);
    const taken = takenBy(current().lanes.filter((other) => other.id !== id));
    const [target] = await chooseTargets({ link, taken, single: true, title: `Choose the parameter for ${l.target.paramName}` });
    if (!target) return;
    // The step in history has the new parameter, so that Undo can bring the old one back.
    found = new Map(found);
    found.delete(id);
    issues = new Map(issues);
    issues.delete(id);
    commit(retarget(current(), id, target), `Parameter: ${target.paramName}`);
  },
  menu(id) {
    const l = laneById(id);
    const others = session.lanes.length > 1;
    const change = (label, run) => ({ label, disabled: l.locked, run: () => changeLane(id, run, label) });
    return [
      change('Vary', (x, s) => within(x, s, timeRange, (y) => vary(y, s, { amount: ui.varyAmount, seed: randomSeed() }))),
      change('Upside down', (x, s) => edits.invert(x, s)),
      change('Reverse', (x, s) => edits.reverse(x, s)),
      { label: 'Flat line', disabled: l.locked, run: () => actions.flatten(id) },
      { label: 'Follow notes…', disabled: l.locked, run: () => followNotesOf(id) },
      { label: 'Follow a sound…', disabled: l.locked, run: () => followSoundOf(id) },
      { label: 'Record a knob…', disabled: l.locked, run: () => recordInto(id) },
      { label: 'Copy to lanes…', disabled: !others, run: () => copyLine(id) },
      { label: l.follow ? 'Change what it follows…' : 'Follow another lane…', disabled: l.locked || !others, run: () => actions.follow(id) },
      l.follow ? { label: 'Stop following', run: () => actions.stopFollowing(id) } : [],
      null,
      { label: 'Lock all bars', disabled: l.lockedRanges.length === 1 && l.lockedRanges[0].start === 0 && l.lockedRanges[0].end === session.lengthBeats,
        run: () => actions.setLocks(id, [{ start: 0, end: session.lengthBeats }]) },
      { label: 'Lock all bars except…', run: () => actions.lockExcept(id) },
      { label: 'Unlock all bars', disabled: !l.lockedRanges.length, run: () => actions.setLocks(id, []) },
      null,
      { label: 'Choose another parameter…', run: () => actions.chooseTarget(id) },
      { label: 'Remove lane', run: () => { removeAndFocus(id, () => commit(removeLane(current(), id), `Remove: ${l.target.paramName}`)); say(`Removed ${l.target.paramName}. Undo brings it back.${staysInLive([id])}`); } },
    ].flat();
  },
};

/** The removed lane had the focus, so it goes to the lane that is selected next. */
function removeAndFocus(id, remove) {
  const order = shownLanes().map((l) => l.id);
  const at = order.indexOf(id);
  const next = order[at + 1] ?? order[at - 1];
  if (next) { selectedId = next; selectedIds = new Set([next]); }
  remove();
  if (next) views.get(next)?.focus(); else $('add-list').focus();
}

const asIs = new WeakMap();
function generatedAsIs(l, s) {
  if (!asIs.has(l)) asIs.set(l, l.lockedRanges.length === 0 && isAsGenerated(l, s));
  return asIs.get(l);
}

async function copyLine(id) {
  const from = laneById(id);
  const boxes = session.lanes.filter((l) => l.id !== id).map((l) => {
    const box = h('input', { type: 'checkbox', disabled: l.locked });
    return { l, box, row: h('label', { class: 'picker-row' }, box, h('span', { text: `${nameOf(l.target)}${l.locked ? ' (locked)' : ''}` })) };
  });
  const opposite = h('input', { type: 'checkbox' });
  const ok = await showDialog({
    title: `Copy the line of ${from.target.paramName}`,
    body: [h('p', { text: `Each lane keeps its own range and its locked bars.${timeRange ? ` Only${inRange().replace(' in', '')} will change.` : ''}` }), boxes.map((b) => b.row),
      h('h3', { text: 'Direction' }), h('label', { class: 'picker-row' }, opposite, h('span', { text: 'Opposite: go down where this lane goes up' }))],
    buttons: [{ label: 'Cancel', value: false }, { label: 'Copy', value: true, main: true }],
  });
  const wanted = new Set(boxes.filter((b) => b.box.checked).map((b) => b.l.id));
  if (!ok) return;
  if (!wanted.size) { say('No lane was ticked, so nothing was copied.'); return; }
  const base = current();
  const lanes = base.lanes.map((l) => (wanted.has(l.id) ? withLineOf(from, l, base, timeRange, { opposite: opposite.checked }) : l));
  commit({ ...base, lanes }, `Copy line: ${from.target.paramName}`);
  say(`Copied to ${count(wanted.size, 'lane')}.`);
}

/** Draws a line on the notes of a clip, inside the lane's own range. Locked bars stay. */
async function followNotesOf(id) {
  const { target } = laneById(id);
  const picked = await chooseNotes({ link, name: target.paramName, lengthBeats: current().lengthBeats });
  if (!picked) return;
  drawInside(id, picked.points, 'Follow notes');
  say(`${target.paramName} follows the notes of ${picked.from}. It does not change by itself when you edit the notes.`, true);
}

/** Draws a line on the sound of an audio clip or a file, inside the lane's own range. Locked bars stay. */
async function followSoundOf(id) {
  const lane = laneById(id);
  const base = current();
  const picked = await chooseSound({ link, lane, session: base, range: timeRange, draw: (points, ranges) => lineInside(lane, base, points, ranges) });
  if (!picked) return;
  // The lane can have changed in the meantime, for example with a button on the device.
  if (laneById(id) !== lane) { say('The lane changed while the dialog was open. Follow the sound again.'); return; }
  changeLane(id, () => picked.lane, 'Follow a sound');
  say(`${lane.target.paramName} follows ${picked.from}. It does not change by itself when you edit the sound.`, true);
}

/** Puts a line from 0 to 1 between the lane's lowest and highest value, in some bars or, with null, in all of them. */
function lineInside(lane, base, points, ranges) {
  const line = { points, recipe: { lo: 0, hi: 1 } };
  const next = (ranges ?? [null]).reduce((result, range) => within(result, base, range, (x) => copyShape(line, x, base)), lane);
  return ranges && next !== lane ? { ...next, recipe: { ...next.recipe, repeatBeats: lane.recipe.repeatBeats } } : next;
}

/** Puts a line into the chosen bars or into all of them. */
function drawInside(id, points, label) {
  changeLane(id, (l, base) => lineInside(l, base, points, timeRange && [timeRange]), label);
}

/** Records a move in real time and draws it inside the lane's own range. Locked bars stay. */
async function recordInto(id) {
  const { target, recipe: { lo, hi } } = laneById(id);
  const { lengthBeats, meter, tempo } = current();
  const height = (target.value - target.min) / (target.max - target.min) || 0;
  const level = hi > lo ? Math.min(1, Math.max(0, (height - lo) / (hi - lo))) : 0.5;
  const recorded = await recordKnob({ name: target.paramName, lengthBeats, meter, tempo, level });
  if (!recorded) return;
  const line = { points: recorded.points, recipe: { lo: 0, hi: 1 } };
  changeLane(id, (l, base) => copyShape(line, l, base), 'Record a knob');
  say(`${target.paramName} has the line you recorded, between its lowest and highest value.`, true);
}

// --- Every lane ---

/** The lanes Generate is for. Locked lanes and lanes that are off are left out. Of all lanes, those that follow another are too, because they change with it. */
const generateLanes = () => current().lanes.filter((l) => l.on && !l.locked && (ui.scope === 'all' ? !l.follow : selectedIds.has(l.id)));

/** Runs a change on the lanes Generate is for, or says why there are none. `change` gets the lane, the session and a seed of its own. */
function generateWith(label, change, { seed = randomSeed(), none = 'Nothing was changed. The bars are locked.' } = {}) {
  if (!current().lanes.length) { say('Add a control first.'); return false; }
  const ids = generateLanes().map((l) => l.id);
  if (isRowOpen && !lineLane && (ui.scope === 'selected' || current().lanes.length === 1)) {
    say(`${clicked.paramName} is selected in Live and has no lane yet, so nothing was generated. Choose a line in the row to add it, or press Done to go on with ${laneById(selectedId)?.target.paramName ?? 'the selected lanes'}.`, true);
    return false;
  }
  if (!ids.length) { say(ui.scope === 'all' ? 'Every lane is locked, turned off or follows another lane, so nothing was generated.' : 'The selected lanes are locked or turned off, so nothing was generated.'); return false; }
  const changed = changeLanes(ids, (l, s) => (allLocked(l, s, timeRange) ? l : change(l, s, rng(seed).fork(l.id).int(0, 999999))), `${label}${inRange()}: ${count(ids.length, 'lane')}`, { seed });
  const isPart = ui.scope === 'selected' && current().lanes.length > ids.length;
  say(changed ? `${label}${inRange()}: ${count(changed, 'selected lane')} changed.${isPart ? ' Choose “All unlocked” to change every lane.' : ''}`.replace(isPart ? '' : 'selected ', '') : none);
  return changed > 0;
}

/** Why a dialog does not list every lane. */
function leftOut({ lanes }, shown) {
  const missing = lanes.length - shown.length;
  if (!missing) return '';
  return ui.scope === 'selected' ? `Only the selected lanes are listed. ${count(missing, 'other lane')} will not change. To change them too, cancel and choose “All unlocked” under Generate.`
    : `${count(missing, 'lane')} will not change, because ${missing === 1 ? 'it is' : 'they are'} locked, turned off or following another lane.`;
}

/** Makes the lanes that Generate is for go along with the parts of a song, on all their tracks at once. */
async function songParts() {
  const lanes = generateLanes().filter((l) => !allLocked(l, current(), timeRange));
  if (!lanes.length) { say('Every lane here is locked, turned off or follows another lane.'); return; }
  const opened = current();
  const picked = await chooseSongParts({ link, session: opened, lanes, range: timeRange, seed: randomSeed, note: leftOut(opened, lanes) });
  if (!picked) return;
  if (current() !== opened) { say('The lanes changed while the dialog was open. Open Song parts again.'); return; }
  const label = `Song parts${inRange()}`;
  commit(picked.session, `${label}: ${count(picked.changed, 'lane')}`, picked.seed);
  say(`${label}: ${count(picked.changed, 'lane')} changed.${picked.session.lengthBeats === opened.lengthBeats ? '' : ` The lanes now have ${count(barsLong(), 'bar')}.`}`);
}

function rerollEvery(seed = randomSeed()) {
  masterSeed = seed;
  generateWith('Reroll', (l, s, own) => within(l, s, timeRange, (x) => reroll(x, s, own, ui.scope === 'all' ? { movement: movementFor(seed) } : {})),
    { seed, none: 'No lane was rerolled. Drawn lanes have no random settings. Choose a method first.' });
  render();
}

function rerollSelected() {
  const ids = [...selectedIds];
  const seed = randomSeed();
  const changed = changeLanes(ids, (l, s) => within(l, s, timeRange, (x) => reroll(x, s, rng(seed).fork(l.id).int(0, 999999))), labelFor(`Reroll${inRange()}`, ids), { seed });
  if (!changed) say('No lane was rerolled. The selected lanes are locked or drawn.');
}

const varyEvery = () => generateWith('Vary', (l, s, own) => within(l, s, timeRange, (x) => vary(x, s, { amount: ui.varyAmount, seed: own })));

/** Gives the lanes a method and generates them with new seeds. */
function generate(method, more = {}) {
  masterSeed = randomSeed();
  const name = more.shape ? SHAPES.find((x) => x.id === more.shape).label : METHODS.find((m) => m.id === method).label;
  generateWith(name, (l, s, own) => {
    const { lo, hi, repeatBeats, weights } = l.recipe;
    const recipe = defaultRecipe({ method, seed: own, movement: movementFor(masterSeed), lo, hi, repeatBeats, weights, ...more });
    return within(l, s, timeRange, (x) => regenerate({ ...x, recipe }, s));
  }, { seed: masterSeed });
  render();
}

// --- Shapes of the user ---

/** How many of the saved shapes get a button of their own. */
const SHAPE_BUTTONS = 6;
const SHAPE_PICTURE = { width: 60, height: 18 };

async function saveShape() {
  const lane = laneById(selectedId);
  if (!lane) return;
  const range = timeRange;
  const shape = makeShape(lane, '', current(), range);
  if (!shape) { say('This line is flat, so there is no shape to save.'); return; }
  const bars = count(Number((shape.lengthBeats / barLength(session.meter)).toFixed(2)), 'bar');
  const name = (await askText('Save as a shape', 'Name', { more: [h('p', { class: 'soft', text: `Saves ${bars} of ${lane.target.paramName}. You can use the shape on any lane.` })] }))?.trim();
  if (!name || !await mayReplace(shapes, name, 'shape')) return;
  shapes = [...shapes.filter((x) => x.name !== name), { ...shape, name }];
  ui = { ...ui, makers: 'shapes' };
  refresh();
  say(`Saved the shape “${name}”. Its button is under Shapes.`);
}

function generateShape(shape) {
  let full = 0;
  generateWith(shape.name, (l, s) => {
    const next = applyShape(shape, l, s, timeRange);
    if (!next) { full += 1; return l; }
    return JSON.stringify([next.points, next.recipe]) === JSON.stringify([l.points, l.recipe]) ? l : next;
  }, { none: 'Nothing was changed. The lanes have this shape already, or the bars are locked.' });
  if (full) say(`“${shape.name}” is too short to repeat over ${count(barsLong(), 'bar')}, because that needs more than ${MAX_POINTS} points. Choose some bars first, or make the lanes shorter.`, true);
}

const shapePicture = (shape) => linePicture(shape.points, { ...SHAPE_PICTURE, lengthBeats: shape.lengthBeats });

let shownShapes = null;
function renderShapes() {
  if (shownShapes === shapes) return;
  shownShapes = shapes;
  $('own-shapes').hidden = !shapes.length;
  $('own-shapes').replaceChildren(
    ...shapes.slice(-SHAPE_BUTTONS).reverse().map((shape) => h('button', { type: 'button', class: 'own-shape', title: `${shape.name}, a shape of your own. It repeats over the lane, or fills the chosen bars`, onclick: () => generateShape(shape) }, shapePicture(shape), h('span', { text: shape.name }))),
    h('button', { type: 'button', onclick: shapesDialog }, 'My shapes…'));
}

const shapesDialog = () => manage({
  title: 'My shapes',
  empty: 'There are no saved shapes. Select a lane and press “Save shape…” under Generate, Shapes.',
  list: () => shapes,
  replace: (list) => { shapes = list; refresh(); },
  show: (shape) => ({ text: shape.name, picture: shapePicture(shape) }),
  openLabel: 'Use',
  open: generateShape,
});

/** Where an audio track has no clip in the Arrangement, by lane id, and what that was asked for. */
let noClip = { key: '', ranges: new Map() };
let gapTimer;
const LOOK_FOR_GAPS_MS = 600;

/** Marks the bars that Write would leave out, before anyone draws in them. Asks Live only after the place or the lanes changed. */
function lookForGaps({ again = false } = {}) {
  const now = current();
  const key = now.destination.kind === 'arrangement' && status?.live && lanesOn().length
    ? JSON.stringify([now.destination, now.lengthBeats, now.lanes.map((l) => [l.id, l.target.key, l.on])]) : '';
  if (key === noClip.key && !again) return;
  clearTimeout(gapTimer);
  if (key !== noClip.key) {
    const had = noClip.ranges.size;
    noClip = { key, ranges: new Map() };
    if (had) renderLanes();
  }
  if (key) gapTimer = setTimeout(() => readGaps(key), LOOK_FOR_GAPS_MS);
}

async function readGaps(key) {
  if (busy) { gapTimer = setTimeout(() => readGaps(key), LOOK_FOR_GAPS_MS); return; }
  const plan = await link.plan(current()).catch(() => null);
  if (!plan || key !== noClip.key) return;
  const ranges = new Map();
  for (const { laneIds, start, end } of plan.noClip) for (const id of laneIds) ranges.set(id, [...(ranges.get(id) ?? []), { start, end }]);
  if (JSON.stringify([...ranges]) === JSON.stringify([...noClip.ranges])) return;
  noClip = { key, ranges };
  renderLanes();
}

/** Runs a change that needs all the lanes at once, such as trading lines. */
function betweenLanes(label, change, seed = null) {
  const lanes = shownLanes(generateLanes());
  if (lanes.length < 2) { say(ui.scope === 'selected' ? 'Select two or more lanes first, or choose “All unlocked”.' : 'This needs at least two unlocked lanes.', true); return; }
  const base = current();
  const next = new Map(change(lanes, base).map((l) => [l.id, l]));
  commit({ ...base, lanes: base.lanes.map((l) => next.get(l.id) ?? l) }, `${label}${inRange()}: ${count(lanes.length, 'lane')}`, seed);
}

function swapEvery() { const seed = randomSeed(); betweenLanes('Swap lanes', (lanes, s) => swapLines(lanes, s, timeRange, seed), seed); }
function pairOpposites() { betweenLanes('Opposite pairs', (lanes, s) => oppositePairs(lanes, s, timeRange)); }
function spreadActive() {
  const seed = randomSeed();
  const source = current().lanes.find((l) => l.id === selectedId);
  if (source) betweenLanes(`Spread ${source.target.paramName}`, (lanes, s) => spreadLine(source, lanes, s, timeRange, { amount: ui.varyAmount, seed }), seed);
}

// --- Editing the selected lanes ---

const edits = {
  invert: (l, s) => editPoints(l, s, timeRange, (points) => invert(points, l.recipe)),
  reverse: (l, s) => editPoints(l, s, timeRange, (points) => reverse(points)),
  // A lane that repeats plays its loop slower or faster, and then has a longer or shorter one.
  slower: (l, s) => (timeRange ? null : stretchLoop(l, 2, s)) ?? editPoints(l, s, timeRange, halfSpeed),
  faster: (l, s) => (timeRange ? null : stretchLoop(l, 0.5, s)) ?? editPoints(l, s, timeRange, doubleSpeed),
  swing: (l, s) => editPoints(l, s, timeRange, swing(SWING_AMOUNT, ui.grid)),
};

function editSelected(kind, label) {
  if (!selectedIds.size) { say('Add a control first.'); return; }
  if (kind === 'flat') { actions.flatten(null); return; }
  if (!changeLanes(selectedIds, edits[kind], labelFor(`${label}${inRange()}`, [...selectedIds]))) say('Nothing was changed. The selected lanes are locked, or this leaves them the same.');
}

function copySelected() {
  const lane = laneById(selectedId);
  if (!lane) return;
  const all = shownLanes().filter((l) => selectedIds.has(l.id));
  copied = { ...copyPoints(lane, session, timeRange), all: all.map((l) => copyPoints(l, session, timeRange)) };
  say(`Copied ${all.length > 1 ? count(all.length, 'lane') : lane.target.paramName}${timeRange ? inRange().replace(' in', ',') : ''}. Select lanes and press Paste.`);
  render();
}

/** Of several copied lanes, each lane gets its own line back. Other lanes get them in the order they are shown. */
function lineFor(lane) {
  const { all } = copied;
  const order = shownLanes().filter((l) => selectedIds.has(l.id));
  return all.find((c) => c.from === lane.id && c.key === lane.target.key) ?? all[order.findIndex((l) => l.id === lane.id) % all.length];
}

function pasteSelected() {
  if (!copied) { say('Copy a lane first.'); return; }
  const changed = changeLanes(selectedIds, (l, s) => pastePoints(l, s, lineFor(l), timeRange), labelFor(`Paste${inRange()}`, [...selectedIds]));
  const from = pasteFrom(copied, timeRange);
  const bars = timeRange && copied.isWhole ? `${rangeText(from, Math.min(copied.length, from + timeRange.end - timeRange.start), session.meter)} of the copied line ` : '';
  say(changed ? `${bars || 'Pasted '}${bars ? 'pasted ' : ''}into ${changed === 1 && selectedIds.size === 1 ? laneById(selectedId).target.paramName : count(changed, 'lane')}.` : 'Nothing was pasted. The selected lanes are locked or have this line already.');
}

// --- Selecting lanes and bars ---

const visibleLanes = () => shownLanes().filter((l) => {
  if (enlargedId) return l.id === enlargedId;
  return laneFilter ? isFound(l) : !folded.has(trackKey(l.target));
});
/** Whether the lane has the words in “Find lanes”. Every lane does when there are none. */
const isFound = ({ target }) => laneFilter.split(' ').every((word) => nameOf(target).toLowerCase().includes(word));
/** What Select all means: every lane, or the ones that were found. */
const selectAll = () => selectLanes(shownLanes().filter(isFound).map((l) => l.id));

/** Lanes that were just added or looked for must not stay hidden. */
function showAllLanes() {
  folded = new Set();
  laneFilter = '';
  $('lane-filter').value = '';
}

function setFilter(text) {
  laneFilter = text.trim().toLowerCase().split(/\s+/).join(' ');
  if (laneFilter) enlargedId = null;
  // Edit and the lane settings must not change a selected lane that is out of sight.
  const lanes = shownLanes().filter(isFound);
  if (laneFilter && lanes.length) {
    const kept = lanes.filter((l) => selectedIds.has(l.id));
    selectLanes((kept.length ? kept : [lanes[0]]).map((l) => l.id));
  } else render();
}

function selectLanes(ids) {
  selectedIds = new Set(ids);
  ui = { ...ui, scope: selectedIds.size === session.lanes.length ? 'all' : 'selected' };
  if (!selectedIds.has(selectedId)) selectedId = ids[0] ?? null;
  render();
}

function selectNeighbour(step) {
  const lanes = visibleLanes();
  const next = lanes[lanes.findIndex((l) => l.id === selectedId) + step];
  if (!next) return;
  if (enlargedId) enlargedId = next.id;
  actions.select(next.id);
  showLane(next.id);
}

const staysInLive = (ids) => (ids.some((id) => written.points.has(id)) ? ' Its automation in the clip in Live stays.' : '');

/** Items for the menus of all lanes and of one track. `name` is what the lanes are called in History, such as the track. */
function groupMenu(lanes, name) {
  const ids = lanes.map((l) => l.id);
  const all = (label, key, value) => ({
    label, disabled: lanes.every((l) => l[key] === value), run: () => changeLanes(ids, (l) => (l[key] === value ? l : { ...l, [key]: value }), `${label}: ${name}`),
  });
  return [
    all('Lock', 'locked', true), all('Unlock', 'locked', false), null,
    all('Turn on', 'on', true), all('Turn off', 'on', false), null,
    { label: `Remove ${count(lanes.length, 'lane')}`, run: () => {
      const gone = new Set(ids);
      const base = current();
      commit({ ...base, lanes: base.lanes.filter((l) => !gone.has(l.id)) }, `Remove: ${name}`);
      say(`Removed ${count(ids.length, 'lane')}. Undo brings them back.${staysInLive(ids)}`);
    } },
  ];
}

function allLanesMenu() {
  const found = Boolean(laneFilter);
  const lanes = shownLanes().filter(isFound);
  if (!lanes.length) return [{ label: 'No lanes were found', disabled: true }];
  const keys = [...new Set(session.lanes.map((l) => trackKey(l.target)))];
  return [
    { label: found ? `Select the ${lanes.length} found` : 'Select all', run: selectAll },
    ...groupMenu(lanes, found ? count(lanes.length, 'lane') : 'all lanes'), null,
    { label: 'Fold all tracks', disabled: Boolean(laneFilter) || keys.every((key) => folded.has(key)), run: () => { folded = new Set(keys); render(); } },
    { label: 'Unfold all tracks', disabled: Boolean(laneFilter) || !folded.size, run: () => { folded = new Set(); render(); } },
  ];
}

const trackMenu = (key) => {
  const lanes = shownLanes().filter((l) => trackKey(l.target) === key && isFound(l));
  if (!lanes.length) return [];
  return [
    { label: `Select ${count(lanes.length, 'lane')}`, run: () => selectLanes(lanes.map((l) => l.id)) },
    { label: 'Show only this track', disabled: !laneFilter && folded.size > 0 && !folded.has(key) && shownLanes().every((l) => trackKey(l.target) === key || folded.has(trackKey(l.target))),
      run: () => { showAllLanes(); folded = new Set(session.lanes.map((l) => trackKey(l.target)).filter((k) => k !== key)); render(); } },
    ...groupMenu(lanes, lanes[0].target.trackName),
  ];
};

function setTimeRange(range) { timeRange = range; render(); }

const barsLockedIn = (ids) => ids.length > 0 && ids.every((id) => isLocked(laneById(id).lockedRanges, timeRange.start, timeRange.end));

/** Locks the chosen bars in these lanes, or unlocks them when they are locked in all of them. */
function lockBars(ids) {
  if (!timeRange || !ids.length) return;
  const locked = !barsLockedIn(ids);
  changeLanes(ids, (l) => ({ ...l, lockedRanges: setLock(l.lockedRanges, timeRange.start, timeRange.end, locked) }), labelFor(`${locked ? 'Lock' : 'Unlock'}${inRange().replace(' in', '')}`, ids));
  if (!locked && ids.some((id) => laneById(id).follow)) say('Lanes that follow another lane follow it in these bars again.', true);
}

function setZoom(view) {
  zoom = view.to - view.from >= session.lengthBeats - 1e-6 ? null : view;
  renderLanes();
  renderTools();
}
const zoomBy = (factor, at) => {
  const view = zoom ?? wholeView();
  setZoom(zoomView(view, factor, at ?? (view.from + view.to) / 2, session.lengthBeats));
};

// --- Adding parameters ---

/** The scene is not part of undo. This is the one chosen before the first lanes came with a scene of their own, to go back to. */
let sceneBefore = null;
/** Lanes with the random line that they started with, by id. */
let fresh = new Map();
const isMultiple = (long, short) => Math.abs(long / short - Math.round(long / short)) < 1e-6;
const clipText = ({ name }) => (name ? `the clip “${name}”` : 'the clip');

/**
 * The clip that later lanes go into, when it has another length than the lanes.
 * @returns {Promise<{name:string, lengthBeats:number, now:number|undefined}|null>} `now`: the length of the clips that the present lanes go into
 */
async function otherClip(targets) {
  const { destination, lengthBeats, lanes } = current();
  const clip = await clipToFit(link, targets.map((t) => t.trackPath), destination, { exact: true });
  if (!clip || clip.lengthBeats === lengthBeats || !(isMultiple(clip.lengthBeats, lengthBeats) || isMultiple(lengthBeats, clip.lengthBeats))) return null;
  const now = clip.lengthBeats > lengthBeats ? await clipToFit(link, lanes.map((l) => l.target.trackPath), destination, { exact: true }) : null;
  return { ...clip, now: now?.lengthBeats };
}

/** The user chose the scene, so the first lanes must not bring another one. */
let sceneIsChosen = false;

/**
 * Adds a lane for each parameter. The first lanes also take the length and the scene of their clip, in the same undo step.
 * @param {object[]} targets
 * @param {string|null} [line] one of LINES, instead of a random line
 * @returns {Promise<string>} what else changed, to be added to the message, or ''
 */
async function addTargets(targets, line = null) {
  const { destination } = details;
  const isFirst = !current().lanes.length;
  const clip = isFirst ? await clipToFit(link, targets.map((t) => t.trackPath), destination, { exact: sceneIsChosen }) : null;
  const other = isFirst ? null : await otherClip(targets);
  const old = current();
  // Something may have been added or changed while Live was asked.
  const fits = clip && !old.lanes.length && details.destination === destination;
  // Curve only makes the lanes longer when they still are as long as the clips that they go into.
  const longer = other && other.lengthBeats > old.lengthBeats && old.lengthBeats === other.now ? repeatSession(old, other.lengthBeats) : null;
  const before = fits ? resize(old, clip.lengthBeats) : longer ?? old;
  const loop = other && other.lengthBeats < before.lengthBeats && isMultiple(before.lengthBeats, other.lengthBeats) ? other.lengthBeats : 0;
  const taken = takenBy(old.lanes);
  const next = targets.filter((t) => !taken(t)).reduce((s, t) => addTarget(s, t, { ...startingRecipe(t), ...(line && lineRecipe(line, loop ? { ...before, lengthBeats: loop } : before)), ...(loop && { repeatBeats: loop }), seed: randomSeed() }), before);
  const added = next.lanes.slice(before.lanes.length);
  if (!added.length) return '';
  // A new lane can get the id of one that was removed, and must not take over its parameter or its message.
  found = new Map(found);
  issues = new Map(issues);
  added.forEach(({ id }) => { found.delete(id); issues.delete(id); });
  selectedId = added[0].id;
  selectedIds = new Set(added.map((l) => l.id));
  // A line that was chosen or edited must not be replaced by what is generated for the new lane.
  ui = { ...ui, scope: old.lanes.every((l) => fresh.get(l.id) === l.points) ? 'all' : 'selected' };
  fresh = new Map([...(longer ? before.lanes : old.lanes).filter((l, i) => fresh.get(old.lanes[i].id) === old.lanes[i].points).map((l) => [l.id, l.points]),
    ...(line ? [] : added.map((l) => [l.id, l.points]))]);
  enlargedId = null;
  showAllLanes();
  const moved = fits && clip.scene !== destination.scene;
  if (moved) details = { ...details, destination: { kind: 'session', scene: clip.scene } };
  commit(next, added.length === 1 ? `Add: ${added[0].target.paramName}` : `Add ${count(added.length, 'lane')}`);
  // A line that nobody has seen yet is not written, also when every change is.
  clearTimeout(writeTimer);
  if (!old.lanes.length) autoHere();
  if (moved) sceneBefore = { entry: history.currentId, from: destination, to: details.destination };
  showLane(added[0].id);
  if (longer) return ` The lanes have ${count(barsLong(), 'bar')} now, as long as ${clipText(other)}. The other lanes repeat what they had.`;
  if (loop) return ` It repeats every ${count(Number((loop / barLength(session.meter)).toFixed(2)), 'bar')}, as long as ${clipText(other)}.`;
  if (!fits) return '';
  playhead.changed(null);
  const same = before === old && !moved;
  return same ? '' : ` Length and scene now match ${clip.name ? `the clip “${clip.name}”` : 'the clip'}: ${count(barsLong(), 'bar')}, scene ${clip.scene + 1}.`;
}

function showLane(id) {
  views.get(id)?.el.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** @returns {Promise<boolean>} false when the control already had a lane, which is then selected */
async function addOrSelect(target, line = null) {
  const existing = current().lanes.find((l) => sameParameter(l.target, target));
  if (existing) {
    if (!visibleLanes().some((l) => l.id === existing.id)) { showAllLanes(); enlargedId = null; render(); }
    actions.select(existing.id);
    openRow(existing.id);
    showLane(existing.id);
    return false;
  }
  const more = await addTargets([target], line);
  openRow(selectedId);
  say(`Added ${nameOf(target)}.${more}${line ? ` Press Write to put it into ${placeText(current())}.` : ''}`, Boolean(more || line));
  return true;
}

// --- A simple line for one control ---

/** The row of simple lines over the lanes. It opens with a new lane, and is for the control that was clicked last in Live. */
let isRowOpen = false;
/** From the first row until Done. Choosing another lane hides the row, and the next click in Live shows it again. */
let isFollowing = false;
/** The lane that the row is for, or null when `clicked` has no lane yet. */
let lineLane = null;
/** The control that is selected in Live. Only known while there are no lanes or Curve follows the clicks. */
let clicked = null;
/** The active lane when `clicked` changed. Choosing another one in Curve closes the row. */
let laneAtClick = null;
let laneChoice;
let emptyChoice = null;

function openRow(id) {
  isRowOpen = true;
  isFollowing = true;
  lineLane = id;
  renderLineChoice();
}

/** What the row does when another control is clicked in Live. */
function followClick(target) {
  clicked = target && !isOwnButton(target) ? target : null;
  const { lanes } = current();
  if (isFollowing && lanes.length && clicked) {
    const lane = lanes.find((l) => sameParameter(l.target, clicked));
    if (lane) {
      if (selectedIds.size !== 1 || !selectedIds.has(lane.id)) actions.select(lane.id);
      openRow(lane.id);
    } else {
      isRowOpen = true;
      lineLane = null;
      laneAtClick = selectedId;
    }
  }
  renderLineChoice();
}

function renderLineChoice() {
  const lane = lineLane && laneById(lineLane);
  const isFree = clicked && !takenBy(session.lanes)(clicked);
  if (lineLane ? !lane || selectedIds.size !== 1 || !selectedIds.has(lineLane) : !isFree || selectedId !== laneAtClick) isRowOpen = false;
  if (!isRowOpen) lineLane = null;
  $('line-choice').hidden = !isRowOpen;
  if (isRowOpen) laneChoice.update(lane?.target ?? clicked, lane ? `Line for ${lane.target.paramName}:` : `${nameOf(clicked)} is selected in Live. Add it with:`);
  if (!status?.live) clicked = null;
  emptyChoice?.update(clicked, status && !status.live ? 'Curve is not connected to Live yet. Follow the steps at the top first.' : clicked ? `${nameOf(clicked)} is selected. Choose what it does:`
    : transport.demo ? 'Click a control under “Last clicked control” in “Simulated Set”. Then choose what it does:' : 'Click a knob in Live. Then choose what it does:');
}

/** Gives the lane of the row another simple line, in its present range and loop. */
function chooseLine(line) {
  const { label } = LINES.find((x) => x.id === line);
  const seed = randomSeed();
  const ids = [lineLane];
  const changed = changeLanes(ids, (l, s) => {
    if (allLocked(l, s, null)) return l;
    const { lo, hi, weights, repeatBeats } = l.recipe;
    const recipe = lineRecipe(line, { ...s, lengthBeats: loopLength(l, s.lengthBeats) || s.lengthBeats });
    return regenerate({ ...l, recipe: defaultRecipe({ ...startingRecipe(l.target), ...recipe, seed, lo, hi, weights, repeatBeats }) }, s);
  }, labelFor(label, ids), { seed });
  say(changed ? `${label}: ${laneById(lineLane).target.paramName}.` : 'Nothing was changed. The lane has this line already, or it is locked.');
}

async function addClicked(line) {
  if (!clicked || busy) return;
  await addOrSelect(clicked, line);
  $('line-choice').querySelector(`[data-line="${line}"]`)?.focus({ preventScroll: true });
}

async function addFromList() {
  const targets = await chooseTargets({ link, taken: takenBy(current().lanes) });
  if (!targets.length) return;
  const more = await addTargets(targets);
  say(`Added ${count(targets.length, 'lane')}.${more}`, Boolean(more));
}

/** Clips whose automation the user does not want as lanes, by path and controls. */
const declined = new Set();
const offerKey = ({ clip, lanes }) => JSON.stringify([clip.path, clip.name, lanes.map((l) => l.target.key)]);
let looking = false;
/** After New nothing is loaded by itself, because clicking a knob in the Arrangement can also select another Session clip. */
let startsEmpty = false;

/** What the clip that is selected in Live automates without a lane here, or null. */
async function lookAtClip() {
  if (looking || busy || !status?.live || document.querySelector('dialog[open]')) return null;
  looking = true;
  try {
    let found = await selectedAutomation(link, current());
    // A lane for the same control at the same place means that the lanes have old addresses, because Live was opened again.
    if (found?.lanes.some(({ target }) => current().lanes.some((l) => l.target.key === target.key && nameOf(l.target) === nameOf(target)))) {
      await readLiveSet();
      found = await selectedAutomation(link, current());
    }
    return found && !declined.has(offerKey(found)) ? found : null;
  } catch { return null; } finally { looking = false; }
}

/** With no lanes yet, the selected clip's automation is shown at once. @returns {Promise<boolean>} whether lanes came */
async function loadSelected() {
  if (current().lanes.length || startsEmpty) return false;
  const picked = await lookAtClip();
  if (!picked || current().lanes.length || (sceneIsChosen && picked.clip.scene !== details.destination.scene)) return false;
  // After Undo the same lanes must not come back.
  declined.add(offerKey(picked));
  const first = loadFirst(current(), picked);
  if (!first) return false;
  loadFrom({ ...picked, clean: true });
  // These lines are the user's own. Writing every change must not replace them before Write is pressed.
  ui = { ...ui, autoPlace: '', loadedLines: shortOf(linesOf(current())) };
  save();
  written = { place: placeKey(current()), points: new Map(current().lanes.map((l) => [l.id, l.points])) };
  render();
  say(first.text, true);
  return true;
}

/** The user may have undone or changed the last write in Live. */
async function checkWrite(isOwn = false) {
  const putBack = lastPutBack;
  if (putBack && !busy && !await link.isInLive(putBack) && putBack === lastPutBack) {
    // After Live was opened again, clips have other ids, and that says nothing about their automation.
    if ((await link.status()).start !== putBack.start) { lastPutBack = null; return; }
    forgetWrite('Changed in Live since clips were put back');
    render();
    save();
    return;
  }
  const report = lastWrite;
  if (!report && goneWrite && !busy && await link.isInLive(goneWrite.report)) {
    ({ written, report: lastWrite } = goneWrite);
    goneWrite = null;
    writeNote = '';
    render();
    return;
  }
  if (!report || (busy && !isOwn) || await link.isInLive(report) || report !== lastWrite) return;
  const same = await link.reopened(report);
  if (report !== lastWrite) return;
  if (same) {
    // Live was opened again with the same Set. The lines are there, but the buttons for the earlier write do nothing now.
    lastWrite = same;
    if (!busy) hideReport();
    render();
    save();
    return;
  }
  goneWrite = { report, written };
  forgetWrite('Changed in Live since the last write');
  // The next change must not bring back what the user undid there.
  ui = { ...ui, autoPlace: '' };
  render();
  save();
}

let offered = null;
let mapMode;
/** Later, controls that were automated in Live are offered, because they would come between the lanes that are there. */
async function lookForMore() {
  // While a dialog is open, the person is choosing lanes there. Live may have made a new scene for it.
  if (transport.demo || document.querySelector('dialog[open]')) return;
  if (!current().lanes.length) { await loadSelected(); return; }
  const { destination } = details;
  const picked = await lookAtClip();
  offered = picked && destination.kind === 'session' && picked.clip.scene === destination.scene ? picked : null;
  renderOffer();
}

function renderOffer() {
  $('offer').hidden = !offered;
  if (!offered) return;
  const names = offered.lanes.map((l) => l.target.paramName);
  setText($('offer-text'), `The clip ${offered.clip.name ? `“${offered.clip.name}”` : ''} in Live also automates ${names.length > 3 ? count(names.length, 'control') : names.join(', ')}.`.replace('  ', ' '));
}

function answerOffer(isWanted) {
  const picked = offered;
  offered = null;
  renderOffer();
  if (!picked) return;
  if (isWanted) loadFrom({ ...picked, clean: true });
  else declined.add(offerKey(picked));
}

async function addFromClip() {
  const picked = await chooseExisting({ link, session: current().lanes.length ? current() : null, taken: takenBy(current().lanes), simulate: transport.sim ? () => transport.sim.consolidateTime(0, 32) : null });
  if (!picked) return;
  const wasEmpty = !current().lanes.length;
  loadFrom(picked);
  if (wasEmpty) { ui = { ...ui, autoPlace: '' }; save(); }
}

/** Puts automation that was read from a clip into lanes. `picked` has the clip, its length, its lanes and whether to clean them up. */
function loadFrom(picked) {
  const before = current();
  const wasEmpty = !before.lanes.length;
  // Bars of the Arrangement go to the same bars in the lanes. The other bars stay.
  const at = wasEmpty || picked.startBeat === undefined ? null : offsetIn(before, picked);
  const { session: next, laneIds, locked, cleaned, tooLong, incomplete } = loadLanes(before, picked, { clean: picked.clean, at, startBeat: picked.startBeat, clipName: picked.clip.name });
  const left = [
    locked.length && ` ${locked.map(nameOf).join(', ')} kept the lane you have, because it is locked.`,
    cleaned.length && ` ${cleaned.map(nameOf).join(', ')}: cleaned up to fewer points, changing the line by at most 1%, so that the repeats fit.`,
    incomplete.length && ` ${incomplete.map(nameOf).join(', ')}: left out, because only some of the bars were copied and there is no lane yet.`,
    tooLong.length && ` ${tooLong.map(nameOf).join(', ')}: left out, because repeating it over ${count(barsLong(), 'bar')} needs more than ${MAX_POINTS} points. A shorter Length makes room.`,
  ].filter(Boolean).join('');
  if (!laneIds.length) { say(`Nothing was loaded.${left}`, true); return; }
  found = new Map(found);
  issues = new Map(issues);
  laneIds.forEach((id) => { found.delete(id); issues.delete(id); });
  const { destination } = details;
  const source = picked.startBeat === undefined ? { kind: 'session', scene: picked.clip.scene } : { kind: 'arrangement', startBeat: picked.startBeat };
  const moved = wasEmpty && JSON.stringify(destination) !== JSON.stringify(source);
  if (moved) details = { ...details, destination: source };
  [selectedId] = laneIds;
  selectedIds = new Set(laneIds);
  enlargedId = null;
  showAllLanes();
  commit(next, `Load ${count(laneIds.length, 'lane')} from ${picked.clip.name ? `“${picked.clip.name}”` : 'a clip'}`);
  clearTimeout(writeTimer);
  if (wasEmpty) autoHere();
  if (moved) sceneBefore = { entry: history.currentId, from: destination, to: details.destination };
  showLane(laneIds[0]);
  say(`Loaded ${count(laneIds.length, 'lane')}.${wasEmpty ? ` Write now goes to ${placeText(current())}, unless you choose another place.` : at !== null || JSON.stringify(destination) === JSON.stringify(source) ? '' : ` Write still goes to ${placeText(current())}.`}${!picked.isNew ? '' : ` You can delete scene ${picked.clip.scene + 1} in Live now.`}${left}`, true);
}

/** Runs something that waits for Live, with its button off meanwhile. */
async function working(button, run) {
  button.disabled = true;
  try { return await run(); } catch (error) { sayError(error); return undefined; } finally { button.disabled = false; }
}

// --- Connection ---

async function checkConnection() {
  if (busy) return;
  const wasOk = status?.ok;
  const before = status?.start;
  try { status = await link.status(); } catch (error) { status = { ok: false, live: null, problems: [error.message] }; }
  // Live can be back before the next check. All ids are others then.
  if (status.live && (!wasOk || status.start !== before)) await readLiveSet().then(() => checkWrite()).catch(sayError);
  if (status.ok && wasOk === false) {
    // Messages about the lost connection are out of date now, and changes made meanwhile may not be saved.
    if ($('report').dataset.offline) hideReport();
    setText($('message'), '');
    if (saveProblem) save();
  }
  renderConnection();
}

function scheduleCheck() {
  setTimeout(async () => {
    if (!document.hidden) await checkConnection();
    scheduleCheck();
  }, status?.ok ? CHECK_WHEN_ONLINE_MS : CHECK_WHEN_OFFLINE_MS);
}

/** Reads scenes, tempo and meter, and finds the parameter of each lane again. */
async function readLiveSet({ findAgain = true } = {}) {
  lastRead = Date.now();
  const set = await link.readSet();
  scenes = set.scenes;
  liveNames = set.tracks;
  demoPanel?.learn(set);
  updateDemo({ force: true });
  const { meter } = details;
  if (set.meter.num !== meter.num || set.meter.den !== meter.den || set.tempo !== details.tempo) {
    details = { ...details, tempo: set.tempo, meter: set.meter.num === meter.num && set.meter.den === meter.den ? meter : set.meter };
  }
  if (findAgain && current().lanes.length) await findParameters(set);
  textsRead = new Map();
  refresh();
}

async function findParameters(set) {
  const looked = new Set(current().lanes.map((l) => l.id));
  const targets = await readCandidates(link, current(), set);
  // Lanes added while Live was being read have a fresh address already.
  const base = current();
  const old = base.lanes.filter((l) => looked.has(l.id));
  const result = rematch({ ...base, lanes: old }, targets);
  const matched = new Map(result.session.lanes.map((l) => [l.id, l]));
  found = new Map(result.session.lanes.map((l) => [l.id, l.target]));
  issues = new Map(result.problems.map((p) => [p.laneId, p.message]));
  if (old.some((l) => matched.get(l.id).points !== l.points)) {
    const next = { ...base, lanes: base.lanes.map((l) => matched.get(l.id) ?? l) };
    history.push(updateFollowers(next, base).session, { label: 'Adjusted to the Set in Live' });
  }
}

// --- What Live shows for a value ---

/** Texts are asked for again after this time, because another setting of the device can change them. */
const TEXTS_LAST_MS = 60000;
/** How far around a typed value Live is asked for closer values, as a part of the whole range. */
const CLOSE_BY = 0.025;
/** When the texts of each control were read, by what is written to. */
let textsRead = new Map();
let readingTexts = false;
let scalesVersion = 0;

/** Asks Live what it shows for the values of each lane, one short call for each control, the active lane first. */
async function readTexts() {
  if (readingTexts) return;
  readingTexts = true;
  try {
    for (;;) {
      if (busy || !status?.live) return;
      const isDue = (l) => {
        const read = textsRead.get(l.target.writeTarget);
        return !l.target.quantized && !issues.has(l.id) && (read === undefined || (l.id === selectedId && Date.now() - read > TEXTS_LAST_MS));
      };
      const lanes = current().lanes.filter(isDue);
      const lane = lanes.find((l) => l.id === selectedId) ?? lanes[0];
      if (!lane) return;
      textsRead.set(lane.target.writeTarget, Date.now());
      if (learnScale(lane.target, await link.valueTexts(lane.target))) { scalesVersion += 1; renderLanes(); }
    }
  } catch {
    // Percentages are shown instead. The next reading of the Set tries again.
  } finally {
    readingTexts = false;
  }
}

/** The texts Live gives for close values make a typed value exact. */
async function exactValue(target, text, value) {
  if (!scaleOf(target) || busy || !status?.live) return value;
  const part = { from: Math.max(0, value - CLOSE_BY), to: Math.min(1, value + CLOSE_BY), near: value };
  try {
    const labels = await link.valueTexts(target, part);
    return (labels && finerValue(labels, text, part)) ?? value;
  } catch { return value; }
}

// --- Writing ---

const placeText = ({ destination, meter }) => (destination.kind === 'session' ? sceneText(destination.scene) : `bar ${barText(destination.startBeat, meter)}`);
const sceneText = (index) => `scene ${index + 1}`;
const barText = (beats, meter) => positionText(beats, meter).replace(/\|1$/, '');
const lanesOn = () => current().lanes.filter((l) => l.on);
const isWritten = (l) => written.place === placeKey(current()) && written.points.get(l.id) === l.points;

const isOffline = (error) => ['offline', 'curve-offline'].includes(error?.code);

/** What a write would do. When a lane cannot be written, its control is looked for again first, because Live may have been opened again. */
async function planNow() {
  const plan = await link.plan(current());
  if (!plan.blocked.length) return { sent: current(), plan };
  await readLiveSet();
  const sent = current();
  return { sent, plan: await link.plan(sent) };
}

/**
 * @param {{onAsk?:() => void}} [options] onAsk: called when the user has to decide something before the write
 * @returns {Promise<boolean>} true when every lane that is on was written
 */
async function write({ onAsk } = {}) {
  if (busy) { say('Curve is still busy with Live. Press Write again in a moment.'); return false; }
  if (!lanesOn().length) {
    const isEmpty = !current().lanes.length;
    showReport(isEmpty ? 'First add a knob' : 'First turn a lane on', [h('p', { text: isEmpty ? 'There is nothing to write yet. Press Add knobs, then click a knob in Live. Curve makes a line for it, and Write puts that line into Live.'
      : 'Every lane is turned off, so there is nothing to write. Tick the box in front of a lane to turn it on.' })],
    isEmpty ? [h('button', { type: 'button', onclick: () => { hideReport(); $('map-mode').click(); } }, 'Add knobs')] : [], 'first');
    return false;
  }
  busy = true;
  writing = true;
  hideReport();
  render();
  try {
    const { sent, plan } = await planNow();
    ui = { ...ui, own: await stillOwn(link, ui.own) };
    const confirm = await confirmPlan(sent, plan, () => { writing = false; render(); onAsk?.(); });
    if (!confirm) {
      const reasons = plan.blocked.map(({ laneId, reason }) => `${nameOf(sent.lanes.find((l) => l.id === laneId).target)}: ${reason}`);
      if (plan.steps.some((step) => step.action === 'write')) showReport('Nothing was written', [h('p', { text: 'You pressed Cancel, so Live is as it was. Press Write when you want to go on.' })], [], 'first');
      else showReport('Nothing was written', [h('ul', {}, reasons.map((text) => h('li', { text })))], [reportButton()], 'failed');
      return false;
    }
    writing = true;
    render();
    const report = await link.write(plan, { confirm });
    return finishWrite(sent, plan, report);
  } catch (error) {
    showFailed(error);
    return false;
  } finally {
    busy = false;
    writing = false;
    render();
    if ($('report').dataset.offline && status?.ok) checkConnection();
  }
}

/** Why a write did not finish. Without a connection there is something to do first. Without an answer, Live may have changed. */
function showFailed(error) {
  if (['connection', 'timeout'].includes(error?.code)) {
    showReport('Live did not answer', [h('p', { text: error.message })], [reportButton()], 'unsure');
    return;
  }
  const isFirst = isOffline(error) || ['outdated', 'not-ready'].includes(error?.code);
  showReport(isOffline(error) ? 'First connect Curve to Live' : 'Nothing was written', [h('p', { text: isOffline(error) ? `Nothing was written. ${error.message}`.replace('Nothing was written. Nothing was written.', 'Nothing was written.') : error.message })],
    isFirst ? [] : [reportButton()], isFirst ? 'first' : 'failed');
  if (isOffline(error)) $('report').dataset.offline = '1';
}

// --- Writing every change ---

/** Long enough that quick clicks become one write, and one step in Live's Undo. */
const WRITE_SOON_MS = 500;
let writeTimer = null;

function switchAuto(on) {
  setUi({ autoWrite: on, autoPlace: placeKey(current()) });
  clearTimeout(writeTimer);
  const text = autoText(on, current());
  say(text, true);
  return text;
}
/** Writing every change goes on at the present place. */
const autoHere = () => { ui = { ...ui, autoPlace: placeKey(current()) }; };

/** After a change to the lanes: writes them to Live when that is turned on. */
function writeSoon() {
  clearTimeout(writeTimer);
  if (ui.autoWrite) writeTimer = setTimeout(writeChanges, WRITE_SOON_MS);
}

/**
 * Writes without questions. What needs a decision waits for the Write button.
 * @returns {Promise<{ok:boolean, text:string}>}
 */
async function writeChanges() {
  clearTimeout(writeTimer);
  if (busy || document.querySelector('dialog[open]')) { writeSoon(); return { ok: false, text: 'Curve is busy and writes in a moment.' }; }
  if (!status?.live) return { ok: false, text: 'Not written, because Live is not connected.' };
  if (!lanesOn().some((l) => !isWritten(l))) return { ok: true, text: 'Live has these lanes.' };
  const wait = () => { const text = autoWaits(current(), ui.wroteTo); say(text, true); return { ok: false, text }; };
  if (ui.autoPlace !== placeKey(current())) return wait();
  busy = true;
  render();
  let sent = current();
  try {
    await checkWrite(true);
    if (ui.autoPlace !== placeKey(sent)) return wait();
    const planned = await planNow();
    ({ sent } = planned);
    const { plan } = planned;
    ui = { ...ui, own: await stillOwn(link, ui.own) };
    if (plan.needsConfirm.length || lanesToAsk(sent, plan, ui.own).length) {
      const text = `Not written, because ${plan.needsConfirm.length ? 'a clip would have to be split' : 'automation that is in the Arrangement could be replaced'}. Press Write to decide.`;
      say(text, true);
      return { ok: false, text };
    }
    const ok = finishWrite(sent, plan, await link.write(plan), { quiet: true });
    return { ok, text: ok ? `Written to ${placeText(sent)}.` : 'Not everything was written. Open Curve to see why.' };
  } catch (error) {
    showFailed(error);
    return { ok: false, text: `Nothing was written. ${error.message}` };
  } finally {
    busy = false;
    render();
    if (current().lanes !== sent.lanes) writeSoon();
  }
}

/** Shows the plan when something has to be decided or cannot be written. Returns what link.write() takes as `confirm`. */
/** Says which loaded lines a write puts into other bars than the ones they came from. */
function movedTexts(sent, ids) {
  const text = (start, end) => rangeText(start, end, sent.meter).toLowerCase();
  return movedLines(sent).filter(({ lane }) => ids.has(lane.id)).map(({ lane, lengthBeats, from, to, repeats }) => {
    const moved = (from === null || Math.abs(from - to) > 0.001) && `goes to ${text(to, to + lengthBeats)}`;
    const again = repeats && `is repeated in ${text(repeats.start, repeats.end)}`;
    const source = from === null ? `the Session clip${lane.loaded.clipName ? ` “${lane.loaded.clipName}”` : ''}` : text(from, from + lengthBeats);
    return `${nameOf(lane.target)}: loaded from ${source}, ${[moved, again].filter(Boolean).join(' and ')}`;
  });
}

async function confirmPlan(sent, plan, onAsk) {
  const writes = plan.steps.filter((step) => step.action === 'write');
  const lengths = sent.destination.kind !== 'session' ? [] : writes
    .filter((step) => Math.abs(step.endBeat - step.startBeat - sent.lengthBeats) > 0.001
      && !step.laneIds.every((id) => fitsClip(sent.lanes.find((l) => l.id === id), sent, step.endBeat - step.startBeat)))
    .map((step) => [step.where, step.endBeat - step.startBeat, sent.lengthBeats].join());
  const newLengths = lengths.some((key) => !acceptedLengths.has(key));
  const toAsk = lanesToAsk(sent, plan, ui.own);
  if (!plan.needsConfirm.length && !plan.blocked.length && !newLengths && !toAsk.length) return true;
  const lanesIn = (steps) => new Set(steps.flatMap((step) => step.laneIds));
  const writable = lanesIn(writes);
  const withoutSplit = lanesIn(writes.filter((step) => !step.needsSplit));
  const nameFor = (id) => nameOf(sent.lanes.find((l) => l.id === id).target);
  const list = (title, items) => (items.length ? [h('h3', { text: title }), h('ul', {}, items.map((text) => h('li', { text })))] : []);
  const doing = plan.steps.filter((step) => step.action !== 'split').map((step) => (step.action === 'create-clip'
    ? `${step.label}: add an empty clip named “Curve”` : `${step.label}: ${step.laneIds.map((id) => sent.lanes.find((l) => l.id === id).target.paramName).join(', ')}`));
  const title = writable.size ? 'Check before writing' : 'Nothing can be written';
  events.add('Question', [title, ...plan.needsConfirm, ...plan.blocked.map(({ laneId, reason }) => `${nameFor(laneId)}: ${reason}`), ...plan.notes].join(' / '));
  const buttons = writable.size ? [{ label: 'Cancel', value: false }] : [{ label: 'Close', value: false }];
  if (plan.needsConfirm.length && withoutSplit.size) buttons.push({ label: 'Write without splitting', value: 'skip' });
  if (writable.size) buttons.push({ label: plan.needsConfirm.length ? 'Split and write' : `Write ${count(writable.size, 'lane')}`, value: true, main: true });
  onAsk?.();
  const answer = await showDialog({
    title,
    wide: true,
    body: [
      newLengths ? list('Notes', plan.notes) : [],
      list('Needs your decision', plan.needsConfirm),
      plan.needsConfirm.length && withoutSplit.size ? list('Gets nothing with “Write without splitting”', writes.filter((step) => step.needsSplit).map((step) => step.label)) : [],
      toAsk.length ? [h('h3', { text: 'Could replace automation of yours' }), h('ul', {}, toAsk.map((l) => h('li', { text: nameOf(l.target) }))),
        h('p', { text: `Live has automation for ${toAsk.length > 1 ? 'these controls' : 'this control'}. Live does not say where it is, and Curve cannot see its line. Anything it has in ${rangeText(sent.destination.startBeat, sent.destination.startBeat + sent.lengthBeats, sent.meter).toLowerCase()} is replaced. Only Undo in Live brings it back.` })] : [],
      toAsk.length ? list('Check the bars that these lines go to', movedTexts(sent, writable)) : [],
      list('Cannot be written', plan.blocked.map(({ laneId, reason }) => `${nameFor(laneId)}: ${reason}`)),
      list('Will be written', doing),
      newLengths ? [] : list('Notes', plan.notes),
    ],
    buttons,
  });
  if (answer) lengths.forEach((key) => acceptedLengths.add(key));
  return answer;
}

/** @param {{quiet?:boolean}} [options] quiet: nothing is shown when all went well */
function finishWrite(sent, plan, report, { quiet = false } = {}) {
  const result = readReport(sent, plan, report);
  const place = placeKey(sent);
  const known = written.place === place ? written.points : new Map();
  lastWrite = report;
  goneWrite = null;
  lastPutBack = null;
  writeNote = '';
  if (result.written.length) {
    ui = { ...ui, wroteTo: sent.destination, own: ownLines(sent, result.written.map(({ lane }) => lane.id), report), ...(!quiet && { autoPlace: place }) };
    save();
  }
  written = { place, points: written.place === place ? new Map(written.points) : new Map() };
  result.failed.forEach(({ lane }) => written.points.delete(lane.id));
  result.written.forEach(({ lane }) => written.points.set(lane.id, lane.points));
  save();
  // What Curve wrote or loaded itself is not news.
  const replaced = (report.replaced ?? []).filter(({ laneId }) => !known.has(laneId));
  const changes = [
    ...new Set(replaced.map(({ where }) => where))].map((where) => {
    const names = replaced.filter((r) => r.where === where).map((r) => sent.lanes.find((l) => l.id === r.laneId).target.paramName);
    return `Replaced the automation that ${names.length > 3 ? count(names.length, 'control') : names.join(', ')} had in ${where}.`;
  });
  if (sent.destination.kind === 'arrangement' && result.written.length && plan.steps.some((s) => s.action === 'write' && !report.added?.includes(s.label))) changes.push('Any automation that these controls had in the clips there was replaced.');
  if (report.added?.length) changes.push(`Added a new clip named “Curve” at ${report.added.join('; ')}.`);
  if (quiet && !result.failed.length && !report.warnings.length) {
    if (changes.length) say(changes.join(' '), true);
    updateDemo({ force: true, highlight: new Set(result.written.map(({ lane }) => lane.target.key)) });
    if ($('report').dataset.done || $('report').dataset.offline) hideReport();
    return true;
  }
  const total = result.written.length + result.failed.length;
  const title = !result.failed.length ? `${count(total, 'lane')} written into Live`
    : result.written.length || result.failed.some((f) => f.partly) ? `${result.written.length} of ${count(total, 'lane')} written` : 'Nothing was written';
  const section = (heading, items) => (items.length ? [h('h3', { text: heading }), h('ul', {}, items.map((text) => h('li', { text })))] : []);
  const line = ({ lane, text }) => `${nameOf(lane.target)}: ${text}`;
  const buttons = [];
  if (report.undoSteps > 0) {
    const undo = h('button', { type: 'button', onclick: () => undoWrite(report, undo) }, transport.demo ? 'Undo this write' : 'Undo this write in Live');
    buttons.push(undo);
  }
  if (result.failed.length) buttons.push(reportButton());
  if (demoPanel?.el.hidden) buttons.push(h('button', { type: 'button', onclick: (event) => { showDemo(true); event.target.remove(); } }, 'Show the simulated Set'));
  showReport(title, [
    result.written.length ? h('p', { text: transport.demo ? `${count(result.written.length, 'lane')} went to ${targetText(sent)}.` : `${count(result.written.length, 'lane')} went to ${targetText(sent)}. ${whereToSee(sent)}` }) : null,
    changes.map((text) => h('p', { text })),
    section('Not written', result.failed.map(line)),
    result.failed.length ? section('Written', result.written.map(line))
      : h('details', {}, h('summary', { text: `Written to ${placeText(sent)}` }), h('ul', {}, result.written.map((w) => h('li', { text: line(w) })))),
    result.skipped.length ? h('p', { text: `${count(result.skipped.length, 'lane')} turned off, not written.` }) : null,
    section('Check', report.warnings),
    section('Notes', plan.notes),
    report.undoSteps > 0 && !transport.demo ? h('p', { text: 'Undo takes back the newest changes in Live first. If you changed something in Live after this write, that change is undone too, or instead. In that case use Live\'s own Undo History.' }) : null,
  ], buttons, !result.failed.length ? 'written' : result.written.length || result.failed.some((f) => f.partly) ? 'partly' : 'failed');
  if (!result.failed.length && !report.warnings.length) $('report').dataset.done = '1';
  updateDemo({ force: true, highlight: new Set(result.written.map(({ lane }) => lane.target.key)) });
  return result.failed.length === 0;
}

/** @param {'written'|'partly'|'failed'|'unsure'|'first'|''} [outcome] of a press of Write. `first`: the person has to do something before it can work */
function showReport(title, body, buttons = [], outcome = '') {
  const panel = $('report');
  panel.dataset.outcome = outcome;
  panel.replaceChildren(h('h2', { text: title }), ...body.flat(3).filter(Boolean),
    h('div', { class: 'report-buttons' }, buttons, h('button', { type: 'button', onclick: hideReport }, 'Close')));
  delete panel.dataset.offline;
  delete panel.dataset.done;
  panel.hidden = false;
  panel.scrollTop = 0;
  events.add('Result', [title, ...[...panel.querySelectorAll('p, li')].map((el) => el.textContent)].join(' / '));
  setText($('message'), '');
}

function hideReport() { $('report').hidden = true; }

/** Writes several versions of the lanes, one in each scene. */
async function variationsInScenes() {
  if (busy) return;
  if (!lanesOn().length) { say(current().lanes.length ? 'Every lane is turned off, so there is nothing to write.' : 'Add a control first.'); return; }
  busy = true;
  hideReport();
  render();
  const sent = current();
  const outcome = await writeVariations({ link, session: sent, amount: ui.varyAmount, seed: randomSeed() });
  busy = false;
  if (outcome) {
    // The scene chosen on the page may hold another line now.
    forgetWrite('Written as variations');
    save();
    lastVariations = outcome;
    const { title, body } = variationsReport(outcome, { play: playScene, keep: keepTake });
    const undo = h('button', { type: 'button', onclick: () => undoWrite(outcome, undo) }, 'Undo all of these in Live');
    showReport(title, body, [outcome.undoSteps > 0 ? undo : null, outcome.results.some((result) => ['partly', 'failed'].includes(outcomeOf(result).state)) ? reportButton() : null].filter(Boolean));
    updateDemo({ force: true });
  }
  render();
}

async function playScene(scene) {
  try {
    await link.play({ destination: { kind: 'session', scene } });
    setPlaying(true);
  } catch (error) { sayError(error); }
}

let lastVariations = null;
/** Puts one version on the page, with its scene as the place to write to. */
async function keepTake(take, wasWritten) {
  // The clips may have been changed or undone in Live meanwhile.
  const report = lastVariations;
  const isWhole = wasWritten && await link.isInLive(report).catch(() => false);
  const { lanes, lengthBeats, destination } = take.session;
  details = { ...details, destination };
  // Lanes that were added or got another parameter after the write are not part of the version, so they stay.
  const base = resize(current(), lengthBeats);
  const kept = new Map(lanes.map((l) => [l.id, l]));
  const isIn = (l) => kept.has(l.id) && sameParameter(kept.get(l.id).target, l.target);
  const ids = new Set(base.lanes.map((l) => l.id));
  commit({ ...base, lanes: [...base.lanes.map((l) => (isIn(l) ? { ...kept.get(l.id), target: l.target } : l)), ...lanes.filter((l) => !ids.has(l.id))] }, `Keep: ${take.name}`);
  if (isWhole) lastWrite = report;
  if (isWhole) written = { place: placeKey(current()), points: new Map(lanesOn().filter(isIn).map((l) => [l.id, l.points])) };
  render();
  say(`${take.name} is in the lanes now, and Write goes to scene ${take.scene + 1}. Undo brings the earlier lines back.`, true);
}

async function undoWrite(report, button) {
  if (busy) return;
  busy = true;
  await working(button, async () => {
    // The menu can have been opened before Curve noticed a change in Live.
    const result = await link.undo(report ?? goneWrite?.report).catch((error) => {
      if (error.code === 'changed') forgetWrite('The last write can no longer be undone here');
      throw error;
    });
    forgetWrite(result.ok ? 'The write was undone' : 'Look in Live what was undone');
    save();
    updateDemo({ force: true });
    showReport(result.ok ? 'Write undone' : 'Undo was not complete', [h('p', { text: result.message })], result.ok ? [] : [reportButton()]);
    if (result.ok) $('report').dataset.done = '1';
  });
  busy = false;
  render();
}

/** Gives Session clips the automation that they had before Curve wrote into them. */
async function putClipsBack() {
  if (busy) { say('Curve is busy. Try again in a moment.'); return; }
  const clips = await link.changedClips();
  if (!clips.length) {
    await showDialog({ title: 'Put clips back', body: [
      h('p', { text: 'No Session clip in this Set has a line that Curve wrote, or everything is back already. After a Set was opened again, Curve only knows the clips that still have exactly the line it wrote.' }),
      h('p', { text: 'Curve cannot put back automation in the Arrangement. Use Undo in Live for that.' })], buttons: [{ label: 'Close', value: false }] });
    return;
  }
  const hadText = ({ target, points, unreadable }) => `${target.deviceName ? `${target.deviceName} › ` : ''}${target.paramName}: ${unreadable ? 'could not be read, stays as it is' : points ? 'gets its earlier line' : 'had no automation, so it is cleared'}`;
  const boxes = clips.map((entry) => {
    const box = h('input', { type: 'checkbox', checked: true });
    const { clip } = entry;
    return { entry, box, row: h('div', {}, h('label', { class: 'picker-row' }, box, h('strong', { text: `${clip.trackName}, ${sceneText(clip.scene)}` }), clip.name),
      h('ul', {}, entry.originals.map((one) => h('li', { text: hadText(one) })))) };
  });
  const isWanted = await showDialog({
    title: 'Put clips back as before Curve', wide: true,
    body: [h('p', { text: 'These Session clips get the automation back that they had before Curve wrote into them. Changes that you made in Live to these controls since then are replaced too. The lanes in Curve stay.' }),
      boxes.map(({ row }) => row),
      h('p', { class: 'soft-text', text: 'New clips named “Curve” stay, without automation. Automation in the Arrangement cannot be put back this way. Use Undo in Live for it.' })],
    buttons: [{ label: 'Cancel', value: false }, { label: 'Put back', value: true, main: true }],
  });
  const chosen = boxes.filter(({ box }) => box.checked).map(({ entry }) => entry);
  if (!isWanted || !chosen.length || busy) return;
  clearTimeout(writeTimer);
  busy = true;
  render();
  try {
    const { done, problems, report } = await link.putBack(chosen);
    // Write every change must not write over these clips with the next change.
    ui = { ...ui, autoPlace: '' };
    save();
    forgetWrite(problems.length || done < clips.length ? `${count(done, 'clip')} of ${clips.length} put back` : 'Clips are as they were before Curve');
    lastPutBack = report;
    save();
    updateDemo({ force: true });
    const undo = h('button', { type: 'button', onclick: () => undoWrite(report, undo) }, 'Undo this in Live');
    showReport(problems.length ? 'Not everything was put back' : `${count(done, 'clip')} put back`, [
      problems.length ? h('ul', {}, problems.map((text) => h('li', { text }))) : h('p', { text: `${done > 1 ? 'These clips have' : 'This clip has'} the automation from before Curve again.${ui.autoWrite ? ' Write every change waits until you press Write.' : ''}` }),
      report.undoSteps ? h('p', {}, undo) : null]);
    if (!problems.length) $('report').dataset.done = '1';
  } finally {
    busy = false;
    render();
  }
}

/** After Curve itself started or stopped Live. The next answer from Live may correct it. */
function setPlaying(on) {
  playing = on;
  playhead.changed(on);
  render();
}

function connectPlayhead() {
  playhead = createPlayhead({
    ask: () => link.position(current()),
    onPlaying: (on) => { playing = on; render(); },
    onAnswer: (answer) => {
      $('stop').hidden = !answer.playing || playing;
      playheadLine.wake();
    },
    canAsk: () => !busy && !document.hidden && Boolean(status?.live),
  });
  playheadLine = createPlayheadLine({
    line: $('playhead'), text: $('ruler-label'), beat: () => playhead.beat, x: (beat) => ruler.xOf(beat),
    label: (beat) => (beat === null || beat < 0 || beat >= session.lengthBeats ? 'Bars' : `Bar ${positionText(Math.floor(beat), session.meter).replace('|', '.')}`),
  });
  if (ui.playhead) playhead.start();
}

let switching = false;
async function togglePlay() {
  if (busy || switching) return;
  switching = true;
  const on = !playing;
  try {
    if (!on) await stopLive();
    else {
      if (ui.writeFirst && lanesOn().some((l) => !isWritten(l)) && !(await write())) return;
      playhead.wait();
      await link.play(current());
      setPlaying(true);
    }
  } catch (error) {
    playhead.changed(null);
    sayError(error);
    if (isOffline(error)) checkConnection();
  } finally { switching = false; }
}

async function stopLive() {
  playhead.wait();
  await link.stop();
  $('stop').hidden = true;
  setPlaying(false);
}

async function useLoop() {
  await working($('use-loop'), async () => {
    const { startBeat, lengthBeats } = await link.loopRange();
    details = { ...details, destination: { kind: 'arrangement', startBeat } };
    commit(resize(current(), lengthBeats), 'Length from Live\'s loop');
    refresh();
    say(`Starts at bar ${barText(startBeat, details.meter)}, ${count(barsLong(), 'bar')} long.`);
  });
}

// --- Sessions and presets ---

const barsLong = () => Number((session.lengthBeats / barLength(session.meter)).toFixed(3));

/**
 * Name, place to write to and saved copy of every session that was on the page, by the history entry that opened it.
 * They are not part of undo, so they are put back when undo crosses to another session.
 */
const opened = new Map();
/** The entry that opened the session on the page, or null for the first one. */
let origin = null;
/** The `origin` of every history entry. Their order does not show it, because undo can come between two of them. */
const originOf = new Map();

const rememberSession = () => opened.set(origin, { name: details.name, destination: details.destination, savedAs });

/** Runs undo, redo or a choice from History. */
function travel(move) {
  move();
  const next = originOf.get(history.currentId) ?? null;
  if (next !== origin) {
    ui = { ...ui, autoPlace: '' };
    rememberSession();
    origin = next;
    const { savedAs: copy = null, ...rest } = opened.get(next) ?? {};
    details = { ...details, ...rest };
    savedAs = copy;
  }
  refresh();
}

/** The newest lanes that were on the page without being saved stay in the list of saved sessions. */
const MOST_KEPT = 20;
/** What the lanes hold, to see whether two sessions are the same. Ids and addresses change when Live is opened again. */
const linesOf = ({ lengthBeats, lanes }) => JSON.stringify([lengthBeats, lanes.map(({ target: { trackName, deviceName, paramName }, points, on, locked, lockedRanges, recipe }) => [trackName, deviceName, paramName, points, on, locked, lockedRanges, recipe])]);
/** `ui.loadedLines`: the lanes that Curve loaded by itself from the selected clip. Live has them, so they are not kept.
 *  @returns {boolean} whether the lanes had to be kept, because no saved session has them */
function keepUnsaved() {
  const now = current();
  const lines = linesOf(now);
  if (!now.lanes.length || shortOf(lines) === ui.loadedLines || savedSessions.some(({ session: s }) => linesOf(s) === lines)) return false;
  const kept = [{ name: details.name, saved: new Date().toISOString(), kept: true, session: now }, ...savedSessions.filter((s) => s.kept)].slice(0, MOST_KEPT);
  savedSessions = [...kept, ...savedSessions.filter((s) => !s.kept)];
  return true;
}

/** Puts another session on the page. Undo brings the lanes of the last one back. @returns {boolean} whether those lanes were kept unsaved */
function openSession(next, label) {
  const { name, destination } = next;
  const isKept = keepUnsaved();
  rememberSession();
  savedAs = null;
  found = new Map();
  issues = new Map();
  selectedId = next.lanes[0]?.id ?? null;
  selectedIds = new Set(selectedId ? [selectedId] : []);
  timeRange = null;
  zoom = null;
  enlargedId = null;
  showAllLanes();
  tails.clear();
  sceneIsChosen = false;
  ui = { ...ui, scope: 'all', autoPlace: '' };
  forgetWrite();
  details = { ...details, name, destination };
  if (destination.kind === 'session') Object.assign(lastPlace, { scene: destination.scene, startBeat: 0 });
  history.push(next, { label });
  origin = history.currentId;
  originOf.set(origin, origin);
  rememberSession();
  hideReport();
  refresh();
  if (status?.live) readLiveSet().catch(sayError);
  return isKept;
}

async function saveSession() {
  const { name } = details;
  const replaced = savedSessions.some((s) => s.name === name && !s.kept);
  if (replaced && name !== savedAs && !await showDialog({
    title: `Replace “${name}”?`,
    body: [h('p', { text: 'There is already a saved session with this name. To keep both, cancel and change the name of this one first.' })],
    buttons: [{ label: 'Cancel', value: false }, { label: 'Replace', value: true, main: true }],
  })) return;
  if (savedAs !== null && savedAs !== name) {
    // From here on this is another session. Undo goes back to the one with the earlier name.
    opened.set(origin, { name: savedAs, destination: details.destination, savedAs });
    origin = `${history.currentId} ${name}`;
    originOf.set(history.currentId, origin);
  }
  savedAs = name;
  // The copy with this name now belongs to this session only.
  for (const other of opened.values()) if (other.savedAs === name) other.savedAs = null;
  rememberSession();
  savedSessions = [{ name, saved: new Date().toISOString(), session: current() }, ...savedSessions.filter((s) => (s.kept ? linesOf(s.session) !== linesOf(current()) : s.name !== name))];
  refresh();
  say(replaced ? `Saved “${name}” over the earlier version.` : `Saved “${name}”.`);
}

/** So long a second click on Delete does nothing, because Undo then appears in its place. */
const DOUBLE_CLICK_MS = 600;
/**
 * A dialog listing saved things, each with Delete, and Open where that applies. Until the dialog is closed, what was deleted can come back.
 * @param {{title:string, empty:string, note?:string, list:() => object[], replace:(list:object[]) => void, show:(item:object) => {text:string, picture?:Element},
 *   open?:(item:object) => void, openLabel?:string}} options
 */
async function manage({ title, empty, note = '', list, replace, show, open, openLabel = 'Open' }) {
  const body = h('div');
  const all = list();
  const remove = (item) => { replace(list().filter((x) => x !== item)); draw(item); };
  const bringBack = (item) => { const left = list(); replace(all.filter((x) => x === item || left.includes(x))); draw(item); };
  function row(item) {
    const { text, picture } = show(item);
    if (!list().includes(item)) {
      const since = Date.now();
      return h('div', { class: 'saved-row' }, h('span', { class: 'soft-text', text: `Deleted: ${text}. Undo works until you close this window.` }),
        h('button', { type: 'button', 'aria-label': `Undo: bring back ${text}`, onclick: () => { if (Date.now() - since > DOUBLE_CLICK_MS) bringBack(item); } }, 'Undo'));
    }
    return h('div', { class: 'saved-row' }, picture, h('span', { text }),
      open ? h('button', { type: 'button', onclick: (e) => { open(item); e.target.closest('dialog').close(); }, 'aria-label': `${openLabel} ${text}` }, openLabel) : null,
      h('button', { type: 'button', 'aria-label': `Delete ${text}`, onclick: () => remove(item) }, 'Delete'));
  }
  function draw(changed = null) {
    const rows = all.map(row);
    body.replaceChildren(...(rows.length ? rows : [h('p', { text: empty })]), note && rows.length ? h('p', { class: 'soft-text', text: note }) : '');
    // The button that was pressed is gone, so the focus goes to the one in its place.
    if (changed) rows[all.indexOf(changed)].querySelector('button:last-child').focus();
  }
  draw();
  await showDialog({ title, body: [body], buttons: [{ label: 'Close', value: null }] });
}

/** Asks before something that is saved is replaced by another thing with the same name. */
const mayReplace = async (list, name, what) => !list.some((x) => x.name === name) || showDialog({
  title: `Replace “${name}”?`,
  body: [h('p', { text: `There is already a ${what} with this name.` })],
  buttons: [{ label: 'Cancel', value: false }, { label: 'Replace', value: true, main: true }],
});

/** The first controls of a saved session, to tell it from others. The file may hold anything, so nothing about it is certain. */
function lanesText({ lanes }) {
  const names = (Array.isArray(lanes) ? lanes : []).map((l) => `${l?.target?.trackName ?? ''} ${l?.target?.paramName ?? ''}`.trim());
  return `${count(names.length, 'lane')}${names.length ? ` (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''})` : ''}`;
}

/** The line of the first lane. */
function sessionPicture({ lanes, lengthBeats }) {
  try { return linePicture(lanes[0].points, { ...SHAPE_PICTURE, lengthBeats }); } catch { return linePicture(null, SHAPE_PICTURE); }
}

const openDialog = () => manage({
  title: 'Saved sessions',
  empty: 'There are no saved sessions. Session > Save keeps the one that is open.',
  note: savedSessions.some((s) => s.kept) ? `Curve keeps the newest ${MOST_KEPT} that you did not save. To keep one for good, open it and press Session > Save.` : '',
  list: () => savedSessions,
  replace: (list) => { savedSessions = list; save(); },
  show: (s) => ({ text: [s.name, s.kept && 'not saved', lanesText(s.session), s.saved && new Date(s.saved).toLocaleString()].filter(Boolean).join(', '), picture: sessionPicture(s.session) }),
  open: (wanted) => {
    const { session: loaded, problems } = parse(wanted.session);
    if (loaded) {
      const { name } = details;
      if (openSession(loaded, `Open ${loaded.name}`)) say(`The lanes of “${name}” were not saved, so a copy is under Session > Open.`, true);
      // A copy that was only partly read is not replaced without asking.
      if (!problems.length && !wanted.kept) savedAs = wanted.name;
    }
    if (problems.length) say(problems.join(' '), true);
  },
});

const presetsDialog = () => manage({
  title: 'Saved presets',
  empty: 'There are no saved presets. Open the controls of a lane and press “Save as preset”.',
  list: () => presets,
  replace: (list) => { presets = list; refresh(); },
  show: (p) => ({ text: p.name }),
});

/** The session as text to copy, and as a file where the browser allows downloads. */
function exportDialog() {
  const text = serialise(current());
  const area = h('textarea', { readonly: true, 'aria-label': 'Session as text', spellcheck: 'false' }, text);
  const result = h('span', { role: 'status' });
  const copy = async () => {
    const copied = await copyText(area);
    setText(result, copied ? 'Copied.' : 'The text could not be copied. It is selected, so copy it yourself.');
  };
  // Inside another page, a download can be blocked without any sign of it.
  const framed = window.self !== window.top;
  showDialog({
    title: `Export “${details.name}”`,
    body: [h('p', { text: `Keep ${framed ? 'this text' : 'this text or the file'}. To open it again, choose Session > Import file.` }), area,
      h('div', { class: 'dialog-row' }, h('button', { type: 'button', onclick: copy }, 'Copy text'),
        framed ? null : h('button', { type: 'button', onclick: downloadFile }, 'Download file'), result)],
    buttons: [{ label: 'Close', value: null, main: true }],
  });
}

function downloadFile() {
  const url = URL.createObjectURL(new Blob([serialise(current())], { type: 'application/json' }));
  const name = details.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'session';
  h('a', { href: url, download: `${name}.curve.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function importDialog() {
  const area = h('textarea', { 'aria-label': 'Exported text', placeholder: 'Paste exported text here', spellcheck: 'false' });
  const result = h('p', { role: 'alert' });
  const open = (text) => {
    if (!text.trim()) { setText(result, 'Choose a file or paste the text first.'); return; }
    const { session: loaded, problems } = parse(sessionInReport(text));
    if (!loaded) { setText(result, problems.join(' ')); return; }
    area.closest('dialog').close();
    openSession(loaded, `Import ${loaded.name}`);
    say(problems.length ? problems.join(' ') : `Opened “${loaded.name}”.`, problems.length > 0);
  };
  const input = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', onchange: async () => {
    const [file] = input.files;
    if (file) open(await file.text());
  } });
  showDialog({
    title: 'Import a session',
    body: [h('button', { type: 'button', onclick: () => input.click() }, 'Choose a file…'), area, result],
    buttons: [{ label: 'Cancel', value: null }],
  });
  area.closest('dialog').querySelector('.dialog-buttons').append(h('button', { type: 'button', class: 'main', onclick: () => open(area.value) }, 'Open pasted text'));
}

/** The last session is only in History until the page is closed. */
function startNew() {
  const { name } = details;
  const hadLanes = current().lanes.length > 0;
  declined.clear();
  mapMode.stop();
  const isKept = openSession(newSession({ lengthBeats: session.lengthBeats, meter: details.meter, tempo: details.tempo }), 'New session');
  startsEmpty = true;
  if (hadLanes) say(`This is a new session. Undo brings back the lanes of “${name}”.${isKept ? ' They were not saved, so a copy is under Session > Open too.' : ''}`, true);
}

const sessionMenu = () => [
  { label: 'New', run: startNew },
  { label: 'Save', run: saveSession },
  { label: 'Open…', run: openDialog },
  null,
  { label: 'Export file…', run: exportDialog },
  { label: 'Import file…', run: importDialog },
  null,
  { label: 'Saved presets…', run: presetsDialog },
  { label: 'My shapes…', run: shapesDialog },
  { label: 'Find parameters in Live again', disabled: !session.lanes.length, run: () => readLiveSet().then(() => {
    say(issues.size ? `${count(issues.size, 'lane')} could not be matched. See the message on each lane.` : 'Every lane was found in Live.');
  }, sayError) },
];

const undoLastWrite = () => ({ label: transport.demo ? 'Undo the last write' : 'Undo the last write in Live', disabled: busy, run: () => undoWrite(lastWrite, $('history')) });
const historyMenu = () => [...(lastWrite?.undoSteps > 0 ? [undoLastWrite()] : []), { label: 'Put clips back as before Curve…', run: () => putClipsBack().catch(sayError) }, null, ...history.entries.slice(0, 60).map((entry) => ({
  label: entry.seed === null ? entry.label : `${entry.label}, seed ${entry.seed}`,
  checked: entry.id === history.currentId,
  run: () => travel(() => history.restore(entry.id)),
})), null, { label: 'This list is empty when Curve is loaded again', disabled: true }];

function showPlayhead(on) {
  setUi({ playhead: on });
  if (on) playhead.start(); else playhead.stop();
}

const viewMenu = () => [
  ...[['auto', 'Same as the system'], ['light', 'Light'], ['dark', 'Dark']].map(([theme, label]) => ({ label, checked: ui.theme === theme, run: () => setUi({ theme }) })),
  null,
  ...[['fit', 'Fit lanes to the window'], ['compact', 'Very small lanes'], ['small', 'Small lanes'], ['medium', 'Medium lanes'], ['large', 'Large lanes']].map(([graph, label]) => ({ label, checked: ui.graph === graph, run: () => setUi({ graph }) })),
  null,
  { label: 'Show where Live is playing', checked: ui.playhead, run: () => showPlayhead(!ui.playhead) },
];

/** Where Curve runs and how it is set, for a problem report. Any of it can be missing when Curve could not start. */
function reportFacts() {
  const lanes = session?.lanes ?? [];
  const place = session?.destination;
  return [
    ['Live', status?.live],
    ['Connection', status?.problems?.join(' ') || (status ? 'no problems' : 'not checked')],
    ['Saving', saveProblem], ['Page', `${navigator.userAgent}, ${innerWidth} × ${innerHeight}`],
    ['Lanes', session && `${lanes.length}, ${lanes.filter((l) => l.on).length} on, ${lanes.reduce((n, l) => n + l.points.length, 0)} points, ${session.lengthBeats} beats, ${session.meter.num}/${session.meter.den}`],
    ['Not found in Live', issues.size || null],
    ['Writes to', session && (place.kind === 'session' ? sceneText(place.scene) : `Arrangement, bar ${barText(place.startBeat, session.meter)}`)],
    ['Write every change', ui.autoWrite ? 'on' : 'off'],
  ];
}

/** Names outside the present lanes, which can still stand in messages and in the list of changes. */
function otherNames() {
  return [
    ...(history?.entries ?? []).flatMap((entry) => namesIn(entry.session)),
    ...liveNames.flatMap(({ name, devices = [] }) => [{ kind: 'Track', name }, ...devices.map((d) => ({ kind: 'Device', name: d.name }))]),
    ...scenes.map(({ name }) => ({ kind: 'Scene', name })),
    ...savedSessions.map(({ name }) => ({ kind: 'Session', name })),
    ...[...presets, ...shapes].map(({ name }) => ({ kind: 'Preset', name })),
  ];
}

const askReport = () => reportProblem({
  demo: transport?.demo ?? false,
  collect: () => ({ facts: reportFacts(), events: events.all(), steps: (history?.entries ?? []).slice(0, 20).map((e) => e.label), session: session ?? null, names: otherNames() }),
}).catch(sayError);
const reportButton = () => h('button', { type: 'button', onclick: (event) => { event.target.closest('dialog')?.close(); askReport(); } }, 'Report a problem…');

function showHelp() {
  const keys = (rows) => h('dl', { class: 'keys' }, rows.map(([key, text]) => [h('dt', { text: key }), h('dd', { text })]));
  const command = COMMAND;
  showDialog({
    title: 'Help',
    wide: true,
    body: [
      h('h3', { text: 'Keys' }),
      keys([['R', 'Reroll all lanes, or the selected ones, as chosen in the Generate panel'], ['Shift+R', 'Reroll the selected lanes'], ['L', 'Lock or unlock the selected lanes'],
        ['1, 2, 3', 'Points, Draw, Steps'], ['B', 'Switch between Points and Steps'], ['Up, Down', 'Select the next lane'], [`${command}+A`, 'Select all lanes'],
        [`${command}+C, ${command}+V`, 'Copy the active lane, paste into the selected lanes'], ['E', 'Enlarge the active lane, or show all again'], ['Escape', 'Clear the chosen bars'], ['Space', 'Play or stop in Live'],
        [`${command}+Z`, 'Undo'], [`${command}+Shift+Z`, 'Redo'], ['Tab, then left and right', 'Go to a row of buttons, then along it'], ['?', 'Open this help']]),
      h('h3', { text: 'One knob' }),
      h('p', { text: 'With no lanes yet, click a knob in Live and choose what it does, such as Rise or Duck. Then press Write. The row of lines stays above the lanes and follows the next knob that you click in Live, until you press Done.' }),
      h('h3', { text: 'Lanes and bars' }),
      keys([['Click a lane', `Selects it. ${command}+click adds or removes a lane, Shift+click selects all lanes in between`],
        ['Drag along the bar numbers', 'Chooses bars. Generate and Edit then change only those bars, and you can lock them'],
        [`${command}+1, ${command}+2`, 'Finer or coarser snap grid, as in Live. A web browser may use these keys itself'],
        [`${command}+3, ${command}+4`, 'Triplet grid, and snap on or off'],
        [`${command}+wheel, pinch`, 'Zooms in time. Shift+wheel moves along the bars'],
        ['All lanes, above the lanes', 'Locks, turns on or off, removes or folds all lanes at once. The three dots beside a track name do the same for one track'],
        ['Find lanes', `Appears from ${MANY_LANES} lanes on. Only lanes with these words are shown, and All lanes is then for those. Generate and Write are still for every lane`],
        ['The line over all lanes', 'Shows where Live is playing. Turn it off under View']]),
      h('h3', { text: 'On a graph' }),
      keys([['Drag a point', `Moves it, on the grid. Hold ${command} or Alt to move freely, Shift to keep its time`],
        ['Drag a line', 'Bends it up or down. A level line moves instead'],
        ['Double-click', 'Adds a point. On a point, removes it'], ['Delete', 'Removes the selected point'],
        ['Drag a handle at the right edge', 'Sets the lowest or highest value. Lowest and Highest in the lane settings do the same'],
        ['Drag over an empty part', 'Chooses several points. Drag one to move them all, Delete removes them'],
        ['Touch', 'Tap a lane to select it, then edit its line. Hold a point to remove it'],
        ['Arrow keys', 'Left and right choose a point, up and down change its value, Alt with left and right moves it, + and − bend, Enter adds'],
        ['Digits', 'With a point selected, type its value as Live shows it, such as 500 Hz or −6 dB. In the lane settings, click the value of Lowest or Highest to type it']]),
      h('h3', { text: 'Lock and reroll' }),
      h('p', { text: 'Reroll replaces a lane, including changes made by hand. Lock the bars you want to keep first. A locked lane is not changed by Reroll or Vary, but it is still written.' }),
      h('h3', { text: 'Lanes that follow another lane' }),
      h('p', { text: 'Choose “Follow another lane…” in the menu of a lane (the three dots). Its line is then worked out from the other lane whenever that lane changes, in the same or the opposite direction, and fitted to its own Lowest and Highest. Generate on all lanes skips followers, because they change with the lane they follow. If you edit or generate a follower itself, it stops following and keeps the result. Locked lanes and locked bars do not change.' }),
      h('h3', { text: 'Presets' }),
      h('p', { text: 'Press “Apply a preset…” in the lane settings to see a picture of every preset that suits the active lane. Type to search, use the arrow keys to move, and press one to apply it to the selected lanes. “Save as preset…” adds your own. To delete those, choose Session > Saved presets.' }),
      h('h3', { text: 'Your own shapes' }),
      h('p', { text: 'Draw or generate a line you like, and press “Save shape…” under Generate, Shapes. If you chose some bars, only those are saved. The shape gets a button under Generate. It goes from the lowest to the highest value of each lane you use it on. It keeps its length and repeats, or fills the bars you chose.' }),
      h('h3', { text: 'Connecting to Live' }),
      h('p', { text: 'You do this once. 1. Quit Live and open it again. 2. In Live, open Settings > Tempo & MIDI. 3. Under Control Surface, choose Curve in a row that says None. Leave Input and Output on None. After that, Curve connects by itself whenever Live is open.' }),
      h('h3', { text: 'Writing' }),
      h('p', { text: 'A Session scene: automation goes into the clip in that scene on each track. An Arrangement range: it goes into the clips in that range. Play starts what is in Live, so write first to hear a change, or tick “Write before playing”.' }),
      updates?.help(),
      h('h3', { text: 'If something goes wrong' }),
      h('p', { class: 'dialog-row' }, reportButton()),
    ],
    buttons: [{ label: 'Close', value: null, main: true }],
  });
}

// --- Showing it ---

function applyLook() {
  const dark = ui.theme === 'dark' || (ui.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.graph = ui.graph;
}

function render() {
  checkSelection();
  const { lengthBeats, meter, destination } = session;
  setInput($('session-name'), details.name);
  $('undo').disabled = !history.canUndo;
  $('redo').disabled = !history.canRedo;
  setInput($('length'), String(barsLong()));
  setText($('time-info'), `${meter.num}/${meter.den}, ${Number(details.tempo.toFixed(2))} BPM`);
  $('snap').checked = ui.snap;
  setOptions($('snap-grid'), GRIDS.map((g, i) => ({ value: String(i), label: g.label })), String(gridIndex(ui.grid)));
  $('vary-amount').value = ui.varyAmount;
  setText($('vary-text'), `${Math.round(ui.varyAmount * 100)}%`);
  setInput($('seed-all'), String(masterSeed));
  renderTools();
  const arranged = destination.kind === 'arrangement';
  $('to-session').checked = !arranged;
  $('to-arrangement').checked = arranged;
  $('scene-choice').hidden = arranged;
  $('range-choice').hidden = !arranged;
  if (arranged) setInput($('start-bar'), barText(destination.startBeat, meter));
  else setOptions($('scene'), sceneOptions(destination.scene), String(destination.scene));
  $('write-first').checked = ui.writeFirst;
  $('auto-write').checked = ui.autoWrite;
  $('write-first-choice').hidden = ui.autoWrite;
  setText($('play'), playing ? 'Stop' : `Play ${arranged ? 'from ' : ''}${placeText(session)}`);
  $('play').disabled = busy;
  const on = lanesOn().length;
  setText($('write'), writing ? 'Writing…' : on ? `Write ${count(on, 'lane')}` : 'Write');
  // It is never off, so that every press gets an answer.
  $('write').classList.toggle('busy', busy);
  setText($('write-state'), writeState());
  renderLanes();
  renderLineChoice();
  lookForGaps();
  updateDemo();
}

/** Opens or closes the panel with the simulated Set. */
function showDemo(open) {
  demoPanel.el.hidden = !open;
  press($('show-demo'), open);
  if (open && innerWidth < 900) demoPanel.el.scrollIntoView({ block: 'start' });
}

let demoPlace = null;
/** The simulated Set only changes when something is written, so other changes do not redraw it. */
function updateDemo({ force = false, highlight } = {}) {
  const place = placeKey(session);
  if (!demoPanel || (!force && place === demoPlace)) return;
  demoPlace = place;
  demoPanel.update(session, { highlight });
}

/** A field that is being typed in is left alone. */
function setInput(input, value) {
  if (document.activeElement === input && input.dataset.typing) return;
  if (input.value !== value) input.value = value;
}

function sceneOptions(chosen) {
  const list = scenes.map(({ index, name }) => ({ value: String(index), label: name ? `Scene ${index + 1}, ${name}` : `Scene ${index + 1}` }));
  if (chosen >= list.length) list.push({ value: String(chosen), label: `Scene ${chosen + 1}${scenes.length ? ' (new)' : ''}` });
  return list;
}

function writeState() {
  if (writing) return `Writing into ${targetText(current())}…`;
  const on = lanesOn();
  // The note says why Curve no longer counts the lanes as written.
  const note = writeNote && on.length && on.every((l) => !isWritten(l)) ? `${writeNote}. ` : '';
  return note ? `${note}Write puts these lanes into ${targetText(current())}.` : writeText(current(), written);
}

const press = (el, on) => el.setAttribute('aria-pressed', String(on));

/** The tool panels and the row above the bar numbers. */
function renderTools() {
  const { lanes, meter, lengthBeats } = session;
  const selected = lanes.filter((l) => selectedIds.has(l.id));
  const place = timeRange ? rangeText(timeRange.start, timeRange.end, meter) : '';
  setText($('lane-count'), lanes.length ? `${count(lanes.length, 'lane')}, ${selected.length} selected` : '');
  press($('scope-all'), ui.scope === 'all');
  press($('scope-selected'), ui.scope === 'selected');
  setText($('scope-all'), `All unlocked${lanes.length ? ` (${lanes.filter((l) => l.on && !l.locked && !l.follow).length})` : ''}`);
  setText($('scope-selected'), selected.length > 1 ? `${selected.length} selected lanes` : 'Selected lane');
  setText($('generate-place'), place && `Only ${place.toLowerCase()}`);
  setText($('edit-place'), [selected.length > 1 ? count(selected.length, 'selected lane') : selected[0]?.target.paramName, place.toLowerCase()].filter(Boolean).join(', '));
  document.querySelectorAll('#pointer-tools button').forEach((b) => press(b, b.dataset.tool === ui.tool));
  document.querySelectorAll('#lengths button').forEach((b) => press(b, Number(b.dataset.bars) === barsLong()));
  document.querySelectorAll('.panel-tabs button').forEach((b) => press(b, b.dataset.tab === ui.panel));
  document.querySelector('.tools').dataset.show = ui.panel;
  $('paste-line').disabled = !copied || !selected.length;
  $('copy-line').disabled = !selected.length;
  document.querySelectorAll('[data-edit], .makers button, #reroll-all, #vary-all, #variations').forEach((b) => { b.disabled = !lanes.length; });
  $('type-value').disabled = !selected.length;
  $('save-shape').disabled = !selected.length;
  renderShapes();
  $('swap').disabled = lanes.length < 2;
  $('opposites').disabled = lanes.length < 2;
  $('spread').disabled = lanes.length < 2;
  const chosen = Boolean(timeRange) && lanes.length > 0;
  setText($('range-text'), timeRange ? place : lanes.length ? 'Drag along the bar numbers to work on some bars only' : '');
  $('range-text').classList.toggle('soft', !timeRange);
  for (const id of ['range-lock', 'range-zoom', 'range-clear']) $(id).hidden = !chosen;
  // It stays while every lane is selected, because the lanes below must not move when a lane is clicked.
  $('range-lock-selected').hidden = !chosen || lanes.length < 2;
  $('time-info').hidden = chosen;
  if (chosen) {
    setText($('range-lock'), `${barsLockedIn(lanes.map((l) => l.id)) ? 'Unlock' : 'Lock'} in every lane`);
    setText($('range-lock-selected'), `${barsLockedIn(selected.map((l) => l.id)) ? 'Unlock' : 'Lock'} in ${selected.length === 1 ? 'selected lane' : `${selected.length} selected`}`);
  }
  const whole = !zoom;
  $('zoom-out').disabled = whole;
  $('zoom-fit').disabled = whole;
  $('zoom-in').disabled = zoom ? zoom.to - zoom.from <= 1 : lengthBeats <= 1;
  press($('show-settings'), ui.settings);
  press($('show-tools'), ui.tools);
  document.querySelectorAll('[data-makers]').forEach((b) => press(b, b.dataset.makers === ui.makers));
  $('makers-random').hidden = ui.makers !== 'random';
  $('makers-shapes').hidden = ui.makers !== 'shapes';
  $('lane-filter').hidden = !laneFilter && lanes.length < MANY_LANES;
  document.body.classList.toggle('no-lanes', !lanes.length);
  setText($('all-lanes'), laneFilter ? `${lanes.filter(isFound).length} found ▾` : 'All lanes ▾');
  document.querySelector('.tools').classList.toggle('folded', !ui.tools);
  // Last, because buttons that are out of sight cannot be reached with Tab.
  updateToolbars();
}

/** Keeps the selection, the chosen bars and the zoom valid after lanes or the length changed. */
function checkSelection() {
  const ids = new Set(session.lanes.map((l) => l.id));
  const kept = [...selectedIds].filter((id) => ids.has(id));
  if (kept.length !== selectedIds.size) selectedIds = new Set(kept);
  if (!ids.has(selectedId)) selectedId = kept.at(-1) ?? (shownLanes().find(isFound) ?? shownLanes()[0])?.id ?? null;
  if (selectedId && !selectedIds.has(selectedId)) selectedIds = new Set([...selectedIds, selectedId]);
  if (!ids.has(enlargedId)) enlargedId = null;
  const { lengthBeats } = session;
  if (timeRange && timeRange.end > lengthBeats) timeRange = timeRange.start < lengthBeats ? { start: timeRange.start, end: lengthBeats } : null;
  if (zoom && zoom.to > lengthBeats) zoom = zoom.to - zoom.from < lengthBeats ? panView(zoom, 0, lengthBeats) : null;
}

const trackRows = new Map();
/** How many of these lines are on the page. */
let shownTracks = 0;
/** The line above the lanes of a track: folds them away, or selects them. */
function trackRow(key) {
  if (!trackRows.has(key)) {
    const fold = h('button', { type: 'button', class: 'fold', onclick: () => {
      folded = new Set(folded);
      if (!folded.delete(key)) folded.add(key);
      render();
    } });
    const name = h('button', { type: 'button', class: 'track-name', onclick: () => {
      selectLanes(shownLanes().filter((l) => trackKey(l.target) === key).map((l) => l.id));
    } });
    const info = h('span', { class: 'soft' });
    const more = h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => toggleMenu(more, () => trackMenu(key)) }, icon('more'));
    trackRows.set(key, { el: h('div', { class: 'track-row' }, h('div', { class: 'track-head' }, fold, name, more), info), fold, name, info, more });
  }
  return trackRows.get(key);
}

/** The view passed to every lane. The same object until something in it changes, so that lanes can skip redrawing. */
function laneView() {
  const { from, to } = zoom ?? wholeView();
  const old = laneView.last;
  if (old && old.from === from && old.to === to && old.range === timeRange) return old;
  laneView.last = { from, to, range: timeRange };
  return laneView.last;
}

function renderLanes() {
  const host = $('lanes');
  checkSelection();
  const ids = new Set(session.lanes.map((l) => l.id));
  for (const [id, view] of views) if (!ids.has(id)) { view.destroy(); views.delete(id); }
  const has = session.lanes.length > 0;
  $('ruler-row').hidden = !has;
  $('scroll-row').hidden = !has;
  if (!has) {
    if (!host.querySelector('.empty')) host.replaceChildren(emptyState());
    inspector.update({ lane: null, lanes: [], session, presets });
    return;
  }
  const view = laneView();
  const nodes = [];
  const seen = new Set(visibleLanes().map((l) => l.id));
  let track = null;
  shownTracks = 0;
  for (const l of shownLanes()) {
    const key = trackKey(l.target);
    if (key !== track && !enlargedId && (!laneFilter || seen.has(l.id))) {
      track = key;
      const row = trackRow(key);
      const lanes = session.lanes.filter((x) => trackKey(x.target) === key);
      const open = Boolean(laneFilter) || !folded.has(key);
      row.fold.disabled = Boolean(laneFilter);
      setText(row.fold, open ? '▾' : '▸');
      row.fold.setAttribute('aria-expanded', String(open));
      row.fold.setAttribute('aria-label', `${open ? 'Fold' : 'Unfold'} ${l.target.trackName}`);
      setText(row.name, l.target.trackName);
      row.name.title = `Select the lanes of ${l.target.trackName}`;
      row.more.title = `Lanes of ${l.target.trackName}`;
      row.more.setAttribute('aria-label', row.more.title);
      setText(row.info, open ? '' : `${count(lanes.length, 'lane')} folded`);
      shownTracks += 1;
      nodes.push(row.el);
    }
    let shown = views.get(l.id);
    if (!shown) { shown = createLaneView(l.id, actions); views.set(l.id, shown); }
    nodes.push(shown.el);
  }
  if (laneFilter && !seen.size) nodes.push(nothingFound());
  // Nodes are only moved when the order changed, because moving one takes the focus out of it.
  if (nodes.length !== host.children.length || nodes.some((node, i) => host.children[i] !== node)) host.replaceChildren(...nodes);
  for (const l of session.lanes) {
    views.get(l.id).update({
      lane: l, session, ui, view, selected: selectedIds.has(l.id), active: l.id === selectedId && selectedIds.size > 1,
      enlarged: l.id === enlargedId, hidden: !seen.has(l.id), issue: issues.get(l.id) ?? null, follows: sourceName(l),
      noClip: noClip.ranges.get(l.id),
      changed: l.recipe.method !== 'drawn' && !l.lockedRanges.length && !generatedAsIs(l, session),
    });
  }
  fitLanes();
  ruler.update({ ...view, lengthBeats: session.lengthBeats, meter: session.meter });
  inspector.update({ lane: ui.settings ? laneById(selectedId) : null, lanes: session.lanes.filter((l) => selectedIds.has(l.id)), session, presets, scales: scalesVersion });
  readTexts();
}

/** The name of the lane that this one follows, or null. */
function sourceName({ follow }) {
  return (follow && laneById(follow.laneId)?.target.paramName) ?? null;
}

/** Shares the height of the window between the visible lanes. On small screens the page scrolls, so lanes get a fixed height. */
function fitLanes() {
  const area = $('timeline');
  const lanes = visibleLanes().length;
  const scrolls = getComputedStyle(area).overflowY === 'auto';
  const room = area.clientHeight - $('ruler-row').offsetHeight - shownTracks * 20 - lanes;
  const each = scrolls ? Math.floor(room / Math.max(1, lanes)) : NARROW_LANE;
  const height = enlargedId ? (scrolls ? Math.max(MIN_LANE, each) : 260) : Math.min(MAX_LANE, Math.max(MIN_LANE, each));
  const style = document.documentElement.style;
  style.setProperty('--fit-height', `${height}px`);
  // Low lanes have their name on one line.
  document.documentElement.classList.toggle('low-lanes', (ui.graph === 'compact' && !matchMedia('(pointer: coarse)').matches) || (ui.graph === 'fit' && height < LOW_LANE));
  if (enlargedId) style.setProperty('--lane-height', 'var(--fit-height)');
  else style.removeProperty('--lane-height');
}

let foundNothing = null;
function nothingFound() {
  foundNothing ??= h('div', { class: 'empty' }, h('p', { text: 'No lane has these words in its track, device or parameter name.' }),
    h('p', {}, h('button', { type: 'button', onclick: () => { $('lane-filter').value = ''; setFilter(''); $('lane-filter').focus(); } }, 'Show all lanes')));
  return foundNothing;
}

function emptyState() {
  const start = (text, id) => h('button', { type: 'button', class: 'big', onclick: () => $(id).click() }, text);
  emptyChoice ??= createLineChoice((line) => addClicked(line).catch(sayError));
  return h('div', { class: 'empty' }, h('h2', { text: 'One knob' }), emptyChoice.el,
    h('h2', { text: 'Several knobs' }),
    h('p', { text: transport.demo ? 'Press Add knobs, then choose controls under “Last clicked control” in “Simulated Set”. Each one gets a lane with a random line.'
      : 'Press Add knobs, then click knobs in Live. Each one gets a lane with a random line. You can also press Add Knobs on the Curve device.' }),
    h('p', { class: 'empty-buttons' }, start('Add knobs', 'map-mode'), start('Choose from list…', 'add-list'), start('Load automation…', 'add-existing')),
    h('p', { text: 'Press Write to put the lines into the clip.' }),
    transport.demo ? null : h('p', { class: 'soft-text', text: 'If the clip that is selected in Live has automation, its lanes appear here by themselves, but not after Session > New. A plug-in’s knobs can be used after you add them with Configure in Live.' }));
}
function renderConnection() {
  setText($('connection'), transport.demo ? 'Demo: not connected to Live' : !status ? 'Connecting to Live…' : status.live ? `Connected to Live ${status.live}` : 'Not connected to Live');
  $('connection').title = $('connection').textContent;
  const notice = $('notice');
  const problems = [...(status?.problems ?? []), ...(saveProblem ? [saveProblem] : [])];
  notice.hidden = !problems.length;
  renderLineChoice();
  const signature = problems.join('\n');
  if (notice.dataset.shown === signature) return;
  notice.dataset.shown = signature;
  notice.replaceChildren(h('div', {}, problems.map((text) => h('p', { text })),
    status && !status.live ? h('p', { text: 'You can keep editing. Curve checks again every few seconds.' }) : null),
  h('button', { type: 'button', onclick: (e) => working(e.target, checkConnection) }, 'Check again'));
}

let saveProblem = null;

// --- Controls outside the lanes ---

/** Buttons made from lists, so that a new method or shape gets its button by itself. */
function buildTools() {
  const maker = (label, hint, recipe, run) => h('button', { type: 'button', title: hint, onclick: run }, recipePicture(recipe), label);
  // Together is for all lanes at once, as this row is, so it comes first.
  const methods = METHODS.filter((m) => !['drawn', 'shape'].includes(m.id)).sort((a, b) => (b.id === 'together') - (a.id === 'together'));
  $('makers-random').append(...methods.map((m) =>
    maker(m.label, m.description, { method: m.id }, () => generate(m.id))));
  $('save-shape').before(...SHAPES.map((shape) =>
    maker(shape.label, `Repeats this shape. Set how often with Cycles in the lane settings`, { method: 'shape', shape: shape.id, cycles: 2 }, () => generate('shape', { shape: shape.id }))));
  $('save-shape').before(h('span', { id: 'own-shapes', class: 'own-shapes', hidden: true }));
  $('pointer-tools').append(...TOOLS.map((tool) =>
    h('button', { type: 'button', title: tool.hint, data: { tool: tool.id }, onclick: () => setUi({ tool: tool.id }) }, icon(tool.icon), tool.label)));
  $('lengths').append(...[2, 4, 8, 16, 32].map((bars) => h('button', { type: 'button', data: { bars }, 'aria-label': `${bars} bars`, onclick: () => {
    if (bars !== barsLong()) commit(resize(current(), bars * barLength(details.meter)), `Length ${bars} bars`);
  } }, String(bars))));
  ruler = createRuler({ range: setTimeRange, view: setZoom });
  $('ruler-row').append(ruler.el);
  $('scroll-row').append(ruler.scroll);
  inspector = createInspector(actions);
  $('inspector').replaceWith(inspector.el);
  inspector.el.id = 'inspector';
  updateToolbars = connectToolbars([...document.querySelectorAll('.top > .group, .panel-tabs, .panel-head, .tool-row, #lengths, .zoom')]);
}

const numberFrom = (input, min, max) => {
  const value = Number(input.value);
  return input.value.trim() !== '' && value >= min && value <= max ? value : null;
};

function connectControls() {
  const click = (id, run) => $(id).addEventListener('click', run);
  click('undo', undo);
  click('redo', redo);
  mapMode = connectMapMode({
    button: $('map-mode'), note: $('map-note'), link, say: (text) => say(text, true), isBusy: () => busy,
    // Before Curve was chosen in Live, no click would arrive.
    whyNot: async () => { if (!status?.live) await checkConnection(); return status?.live ? null : 'Curve is not connected to Live yet. Follow the steps at the top first.'; },
    stopDevice: () => stopAdding().catch(sayError),
    onTarget: async (target) => { $('add-selected').hidden = true; if (!await addOrSelect(target)) say(`${nameOf(target)} already has a lane.`); },
    onSelected: (target) => {
      if (target.devicePath === null || isOwnButton(target) || takenBy(current().lanes)(target)) return;
      setText($('add-selected'), `Add ${target.paramName}, which is selected now`);
      $('add-selected').onclick = () => { $('add-selected').hidden = true; addOrSelect(target).catch(sayError); };
      $('add-selected').hidden = false;
    },
  });
  click('line-close', () => {
    isRowOpen = false;
    isFollowing = false;
    renderLineChoice();
    $('map-mode').focus();
    say('To add another knob, press Add knobs and click it in Live.');
  });
  click('offer-yes', () => answerOffer(true));
  click('offer-no', () => answerOffer(false));
  click('add-list', addFromList);
  click('add-existing', addFromClip);
  click('reroll-all', () => rerollEvery());
  click('vary-all', varyEvery);
  click('variations', variationsInScenes);
  click('swap', swapEvery);
  click('opposites', pairOpposites);
  click('spread', spreadActive);
  click('scope-all', () => setUi({ scope: 'all' }));
  click('scope-selected', () => setUi({ scope: 'selected' }));
  $('lane-filter').addEventListener('input', () => setFilter($('lane-filter').value));
  document.querySelectorAll('[data-makers]').forEach((b) => b.addEventListener('click', () => setUi({ makers: b.dataset.makers })));
  click('type-value', () => views.get(selectedId)?.typeValue());
  click('copy-line', copySelected);
  click('save-shape', saveShape);
  click('song-parts', songParts);
  click('paste-line', pasteSelected);
  click('range-lock', () => lockBars(session.lanes.map((l) => l.id)));
  click('range-lock-selected', () => lockBars([...selectedIds]));
  click('range-zoom', () => { if (timeRange) setZoom({ from: timeRange.start, to: timeRange.end }); });
  // These two buttons disappear or turn off when pressed, so the focus moves to a control beside them.
  click('range-clear', () => { setTimeRange(null); ruler.el.focus({ preventScroll: true }); });
  click('zoom-in', () => zoomBy(0.5));
  click('zoom-out', () => zoomBy(2));
  click('zoom-fit', () => { setZoom(wholeView()); $('zoom-in').focus(); });
  click('show-tools', () => setUi({ tools: !ui.tools }));
  click('show-settings', () => setUi({ settings: !ui.settings }));
  document.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => editSelected(b.dataset.edit, b.getAttribute('aria-label') ?? b.textContent)));
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setUi({ panel: ui.panel === b.dataset.tab ? 'none' : b.dataset.tab })));
  click('seed-copy', () => copySeed(String(masterSeed)));
  click('use-loop', useLoop);
  click('write', write);
  click('play', togglePlay);
  click('stop', () => stopLive().catch((error) => { playhead.changed(null); sayError(error); }));
  click('help', showHelp);
  for (const [id, items] of [['session-menu', sessionMenu], ['history', historyMenu], ['view-menu', viewMenu], ['all-lanes', allLanesMenu]]) click(id, () => toggleMenu($(id), items));

  const field = (id, run) => {
    const input = $(id);
    input.addEventListener('input', () => { input.dataset.typing = '1'; });
    input.addEventListener('blur', () => { delete input.dataset.typing; render(); });
    input.addEventListener('change', () => { delete input.dataset.typing; run(input); render(); });
  };
  field('session-name', (input) => setDetails({ name: input.value.trim() || 'Untitled' }));
  field('length', (input) => {
    const bars = numberFrom(input, 0.25, 512);
    if (bars === null) say('The length is a number of bars from 0.25 to 512.');
    else if (bars !== barsLong()) commit(resize(current(), bars * barLength(details.meter)), `Length ${count(bars, 'bar')}`);
  });
  field('seed-all', (input) => {
    const seed = numberFrom(input, 0, 999999);
    if (seed === null || !Number.isInteger(seed)) say('A seed is a whole number from 0 to 999999.');
    else rerollEvery(seed);
  });
  field('start-bar', (input) => {
    const startBeat = readBar(input.value);
    if (startBeat === null) say('Type a bar number such as 17, or a bar and beat such as 17|3.');
    else setDetails({ destination: { kind: 'arrangement', startBeat } });
  });
  $('scene').addEventListener('change', () => { sceneIsChosen = true; setDetails({ destination: { kind: 'session', scene: Number($('scene').value) } }); });
  $('to-session').addEventListener('change', () => {
    lastPlace.startBeat = details.destination.startBeat ?? lastPlace.startBeat;
    setDetails({ destination: { kind: 'session', scene: lastPlace.scene } });
  });
  $('to-arrangement').addEventListener('change', () => {
    lastPlace.scene = details.destination.scene ?? 0;
    ui = { ...ui, lastScene: lastPlace.scene };
    setDetails({ destination: { kind: 'arrangement', startBeat: lastPlace.startBeat } });
  });
  $('snap').addEventListener('change', () => setUi({ snap: $('snap').checked }));
  $('snap-grid').addEventListener('change', () => setUi({ grid: GRIDS[Number($('snap-grid').value)].beats, snap: true }));
  $('vary-amount').addEventListener('input', () => setUi({ varyAmount: Number($('vary-amount').value) }));
  $('auto-write').addEventListener('change', () => switchAuto($('auto-write').checked));
  $('write-first').addEventListener('change', () => setUi({ writeFirst: $('write-first').checked }));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyLook);

  // A wheel moves up and down through the lanes. With Cmd or Ctrl, or by pinching a trackpad, it zooms in time.
  $('timeline').addEventListener('wheel', (event) => {
    if (!session.lanes.length) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      zoomBy(Math.exp(Math.max(-60, Math.min(60, event.deltaY)) * 0.01), ruler.timeAt(event.clientX));
      return;
    }
    const sideways = event.shiftKey && !event.deltaX ? event.deltaY : Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : 0;
    if (!sideways || !zoom) return;
    event.preventDefault();
    setZoom(panView(zoom, sideways * ruler.beatsPerPixel(), session.lengthBeats));
  }, { passive: false });
  new ResizeObserver(() => { if (session.lanes.length) fitLanes(); }).observe($('timeline'));

  addEventListener('resize', () => updateToolbars());
  document.addEventListener('keydown', onKey);
  // After a mouse click the button gives up focus, so Space plays instead of pressing the button again.
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button, input[type="checkbox"], input[type="radio"]');
    if (event.detail > 0 && button && !button.closest('dialog, .menu') && document.activeElement === button) button.blur();
  });
  // The Set may have changed while the user was in Live.
  addEventListener('focus', () => {
    if (busy || !status?.live) return;
    const read = async () => { await checkConnection(); if (Date.now() - lastRead > 5000) await readLiveSet({ findAgain: false }); };
    lookForGaps({ again: true });
    read().then(() => checkWrite()).then(lookForMore).catch(() => {});
  });
  // Curve's window can stay in sight while the user selects a clip in Live.
  setInterval(() => { if (!document.hidden && !busy && status?.live && !current().lanes.length) lookForMore().catch(() => {}); }, LOOK_EVERY_MS);
}

/** How often an empty page looks at the clip that is selected in Live. */
const LOOK_EVERY_MS = 3000;
const lastPlace = { scene: 0, startBeat: 0 };

/** "17" or "17|3" as beats from the start of the Arrangement, or null. */
function readBar(text) {
  const clean = text.trim().replace(/[.,:]/, '|');
  if (!/^\d+(\|\d+(\.\d+)?)?$/.test(clean)) return null;
  try {
    const beats = barBeatToBeats(clean.includes('|') ? clean : `${clean}|1`, details.meter);
    return Number.isFinite(beats) && beats >= 0 ? beats : null;
  } catch { return null; }
}

const entryText = () => {
  const { label, seed } = history.entries.find((entry) => entry.id === history.currentId) ?? { label: 'a change', seed: null };
  return seed === null ? label : `${label}, seed ${seed}`;
};
function undo() {
  if (!history.canUndo) return;
  const undone = entryText();
  const before = current().lanes;
  const wasFirst = sceneBefore?.entry === history.currentId && details.destination === sceneBefore.to;
  travel(() => history.undo());
  // The scene came with the first lanes, so it goes back only when they are gone.
  const goesBack = wasFirst && !current().lanes.length;
  if (goesBack) setDetails({ destination: sceneBefore.from });
  const left = new Set(current().lanes.map((l) => l.id));
  const stays = before.some((l) => !left.has(l.id) && written.points.has(l.id));
  say(`Undone: ${undone}. It is still in History.${goesBack ? ` Write goes to ${placeText(current())} again.` : ''}${stays ? ' Automation that was written for it stays in Live.' : ''}`, stays);
  writeSoon();
}
function redo() {
  if (!history.canRedo) return;
  const wasEmpty = !current().lanes.length;
  travel(() => history.redo());
  if (wasEmpty && sceneBefore?.entry === history.currentId && details.destination === sceneBefore.from) setDetails({ destination: sceneBefore.to });
  say(`Done again: ${entryText()}.`);
  writeSoon();
}

const SINGLE_KEYS = [' ', 'r', 'l', '1', '2', '3', 'b', 'e', '?'];
/** The straight or triplet grids in order, so that a finer grid stays of the same kind. */
const gridsLike = (grid) => GRIDS.filter((g) => /triplet/.test(g.label) === /triplet/.test(GRIDS[gridIndex(grid)].label));
function nextGrid(step) {
  const list = gridsLike(ui.grid);
  const at = list.findIndex((g) => Math.abs(g.beats - ui.grid) < 1e-6);
  return { grid: list[Math.max(0, Math.min(list.length - 1, at + step))].beats, snap: true };
}
/** The same keys as in Live. A web browser may keep some of them for itself. */
const GRID_KEYS = {
  1: () => nextGrid(1),
  2: () => nextGrid(-1),
  3: () => {
    const isTriplet = !gridsLike(ui.grid).some((g) => g.beats === 1);
    const wanted = GRIDS.find((g) => Math.abs(g.beats - ui.grid * (isTriplet ? 1.5 : 2 / 3)) < 1e-6);
    return { grid: wanted?.beats ?? ui.grid, snap: true };
  },
  4: () => ({ snap: !ui.snap }),
};

function onKey(event) {
  const typing = event.target.closest?.('input:not([type="range"], [type="checkbox"], [type="radio"]), textarea');
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && !event.altKey) {
    if (typing) return;
    if (key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    if (key === 'y') { event.preventDefault(); redo(); }
    if (key === 'a') { event.preventDefault(); selectAll(); }
    if (key in GRID_KEYS) { event.preventDefault(); setUi(GRID_KEYS[key]()); say(ui.snap ? `Grid: ${GRIDS[gridIndex(ui.grid)].label}` : 'The grid is off.'); }
    // Text that is selected on the page, such as a message, is copied as usual.
    if (key === 'c' && !String(getSelection())) { event.preventDefault(); copySelected(); }
    if (key === 'v') { event.preventDefault(); pasteSelected(); }
    return;
  }
  if (typing || event.altKey || event.target.closest?.('select')) return;
  if (key === ' ' && event.target.closest?.('button, summary, input[type="checkbox"], input[type="radio"]')) return;
  // Every key that does something here is marked as used, also while it is held. The Mac beeps at the others.
  if (event.repeat) { if (SINGLE_KEYS.includes(key)) event.preventDefault(); return; }
  if (key === ' ') togglePlay();
  else if (key === 'r') {
    if (!event.shiftKey) rerollEvery();
    else rerollSelected();
  } else if (key === 'l' && selectedId) actions.toggleLock(null);
  else if (key === '1' || key === '2' || key === '3') setUi({ tool: TOOLS[Number(key) - 1].id });
  else if (key === 'b') setUi({ tool: ui.tool === 'point' ? 'steps' : 'point' });
  else if (key === 'e' && selectedId) actions.enlarge(selectedId);
  else if (key === 'escape' && (enlargedId || timeRange)) {
    if (enlargedId) { enlargedId = null; render(); } else setTimeRange(null);
  } else if (key === 'escape' && !$('report').hidden) hideReport();
  else if (key === 'escape' && ui.scope === 'selected') { selectedIds = new Set(selectedId ? [selectedId] : []); setUi({ scope: 'all' }); say('Generate changes every unlocked lane now.'); }
  else if ((key === 'arrowup' || key === 'arrowdown') && !event.target.closest?.('input, .menu, .graph')) selectNeighbour(key === 'arrowdown' ? 1 : -1);
  else if (key === '?') showHelp();
  else return;
  event.preventDefault();
  closeMenu();
}

// --- The buttons on the device in Live ---

/** The same as `web/quick.mjs` does without a page, but with a step in History, and with questions about a write. */
async function runFromDevice({ action, target }, early) {
  if (document.querySelector('dialog[open]')) return { ok: false, outcome: 'first', text: 'Curve has a question or a list open. Click Open Curve and close it first.' };
  if (busy) return { ok: false, outcome: 'first', text: 'Curve is still writing. Click again in a moment.' };
  closeMenu();
  if (action === 'auto') {
    return { ok: true, text: switchAuto(!ui.autoWrite) };
  }
  if (action === 'load') {
    const ok = await loadSelected();
    return { ok, text: ok ? $('message').textContent : '' };
  }
  if (action === 'add') {
    const isNew = await addOrSelect(target);
    return isNew ? { ok: true, text: `Added ${target.paramName}. ${count(current().lanes.length, 'lane')}. Not written yet.` } : { ok: false, text: `${target.paramName} already has a lane.` };
  }
  if (action === 'undo') {
    if (!history.canUndo) return { ok: false, text: 'There is nothing to undo.' };
    const undone = entryText();
    const place = placeText(current());
    undo();
    if (placeText(current()) !== place) return { ok: true, text: `Undone: ${undone}. Write goes to ${placeText(current())} now.` };
    return ui.autoWrite ? answerFor(`Undone: ${undone}.`) : { ok: true, text: `Undone: ${undone}. This does not change what is in Live.` };
  }
  if (action === 'write') {
    if (!lanesOn().length) return { ok: false, outcome: 'first', text: current().lanes.length ? 'Every lane is turned off, so there is nothing to write. Click Open Curve and turn one on.' : NO_LANES };
    const place = placeText(current());
    const ok = await write({ onAsk: () => early('Curve has a question about this write. Click Open Curve to answer it.') });
    const title = $('report').querySelector('h2')?.textContent;
    if (ok) return { ok, text: `${title}, ${place}. ${whereToSee(current())}` };
    const { outcome } = $('report').dataset;
    // The device shows the reason itself. Longer lists are only in the window.
    const [reason] = [...$('report').querySelectorAll('p, li')].map((el) => el.textContent);
    return { ok, outcome, text: `${title}. ${reason ?? ''}${$('report').querySelectorAll('li').length > 1 ? ' Click Open Curve to see everything.' : ''}`.replace(/^Nothing was written\. Nothing was written\./, 'Nothing was written.') };
  }
  const seed = randomSeed();
  const { session: next, label, text } = quickChange(current(), action, { seed, amount: ui.varyAmount });
  if (!next) return { ok: false, text };
  commit(next, label, action.startsWith('bars ') ? null : seed);
  say(`From the device: ${text}`);
  return answerFor(text);
}

/** The answer to a change from the device, after writing it when every change is to be written. */
async function answerFor(text) {
  if (!ui.autoWrite) return { ok: true, text: `${text} Not written yet.` };
  const result = await writeChanges();
  return { ok: result.ok, text: `${text} ${result.text}` };
}

/** The buttons changed the saved lanes while this page was asleep, for example in a closed window. */
function loadIfChanged(revision) {
  if (revision && store.revision() && revision !== store.revision() && store.isSaved() && !busy) location.reload();
}

// --- Start ---

function restore(data) {
  if (data.ui && typeof data.ui === 'object') {
    const { theme, graph, snap, grid, varyAmount, writeFirst, autoWrite, autoPlace, wroteTo, scope, selected, loadedLines, tool, settings, panel, tools, playhead: line, makers } = data.ui;
    const there = new Set((Array.isArray(data.session?.lanes) ? data.session.lanes : []).map((l) => l?.id));
    const wasSelected = Array.isArray(selected) && selected.length > 1 && selected.every((id) => there.has(id));
    if (wasSelected) { [selectedId] = selected; selectedIds = new Set(selected); }
    ui = {
      // Without the lanes that were selected, Generate starts with all of them.
      scope: wasSelected && scope === 'selected' ? scope : DEFAULT_UI.scope,
      theme: ['auto', 'light', 'dark'].includes(theme) ? theme : DEFAULT_UI.theme,
      graph: ['fit', 'compact', 'small', 'medium', 'large'].includes(graph) ? graph : DEFAULT_UI.graph,
      snap: snap !== false,
      grid: gridIndex(Number(grid)) >= 0 ? Number(grid) : DEFAULT_UI.grid,
      varyAmount: varyAmount >= 0.05 && varyAmount <= 1 ? varyAmount : DEFAULT_UI.varyAmount,
      writeFirst: writeFirst === true,
      autoWrite: autoWrite === true,
      autoPlace: String(autoPlace ?? ''),
      wroteTo: ['session', 'arrangement'].includes(wroteTo?.kind) ? wroteTo : null,
      // Live gives out its ids again after a restart, so what they meant before is not trusted.
      own: null,
      loadedLines: Number.isInteger(loadedLines) ? loadedLines : null,
      tool: TOOLS.some((t) => t.id === tool) ? tool : DEFAULT_UI.tool,
      settings: typeof settings === 'boolean' ? settings : DEFAULT_UI.settings,
      panel: ['lanes', 'generate', 'edit', 'none'].includes(panel) ? panel : DEFAULT_UI.panel,
      tools: tools !== false,
      playhead: line !== false,
      makers: makers === 'shapes' ? makers : DEFAULT_UI.makers,
      lastScene: Number.isInteger(data.ui.lastScene) && data.ui.lastScene >= 0 ? data.ui.lastScene : 0,
    };
  }
  const read = (Array.isArray(data.presets) ? data.presets : []).map((raw) => ({ raw, preset: parsePreset(raw).preset }));
  presets = read.map((p) => p.preset).filter(Boolean);
  shapes = read.map((p) => parseShape(p.raw)).filter(Boolean);
  unreadPresets = read.filter((p) => !p.preset && !parseShape(p.raw)).map((p) => p.raw);
  savedSessions = (Array.isArray(data.sessions) ? data.sessions : []).filter((s) => s && typeof s.name === 'string' && s.session);
  if (!data.session) return newSession();
  const { session: loaded, problems } = parse(data.session);
  if (problems.length) {
    // The next save would replace the session, so the original is kept beside it.
    const name = `${data.session.name || 'Untitled'} (original, partly unreadable)`;
    savedSessions = [{ name, saved: new Date().toISOString(), session: data.session }, ...savedSessions.filter((s) => s.name !== name)];
    say(`${problems.join(' ')} The original is kept under Session > Open.`, true);
  }
  return loaded ?? newSession();
}

/** The demo opens with lanes on several tracks, so that there is something to try at once. */
async function addExample() {
  const { lanes, destination, lengthBeats } = await exampleTargets(link);
  const empty = resize(newSession({ ...details, destination }), lengthBeats);
  const filled = lanes.reduce((s, { target, recipe }) => addTarget(s, target, recipe), empty);
  openSession(filled, 'Example lanes');
}

async function start() {
  // On a phone or in a low window the settings would push the lanes off the screen, so they start closed.
  if (matchMedia('(max-width: 600px), (max-height: 850px)').matches) { DEFAULT_UI.settings = false; ui = { ...DEFAULT_UI }; }
  applyLook();
  transport = await connectTransport(events.add);
  ({ link, store } = transport);
  const firstVisit = !store.get().session;
  const first = restore(store.get());
  details = { name: first.name, destination: first.destination, meter: first.meter, tempo: first.tempo };
  Object.assign(lastPlace, first.destination.kind === 'session' ? { scene: first.destination.scene } : { scene: ui.lastScene ?? 0, startBeat: first.destination.startBeat });
  const steps = transport.demo ? [] : await stepsWithoutPage(store.revision());
  const earlier = steps.map((step) => parse(step.session).session).filter(Boolean);
  if (earlier.length && earlier.length === steps.length) {
    history = createHistory(earlier[0]);
    [...earlier.slice(1), first].forEach((s, i) => history.push(s, { label: steps[i].label }));
  } else history = createHistory(first);
  session = current();
  const last = unpackWrite(store.get().ui?.lastWrite, session.lanes);
  if (last) ({ written, report: lastWrite } = last);
  applyLook();
  store.whenSaved((problem) => {
    if (problem === saveProblem) return;
    saveProblem = problem;
    renderConnection();
  });
  if (transport.demo) {
    demoPanel = createDemoPanel({ sim: transport.sim });
    document.querySelector('.page').append(demoPanel.el);
    $('show-demo').hidden = false;
    $('show-demo').addEventListener('click', () => showDemo(demoPanel.el.hidden));
    showDemo(false);
  } else updates = createUpdates({ button: $('update'), flush: () => store.flush(), isBusy: () => busy });
  buildTools();
  connectControls();
  laneChoice = createLineChoice((line) => (lineLane ? chooseLine(line) : addClicked(line).catch(sayError)));
  $('line-choice').prepend(laneChoice.el);
  connectPlayhead();
  render();
  renderConnection();
  await checkConnection();
  await lookForMore();
  watchSelected({
    link,
    canAsk: () => (isFollowing || !current().lanes.length) && Boolean(status?.live) && !busy && !looking && !document.hidden && $('map-mode').getAttribute('aria-pressed') !== 'true',
    onChange: followClick,
  });
  if (!current().lanes.length && savedSessions.some((s) => s.kept)) say('Lanes that you did not save are under Session > Open.', true);
  if (!transport.demo) listenToDevice({ run: runFromDevice, flush: () => store.flush(), onSaved: loadIfChanged, onAdding: (on) => mapMode.setDevice(on) });
  if (transport.demo && firstVisit) await addExample().catch(sayError);
  scheduleCheck();
}

// Without an error object it is the browser's own notice that a size changed twice, which harms nothing.
addEventListener('error', (event) => { if (event.error) events.add('Error', event.error.stack ?? event.error); });
addEventListener('unhandledrejection', (event) => events.add('Error', event.reason?.stack ?? event.reason));
start().catch((error) => {
  console.error(error);
  events.add('Error', error?.stack ?? error);
  $('notice').hidden = false;
  setText($('notice'), `Curve could not start. Press ${COMMAND}+R to try again. If this stays, download Curve again.`);
  $('notice').append(reportButton());
});
