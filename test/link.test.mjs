import assert from 'node:assert/strict';
import test from 'node:test';
import { rematch, rematchCandidates } from '../engine/session.mjs';
import { MAX_OPERATIONS, SCRIPT_VERSION } from '../live/api.mjs';
import { checkCall, createHttpCall, createLink } from '../live/link.mjs';
import { keyFromLivePath } from '../live/read.mjs';
import { readEnvelopeAnswer } from '../live/report.mjs';

// ---------------------------------------------------------------- a small Live Set, answering like ppal-live-api

const mixer = (base) => ({ volume: [base + 1], panning: [base + 2], sends: [base + 3], panning_mode: 0 });
const knob = (path, name, more = {}) => ({ path, name, original_name: name, min: 0, max: 1, is_quantized: 0, is_enabled: 1, value: 0.5, ...more });

function objects() {
  return {
    1: { path: 'live_set', tempo: 120, signature_numerator: 4, signature_denominator: 4, tracks: [10], return_tracks: [20], master_track: [30], scenes: [40, 41], loop_start: 8, loop_length: 16 },
    10: { path: 'live_set tracks 0', name: 'Bass', has_midi_input: 1, has_audio_output: 1, is_foldable: 0, is_frozen: 0, devices: [100, 200], mixer_device: [300], clip_slots: [50, 51], arrangement_clips: [70] },
    20: { name: 'A-Reverb' }, 30: { name: 'Main' }, 40: { name: 'Intro' }, 41: { name: 7 },
    50: { has_clip: 1, clip: [60] }, 51: { has_clip: 0, clip: [] },
    60: { name: 'Riff', is_midi_clip: 1, loop_start: 0, loop_end: 16, signature_numerator: 4, signature_denominator: 4 },
    70: { name: 'Long', is_midi_clip: 1, start_time: 0, end_time: 64, signature_numerator: 4, signature_denominator: 4 },
    100: { path: 'live_set tracks 0 devices 0', name: 'Serum', class_name: 'PluginDevice', type: 1, can_have_chains: 0, parameters: [101, 102, 103] },
    101: knob('live_set tracks 0 devices 0 parameters 0', 'Device On', { is_quantized: 1, value: 1, value_items: ['Off', 'On'] }),
    102: knob('live_set tracks 0 devices 0 parameters 1', 'Cutoff'),
    103: knob('live_set tracks 0 devices 0 parameters 2', 'Mix', { is_enabled: 0 }),
    200: { path: 'live_set tracks 0 devices 1', name: 'Echo', class_name: 'PluginDevice', type: 2, can_have_chains: 0, parameters: [201] },
    201: knob('live_set tracks 0 devices 1 parameters 0', 'Device On', { is_quantized: 1, value_items: ['Off', 'On'] }),
    300: mixer(300),
    301: knob('live_set tracks 0 mixer_device volume', 'Track Volume'),
    302: knob('live_set tracks 0 mixer_device panning', 'Track Panning', { min: -1 }),
    303: knob('live_set tracks 0 mixer_device sends 0', 'A-Reverb'),
  };
}

const LISTS = ['value_items'];
const connected = (abletonLiveVersion = '12.4.1', scriptVersion = SCRIPT_VERSION) => ({ result: { scriptVersion, abletonLiveVersion }, isError: false });

/** @param {{tools?:object, objects?:object}} [options] `tools`: answers for the other tools */
function fakeLive({ tools = {}, set = objects() } = {}) {
  const calls = [];
  const liveApi = ({ path, operations }) => {
    assert.ok(operations.length <= MAX_OPERATIONS);
    let id = path === 'live_set' ? 1 : set.selected ?? 0;
    const results = operations.map(({ type, property, value }) => {
      const at = set[id];
      if (type === 'set-id') {
        if (set[value]) id = value; // an unknown id is ignored, as in Max
        return String(id);
      }
      if (type === 'exists') return at !== undefined;
      if (type === 'get-field') return at.path;
      if (type === 'get-child-ids') return (at[property] ?? []).map((child) => `id ${child}`);
      return LISTS.includes(property) ? at[property] : at[property] ?? null;
    });
    return { result: { path, id: String(id), results }, isError: false };
  };
  const answers = {
    'ppal-live-api': liveApi,
    'ppal-connect': () => connected(),
    'ppal-update-clip': ({ id, envelopes }) => ({ result: { id, path: 't0/s0', envelopes: envelopes.split('\n').length }, isError: false }),
    'ppal-read-clip': ({ path }) => ({ result: { path, envelopes: [] }, isError: false }),
    ...tools,
  };
  const call = async (tool, args, options) => {
    assert.equal(checkCall(tool, args), null);
    calls.push({ tool, args, options });
    return answers[tool](args);
  };
  return { call, calls, set, writes: () => calls.filter(({ tool }) => /-clip|manage/.test(tool) && tool !== 'ppal-read-clip') };
}

const POINTS = [{ t: 0, v: 0, join: 'line' }, { t: 16, v: 1, join: 'line' }];
async function setup(options, destination = { kind: 'session', scene: 0 }) {
  const fake = fakeLive(options);
  const link = createLink(fake.call);
  const targets = await link.targets('t0');
  const lanes = ['t0/d0/p1', 't0/volume'].map((key) => ({ id: key, on: true, points: POINTS, target: targets.find((t) => t.key === key) }));
  const session = { version: 1, name: 'x', lengthBeats: 16, meter: { num: 4, den: 4 }, tempo: 120, lanes, destination };
  const plan = await link.plan(session);
  return { fake, link, session, plan };
}

