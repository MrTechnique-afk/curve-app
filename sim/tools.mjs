// The requests of Curve, acting on the simulated objects. Most argument names, results and messages follow
// Producer Pal 2.6.1, and the ones Curve uses are also those of its own control surface (remote-script/Curve).
// Anything the simulator does not do is an error that says so.

import { eventsFromNotation } from './events.mjs';
import {
  callFunction, countChildren, getProperty, info, isDevice, pathOf, resolve, setProperty, automationState,
} from './live-objects.mjs';
import {
  addScene, clipLength, clipMeter, clipRegion, display, isArrangementClip, kid, kids, livePath, newClipInSlot, parentOf, placeInArrangement,
  clipProps, removeNode, root, shortPath, songMeter, splitClip, stampLanes, trackOf, addNode, chainsOnPad, noteName, noteNumber, plainPath,
} from './model.mjs';
import { SCRIPT_VERSION } from '../live/api.mjs';
import { formatBarBeat, formatDuration, parseBarBeat, parseDuration, parseEnvelopeLines, parseNotation } from './text.mjs';

const notSimulated = (what) => new Error(`the simulated Live does not do this: ${what}. Try it with the real Live`);
const joinDetail = (entry, message) => { entry.detail = entry.detail ? `${entry.detail}; ${message}` : message; };
const listOf = (text) => String(text).split(',').map((s) => s.trim()).filter(Boolean);
const idOf = (node) => String(node.id);
const has = (include, ...names) => include?.some((i) => i === '*' || names.includes(i)) ?? false;
const hexColor = (n) => `#${Number(n).toString(16).padStart(6, '0').toUpperCase()}`;

const pathText = (ctx, node) => shortPath(ctx.set, node, (beats) => formatBarBeat(beats, songMeter(ctx.set)));

// ---------------------------------------------------------------- finding what a call names

const SEGMENT = { d: 'devices', c: 'chains', rc: 'return_chains' };

