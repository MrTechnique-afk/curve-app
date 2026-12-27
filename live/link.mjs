// Everything Curve asks of Live, by way of its control surface there (remote-script/Curve).
// Writes are never repeated after a missing answer, because the first one may have worked.
import { LinkError, MAX_TIMEOUT_MS, SCRIPT_VERSION, httpError, linkError } from './api.mjs';
import { clipAutomation, sceneAutomation, sessionClips } from './existing.mjs';
import { clipNotes } from './notes.mjs';
import { createPositionReader } from './position.mjs';
import { createPlaceReader } from './preview.mjs';
import { SAME_BEAT, envelopesText, makePlan, positionText } from './plan.mjs';
import { PATH, createReader, ids, idOf, keyFromLivePath, prop } from './read.mjs';
import { changedClips as originalsIn, createKeeper, keepOriginals, putBack } from './originals.mjs';
import { parseNotation } from '../engine/notation.mjs';
import { arrangedSound, audioTracks, clipSound } from './sound.mjs';
import { plainReason, readEnvelopeAnswer } from './report.mjs';

export { LinkError, checkCall, createHttpCall, createSoundReader } from './api.mjs';
export { createKeeper, createRemoteKeeper } from './originals.mjs';

/**
 * @typedef {{key:string, trackPath:string, trackId?:string, trackName:string, devicePath:string|null, deviceName:string|null,
 *   paramName:string, paramIndex:number|null, writeTarget:string, min:number, max:number, quantized:boolean,
 *   valueItems:string[]|null, value:number, returnId?:string}} Target `returnId`: the return track that a send goes to
 * @typedef {{ok:boolean, writes:{laneIds:string[], where:string, ok:boolean, message:string}[],
 *   undoSteps:number, clipIds?:string[], madeIds?:string[], changedClips?:ChangedClip[], places?:Place[], unsure?:boolean,
 *   warnings:string[], stopped?:boolean}} Report `clips`: {id, was, startBeat, endBeat, laneIds} for each clip in the order of the steps, `was` being its id before; `clipIds`: clips that are there after the write; `madeIds`: every clip made on the way;
 *   `stopped`: an answer from Live stayed away, so nothing more was sent
 * @typedef {{key:string, before:string, after:string}} Place what a track, a control or the list of scenes looked like around the write
 * @typedef {{path:string, before:string|null, after:string|null}} ChangedClip the automation of a Session clip that was there already
 * @typedef {(tool:string, args:object, options:{timeoutMs:number}) =>
 *   Promise<{result:any, isError:boolean, warnings?:string[]}>} Call
 */

const READ_TIMEOUT_MS = 30000;
const OLDEST_LIVE = [12, 4];
/** Errors after which it is unknown whether Live made the change. */
const UNCERTAIN = new Set(['timeout', 'connection', 'curve-offline', 'server']);
const CLIP_SPAN = { startBeat: prop('start_time'), endBeat: prop('end_time') };
const METER = { num: prop('signature_numerator'), den: prop('signature_denominator') };

/**
 * @param {Call} call
 * @param {{readSoundFile?:(clipId:string) => Promise<ArrayBuffer>, keeper?:import('./originals.mjs').Keeper}} [options]
 *   keeper: where what clips had before the first write is kept;
 *   letGo: ends what Preview does to the knobs for a moment, because Live says that a knob it holds cannot be automated
 */
export function createLink(call, { readSoundFile = async () => { throw new LinkError('sound', 'Curve cannot read sound files here.'); }, keeper = createKeeper(), letGo = async () => {} } = {}) {
  const run = createRunner(call);
  const read = createReader(async (tool, args) => (await run(tool, args)).result);
  /** For questions that the page repeats all the time, which must not keep Curve from closing. */
  const watch = createReader(async (tool, args) => (await run(tool, args, READ_TIMEOUT_MS, { repeated: true })).result);
  /** How many steps of each report were undone already, so that trying again does not undo more than the write. */
  const undone = new WeakMap();
  const position = createPositionReader();
  const places = createPlaceReader();

  const link = {
    status: () => status(run),
    readSet: () => readSet(read),
    targets: (where) => targets(read, where),
    mixerTargets: (trackPath) => mixerTargets(read, trackPath),
    selectedTarget: () => selectedTarget(read),
    selectedId: () => selectedId(read),
    targetById: (id) => targetById(read, id),
    selectedClip: () => selectedClip(read),
    valueTexts: (target, part) => valueTexts(read, target, part),
    loopRange: () => loopRange(read),
    locators: () => locators(read),
    position: (session) => position(watch, session),
    /** For Preview: which clips of the scene play, and where in them Live is. */
    places: (session) => places(watch, session),
    /** For Preview: `{id, path, problem}` for each lane that is on, by its id. `path` is Live's own. */
    controls: (session) => controls(read, session),
    sessionClips: () => sessionClips(read),
    automatedClips: async () => (await sessionClips(read)).filter((clip) => clip.automated),
    midiClips: async () => (await sessionClips(read)).filter((clip) => clip.midi),
    clipAutomation: async (path) => clipAutomation(path, { run, clip: await sessionClip(read, path), targetOf: (id) => targetById(read, id) }),
    sceneIds: async () => (await watch.song({ scenes: ids('scenes') })).scenes,
    sceneAutomation: (scene) => sceneAutomation(read, scene, (path) => link.clipAutomation(path)),
    clipFor: (trackPath, scene, options) => clipFor(read, trackPath, scene, options),
    clipNotes: async (path) => clipNotes(path, { run, clip: await sessionClip(read, path) }),
    audioClips: async () => (await sessionClips(read)).filter((clip) => !clip.midi),
    audioTracks: (range) => audioTracks(read, range),
    clipSound: async (path) => clipSound(read, await sessionClip(read, path)),
    arrangedSound: (trackPath, range) => arrangedSound(read, trackPath, range),
    soundFile: readSoundFile,
    // `scenesToCome`: scenes that writes planned earlier will have added by the time this one starts.
    plan: async (session, { scenesToCome = 0 } = {}) => {
      await letGo();
      const live = await readLiveState(read, session);
      return makePlan(session, { ...live, sceneCount: live.sceneCount + scenesToCome });
    },
    write: async (plan, options = {}) => {
      if (plan.needsConfirm.length && !options.confirm) {
        throw new LinkError('needs-confirm', `Nothing was written. ${plan.needsConfirm.join(' ')} Confirm this first, or change the range.`);
      }
      await letGo();
      const now = await status(run);
      refuseIfNotReady(now);
      const clipIds = async () => new Set((await sessionClips(read)).map(({ id }) => id));
      const report = await createWriter(run, read, plan, { ...options, keeper, start: now.start, clipIds, readClip: (path) => link.clipAutomation(path) }).write();
      return { ...report, start: now.start };
    },
    undo: async (report) => {
      if (report?.start && isOther(report.start, (await status(run)).start)) {
        throw new LinkError('changed', 'Live or the Set was opened again after this write, so Live has nothing to undo from it. For Session clips, use “Put clips back as before Curve” in the History menu.');
      }
      const result = await undo(run, read, report, undone);
      // After undoing putBack(), the clips can be put back again.
      if (report.originals) await keeper.set(report.originals.map((one) => ({ ...one, isBack: false })));
      return result;
    },
    changedClips: async () => {
      const { start } = await status(run);
      return (await originalsIn(keeper, await sessionClips(read), link.clipAutomation, start)).map((entry) => ({ ...entry, start }));
    },
    /** `chosen` can be from before Live was opened again, or before clips were moved, so the clips are read again first. */
    putBack: async (chosen) => {
      const { start } = await status(run);
      const now = await link.changedClips();
      const clips = await sessionClips(read);
      const isSame = (one) => ({ clip }) => (isOther(one.start, start) ? clip.trackPath === one.clip.trackPath && clip.scene === one.clip.scene && clip.name === one.clip.name : clip.id === one.clip.id);
      const fresh = chosen.map((one) => now.find(isSame(one)) ?? null);
      const lost = chosen.filter((one, i) => !fresh[i]);
      // A clip that is there and not among the changed ones has its automation from before already.
      const isBack = (one) => !isOther(one.start, start) && clips.some(({ id }) => id === one.clip.id);
      const result = await putBack(link, keeper, fresh.filter(Boolean));
      return {
        done: result.done + lost.filter(isBack).length,
        problems: [...result.problems, ...lost.filter((one) => !isBack(one)).map(({ clip }) => `${clip.trackName}, scene ${clip.scene + 1}: this clip is not in Live any more as it was when the list was opened. Nothing was changed there. Open the list again.`)],
        report: { ...result.report, start },
      };
    },
    /** @returns {Promise<Set<string>>} those of these clips that Live still has */
    clipsInLive: async (clipIds) => {
      const found = await read.many(clipIds, { name: prop('name') });
      return new Set(clipIds.filter((_, i) => found[i]));
    },
    isInLive: (report) => isInLive(run, read, report),
    reopened: (report) => reopened(run, report),
    play: (session) => play(run, read, session),
    stop: async () => { await run('ppal-playback', { action: 'stop' }); },
  };
  return link;
}

