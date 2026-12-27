// A simulated Live Set that answers like Curve's control surface in Live. Runs in Node and in a browser.
//
//   const sim = createSimLive({ lockEnvelopes: true });
//   const { result, isError, warnings } = await sim.call('ppal-read-live-set', { include: ['tracks'] });
//
// The files beside this one: demo-set.mjs (the contents), model.mjs (the objects), live-objects.mjs
// (Live's own names for them), events.mjs (automation), text.mjs (bars and beats), tools.mjs.

import { demoSet } from './demo-set.mjs';
import { cutAfter, cutBefore, eventValue, eventsToPoints } from './events.mjs';
import { resolve, setParameter } from './live-objects.mjs';
import { addScene, buildSet, clipLength, clipRegion, isArrangementClip, kid, kids, newClipInSlot, paramInTrack, paramKey, root, shortPath, songMeter, trackOf } from './model.mjs';
import { vocalFile } from './sound.mjs';
import { formatBarBeat } from './text.mjs';
import { TOOLS, atPath } from './tools.mjs';

/**
 * @typedef {object} FailNext makes the next matching call fail, once
 * @property {string} [tool] only a call to this tool; without it, any call
 * @property {string} [error] the tool answers with this error
 * @property {number} [status] the HTTP status, such as 504
 * @property {object} [body] the HTTP body to go with `status`
 * @property {boolean} [afterWriting] with `status`: the change is made, but the answer is lost
 * @property {Record<string,string>} [lines] envelope lines that fail: target -> reason
 */
/**
 * @typedef {object} Switches
 * @property {boolean} [offline] nothing answers at all
 * @property {string} [liveVersion] such as '12.3'; below 12.4 envelopes cannot be written
 * @property {boolean} [lockEnvelopes] Live's Options > Lock Envelopes is on
 * @property {string|FailNext|null} [failNext] text is short for {error: text}
 */
/** @typedef {import('./events.mjs').Event} Event */
/** @typedef {{result:any, isError:boolean, warnings:string[]}} ToolAnswer */

const SWITCHES = { offline: false, liveVersion: '12.4.5', lockEnvelopes: false, failNext: null };

/** An answer other than 200, or none at all. `status` is 0 when nothing answered. */
export class SimHttpError extends Error {
  constructor(status, body) {
    super(status === 0 ? 'fetch failed: nothing is answering' : body.error);
    Object.assign(this, { name: 'SimHttpError', status, body, code: status === 0 ? 'ECONNREFUSED' : body.errorCode });
  }
}

/** @param {Switches & import('./demo-set.mjs').DemoOptions & {firstId?:number, clock?:() => number}} [options]
 * `clock`: milliseconds, so that playing moves on. Without it, time stands still. */