// ---------------------------------------------------------------- reading

test('status reads the versions', async () => {
  const statusOf = (...versions) => createLink(async () => connected(...versions)).status();
  assert.deepEqual(await statusOf('12.4.1'), { ok: true, live: '12.4.1', problems: [], start: '' });
  assert.match((await statusOf('12.3.6')).problems[0], /12\.4 or later/);
  const old = await statusOf('12.4.1', SCRIPT_VERSION - 1);
  assert.equal(old.ok, false);
  assert.match(old.problems[0], /restart Live/);
});

test('status says when nothing answers', async () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const result = await createLink(async () => { throw refused; }).status();
  assert.equal(result.ok, false);
  assert.match(result.problems[0], /Quit Live and open it again.*choose Curve in a row that says None/);
});

test('readSet lists tracks, devices and scenes in few calls', async () => {
  const { call, calls } = fakeLive();
  const set = await createLink(call).readSet();
  assert.deepEqual(set.tracks.map((t) => [t.path, t.name, t.kind, t.automatable]), [
    ['t0', 'Bass', 'midi', true], ['rt0', 'A-Reverb', 'return', false], ['mt', 'Main', 'main', false],
  ]);
  assert.deepEqual(set.tracks[0].devices[0], { path: 't0/d0', name: 'Serum', kind: 'plugin', depth: 0 });
  assert.deepEqual(set.scenes[1], { index: 1, name: '7' });
  assert.ok(calls.length <= 5);
});

test('targets have raw ranges, and say what was left out', async () => {
  const list = await createLink(fakeLive().call).targets('t0/d0');
  assert.deepEqual(list.map((t) => t.paramName), ['Device On', 'Cutoff']);
  assert.deepEqual(list[0].valueItems, ['Off', 'On']);
  assert.deepEqual({ ...list[1] }, {
    key: 't0/d0/p1', trackPath: 't0', trackId: '10', trackName: 'Bass', devicePath: 't0/d0', deviceName: 'Serum', paramName: 'Cutoff',
    paramIndex: 1, writeTarget: '102', min: 0, max: 1, quantized: false, valueItems: null, value: 0.5,
  });
  assert.match(list.notes[0], /rack macro: Mix/);
});

test('a plug-in with nothing configured says what to do', async () => {
  const link = createLink(fakeLive().call);
  await assert.rejects(link.targets('t0/d1'), (error) => error.code === 'no-parameters' && /"Echo".*Configure/.test(error.message));
  assert.match((await link.targets('t0')).notes.join(' '), /"Echo".*Configure/);
});

test('128 plug-in parameters take a limited number of calls', async () => {
  const set = objects();
  set[100].parameters = Array.from({ length: 128 }, (_, i) => 1000 + i);
  set[100].parameters.forEach((id, i) => { set[id] = knob(`live_set tracks 0 devices 0 parameters ${i}`, `P${i}`); });
  const { call, calls } = fakeLive({ set });
  assert.equal((await createLink(call).targets('t0/d0')).length, 128);
  assert.ok(calls.length < 30, `${calls.length} calls`);
});

test('the mixer has volume, pan and named sends, without pan in split stereo', async () => {
  const names = async (set) => (await createLink(fakeLive({ set }).call).mixerTargets('t0')).map((t) => `${t.writeTarget} ${t.paramName}`);
  assert.deepEqual(await names(objects()), ['volume Volume', 'pan Pan', 'send0 Send A-Reverb']);
  const split = objects();
  split[300].panning_mode = 1;
  assert.deepEqual(await names(split), ['volume Volume', 'send0 Send A-Reverb']);
});

test('return and main tracks cannot be automated', async () => {
  const link = createLink(fakeLive().call);
  await assert.rejects(link.mixerTargets('rt0'), { code: 'not-automatable' });
  await assert.rejects(link.targets('mt'), { code: 'not-automatable' });
});

test('the selected parameter is found, or null', async () => {
  assert.equal(await createLink(fakeLive().call).selectedTarget(), null);
  const selected = async (id) => (await createLink(fakeLive({ set: { ...objects(), selected: id } }).call).selectedTarget()).key;
  assert.equal(await selected(102), 't0/d0/p1');
  assert.equal(await selected(302), 't0/pan');
});

test('Live paths become Curve addresses, except where automation cannot reach', () => {
  assert.equal(keyFromLivePath('live_set tracks 3 devices 0 chains 1 devices 2 parameters 5'), 't3/d0/c1/d2/p5');
  assert.equal(keyFromLivePath('live_set tracks 3 devices 0 chains 1 mixer_device panning'), 't3/d0/c1/pan');
  assert.equal(keyFromLivePath('"live_set tracks 3 mixer_device sends 1"'), 't3/send1');
  assert.equal(keyFromLivePath('live_set tracks 3 devices 0 return_chains 1 devices 2 parameters 5'), null);
  assert.equal(keyFromLivePath('live_set tracks 3 devices 0 drum_pads 36 chains 0 devices 0 parameters 5'), null);
  assert.equal(keyFromLivePath('live_set master_track mixer_device volume'), null);
});

