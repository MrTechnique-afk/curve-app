// Reading, changing and calling the simulated objects by the names Live's own object model uses.
// `ctx` is the running simulator: {set, view, transport, liveVersion, undoStep, redoStep}.

import {
  addScene, clipLength, clipProps, clipRegion, display, isArrangementClip, kid, kids, livePath, newClipInSlot, parentOf,
  placeInArrangement, removeNode, root, stampLanes, trackOf,
} from './model.mjs';

const flag = (value) => [value ? 1 : 0];
const idList = (nodes) => (nodes.length ? nodes.flatMap((n) => ['id', n.id]) : []);
const one = (node) => ['id', node?.id ?? 0];

const LISTS = {
  Song: ['tracks', 'return_tracks', 'scenes', 'cue_points', 'visible_tracks'],
  Track: ['clip_slots', 'arrangement_clips', 'devices', 'take_lanes'],
  Device: ['parameters', 'chains', 'return_chains', 'drum_pads'],
  Mixer: ['sends'], Chain: ['devices'], Scene: ['clip_slots'],
};
const SINGLES = {
  Song: ['master_track', 'view'], Track: ['mixer_device', 'view', 'group_track'], Device: ['view'], ClipSlot: ['clip'],
  Mixer: ['volume', 'panning'], Chain: ['mixer_device'],
};

const DEVICE_CLASSES = ['Device', 'RackDevice', 'PluginDevice', 'SimplerDevice'];
/** Which row of the tables an object uses. */
function family(node) {
  if (DEVICE_CLASSES.includes(node.type)) return 'Device';
  if (/MixerDevice$/.test(node.type)) return 'Mixer';
  return node.type === 'DrumChain' ? 'Chain' : node.type;
}
export const isDevice = (node) => family(node) === 'Device';

/** The objects a view points at, such as the parameter clicked last. */
function viewChild(ctx, node, key) {
  const { set, view } = ctx;
  if (node.type === 'Track.View' && key === 'selected_device') {
    const device = set.nodes[view.selected_device];
    return device && trackOf(set, device) === parentOf(set, node) ? device : null;
  }
  if (node.type !== 'Song.View') return undefined;
  if (['selected_parameter', 'selected_track', 'selected_scene', 'detail_clip', 'highlighted_clip_slot'].includes(key)) {
    return set.nodes[view[key]] ?? null;
  }
  return undefined;
}

/** A child of an object, or a list of them; undefined when there is no such child name. */
function children(ctx, node, key) {
  const { set } = ctx;
  const seen = viewChild(ctx, node, key);
  if (seen !== undefined) return seen;
  const kind = family(node);
  if (kind === 'Track' && key === 'group_track') return set.nodes[node.props.memberOf] ?? null;
  if (node.type === 'Song' && key === 'visible_tracks') return kids(set, node, 'tracks');
  if (node.type === 'Scene' && key === 'clip_slots') {
    const index = root(set).kids.scenes.indexOf(node.id);
    return kids(set, root(set), 'tracks').map((t) => kid(set, t, 'clip_slots', index));
  }
  if (LISTS[kind]?.includes(key)) return kids(set, node, key);
  if (SINGLES[kind]?.includes(key)) return kid(set, node, key) ?? null;
  return undefined;
}