export function createSimLive(options = {}) {
  const { withGroup, firstId = 10, clock = () => 0, ...given } = options;
  checkSwitches(given);
  const ctx = createContext({ ...SWITCHES, ...given }, buildSet(demoSet({ withGroup }), firstId), clock);

  const request = (tool, args) => handle(ctx, tool, args);

  return {
    request,
    /** What live/link.mjs uses. Answers like an HTTP call to /api/tools/{tool}, and throws SimHttpError where that is not a 200. */
    async call(tool, args = {}, _opts = {}) {
      const { status, body } = request(tool, structuredClone(args));
      if (status !== 200) throw new SimHttpError(status, body);
      return structuredClone({ warnings: [], ...body });
    },
    toolList: () => listTools(),
    switches: ctx.switches,
    setSwitches(changes) {
      checkSwitches(changes);
      Object.assign(ctx.switches, changes);
    },
    /** Undo and redo as the user pressing the keys in Live. False when there was nothing to undo. */
    undo: () => ctx.undoStep(),
    redo: () => ctx.redoStep(),
    /** Click a parameter in Live, so it becomes the selected one. Takes `t0/d1/p5`, `t0/volume` or an id. */
    /** The sound file of an audio clip, as a WAV file. */
    soundFile: (clipId) => vocalFile(resolve(ctx, `id ${clipId}`)?.props.name ?? '', root(ctx.set).props.tempo),
    /** Lets tests give a clip a file that exists. */
    setSoundFile: (clipId, file) => { resolve(ctx, `id ${clipId}`).props.file_path = file; },
    clickParameter: (target) => clickParameter(ctx, findParam(ctx, target)),
    /** Turn a knob by hand, in raw units. */
    moveParameter(target, value) {
      const param = findParam(ctx, target);
      const before = structuredClone(ctx.set);
      if (!setParameter(ctx, param, value)) return false;
      ctx.remember(before);
      clickParameter(ctx, param);
      return true;
    },
    /** Live's Loop Selection and then Consolidate Time to New Scene: this part of the Arrangement becomes a scene with one clip on each track. */
    consolidateTime(start, length) {
      const before = structuredClone(ctx.set);
      consolidateTime(ctx, start, length);
      ctx.remember(before);
    },
    /** What the arrangement lane of a parameter contains, or null when it has no automation. */
    lane: (target) => laneOf(ctx, findParam(ctx, target)),
    /** What a clip contains, from `t0/s1`, `t0[5|1]` or a clip id. */
    clip(target) {
      let node = /^\d+$/.test(String(target)) ? ctx.set.nodes[Number(target)] : atPath(ctx, target);
      if (node?.type === 'ClipSlot') node = kid(ctx.set, node, 'clip');
      return node?.type === 'Clip' ? clipState(ctx, node) : null;
    },
    /** Everything, as plain data: tracks with parameters, clips and lanes. A copy, so changing it changes nothing here. */
    get state() { return readState(ctx); },
    /** For tests that act on the objects directly. */
    context: ctx,
  };
}

function consolidateTime(ctx, start, length) {
  Object.assign(root(ctx.set).props, { loop_start: start, loop_length: length });
  const holdClips = new Set(readState(ctx).tracks.filter((track) => ['midi', 'audio'].includes(track.kind)).map((track) => String(track.id)));
  addScene(ctx.set);
  for (const track of kids(ctx.set, root(ctx.set), 'tracks').filter(({ id }) => holdClips.has(String(id)))) {
    const lanes = ctx.switches.lockEnvelopes ? [] : Object.entries(track.props.lanes);
    const envelopes = Object.fromEntries(lanes.map(([id, events]) =>
      [id, cutAfter(cutBefore(events, start + length), start).map((event) => ({ ...event, time: event.time - start }))]));
    newClipInSlot(ctx.set, kids(ctx.set, track, 'clip_slots').at(-1), { name: 'Consolidated', length, envelopes });
  }
}

function checkSwitches(changes) {
  const unknown = Object.keys(changes).filter((name) => !(name in SWITCHES));
  if (unknown.length) throw new Error(`Unknown simulator option: ${unknown.join(', ')}. The options are ${Object.keys(SWITCHES).join(', ')}, withGroup and firstId.`);
}

/** Playback. `playing` has the slot that plays on each track, by track id. */
function createTransport(song, clock) {
  let isPlaying = false;
  let time = 0;
  /** Beats played since the start, which do not jump back at the end of the loop. */
  let beats = 0;
  let last = clock();
  function advance() {
    const now = clock();
    const passed = isPlaying ? ((now - last) * song().tempo) / 60000 : 0;
    last = now;
    beats += passed;
    const { loop, loop_start: start, loop_length: length } = song();
    const end = start + length;
    const inLoop = loop && time < end;
    time += passed;
    if (inLoop && time >= end) time = start + ((time - start) % length);
  }
  return {
    playing: {},
    /** The beat at which that slot was started, by track id. */
    launched: {},
    get isPlaying() { return isPlaying; },
    set isPlaying(on) { advance(); isPlaying = on; },
    get time() { advance(); return time; },
    set time(beat) { advance(); time = beat; },
    get beats() { advance(); return beats; },
  };
}