// ---------------------------------------------------------------- writing

test('write sends one call per clip', async () => {
  const { fake, link, plan } = await setup();
  const report = await link.write(plan);
  assert.equal(report.ok, true);
  assert.equal(report.undoSteps, 1);
  const [{ args, options }] = fake.writes();
  assert.equal(fake.writes().length, 1);
  assert.deepEqual(args, { id: '60', envelopes: '102: 1|1 0 / 5|1 1\nvolume: 1|1 0 / 5|1 1' });
  assert.equal(options.timeoutMs, 55000);
});

test('a parameter that changed after the preview is refused, and the others are written', async () => {
  const { fake, link, plan } = await setup();
  fake.set[102].name = 'Something else';
  const report = await link.write(plan);
  assert.equal(report.ok, false);
  assert.deepEqual(report.writes.map((w) => [w.laneIds, w.ok]), [[['t0/d0/p1'], false], [['t0/volume'], true]]);
  assert.equal(fake.writes()[0].args.envelopes, 'volume: 1|1 0 / 5|1 1');
});

test('ids from before a restart are refused', async () => {
  const { fake, link, session } = await setup();
  delete fake.set[102];
  const plan = await link.plan(session);
  assert.match(plan.blocked[0].reason, /Pick the parameter again/);
});

test('a renamed track or a changed clip is left alone', async () => {
  for (const change of [(set) => { set[10].name = 'Lead'; }, (set) => { set[60].loop_end = 32; }, (set) => { set[50] = set[51]; },
    // Another clip with the same length, as after scenes were moved.
    (set) => { set[50].clip = [61]; set[61] = { ...set[60] }; },
    // The points are written as bars and beats, so they would land in other places.
    (set) => { set[60].signature_numerator = 3; }]) {
    const { fake, link, plan } = await setup();
    change(fake.set);
    const report = await link.write(plan);
    assert.equal(report.ok, false);
    assert.equal(fake.writes().length, 0);
  }
});

test('a slot that was filled after the preview is not overwritten', async () => {
  const { fake, link, plan } = await setup({}, { kind: 'session', scene: 1 });
  assert.equal(plan.steps[0].action, 'create-clip');
  fake.set[51] = { has_clip: 1, clip: [60] };
  const report = await link.write(plan);
  assert.equal(report.ok, false);
  assert.match(report.writes[0].message, /There is a clip here now/);
  assert.equal(fake.writes().length, 0);
});

test('a failed line is reported, never as a success', async () => {
  const { link, plan } = await setup({ tools: {
    'ppal-update-clip': ({ id }) => ({ result: { id, path: 't0/s0', envelopes: 1, detail: 'envelope "102": the parameter is disabled or controlled by a macro' }, isError: false }),
  } });
  const report = await link.write(plan);
  assert.equal(report.ok, false);
  assert.deepEqual(report.writes.map((w) => [w.laneIds[0], w.ok]), [['t0/volume', true], ['t0/d0/p1', false]]);
  assert.equal(report.undoSteps, 1);
});

test('after a timeout nothing is tried again, and the report says so', async () => {
  for (const failure of [
    async () => { throw Object.assign(new Error('x'), { status: 504, body: { error: 'x', errorCode: 'timeout' } }); },
    async () => { throw new TypeError('fetch failed'); },
    async () => { throw Object.assign(new Error('x'), { status: 500, body: { error: 'Internal server error' } }); },
  ]) {
    const { fake, link, plan } = await setup({ tools: { 'ppal-update-clip': failure } });
    const report = await link.write(plan);
    assert.equal(fake.writes().length, 1);
    assert.equal(report.ok, false);
    assert.equal(report.undoSteps, 0);
    assert.match(report.writes[0].message, /may have been made anyway/);
  }
});

test('warnings from Live reach the report', async () => {
  const { link, plan } = await setup({ tools: {
    'ppal-update-clip': ({ id }) => ({ result: { id, envelopes: 2 }, isError: false, warnings: ['ignored unexpected argument(s): envelops'] }),
  } });
  assert.match((await link.write(plan)).warnings[0], /ignored unexpected argument/);
});

test('nothing is written with an old control surface or an old Live', async () => {
  for (const connect of [connected('12.4.1', SCRIPT_VERSION - 1), connected('12.3.2')]) {
    const { fake, link, plan } = await setup({ tools: { 'ppal-connect': () => connect } });
    await assert.rejects(link.write(plan), { code: 'not-ready' });
    assert.equal(fake.writes().length, 0);
  }
});

test('splitting needs a confirmation', async () => {
  const { fake, link, plan } = await setup({}, { kind: 'arrangement', startBeat: 16 });
  await assert.rejects(link.write(plan), { code: 'needs-confirm' });
  assert.equal(fake.writes().length, 0);
  const report = await link.write(plan, { confirm: 'skip' });
  assert.equal(report.ok, false);
  assert.equal(fake.writes().length, 0);
});