// --- Calls ---

/** Wraps `call` so that every failure is a LinkError. */
function createRunner(call) {
  return async (tool, args, timeoutMs = READ_TIMEOUT_MS, options = {}) => {
    let answer;
    try {
      answer = await call(tool, args, { timeoutMs, ...options });
    } catch (error) {
      if (error instanceof LinkError || error?.name === 'LinkError') throw error;
      throw callError(error);
    }
    if (answer?.errorCode || (answer?.error && answer.result === undefined)) throw httpError(answer.status ?? 500, answer);
    if (answer?.isError) {
      if (/did not answer in time|timed out/i.test(String(answer.result))) throw linkError('timeout');
      throw new LinkError('refused', plainReason(answer.result));
    }
    return { result: parsed(answer?.result), warnings: answer?.warnings ?? [] };
  };
}

/** Any other error a `call` may throw, for example from fetch. */
function callError(error) {
  if (error?.status > 0) return httpError(error.status, error.body);
  const text = `${error?.code} ${error?.cause?.code} ${error?.name} ${error?.message}`;
  if (/ECONNREFUSED/.test(text)) return linkError('offline');
  return linkError(/time[d ]?\s?out/i.test(text) ? 'timeout' : 'connection');
}

function parsed(result) {
  if (typeof result !== 'string') return result;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}

// --- Status ---

/** `start` is another text after each start of Live and in each Set. Ids from before mean nothing then. */
async function status(run) {
  let result;
  try {
    ({ result } = await run('ppal-connect', { versionCheck: true }));
  } catch (error) {
    return { ok: false, live: null, problems: [error.message] };
  }
  const live = String(result.abletonLiveVersion);
  const problems = [];
  if (result.scriptVersion !== SCRIPT_VERSION) problems.push(linkError('outdated').message);
  if (!isNewEnough(live)) problems.push(`This is Ableton Live ${live}. Writing automation needs Live 12.4 or later.`);
  return { ok: problems.length === 0, live, problems, start: String(result.start ?? '') };
}

function isNewEnough(version) {
  const [major, minor = 0] = version.split('.').map((part) => parseInt(part, 10));
  return major > OLDEST_LIVE[0] || (major === OLDEST_LIVE[0] && minor >= OLDEST_LIVE[1]);
}

function refuseIfNotReady({ ok, live, problems }) {
  if (!ok) throw new LinkError(live === null ? 'offline' : 'not-ready', `Nothing was written. ${problems.join(' ')}`);
}

// --- The Live Set ---

const TRACK = {
  name: prop('name'), midi: prop('has_midi_input'), foldable: prop('is_foldable'), frozen: prop('is_frozen'),
  sound: prop('has_audio_output'),
};

function trackKind(track) {
  if (Number(track.foldable) > 0) return 'group';
  return Number(track.midi) > 0 ? 'midi' : 'audio';
}

async function readSet(read) {
  const song = await read.song({
    tempo: prop('tempo'), ...METER,
    tracks: ids('tracks'), returns: ids('return_tracks'), main: ids('master_track'), scenes: ids('scenes'),
  });
  const tracks = await read.many(song.tracks, { ...TRACK, devices: ids('devices') });
  const named = await read.many([...song.returns, ...song.main, ...song.scenes], { name: prop('name') });
  const nameAt = (index) => String(named[index]?.name ?? '');
  const regular = tracks.map((track, i) => track && ({
    path: `t${i}`, id: track.id, name: String(track.name), kind: trackKind(track),
    automatable: trackKind(track) !== 'group' && Number(track.frozen) !== 1, devices: [],
  }));
  await addDevices(read, tracks, regular);
  const fixed = (path, name, kind) => ({ path, name, kind, automatable: false, devices: [] });
  const returns = song.returns.map((_, i) => fixed(`rt${i}`, nameAt(i), 'return'));
  const sceneOffset = song.returns.length + song.main.length;
  return {
    tempo: song.tempo,
    meter: { num: song.num, den: song.den },
    tracks: [...regular.filter(Boolean), ...returns, fixed('mt', nameAt(song.returns.length) || 'Main', 'main')],
    scenes: song.scenes.map((_, index) => ({ index, name: nameAt(sceneOffset + index) })),
  };
}

/** Fills in each track's devices, one level of racks after another, in the order Live shows them. */
async function addDevices(read, tracks, regular) {
  let level = tracks.flatMap((track, i) => (track && regular[i].kind !== 'group'
    ? track.devices.map((id, n) => ({ id, path: `t${i}/d${n}`, depth: 0, list: regular[i].devices })) : []));
  const roots = level;
  while (level.length) {
    const found = await read.devices(level.map((node) => node.id));
    level.forEach((node, i) => Object.assign(node, { device: found[i], children: [] }));
    const racks = level.filter((node) => node.device?.rack);
    const chains = (await rackChains(read, racks)).filter((chain) => chain.devices.length);
    level = chains.flatMap((chain) => chain.devices.map((id, n) => {
      const child = { id, path: `${chain.path}/d${n}`, depth: chain.rack.depth + 1 };
      chain.rack.children.push(child);
      return child;
    }));
  }
  const add = (node, list) => {
    if (!node.device) return;
    const { name, kind } = node.device;
    list.push({ path: node.path, name, kind, depth: node.depth });
    node.children.forEach((child) => add(child, list));
  };
  roots.forEach((node) => add(node, node.list));
}

/** The chains of several racks. A chain that clip automation cannot reach is left out. */
async function rackChains(read, racks) {
  const inside = await read.many(racks.map((rack) => rack.id), { chains: ids('chains') });
  const flat = inside.flatMap((found, i) => (found?.chains ?? []).map((id, n) => ({ id, rack: racks[i], path: `${racks[i].path}/c${n}` })));
  const details = await read.many(flat.map((chain) => chain.id), { name: prop('name'), livePath: PATH, devices: ids('devices') });
  return flat
    .map((chain, i) => ({ ...chain, ...details[i], found: details[i] !== null }))
    .filter((chain) => chain.found && keyFromLivePath(chain.livePath) !== null);
}

/** The locators of the Arrangement, in order. @returns {Promise<{name:string, beat:number}[]>} */
async function locators(read) {
  const song = await read.song({ points: ids('cue_points') });
  const found = await read.many(song.points, { name: prop('name'), beat: prop('time') });
  return found.filter(Boolean).map(({ name, beat }) => ({ name: String(name), beat: Number(beat) })).sort((a, b) => a.beat - b.beat);
}

async function loopRange(read) {
  const { startBeat, lengthBeats } = await read.song({ startBeat: prop('loop_start'), lengthBeats: prop('loop_length') });
  return { startBeat, lengthBeats };
}

// --- What Live shows for a value ---

/** How many values are asked for. */
const TEXTS = 49;