function createContext(switches, set, clock) {
  const song = root(set);
  const first = kid(set, song, 'tracks', 1);
  const undos = [];
  const redos = [];
  const ctx = {
    switches, set, warnings: [],
    view: {
      document: 'Session', selected_track: first.id, selected_scene: song.kids.scenes[0], detail_clip: 0, highlighted_clip_slot: 0,
      selected_device: first.kids.devices[1], selected_parameter: 0,
    },
    transport: createTransport(() => root(ctx.set).props, clock),
    liveVersion: () => (switches.liveVersion.split('.').length < 3 ? `${switches.liveVersion}.0` : switches.liveVersion),
    lockEnvelopes: () => switches.lockEnvelopes,
    lineFailure: (target) => ctx.failure?.lines?.[target],
    canUndo: () => undos.length > 0,
    canRedo: () => redos.length > 0,
    /** Record the Set as it was, as one undo step. */
    remember(before) {
      undos.push(before);
      redos.length = 0;
    },
    undoStep: () => travel(undos, redos),
    redoStep: () => travel(redos, undos),
  };
  function travel(from, to) {
    const step = from.pop();
    if (!step) return false;
    to.push(ctx.set);
    // Ids are never used twice, so an object made after an undo does not take an old id.
    step.nextId = Math.max(step.nextId, ctx.set.nextId);
    ctx.set = step;
    ctx.travelled = true;
    return true;
  }
  return ctx;
}

// ---------------------------------------------------------------- the HTTP layer

const refused = (status, error, more) => ({ status, body: { error, ...more } });
const deprecated = (name) => `the simulated Live does not take the old param "${name}". Try it with the real Live, or use the current name`;

/**
 * One call to POST /api/tools/{tool}.
 * @returns {{status:number, body:any}}
 */
function handle(ctx, name, args) {
  if (ctx.switches.offline) throw new SimHttpError(0, {});
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : null;
  if (!tool) return refused(404, `Unknown or disabled tool: ${name}`);
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return refused(400, 'Request body must be a JSON object of tool arguments.');
  const failure = takeFailure(ctx, name);
  if (failure?.status && !failure.afterWriting) return refused(failure.status, undefined, failure.body ?? lost(failure.status));
  const checked = checkArgs(tool, args);
  if (checked.problems.length) return refused(400, 'Validation failed', { details: checked.problems });
  if (checked.blank) return refused(400, checked.blank);
  if (failure?.error) return { status: 200, body: { result: `Error: ${failure.error}`, isError: true } };
  const body = run(ctx, tool, checked, failure);
  return failure?.status ? refused(failure.status, undefined, failure.body ?? lost(failure.status)) : { status: 200, body };
}

const lost = (status) => (status === 504
  ? { error: 'The tool call timed out. Live may still finish it.', errorCode: 'timeout' } : { error: 'Internal server error' });

function takeFailure(ctx, name) {
  const next = ctx.switches.failNext;
  const failure = typeof next === 'string' ? { error: next } : next;
  if (!failure || (failure.tool && failure.tool !== name)) return null;
  ctx.switches.failNext = null;
  return failure;
}

function run(ctx, tool, { args, warnings, old }, failure) {
  ctx.warnings = warnings;
  ctx.failure = failure;
  ctx.travelled = false;
  const before = structuredClone(ctx.set);
  try {
    if (old.length) throw new Error(deprecated(old[0]));
    const result = tool.run(ctx, args);
    if (tool.writes && !ctx.travelled && !sameSet(before, ctx.set)) ctx.remember(before);
    return { result, isError: false, ...(warnings.length && { warnings: [...new Set(warnings)] }) };
  } catch (error) {
    if (!ctx.travelled) ctx.set = before;
    return { result: [`Error: ${error.message}`, ...warnings.map((w) => `WARNING: ${w}`)].join('\n'), isError: true };
  } finally {
    ctx.failure = null;
  }
}

const sameSet = (a, b) => JSON.stringify(a.nodes) === JSON.stringify(b.nodes);

// ---------------------------------------------------------------- checking arguments