test('undo asks for exactly the steps of the write', async () => {
  const { fake, link } = await setup({ tools: { 'ppal-manage': ({ steps }) => ({ result: { undone: steps - 1, canUndo: false }, isError: false }) } });
  const result = await link.undo({ undoSteps: 3 });
  assert.deepEqual(fake.writes()[0].args, { action: 'undo', steps: 3 });
  assert.equal(result.ok, false);
  assert.match(result.message, /Only 2 of 3/);
  await assert.rejects(link.undo({ undoSteps: 0 }), { code: 'nothing' });
});

// ---------------------------------------------------------------- Live's answers

test('envelope answers', () => {
  const read = (envelopes, detail) => readEnvelopeAnswer({ id: '1', envelopes, detail }, ['472', 'pan', 'volume']);
  const oks = (answer) => answer.lines.map((line) => line.ok);

  assert.deepEqual(oks(read(3)), [true, true, true]);
  const noted = read(3, 'envelope "472": re-enabled its automation, which was overridden');
  assert.deepEqual(oks(noted), [true, true, true]);
  assert.equal(noted.warnings.length, 1);
  assert.deepEqual(oks(read(1, 'envelope "472": re-enabled its automation, which was overridden; envelope "pan": value 5 is outside -1..1; envelope "volume": no')), [true, false, false]);
  assert.deepEqual(oks(read('something went wrong')), [false, false, false]);
  assert.match(read(0, 'not written to the lane: Live copied no automation, as it does while Options > Lock Envelopes is on; x').lines[0].reason, /check that Lock Envelopes has no tick.*Report a problem/);

  const stalled = read(1, 'envelope "pan": the remote script did not answer in time; its points may still have landed; envelopes not written, since the next would wait the same way: "volume"');
  assert.deepEqual(oks(stalled), [true, false, false]);
  assert.equal(stalled.stalled, true);
  assert.deepEqual(oks(read(1, 'the request ran out of time; envelopes not written, re-run for "pan", "volume"')), [true, false, false]);
  assert.deepEqual(oks(read(2, 'something new')), [false, false, false]);
  assert.deepEqual(oks(readEnvelopeAnswer({ id: '1' }, ['472'])), [false]);

  const damaged = read(3, 'couldn\'t put the clip back (x); already changed: the lane was written; its copy is parked at t0[99|1]');
  assert.deepEqual(oks(damaged), [false, false, false]);
  assert.match(damaged.warnings[0], /Use Undo now/);
});

test('HTTP answers become plain errors', async () => {
  const answer = (status, body) => createHttpCall({ fetch: async () => new Response(JSON.stringify(body), { status }) })('ppal-connect', {});
  assert.deepEqual(await answer(200, { result: 1, isError: false }), { warnings: [], result: 1, isError: false });
  await assert.rejects(answer(504, { error: 'x', errorCode: 'timeout' }), { code: 'timeout' });
  await assert.rejects(answer(502, { error: 'x', errorCode: 'offline' }), { code: 'offline' });
  await assert.rejects(answer(404, { error: 'x' }), { code: 'outdated' });
  await assert.rejects(answer(400, { error: 'x' }), { code: 'bad-request' });
  await assert.rejects(answer(500, { error: 'x' }), { code: 'server' });
});

test('only the calls Curve needs are allowed', () => {
  const live = (operation, path = 'live_set') => checkCall('ppal-live-api', { path, operations: [operation] });
  assert.equal(live({ type: 'get-property', property: 'tempo' }), null);
  for (const operation of [
    { type: 'set', property: 'tempo', value: 1 }, { type: 'call', method: 'stop_playing' }, { type: 'goto', value: 'live_set' },
    { type: 'set-id', value: 'live_app' }, { type: 'get-property', property: 'view' }, { type: 'constructor' }, null,
  ]) assert.notEqual(live(operation), null);
  assert.notEqual(live({ type: 'exists' }, 'live_app'), null);
  assert.notEqual(checkCall('ppal-delete', {}), null);
  assert.notEqual(checkCall('constructor', {}), null);
  assert.notEqual(checkCall('ppal-update-clip', { id: '1', notes: '' }), null);
  assert.notEqual(checkCall('ppal-manage', { action: 'save' }), null);
  assert.notEqual(checkCall('ppal-create-clip', { path: 't0/s0,t1/s0', name: 'Curve', length: '1bar' }), null);
});

// ---------------------------------------------------------------- the simulator