/** The object at a Producer Pal path, or null. */
export function atPath(ctx, path) {
  const { set } = ctx;
  const song = root(set);
  const text = path.trim();
  const arranged = /^t(\d+)\[(.+)\]$/.exec(text);
  if (arranged) {
    const start = parseBarBeat(arranged[2], songMeter(set));
    return kids(set, kid(set, song, 'tracks', Number(arranged[1])), 'arrangement_clips').find((c) => Math.abs(c.props.start_time - start) < 0.001) ?? null;
  }
  const [first, ...rest] = text.split('/');
  const m = /^(?:(rt|t|s)(\d+)|(mt))$/.exec(first);
  if (!m) throw new Error(`invalid path "${path}"`);
  let at = m[3] ? kid(set, song, 'master_track') : kid(set, song, { rt: 'return_tracks', t: 'tracks', s: 'scenes' }[m[1]], Number(m[2]));
  let padChains = null;
  for (const part of rest) {
    const pad = /^p([A-G][b#]?-?\d+)$/.exec(part);
    if (pad) {
      padChains = chainsOnPad(set, at, noteNumber(pad[1]));
      continue;
    }
    const slot = /^s(\d+)$/.exec(part);
    if (padChains) {
      at = padChains[Number(/^c(\d+)$/.exec(part)?.[1])];
      padChains = null;
      continue;
    }
    const step = /^(d|c|rc)(\d+)$/.exec(part);
    if (!slot && !step) throw notSimulated(`the path "${path}"`);
    at = at && (slot ? kid(set, at, 'clip_slots', Number(slot[1])) : kid(set, at, SEGMENT[step[1]], Number(step[2])));
  }
  const chain = /\/d\d+\/c\d+/.test(text) ? drumChainOf(set, at) : null;
  if (chain) ctx.warnings.push(`${shortPath(set, chain)} is the preferred spelling for this drum chain: the pad's pitch is the note that plays it, so paths line up with the notes in a clip. A rack numbers its chains in creation order where a pad numbers its own layers, so a rack-relative index names a different chain as soon as a pad holds more than one.`);
  if (padChains) throw notSimulated(`the path "${path}", which names a drum pad`);
  return at ?? null;
}

function drumChainOf(set, node) {
  let at = node;
  while (at && at.type !== 'DrumChain') at = parentOf(set, at);
  return at;
}

const KIND = (node) => (isDevice(node) ? 'device' : { DeviceParameter: 'device parameter', DrumChain: 'chain', Chain: 'chain', Song: null }[node.type] ?? node.type.toLowerCase());

/** @returns {{node:any}|{name:object, detail:string}} */
function find(ctx, kind, { id, path }, writing = false) {
  if (id != null) {
    const node = /^\d+$/.test(id) ? ctx.set.nodes[Number(id)] : null;
    if (!node) return { name: { id }, detail: `id "${id}" does not exist` };
    if (KIND(node) !== kind) return { name: { id }, detail: `${pathText(ctx, node)} (id ${id}) is not a ${kind} (found ${KIND(node)})` };
    return { node };
  }
  let node = atPath(ctx, path);
  if (kind === 'clip' && node?.type === 'ClipSlot') node = kid(ctx.set, node, 'clip');
  if (node && KIND(node) === kind) return { node };
  const scene = kind === 'clip' && !writing && /^t\d+\/s(\d+)$/.exec(path)?.[1];
  if (scene && Number(scene) >= kids(ctx.set, root(ctx.set), 'scenes').length) return { name: { path }, detail: `no scene at "s${scene}"` };
  const nothing = kind === 'clip' ? (writing || /\[/.test(path) ? `no clip at path "${path}"` : `no clip at ${path}`)
    : `nothing at path "${path}"${kind === 'track' ? '; ppal-create-track adds tracks' : ''}`;
  return { name: { path }, detail: nothing };
}

const EXAMPLES = {
  track: 'path: "t0"; ppal-read-live-set (include tracks) lists them',
  clip: 'path: "t0/s0"; ppal-read-track (include session-clips or arrangement-clips) lists them',
  device: 'path: "t0/d0"; ppal-read-track (include devices) lists them',
};

/** Every object the call names, as nodes or reasons why not. */
function findAll(ctx, kind, args, writing = false) {
  const wanted = [...listOf(args.id ?? '').map((id) => ({ id })), ...listOf(args.path ?? '').map((path) => ({ path }))];
  if (wanted.length === 0) throw new Error(`id or path is required, e.g. ${EXAMPLES[kind]}`);
  return wanted.map((w) => find(ctx, kind, w, writing));
}

function findOne(ctx, kind, args) {
  const found = findAll(ctx, kind, args)[0];
  if (!found.node) throw new Error(found.detail);
  return found.node;
}

/** One entry on its own, several as a list; one that failed on its own is an error. */
function settle(entries) {
  if (entries.length === 1 && entries[0].ok === false) throw new Error(entries[0].detail);
  if (entries.length > 1 && entries.every((e) => e.ok === false)) throw new Error(entries.map((e) => e.detail).join('; '));
  return entries.length === 1 ? entries[0] : entries;
}

// ---------------------------------------------------------------- reading

function readLiveSet(ctx, { include = [] }) {
  const { set } = ctx;
  const song = root(set);
  const p = song.props;
  const out = { ...(p.name && { name: p.name }), tempo: p.tempo, timeSignature: `${p.signature_numerator}/${p.signature_denominator}` };
  const scenes = kids(set, song, 'scenes');
  if (has(include, 'scenes')) out.scenes = scenes.map((s, i) => ({ id: idOf(s), path: `s${i}`, name: s.props.name || String(i + 1), clipCount: clipsInScene(ctx, i) }));
  else out.sceneCount = scenes.length;
  if (ctx.transport.isPlaying) out.isPlaying = true;
  const tracks = kids(set, song, 'tracks');
  const returns = kids(set, song, 'return_tracks');
  if (has(include, 'tracks')) {
    out.tracks = tracks.map((t) => trackEntry(ctx, t, include));
    out.returnTracks = returns.map((t) => trackEntry(ctx, t, include));
    out.mainTrack = trackEntry(ctx, kid(set, song, 'master_track'), include);
  } else Object.assign(out, { regularTrackCount: tracks.length, returnTrackCount: returns.length });
  if (has(include, 'locators')) out.locators = kids(set, song, 'cue_points').map((c) => ({ id: idOf(c), name: c.props.name, time: formatBarBeat(c.props.time, songMeter(set)), position: `loc:${c.props.name}` }));
  return out;
}

const clipsInScene = (ctx, i) => kids(ctx.set, root(ctx.set), 'tracks').filter((t) => kid(ctx.set, kid(ctx.set, t, 'clip_slots', i), 'clip')).length;

const sessionClips = (ctx, track) => kids(ctx.set, track, 'clip_slots').map((s) => kid(ctx.set, s, 'clip')).filter(Boolean);

function trackEntry(ctx, track, include) {
  const { set } = ctx;
  const p = track.props;
  const regular = track.key === 'tracks';
  const out = { id: idOf(track), path: pathText(ctx, track), ...(regular && { type: p.midi ? 'midi' : 'audio' }), name: p.name };
  if (has(include, 'color')) out.color = hexColor(p.color);
  if (p.group) out.isGroup = true;
  if (p.memberOf != null) out.isGroupMember = true;
  const instrument = kids(set, track, 'devices').find((d) => d.props.type === 1);
  if (instrument) out.instrument = deviceTitle(instrument);
  if (has(include, 'mixer')) Object.assign(out, mixerEntry(ctx, track));
  if (p.memberOf != null) out.groupId = String(p.memberOf);
  if (regular) Object.assign(out, clipLists(ctx, track, include));
  const devices = kids(set, track, 'devices');
  if (has(include, 'devices')) out.devices = devices.map((d) => deviceEntry(ctx, d, include.filter((i) => i !== '*')));
  else out.deviceCount = devices.length;
  const slot = ctx.transport.playing[track.id];
  if (slot != null) out.playingSlotIndex = slot;
  const rack = has(include, 'drum-map') && devices.find((d) => d.props.class_name === 'DrumGroupDevice');
  if (rack) {
    out.drumMap = Object.fromEntries(kids(set, rack, 'chains').map((c) => [noteName(c.props.in_note), c.props.name]));
    out.drumRackPath = pathText(ctx, rack);
  }
  return out;
}

const deviceTitle = (d) => (d.props.name !== d.props.class_display_name ? `${d.props.name} (${d.props.class_display_name})` : d.props.name);

function clipLists(ctx, track, include) {
  const session = sessionClips(ctx, track);
  const arranged = kids(ctx.set, track, 'arrangement_clips');
  const entry = (c) => { const { type, ...rest } = clipEntry(ctx, c, include); return rest; };
  const { group } = track.props;
  return {
    ...(has(include, 'session-clips') ? { sessionClips: session.map(entry) } : !group && { sessionClipCount: session.length }),
    ...(!group && (has(include, 'arrangement-clips') ? { arrangementClips: arranged.map(entry) } : { arrangementClipCount: arranged.length })),
  };
}

const round = (n, places) => Number(n.toFixed(places));
const gain = (param) => display(param, param.props.value).number;

function mixerEntry(ctx, track) {
  const { set } = ctx;
  const mixer = kid(set, track, 'mixer_device');
  const volume = kid(set, mixer, 'volume');
  const pan = kid(set, mixer, 'panning');
  const sends = kids(set, mixer, 'sends');
  const returns = kids(set, root(set), 'return_tracks');
  const out = { gainDb: gain(volume), pan: round(pan.props.value, 2) };
  if (sends.length) out.sends = sends.map((s, i) => ({ gainDb: gain(s), return: returns[i].props.name, returnId: idOf(returns[i]) }));
  const automated = [['gainDb', volume], ['pan', pan], ...sends.map((s, i) => [`sends[${i}]`, s])]
    .map(([name, param]) => [name, automationState(ctx, param)]).filter(([, state]) => state > 0)
    .map(([name, state]) => (state === 2 ? `${name} (overridden)` : name));
  if (automated.length) out.automation = automated;
  return out;
}

function readTrack(ctx, args) {
  return settle(findAll(ctx, 'track', args).map((f) => (f.node ? trackEntry(ctx, f.node, args.include ?? []) : { ...f.name, ok: false, detail: f.detail })));
}

const DEVICE_KIND = { 1: 'instrument', 2: 'audio-effect', 4: 'midi-effect' };

function deviceEntry(ctx, device, include, { search, depth = 0 } = {}) {
  const { set } = ctx;
  const p = device.props;
  const drum = p.class_name === 'DrumGroupDevice';
  const out = { id: idOf(device), path: pathText(ctx, device), type: drum ? 'drum-rack' : p.can_have_chains ? `${DEVICE_KIND[p.type]}-rack` : `${DEVICE_KIND[p.type]}: ${p.class_display_name}` };
  if (p.name !== p.class_display_name) out.name = p.name;
  if (!p.is_active) out.deactivated = true;
  if (has(include, 'chains') && p.can_have_chains) Object.assign(out, drum ? { drumPads: drumPads(ctx, device, include, depth) } : { chains: kids(set, device, 'chains').map((c) => chainEntry(ctx, c, include, depth)) });
  if (has(include, 'params', 'param-values')) out.parameters = paramList(ctx, device, include, search);
  return out;
}

/** A rack's chain. Its devices are only counted until maxDepth lets the read go that far. */
function chainEntry(ctx, chain, include, depth) {
  const drum = chain.type === 'DrumChain';
  const nested = include.filter((i) => !/^param/.test(i));
  const devices = kids(ctx.set, chain, 'devices');
  return {
    id: idOf(chain), path: pathText(ctx, chain), type: drum ? 'drum-chain' : 'chain', name: chain.props.name, color: hexColor(chain.props.color),
    ...(drum && { mappedPitch: noteName(chain.props.out_note) }),
    ...(depth > 0 ? { devices: devices.map((d) => deviceEntry(ctx, d, nested, { depth: depth - 1 })) } : { deviceCount: devices.length }),
  };
}

function drumPads(ctx, rack, include, depth) {
  const notes = [...new Set(kids(ctx.set, rack, 'chains').map((c) => c.props.in_note))];
  return notes.map((note) => {
    const chains = chainsOnPad(ctx.set, rack, note);
    const pitch = noteName(note);
    return { path: `${pathText(ctx, rack)}/p${pitch}`, name: chains[0].props.name, pitch, chains: chains.map((c) => chainEntry(ctx, c, include, depth)) };
  });
}

/** Settings Producer Pal lists among the parameters although Live has no parameter for them. They have no id. */
const SETTINGS = {
  Compressor2: { sidechainSourceTrackId: null, sidechainChannel: null },
  OriginalSimpler: { playbackMode: 'classic', slicingPlaybackMode: 'mono', retrigger: false, voices: 8, multiSampleMode: false },
};

function paramList(ctx, device, include, search) {
  const wanted = (name) => !search || name.toLowerCase().includes(search.toLowerCase());
  const params = kids(ctx.set, device, 'parameters').filter((p) => wanted(p.props.name));
  const settings = Object.entries(SETTINGS[device.props.class_name] ?? {}).filter(([name]) => wanted(name)).map(([name, value]) => ({ name, value }));
  return [...settings, ...params.map((p) => (has(include, 'param-values') ? paramEntry(ctx, p) : { id: idOf(p), name: p.props.name }))];
}

function paramEntry(ctx, param) {
  const { name, value, min, max, items, enabled } = param.props;
  const out = { id: idOf(param), name };
  if (items) {
    out.value = items[value];
    if (items.join() !== 'Off,On') out.options = items;
  } else {
    const [now, low, high] = [value, min, max].map((raw) => display(param, raw));
    Object.assign(out, { value: now.number, min: low.number, max: high.number, ...(now.unit && { unit: now.unit }) });
  }
  if (!enabled) Object.assign(out, { enabled: false, state: 'disabled' });
  const automation = [null, 'active', 'overridden'][automationState(ctx, param)];
  if (automation) out.automation = automation;
  return out;
}

function readDevice(ctx, args) {
  if (args.paramOffset) throw notSimulated('paramOffset');
  return deviceEntry(ctx, findOne(ctx, 'device', args), args.include ?? [], { search: args.paramSearch, depth: args.maxDepth ?? 0 });
}

const ARRANGEMENT_NOTE = "Live doesn't give an arrangement clip envelopes of its own: its automation lives in the track's automation lane. Automate a session clip and duplicate that to the arrangement.";

function clipEntry(ctx, clip, include) {
  const { props: p } = clip;
  const arranged = isArrangementClip(clip);
  const meter = clipMeter(clip);
  const out = { id: idOf(clip), type: p.midi ? 'midi' : 'audio', ...(p.name && { name: p.name }) };
  if (has(include, 'color')) out.color = hexColor(p.color);
  if (getProperty(ctx, clip, 'is_playing')[0]) out.playing = true;
  if (p.muted) out.muted = true;
  if (!arranged && Object.keys(p.envelopes).length) out.envs = true;
  out.path = pathText(ctx, clip);
  if (arranged) out.arrangementLength = formatDuration(clipLength(clip), songMeter(ctx.set));
  if (has(include, 'timing')) {
    const { start, end } = clipRegion(clip);
    Object.assign(out, { timeSignature: `${meter.num}/${meter.den}`, looping: p.looping, start: formatBarBeat(start, meter), end: formatBarBeat(end, meter), length: formatDuration(end - start, meter) });
    if (Math.abs(p.start_marker - start) > 0.001) out.firstStart = formatBarBeat(p.start_marker, meter);
  }
  if (has(include, 'notes') && p.midi) out.notes = p.notes.map(([pitch, t, length, velocity]) => ({ time: t * (4 / meter.den), pitch, length: length * (4 / meter.den), velocity }));
  if (has(include, 'envelopes')) out.envelopes = arranged ? ARRANGEMENT_NOTE : clipEnvelopes(ctx, clip);
  return out;
}

function clipEnvelopes(ctx, clip) {
  return automatable(ctx, trackOf(ctx.set, clip)).filter((param) => clip.props.envelopes[param.id]).map((param) => {
    const events = clip.props.envelopes[param.id].map(({ time, value, curve }) => ({ time, value, ...(curve && { coefficients: curve }) }));
    return { id: idOf(param), parameter: param.props.name, eventCount: events.length, events };
  });
}

/** Every parameter a track's clips can automate, in the order Producer Pal lists them. */
export function automatable(ctx, holder) {
  const { set } = ctx;
  const mixer = kid(set, holder, 'mixer_device');
  const own = [kid(set, mixer, 'volume'), kid(set, mixer, 'panning'), ...kids(set, mixer, 'sends')];
  return [...own, ...kids(set, holder, 'devices').flatMap((d) => [...kids(set, d, 'parameters'), ...kids(set, d, 'chains').flatMap((c) => automatable(ctx, c))])];
}

function readClip(ctx, args) {
  const include = args.include ?? [];
  return settle(findAll(ctx, 'clip', args).map((f) => (f.node ? clipEntry(ctx, f.node, include) : { ...f.name, ok: false, detail: f.detail })));
}

// ---------------------------------------------------------------- creating and changing clips

function parseMeter(text) {
  const m = /^(\d+)\/(\d+)$/.exec(text);
  if (!m) throw new Error('Time signature must be in format "n/m" (e.g. "4/4")');
  return { num: Number(m[1]), den: Number(m[2]) };
}

function parseColor(text) {
  if (!/^#[0-9a-f]{6}$/i.test(text)) throw new Error(`invalid color "${text}" - expected "#RRGGBB"`);
  return Number.parseInt(text.slice(1), 16);
}

function createClip(ctx, args) {
  refuse(args, ['path', 'name', 'color', 'timeSignature', 'length', 'looping']);
  if (!args.path) throw new Error('path is required — "t0/s1" for a clip slot, or "t0[5|1]" for the arrangement');
  const meter = args.timeSignature ? parseMeter(args.timeSignature) : songMeter(ctx.set);
  const spec = {
    name: args.name ?? '', meter, looping: args.looping ?? true, length: args.length ? parseDuration(args.length, meter) : (meter.num * 4) / meter.den,
    ...(args.color && { color: parseColor(args.color) }),
  };
  if (!(spec.length > 0)) throw new Error('length must be greater than 0');
  return settle(listOf(args.path).map((path) => createOne(ctx, path, spec)));
}

function createOne(ctx, path, spec) {
  const m = /^t(\d+)(?:\/s(\d+)|\[(.+)\])$/.exec(path);
  if (/^rt\d+\/s/.test(path)) throw new Error(`invalid path "${path}" - return-track clips need Live 13`);
  if (!m) throw new Error(`invalid path "${path}": expected a clip slot like "t0/s0" or an arrangement position like "t0[5|1]"`);
  const track = kid(ctx.set, root(ctx.set), 'tracks', Number(m[1]));
  const blocked = !track ? `no track at path "t${m[1]}"; ppal-create-track adds tracks`
    : track.props.group ? `track t${m[1]} (id ${track.id}) is a group track; it holds no clips`
      : !track.props.midi ? `track t${m[1]} (id ${track.id}) is audio; a MIDI clip needs a MIDI track` : null;
  if (blocked) return { path, ok: false, detail: blocked };
  if (m[3]) {
    const at = parseBarBeat(m[3], songMeter(ctx.set), ctx.warnings);
    const effects = effectsOfPlacing(ctx, track, at, at + spec.length);
    const made = placeInArrangement(ctx.set, track, clipProps(ctx.set, track, spec), at, spec.length);
    return { id: idOf(made), path, ...(effects && { detail: effects }) };
  }
  const index = Number(m[2]);
  const before = track.kids.clip_slots.length;
  while (track.kids.clip_slots.length <= index) addScene(ctx.set);
  const slot = kid(ctx.set, track, 'clip_slots', index);
  const replaced = kid(ctx.set, slot, 'clip');
  const entry = { id: idOf(newClipInSlot(ctx.set, slot, spec)), path };
  if (index >= before) entry.created = index === before ? `s${index}` : `s${before}-s${index}`;
  if (replaced) entry.detail = `overwrote the existing clip at ${path}`;
  return entry;
}

/** What a new arrangement clip does to the clips it lands on, in Producer Pal's words. */
function effectsOfPlacing(ctx, track, start, end) {
  const name = (beats) => `${shortPath(ctx.set, track)}[${formatBarBeat(beats, songMeter(ctx.set))}]`;
  return kids(ctx.set, track, 'arrangement_clips').map(({ props: { start_time: s, end_time: e } }) => {
    if (e <= start || s >= end) return null;
    if (s >= start) return e <= end ? `overwrote the clip at ${name(s)}` : `shortened the clip at ${name(end)}`;
    return e > end ? `split the clip at ${name(s)} into ${name(s)} and ${name(end)}` : `shortened the clip at ${name(s)}`;
  }).filter(Boolean).join('; ');
}

function refuse(args, supported) {
  const other = Object.keys(args).filter((name) => !supported.includes(name));
  if (other.length) throw notSimulated(`the ${other.map((n) => `"${n}"`).join(', ')} setting of this tool`);
}

function updateClip(ctx, args) {
  refuse(args, ['id', 'path', 'name', 'color', 'looping', 'timeSignature', 'arrangementSplit', 'envelopes', 'warping']);
  const found = findAll(ctx, 'clip', args, true);
  if (Object.keys(args).every((name) => name === 'id' || name === 'path')) {
    throw new Error('nothing to update: id and path only name the clips; also send a param to change');
  }
  if (args.arrangementSplit != null && args.envelopes != null) throw notSimulated('arrangementSplit and envelopes in one call');
  const lines = args.envelopes == null ? null : parseEnvelopeLines(args.envelopes);
  const change = {
    ...(args.name != null && { name: args.name }), ...(args.color != null && { color: parseColor(args.color) }),
    ...(args.looping != null && { looping: args.looping }), ...(args.warping != null && { warping: args.warping }),
  };
  if (args.timeSignature) [change.signature_numerator, change.signature_denominator] = Object.values(parseMeter(args.timeSignature));
  const clips = found.filter((f) => f.node).map((f) => f.node);
  const pieces = args.arrangementSplit == null ? new Map() : splitClips(ctx, clips, args.arrangementSplit);
  const entries = found.flatMap(({ node, name, detail }) => {
    if (!node) return [{ ...name, ok: false, detail }];
    return (pieces.get(node.id) ?? [node]).map((clip) => {
      Object.assign(clip.props, change);
      return lines ? writeEnvelopes(ctx, clip, lines) : { id: idOf(clip), path: pathText(ctx, clip) };
    });
  });
  return settle(entries);
}

function splitPosition(ctx, all, text, meter) {
  if (!/^\d+\|/.test(text)) throw new Error(`Invalid arrangementSplit format: "${all}". Expected comma-separated bar|beat positions like "2|1, 3|1"`);
  return parseBarBeat(text, meter, ctx.warnings);
}

/** @returns {Map<number, any[]>} the pieces of each clip, by the clip's id */
function splitClips(ctx, clips, text) {
  const { set } = ctx;
  if (/loc:/.test(text)) throw notSimulated('splitting at a locator');
  const meter = songMeter(set);
  const at = [...new Set(listOf(text).map((p) => splitPosition(ctx, text, p, meter)))].sort((a, b) => a - b);
  if (clips.length && clips.every((c) => !isArrangementClip(c))) throw new Error('arrangementSplit ignored: this is a session clip');
  const used = new Set();
  const spans = [];
  const pieces = new Map();
  for (const clip of clips) {
    if (!isArrangementClip(clip)) {
      ctx.warnings.push(`arrangementSplit ignored for clip ${pathText(ctx, clip)}: it is a session clip`);
      continue;
    }
    const { start_time: start, end_time: end } = clip.props;
    spans.push(`${clip.id} (${formatBarBeat(start, meter)} to ${formatBarBeat(end, meter)})`);
    const inside = at.filter((t) => t > start + 0.001 && t < end - 0.001);
    inside.forEach((t) => used.add(t));
    const made = [clip];
    for (const t of inside) made.push(splitClip(set, made.at(-1), t));
    pieces.set(clip.id, made);
  }
  const unused = at.filter((t) => !used.has(t));
  if (spans.length && used.size === 0) ctx.warnings.push(`arrangementSplit cut nothing: no split point falls inside any of the clips. Positions are on the song timeline; the clips span ${spans.join(', ')}.`);
  else if (spans.length && unused.length) ctx.warnings.push(`arrangementSplit cut nothing at ${unused.map((t) => formatBarBeat(t, meter)).join(', ')}: no clip in the call spans ${unused.length === 1 ? 'it' : 'them'}.`);
  return pieces;
}

// ---------------------------------------------------------------- envelopes

/** Write the lines to one clip and describe the outcome the way Producer Pal does. */
function writeEnvelopes(ctx, clip, lines) {
  const arranged = isArrangementClip(clip);
  const track = trackOf(ctx.set, clip);
  const entry = { id: idOf(clip), path: pathText(ctx, clip) };
  if (track.props.frozen) return { ...entry, envelopes: 'not written: the track is frozen' };
  const store = arranged ? {} : clip.props.envelopes;
  const written = writeLines(ctx, { clip, track, lines, store, arranged }, entry);
  if (!arranged) return entry;
  if (written === 0) joinDetail(entry, 'the clip and its lane are unchanged');
  else stampClip(ctx, clip, track, store, entry);
  return entry;
}

function writeLines(ctx, { clip, track, lines, store, arranged }, entry) {
  const found = lines.map((line) => findTarget(ctx, track, line.target));
  const twin = found.findIndex((f, i) => f.param && found.findIndex((g) => g.param === f.param) < i);
  if (twin >= 0) {
    const first = lines[found.findIndex((g) => g.param === found[twin].param)].target;
    entry.envelopes = `not written: "${first}" and "${lines[twin].target}" are the same parameter; give one line per parameter, since each replaces that parameter's whole envelope`;
    return 0;
  }
  let written = 0;
  for (const [i, line] of lines.entries()) {
    const refused = found[i].error ?? ctx.lineFailure(line.target) ?? refusal(ctx, clip, line, arranged);
    const outcome = refused ? { error: refused } : writeLine(ctx, { clip, param: found[i].param, line, store, arranged });
    if (outcome.error) joinDetail(entry, `envelope "${line.target}": ${outcome.error}`);
    else written += 1;
    if (outcome.note) joinDetail(entry, `envelope "${line.target}": ${outcome.note}`);
  }
  entry.envelopes = written;
  return written;
}

function refusal(ctx, clip, { notation }, arranged) {
  if (notation === '') return arranged ? "not cleared: an arrangement lane can't be cleared; write a flat line instead" : null;
  if (!arranged && !clip.props.midi && !clip.props.warping) {
    return "not written: an unwarped audio clip can't play envelopes. Set warping: true on the clip, then write it again";
  }
  return versionAtLeast(ctx.liveVersion(), 12, 4) ? null : 'not written: writing envelope points requires Live 12.4 or later. An empty line still clears an envelope';
}

function versionAtLeast(version, major, minor) {
  const [a, b = 0] = version.split('.').map(Number);
  return a > major || (a === major && b >= minor);
}

/** The parameter a line names, if this clip can automate it. */
function findTarget(ctx, track, target) {
  const { set } = ctx;
  const here = pathText(ctx, track);
  const elsewhere = (what) => ({ error: `${what} is not on the clip's track (${here}), and a clip can only automate its own track` });
  if (/^\d+$/.test(target)) {
    const node = set.nodes[Number(target)];
    if (!node) return { error: `no Live object with id ${target}` };
    if (node.type !== 'DeviceParameter') return { error: `id ${target} is a ${node.type}, not a parameter` };
    return trackOf(set, node) === track ? { param: node } : elsewhere(`id ${target}`);
  }
  const cut = target.lastIndexOf('/');
  const name = target.slice(cut + 1);
  const holderPath = cut < 0 ? here : target.slice(0, cut);
  const holder = cut < 0 ? track : atPath(ctx, holderPath);
  if (cut >= 0 && holderPath.split('/')[0] !== here) return elsewhere(holderPath);
  if (/^h\d+$/.test(name)) return { error: 'the simulated Live has no hosted plug-ins' };
  if (!holder || !['Track', 'DrumChain', 'Chain'].includes(holder.type)) return { error: `chain at envelopes target "${holderPath}" does not exist` };
  const mixer = kid(set, holder, 'mixer_device');
  const send = /^send(\d+)$/.exec(name);
  const param = send ? kid(set, mixer, 'sends', Number(send[1])) : kid(set, mixer, name === 'pan' ? 'panning' : 'volume');
  return param ? { param } : { error: cut < 0 ? 'mixer parameter must be volume, pan or send0..' : `${holderPath} has no ${name}` };
}

const pythonNumber = (n) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** Write or clear one envelope in `store`. */
function writeLine(ctx, { clip, param, line, store, arranged }) {
  const meter = clipMeter(clip);
  if (line.notation === '') {
    const had = store[param.id] != null;
    delete store[param.id];
    return had ? {} : { note: 'there was no envelope to clear' };
  }
  let points;
  try {
    points = parseNotation(line.notation, meter, ctx.warnings);
  } catch (error) {
    return { error: error.message };
  }
  const { min, max, enabled, overridden } = param.props;
  if (!enabled) return { error: 'parameter is disabled or controlled by a macro' };
  if (points.length > 1000) return { error: 'give 1 to 1000 points' };
  if (points[0].time < 0) return { error: 'times must be >= 0 and non-decreasing' };
  const outside = points.find((p) => p.value < min || p.value > max);
  if (outside) return { error: `value ${pythonNumber(outside.value)} is outside ${pythonNumber(min)}..${pythonNumber(max)}` };
  const reEnabled = overridden && automationState(ctx, param) === 2;
  store[param.id] = eventsFromNotation(points);
  param.props.overridden = false;
  const end = arranged ? clipLength(clip) : clipRegion(clip).end;
  const notes = [reEnabled && 're-enabled its automation, which was overridden', pastEnd(points, end, meter), narrowRange(points, param.props)].filter(Boolean);
  return { note: notes.join('; ') };
}

function pastEnd(points, end, meter) {
  const past = points.find((p) => p.time > end);
  return past && `point ${formatBarBeat(past.time, meter)} is past the clip end (${formatBarBeat(end, meter)}), so it never plays`;
}

/** A likely mistake: 0..1 values sent to a parameter with a wide range. */
function narrowRange(points, { min, max, items }) {
  if (items || max - min < 10) return null;
  const values = points.map((p) => p.value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return low < 0 || high > 1 || high === 0 ? null : `values span ${low}..${high} of the param's ${min}..${max} range`;
}

/** The arrangement clip is replaced by a copy that carries the envelopes, so it gets a new id. */
function stampClip(ctx, clip, track, envelopes, entry) {
  const { set } = ctx;
  const { start_time: start, end_time: end } = clip.props;
  const props = structuredClone(clip.props);
  const newLane = Object.keys(envelopes).some((id) => !track.props.lanes[id]);
  const index = track.kids.arrangement_clips.indexOf(clip.id);
  removeNode(set, clip);
  entry.id = idOf(addNode(set, track, 'arrangement_clips', 'Clip', props, { list: true, at: index }));
  if (!ctx.switches.lockEnvelopes) stampLanes(set, track, envelopes, start, end);
  else if (newLane) {
    // Producer Pal can only tell when a parameter had no lane before. Otherwise it reports success, and so does this.
    entry.envelopes = 0;
    joinDetail(entry, 'not written to the lane: Live copied no automation, as it does while Options > Lock Envelopes is on; have the user turn it off, then re-run');
  }
}

// ---------------------------------------------------------------- undo, playback, selection, connection

function manage(ctx, { action, steps = 1 }) {
  if (/^(install|add|update)-producer-pal$/.test(action)) throw notSimulated(`ppal-manage "${action}"`);
  if (action !== 'undo' && action !== 'redo') throw new Error(`action must be one of: install-producer-pal, add-producer-pal, update-producer-pal, undo, redo, not "${action}"`);
  if (!Number.isInteger(steps) || steps < 1 || steps > 50) throw new Error(`steps must be a whole number from 1 to 50, got ${steps}`);
  let done = 0;
  while (done < steps && (action === 'undo' ? ctx.undoStep() : ctx.redoStep())) done += 1;
  if (done === 0) throw new Error(`nothing to ${action}`);
  return {
    [action === 'undo' ? 'undone' : 'redone']: done, canUndo: ctx.canUndo(), canRedo: ctx.canRedo(),
    ...(done < steps && { stopped: `nothing more to ${action}` }),
  };
}

const TIMELINE = ['play-arrangement', 'update-arrangement', 'stop'];
const TARGETED = ['play-scene', 'play-session-clips', 'stop-session-clips'];

/** Refuse a setting that the action does not use. */
function checkPlaybackArgs(args) {
  for (const name of Object.keys(args)) {
    const home = /^(start|loop)/.test(name) ? TIMELINE : name === 'id' || name === 'path' ? TARGETED : null;
    if (!home || home.includes(args.action)) continue;
    const quoted = home.map((a) => `"${a}"`);
    throw new Error(`${name} is only for action ${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}; this call has action "${args.action}". Change the action or drop ${name}.`);
  }
}

function playback(ctx, args) {
  refuse(args, ['action', 'id', 'path', 'startTime', 'loop', 'loopStart', 'loopEnd']);
  checkPlaybackArgs(args);
  const { transport } = ctx;
  switch (args.action) {
    case 'play-scene': return playScene(ctx, args);
    case 'play-session-clips':
    case 'stop-session-clips': return playClips(ctx, args);
    case 'stop-all-session-clips':
      transport.playing = {};
      return { playing: transport.isPlaying };
    case 'play-arrangement':
      setTimeline(ctx, args);
      Object.assign(transport, { isPlaying: true, playing: {} });
      break;
    default:
      if (args.action === 'stop') transport.isPlaying = false;
      setTimeline(ctx, args);
  }
  return { playing: transport.isPlaying, ...loopReport(ctx, args) };
}

function playScene(ctx, { id, path }) {
  if ((id ?? path) == null) throw new Error('path "s<scene>" or a scene id is required for action "play-scene"');
  const target = id != null ? ctx.set.nodes[Number(id)] : atPath(ctx, path);
  if (!target) throw new Error(id != null ? `id "${id}" does not exist` : `no scene at "${path}"`);
  if (target.type !== 'Scene') throw new Error(`${pathText(ctx, target)} (id ${target.id}) is in no scene (found ${KIND(target)}); action "play-scene" takes a scene id or a session clip id`);
  callFunction(ctx, target, 'fire');
  return { playing: true, scene: { id: idOf(target), path: pathText(ctx, target) } };
}

function playClips(ctx, args) {
  const clips = findAll(ctx, 'clip', args).map((f) => {
    if (!f.node) throw new Error(f.detail);
    if (isArrangementClip(f.node)) throw notSimulated('playing an arrangement clip');
    callFunction(ctx, parentOf(ctx.set, f.node), args.action === 'play-session-clips' ? 'fire' : 'stop');
    return { id: idOf(f.node), path: pathText(ctx, f.node) };
  });
  return { playing: ctx.transport.isPlaying, ...(clips.length === 1 ? { clip: clips[0] } : { clips }) };
}

/** Producer Pal reports the loop only when playback uses it, or when an end moved that the call did not name. */
function loopReport(ctx, { action, loop, loopStart, loopEnd }) {
  const p = root(ctx.set).props;
  const at = (beats) => formatBarBeat(beats, songMeter(ctx.set));
  const bounds = { loopStart: at(p.loop_start), loopEnd: at(p.loop_start + p.loop_length) };
  const playsIt = action === 'play-arrangement';
  if (loop == null && loopStart == null && loopEnd == null) return !playsIt ? {} : p.loop ? { loop: true, ...bounds } : { loop: false };
  const report = (loopStart != null) !== (loopEnd != null) || (playsIt && loop !== false);
  return { ...(report && loopStart == null && { loopStart: bounds.loopStart }), ...(report && loopEnd == null && { loopEnd: bounds.loopEnd }) };
}

/** Naming one end of the loop moves the whole loop; its length stays. */
function setTimeline(ctx, { startTime, loop, loopStart, loopEnd }) {
  const p = root(ctx.set).props;
  const beats = (text) => parseBarBeat(text, songMeter(ctx.set), ctx.warnings);
  if (startTime != null) ctx.transport.time = beats(startTime);
  if (loop != null) p.loop = loop ? 1 : 0;
  const end = loopEnd == null ? null : beats(loopEnd);
  const start = loopStart != null ? beats(loopStart) : end != null ? end - p.loop_length : p.loop_start;
  const length = loopStart != null && end != null ? end - start : p.loop_length;
  if (length <= 0) throw new Error('loopEnd must be after loopStart');
  Object.assign(p, { loop_start: Math.max(0, start), loop_length: length });
}

function select(ctx, args) {
  refuse(args, ['id', 'path', 'view']);
  const { set, view } = ctx;
  const described = (node, extra = {}) => ({ id: idOf(node), path: pathText(ctx, node), ...extra });
  const track = (t) => described(t, t.key === 'tracks' ? { type: t.props.midi ? 'midi' : 'audio' } : {});
  if (args.id != null && args.path != null) throw new Error('id and path both name what to select; give one');
  if (args.id == null && args.path == null && args.view == null) {
    const [t, s, c, d] = ['selected_track', 'selected_scene', 'detail_clip', 'selected_device'].map((key) => set.nodes[view[key]]);
    return {
      view: view.document === 'Session' ? 'session' : 'arrangement', ...(t && { selectedTrack: track(t) }), ...(s && { selectedScene: described(s) }),
      ...(c && { selectedClip: described(c) }), ...(d && t === trackOf(set, d) && { selectedDevice: described(d) }),
    };
  }
  const out = {};
  if (args.view) {
    if (!['session', 'arrangement'].includes(args.view)) throw new Error('view must be session or arrangement');
    view.document = args.view === 'session' ? 'Session' : 'Arranger';
    out.view = args.view;
  }
  if (args.id == null && args.path == null) return out;
  let node = args.id != null ? set.nodes[Number(args.id)] : atPath(ctx, args.path);
  if (node?.type === 'ClipSlot') node = kid(set, node, 'clip') ?? node;
  if (!node) throw new Error(args.id != null ? `id "${args.id}" does not exist` : /^r?t\d+$/.test(args.path) ? `no track at "${args.path}"` : `nothing at path "${args.path}"`);
  return { ...selectNode(ctx, node, { described, track }), ...out };
}

/** Select it in Live. The answer names what the call asked for, not everything that moved with it. */
function selectNode(ctx, node, { described, track }) {
  const { set, view } = ctx;
  const owner = trackOf(set, node);
  if (node.type === 'Track') {
    view.selected_track = node.id;
    return { selectedTrack: track(node) };
  }
  if (isDevice(node)) {
    Object.assign(view, { selected_track: owner.id, selected_device: node.id });
    return { selectedDevice: described(node) };
  }
  if (node.type === 'Clip' && isArrangementClip(node)) {
    Object.assign(view, { selected_track: owner.id, detail_clip: node.id, document: 'Arranger' });
    return { view: 'arrangement', selectedTrack: track(owner), selectedClip: described(node) };
  }
  if (!['Scene', 'Clip', 'ClipSlot'].includes(node.type)) throw notSimulated(`selecting a ${node.type}`);
  view.document = 'Session';
  if (node.type === 'Scene') {
    view.selected_scene = node.id;
    return { view: 'session', selectedScene: described(node) };
  }
  const slot = node.type === 'Clip' ? parentOf(set, node) : node;
  const scene = root(set).kids.scenes[owner.kids.clip_slots.indexOf(slot.id)];
  Object.assign(view, { selected_track: owner.id, selected_scene: scene, highlighted_clip_slot: slot.id, detail_clip: node.type === 'Clip' ? node.id : 0 });
  return { view: 'session', ...(node.type === 'Clip' && { selectedClip: described(node) }) };
}

const connect = (ctx) => ({ scriptVersion: SCRIPT_VERSION, abletonLiveVersion: ctx.liveVersion(), start: 'simulated' });

// ---------------------------------------------------------------- ppal-live-api

const NEEDS = {
  get: ['property'], set: ['property', 'value'], 'set-property': ['property', 'value'], call: ['method'], goto: ['value'], info: [], 'get-property': ['property'],
  'get-child-ids': ['property'], exists: [], 'get-color': [], 'set-color': ['value'], 'get-field': ['property'], 'set-path': ['value'], 'set-mode': ['value'],
  'set-id': ['value'], 'call-method': ['method'], getcount: ['property'], getstring: ['property'],
};

function checkOperations(operations) {
  operations.forEach((op, i) => {
    const fail = (why) => { throw new Error(`operations[${i}] (counting from 0): ${why}`); };
    if (!NEEDS[op.type]) fail(`Unknown operation type: ${op.type}. Valid types: ${Object.keys(NEEDS).join(', ')}`);
    for (const field of NEEDS[op.type]) if (op[field] === undefined) fail(`${op.type} operation requires ${field}`);
    if (op.method != null && !/^call/.test(op.type)) fail(`method is only for type "call" or "call-method"; this call has type "${op.type}". Change the type or drop method.`);
  });
}

function liveApi(ctx, { path, operations }) {
  checkOperations(operations);
  const at = { node: resolve(ctx, path ?? 'live_set'), path };
  const results = [];
  let failed;
  for (const [index, op] of operations.entries()) {
    try {
      results.push(operate(ctx, at, op));
    } catch (error) {
      if (index === 0) throw new Error(`operations[0] (counting from 0): ${error.message}`);
      failed = { index, detail: error.message };
      break;
    }
  }
  const now = at.node ? pathOf(ctx, at.node) : '';
  return { ...((path != null || now !== 'live_set') && { path: now }), id: String(at.node?.id ?? 0), results, ...(failed && { failed }) };
}

const missingProperty = (node, name) => notSimulated(`the property "${name}" of ${node.type}`);

function operate(ctx, at, op) {
  const { node } = at;
  switch (op.type) {
    case 'goto':
    case 'set-path':
      at.node = resolve(ctx, op.value);
      return op.type === 'goto' ? 1 : at.node ? pathOf(ctx, at.node) : '';
    case 'set-id':
      at.node = ctx.set.nodes[Number(op.value)] ?? null;
      return String(at.node?.id ?? 0);
    case 'exists': return node != null;
    case 'info': return node ? info(ctx, node) : 'No object';
    case 'getcount': return node ? countChildren(ctx, node, op.property) : 0;
    default: return node ? operateOn(ctx, node, op) : missingObject(op.type);
  }
}

/** Live answers most calls on an object that is not there with a plain 1, not with an error. */
function missingObject(type) {
  if (type === 'get-child-ids') return [];
  return type === 'get-property' || type === 'get-color' ? null : 1;
}

function operateOn(ctx, node, op) {
  const read = () => {
    const value = getProperty(ctx, node, op.property);
    if (value === undefined) throw missingProperty(node, op.property);
    return value;
  };
  switch (op.type) {
    case 'get': return read();
    case 'get-property': return read()[0] ?? null;
    case 'getstring': return String(read().join(' '));
    case 'get-child-ids': return read().filter((x) => x !== 'id').map((id) => `id ${id}`);
    case 'get-color': return hexColor(getProperty(ctx, node, 'color')?.[0] ?? 0);
    case 'set':
    case 'set-property':
      if (!setProperty(ctx, node, op.property, op.value)) throw missingProperty(node, op.property);
      return op.type === 'set' ? 1 : op.value;
    case 'call': return callFunction(ctx, node, op.method, ...(op.args ?? [])) ?? 1;
    case 'get-field':
      if (['id', 'path', 'type'].includes(op.property)) return { id: idOf(node), path: pathOf(ctx, node), type: node.type }[op.property];
      throw notSimulated(`get-field "${op.property}"`);
    default: throw notSimulated(`the operation "${op.type}"`);
  }
}

// ---------------------------------------------------------------- the list of tools

// Types: 'string' takes text only, 'text' also takes a number, a list names the allowed words,
// and {many: [...]} is a list of those words.
const TRACK_INCLUDE = ['session-clips', 'arrangement-clips', 'notes', 'timing', 'sample', 'warp', 'devices', 'drum-map', 'routings', 'available-routings', 'mixer', 'color', '*'];
const where = { id: 'text', path: 'text' };
const lists = { ids: 'id', paths: 'path' };

/** @type {Record<string, {run:Function, writes?:boolean, args:Record<string,any>, required?:string[], aliases?:Record<string,string>, old?:string[]}>} */
export const TOOLS = {
  'ppal-connect': { run: connect, args: { versionCheck: 'boolean' } },
  'ppal-read-live-set': { run: readLiveSet, args: { include: { many: ['tracks', 'scenes', 'routings', 'mixer', 'color', 'locators', '*'] } } },
  'ppal-read-track': { run: readTrack, args: { ...where, include: { many: TRACK_INCLUDE } }, old: ['trackType', 'trackIndex'] },
  'ppal-read-device': {
    run: readDevice, old: ['deviceId'],
    args: { ...where, include: { many: ['actions', 'chains', 'drum-map', 'drum-pads', 'params', 'param-values', 'return-chains', 'sample', 'options', '*'] }, maxDepth: 'number', paramSearch: 'string', paramOffset: 'number' },
  },
  'ppal-read-clip': { run: readClip, args: { ...where, include: { many: ['timing', 'notes', 'sample', 'warp', 'color', 'envelopes', '*'] } }, old: ['slot', 'clipId'] },
  'ppal-create-clip': {
    run: createClip, writes: true, old: ['slot', 'trackIndex', 'sceneIndex', 'arrangementStart', 'takeLane', 'takeLaneName'],
    args: { path: 'text', name: 'string', color: 'string', timeSignature: 'string', scale: 'string', start: 'string', length: 'string', looping: 'boolean', firstStart: 'string', notes: 'string', transforms: 'string', sampleFile: 'string', warping: 'boolean', gainDb: 'number', pitchShift: 'number', warpMode: 'string', auto: ['play-scene', 'play-clip'] },
  },
  'ppal-update-clip': {
    run: updateClip, writes: true, aliases: lists, old: ['arrangementStart', 'toSlot', 'split'],
    args: { ...where, name: 'string', color: 'string', timeSignature: 'string', scale: 'string', start: 'string', length: 'string', looping: 'boolean', duplicateLoop: 'boolean', firstStart: 'string', arrangementLength: 'string', arrangementSplit: 'string', toPath: 'text', gainDb: 'number', pitchShift: 'number', warpMode: 'string', warping: 'boolean', notes: 'string', transforms: 'string', preTransforms: 'string', envelopes: 'string', convert: 'string', quantize: 'number', quantizeGrid: 'string', quantizePitch: 'string' },
  },
  'ppal-manage': { run: manage, args: { action: 'string', steps: 'number' }, required: ['action'] },
  'ppal-playback': {
    run: playback, required: ['action'], old: ['startLocator', 'loopStartLocator', 'loopEndLocator', 'slots', 'sceneIndex'], aliases: lists,
    args: { action: ['play-arrangement', 'update-arrangement', 'play-scene', 'play-session-clips', 'stop-session-clips', 'stop-all-session-clips', 'stop'], ...where, startTime: 'text', loop: 'boolean', loopStart: 'text', loopEnd: 'text' },
  },
  'ppal-select': {
    run: select, old: ['trackIndex', 'trackType', 'sceneIndex', 'slot', 'devicePath'], aliases: { trackId: 'id', sceneId: 'id', clipId: 'id', deviceId: 'id' },
    args: { ...where, view: ['session', 'arrangement'], openPluginWindow: 'boolean' },
  },
  'ppal-live-api': { run: liveApi, writes: true, required: ['operations'], args: { path: 'string', operations: 'list' } },
};