function checkArgs(tool, given) {
  const out = { args: {}, warnings: [], problems: [], old: [], blank: null };
  const unknown = [];
  const aliases = {};
  for (const [name, value] of Object.entries(given)) {
    if (value == null) continue;
    const real = tool.aliases?.[name] ?? name;
    if (real !== name) (aliases[real] ??= []).push(name);
    if (tool.old?.includes(name)) out.old.push(name);
    else if (!Object.hasOwn(tool.args, real)) unknown.push(name);
    else readArg(out, name, real, tool.args[real], value);
  }
  for (const name of tool.required ?? []) {
    if (out.args[name] === undefined && !out.problems.some((p) => p.path[0] === name)) out.problems.push(problem(name, 'invalid_type', `Invalid input: expected ${name === 'operations' ? 'array' : 'string'}, received undefined`));
  }
  if (unknown.length) out.warnings.push(`ignored unexpected argument(s): ${unknown.join(', ')}`);
  for (const [real, names] of Object.entries(aliases)) out.warnings.push(`${names.map((n) => `"${n}"`).join(', ')} accepted as a fallback; the parameter is "${real}"`);
  return out;
}

const problem = (name, code, message, more) => ({ code, ...more, path: [name], message });
const typeName = (value) => (Array.isArray(value) ? 'array' : typeof value);

function readArg(out, name, real, type, value) {
  const wrongType = (expected) => out.problems.push(problem(name, 'invalid_type', `Invalid input: expected ${expected}, received ${typeName(value)}`, { expected }));
  if (typeof value === 'string' && value.trim() === '' && type !== 'string' && type !== 'text') {
    out.blank ??= `${name}: a blank string is not a value for this param. Leave it out instead.`;
  } else if (Array.isArray(type)) {
    if (!type.includes(value)) out.problems.push(badWord([name], type));
    else out.args[real] = value;
  } else if (type.many) readList(out, name, type.many, value);
  else if (type === 'list') {
    if (Array.isArray(value)) out.args[real] = value;
    else wrongType('array');
  } else if (type === 'number') {
    if (Number.isFinite(Number(value))) out.args[real] = Number(value);
    else wrongType('number');
  } else if (type === 'text') out.args[real] = String(value);
  else if (typeof value !== type) wrongType(type);
  else out.args[real] = value;
}

const badWord = (path, words) => ({ code: 'invalid_value', values: words, path, message: `Invalid option: expected one of ${words.map((w) => `"${w}"`).join('|')}` });

function readList(out, name, words, value) {
  const list = typeof value === 'string' ? value.split(',').map((s) => s.trim()) : value;
  if (!Array.isArray(list)) return out.problems.push(problem(name, 'invalid_type', `Invalid input: expected array, received ${typeName(value)}`, { expected: 'array' }));
  list.forEach((word, i) => { if (!words.includes(word)) out.problems.push(badWord([name, i], words)); });
  out.args[name] = list;
  return undefined;
}

const JSON_TYPE = (type) => (Array.isArray(type) ? { type: 'string', enum: type } : type.many ? { type: 'array', items: { type: 'string', enum: type.many } }
  : { type: { text: 'string', list: 'array' }[type] ?? type });

/** The answer to GET /api/tools. */
function listTools() {
  return {
    tools: Object.entries(TOOLS).map(([name, tool]) => ({
      name, title: name, description: 'Simulated',
      inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(tool.args).map(([k, v]) => [k, JSON_TYPE(v)])), required: tool.required ?? [] },
    })),
  };
}

// ---------------------------------------------------------------- state for tests and for the page

function findParam(ctx, target) {
  const text = String(target);
  const id = /^(?:id )?(\d+)$/.exec(text);
  const cut = text.indexOf('/');
  const track = !id && cut > 0 ? atPath(ctx, text.slice(0, cut)) : null;
  const param = id ? ctx.set.nodes[Number(id[1])] : track ? paramInTrack(ctx.set, track, text.slice(cut + 1)) : resolve(ctx, text);
  if (param?.type !== 'DeviceParameter') throw new Error(`The simulated Set has no parameter "${text}". Use something like t1/d1/p2, t1/volume or a parameter id.`);
  return param;
}

