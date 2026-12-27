// A small model of Live's objects as plain data, so that a copy of it is one undo step.
// Every object has an id, a parent and named children, like Live's own object model.

import { stamp } from './events.mjs';

/** @typedef {{id:number, type:string, parent:number, key:string, list:boolean, props:Record<string,any>, kids:Record<string,any>}} Node */
/** @typedef {{nextId:number, root:number, nodes:Record<number,Node>}} SetData */

/** @returns {Node} */
export function addNode(set, parent, key, type, props = {}, { list = false, at = Infinity } = {}) {
  const node = { id: set.nextId++, type, parent: parent?.id ?? 0, key, list, props, kids: {} };
  set.nodes[node.id] = node;
  if (!parent) return node;
  if (list) (parent.kids[key] ??= []).splice(at, 0, node.id);
  else parent.kids[key] = node.id;
  return node;
}

export function removeNode(set, node) {
  for (const kid of Object.values(node.kids).flat()) if (set.nodes[kid]) removeNode(set, set.nodes[kid]);
  const parent = set.nodes[node.parent];
  if (parent) {
    if (node.list) parent.kids[node.key] = parent.kids[node.key].filter((id) => id !== node.id);
    else delete parent.kids[node.key];
  }
  delete set.nodes[node.id];
}

export const root = (set) => set.nodes[set.root];
export const kids = (set, node, key) => (node?.kids[key] === undefined ? [] : [node.kids[key]].flat().map((id) => set.nodes[id]));
export const kid = (set, node, key, index = 0) => kids(set, node, key)[index];
export const parentOf = (set, node) => set.nodes[node.parent];

/** The track that holds an object, or undefined for the song and scenes. */
export function trackOf(set, node) {
  let at = node;
  while (at && at.type !== 'Track') at = parentOf(set, at);
  return at;
}

/** Live's path, such as `live_set tracks 0 devices 1 parameters 5`. */
export function livePath(set, node) {
  const parent = parentOf(set, node);
  if (!parent) return 'live_set';
  const index = node.list ? ` ${parent.kids[node.key].indexOf(node.id)}` : '';
  return `${livePath(set, parent)} ${node.key}${index}`;
}

// ---------------------------------------------------------------- building the Set

const MIXER = [['volume', 'Volume'], ['panning', 'Pan']];

function addParam(set, parent, key, spec, list = true) {
  return addNode(set, parent, key, 'DeviceParameter', {
    name: spec.name, original_name: spec.name, value: spec.value, min: spec.min, max: spec.max,
    unit: spec.unit ?? '', items: spec.items ?? null, enabled: true, overridden: false,
  }, { list });
}

function addMixer(set, holder, type, volume, sends) {
  const mixer = addNode(set, holder, 'mixer_device', type);
  const level = { min: 0, max: 1, unit: 'gain' };
  addParam(set, mixer, 'volume', { ...level, name: 'Volume', value: volume }, false);
  addParam(set, mixer, 'panning', { name: 'Pan', value: 0, min: -1, max: 1, unit: 'pan' }, false);
  mixer.kids.sends = [];
  for (const name of sends) addParam(set, mixer, 'sends', { ...level, name, value: 0 });
}

function addDevices(set, holder, specs = []) {
  holder.kids.devices = [];
  for (const spec of specs) {
    const device = addNode(set, holder, 'devices', DEVICE_TYPES[spec.kind] ?? 'Device', {
      name: spec.name ?? spec.label, class_name: spec.kind, class_display_name: spec.label, type: spec.type,
      can_have_chains: spec.chains ? 1 : 0, can_have_drum_pads: spec.kind === 'DrumGroupDevice' ? 1 : 0, is_active: 1, ...spec.settings,
    }, { list: true });
    device.kids.parameters = [];
    for (const param of spec.params) addParam(set, device, 'parameters', param);
    for (const chainSpec of spec.chains ?? []) {
      const chain = addNode(set, device, 'chains', chainSpec.note == null ? 'Chain' : 'DrumChain', {
        name: chainSpec.name, ...(chainSpec.note != null && { in_note: chainSpec.note, out_note: chainSpec.note }), mute: 0, solo: 0, color: 16749734,
      }, { list: true });
      addMixer(set, chain, 'ChainMixerDevice', 0.85, []);
      addDevices(set, chain, chainSpec.devices);
    }
  }
}
const DEVICE_TYPES = { DrumGroupDevice: 'RackDevice', AudioEffectGroupDevice: 'RackDevice', PluginDevice: 'PluginDevice', OriginalSimpler: 'SimplerDevice' };