/**
 * The text that Live shows for evenly spread values of a parameter, from `from` to `to`.
 * @param {{from?:number, to?:number}} [part] 0..1 of the parameter's range
 * @returns {Promise<string[]|null>} null when the parameter is stepped, not there any more, or a pan (Curve knows its text)
 */
async function valueTexts(read, target, { from = 0, to = 1 } = {}) {
  const { min, max, quantized } = target;
  if (quantized || !(max > min)) return null;
  const id = await textParameter(read, target);
  if (!id) return null;
  const values = Array.from({ length: TEXTS }, (_, i) => min + (max - min) * (from + ((to - from) * i) / (TEXTS - 1)));
  const { results } = await read.operate([{ type: 'set-id', value: id }, ...values.map((value) => ({ type: 'call', method: 'str_for_value', args: [value] }))]);
  // Live ignores an unknown id and keeps the previous object. A text that is only a number comes as a number.
  return idOf(results[0]) === id ? results.slice(1).map(String) : null;
}

/** The id of the parameter. A track's own volume and sends are addressed by name, so theirs is looked up. */
async function textParameter(read, { writeTarget, trackId }) {
  if (/^\d+$/.test(String(writeTarget))) return String(writeTarget);
  const send = /^send(\d+)$/.exec(writeTarget)?.[1];
  if (!trackId || (writeTarget !== 'volume' && send === undefined)) return null;
  const [track] = await read.many([trackId], { mixer: ids('mixer_device') });
  const [mixer] = await read.many([track?.mixer[0] ?? '0'], { volume: ids('volume'), sends: ids('sends') });
  return (send === undefined ? mixer?.volume[0] : mixer?.sends[Number(send)]) ?? null;
}

// --- Targets ---

async function findTrack(read, trackPath) {
  if (/^(?:rt\d+|mt)$/.test(trackPath)) {
    throw new LinkError('not-automatable', 'Return tracks and the Main track have no clips, so Curve cannot write automation for them. You can automate the sends on other tracks.');
  }
  const index = /^t(\d+)$/.exec(trackPath)?.[1];
  const { tracks, returns } = await read.song({ tracks: ids('tracks'), returns: ids('return_tracks') });
  const id = index === undefined ? undefined : tracks[Number(index)];
  const track = await read.one(id, { ...TRACK, devices: ids('devices'), mixer: ids('mixer_device') });
  if (trackKind(track) === 'group') {
    throw new LinkError('not-automatable', `"${track.name}" is a group track, and group tracks have no clips of their own. Pick a parameter on a track inside the group.`);
  }
  return { ...track, name: String(track.name), path: trackPath, returns };
}

/**
 * All parameters of a device, or with a track those of its mixer and all its devices.
 * The array also has `notes`, for what was left out and why.
 */
async function targets(read, where) {
  const path = typeof where === 'string' ? where : where?.path;
  if (!/^(?:t\d+(?:\/d\d+(?:\/c\d+\/d\d+)*)?|rt\d+|mt)$/.test(path ?? '')) {
    throw new LinkError('bad-request', `"${path}" is not a track or a device.`);
  }
  if (path.includes('/')) return deviceTargets(read, await findTrack(read, path.split('/')[0]), path);
  const track = await findTrack(read, path);
  const list = await mixerOf(read, track);
  const found = { kind: 'midi', devices: [] };
  await addDevices(read, [track], [found]);
  for (const device of found.devices) {
    const devicePath = device.path.replace(/^t0/, path);
    try {
      const some = await deviceTargets(read, track, devicePath);
      list.push(...some);
      list.notes.push(...some.notes);
    } catch (error) {
      if (error.code !== 'no-parameters') throw error;
      list.notes.push(error.message);
    }
  }
  return list;
}

async function deviceTargets(read, track, devicePath) {
  const device = await findDevice(read, track, devicePath);
  const notes = [];
  if (device.plugin && device.parameters.length <= 1) {
    throw new LinkError('no-parameters', `"${device.name}" shows no parameters to Live yet. In Live, open the plug-in's device title bar, click Configure, move the controls you want to automate in the plug-in's window, and click Configure again. Then read the parameters again.`);
  }
  const base = { track, devicePath, deviceName: device.name };
  const params = (await read.params(device.parameters)).map((param) => (isHiddenMacro(param, device) ? null : param));
  const list = await toTargets(read, params.map((param, index) => param && {
    param, ...base, key: `${devicePath}/p${index}`, paramIndex: index, writeTarget: param.id,
  }), notes);
  if (device.rack) list.push(...await chainMixerTargets(read, { track, devicePath, device, notes }));
  return Object.assign(list, { notes });
}

/** A rack always has 16 macros in its parameter list. Those it does not show are left out, unless they are in use. */
function isHiddenMacro(param, { macros }) {
  if (param?.name !== String(param?.originalName)) return false;
  const number = /^Macro (\d+)$/.exec(String(param?.originalName))?.[1];
  return number !== undefined && macros != null && Number(number) > Number(macros);
}

async function findDevice(read, track, devicePath) {
  const steps = devicePath.split('/').slice(1);
  let holder = track;
  for (const [i, step] of steps.entries()) {
    const index = Number(step.slice(1));
    const last = i === steps.length - 1;
    if (step[0] === 'c') {
      holder = await read.one(holder.chains[index], { devices: ids('devices') });
    } else if (last) {
      const [device] = holder.devices[index]
        ? await read.devices([holder.devices[index]], { parameters: ids('parameters'), livePath: PATH }) : [null];
      if (!device) throw new LinkError('missing', 'This device is not in the Live Set any more. Read the Live Set again.');
      if (keyFromLivePath(device.livePath) === null) {
        throw new LinkError('not-automatable', `Curve cannot write automation for "${device.name}", because of where it sits in its rack. Map the control to a rack macro and automate the macro.`);
      }
      if (!device.rack) return device;
      const [macros] = await read.optional([device.id], { macros: prop('visible_macro_count') });
      return { ...device, macros: macros?.macros };
    } else {
      holder = await read.one(holder.devices[index], { chains: ids('chains') });
    }
  }
  throw new LinkError('missing', 'This device is not in the Live Set any more. Read the Live Set again.');
}

async function chainMixerTargets(read, { track, devicePath, device, notes }) {
  const chains = await rackChains(read, [{ id: device.id, path: devicePath }]);
  const wanted = await mixerEntries(read, chains, false);
  const params = await read.params(wanted.map((entry) => entry.id));
  return toTargets(read, params.map((param, i) => param && {
    param, track, devicePath, deviceName: device.name, paramIndex: null, writeTarget: param.id,
    key: `${wanted[i].holder.path}/${wanted[i].end}`,
    paramName: `${wanted[i].holder.name} ${wanted[i].label}`,
  }), notes);
}

async function mixerTargets(read, trackPath) {
  return mixerOf(read, await findTrack(read, trackPath));
}

async function mixerOf(read, track) {
  const notes = [];
  const entries = await mixerEntries(read, [track], true);
  const params = await read.params(entries.map((entry) => entry.id));
  if (!entries.some((entry) => entry.end === 'pan')) {
    notes.push(`"${track.name}" uses Split Stereo pan, which Curve cannot automate. Switch the track to Stereo Pan in Live to automate its pan.`);
  }
  const list = await toTargets(read, params.map((param, i) => param && {
    param, track, devicePath: null, deviceName: null, paramIndex: null,
    key: `${track.path}/${entries[i].end}`, writeTarget: entries[i].end, paramName: entries[i].label,
    returnId: entries[i].returnId,
  }), notes);
  return Object.assign(list, { notes });
}