function clickParameter(ctx, param) {
  Object.assign(ctx.view, { selected_parameter: param.id, selected_track: trackOf(ctx.set, param).id });
  if (param.key === 'parameters') ctx.view.selected_device = param.parent;
  return String(param.id);
}

/** Automation in both forms: Live's events, and Curve's points (a cut bend is the nearest single bend). */
function automation(ctx, id, events) {
  const param = ctx.set.nodes[id];
  const { name, min, max } = param.props;
  return { id: String(id), key: paramKey(ctx.set, param), param: name, min, max, points: eventsToPoints(events, param.props), events: structuredClone(events) };
}

function laneOf(ctx, param) {
  const events = trackOf(ctx.set, param).props.lanes[param.id];
  return events ? automation(ctx, param.id, events) : null;
}

const readAll = (ctx, stored) => Object.entries(stored).filter(([id]) => ctx.set.nodes[id]).map(([id, events]) => automation(ctx, Number(id), events));

function clipState(ctx, clip) {
  const p = clip.props;
  const arranged = isArrangementClip(clip);
  const start = p.start_time;
  return {
    id: String(clip.id), path: shortPath(ctx.set, clip, (beats) => formatBarBeat(beats, songMeter(ctx.set))), name: p.name, kind: p.midi ? 'midi' : 'audio',
    length: clipLength(clip), looping: p.looping, warping: p.warping, playsFrom: clipRegion(clip).start,
    meter: { num: p.signature_numerator, den: p.signature_denominator },
    ...(arranged && { start, end: p.end_time }), envelopes: readAll(ctx, p.envelopes),
  };
}

function trackState(ctx, track) {
  const { set } = ctx;
  const params = Object.values(set.nodes).filter((n) => n.type === 'DeviceParameter' && trackOf(set, n) === track);
  return {
    id: String(track.id), path: shortPath(set, track), name: track.props.name,
    kind: track.key === 'tracks' ? (track.props.group ? 'group' : track.props.midi ? 'midi' : 'audio') : track.key === 'return_tracks' ? 'return' : 'main',
    params: params.map((n) => ({
      id: String(n.id), key: paramKey(set, n), name: n.props.name, value: n.props.value, min: n.props.min, max: n.props.max,
      valueItems: n.props.items && [...n.props.items], overridden: n.props.overridden,
    })),
    sessionClips: kids(set, track, 'clip_slots').map((s) => kid(set, s, 'clip')).filter(Boolean).map((c) => clipState(ctx, c)),
    arrangementClips: kids(set, track, 'arrangement_clips').map((c) => clipState(ctx, c)),
    lanes: readAll(ctx, track.props.lanes),
  };
}

function readState(ctx) {
  const { set, transport, view } = ctx;
  const song = root(set);
  const { tempo, loop, loop_start: start, loop_length: length, name } = song.props;
  const all = [...kids(set, song, 'tracks'), ...kids(set, song, 'return_tracks'), kid(set, song, 'master_track')];
  const clicked = set.nodes[view.selected_parameter];
  return {
    name, tempo, meter: songMeter(set), loop: { on: Boolean(loop), start, length },
    playing: transport.isPlaying, playingSlots: Object.fromEntries(Object.entries(transport.playing).filter(([id]) => set.nodes[id]).map(([id, slot]) => [shortPath(set, set.nodes[id]), slot])),
    selectedParameter: clicked ? paramKey(set, clicked) : null,
    scenes: kids(set, song, 'scenes').map((s) => ({ id: String(s.id), name: s.props.name })),
    tracks: all.map((t) => trackState(ctx, t)), canUndo: ctx.canUndo(), canRedo: ctx.canRedo(),
  };
}

/** The raw value of a lane or clip envelope (from `state`) at a time in beats. */
export const valueAtTime = (automationState, beats, before = false) => eventValue(automationState.events, beats, before);