/** Properties of a new clip. Times are beats. */
export function clipProps(set, track, spec) {
  const { num, den } = songMeter(set);
  return {
    name: spec.name ?? '', color: spec.color ?? track.props.color, midi: Boolean(track.props.midi),
    looping: spec.looping ?? true, loop_start: 0, loop_end: spec.length, start_marker: 0, end_marker: spec.length,
    signature_numerator: spec.meter?.num ?? num, signature_denominator: spec.meter?.den ?? den,
    warping: spec.warping ?? true, muted: 0, notes: spec.notes ?? [], envelopes: spec.envelopes ?? {},
    ...(!track.props.midi && { file_path: spec.file ?? `/Curve demo/${spec.name || 'Audio'}.wav` }),
  };
}

/** Find a parameter from a short name inside a track: `volume`, `pan`, `send0`, `d1/p2`, `d0/c1/volume`. */
export function paramInTrack(set, track, text) {
  const parts = text.split('/');
  const last = parts.pop();
  let at = track;
  for (const part of parts) {
    const m = /^(d|c|rc)(\d+)$/.exec(part);
    at = m && at && kid(set, at, { d: 'devices', c: 'chains', rc: 'return_chains' }[m[1]], Number(m[2]));
    if (!at) return undefined;
  }
  const p = /^p(\d+)$/.exec(last);
  if (p) return kid(set, at, 'parameters', Number(p[1]));
  const mixer = kid(set, at, 'mixer_device');
  if (last === 'volume') return kid(set, mixer, 'volume');
  if (last === 'pan') return kid(set, mixer, 'panning');
  const send = /^send(\d+)$/.exec(last);
  return send ? kid(set, mixer, 'sends', Number(send[1])) : undefined;
}

/** A device or chain by its place in Live's lists: `t0/d0/c1`, where Producer Pal says `t0/d0/pD1/c0`. */
export function plainPath(set, node) {
  if (node.type === 'Track') return shortPath(set, node);
  const parent = parentOf(set, node);
  return `${plainPath(set, parent)}/${SHORT[node.key]}${parent.kids[node.key].indexOf(node.id)}`;
}

/** A parameter's address as Curve writes it, such as `t0/d1/p5` or `t0/volume`. */
export function paramKey(set, param) {
  const holder = parentOf(set, param);
  if (param.key === 'parameters') return `${plainPath(set, holder)}/p${holder.kids.parameters.indexOf(param.id)}`;
  const name = { volume: 'volume', panning: 'pan' }[param.key] ?? `send${holder.kids.sends.indexOf(param.id)}`;
  return `${plainPath(set, parentOf(set, holder))}/${name}`;
}

const NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Live's note names, where middle C (60) is C3. */
export const noteName = (n) => `${NOTES[n % 12]}${Math.floor(n / 12) - 2}`;
export function noteNumber(name) {
  const [, letter, sharp, octave] = /^([A-G])([b#]?)(-?\d+)$/.exec(name);
  return NOTES.indexOf(letter) + { b: -1, '#': 1, '': 0 }[sharp] + (Number(octave) + 2) * 12;
}
export const chainsOnPad = (set, rack, note) => kids(set, rack, 'chains').filter((c) => c.props.in_note === note);

const SHORT = { devices: 'd', chains: 'c', return_chains: 'rc' };

/** Producer Pal's path: `t0`, `rt1`, `mt`, `s3`, `t0/s3`, `t0/d1/c0`, or `t0[5|1]` through `position`. */
export function shortPath(set, node, position = String) {
  const parent = parentOf(set, node);
  const index = node.list ? parent.kids[node.key].indexOf(node.id) : 0;
  if (node.key === 'tracks') return `t${index}`;
  if (node.key === 'return_tracks') return `rt${index}`;
  if (node.key === 'master_track') return 'mt';
  if (node.key === 'scenes') return `s${index}`;
  if (node.key === 'clip_slots') return `${shortPath(set, parent)}/s${index}`;
  if (node.key === 'clip') return shortPath(set, parent);
  if (node.key === 'arrangement_clips') return `${shortPath(set, parent)}[${position(node.props.start_time)}]`;
  if (node.type === 'DrumChain') {
    const pad = chainsOnPad(set, parent, node.props.in_note);
    return `${shortPath(set, parent)}/p${noteName(node.props.in_note)}/c${pad.indexOf(node)}`;
  }
  return `${shortPath(set, parent)}/${SHORT[node.key]}${index}`;
}

function eventsById(set, track, named = {}) {
  return Object.fromEntries(Object.entries(named).map(([name, events]) => [paramInTrack(set, track, name).id, structuredClone(events)]));
}

const COLORS = [16725558, 16753961, 8237133, 10208397, 5480591, 13408551];

/** @param {ReturnType<import('./demo-set.mjs').demoSet>} demo @param {number} firstId @returns {SetData} */
export function buildSet(demo, firstId) {
  /** @type {SetData} */
  const set = { nextId: firstId, root: 0, nodes: {} };
  const song = addNode(set, null, 'live_set', 'Song', {
    name: demo.name, tempo: demo.tempo, signature_numerator: demo.meter.num, signature_denominator: demo.meter.den,
    loop: demo.loop.on ? 1 : 0, loop_start: demo.loop.start, loop_length: demo.loop.length, scale_mode: 0, root_note: 0, scale_name: 'Major',
  });
  set.root = song.id;
  addNode(set, song, 'view', 'Song.View');
  Object.assign(song.kids, { tracks: [], return_tracks: [], scenes: [], cue_points: [] });
  for (const name of demo.scenes) addNode(set, song, 'scenes', 'Scene', { name, color: null }, { list: true });
  for (const [name, time] of demo.locators) addNode(set, song, 'cue_points', 'CuePoint', { name, time }, { list: true });
  const sends = demo.returns.map((r) => r.name);
  demo.tracks.forEach((spec, i) => addTrack(set, song, 'tracks', spec, COLORS[i % COLORS.length], sends));
  demo.returns.forEach((spec, i) => addTrack(set, song, 'return_tracks', spec, COLORS[(i + 4) % COLORS.length], sends));
  addTrack(set, song, 'master_track', demo.main, 12632256, []);
  return set;
}

function addTrack(set, song, key, spec, color, sends) {
  const track = addNode(set, song, key, 'Track', {
    name: spec.name, color, midi: spec.midi ?? false, group: spec.group ?? false,
    memberOf: spec.memberOf == null ? null : song.kids.tracks[spec.memberOf], mute: 0, solo: 0, arm: 0, frozen: 0, lanes: {},
  }, { list: key !== 'master_track' });
  addNode(set, track, 'view', 'Track.View');
  addMixer(set, track, 'MixerDevice', spec.volume, sends);
  addDevices(set, track, spec.devices);
  track.kids.clip_slots = [];
  track.kids.arrangement_clips = [];
  if (key === 'tracks') for (let i = 0; i < song.kids.scenes.length; i++) addNode(set, track, 'clip_slots', 'ClipSlot', {}, { list: true });
  track.props.lanes = eventsById(set, track, spec.lanes);
  for (const c of spec.session ?? []) {
    const props = clipProps(set, track, { ...c, envelopes: eventsById(set, track, c.envelopes) });
    addNode(set, kid(set, track, 'clip_slots', c.slot), 'clip', 'Clip', props);
  }
  for (const c of spec.arrangement ?? []) addArrangementClip(set, track, clipProps(set, track, c), c.start, c.length);
}

// ---------------------------------------------------------------- clips

export const songMeter = (set) => ({ num: root(set).props.signature_numerator, den: root(set).props.signature_denominator });
export const isArrangementClip = (clip) => clip.key === 'arrangement_clips';
export const clipMeter = (clip) => ({ num: clip.props.signature_numerator, den: clip.props.signature_denominator });

/** Start and end of what a clip plays, in the clip's own time. */
export function clipRegion({ props: p }) {
  return p.looping ? { start: p.loop_start, end: p.loop_end } : { start: p.start_marker, end: p.end_marker };
}

export function clipLength(clip) {
  if (isArrangementClip(clip)) return clip.props.end_time - clip.props.start_time;
  const { start, end } = clipRegion(clip);
  return end - start;
}

function addArrangementClip(set, track, props, start, length) {
  const clips = kids(set, track, 'arrangement_clips');
  const after = clips.findIndex((c) => c.props.start_time >= start);
  return addNode(set, track, 'arrangement_clips', 'Clip', { ...props, envelopes: {}, start_time: start, end_time: start + length }, { list: true, at: after < 0 ? Infinity : after });
}

/** Clear a time span the way Live does when a clip lands on others: trim, cut in two, or remove them. */
function clearSpan(set, track, start, end) {
  for (const clip of kids(set, track, 'arrangement_clips')) {
    const { start_time: s, end_time: e } = clip.props;
    if (e <= start || s >= end) continue;
    if (s >= start && e <= end) removeNode(set, clip);
    else if (s >= start) trimStart(clip, end);
    else {
      if (e > end) trimStart(addArrangementClip(set, track, structuredClone(clip.props), s, e - s), end);
      trimEnd(clip, start);
    }
  }
  track.kids.arrangement_clips.sort((a, b) => set.nodes[a].props.start_time - set.nodes[b].props.start_time);
}

function trimStart(clip, start) {
  moveContentStart(clip, start - clip.props.start_time);
  clip.props.start_time = start;
}

function moveContentStart(clip, beats) {
  clip.props.start_marker += beats;
  if (!clip.props.looping) clip.props.loop_start = clip.props.start_marker;
}

function trimEnd(clip, end) {
  clip.props.end_time = end;
  if (!clip.props.looping) {
    clip.props.end_marker = clip.props.start_marker + end - clip.props.start_time;
    clip.props.loop_end = clip.props.end_marker;
  }
}

/** Put a new clip in the arrangement, over whatever was there. */
export function placeInArrangement(set, track, props, start, length) {
  clearSpan(set, track, start, start + length);
  return addArrangementClip(set, track, props, start, length);
}

/** Copy envelopes into the track's lanes over a span, as Live does when such a clip lands there. */
export function stampLanes(set, track, envelopes, start, end) {
  for (const [id, events] of Object.entries(envelopes)) {
    track.props.lanes[id] = stamp(track.props.lanes[id], events, start, end, set.nodes[id].props.value);
  }
}

/** Cut an arrangement clip. The first piece keeps its id. Lanes do not change. */
export function splitClip(set, clip, time) {
  const track = trackOf(set, clip);
  const { start_time: start, end_time: end } = clip.props;
  const rest = addArrangementClip(set, track, structuredClone(clip.props), time, end - time);
  moveContentStart(rest, time - start);
  trimEnd(clip, time);
  return rest;
}

export function newClipInSlot(set, slot, spec) {
  const old = kid(set, slot, 'clip');
  if (old) removeNode(set, old);
  return addNode(set, slot, 'clip', 'Clip', clipProps(set, trackOf(set, slot), spec));
}

export function addScene(set) {
  const song = root(set);
  addNode(set, song, 'scenes', 'Scene', { name: '', color: null }, { list: true });
  for (const track of kids(set, song, 'tracks')) addNode(set, track, 'clip_slots', 'ClipSlot', {}, { list: true });
}

// ---------------------------------------------------------------- how Live shows a value

const trim = (n, places) => n.toFixed(places);

/** Live's text for a raw value, with the number and unit Producer Pal reads from that text. */
export function display(param, raw) {
  const { min, max, unit, items } = param.props;
  if (items) return { text: items[Math.round(raw)] ?? '' };
  if (unit === '%') return withUnit(Math.round(raw * 1000) / 10, 1, '%');
  if (unit === 'pan') {
    const side = Math.round(raw * 50);
    return { text: side === 0 ? 'C' : `${Math.abs(side)}${side < 0 ? 'L' : 'R'}`, number: side / 50, unit: 'pan' };
  }
  if (unit === 'gain') return raw <= 0 ? { text: '-inf dB', number: -70, unit: 'dB' } : withUnit(gainDb(raw), 1, 'dB');
  if (unit === 'Hz') return hertz(20 * 1000 ** ((raw - min) / (max - min)));
  if (unit === 'ms') return withUnit(0.5 * 500 ** raw, 1, 'ms');
  if (unit === 'dB') return withUnit(raw, 1, 'dB');
  if (unit === 'st') return { text: `${raw > 0 ? '+' : ''}${Math.round(raw)} st`, number: Math.round(raw), unit: 'semitones' };
  return { text: String(Math.round(raw)), number: Math.round(raw) };
}

const withUnit = (value, places, unit) => ({ text: `${trim(value, places)} ${unit}`, number: Number(trim(value, places)), unit });

function hertz(f) {
  if (f < 1000) return withUnit(f, 1, 'Hz');
  return { text: `${trim(f / 1000, 2)} kHz`, number: Math.round(Number(trim(f / 1000, 2)) * 1000), unit: 'Hz' };
}

/** Live's fader: 0.85 is 0 dB, 1 is +6 dB, and it falls faster near the bottom. */
export function gainDb(raw) {
  if (raw <= 0) return -70;
  return raw >= 0.4 ? 40 * (raw - 0.85) : Math.max(-70, -18 - 52 * (1 - raw / 0.4) ** 1.2);
}
