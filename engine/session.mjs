// Sessions: a set of lanes, saving and loading them, and finding their targets again after Live restarts.
import { cleanSong } from './song-memory.mjs';
import { rng } from './random.mjs';
import { METHODS, SHAPES, defaultRecipe } from './generators.mjs';
import { validate } from './curve.mjs';
import { removeBrokenLinks } from './links.mjs';
import { lengthenLoop, withoutUnusedLoop } from './loops.mjs';
import {
  MAX_POINTS, clamp, makeLane, normaliseRanges, reroll, resizeLane, stepCount, tidyPoints, vary,
} from './lanes.mjs';

const MAX_LANES = 500;
const MAX_TEXT = 50_000_000;
/** More points than a lane may have, up to this many, are thinned out when a file is opened. */
const MAX_LOADED_POINTS = 20000;
const MIN_BEATS = 0.25;
export const MAX_BEATS = 16384;

/** @param {{name?:string, lengthBeats?:number, meter?:{num:number,den:number}, tempo?:number, destination?:object}} [options] */
export function newSession(options = {}) {
  return {
    version: 1,
    name: options.name ?? 'Untitled',
    lengthBeats: options.lengthBeats ?? 64,
    meter: { ...(options.meter ?? { num: 4, den: 4 }) },
    tempo: options.tempo ?? 120,
    lanes: [],
    destination: { ...(options.destination ?? { kind: 'session', scene: 0 }) },
  };
}

/**
 * True when two targets from the open Live Set are the same parameter. Their `key` is a position, which can mean
 * another parameter after tracks or devices move, so it is only used when there are no ids to compare.
 */
export function sameParameter(a, b) {
  const [isIdA, isIdB] = [a, b].map((target) => /^\d+$/.test(target.writeTarget ?? ''));
  if (isIdA && isIdB) return a.writeTarget === b.writeTarget;
  if (isIdA !== isIdB && a.writeTarget && b.writeTarget) return false;
  if (a.trackId && b.trackId && a.writeTarget && b.writeTarget) {
    if (a.returnId && b.returnId && a.returnId !== b.returnId) return false;
    return a.trackId === b.trackId && a.writeTarget === b.writeTarget;
  }
  return a.key === b.key;
}

/** Adds a lane for a parameter. A parameter that already has a lane is not added again. */
export function addTarget(session, target, recipeOverrides = {}) {
  if (session.lanes.some((lane) => sameParameter(lane.target, target))) return session;
  return { ...session, lanes: [...session.lanes, makeLane(target, session, recipeOverrides)] };
}

export function removeLane(session, laneId) {
  return { ...session, lanes: session.lanes.filter((lane) => lane.id !== laneId) };
}

/** Puts a changed lane back into the session, matched by id. */
export function replaceLane(session, lane) {
  return { ...session, lanes: session.lanes.map((old) => (old.id === lane.id ? lane : old)) };
}

/** The movement that lanes made with “Together”, “Glide loop” or “Waves” share when they are generated with one seed. */
export const movementFor = (masterSeed) => rng(masterSeed).fork('movement').int(0, 999999);
const seedForLane = (masterSeed, lane) => rng(masterSeed).fork(lane.id).int(0, 999999);

/** Rerolls every lane that is on and unlocked. The same master seed gives the same result. */
export function rerollAll(session, masterSeed) {
  const movement = movementFor(masterSeed);
  const lanes = session.lanes.map((lane) => (lane.on ? reroll(lane, session, seedForLane(masterSeed, lane), { movement }) : lane));
  return { ...session, lanes };
}

/** Varies every lane that is on and unlocked. */
export function varyAll(session, { amount = 0.3, seed = 0 } = {}) {
  const lanes = session.lanes.map((lane) =>
    (lane.on ? vary(lane, session, { amount, seed: seedForLane(seed, lane) }) : lane));
  return { ...session, lanes };
}