/** Volume, pan and sends of tracks or rack chains. */
async function mixerEntries(read, holders, withSends) {
  const holderMixers = await read.many(holders.map((holder) => holder.id), { mixer: ids('mixer_device') });
  const mixers = await read.many(holderMixers.map((found) => found?.mixer[0] ?? '0'), {
    volume: ids('volume'), pan: ids('panning'), ...(withSends ? { sends: ids('sends') } : {}),
  });
  const panModes = withSends
    ? await read.optional(mixers.filter(Boolean).map((mixer) => mixer.id), { split: prop('panning_mode') }) : [];
  const isSplit = (mixer) => panModes.some((mode) => mode?.id === mixer.id && Number(mode.split) === 1);
  const returns = withSends && holders[0]?.returns?.length
    ? await read.many(holders[0].returns, { name: prop('name') }) : [];
  return mixers.flatMap((mixer, i) => {
    if (!mixer) return [];
    const entry = (id, end, label, more = {}) => (id ? [{ id, end, label, holder: holders[i], ...more }] : []);
    return [
      ...entry(mixer.volume[0], 'volume', 'Volume'),
      ...(isSplit(mixer) ? [] : entry(mixer.pan[0], 'pan', 'Pan')),
      ...(mixer.sends ?? []).flatMap((id, n) => entry(id, `send${n}`, sendName(returns[n]?.name, n), { returnId: returns[n]?.id })),
    ];
  });
}

const sendName = (returnName, index) => `Send ${returnName ?? String.fromCharCode(65 + index)}`;

/** @returns {Promise<Target[]>} */
async function toTargets(read, entries, notes) {
  const usable = entries.filter((entry) => entry && entry.param.enabled && entry.param.max > entry.param.min);
  const off = entries.filter((entry) => entry && !entry.param.enabled).map((entry) => entry.paramName ?? entry.param.name);
  if (off.length) {
    notes.push(`Left out, because they are turned off or controlled by a rack macro: ${off.join(', ')}.`);
  }
  const items = await read.valueItems(usable.filter((entry) => entry.param.quantized).map((entry) => entry.param.id));
  return usable.map(({ param, track, key, devicePath, deviceName, paramIndex, paramName, writeTarget, returnId }) => ({
    key, trackPath: track.path, trackId: track.id, trackName: track.name, devicePath, deviceName,
    paramName: paramName ?? param.name, paramIndex, writeTarget,
    min: param.min, max: param.max, quantized: param.quantized,
    valueItems: param.quantized ? items.get(param.id) ?? null : null, value: param.value,
    ...(returnId && { returnId }),
  }));
}

/** The id of the parameter that was clicked last in Live, or null. One short call, so it can be asked often. */
async function selectedId(read) {
  const selected = await read.operate([{ type: 'exists' }], 'live_set view selected_parameter');
  const id = idOf(selected.id);
  return id === '0' || !selected.results[0] ? null : id;
}

/**
 * The Session clip that is selected in Live: on the selected track, in the selected scene.
 * @returns {Promise<{path:string, trackPath:string, trackName:string, scene:number, name:string, lengthBeats:number, warped:boolean, automated:boolean}|null>}
 */
async function selectedClip(read) {
  const selected = async (what) => {
    const { id, results } = await read.operate([{ type: 'exists' }], `live_set view selected_${what}`);
    return results[0] ? idOf(id) : null;
  };
  const [trackId, sceneId] = [await selected('track'), await selected('scene')];
  const { tracks, scenes } = await read.song({ tracks: ids('tracks'), scenes: ids('scenes') });
  const [track, scene] = [tracks.indexOf(trackId), scenes.indexOf(sceneId)];
  if (track < 0 || scene < 0) return null;
  const { name, foldable } = await read.one(trackId, { name: prop('name'), foldable: prop('is_foldable') });
  if (Number(foldable) > 0) return null;
  const { clip } = await slotState(read, trackId, scene);
  if (!clip) return null;
  const { automated } = await read.one(clip.id, { automated: prop('has_envelopes') });
  return {
    path: `t${track}/s${scene}`, trackPath: `t${track}`, trackName: String(name), scene,
    name: clip.name, lengthBeats: clip.lengthBeats, warped: clip.warped, automated: Number(automated) > 0,
  };
}

async function selectedTarget(read) {
  const id = await selectedId(read);
  return id === null ? null : targetById(read, id);
}

async function targetById(read, id) {
  const { livePath } = await read.one(id, { livePath: PATH });
  const key = keyFromLivePath(livePath);
  if (key === null) {
    if (/ (?:return_tracks|master_track)\b/.test(String(livePath))) await findTrack(read, 'mt');
    throw new LinkError('not-automatable', 'Curve cannot write automation for the parameter selected in Live. Pick a parameter of a device or mixer on a MIDI or audio track.');
  }
  const track = await findTrack(read, key.split('/')[0]);
  const parts = key.split('/');
  // A chain's mixer belongs to the rack around the chain, so its device path ends one step earlier.
  const holder = parts.slice(0, parts.at(-2)?.startsWith('c') ? -2 : -1).join('/');
  const list = holder.includes('/') ? await deviceTargets(read, track, holder) : await mixerOf(read, track);
  const found = list.find((target) => target.key === key);
  if (!found) {
    throw new LinkError('not-automatable', `The parameter selected in Live cannot be automated by Curve. ${list.notes.join(' ')}`.trim());
  }
  return found;
}

/**
 * The clip that a new lane on this track is most likely meant for: the one that plays, or else the one in the scene.
 * @returns {Promise<{scene:number, name:string, lengthBeats:number}|null>}
 */
async function clipFor(read, trackPath, scene, { exact = false } = {}) {
  const { tracks, playing } = await read.song({ tracks: ids('tracks'), playing: prop('is_playing') });
  const id = tracks[Number(/^t(\d+)$/.exec(trackPath)?.[1])];
  if (!id) return null;
  const { slot } = await read.one(id, { slot: prop('playing_slot_index') });
  const chosen = !exact && Number(playing) !== 0 && Number(slot) >= 0 ? Number(slot) : scene;
  const { clip } = await slotState(read, id, chosen);
  return clip?.warped && clip.lengthBeats > 0 ? { scene: chosen, name: clip.name, lengthBeats: clip.lengthBeats } : null;
}

/** The loop and meter of the clip at a path such as `t1/s0`. */
async function sessionClip(read, path) {
  const [, track, scene] = /^t(\d+)\/s(\d+)$/.exec(path) ?? [];
  const { tracks } = await read.song({ tracks: ids('tracks') });
  const { clip } = tracks[track] ? await slotState(read, tracks[track], Number(scene)) : { clip: null };
  if (!clip) throw new LinkError('missing', 'This clip is not in Live any more. Open the list again.');
  return clip;
}

// --- What plan() needs to know ---

async function readLiveState(read, session) {
  const lanes = session.lanes.filter((lane) => lane.on !== false);
  const song = await read.song({ ...METER, tracks: ids('tracks'), scenes: ids('scenes') });
  const paths = [...new Set(lanes.map((lane) => lane.target.trackPath))].filter((path) => /^t\d+$/.test(path));
  const present = paths.filter((path) => song.tracks[Number(path.slice(1))]);
  const found = await read.many(present.map((path) => song.tracks[Number(path.slice(1))]), TRACK);
  const { destination } = session;
  const tracks = {};
  for (const [i, path] of present.entries()) {
    if (!found[i]) continue;
    const { id, name, frozen } = found[i];
    const state = { id, path, name: String(name), kind: trackKind(found[i]), frozen: Number(frozen) === 1, silent: Number(found[i].sound) === 0 };
    if (state.kind !== 'group' && destination.kind === 'arrangement') {
      const to = destination.startBeat + session.lengthBeats;
      state.clips = await arrangementClips(read, id, destination.startBeat, to);
    } else if (state.kind !== 'group') {
      state.slotClip = (await slotState(read, id, destination.scene)).clip;
    }
    tracks[path] = state;
  }
  return {
    meter: { num: song.num, den: song.den }, sceneCount: song.scenes.length, tracks,
    targets: await checkTargets(read, lanes),
  };
}