test('against the simulated Live Set', async (t) => {
  const { createSimLive } = await import('../sim/sim-live.mjs');
  const start = async (destination, keys, lengthBeats = 16) => {
    const sim = createSimLive({ withGroup: true });
    const link = createLink((tool, args, options) => {
      assert.equal(checkCall(tool, args), null);
      return sim.call(tool, args, options);
    });
    const tracks = [...new Set(keys.map((key) => key.split('/')[0]))];
    const targets = (await Promise.all(tracks.map((path) => link.targets(path)))).flat();
    const points = [{ t: 0, v: 0.2, join: 'line' }, { t: lengthBeats / 2, v: 0.8, join: 'bend', bend: 0.5 }, { t: lengthBeats, v: 0.1, join: 'line' }];
    const lanes = keys.map((key) => ({ id: key, on: true, points, target: targets.find((target) => target.key === key) }));
    const session = { version: 1, name: 'x', lengthBeats, meter: { num: 4, den: 4 }, tempo: 122, lanes, destination };
    return { sim, link, plan: await link.plan(session) };
  };
  const clipsOf = (sim) => JSON.stringify(sim.state.tracks.map((track) => [track.sessionClips, track.arrangementClips].flat()
    .map(({ id, path, envelopes, ...rest }) => rest)));

  await t.test('session: writes, and undo brings everything back', async () => {
    const { sim, link, plan } = await start({ kind: 'session', scene: 1 }, ['t1/d1/p2', 't1/volume', 't2/d0/p1', 't3/send0', 't0/d0/c1/volume']);
    const before = JSON.stringify(sim.state.tracks);
    const report = await link.write(plan);
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(sim.clip('t2/s1').name, 'Curve');
    assert.deepEqual(sim.clip('t2/s1').envelopes[0].points[1], { t: 8, v: 0.8, join: 'bend', bend: 0.5 });
    assert.equal((await link.undo(report)).ok, true);
    assert.equal(JSON.stringify(sim.state.tracks), before);
  });

  await t.test('arrangement: splits, fills gaps, keeps every clip\'s content', async () => {
    const { sim, link, plan } = await start({ kind: 'arrangement', startBeat: 48 }, ['t1/d1/p2', 't2/d0/p1'], 32);
    const before = JSON.stringify(sim.state.tracks);
    const report = await link.write(plan, { confirm: true });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal((await link.undo(report)).ok, true);
    assert.equal(JSON.stringify(sim.state.tracks), before);
  });

  await t.test('failures are reported and nothing is repeated', async () => {
    const lost = await start({ kind: 'session', scene: 0 }, ['t1/d1/p2']);
    lost.sim.setSwitches({ failNext: { tool: 'ppal-update-clip', status: 504, afterWriting: true } });
    const report = await lost.link.write(lost.plan);
    assert.equal(report.ok, false);
    assert.match(report.writes[0].message, /may have been made anyway/);

    const locked = await start({ kind: 'arrangement', startBeat: 0 }, ['t0/volume'], 32);
    const before = clipsOf(locked.sim);
    locked.sim.setSwitches({ lockEnvelopes: true });
    const answer = await locked.link.write(locked.plan);
    assert.equal(answer.ok, false);
    assert.match(answer.writes[0].message, /Lock Envelopes/);
    assert.equal(clipsOf(locked.sim), before);

    const offline = await start({ kind: 'session', scene: 0 }, ['t1/d1/p2']);
    offline.sim.setSwitches({ offline: true });
    await assert.rejects(offline.link.write(offline.plan), { code: 'offline' });
      });
});

// ---------------------------------------------------------------- the right track and the right place

/** Two tracks with the names Live gives by itself: a new first track takes the name of the old one. */
function insertTrack(set) {
  set[10].name = '2-MIDI';
  set[11] = { ...set[10], path: 'live_set tracks 0', name: '1-MIDI', devices: [], mixer_device: [310], clip_slots: [55, 55] };
  set[55] = { has_clip: 0, clip: [] };
  set[310] = mixer(310);
  set[311] = knob('live_set tracks 0 mixer_device volume', 'Track Volume');
  set[312] = knob('live_set tracks 0 mixer_device panning', 'Track Panning', { min: -1 });
  set[1].tracks = [11, 10];
}

async function volumeOnly(destination) {
  const set = objects();
  set[10].name = '1-MIDI';
  const fake = fakeLive({ set, tools: { 'ppal-create-clip': () => ({ result: { id: '99' }, isError: false }) } });
  const link = createLink(fake.call);
  const target = (await link.mixerTargets('t0')).find((t) => t.key === 't0/volume');
  const session = { lengthBeats: 16, meter: { num: 4, den: 4 }, lanes: [{ id: 'a', on: true, points: POINTS, target }], destination };
  return { set, fake, link, session };
}

test('a new track that takes the name of the old one is not written to', async () => {
  const { set, fake, link, session } = await volumeOnly({ kind: 'session', scene: 1 });
  const plan = await link.plan(session);
  assert.deepEqual(plan.blocked, []);
  insertTrack(set);
  assert.equal((await link.write(plan)).ok, false);
  assert.equal(fake.writes().length, 0);
  const later = await link.plan(session);
  assert.equal(later.steps.length, 0);
  assert.match(later.blocked[0].reason, /moved/);
});

test('a device parameter with the same id in another Set is not written to', async () => {
  const { fake, link, session } = await setup();
  fake.set[10].name = 'Vocal';
  const plan = await link.plan(session);
  assert.equal(plan.steps.length, 0);
  assert.equal(plan.blocked.length, 2);
});

test('nothing is placed by bar number after the time signature changed', async () => {
  const { set, fake, link, session } = await volumeOnly({ kind: 'arrangement', startBeat: 64 });
  const plan = await link.plan(session);
  assert.equal(plan.steps[0].action, 'create-clip');
  set[1].signature_numerator = 3;
  const report = await link.write(plan);
  assert.equal(report.ok, false);
  assert.match(report.writes[0].message, /time signature/);
  assert.equal(fake.writes().length, 0);
});

test('the plan says that automation already in a clip is replaced', async () => {
  const { plan } = await setup();
  assert.ok(plan.notes.some((note) => /already.*replaced/.test(note)));
});