/** Changes the length. What was already there stays; a longer session gets more after it. */
export function resize(session, lengthBeats) {
  const wanted = Number(lengthBeats);
  if (!Number.isFinite(wanted)) return session;
  const length = clamp(wanted, MIN_BEATS, MAX_BEATS);
  if (length === session.lengthBeats) return session;
  return { ...session, lengthBeats: length, lanes: session.lanes.map((lane) => lengthenLoop(lane, session, length) ?? resizeLane(lane, session, length)) };
}

// --- Saving and loading ---

/** @returns {string} JSON text that `parse` reads back unchanged */
export const serialise = (session) => JSON.stringify(session);

/**
 * Reads saved JSON that may come from anyone. Only known fields are copied, so nothing else in the file is used.
 * @param {string|object} input
 * @returns {{session:object|null, problems:string[]}} session is null if the file cannot be used at all
 */
export function parse(input) {
  const { value, problem } = readJson(input);
  if (problem) return { session: null, problems: [problem] };
  const version = own(value, 'version');
  if (version !== 1) {
    const reason = Number.isFinite(version) && version > 1
      ? 'This file was saved by a newer version of Curve. Update Curve, then open it again.'
      : 'This is not a Curve session file.';
    return { session: null, problems: [reason] };
  }
  const rawLanes = own(value, 'lanes');
  if (!Array.isArray(rawLanes)) return { session: null, problems: ['This Curve file has no list of lanes, so it cannot be opened.'] };

  const problems = [];
  const lengthBeats = number(own(value, 'lengthBeats'), MIN_BEATS, MAX_BEATS, 64);
  if (lengthBeats !== own(value, 'lengthBeats')) problems.push(`The length in the file was not usable. It is now ${lengthBeats} beats.`);
  const session = {
    version: 1,
    name: text(own(value, 'name')) || 'Untitled',
    lengthBeats,
    meter: cleanMeter(own(value, 'meter')),
    tempo: number(own(value, 'tempo'), 20, 999, 120),
    lanes: [],
    destination: cleanDestination(own(value, 'destination')),
  };
  const song = cleanSong(own(value, 'song'), lengthBeats, cleanPoints);
  if (song) session.song = song;
  if (rawLanes.length > MAX_LANES) problems.push(`The file has ${rawLanes.length} lanes. Only the first ${MAX_LANES} were opened.`);
  const used = new Set();
  const renamed = new Set();
  rawLanes.slice(0, MAX_LANES).forEach((raw, i) => {
    const { lane, reason } = cleanLane(raw, lengthBeats);
    if (!lane) {
      problems.push(`Lane ${i + 1} was left out: ${reason}`);
      return;
    }
    if (!isSafeId(lane.id) || used.has(lane.id)) { lane.id = freeId(used, rawLanes); renamed.add(lane.id); }
    used.add(lane.id);
    session.lanes.push(withoutUnusedLoop(lane, session));
  });
  // An id that was given out here must not be taken for the one a link in the file means.
  session.lanes = session.lanes.map((lane) => (renamed.has(lane.follow?.laneId) ? { ...lane, follow: { ...lane.follow, laneId: '' } } : lane));
  const linked = removeBrokenLinks(session.lanes);
  session.lanes = linked.lanes;
  for (const id of linked.stopped) {
    problems.push(`${session.lanes.find((lane) => lane.id === id).target.paramName} no longer follows another lane, because that lane is missing or follows it back. Its line stays.`);
  }
  return { session, problems };
}

/** Parses text, or accepts an object already parsed. */
export function readJson(input) {
  let value = input;
  if (typeof input === 'string') {
    if (input.length > MAX_TEXT) return { problem: 'This file is too large to be a Curve file.' };
    try {
      value = JSON.parse(input);
    } catch {
      return { problem: 'This file is damaged or is not a Curve file, so it could not be read.' };
    }
  }
  return isObject(value) ? { value } : { problem: 'This is not a Curve file.' };
}

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
/** Reads a field only if the object itself has it, never one inherited from a prototype. */
export const own = (object, key) => (isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined);
const number = (x, lo, hi, fallback) => (typeof x === 'number' && Number.isFinite(x) ? clamp(x, lo, hi) : fallback);
const whole = (x, lo, hi, fallback) => Math.round(number(x, lo, hi, fallback));
/** One line of plain text without control characters. */
export const text = (x, max = 200) =>
  (typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, max) : '');