/** The clip in a slot, and whether the slot exists. */
async function slotState(read, trackId, scene) {
  const { slots } = await read.one(trackId, { slots: ids('clip_slots') });
  const sceneCount = slots.length;
  if (!slots[scene]) return { exists: false, sceneCount, clip: null };
  const slot = await read.one(slots[scene], { hasClip: prop('has_clip'), clip: ids('clip') });
  if (Number(slot.hasClip) !== 1 && !slot.clip.length) return { exists: true, sceneCount, clip: null };
  const clip = await read.one(slot.clip[0], {
    name: prop('name'), midi: prop('is_midi_clip'), startBeat: prop('loop_start'), endBeat: prop('loop_end'), ...METER,
  });
  const kind = Number(clip.midi) > 0 ? 'midi' : 'audio';
  const warped = kind === 'midi' || Number((await read.one(clip.id, { warping: prop('warping') })).warping) !== 0;
  return {
    exists: true,
    sceneCount,
    clip: {
      id: clip.id, name: String(clip.name ?? ''), kind, startBeat: clip.startBeat,
      lengthBeats: clip.endBeat - clip.startBeat, meter: { num: clip.num, den: clip.den }, warped,
    },
  };
}

/** The clips on a track's main arrangement lane that touch the range. */
async function arrangementClips(read, trackId, from, to) {
  const { clips } = await read.one(trackId, { clips: ids('arrangement_clips') });
  const spans = (await read.many(clips, CLIP_SPAN)).filter((clip) => clip && clip.endBeat > from && clip.startBeat < to);
  const details = await read.many(spans.map((clip) => clip.id), { name: prop('name'), midi: prop('is_midi_clip'), ...METER });
  return spans.flatMap((span, i) => (details[i] ? [{
    ...span, name: String(details[i].name ?? ''), kind: Number(details[i].midi) > 0 ? 'midi' : 'audio',
    meter: { num: details[i].num, den: details[i].den },
  }] : []));
}

/**
 * Whether each target is still the parameter it was when it was picked.
 * @param {{id:string, target:Target}[]} lanes
 */
/** Whether a control has automation. In the Arrangement Live does not say where, and nobody can read the line. */
const AUTOMATION = { automation: prop('automation_state') };

async function checkTargets(read, lanes) {
  const found = {};
  const byId = lanes.filter(({ target }) => /^\d+$/.test(target.writeTarget ?? ''));
  const params = await read.params(byId.map(({ target }) => target.writeTarget), { livePath: PATH, ...AUTOMATION });
  for (const [i, { id, target }] of byId.entries()) {
    found[id] = checkedParam(target, params[i]);
  }
  await checkDevices(read, byId, params, found);
  for (const trackPath of new Set(lanes.filter((lane) => !byId.includes(lane)).map(({ target }) => target.trackPath))) {
    const own = lanes.filter((lane) => !byId.includes(lane) && lane.target.trackPath === trackPath);
    Object.assign(found, await checkMixer(read, trackPath, own));
  }
  return found;
}

async function controls(read, session) {
  const lanes = session.lanes.filter((lane) => lane.on);
  const found = await checkTargets(read, lanes);
  const usable = lanes.filter(({ id }) => !found[id].problem);
  const paths = await read.many(usable.map(({ id }) => found[id].id), { path: PATH });
  return Object.fromEntries(lanes.map(({ id, target }) => {
    const place = usable.findIndex((lane) => lane.id === id);
    const path = place < 0 ? null : paths[place]?.path;
    return [id, path ? { id: found[id].id, path: String(path), problem: null } : { id: '', path: '', problem: found[id].problem ?? gone(target) }];
  }));
}

const isChainMixer = (target) => /\/c\d+\/(?:volume|pan|send\d+)$/.test(target.key);
const problemState = (problem) => ({ id: '', min: 0, max: 1, quantized: false, problem });

function checkedParam(target, param) {
  if (!param) return problemState(gone(target));
  const key = keyFromLivePath(param.livePath);
  if (key?.split('/')[0] !== target.trackPath) {
    return problemState(`"${target.paramName}" is no longer on the track it was picked from. Pick the parameter again.`);
  }
  if (isChainMixer(target) ? key !== target.key : param.name !== target.paramName) return problemState(gone(target));
  return paramState(target, param);
}

function paramState(target, param) {
  const { id, min, max, quantized, enabled, automation } = param;
  const problem = enabled ? null : `"${target.paramName}" is turned off in Live, or a rack macro controls it. Automate the macro instead.`;
  return { id, min, max, quantized, problem, automated: Number(automation) > 0 };
}

const gone = (target) => `"${target.paramName}" is not where it was when it was picked. The device may have been removed, renamed or changed, or Live may have been restarted. Pick the parameter again.`;

/**
 * Ids start again when Live does, so an id can come to mean the same control of another device.
 * The device is therefore compared by name, and for a chain's mixer the chain too, because all chain volumes have the same name.
 * @param {{id:string, target:Target}[]} lanes
 * @param {object[]} params what Live has at each lane's id
 */
async function checkDevices(read, lanes, params, found) {
  const reads = new Map();
  /** The name of the device at a path, or null. Each is read once. */
  const deviceAt = (path) => {
    if (!reads.has(path)) reads.set(path, readDevice(read, path));
    return reads.get(path);
  };
  for (const [i, { id, target }] of lanes.entries()) {
    if (found[id].problem) continue;
    const path = isChainMixer(target) ? target.devicePath : keyFromLivePath(params[i].livePath).replace(/\/[^/]+$/, '');
    const device = await deviceAt(path);
    if (!device || device.name !== target.deviceName) {
      found[id] = problemState(gone(target));
    } else if (isChainMixer(target)) {
      const [wanted] = (await rackChains(read, [{ id: device.id, path }])).filter((chain) => target.key.startsWith(`${chain.path}/`));
      if (!wanted || !target.paramName.startsWith(`${wanted.name} `)) found[id] = problemState(gone(target));
    } else if (path !== target.devicePath && await countDevices(read, target.trackPath, target.deviceName) > 1) {
      found[id] = problemState(`The devices on "${target.trackName}" were moved, and more than one is named "${target.deviceName}", so Curve cannot be sure which one "${target.paramName}" belongs to. Pick the parameter again.`);
    }
  }
}

async function readDevice(read, path) {
  try {
    return await findDevice(read, await findTrack(read, path.split('/')[0]), path);
  } catch (error) {
    if (['missing', 'not-automatable'].includes(error.code)) return null;
    throw error;
  }
}

async function countDevices(read, trackPath, name) {
  const found = { kind: 'midi', devices: [] };
  await addDevices(read, [await findTrack(read, trackPath)], [found]);
  return found.devices.filter((device) => device.name === name).length;
}

async function checkMixer(read, trackPath, lanes) {
  const found = Object.fromEntries(lanes.map((lane) => [lane.id, problemState(gone(lane.target))]));
  let track;
  try {
    track = await findTrack(read, trackPath);
  } catch (error) {
    if (!['missing', 'not-automatable'].includes(error.code)) throw error;
    return found;
  }
  const entries = await mixerEntries(read, [track], true);
  const params = await read.params(entries.map((entry) => entry.id), AUTOMATION);
  for (const { id, target } of lanes) {
    // Live letters return tracks again when one is deleted, so "Send A-Reverb" can come to mean another one.
    const i = entries.findIndex((entry) => entry.end === target.writeTarget && entry.label === target.paramName
      && (!target.returnId || entry.returnId === target.returnId));
    if (i >= 0 && params[i] && track.name === target.trackName) found[id] = paramState(target, params[i]);
  }
  return found;
}

// --- Writing ---