test('an Arrangement write says when a track still follows the Session', async () => {
  for (const [slot, expected] of [[0, true], [-2, true], [-1, false]]) {
    const { set, link, session } = await volumeOnly({ kind: 'arrangement', startBeat: 0 });
    set[10].playing_slot_index = slot;
    const plan = await link.plan({ ...session, lengthBeats: 64, lanes: session.lanes.map((lane) => ({ ...lane, points: [{ t: 0, v: 0, join: 'line' }, { t: 64, v: 1, join: 'line' }] })) });
    const report = await link.write(plan, { confirm: true });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.warnings.some((text) => /"1-MIDI" is still following.*Back to Arrangement/.test(text)), expected, `slot ${slot}: ${JSON.stringify(report)}`);
  }
});

test('after tracks move, a numbered name that now means another track is not trusted', async () => {
  const { set, link, session } = await volumeOnly({ kind: 'session', scene: 1 });
  insertTrack(set);
  const found = await readAgain(link, session);
  assert.equal(found.problems[0]?.reason, 'ambiguous');
  assert.deepEqual(found.problems[0].candidates.map((t) => t.key), ['t0/volume', 't1/volume']);
  assert.equal((await link.plan(found.session)).steps.length, 0);
});

test('a numbered track that did not move is found again, also when Live gives new ids', async () => {
  const { set, link, session } = await volumeOnly({ kind: 'session', scene: 1 });
  assert.deepEqual((await readAgain(link, session)).problems, []);
  set[17] = set[10];
  delete set[10];
  set[1].tracks = [17];
  assert.deepEqual((await readAgain(link, session)).problems, []);
});

/** What the page does for "Find parameters in Live again". */
async function readAgain(link, session) {
  const { devicePaths, mixerTrackPaths } = rematchCandidates(session, await link.readSet());
  const lists = await Promise.all([...devicePaths.map(link.targets), ...mixerTrackPaths.map(link.mixerTargets)]);
  return rematch(session, lists.flat());
}

// ---------------------------------------------------------------- ids that mean something else after a restart

async function deviceOnLane() {
  const { fake, link, session } = await setup();
  const target = (await link.targets('t0/d0')).find((t) => t.paramName === 'Device On');
  return { fake, link, session: { ...session, lanes: [{ ...session.lanes[0], target }] } };
}

test('an id that now belongs to a control with the same name on another device is not written to', async () => {
  const { fake: { set }, link, session } = await deviceOnLane();
  assert.equal((await link.plan(session)).blocked.length, 0);
  [set[101].path, set[201].path] = [set[201].path, set[101].path];
  [set[100].parameters, set[200].parameters] = [[201, 102, 103], [101]];
  const plan = await link.plan(session);
  assert.equal(plan.steps.length, 0);
  assert.match(plan.blocked[0].reason, /Pick the parameter again/);
});

test('a device that moved is still written to, unless another one has its name', async () => {
  const { fake: { set }, link, session } = await deviceOnLane();
  const swap = () => {
    for (const id of [100, 101, 102, 103]) set[id].path = set[id].path.replace('devices 0', 'devices 1');
    for (const id of [200, 201]) set[id].path = set[id].path.replace('devices 1', 'devices 0');
    set[10].devices = [200, 100];
  };
  swap();
  assert.equal((await link.plan(session)).blocked.length, 0);
  set[200].name = 'Serum';
  assert.match((await link.plan(session)).blocked[0].reason, /more than one is named "Serum"/);
});

// ---------------------------------------------------------------- undo

/** A simulated Set with one write into the Arrangement, where Live gives the clip a new id. */
async function written({ destination = { kind: 'arrangement', startBeat: 0 }, switches = {}, key = 't1/d1/p2' } = {}) {
  const { createSimLive } = await import('../sim/sim-live.mjs');
  const sim = createSimLive();
  const calls = [];
  const link = createLink((tool, args, options) => { calls.push(tool); return sim.call(tool, args, options); });
  const target = (await link.targets('t1')).find((t) => t.key === key);
  const points = [{ t: 0, v: 0, join: 'line' }, { t: 32, v: 1, join: 'line' }];
  const session = { lengthBeats: 32, meter: { num: 4, den: 4 }, destination, lanes: [{ id: 'a', on: true, target, points }] };
  const before = JSON.stringify(sim.state.tracks);
  const plan = await link.plan(session);
  sim.setSwitches(switches);
  const report = await link.write(plan, { confirm: true });
  return { sim, link, report, before, calls };
}

test('undo in Curve does nothing when the write was already undone in Live', async () => {
  const { sim, link, report } = await written();
  assert.ok(report.ok, JSON.stringify(report));
  for (let i = 0; i < report.undoSteps; i += 1) sim.undo();
  const now = JSON.stringify(sim.state.tracks);
  await assert.rejects(link.undo(report), { code: 'changed' });
  assert.equal(JSON.stringify(sim.state.tracks), now);
});

test('undo goes on past newer changes elsewhere until the write is gone, and says so', async () => {
  const { sim, link, report, before } = await written();
  for (let i = 0; i < report.undoSteps; i += 1) sim.moveParameter('t2/volume', 0.1 + i / 100);
  const result = await link.undo(report);
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /check that change/);
  assert.equal(result.undone, report.undoSteps * 2);
  assert.equal(JSON.stringify(sim.state.tracks), before);
});