const isSafeId = (id) => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(id) && !(id in Object.prototype);

function freeId(used, rawLanes) {
  const taken = new Set([...used, ...rawLanes.map((raw) => own(raw, 'id'))]);
  let n = 1;
  while (taken.has(`lane-${n}`)) n++;
  return `lane-${n}`;
}

function cleanMeter(raw) {
  const den = own(raw, 'den');
  return { num: whole(own(raw, 'num'), 1, 99, 4), den: [1, 2, 4, 8, 16].includes(den) ? den : 4 };
}

function cleanDestination(raw) {
  if (own(raw, 'kind') === 'arrangement') {
    return { kind: 'arrangement', startBeat: number(own(raw, 'startBeat'), 0, 1e6, 0) };
  }
  return { kind: 'session', scene: whole(own(raw, 'scene'), 0, 9999, 0) };
}

function cleanLane(raw, lengthBeats) {
  if (!isObject(raw)) return { reason: 'it is not a lane.' };
  const target = cleanTarget(own(raw, 'target'));
  if (!target) return { reason: 'it does not say which parameter it belongs to.' };
  const recipe = cleanRecipe(own(raw, 'recipe'), stepCount(target));
  if (!recipe) return { reason: `the settings for ${target.paramName} are missing or use an unknown method.` };
  const points = cleanPoints(own(raw, 'points'), lengthBeats, target);
  if (!points) return { reason: `the points for ${target.paramName} are damaged.` };
  const ranges = own(raw, 'lockedRanges');
  const lane = {
    id: own(raw, 'id'),
    target,
    recipe,
    points,
    on: own(raw, 'on') !== false,
    locked: own(raw, 'locked') === true,
    lockedRanges: normaliseRanges(
      (Array.isArray(ranges) ? ranges.slice(0, 10000) : [])
        .map((r) => ({ start: own(r, 'start'), end: own(r, 'end') }))
        .filter((r) => typeof r.start === 'number' && typeof r.end === 'number'),
      lengthBeats,
    ),
    tolerance: number(own(raw, 'tolerance'), 0.0005, 0.2, 0.01),
  };
  const follow = cleanFollow(own(raw, 'follow'));
  const loaded = cleanLoaded(own(raw, 'loaded'));
  return { lane: { ...lane, ...(follow && { follow }), ...(loaded && { loaded }) } };
}

/** Where a line was loaded from, or null. `startBeat` is null for a line from a Session clip. */
function cleanLoaded(raw) {
  if (!isObject(raw)) return null;
  const [key, startBeat, lengthBeats, at] = ['key', 'startBeat', 'lengthBeats', 'at'].map((name) => own(raw, name));
  const heights = own(raw, 'heights');
  const isUsable = typeof key === 'string' && [startBeat ?? 0, lengthBeats, at].every((n) => Number.isFinite(n) && n >= 0) && lengthBeats > 0
    && Array.isArray(heights) && heights.length === 64 && heights.every(Number.isFinite);
  return isUsable ? { key, startBeat: startBeat ?? null, clipName: text(own(raw, 'clipName')) || '', lengthBeats, at, heights: [...heights] } : null;
}

/** The link to another lane, or null. Whether that lane exists is checked when all lanes are read. */
function cleanFollow(raw) {
  if (!isObject(raw)) return null;
  const laneId = own(raw, 'laneId');
  return { laneId: typeof laneId === 'string' ? laneId : '', opposite: own(raw, 'opposite') === true, amount: number(own(raw, 'amount'), 0, 1, 1) };
}

const isLiveId = (x) => typeof x === 'string' && /^\d{1,20}$/.test(x);
const PATH = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,99}$/;