/** Carries out one plan. Each step looks at Live again first, and nothing is tried twice. */
function createWriter(run, read, plan, options) {
  const report = { ok: false, writes: [], replaced: [], added: [], undoSteps: 0, warnings: [], clips: [] };
  /** Places where an earlier step failed, so later steps there are left out. */
  const failed = [];
  /** New clips without automation yet: their labels, by place. Two tracks can have one name, so a label is not enough. */
  const created = new Map();
  /** Ids of the clips this write made or made again, by place. Undo uses them to see whether the write is still there. */
  const madeClips = new Map();
  /** Every clip that this write made at any step. None of them is left after a complete undo. */
  const everMade = new Set();
  /** What Session clips that were there already held before the write, by path. */
  const automationBefore = new Map();
  const changedPaths = new Set();
  /** Track names by id, for the tracks that got automation. */
  const writtenTracks = new Map();
  /** Whether controls had automation before the write, by key as in readPlaces(). */
  const controlsBefore = new Map();
  let stopped = false;

  const add = (step, laneIds, ok, message) => report.writes.push({ laneIds, where: step.label ?? step.where, ok, message });
  const warn = (text) => { if (!report.warnings.includes(text)) report.warnings.push(text); };

  async function write() {
    for (const { laneId, reason } of plan.blocked) add({ where: '' }, [laneId], false, reason);
    const skip = options.confirm === 'skip';
    const trackKeys = new Set(plan.steps.map((step) => `track ${step.trackId}`));
    const before = await readPlaces(read, ['scenes', ...trackKeys]).catch(() => new Map());
    for (const step of plan.steps) {
      if (skip && (step.action === 'split' || step.needsSplit)) {
        if (step.action === 'write') add(step, step.laneIds, false, 'Not written, because splitting the clip was not allowed.');
      } else if (stopped) {
        if (step.action === 'write') add(step, step.laneIds, false, 'Not written, because Curve stopped after an earlier step got no answer.');
      } else if (!failed.some((other) => isInside(step, other))) {
        await attempt(step);
      }
    }
    for (const label of created.values()) {
      warn(`A new clip named "Curve" was added at ${label}, but no automation was written into it. Use Undo to remove it.`);
    }
    if (stopped) report.stopped = true;
    report.clipIds = [...madeClips.values()];
    report.madeIds = [...everMade];
    report.changedClips = [];
    for (const path of changedPaths) {
      report.changedClips.push({ path, before: automationBefore.get(path), after: stopped ? null : await clipAutomationText(run, path) });
    }
    if (!stopped && before.size) {
      for (const [key, text] of controlsBefore) before.set(key, text);
      const now = await readPlaces(read, [...before.keys()]).catch(() => new Map());
      report.places = [...before].flatMap(([key, text]) => (now.has(key) ? [{ key, before: text, after: now.get(key) }] : []));
    }
    report.ok = report.writes.length > 0 && report.writes.every((entry) => entry.ok);
    if (plan.destination.kind === 'arrangement' && writtenTracks.size) await warnAboutSessionTracks();
    return report;
  }

  /** A track whose Session clip plays, or was stopped in Session, ignores the Arrangement and its automation. */
  async function warnAboutSessionTracks() {
    const tracks = await read.optional([...writtenTracks.keys()], { slot: prop('playing_slot_index') }).catch(() => []);
    // -1 means that the track follows the Arrangement.
    const names = tracks.filter((track) => track && track.slot !== null && Number(track.slot) !== -1)
      .map((track) => `"${writtenTracks.get(track.id)}"`);
    if (!names.length) return;
    warn(`${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} still following the Session, so you will not hear this automation yet. In Live, press Back to Arrangement, or press Play in Curve.`);
  }

  async function attempt(step) {
    let sent = false;
    const send = async (args) => {
      sent = true;
      const answer = await run(step.tool, args, MAX_TIMEOUT_MS);
      answer.warnings.forEach((text) => warn(`Live answered: ${text}`));
      return answer.result;
    };
    try {
      const actions = { 'create-clip': createClip, split: splitClip, write: writeLanes };
      await actions[step.action](step, send);
    } catch (error) {
      const code = error instanceof LinkError ? error.code : 'internal';
      const unknown = sent && (UNCERTAIN.has(code) || code === 'internal');
      const said = code === 'internal' ? 'Curve had a problem of its own.' : error.message;
      const message = unknown
        ? `${said} The change may have been made anyway. Look at this place in Live before you write again.`
        : said;
      add(step, error.laneIds ?? step.laneIds, false, message);
      if (unknown) {
        report.unsure = true;
        warn('Curve does not know if the last step was made, so Undo in Curve does not include it. Check in Live, and use Live\'s own Undo if needed.');
      }
      if (step.action !== 'write') failed.push(step);
      stopped = unknown || UNCERTAIN.has(code) || code === 'offline';
    }
  }

  async function trackId(step) {
    const { tracks, num, den } = await read.song({ tracks: ids('tracks'), ...METER });
    const track = await read.one(tracks[Number(step.trackPath.slice(1))], { name: prop('name') });
    // Live gives a new track the name of the one it moved, such as "1-MIDI", so the id is compared too.
    if (String(track.name) !== step.trackName || track.id !== step.trackId) {
      throw new LinkError('changed', `The track "${step.trackName}" was moved or renamed after the preview. Nothing was changed here. Check again before writing.`);
    }
    // Live reports the time signature at the playhead, and bar numbers in the plan depend on it.
    if (plan.destination.kind === 'arrangement' && (num !== plan.meter.num || den !== plan.meter.den)) {
      throw new LinkError('changed', 'The time signature in Live changed after the preview, so bar numbers may mean another place. Nothing was changed here. Check again before writing.');
    }
    return track.id;
  }

  async function createClip(step, send) {
    const id = await trackId(step);
    let taken;
    if (plan.destination.kind === 'arrangement') {
      taken = (await arrangementClips(read, id, step.startBeat, step.endBeat)).some((clip) => overlap(clip, step) > 1e-5);
    } else {
      const { scene } = plan.destination;
      const { sceneCount, clip } = await slotState(read, id, scene);
      if (scene > sceneCount) {
        throw new LinkError('changed', 'Scenes were deleted in Live after the preview, so this scene does not exist now. Nothing was changed here. Check again before writing.');
      }
      taken = clip !== null;
    }
    if (taken) {
      throw new LinkError('changed', 'There is a clip here now that was not there before. Nothing was changed here. Check again before writing.');
    }
    const result = await send(step.args);
    const entry = Array.isArray(result) ? result[0] : result;
    if (!entry?.id || entry.ok === false) throw new LinkError('refused', `The new clip was not made. ${plainReason(entry?.detail)}`);
    report.undoSteps += 1;
    report.added.push(step.label);
    created.set(step.where, step.label);
    madeClips.set(step.where, String(entry.id));
    everMade.add(String(entry.id));
    if (entry.detail) warn(`Live answered: ${entry.detail}`);
  }

  async function findClip(step) {
    const id = await trackId(step);
    // Another clip can have the same length, for example after scenes were moved.
    const wantedId = madeClips.get(step.where) ?? step.clipId;
    const isWanted = (clip) => (!wantedId || clip.id === wantedId) && isSame(step, clip);
    if (plan.destination.kind === 'session') {
      const { clip } = await slotState(read, id, plan.destination.scene);
      return clip && isWanted({ ...clip, endBeat: clip.startBeat + clip.lengthBeats }) ? clip : changed();
    }
    const clips = await arrangementClips(read, id, step.startBeat, step.endBeat);
    return clips.find(isWanted) ?? changed();
  }

  async function splitClip(step, send) {
    const clip = await findClip(step);
    const result = await send({ id: clip.id, arrangementSplit: step.args.arrangementSplit });
    const pieces = Array.isArray(result) ? result : [result];
    pieces.filter((piece) => piece?.detail).forEach((piece) => warn(`Live answered: ${piece.detail}`));
    // Live is asked what is there now, because the answer does not say where the pieces are.
    // The track is found by its id: the clip was split already, also when the track was renamed meanwhile.
    const now = await arrangementClips(read, String(step.trackId), step.startBeat, step.endBeat);
    const isTouched = now.length !== 1 || now[0].id !== clip.id || !isSame(step, now[0]);
    if (isTouched) report.undoSteps += 1;
    now.filter((piece) => piece.id !== clip.id).forEach((piece) => everMade.add(piece.id));
    now.forEach(({ id, startBeat, endBeat }) => report.clips.push({ id, was: clip.id, startBeat, endBeat, laneIds: [] }));
    const isCut = (beat) => now.some((piece) => Math.abs(piece.startBeat - beat) <= SAME_BEAT);
    if (!step.cuts.every(isCut) || now.length !== step.cuts.length + 1 || pieces.some((piece) => piece?.ok === false)) {
      throw new LinkError('refused', isTouched
        ? 'The clip was only partly split, so nothing was written here. Use Undo to join it again.'
        : 'The clip was not split, so nothing was written here.');
    }
  }

  async function writeLanes(step, send) {
    const states = await checkTargets(read, step.lines.map(({ laneId, target }) => ({ id: laneId, target })));
    const lines = [];
    for (const line of step.lines) {
      const problem = states[line.laneId].problem ?? rangeProblem(line.target, states[line.laneId]);
      if (problem) add(step, [line.laneId], false, problem);
      else lines.push(line);
    }
    if (!lines.length) return;
    for (const { laneId } of lines) {
      const key = `control ${states[laneId].id}`;
      if (plan.destination.kind === 'arrangement' && !controlsBefore.has(key)) controlsBefore.set(key, String(states[laneId].automated));
    }
    const rest = { ...step, laneIds: lines.map((line) => line.laneId) };
    try {
      await sendLanes(rest, lines, send);
    } catch (error) {
      if (error instanceof LinkError) error.laneIds = rest.laneIds;
      throw error;
    }
  }

  async function sendLanes(step, lines, send) {
    const wasThere = plan.destination.kind === 'session' && !madeClips.has(step.where);
    if (wasThere && !automationBefore.has(step.where)) automationBefore.set(step.where, await clipAutomationText(run, step.where));
    // A clip that this write made. After one Undo it can still be there without its automation, so that is compared too.
    else if (plan.destination.kind === 'session' && !automationBefore.has(step.where)) automationBefore.set(step.where, 'no clip');
    const had = new Set(controlsIn(automationBefore.get(step.where)));
    const clip = await findClip(step);
    if (plan.destination.kind === 'session') {
      await keepOriginals(options.keeper, { clip, lines: lines.map((line) => linePoints(line, clip)), isNew: !wasThere, clipIds: options.clipIds, readClip: () => options.readClip(step.where),
        place: { trackPath: step.trackPath, trackName: step.trackName, scene: plan.destination.scene, start: options.start } });
    }
    const result = await send({ id: clip.id, envelopes: envelopesText(lines) });
    const answer = readEnvelopeAnswer(result, lines.map((line) => line.target.writeTarget));
    answer.warnings.forEach(warn);
    // An Arrangement clip is put back as a new one, also when Live then copied no automation.
    const newId = String((Array.isArray(result) ? result[0] : result)?.id ?? clip.id);
    if (newId !== clip.id) {
      madeClips.set(step.where, newId);
      everMade.add(newId);
    }
    if (answer.written > 0 || answer.damaged || newId !== clip.id) {
      report.undoSteps += 1;
      if (plan.destination.kind === 'session') changedPaths.add(step.where);
    }
    if (answer.written > 0) {
      created.delete(step.where);
      writtenTracks.set(String(step.trackId), step.trackName);
    }
    const good = lines.filter((_, i) => answer.lines[i].ok);
    report.clips.push({ id: newId, was: clip.id, startBeat: step.startBeat, endBeat: step.endBeat, laneIds: good.map((line) => line.laneId) });
    // The mixer's controls are written by name, and the clip lists them by id.
    const idsOf = had.size ? new Map(await Promise.all(good.map(async (line) => [line, await textParameter(read, line.target).catch(() => null)]))) : new Map();
    if (wasThere) report.replaced.push(...good.filter((line) => had.has(idsOf.get(line))).map((line) => ({ laneId: line.laneId, where: step.label ?? step.where })));
    if (good.length) add(step, good.map((line) => line.laneId), true, `Written: ${good.map((line) => line.target.paramName).join(', ')}.`);
    lines.forEach((line, i) => {
      if (!answer.lines[i].ok) add(step, [line.laneId], false, `${line.target.paramName}: ${answer.lines[i].reason}`);
    });
    stopped = answer.stalled;
    // Live may still carry out the last line.
    if (answer.stalled) report.unsure = true;
  }

  return { write };
}