test('undo keeps to the counted steps when the clips on the track were changed after the write', async () => {
  const { sim, link, report } = await written({ destination: { kind: 'arrangement', startBeat: 256 }, key: 't1/pan' });
  await sim.call('ppal-create-clip', { path: 't1[101|1]', name: 'Mine', length: '1bar' });
  const result = await link.undo(report);
  assert.equal(result.ok, false);
  assert.equal(result.undone, report.undoSteps);
  assert.match(result.message, /clips from this write are still there/);
});

test('undo works once for a write, also when it is asked for twice', async () => {
  const { sim, link, report, before, calls } = await written();
  assert.equal((await link.undo(report)).ok, true);
  assert.equal(JSON.stringify(sim.state.tracks), before);
  assert.equal(calls[calls.indexOf('ppal-manage') - 1], 'ppal-live-api');
  await assert.rejects(link.undo(report), { code: 'nothing' });
  assert.equal(JSON.stringify(sim.state.tracks), before);
});

test('with Lock Envelopes on, undo also takes back the clips that were made', async () => {
  const { sim, link, report, before } = await written({ destination: { kind: 'arrangement', startBeat: 256 }, switches: { lockEnvelopes: true }, key: 't1/pan' });
  assert.equal(report.ok, false);
  assert.ok(report.undoSteps > 0);
  assert.equal((await link.undo(report)).ok, true);
  assert.equal(JSON.stringify(sim.state.tracks), before);
});

test('a write that fails after the old automation was removed can be undone from Curve', async () => {
  const detail = 'envelope "102": writing the envelope failed (RuntimeError: x); the old automation was lost';
  const { link, plan } = await setup({ tools: { 'ppal-update-clip': ({ id }) => ({ result: { id, envelopes: 0, detail }, isError: false }) } });
  const report = await link.write(plan);
  assert.equal(report.ok, false);
  assert.equal(report.undoSteps, 1);
  assert.match(report.writes[0].message, /Use Undo now/);
  assert.equal(readEnvelopeAnswer({ id: '1', envelopes: 0, detail: 'envelope "102": the parameter is disabled or controlled by a macro' }, ['102']).damaged, false);
});

test('undo does not claim success when the last step of the write got no answer', async () => {
  const { createSimLive } = await import('../sim/sim-live.mjs');
  const sim = createSimLive();
  const link = createLink((tool, args, options) => sim.call(tool, args, options));
  const target = (await link.targets('t1')).find((t) => t.key === 't1/pan');
  const lanes = [{ id: 'a', on: true, target, points: [{ t: 0, v: 0, join: 'line' }, { t: 16, v: 1, join: 'line' }] }];
  const plan = await link.plan({ lengthBeats: 16, meter: { num: 4, den: 4 }, lanes, destination: { kind: 'arrangement', startBeat: 256 } });
  assert.deepEqual(plan.steps.map((step) => step.action), ['create-clip', 'write']);
  sim.setSwitches({ failNext: { tool: 'ppal-update-clip', status: 504, afterWriting: true } });
  const report = await link.write(plan);
  assert.deepEqual([report.ok, report.undoSteps, report.unsure], [false, 1, true]);
  const result = await link.undo({ ...report, clipIds: [] });
  assert.equal(result.ok, false);
  assert.match(result.message, /may still be there/);
});

const IN_CLIP = { destination: { kind: 'session', scene: 0 } };

test('undo of a write into a clip that was there already checks the automation in it', async () => {
  const { sim, link, report, before } = await written(IN_CLIP);
  assert.equal(report.changedClips.length, 1);
  assert.equal((await link.undo(report)).ok, true);
  assert.equal(JSON.stringify(sim.state.tracks), before);
});

test('a write into a clip that was undone in Live already is not undone again', async () => {
  const { sim, link, report } = await written(IN_CLIP);
  sim.undo();
  const now = JSON.stringify(sim.state.tracks);
  await assert.rejects(link.undo(report), { code: 'changed' });
  assert.equal(JSON.stringify(sim.state.tracks), now);
});

test('undo says so when the automation in the clip is still there', async () => {
  const { sim, link, report } = await written(IN_CLIP);
  sim.moveParameter('t2/volume', 0.33);
  const result = await link.undo(report);
  assert.equal(result.ok, false);
  assert.match(result.message, /automation from this write is still there/);
});

test('undo does not claim success when the automation cannot be read', async () => {
  const { sim, link, report } = await written(IN_CLIP);
  sim.setSwitches({ offline: true });
  const result = await link.undo(report).catch((error) => error);
  assert.notEqual(result.ok, true);
  assert.match(result.message, /not connected to Live/);
});

test('undo of several steps goes on when only the newest of them were taken back', async () => {
  const { sim, link, report, before } = await written({ destination: { kind: 'arrangement', startBeat: 256 }, key: 't1/pan' });
  assert.equal(report.undoSteps, 2);
  sim.moveParameter('t2/volume', 0.33);
  assert.equal((await link.undo(report)).ok, true);
  assert.equal(JSON.stringify(sim.state.tracks), before);
});

// ---------------------------------------------------------------- the Set changes during a write