function cleanTarget(raw) {
  const path = (key) => (typeof own(raw, key) === 'string' && PATH.test(own(raw, key)) ? own(raw, key) : null);
  const min = own(raw, 'min');
  const max = own(raw, 'max');
  const paramName = text(own(raw, 'paramName'));
  const usable = path('key') && path('trackPath') && paramName && Number.isFinite(min) && Number.isFinite(max) && min < max;
  if (!usable) return null;
  const items = own(raw, 'valueItems');
  const index = own(raw, 'paramIndex');
  return {
    key: path('key'),
    trackPath: path('trackPath'),
    ...(isLiveId(own(raw, 'trackId')) && { trackId: own(raw, 'trackId') }),
    trackName: text(own(raw, 'trackName')),
    devicePath: path('devicePath'),
    deviceName: typeof own(raw, 'deviceName') === 'string' ? text(own(raw, 'deviceName')) : null,
    paramName,
    paramIndex: Number.isInteger(index) && index >= 0 ? index : null,
    writeTarget: path('writeTarget'),
    min,
    max,
    quantized: own(raw, 'quantized') === true,
    valueItems: Array.isArray(items) && items.length <= 10000 ? items.map((item) => text(item)) : null,
    value: number(own(raw, 'value'), min, max, min),
    ...(isLiveId(own(raw, 'returnId')) && { returnId: own(raw, 'returnId') }),
  };
}

const NUMBER_FIELDS = {
  lo: [0, 1], hi: [0, 1], density: [0, 1], smooth: [0, 1], grid: [1 / 32, 64], swing: [0, 1], chance: [0, 1],
  bias: [-1, 1], repeatBeats: [0, MAX_BEATS], cycles: [0.01, MAX_BEATS], phase: [0, 1], bendAmount: [-1, 1], jitter: [0, 1], repeats: [0, 1],
};

/** A recipe with every value in its allowed range; null if there is none or its method is unknown. */
export function cleanRecipe(raw, steps = 0) {
  const method = own(raw, 'method');
  if (!METHODS.some((m) => m.id === method) && method !== 'drawn') return null;
  const base = defaultRecipe({});
  const recipe = { ...base, method, seed: whole(own(raw, 'seed'), 0, 999999, base.seed) };
  for (const [field, [lo, hi]] of Object.entries(NUMBER_FIELDS)) {
    recipe[field] = number(own(raw, field), lo, hi, base[field]);
  }
  recipe.movement = whole(own(raw, 'movement'), 0, 999999, base.movement);
  recipe.part = whole(own(raw, 'part'), 0, 9999, base.part);
  if (recipe.lo > recipe.hi) [recipe.lo, recipe.hi] = [recipe.hi, recipe.lo];
  if (SHAPES.some((s) => s.id === own(raw, 'shape'))) recipe.shape = own(raw, 'shape');
  recipe.weights = cleanWeights(own(raw, 'weights'), steps);
  return recipe;
}

/** Weights are only usable with one number per value and at least one above 0. */
function cleanWeights(raw, steps) {
  if (!Array.isArray(raw) || !steps || raw.length !== steps + 1) return null;
  const weights = raw.map((w) => number(w, 0, 1e6, 0));
  return weights.some((w) => w > 0) ? weights : null;
}

/**
 * Points that follow all the rules, or null if they are damaged. Only values slightly out of place are corrected.
 * A list that is only too long is thinned out, so that the lane is not lost.
 */
export function cleanPoints(raw, lengthBeats, target = null) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_LOADED_POINTS) return null;
  const points = raw.map((p) => {
    const join = own(p, 'join');
    const v = own(p, 'v');
    const point = { t: own(p, 't'), v: typeof v === 'number' ? clamp(v, 0, 1) : NaN, join };
    if (join === 'bend') point.bend = own(p, 'bend');
    return point;
  });
  if (validate(points, lengthBeats, MAX_LOADED_POINTS).length) return null;
  points[points.length - 1].t = lengthBeats;
  if (points.length > MAX_POINTS || target?.quantized) return tidyPoints(points, lengthBeats, target ? stepCount(target) : 0);
  return points;
}

