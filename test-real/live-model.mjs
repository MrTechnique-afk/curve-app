// A stand-in for Ableton Live itself: the one part of the chain that cannot be the real program here.
// It is written from Producer Pal's measurements of Live (dev/live-api/clip-envelopes.md,
// dev/live-api/arrangement-automation.md, dev/coding-standards/live-api-behavior.md), and shares no code with
// Curve or with Curve's own simulator. Properties and calls it does not know are listed in `unknown`.

/** @typedef {{time:number, value:number, c:number[]}} Event c: the curve of the segment that this event starts */

const STRAIGHT = [0.5, 0.5, 0.5, 0.5];
const NONE = ['id', 0];

// --- Envelopes ---

const bezier = (a, b, u) => 3 * u * (1 - u) ** 2 * a + 3 * u * u * (1 - u) * b + u ** 3;
const isStraight = (c) => c.every((n) => n === 0.5);

function solve(c, x) {
  let [lo, hi] = [0, 1];
  for (let i = 0; i < 60; i += 1) {
    const mid = (lo + hi) / 2;
    if (bezier(c[0], c[2], mid) < x) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * @param {Event[]} events @param {number} t
 * @param {'before'|'after'} side which value counts at a jump
 */
export function valueOf(events, t, side = 'after') {
  const next = events.findIndex((e) => (side === 'after' ? e.time > t : e.time >= t));
  if (next === 0) return events[0].value;
  if (next < 0) return events.at(-1).value;
  const [a, b] = [events[next - 1], events[next]];
  const x = (t - a.time) / (b.time - a.time);
  return a.value + (b.value - a.value) * (isStraight(a.c) ? x : bezier(a.c[1], a.c[3], solve(a.c, x)));
}

/** The two halves of the curve a..b, cut at time t (de Casteljau). */
function halves(a, b, t) {
  if (isStraight(a.c)) return [STRAIGHT, STRAIGHT];
  const u = solve(a.c, (t - a.time) / (b.time - a.time));
  const mix = (p, q) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
  const p = [[0, 0], [a.c[0], a.c[1]], [a.c[2], a.c[3]], [1, 1]];
  const [q0, q1, q2] = [mix(p[0], p[1]), mix(p[1], p[2]), mix(p[2], p[3])];
  const [r0, r1] = [mix(q0, q1), mix(q1, q2)];
  const s = mix(r0, r1);
  const inBox = (from, to, k, m) => [k, m].flatMap((n) => [0, 1].map((i) => (to[i] === from[i] ? 0.5 : (n[i] - from[i]) / (to[i] - from[i]))));
  return [inBox(p[0], s, q0, r0), inBox(s, p[3], r1, q2)];
}

function upTo(events, t) {
  const kept = events.filter((e) => e.time < t).map((e) => ({ ...e }));
  const next = events[kept.length];
  const end = { time: t, value: valueOf(events, t, 'before'), c: STRAIGHT };
  if (next && next.time > t && kept.length) kept.at(-1).c = halves(kept.at(-1), next, t)[0];
  return [...kept, end];
}

function from(events, t) {
  const at = events.findIndex((e) => e.time > t);
  if (at < 0) return [{ time: t, value: valueOf(events, t), c: STRAIGHT }];
  const [before, next] = [events[at - 1], events[at]];
  const c = !before ? STRAIGHT : before.time === t ? before.c : halves(before, next, t)[1];
  return [{ time: t, value: valueOf(events, t), c }, ...events.slice(at).map((e) => ({ ...e }))];
}

/** What copying a session clip does to the track's lane over the copy's span. */
function stamped(lane, now, content, start, end) {
  const old = lane ?? [{ time: start, value: now, c: STRAIGHT }];
  return [...upTo(old, start), ...content, ...from(old, end)];
}

// --- The Set ---

export function createLive(options = {}) {
  let lastId = 10;
  const newId = () => { lastId += 1; return lastId; };
  const make = (kind, fields) => ({ id: newId(), kind, ...fields });
  const param = (name, more = {}) => make('DeviceParameter', {
    name, original: name, min: 0, max: 1, value: 0.5, items: null, enabled: 1, overridden: false, ...more,
  });
  const mixer = (sends) => make('MixerDevice', {
    volume: param('Track Volume', { value: 0.85 }), panning: param('Track Panning', { min: -1, max: 1, value: 0 }),
    sends: Array.from({ length: sends }, (_, i) => param(`${String.fromCharCode(65 + i)}-Send`, { value: 0 })),
  });
  const device = (name, className, type, parameters, more = {}) => make('Device', {
    name, className, type, parameters: [param('Device On', { items: ['Off', 'On'], value: 1 }), ...parameters], chains: null, ...more,
  });
  const chain = (name, devices) => make('Chain', { name, devices, mixer: mixer(0) });
  const track = (name, midi, devices = [], more = {}) => make('Track', {
    name, midi, foldable: 0, frozen: 0, slots: [], clips: [], devices, mixer: mixer(2), lanes: {}, playing: -1, ...more,
  });
  const newClip = (midi, more = {}) => make('Clip', {
    name: '', midi, start: null, end: null, loopStart: 0, loopEnd: 4, startMarker: 0, endMarker: 4, looping: 1,
    num: state.num, den: state.den, warping: 1, env: {}, tag: null, ...more,
  });

  let state = { id: newId(), kind: 'Song', tempo: 124, num: 4, den: 4, loopStart: 8, loopLength: 16, playing: 0, startTime: 0, selected: null, scenes: [], tracks: [], returns: [], main: null };
  state.tracks = (options.tracks ?? (() => []))({ device, param, chain, track });
  state.returns = [track('Reverb', 0, [], { slots: null }), track('Delay', 0, [], { slots: null })];
  state.main = track('Main', 0, [], { slots: null });
  for (let i = 0; i < (options.scenes ?? 8); i += 1) addScene(i);

  const live = {
    version: options.version ?? '12.4.6',
    lockEnvelopes: false,
    /** Every copy into the Arrangement ends the undo step, more than Live 12.4.17 does. */
    stepAfterCopy: false,
    unknown: new Set(),
    /** Copies that crash the real Live: from the Arrangement to a place where a clip is. */
    crashes: 0,
    calls: [],
    get state() { return state; },
    undoSteps: () => forgotten + history.length,
    /** How often a script has asked Live to end the undo step. */
    stepEnds: 0,
    /** The parameter at Curve's address, such as `t0/d0/p2` or `t0/volume`. */
    paramAt(key) {
      const [track, ...rest] = key.split('/');
      const names = { d: 'devices', c: 'chains', p: 'parameters' };
      const steps = rest.map((step) => ({ volume: 'mixer_device volume', pan: 'mixer_device panning' })[step]
        ?? (step.startsWith('send') ? `mixer_device sends ${step.slice(4)}` : `${names[step[0]]} ${step.slice(1)}`));
      return atPath(['live_set tracks', track.slice(1), ...steps].join(' '));
    },
    LiveAPI: null, python, newClip, param,
    /** Puts a clip into the Set without an undo step, as if it had always been there. */
    setUp(change) { change(state); mark(); base = structuredClone(state); history.length = 0; forgotten = 0; future.length = 0; dirty = false; },
    /** An edit by the user, as one undo step of its own. */
    userEdit(change) { endStep(); change(state); mark(); endStep(); },
    /** Undo pressed in Live. */
    userUndo(steps = 1) { for (let i = 0; i < steps; i += 1) step(history, future); },
    userRedo(steps = 1) { for (let i = 0; i < steps; i += 1) step(future, history); },
  };

  // --- Undo: everything since the last step is one step ---

  let dirty = false;
  let base = structuredClone(state);
  const history = [];
  let forgotten = 0;
  const future = [];
  let version = 0;
  function mark() { dirty = true; version += 1; }
  function endStep() {
    if (!dirty) return;
    history.push(base);
    // Each step is a copy of the whole Set, so thousands of them would fill the memory.
    if (history.length > 100) { history.shift(); forgotten += 1; }
    base = structuredClone(state);
    future.length = 0;
    dirty = false;
  }
  const arrangementClips = (one) => one.tracks.flatMap((track) => track.clips);
  function step(take, put) {
    endStep();
    if (!take.length) return;
    put.push(structuredClone(state));
    const there = new Set(arrangementClips(state).map((clip) => clip.id));
    state = take.pop();
    // Live 12.4.17 brings a clip back in the Arrangement as a new object.
    for (const { id } of arrangementClips(state).filter((clip) => !there.has(clip.id))) {
      const other = newId();
      for (const one of [state, ...history, ...future]) arrangementClips(one).filter((clip) => clip.id === id).forEach((clip) => { clip.id = other; });
    }
    base = structuredClone(state);
    version += 1;
  }

  // --- Finding things by id and path ---

  let index = { version: -1 };
  function lookup() {
    if (index.version === version) return index;
    index = { version, byId: new Map(), byPath: new Map() };
    const add = (object, path) => {
      index.byId.set(object.id, { object, path });
      index.byPath.set(path, object);
    };
    const addMixer = (found, path) => {
      add(found, path);
      add(found.volume, `${path} volume`);
      add(found.panning, `${path} panning`);
      found.sends.forEach((send, i) => add(send, `${path} sends ${i}`));
    };
    const addDevices = (devices, path) => devices.forEach((found, i) => {
      const own = `${path} devices ${i}`;
      add(found, own);
      found.parameters.forEach((p, n) => add(p, `${own} parameters ${n}`));
      (found.chains ?? []).forEach((c, n) => {
        add(c, `${own} chains ${n}`);
        addMixer(c.mixer, `${own} chains ${n} mixer_device`);
        addDevices(c.devices, `${own} chains ${n}`);
      });
    });
    const addTrack = (found, path) => {
      add(found, path);
      (found.slots ?? []).forEach((slot, i) => {
        add(slot, `${path} clip_slots ${i}`);
        if (slot.clip) add(slot.clip, `${path} clip_slots ${i} clip`);
      });
      found.clips.forEach((clip, i) => add(clip, `${path} arrangement_clips ${i}`));
      addMixer(found.mixer, `${path} mixer_device`);
      addDevices(found.devices, path);
    };
    add(state, 'live_set');
    add({ id: 1, kind: 'Application' }, 'live_app');
    add({ id: 2, kind: 'Song.View' }, 'live_set view');
    state.scenes.forEach((scene, i) => add(scene, `live_set scenes ${i}`));
    state.tracks.forEach((found, i) => addTrack(found, `live_set tracks ${i}`));
    state.returns.forEach((found, i) => addTrack(found, `live_set return_tracks ${i}`));
    addTrack(state.main, 'live_set master_track');
    const host = [...index.byId.values()].find(({ object }) => object.name === 'Producer_Pal');
    if (host) index.byPath.set('this_device', host.object);
    return index;
  }
  const objectOf = (id) => lookup().byId.get(Number(id))?.object ?? null;
  const pathOf = (id) => lookup().byId.get(Number(id))?.path ?? '';
  const atPath = (path) => {
    if (path === 'live_set view selected_parameter') return state.selected ? objectOf(state.selected) : null;
    return lookup().byPath.get(path) ?? null;
  };
  const trackOf = (id) => state.tracks[Number(/^live_set tracks (\d+)/.exec(pathOf(id))?.[1])];

  // --- What Live does ---

  function addScene(at) {
    const scene = make('Scene', { name: '' });
    state.scenes.splice(at, 0, scene);
    state.tracks.forEach((found) => found.slots.splice(at, 0, make('ClipSlot', { clip: null })));
    return scene;
  }

  const songLength = () => Math.max(32, ...state.tracks.flatMap((found) => found.clips.map((clip) => clip.end)));
  const sortClips = (found) => found.clips.sort((a, b) => a.start - b.start);

  /** A new arrangement clip takes the place of what is under it. */
  function clearSpan(found, start, end) {
    found.clips = found.clips.flatMap((clip) => {
      if (clip.end <= start || clip.start >= end) return [clip];
      const pieces = [];
      if (clip.start < start) pieces.push({ ...clip, end: start });
      if (clip.end > end) {
        const id = pieces.length ? newId() : clip.id;
        pieces.push({ ...structuredClone(clip), id, start: end, startMarker: clip.startMarker + end - clip.start });
      }
      return pieces;
    });
  }

  function copyToArrangement(found, source, at) {
    if (!source || found.frozen || Boolean(source.midi) !== Boolean(found.midi)) return 1;
    const inside = source.start !== null;
    // Measured in Live 12.4.17: automation that was written before this copy is a step of its own.
    if (!inside && Object.keys(source.env).length) endStep();
    const first = source.startMarker < source.loopStart || !source.looping ? source.startMarker : source.loopStart;
    const length = inside ? source.end - source.start : source.loopEnd - first;
    if (!inside && !live.lockEnvelopes && source.warping) {
      for (const [id, events] of Object.entries(source.env)) {
        const content = upTo(from(events, first), first + length).map((e) => ({ ...e, time: e.time - first + at }));
        found.lanes[id] = stamped(found.lanes[id], objectOf(id).value, content, at, at + length);
      }
    }
    if (inside && found.clips.some((clip) => Math.min(clip.end, at + length) - Math.max(clip.start, at) > 0.001)) live.crashes += 1;
    const copy = { ...structuredClone(source), id: newId(), start: at, end: at + length, env: {} };
    clearSpan(found, at, at + length);
    found.clips.push(copy);
    sortClips(found);
    mark();
    if (live.stepAfterCopy) endStep();
    return ['id', copy.id];
  }

  const CALLS = {
    Application: { get_version_string: () => live.version },
    Song: {
      // -1 is the end, as in Live.
      create_scene: (_, at) => { const scene = addScene(Number(at) < 0 ? state.scenes.length : Number(at)); mark(); return ['id', scene.id]; },
      delete_scene: (_, at) => {
        state.scenes.splice(at, 1);
        state.tracks.forEach((found) => found.slots.splice(at, 1));
        mark();
        return NONE;
      },
      start_playing: () => { state.playing = 1; return NONE; },
      stop_playing: () => { state.playing = 0; return NONE; },
      stop_all_clips: () => NONE,
    },
    // As in Max, a text that is only a number comes as a number.
    DeviceParameter: { str_for_value: (p, value) => (p.items ? p.items[Math.round(value - p.min)] : Number(Number(value).toPrecision(3))) },
    Scene: { fire: (scene) => { state.playing = 1; live.fired = state.scenes.indexOf(scene); return NONE; } },
    Track: {
      duplicate_clip_to_arrangement: (found, ...words) => copyToArrangement(found, objectOf(bare(words.slice(0, -1))), words.at(-1)),
      create_midi_clip: (found, start, length) => {
        if (found.frozen || !found.midi || !(length > 0)) return 1;
        clearSpan(found, start, start + length);
        const clip = newClip(1, { start, end: start + length, loopEnd: length, endMarker: length });
        found.clips.push(clip);
        sortClips(found);
        mark();
        return ['id', clip.id];
      },
      delete_clip: (found, ...id) => {
        const before = found.clips.length;
        found.clips = found.clips.filter((clip) => clip.id !== bare(id));
        if (found.clips.length === before) throw new Error('delete_clip: no such clip');
        mark();
        return NONE;
      },
      stop_all_clips: () => NONE,
    },
    ClipSlot: {
      create_clip: (slot, length) => {
        const found = trackOf(slot.id);
        if (found.frozen || !found.midi || slot.clip) return 1;
        slot.clip = newClip(1, { loopEnd: Number(length), endMarker: Number(length) });
        mark();
        return NONE;
      },
      create_audio_clip: (slot) => {
        const found = trackOf(slot.id);
        if (found.frozen || found.midi || slot.clip) return 1;
        slot.clip = newClip(0);
        mark();
        return NONE;
      },
      delete_clip: (slot) => { slot.clip = null; mark(); return NONE; },
      duplicate_clip_to: (slot, ...words) => {
        const target = objectOf(bare(words));
        const found = target && trackOf(target.id);
        if (!slot.clip || !found || found.frozen || Boolean(found.midi) !== Boolean(slot.clip.midi)) return 1;
        target.clip = { ...structuredClone(slot.clip), id: newId() };
        mark();
        return NONE;
      },
      fire: () => NONE,
    },
    Clip: {
      get_notes_extended: (clip, pitch, pitches, from, span) => JSON.stringify({
        notes: (clip.notes ?? []).filter((n) => n.pitch >= pitch && n.pitch < pitch + pitches && n.start_time >= from && n.start_time < from + span),
      }),
      remove_notes_extended: () => NONE,
      add_new_notes: () => NONE,
    },
  };
  /** Max takes an object argument as "id 5" or as the two words id and 5. */
  function bare(words) {
    return Number(/(\d+)\s*$/.exec(words.filter((word) => word !== undefined).join(' '))?.[1]);
  }

  // --- Properties, as Max reads them ---

  const list = (objects) => (objects.length ? objects.flatMap(({ id }) => ['id', id]) : []);
  const one = (object) => (object ? ['id', object.id] : NONE);
  /** Live gives a name of only digits back as a number. */
  const name = (text) => [/^\d+$/.test(text) ? Number(text) : text];
  const automation = (p) => {
    const found = trackOf(p.id);
    if (!found || found.playing !== -1 || !found.lanes[p.id]) return 0;
    return p.overridden ? 2 : 1;
  };
  const GET = {
    Song: {
      tempo: (s) => [s.tempo], signature_numerator: (s) => [s.num], signature_denominator: (s) => [s.den],
      loop_start: (s) => [s.loopStart], loop_length: (s) => [s.loopLength], loop: () => [0], song_length: () => [songLength()],
      tracks: (s) => list(s.tracks), return_tracks: (s) => list(s.returns), master_track: (s) => one(s.main), scenes: (s) => list(s.scenes),
      cue_points: () => [], is_playing: (s) => [s.playing], start_time: (s) => [s.startTime], file_path: () => [''], name: () => [''],
      back_to_arranger: () => [0], scale_mode: () => [0], scale_name: () => ['Major'], root_note: () => [0], scale_intervals: () => [0, 2, 4, 5, 7, 9, 11],
      current_song_time: () => [0],
    },
    Scene: {
      name: (s) => name(s.name), is_empty: (s) => [state.tracks.every((found) => !found.slots[state.scenes.indexOf(s)].clip) ? 1 : 0],
    },
    Track: {
      name: (t) => name(t.name), has_midi_input: (t) => [t.midi], has_audio_output: (t) => [t.midi && !t.devices.some((d) => d.type === 1) ? 0 : 1], has_audio_input: (t) => [t.midi ? 0 : 1], is_foldable: (t) => [t.foldable], is_frozen: (t) => [t.frozen], is_grouped: () => [0],
      group_track: () => NONE, clip_slots: (t) => list(t.slots ?? []), arrangement_clips: (t) => list(t.clips), take_lanes: () => [],
      devices: (t) => list(t.devices), mixer_device: (t) => one(t.mixer), playing_slot_index: (t) => [t.playing], fired_slot_index: () => [-1], can_be_frozen: () => [1],
      color: () => [0xff0000],
    },
    ClipSlot: { has_clip: (s) => [s.clip ? 1 : 0], clip: (s) => one(s.clip), controls_other_clips: () => [0], has_stop_button: () => [1] },
    Clip: {
      name: (c) => name(c.name), is_midi_clip: (c) => [c.midi ? 1 : 0], is_audio_clip: (c) => [c.midi ? 0 : 1], is_arrangement_clip: (c) => [c.start === null ? 0 : 1],
      start_time: (c) => [c.start ?? 0], end_time: (c) => [c.end ?? 0], loop_start: (c) => [c.loopStart], loop_end: (c) => [c.loopEnd], looping: (c) => [c.looping],
      start_marker: (c) => [c.startMarker], end_marker: (c) => [c.endMarker], length: (c) => [c.loopEnd - c.loopStart], signature_numerator: (c) => [c.num], signature_denominator: (c) => [c.den],
      has_envelopes: (c) => [Object.keys(c.env).length ? 1 : 0], muted: () => [0], color: () => [0xff0000], is_recording: () => [0], is_playing: () => [0], is_triggered: () => [0],
      is_overdubbing: () => [0], has_groove: () => [0], groove: () => NONE, is_take_lane_clip: () => [0],
      // An audio clip answers the warp state. A MIDI clip has none.
      ...Object.fromEntries(['warping', 'gain', 'pitch_coarse', 'pitch_fine', 'sample_length', 'sample_rate'].map((key) => [key, (c) => (c.midi ? 1 : [c[key] ?? 0])])),
    },
    Device: {
      name: (d) => name(d.name), class_name: (d) => [d.className], class_display_name: (d) => [d.className], type: (d) => [d.type], can_have_chains: (d) => [d.chains ? 1 : 0],
      can_have_drum_pads: (d) => [d.className === 'DrumGroupDevice' ? 1 : 0], parameters: (d) => list(d.parameters),
      chains: (d) => (d.chains ? list(d.chains) : 1), visible_macro_count: (d) => (d.chains ? [d.macros ?? 8] : 1), return_chains: () => [], drum_pads: () => [],
    },
    Chain: { name: (c) => name(c.name), devices: (c) => list(c.devices), mixer_device: (c) => one(c.mixer) },
    MixerDevice: {
      volume: (m) => one(m.volume), panning: (m) => one(m.panning), sends: (m) => list(m.sends), panning_mode: () => [0],
    },
    DeviceParameter: {
      name: (p) => name(p.name), original_name: (p) => name(p.original), min: (p) => [p.min], max: (p) => [p.max], value: (p) => [p.value], is_quantized: (p) => [p.items ? 1 : 0],
      is_enabled: (p) => [p.enabled], value_items: (p) => (p.items ? [...p.items] : 1), automation_state: (p) => [automation(p)],
    },
    Application: {}, 'Song.View': {},
  };
  const KEYS = {
    Song: { tempo: 'tempo', start_time: 'startTime' }, Track: { name: 'name' }, Scene: { name: 'name' }, DeviceParameter: { value: 'value' },
    Clip: {
      name: 'name', loop_start: 'loopStart', loop_end: 'loopEnd', start_marker: 'startMarker', end_marker: 'endMarker', looping: 'looping',
      signature_numerator: 'num', signature_denominator: 'den', warping: 'warping',
    },
  };

  const missing = (what) => { live.unknown.add(what); return 1; };

  function get(object, property) {
    if (!object) return 1;
    const read = GET[object.kind][property];
    return read ? read(object) : missing(`get ${object.kind}.${property}`);
  }

  function set(object, property, value) {
    if (!object) return 1;
    const key = KEYS[object.kind]?.[property];
    if (`${object.kind}.${property}` === 'Song.back_to_arranger') return 1;
    if (!key) return missing(`set ${object.kind}.${property}`);
    if (object[key] === value) return 1;
    // Live ignores a loop that would be empty or backwards.
    if (key === 'loopEnd' && value <= object.loopStart) return 1;
    if (key === 'loopStart' && value >= object.loopEnd) return 1;
    object[key] = value;
    if (key === 'loopEnd' && object.endMarker < value) object.endMarker = value;
    mark();
    return 1;
  }

  function call(object, method, args) {
    if (!object) return 1;
    live.calls.push(`${object.kind}.${method}`);
    const run = CALLS[object.kind]?.[method];
    return run ? run(object, ...args) : missing(`call ${object.kind}.${method}`);
  }

  // --- Max's LiveAPI object ---

  const TYPES = { Device: (d) => (d.chains ? 'RackDevice' : /PluginDevice$/.test(d.className) ? 'PluginDevice' : 'Device') };
  class LiveAPI {
    #id = 0;
    #path = '';
    mode = 0;
    constructor(target = '') { this.#aim(String(target)); }
    #aim(target) {
      const byId = /^id (\d+)$/.exec(target);
      const found = byId ? objectOf(byId[1]) : atPath(target);
      this.#id = found?.id ?? 0;
      this.#path = this.#id ? pathOf(this.#id) : '';
    }
    get #object() { return objectOf(this.#id); }
    /** An object that was deleted keeps its id, but has no path any more. */
    get id() { return String(this.#id); }
    set id(value) { if (objectOf(Number(value))) this.#aim(`id ${value}`); }
    get path() { return this.#id ? pathOf(this.#id) : ''; }
    set path(value) { this.#aim(value); }
    get unquotedpath() { return this.path; }
    get type() { const object = this.#object; return object ? TYPES[object.kind]?.(object) ?? object.kind : ''; }
    get info() { return this.#object ? `type ${this.type}` : 'No object'; }
    goto(path) { this.#aim(path); }
    get(property) { return get(this.#object, property); }
    set(property, value) { return set(this.#object, property, value); }
    call(method, ...args) { return call(this.#object, method, args); }
    getcount(property) { const found = this.get(property); return Array.isArray(found) ? found.length / 2 : 0; }
    getstring(property) { const found = this.get(property); return Array.isArray(found) ? String(found[0]) : 1; }
  }
  live.LiveAPI = LiveAPI;

  // --- The same objects for Live's Python. Called by fake_live.py. ---

  const LISTS = { tracks: 'tracks', return_tracks: 'returns', scenes: 'scenes', devices: 'devices', parameters: 'parameters', chains: 'chains', sends: 'sends', clip_slots: 'slots', arrangement_clips: 'clips' };
  const handle = (object) => (object ? { object: object === state ? 0 : object.id, kind: object.kind } : null);
  const envelope = (clip, p) => ({ object: `${clip.id}:${p}`, kind: 'Envelope' });
  const eventsOf = (id) => { const [clip, p] = id.split(':'); return objectOf(clip).env[p]; };

  const PYTHON = {
    Song: {
      can_undo: () => dirty || history.length > 0, can_redo: () => future.length > 0, master_track: (s) => handle(s.main),
      view: () => ({ object: 2, kind: 'Song.View' }), cue_points: () => [],
      end_undo_step: { call: () => { live.stepEnds += 1; endStep(); } }, undo: { call: () => step(history, future) }, redo: { call: () => step(future, history) },
    },
    Track: { mixer_device: (t) => handle(t.mixer), name: (t) => t.name, take_lanes: () => [] },
    'Song.View': { selected_parameter: () => handle(objectOf(state.selected)), selected_track: () => handle(state.tracks[0]), selected_scene: () => handle(state.scenes[0]) },
    Scene: { name: (s) => s.name },
    Chain: { mixer_device: (c) => handle(c.mixer), name: (c) => c.name },
    MixerDevice: { volume: (m) => handle(m.volume), panning: (m) => handle(m.panning) },
    Device: { name: (d) => d.name, can_have_chains: (d) => Boolean(d.chains), return_chains: () => [], drum_pads: () => [] },
    ClipSlot: { has_clip: (s) => Boolean(s.clip), clip: (s) => handle(s.clip) },
    DeviceParameter: {
      name: (p) => p.name, min: (p) => p.min, max: (p) => p.max, value: (p) => p.value, is_quantized: (p) => Boolean(p.items),
      is_enabled: (p) => Boolean(p.enabled), automation_state: automation,
      str_for_value: { call: (p, value) => p.items?.[Math.round(value - p.min)] ?? String(value) },
      re_enable_automation: { call: (p) => { p.overridden = false; } },
    },
    Clip: {
      name: (c) => c.name, has_envelopes: (c) => Object.keys(c.env).length > 0,
      get_notes_extended: { call: (c, pitch, pitches, from, span) => JSON.parse(CALLS.Clip.get_notes_extended(c, pitch, pitches, from, span)).notes },
      automation_envelope: { call: (c, p) => (c.start === null && c.env[p.object] ? envelope(c, p.object) : null) },
      create_automation_envelope: {
        call: (c, p) => {
          if (c.start !== null) throw new Error('Arrangement clips have no envelopes');
          if (c.env[p.object]) throw new Error('This envelope exists already');
          c.env[p.object] = [];
          mark();
          return envelope(c, p.object);
        },
      },
      clear_envelope: { call: (c, p) => { delete c.env[p.object]; mark(); } },
      clear_all_envelopes: { call: (c) => { c.env = {}; mark(); } },
    },
  };

  /** As measured on Live 12.4.6: see "Curves" in dev/live-api/clip-envelopes.md. */
  function createEvent(events, { time, value, c }) {
    if (events.some((e) => e.time === time && e.value === value)) return;
    const at = events.findIndex((e) => e.time > time);
    // Live straightens a curve when nothing comes after it yet.
    const event = { time, value, c: at < 0 ? STRAIGHT : c ?? STRAIGHT };
    if (at < 0) events.push(event); else events.splice(at, 0, event);
  }

  const ENVELOPE = {
    create_event: (id, event) => { createEvent(eventsOf(id), event); mark(); },
    value_at_time: (id, t) => valueOf(eventsOf(id), t, 'before'),
    events_in_range: (id, a, b) => eventsOf(id).filter((e) => e.time >= a && e.time <= b),
  };

  /** Lists and objects that Curve's script looks for in everything, because it cannot know what an object has. */
  const PROBED = new Set(['tracks', 'return_tracks', 'master_track', 'scenes', 'cue_points', 'devices', 'clip_slots', 'arrangement_clips', 'take_lanes',
    'parameters', 'chains', 'return_chains', 'sends', 'mixer_device', 'volume', 'panning', 'clip', 'automation_state', 'is_midi_clip']);
  const YES_OR_NO = /^(?:has_|is_(?!arrangement_clip_)|can_|warping$|looping$|loop$|muted$)/;

  function parentOf(id) {
    const path = pathOf(id).replace(/ (?:\w+ \d+|\w+)$/, '');
    return path === pathOf(id) ? null : atPath(path);
  }

  /** What Python has under the same name as Max. Live raises an error where Max gives a plain 1. */
  function sameAsMax(object, attribute, args) {
    const run = CALLS[object.kind]?.[attribute];
    if (run && !args) return { method: true };
    const fromMax = (found) => {
      if (found === 1) throw new Error(`Live refused ${object.kind}.${attribute}`);
      return found[0] === 'id' ? handle(objectOf(found[1])) : YES_OR_NO.test(attribute) ? Boolean(found[0]) : found[0];
    };
    if (run) return { value: fromMax(run(object, ...args.flatMap((arg) => (arg?.object ? ['id', arg.object] : [arg])))) };
    const read = GET[object.kind]?.[attribute];
    return read ? { value: fromMax(read(object)) } : null;
  }

  /** @param {{object:any, kind:string, name:string, args?:any[], set?:any}} request without `args` and `set`: read the attribute */
  function python({ object: id, kind, name: attribute, args, set: value }) {
    if (attribute === '__exists__') return { value: kind === 'Song' || id === 2 || Boolean(objectOf(id)) };
    if (kind === 'Envelope') return args ? { value: ENVELOPE[attribute](id, ...args) } : { method: attribute in ENVELOPE };
    const object = kind === 'Song' ? state : objectOf(id);
    if (!object) return { error: `${kind} ${id} is gone` };
    if (value !== undefined) {
      set(object, attribute, typeof value === 'boolean' ? Number(value) : value);
      return { value: null };
    }
    if (attribute === 'canonical_parent') return { value: kind === 'Song' ? null : handle(parentOf(object.id)) };
    if (LISTS[attribute] && object[LISTS[attribute]] !== undefined) return { value: (object[LISTS[attribute]] ?? []).map(handle) };
    const found = PYTHON[kind]?.[attribute];
    if (typeof found === 'object') return args ? { value: found.call(object, ...args) } : { method: true };
    if (found) return { value: found(object) };
    const same = sameAsMax(object, attribute, args);
    if (same) return same;
    if (!PROBED.has(attribute)) live.unknown.add(`python ${kind}.${attribute}`);
    return { missing: true };
  }

  return live;
}