/** A simulated Set where something can happen `before` or `after` each call of a write. */
async function interrupted({ keys, destination, prepare = () => {}, before = () => {}, after = () => {} }) {
  const { createSimLive } = await import('../sim/sim-live.mjs');
  const { kids, root } = await import('../sim/model.mjs');
  const sim = createSimLive();
  const tracks = () => kids(sim.context.set, root(sim.context.set), 'tracks');
  prepare({ sim, tracks });
  let isWriting = false;
  const link = createLink(async (tool, args, options) => {
    const instead = isWriting ? before({ sim, tracks, tool, args }) : null;
    const answer = instead ?? await sim.call(tool, args, options);
    return (isWriting ? after({ sim, tracks, tool, args, answer }) : null) ?? answer;
  });
  const targets = [];
  for (const key of keys) targets.push((await link.targets(key.split('/')[0])).find((t) => t.key === key));
  const lanes = targets.map((target, i) => ({ id: `L${i}`, on: true, target, points: POINTS }));
  const plan = await link.plan({ lengthBeats: 16, meter: { num: 4, den: 4 }, lanes, destination });
  isWriting = true;
  const report = await link.write(plan, { confirm: true });
  isWriting = false;
  return { sim, link, plan, report };
}

test('a split is counted for undo also when the track was renamed meanwhile', async () => {
  const { report, sim, link } = await interrupted({
    keys: ['t1/d1/p2'], destination: { kind: 'arrangement', startBeat: 16 },
    after: ({ tracks, args }) => { if (args.arrangementSplit) tracks()[1].props.name = 'Bass 2'; },
  });
  assert.equal(report.ok, false);
  assert.equal(report.undoSteps, 1);
  assert.equal((await link.undo(report)).ok, true);
  assert.equal(sim.state.tracks[1].arrangementClips.length, 1);
});

test('a split that stopped halfway is reported, and can be undone', async () => {
  const { report } = await interrupted({
    keys: ['t1/d1/p2'], destination: { kind: 'arrangement', startBeat: 0 },
    before: ({ sim, args }) => {
      if (!args.arrangementSplit) return null;
      sim.context.set.nodes[Number(args.id)].props.end_time = 16;
      return { result: { id: args.id, detail: 'arrangementSplit failed: the clip may be left partly cut' }, isError: false, warnings: [] };
    },
  });
  assert.equal(report.undoSteps, 1);
  assert.match(report.writes[0].message, /only partly split/);
});

test('after an answer that Live did not finish in time, undo does not claim success', async () => {
  let writes = 0;
  const { report, link } = await interrupted({
    keys: ['t1/d1/p2', 't0/volume'], destination: { kind: 'session', scene: 1 },
    after: ({ args, answer }) => {
      writes += args.envelopes ? 1 : 0;
      if (!args.envelopes || writes < 2) return null;
      const detail = 'envelope "volume": the remote script did not answer in time; its points may still have landed';
      return { result: { id: args.id, path: answer.result.path, envelopes: 0, detail }, isError: false, warnings: [] };
    },
  });
  assert.equal(report.unsure, true);
  assert.equal((await link.undo(report)).ok, false);
});

test('an empty new clip is reported also when another track has the same name', async () => {
  let writes = 0;
  const { report } = await interrupted({
    keys: ['t1/volume', 't2/volume'], destination: { kind: 'session', scene: 4 },
    prepare: ({ tracks }) => { tracks()[2].props.name = 'Bass'; },
    before: ({ args }) => {
      writes += args.envelopes ? 1 : 0;
      return args.envelopes && writes === 2 ? { result: 'Error: made to fail', isError: true } : null;
    },
  });
  assert.deepEqual(report.writes.map((write) => write.ok), [true, false]);
  assert.equal(report.clipIds.length, 2);
  assert.match(report.warnings.join(' '), /new clip named "Curve" was added.*no automation/);
});

test('a send that now goes to another return track with the same name is not written to', async () => {
  const set = objects();
  const fake = fakeLive({ set });
  const link = createLink(fake.call);
  const target = (await link.mixerTargets('t0')).find((t) => t.key === 't0/send0');
  assert.equal(target.returnId, '20');
  const session = { lengthBeats: 16, meter: { num: 4, den: 4 }, lanes: [{ id: 'a', on: true, points: POINTS, target }], destination: { kind: 'session', scene: 0 } };
  assert.equal((await link.plan(session)).steps.length, 1);
  // The first return track was deleted, and Live gave the second one the letter A.
  set[1].return_tracks = [21];
  set[21] = { name: 'A-Reverb' };
  assert.equal((await link.plan(session)).steps.length, 0);
  const found = await readAgain(link, session);
  assert.deepEqual(found.problems.map((p) => p.reason), ['ambiguous']);
  assert.equal(found.session.lanes[0].target.writeTarget, null);
});

test('scenes that were deleted after the preview are not all added again', async () => {
  const { fake, link, plan } = await setup({}, { kind: 'session', scene: 1 });
  assert.equal(plan.steps[0].action, 'create-clip');
  fake.set[10].clip_slots = [];
  const report = await link.write(plan);
  assert.equal(report.ok, false);
  assert.match(report.writes[0].message, /Scenes were deleted/);
  assert.equal(fake.writes().length, 0);
});