// --- Finding targets again ---

/**
 * What has to be read from Live before `rematch`: the devices and tracks whose names match the lanes.
 * @param {object} session
 * @param {{tracks:object[]}} set result of `readSet()`
 * @returns {{devicePaths:string[], mixerTrackPaths:string[]}} read these with `targets()` and `mixerTargets()`
 */
export function rematchCandidates(session, set) {
  const devicePaths = new Set();
  const mixerTrackPaths = new Set();
  for (const { target } of session.lanes) {
    const isWanted = (t) => t.name === target.trackName || (t.id !== undefined && t.id === target.trackId);
    for (const track of (set?.tracks ?? []).filter(isWanted)) {
      if (target.deviceName === null) mixerTrackPaths.add(track.path);
      else (track.devices ?? []).filter((d) => d.name === target.deviceName).forEach((d) => devicePaths.add(d.path));
    }
  }
  return { devicePaths: [...devicePaths], mixerTrackPaths: [...mixerTrackPaths] };
}

/**
 * Connects lanes to the open Live Set by track, device and parameter name. A lane that cannot be matched with
 * certainty keeps its points, but its `writeTarget` becomes null so that it cannot be written to the wrong place.
 * @param {object} session
 * @param {object[]|{targets:object[]}} liveSet the targets found in Live
 * @returns {{session:object, problems:{laneId:string, reason:'missing'|'ambiguous'|'changed', message:string, candidates:object[]}[]}}
 */
export function rematch(session, liveSet) {
  const targets = Array.isArray(liveSet) ? liveSet : (liveSet?.targets ?? []);
  const problems = [];
  const lanes = session.lanes.map((lane) => {
    const found = findMatches(lane.target, targets);
    const renamed = findRenamed(lane.target, targets);
    const isUnsure = found.length === 1 && (isNumberedNameMoved(lane.target, found[0]) || isOtherReturn(lane.target, found[0]));
    if (renamed.length || isUnsure) {
      problems.push({ laneId: lane.id, reason: 'ambiguous', message: movedMessage(lane.target), candidates: [...found, ...renamed] });
      return { ...lane, target: { ...lane.target, writeTarget: null } };
    }
    if (found.length === 1) {
      const { lane: updated, message } = connect(lane, found[0]);
      if (message) problems.push({ laneId: lane.id, reason: 'changed', message, candidates: [] });
      return updated;
    }
    problems.push({
      laneId: lane.id,
      reason: found.length ? 'ambiguous' : 'missing',
      message: found.length ? ambiguousMessage(lane.target, found) : missingMessage(lane.target),
      candidates: found,
    });
    return { ...lane, target: { ...lane.target, writeTarget: null } };
  });
  return refuseShared(session, { ...session, lanes }, problems);
}

/**
 * Lanes for different parameters that now match one and the same, for example because one of two devices with
 * the same name was deleted. It is not known whose parameter is left, so none of them stays connected.
 */
function refuseShared(before, after, problems) {
  const shared = new Set();
  after.lanes.forEach((a, i) => after.lanes.slice(i + 1).forEach((b, k) => {
    const [oldA, oldB] = [before.lanes[i].target, before.lanes[i + 1 + k].target];
    if (a.target.writeTarget && b.target.writeTarget && a.target.key === b.target.key && !sameParameter(oldA, oldB)) {
      shared.add(a.id).add(b.id);
    }
  }));
  if (!shared.size) return { session: after, problems };
  const lanes = after.lanes.map((lane, i) => (shared.has(lane.id)
    ? { ...before.lanes[i], target: { ...before.lanes[i].target, writeTarget: null } } : lane));
  const refused = after.lanes.filter((lane) => shared.has(lane.id)).map(({ id, target }) => ({
    laneId: id, reason: 'ambiguous', candidates: [target],
    message: `${place(target)} matches more than one lane, but there is only one in this Live Set now. Choose the parameter for each of these lanes.`,
  }));
  return { session: { ...after, lanes }, problems: [...problems.filter(({ laneId }) => !shared.has(laneId)), ...refused] };
}