/** What a line of a write means, from the start of the clip's loop. */
const linePoints = ({ target, text }, clip) => {
  const notation = text.slice(text.indexOf(':') + 1).trim();
  // Without points the line clears the control.
  return { target, points: notation ? parseNotation(notation, target, clip.meter).map((p) => ({ ...p, t: p.t - clip.startBeat })) : null };
};

const overlap = (a, b) => Math.min(a.endBeat, b.endBeat) - Math.max(a.startBeat, b.startBeat);

const isInside = (step, other) => step.trackPath === other.trackPath && overlap(step, other) > SAME_BEAT;

/** The points are written as bars and beats, so another time signature would put them in other places. */
const hasMeter = (clip, meter) => !meter || !clip.meter || (clip.meter.num === meter.num && clip.meter.den === meter.den);

const isSame = (step, clip) => step.clipKind === clip.kind && hasMeter(clip, step.clipMeter)
  && Math.abs(clip.startBeat - step.startBeat) <= SAME_BEAT && Math.abs(clip.endBeat - step.endBeat) <= SAME_BEAT;

function changed() {
  throw new LinkError('changed', 'The clip here was moved, changed or deleted after the preview. Nothing was written into it. Check again before writing.');
}

function rangeProblem(target, state) {
  if (state.min === target.min && state.max === target.max && state.quantized === target.quantized) return null;
  return `The range of "${target.paramName}" changed in Live after the preview. Check again before writing.`;
}

// --- Undo and playback ---

/**
 * Undoes the newest steps in Live, as many as the write made. Live does not say what a step was, so the clips
 * that the write made or changed show whether the write is still there, and whether it was really the one undone.
 */
async function undo(run, read, report, undoneSteps) {
  const steps = (report?.undoSteps ?? 0) - (undoneSteps.get(report) ?? 0);
  if (steps < 1) throw new LinkError('nothing', 'There is nothing to undo from this write.');
  const isRetry = undoneSteps.has(report);
  const { clipIds = [], changedClips = [] } = report;
  const places = joinPlaces(report.places);
  const isAsLeft = !isRetry && places.length > 0 && await arePlaces(read, places, 'after').catch(() => false);
  const isBackAgain = isAsLeft && canTell(places);
  if (!isRetry && ((await countClips(read, clipIds) < clipIds.length && !isBackAgain) || await isChangedSince(run, changedClips))) {
    throw new LinkError('changed', 'The clips from this write are not in Live any more as Curve left them. The write was undone already, or the clips were changed since. A part of it may still be there. Nothing was undone now. Use Live\'s own Undo History.');
  }
  // Only when nothing here changed since the write can Curve tell from the Set how far the undo has come.
  const canCompare = isAsLeft && !report.unsure;
  let undone = 0;
  while (undone < steps) {
    const asked = Math.min(50, steps - undone);
    const { result } = await run('ppal-manage', { action: 'undo', steps: asked }, MAX_TIMEOUT_MS).catch(unsureUndo);
    const done = Number(result?.undone ?? 0);
    undone += done;
    undoneSteps.set(report, (undoneSteps.get(report) ?? 0) + done);
    if (done < asked) break;
  }
  if (undone < steps) {
    return { ok: false, undone, message: `Only ${undone} of ${steps} steps were undone. Look at Live's Undo History for the rest.` };
  }
  if (canCompare) undone += await undoTheRest(run, read, report, places);
  // The undo itself worked, so a failed look afterwards must not be reported as a failed undo.
  const newest = undone === 1 ? 'change' : `${undone} changes`;
  if (report.unsure) {
    return {
      ok: false, undone,
      message: `Live undid its newest ${newest}. Curve does not know if the last step of this write was made, so a part of the write may still be there. Look in Live, and use Undo there if needed.`,
    };
  }
  const madeLeft = await countClips(read, report.madeIds ?? clipIds).catch(() => 0);
  const states = [];
  for (const clip of changedClips) states.push(await stateAfterUndo(run, clip));
  if (madeLeft > 0 || states.includes('still there')) {
    return {
      ok: false, undone,
      message: `Live undid its newest ${newest}, but ${madeLeft > 0 ? 'clips' : 'automation'} from this write ${madeLeft > 0 ? 'are' : 'is'} still there. Something newer was undone instead, such as a change you made after the write. Use Redo in Live to get that back, or Undo in Live to go further.`,
    };
  }
  if (canCompare && !await arePlaces(read, places, 'before').catch(() => true)) {
    return {
      ok: false, undone,
      message: `Live undid its newest ${newest}, but the clips or automation here are not as they were before this write. Look at Live's Undo History.`,
    };
  }
  // A clip that got the same automation as before says nothing, unless it is the only one there is to compare.
  const told = states.filter((_, i) => changedClips[i].before === null || changedClips[i].before !== changedClips[i].after);
  if ((told.length ? told : states).includes('unknown')) {
    return {
      ok: false, undone,
      message: `Live undid its newest ${newest}, but Curve cannot check that it was this write. Look at the clip in Live. If something else was undone, use Redo in Live.`,
    };
  }
  return {
    ok: true, undone,
    message: 'The last write was undone. If you changed something in Live after it, check that change, because Live undoes the newest changes first.',
  };
}