/** Find an object from `live_set …` or `id N`. Returns null when there is none. */
export function resolve(ctx, path) {
  const words = String(path).trim().replace(/^["']|["']$/g, '').split(/\s+/);
  if (words[0] === 'id') return ctx.set.nodes[Number(words[1])] ?? null;
  if (/^\d+$/.test(words[0])) return ctx.set.nodes[Number(words[0])] ?? null;
  if (words[0] === 'live_app') return appNode(words);
  if (words[0] !== 'live_set') return null;
  let at = root(ctx.set);
  for (let i = 1; i < words.length; i++) {
    const next = children(ctx, at, words[i]);
    if (next == null) return null;
    at = Array.isArray(next) ? next[Number(words[++i])] : next;
    if (!at) return null;
  }
  return at;
}

function appNode(words) {
  const type = words.length === 1 ? 'Application' : words[1] === 'view' && words.length === 2 ? 'Application.View' : null;
  return type && { id: type === 'Application' ? 1 : 2, type, parent: 0, key: words.join(' '), list: false, props: {}, kids: {} };
}

export const pathOf = (ctx, node) => (node.type.startsWith('Application') ? node.key : livePath(ctx.set, node));

// ---------------------------------------------------------------- reading

const TRACK = (ctx, n) => {
  const regular = n.key === 'tracks';
  const isGroup = n.props.group;
  return {
    name: n.props.name, color: n.props.color, mute: n.props.mute, solo: n.props.solo, arm: n.props.arm, is_frozen: n.props.frozen,
    has_midi_input: +(regular && n.props.midi), has_audio_input: +!n.props.midi, has_midi_output: 0, has_audio_output: 1,
    is_foldable: +isGroup, is_grouped: +(n.props.memberOf != null), can_be_armed: +(regular && !isGroup), can_be_frozen: +regular,
    fold_state: 0, is_visible: 1, is_part_of_selection: 0, muted_via_solo: 0, implicit_arm: 0, back_to_arranger: +(playing(ctx, n) >= 0),
    playing_slot_index: playing(ctx, n), fired_slot_index: -1,
  };
};
const playing = (ctx, track) => ctx.transport.playing[track.id] ?? -1;

const CLIP = (ctx, n) => {
  const p = n.props;
  const region = clipRegion(n);
  const arranged = isArrangementClip(n);
  const slot = parentOf(ctx.set, n);
  const track = trackOf(ctx.set, n);
  const launched = !arranged && playing(ctx, track) === parentOf(ctx.set, slot).kids.clip_slots.indexOf(slot.id);
  const [loopStart, loopEnd] = p.looping ? [p.loop_start, p.loop_end] : [p.start_marker, p.end_marker];
  const played = launched ? ctx.transport.beats - (ctx.transport.launched[track.id] ?? 0) : 0;
  const isPlaying = launched && (p.looping || played < loopEnd - loopStart);
  return {
    name: p.name, color: p.color, length: region.end - region.start, looping: +p.looping, muted: p.muted,
    loop_start: loopStart, loop_end: loopEnd,
    playing_position: isPlaying ? loopStart + (played % (loopEnd - loopStart)) : loopStart,
    start_marker: p.start_marker, end_marker: p.end_marker, start_time: p.start_time ?? 0, end_time: p.end_time ?? region.end,
    signature_numerator: p.signature_numerator, signature_denominator: p.signature_denominator,
    is_midi_clip: +p.midi, is_audio_clip: +!p.midi, is_arrangement_clip: +arranged, is_session_clip: +!arranged, is_take_lane_clip: 0,
    is_playing: +isPlaying, is_triggered: 0, is_recording: 0, is_overdubbing: 0,
    has_envelopes: +(Object.keys(p.envelopes).length > 0), warping: p.midi ? 0 : +p.warping, has_groove: 0,
    ...(!p.midi && { file_path: p.file_path, warp_markers: warpMarkers(ctx) }),
  };
};

/** The simulated files were recorded at the first tempo of the Set, so each beat is as long as the next. Text, as in Live. */
const warpMarkers = (ctx) => JSON.stringify({ warp_markers: [0, 32].map((beat) => ({ sample_time: (beat * 60) / root(ctx.set).props.tempo, beat_time: beat })) });

const PARAMETER = (ctx, n) => {
  const p = n.props;
  return {
    name: p.name, original_name: p.original_name, value: p.value, min: p.min, max: p.max, default_value: p.min, is_quantized: +(p.items != null),
    is_enabled: +p.enabled, state: p.enabled ? 0 : 2, automation_state: automationState(ctx, n), display_value: display(n, p.value).number ?? p.value,
  };
};

/** 0 not automated, 1 automated, 2 automated but moved by hand since. */
export function automationState(ctx, param) {
  const track = trackOf(ctx.set, param);
  const slot = kid(ctx.set, track, 'clip_slots', playing(ctx, track));
  const clip = playing(ctx, track) >= 0 && slot && kid(ctx.set, slot, 'clip');
  const automated = track.props.lanes[param.id] || (clip && clip.props.envelopes[param.id]);
  return automated ? (param.props.overridden ? 2 : 1) : 0;
}

const SONG = (ctx, n) => ({
  ...n.props, is_playing: +ctx.transport.isPlaying, current_song_time: ctx.transport.time, start_time: ctx.transport.time, last_event_time: 80,
  can_undo: +ctx.canUndo(), can_redo: +ctx.canRedo(), back_to_arranger: +(Object.keys(ctx.transport.playing).length > 0),
  song_length: 96, metronome: 0, record_mode: 0, session_record: 0, scale_intervals: [0, 2, 4, 5, 7, 9, 11],
});

const FAMILIES = {
  Song: SONG, Track: TRACK, Clip: CLIP, DeviceParameter: PARAMETER,
  Device: (ctx, n) => ({ ...n.props }),
  Scene: (ctx, n) => ({ name: n.props.name, color: n.props.color ?? 0, is_empty: 0, is_triggered: 0, tempo_enabled: 0, time_signature_enabled: 0, tempo: -1, time_signature_numerator: -1, time_signature_denominator: -1 }),
  CuePoint: (ctx, n) => ({ ...n.props }),
  Chain: (ctx, n) => ({ choke_group: 0, ...n.props, muted_via_solo: 0, has_midi_input: 1, has_audio_input: 0 }),
  ClipSlot: (ctx, n) => ({ has_clip: +(kid(ctx.set, n, 'clip') != null), has_stop_button: 1, is_playing: 0, is_triggered: 0, is_recording: 0, is_group_slot: +trackOf(ctx.set, n).props.group, controls_other_clips: 0 }),
  'Application.View': (ctx) => ({ focused_document_view: ctx.view.document }),
  'Song.View': () => ({ follow_song: 0, draw_mode: 0 }),
};

/** All the plain properties of an object. */
export const properties = (ctx, node) => FAMILIES[family(node)]?.(ctx, node) ?? {};

/** Live's `get`: always a list. Undefined when the simulator does not have that property. */
export function getProperty(ctx, node, name) {
  const child = children(ctx, node, name);
  if (child !== undefined) return Array.isArray(child) ? idList(child) : one(child);
  if (name === 'canonical_parent') return one(parentOf(ctx.set, node));
  if (name === 'value_items' && node.type === 'DeviceParameter') return node.props.items ?? [];
  const value = properties(ctx, node)[name];
  return value === undefined ? undefined : [value].flat();
}

export const countChildren = (ctx, node, name) => [children(ctx, node, name) ?? []].flat().length;

// ---------------------------------------------------------------- changing

const WRITABLE = {
  Song: ['tempo', 'signature_numerator', 'signature_denominator', 'loop', 'loop_start', 'loop_length', 'current_song_time', 'start_time', 'back_to_arranger'],
  Track: ['name', 'color', 'mute', 'solo', 'arm'],
  Clip: ['name', 'color', 'looping', 'loop_start', 'loop_end', 'start_marker', 'end_marker', 'signature_numerator', 'signature_denominator', 'muted', 'warping'],
  DeviceParameter: ['value'], Scene: ['name', 'color'], Device: ['name'], Chain: ['name', 'mute', 'solo'], CuePoint: ['name'],
  'Song.View': ['selected_track', 'selected_scene', 'detail_clip', 'highlighted_clip_slot'],
};

/** Live's `set`. A value Live would refuse changes nothing and says nothing, as in Live. Returns false for an unknown property. */
export function setProperty(ctx, node, name, given) {
  const value = Array.isArray(given) && given.length === 1 ? given[0] : given;
  if (!WRITABLE[family(node)]?.includes(name)) return properties(ctx, node)[name] !== undefined;
  if (node.type === 'Song.View') {
    const target = resolve(ctx, Array.isArray(value) ? value.join(' ') : value);
    if (target) ctx.view[name] = target.id;
  } else if (node.type === 'Song' && /time$/.test(name)) ctx.transport.time = Math.max(0, Number(value));
  else if (node.type === 'Song' && name === 'back_to_arranger') ctx.transport.playing = {};
  else if (node.type === 'DeviceParameter') setParameter(ctx, node, Number(value));
  else if (acceptable(node, name, value)) node.props[name] = /^(looping|warping)$/.test(name) ? Boolean(value) : value;
  return true;
}

function acceptable(node, name, value) {
  if (name === 'tempo') return value >= 20 && value <= 999;
  if (name === 'loop_length') return value > 0;
  if (name === 'signature_denominator') return [1, 2, 4, 8, 16].includes(Number(value));
  return true;
}

/** Turn a knob. An automated parameter that is moved by hand stops following its automation. */
export function setParameter(ctx, param, value) {
  const { min, max, enabled, items } = param.props;
  if (!enabled || !(value >= min && value <= max)) return false;
  param.props.value = items ? Math.round(value) : value;
  if (automationState(ctx, param) === 1) param.props.overridden = true;
  return true;
}

const SONG_CALLS = {
  undo: (ctx) => ctx.undoStep(),
  redo: (ctx) => ctx.redoStep(),
  start_playing: (ctx) => { ctx.transport.isPlaying = true; },
  continue_playing: (ctx) => { ctx.transport.isPlaying = true; },
  stop_playing: (ctx) => { ctx.transport.isPlaying = false; },
  stop_all_clips: (ctx) => { ctx.transport.playing = {}; },
  create_scene: (ctx) => { addScene(ctx.set); return one(kids(ctx.set, root(ctx.set), 'scenes').at(-1)); },
};

function fire(ctx, slot) {
  const track = trackOf(ctx.set, slot);
  if (kid(ctx.set, slot, 'clip')) {
    ctx.transport.playing[track.id] = track.kids.clip_slots.indexOf(slot.id);
    ctx.transport.launched[track.id] = ctx.transport.beats;
  } else delete ctx.transport.playing[track.id];
  ctx.transport.isPlaying = true;
}

const emptyClip = (length) => ({ name: '', length });

function duplicateToSlot(ctx, slot, args) {
  const target = resolve(ctx, args.join(' '));
  const source = kid(ctx.set, slot, 'clip');
  if (target?.type !== 'ClipSlot' || !source) return;
  const copy = newClipInSlot(ctx.set, target, emptyClip(clipLength(source)));
  copy.props = structuredClone(source.props);
}

const CALLS = {
  Song: SONG_CALLS,
  Scene: { fire: (ctx, scene) => children(ctx, scene, 'clip_slots').forEach((slot) => fire(ctx, slot)) },
  ClipSlot: {
    fire: (ctx, slot) => fire(ctx, slot),
    stop: (ctx, slot) => { delete ctx.transport.playing[trackOf(ctx.set, slot).id]; },
    create_clip: (ctx, slot, length) => one(newClipInSlot(ctx.set, slot, emptyClip(length))),
    duplicate_clip_to: (ctx, slot, ...args) => duplicateToSlot(ctx, slot, args),
    delete_clip: (ctx, slot) => { const clip = kid(ctx.set, slot, 'clip'); if (clip) removeNode(ctx.set, clip); },
  },
  Clip: { fire: (ctx, clip) => { if (!isArrangementClip(clip)) fire(ctx, parentOf(ctx.set, clip)); } },
  Track: {
    stop_all_clips: (ctx, track) => { delete ctx.transport.playing[track.id]; },
    delete_clip: (ctx, track, ...ref) => { const clip = resolve(ctx, ref.join(' ')); if (clip) removeNode(ctx.set, clip); },
    create_midi_clip: (ctx, track, start, length) => one(placeInArrangement(ctx.set, track, clipProps(ctx.set, track, emptyClip(length)), Number(start), Number(length))),
    duplicate_clip_to_arrangement: (ctx, track, ...args) => duplicateToArrangement(ctx, track, args),
  },
  DeviceParameter: {
    str_for_value: (ctx, param, value) => display(param, Number(value)).text,
    re_enable_automation: (ctx, param) => { param.props.overridden = false; },
  },
};

function duplicateToArrangement(ctx, track, args) {
  const time = Number(args.at(-1));
  const source = resolve(ctx, args.slice(0, -1).join(' '));
  if (!source) return ['id', 0];
  const length = clipLength(source);
  const copy = placeInArrangement(ctx.set, track, structuredClone(source.props), time, length);
  if (!ctx.lockEnvelopes()) stampLanes(ctx.set, track, source.props.envelopes, time, time + length);
  return one(copy);
}

/** Live's `call`. Throws when the simulator does not have that function. */
export function callFunction(ctx, node, name, ...args) {
  const found = CALLS[family(node)]?.[name];
  if (!found) throw new Error(`the simulated Live does not do ${node.type}.${name}. Try this with the real Live`);
  return node.type === 'Song' ? found(ctx, ...args) : found(ctx, node, ...args);
}

/** The text of Live's `info`. */
export function info(ctx, node) {
  const kind = family(node);
  return [
    `id ${node.id}`, `type ${node.type}`,
    ...(LISTS[kind] ?? []).map((name) => `children ${name}`), ...(SINGLES[kind] ?? []).map((name) => `child ${name}`),
    ...Object.keys(properties(ctx, node)).map((name) => `property ${name}`),
    ...Object.keys(CALLS[kind] ?? {}).map((name) => `function ${name}`), 'done',
  ].join('\n');
}