/** Connects a lane to a parameter the user picked. Its points and recipe stay. */
export function retarget(session, laneId, target) {
  const lane = session.lanes.find((l) => l.id === laneId);
  return lane ? replaceLane(session, connect(lane, target).lane) : session;
}

function findMatches(wanted, targets) {
  const named = targets.filter((t) =>
    t.trackName === wanted.trackName && (t.deviceName ?? null) === wanted.deviceName && t.paramName === wanted.paramName
    // A rack chain has its own volume, pan and sends, named like those of the track.
    && isTrackMixer(t) === isTrackMixer(wanted));
  const unique = [...new Map(named.map((t) => [t.key, t])).values()];
  // One device can have two parameters with the same name. Their position tells them apart.
  const oneDevice = wanted.paramIndex !== null && new Set(unique.map((t) => t.devicePath)).size === 1;
  const samePosition = unique.filter((t) => t.paramIndex === wanted.paramIndex);
  return unique.length > 1 && oneDevice && samePosition.length === 1 ? samePosition : unique;
}

/** Live renumbers names such as "1-MIDI" when tracks move, so the name can come to mean another track. */
const isNumbered = (target) => /^\d+-/.test(target.trackName);
const isNumberedNameMoved = (wanted, found) => isNumbered(wanted) && wanted.trackPath !== found.trackPath;

/** Live letters return tracks by position, so "Send A-Reverb" can be another return track after one is deleted. */
const isOtherReturn = (wanted, found) => Boolean(wanted.trackId && wanted.trackId === found.trackId
  && wanted.returnId && found.returnId && wanted.returnId !== found.returnId);

/** The same parameter on the track the lane came from, when that track has another name now. */
function findRenamed(wanted, targets) {
  if (!wanted.trackId) return [];
  const moved = targets.filter((t) => t.trackId === wanted.trackId && t.trackName !== wanted.trackName);
  return findMatches(wanted, moved.map((t) => ({ ...t, trackName: wanted.trackName })))
    .map(({ key }) => moved.find((t) => t.key === key));
}

function movedMessage(target) {
  return `Tracks were moved, renamed or deleted in Live, so ${place(target)} may now mean another parameter. Choose the parameter for this lane.`;
}

const isTrackMixer = (target) => target.key.split('/').length === 2 && target.devicePath === null;

const place = (target) => [target.trackName, target.deviceName, target.paramName].filter(Boolean).join(' > ');

function missingMessage(target) {
  return `${place(target)} was not found in this Live Set. It may have been renamed or removed. Choose a parameter for this lane, or rename it in Live to match.`;
}

function ambiguousMessage(target, found) {
  return `${place(target)} matches ${found.length} places in this Live Set (${found.map((t) => t.key).join(', ')}). Choose the right one for this lane.`;
}

/** Takes over everything Live says about the parameter. Stepped values keep their raw number. */
function connect(lane, found) {
  const { target: before } = lane;
  const target = { ...found };
  const sameSteps = before.quantized === target.quantized
    && (!target.quantized || (before.min === target.min && before.max === target.max));
  if (sameSteps) return { lane: { ...lane, target }, message: null };

  const toNew = (v) => {
    if (!before.quantized || !target.quantized) return v;
    return clamp((before.min + v * (before.max - before.min) - target.min) / (target.max - target.min), 0, 1);
  };
  const moved = lane.points.map((p) => ({ ...p, v: toNew(p.v) }));
  const points = tidyPoints(moved, lane.points.at(-1).t, stepCount(target), lane.recipe.grid);
  const message = `${place(target)} now has different values in Live. The lane was adjusted. Check it before writing.`;
  return { lane: { ...lane, target, points, recipe: { ...lane.recipe, weights: null } }, message };
}