/** Undo stops after so many steps that changed nothing where the write was, so that it leaves older work alone. */
const MAX_IDLE_STEPS = 3;
const MAX_MORE_STEPS = 60;

/**
 * Live can make more undo steps of one write than Curve counted, never fewer: Live 12.4.17 makes two of each write
 * of automation in the Arrangement, and the first undo brings back the clip that was only there on the way. So this goes on, step by step,
 * until the Set looks as it did before the write. Returns how many more steps were undone.
 */
async function undoTheRest(run, read, report, places) {
  let last = null;
  let idle = 0;
  for (let more = 0; more < MAX_MORE_STEPS; more += 1) {
    let now;
    try {
      now = JSON.stringify([[...await readPlaces(read, places.map(({ key }) => key))], await countClips(read, report.madeIds ?? [])]);
      if (now === JSON.stringify([places.map(({ key, before }) => [key, before]), 0])) return more;
    } catch {
      return more;
    }
    idle = now === last ? idle + 1 : 0;
    if (idle >= MAX_IDLE_STEPS) return more;
    last = now;
    try {
      await run('ppal-manage', { action: 'undo', steps: 1 }, MAX_TIMEOUT_MS);
    } catch (error) {
      if (error.code === 'refused') return more;
      return unsureUndo(error);
    }
  }
  return MAX_MORE_STEPS;
}

/** Several writes can have changed one place: it was as the first found it, and is as the last left it. */
function joinPlaces(places = []) {
  const joined = new Map();
  for (const { key, before, after } of places) joined.set(key, { key, before: joined.get(key)?.before ?? before, after });
  return [...joined.values()];
}

async function arePlaces(read, places, when) {
  const now = await readPlaces(read, places.map(({ key }) => key));
  return places.every((place) => now.get(place.key) === place[when]);
}

/**
 * What can be seen of a write, and of every clip that is only there on the way.
 * @param {string[]} keys `scenes`, `track <id>` or `control <id>`
 * @returns {Promise<Map<string, string>>} in the order of the keys
 */
async function readPlaces(read, keys) {
  const idsOfKind = (kind) => keys.filter((key) => key.startsWith(`${kind} `)).map((key) => key.slice(kind.length + 1));
  const found = new Map(keys.map((key) => [key, 'gone']));
  if (found.has('scenes')) found.set('scenes', String((await read.song({ scenes: ids('scenes') })).scenes.length));
  const round = (beat) => Math.round(Number(beat) * 1e4) / 1e4;
  for (const track of (await read.many(idsOfKind('track'), { clips: ids('arrangement_clips'), slots: ids('clip_slots') })).filter(Boolean)) {
    const spans = (await read.many(track.clips, CLIP_SPAN)).filter(Boolean).map((clip) => [round(clip.startBeat), round(clip.endBeat)]);
    const slots = await read.many(track.slots, { filled: prop('has_clip') });
    found.set(`track ${track.id}`, JSON.stringify([spans.sort((a, b) => a[0] - b[0]), slots.flatMap((slot, i) => (Number(slot?.filled) > 0 ? [i] : []))]));
  }
  for (const control of (await read.many(idsOfKind('control'), AUTOMATION)).filter(Boolean)) {
    found.set(`control ${control.id}`, String(Number(control.automation) > 0));
  }
  return found;
}

/** Whether what a write made is in Live as it left it. A change to other automation in the same clip counts too. */
async function isInLive(run, read, { clipIds = [], changedClips = [], places = [] }) {
  const joined = joinPlaces(places);
  const isThere = await countClips(read, clipIds) === clipIds.length
    || (canTell(joined) && await arePlaces(read, joined, 'after').catch(() => false));
  return isThere && !await isChangedSince(run, changedClips);
}

/** Whether Live or the Set was opened again between two starts, as `status` gives them. */
const isOther = (before, now) => Boolean(before && now) && before !== now;

/** The same lines, whatever number each control has now. */
const withoutIds = (text) => {
  try { return JSON.stringify(JSON.parse(text).map(([, ...line]) => JSON.stringify(line)).sort()); } catch { return null; }
};

/**
 * After Live was closed and opened, every clip and control has another number, and there is nothing to undo.
 * @returns {Promise<object|null>} a report to go on with when the Session clips still have the lines of this write, otherwise null
 */
async function reopened(run, { changedClips = [] }) {
  const now = [];
  for (const { path, after } of changedClips) {
    const text = await clipAutomationText(run, path);
    if (!text || !after || withoutIds(text) === null || withoutIds(text) !== withoutIds(after)) return null;
    now.push({ path, before: null, after: text });
  }
  return now.length ? { clipIds: [], madeIds: [], changedClips: now, undoSteps: 0, unsure: false } : null;
}

/**
 * Undo and redo in Live bring clips back with other ids. Then their places say that a write is there, but only when
 * it changed what can be seen there: otherwise it could have been undone already.
 */
const canTell = (places) => places.some(({ before, after }) => before !== after);

async function countClips(read, clipIds) {
  return (await read.many(clipIds, { name: prop('name') })).filter(Boolean).length;
}

/** The automation of a Session clip as one text, to compare it later. Null when it could not be read. */
async function clipAutomationText(run, path) {
  let answer;
  try {
    ({ result: answer } = await run('ppal-read-clip', { path, include: ['envelopes'] }));
  } catch (error) {
    // The scene is gone too when the write had added it.
    return /no (?:clip|scene) at/i.test(error.message) ? 'no clip' : null;
  }
  if (answer.onlyOther) return 'only other envelopes';
  return JSON.stringify(answer.envelopes.map(({ id, eventCount, events }) => [id, eventCount, events]).sort());
}

/** The ids of the controls in such a text. */
function controlsIn(text) {
  try { return JSON.parse(text).map(([id]) => id); } catch { return []; }
}

async function isChangedSince(run, changedClips) {
  for (const { path, after } of changedClips) {
    if (after === null) continue;
    const now = await clipAutomationText(run, path);
    if (now !== null && now !== after) return true;
  }
  return false;
}

/** @returns {Promise<'undone'|'still there'|'unknown'>} */
async function stateAfterUndo(run, { path, before, after }) {
  const now = await clipAutomationText(run, path);
  // Writing the same curve again changes nothing that can be compared.
  if (now === null || before === null || before === after) return 'unknown';
  if (now === before) return 'undone';
  return now === after ? 'still there' : 'unknown';
}

function unsureUndo(error) {
  if (!UNCERTAIN.has(error.code)) throw error;
  throw new LinkError(error.code, `${error.message} The undo may have been made anyway. Look in Live before you undo again.`);
}

async function play(run, read, { destination }) {
  if (destination.kind === 'session') {
    await run('ppal-playback', { action: 'play-scene', path: `s${destination.scene}` });
    return;
  }
  const meter = await read.song(METER);
  await run('ppal-playback', { action: 'play-arrangement', startTime: positionText(destination.startBeat, meter) });
}
