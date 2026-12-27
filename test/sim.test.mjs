import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { valueAt } from '../engine/curve.mjs';
import { defaultRecipe, generate, METHODS } from '../engine/generators.mjs';
import { toNotation } from '../engine/notation.mjs';
import { SCRIPT_VERSION } from '../live/api.mjs';
import { startSimServer } from '../sim/server.mjs';
import { createSimLive, valueAtTime } from '../sim/sim-live.mjs';

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not close to ${expected}`);
const write = (sim, path, envelopes) => sim.call('ppal-update-clip', { path, envelopes });

// ---------------------------------------------------------------- compared with Producer Pal

// Recorded by running Producer Pal 2.6.1's own code (src/live-api-adapter) on this simulated Set:
// [options, tool, arguments, its result, its warnings]. New ids are compared only as "a new id",
// because Producer Pal makes and deletes extra clips on the way. The automation of a clip is
// given as numbers, as Curve's own script does.
const RECORDED = [
  [{},"ppal-read-live-set",{"include":["tracks"]},{"name":"Curve demo","tempo":122,"timeSignature":"4/4","sceneCount":6,"tracks":[{"id":"20","path":"t0","type":"midi","name":"Drums","instrument":"Drum Rack","sessionClipCount":3,"arrangementClipCount":2,"deviceCount":2},{"id":"75","path":"t1","type":"midi","name":"Bass","instrument":"Operator","sessionClipCount":2,"arrangementClipCount":1,"deviceCount":2},{"id":"111","path":"t2","type":"midi","name":"Pad","instrument":"Example Synth","sessionClipCount":1,"arrangementClipCount":2,"deviceCount":3},{"id":"146","path":"t3","type":"audio","name":"Vocal","sessionClipCount":2,"arrangementClipCount":1,"deviceCount":3}],"returnTracks":[{"id":"195","path":"rt0","name":"A-Reverb","deviceCount":1},{"id":"209","path":"rt1","name":"B-Delay","deviceCount":1}],"mainTrack":{"id":"221","path":"mt","name":"Main","deviceCount":1}},[]],
  [{},"ppal-read-track",{"path":"t2","include":["arrangement-clips","devices","mixer"]},{"id":"111","path":"t2","type":"midi","name":"Pad","instrument":"Example Synth","gainDb":-6,"pan":0,"sends":[{"gainDb":-70,"return":"A-Reverb","returnId":"195"},{"gainDb":-70,"return":"B-Delay","returnId":"209"}],"automation":["gainDb"],"sessionClipCount":1,"arrangementClips":[{"id":"144","name":"Chords","path":"t2[5|1]","arrangementLength":"8bar"},{"id":"145","name":"Chords, late","path":"t2[15|3.5]","arrangementLength":"5bar+n5/16"}],"devices":[{"id":"118","path":"t2/d0","type":"instrument: Example Synth"},{"id":"125","path":"t2/d1","type":"audio-effect: Auto Filter"},{"id":"135","path":"t2/d2","type":"audio-effect: Example Echo"}]},[]],
  [{},"ppal-read-track",{"path":"t0","include":["drum-map"]},{"id":"20","path":"t0","type":"midi","name":"Drums","instrument":"Drum Rack","sessionClipCount":3,"arrangementClipCount":2,"deviceCount":2,"drumMap":{"C1":"Kick","D1":"Snare","Gb1":"Closed Hat"},"drumRackPath":"t0/d0"},[]],
  [{"withGroup":true},"ppal-read-track",{"path":"t4","include":["session-clips"]},{"id":"195","path":"t4","type":"audio","name":"Backing","isGroup":true,"sessionClips":[],"deviceCount":1},[]],
  [{},"ppal-read-device",{"path":"t0/d0","include":["chains"],"maxDepth":1},{"id":"27","path":"t0/d0","type":"drum-rack","drumPads":[{"path":"t0/d0/pC1","name":"Kick","pitch":"C1","chains":[{"id":"31","path":"t0/d0/pC1/c0","type":"drum-chain","name":"Kick","color":"#FF94A6","mappedPitch":"C1","devices":[{"id":"35","path":"t0/d0/pC1/c0/d0","type":"instrument: Simpler","name":"Kick"}]}]},{"path":"t0/d0/pD1","name":"Snare","pitch":"D1","chains":[{"id":"40","path":"t0/d0/pD1/c0","type":"drum-chain","name":"Snare","color":"#FF94A6","mappedPitch":"D1","devices":[{"id":"44","path":"t0/d0/pD1/c0/d0","type":"instrument: Simpler","name":"Snare"}]}]},{"path":"t0/d0/pGb1","name":"Closed Hat","pitch":"Gb1","chains":[{"id":"49","path":"t0/d0/pGb1/c0","type":"drum-chain","name":"Closed Hat","color":"#FF94A6","mappedPitch":"Gb1","devices":[{"id":"53","path":"t0/d0/pGb1/c0/d0","type":"instrument: Simpler","name":"Closed Hat"}]}]}]},[]],
  [{},"ppal-read-device",{"path":"t3/d1","include":["chains"],"maxDepth":1},{"id":"163","path":"t3/d1","type":"audio-effect-rack","name":"Echo throws","chains":[{"id":"166","path":"t3/d1/c0","type":"chain","name":"Dry","color":"#FF94A6","devices":[]},{"id":"170","path":"t3/d1/c1","type":"chain","name":"Echo","color":"#FF94A6","devices":[{"id":"174","path":"t3/d1/c1/d0","type":"audio-effect: Delay"}]}]},[]],
  [{},"ppal-read-device",{"path":"t1/d1","include":["param-values"]},{"id":"92","path":"t1/d1","type":"audio-effect: Auto Filter","parameters":[{"id":"93","name":"Device On","value":"On"},{"id":"94","name":"Filter Type","value":"Lowpass","options":["Lowpass","Highpass","Bandpass","Notch","Morph"]},{"id":"95","name":"Frequency","value":1450,"min":20,"max":20000,"unit":"Hz","automation":"active"},{"id":"96","name":"Resonance","value":20,"min":0,"max":100,"unit":"%"},{"id":"97","name":"Drive","value":0,"min":0,"max":24,"unit":"dB"},{"id":"98","name":"LFO Amount","value":0,"min":-100,"max":100,"unit":"%"},{"id":"99","name":"LFO Rate","value":30,"min":0,"max":100,"unit":"%"},{"id":"100","name":"LFO Waveform","value":"Sine","options":["Sine","Triangle","Square","Random"]},{"id":"101","name":"Dry/Wet","value":100,"min":0,"max":100,"unit":"%"}]},[]],
  [{},"ppal-read-device",{"path":"t0/d1","include":["params"]},{"id":"58","path":"t0/d1","type":"audio-effect: Compressor","parameters":[{"name":"sidechainSourceTrackId","value":null},{"name":"sidechainChannel","value":null},{"id":"59","name":"Device On"},{"id":"60","name":"Threshold"},{"id":"61","name":"Ratio"},{"id":"62","name":"Output Gain"},{"id":"63","name":"Dry/Wet"}]},[]],
  [{},"ppal-read-device",{"path":"t2/d2","include":["params"]},{"id":"135","path":"t2/d2","type":"audio-effect: Example Echo","parameters":[{"id":"136","name":"Device On"}]},[]],
  [{},"ppal-read-clip",{"path":"t1/s1","include":["timing","envelopes"]},{"id":"109","type":"midi","name":"Bassline opening","envs":true,"path":"t1/s1","timeSignature":"4/4","looping":true,"start":"1|1","end":"5|1","length":"4bar","envelopes":[{"parameter":"Frequency","id":"95","eventCount":3,"events":[{"time":0,"value":0.2,"coefficients":[0.7,0.1,0.9,0.3]},{"time":12,"value":0.8},{"time":16,"value":0.3}]}]},[]],
  [{},"ppal-read-clip",{"path":"t2[15|3.5]","include":["timing","envelopes"]},{"id":"145","type":"midi","name":"Chords, late","path":"t2[15|3.5]","arrangementLength":"5bar+n5/16","timeSignature":"4/4","looping":false,"start":"1|1","end":"6|2.25","length":"5bar+n5/16","envelopes":"Live doesn't give an arrangement clip envelopes of its own: its automation lives in the track's automation lane. Automate a session clip and duplicate that to the arrangement."},[]],
  [{},"ppal-read-clip",{"path":"t1/s4"},"Error: no clip at t1/s4",[]],
  [{},"ppal-update-clip",{"path":"t1/s0","envelopes":"volume: 1|1 0.2 ~0.5 3|1 0.9 _ 5|1 0.1\npan: 1|1 5"},{"id":"108","path":"t1/s0","detail":"envelope \"pan\": value 5.0 is outside -1.0..1.0","envelopes":1},[]],
  [{},"ppal-update-clip",{"path":"t1/s0","envelopes":"9999: 1|1 0\n75: 1|1 0\n28: 1|1 0\nsend7: 1|1 0\n85: 1|1 0.1 / 2|1 0.9\nvolume: 2|1 0 / 1|1 1"},{"id":"108","path":"t1/s0","detail":"envelope \"9999\": no Live object with id 9999; envelope \"75\": id 75 is a Track, not a parameter; envelope \"28\": id 28 is not on the clip's track (t1), and a clip can only automate its own track; envelope \"send7\": mixer parameter must be volume, pan or send0..; envelope \"85\": values span 0.1..0.9 of the param's -48..48 range; envelope \"volume\": Envelope points must run forwards in time, but \"1|1 1\" comes before the point before it","envelopes":1},[]],
  [{},"ppal-update-clip",{"path":"t1/s0","envelopes":"volume: 1|1 0\n78: 1|1 1"},{"id":"108","path":"t1/s0","envelopes":"not written: \"volume\" and \"78\" are the same parameter; give one line per parameter, since each replaces that parameter's whole envelope"},[]],
  [{},"ppal-update-clip",{"path":"t0/s0","envelopes":"t0/d0/c1/volume: 1|1 0"},{"id":"70","path":"t0/s0","envelopes":1},["t0/d0/pD1/c0 is the preferred spelling for this drum chain: the pad's pitch is the note that plays it, so paths line up with the notes in a clip. A rack numbers its chains in creation order where a pad numbers its own layers, so a rack-relative index names a different chain as soon as a pad holds more than one."]],
  [{},"ppal-update-clip",{"path":"t1/s0","envelopes":"cutoff: 1|1 1"},"Error: Invalid envelopes target \"cutoff\" in \"cutoff: 1|1 1\": expected a parameter id, or volume, pan, send0.. (a rack chain's as t0/d0/c1/volume), or a hosted plug-in's param like t0/d0/h56",[]],
  [{},"ppal-update-clip",{"path":"t1/s0","envelopes":"volume: 1|1 1 ~2 2|1 0"},"Error: Invalid envelopes line \"volume: 1|1 1 ~2 2|1 0\": Invalid envelope curve \"~2\": the amount must be from -1 to 1, like \"~0.5\" in \"1|1 0 ~0.5 2|1 1\"",[]],
  [{},"ppal-update-clip",{"path":"t1/s0","envelopes":""},"Error: envelopes is blank: write one \"<target>: <notation>\" line per parameter, or leave it out",[]],
  [{},"ppal-update-clip",{"path":"t3/s2","envelopes":"volume: 1|1 0"},{"id":"193","path":"t3/s2","detail":"envelope \"volume\": not written: an unwarped audio clip can't play envelopes. Set warping: true on the clip, then write it again","envelopes":0},[]],
  [{},"ppal-update-clip",{"path":"t1[1|1]","envelopes":"pan: 1|1 5"},{"id":"110","path":"t1[1|1]","detail":"envelope \"pan\": value 5.0 is outside -1.0..1.0; the clip and its lane are unchanged","envelopes":0},[]],
  [{},"ppal-update-clip",{"path":"t2[15|3.5]","arrangementSplit":"17|1, 40|1"},[{"id":"145","path":"t2[15|3.5]"},{"id":"235","path":"t2[17|1]"}],["arrangementSplit cut nothing at 40|1: no clip in the call spans it."]],
  [{},"ppal-update-clip",{"path":"t2/s0","arrangementSplit":"2|1"},"Error: arrangementSplit ignored: this is a session clip",[]],
  [{"liveVersion":"12.3"},"ppal-update-clip",{"path":"t1[1|1]","envelopes":"volume: 1|1 1"},{"id":"110","path":"t1[1|1]","detail":"envelope \"volume\": not written: writing envelope points requires Live 12.4 or later. An empty line still clears an envelope; the clip and its lane are unchanged","envelopes":0},[]],
  [{"lockEnvelopes":true},"ppal-update-clip",{"path":"t1[1|1]","envelopes":"volume: 1|1 1"},{"id":"240","path":"t1[1|1]","envelopes":0,"detail":"not written to the lane: Live copied no automation, as it does while Options > Lock Envelopes is on; have the user turn it off, then re-run"},[]],
  [{},"ppal-create-clip",{"path":"t2/s1","length":"4bar","name":"Curve"},{"id":"232","path":"t2/s1"},[]],
  [{},"ppal-create-clip",{"path":"t3/s0"},"Error: track t3 (id 146) is audio; a MIDI clip needs a MIDI track",[]],
  [{},"ppal-create-clip",{"path":"t2[15|1]","length":"9bar"},{"id":"232","path":"t2[15|1]","detail":"overwrote the clip at t2[15|3.5]"},[]],
  [{},"ppal-manage",{"action":"undo"},"Error: nothing to undo",[]],
  [{},"ppal-playback",{"action":"play-scene","path":"s1"},{"playing":true,"scene":{"id":"13","path":"s1"}},[]],
  [{},"ppal-select",{"path":"t1/d1"},{"selectedDevice":{"id":"92","path":"t1/d1"}},[]],
  [{},"ppal-live-api",{"path":"live_set tracks 1 devices 1 parameters 2","operations":[{"type":"get","property":"min"},{"type":"get-property","property":"name"},{"type":"exists"}]},{"path":"live_set tracks 1 devices 1 parameters 2","id":"95","results":[[0],"Frequency",true]},[]],
  [{},"ppal-live-api",{"path":"live_set view selected_parameter","operations":[{"type":"exists"},{"type":"get","property":"name"},{"type":"get-property","property":"name"}]},{"path":"","id":"0","results":[false,1,null]},[]]
];

/** Replace ids that did not exist before the call, and put object keys in one order. */
function comparable(value, sim) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, k === 'id' && Number(v[k]) >= sim.firstNewId ? 'new' : sort(v[k])]));
  };
  return sort(value);
}

for (const [options, tool, args, result, warnings] of RECORDED) {
  test(`same answer as Producer Pal: ${tool} ${JSON.stringify(args).slice(0, 90)} ${Object.keys(options)}`, async () => {
    const sim = createSimLive(options);
    const mark = { firstNewId: sim.context.set.nextId };
    const answer = await sim.call(tool, args);
    assert.deepEqual(comparable(answer.result, mark), comparable(result, mark));
    assert.deepEqual(answer.warnings, warnings);
    assert.equal(answer.isError, typeof result === 'string');
  });
}

// ---------------------------------------------------------------- writing to session clips

test('a session clip gets the points as written, with bends and jumps', async () => {
  const sim = createSimLive();
  await write(sim, 't1/s0', 'pan: 1|1 -1 ~0.5 2|1 1 _ 3|1 0 / 3|3 0.5 / 3|3 -0.5');
  const [envelope] = sim.clip('t1/s0').envelopes;
  assert.equal(envelope.key, 't1/pan');
  assert.deepEqual(envelope.points, [
    { t: 0, v: 0, join: 'line' }, { t: 4, v: 1, join: 'bend', bend: 0.5 }, { t: 8, v: 0.5, join: 'hold' },
    { t: 10, v: 0.75, join: 'line' }, { t: 10, v: 0.25, join: 'hold' },
  ]);
  assert.equal(sim.lane('t1/pan'), null, 'the arrangement lane is untouched');
});

test('a positive bend is above the straight line, whichever way the ramp goes', async () => {
  const sim = createSimLive();
  for (const [from, to] of [[0, 1], [1, 0]]) {
    await write(sim, 't1/s0', `volume: 1|1 ${from} ~0.6 2|1 ${to}`);
    assert.ok(valueAtTime(sim.clip('t1/s0').envelopes[0], 2) > 0.6);
    await write(sim, 't1/s0', `volume: 1|1 ${from} ~-0.6 2|1 ${to}`);
    assert.ok(valueAtTime(sim.clip('t1/s0').envelopes[0], 2) < 0.4);
  }
});

test('writing replaces the whole envelope, and an empty line removes it', async () => {
  const sim = createSimLive();
  await write(sim, 't1/s0', 'volume: 1|1 0.1 / 4|1 0.9');
  await write(sim, 't1/s0', 'volume: 1|1 0.5');
  assert.equal(sim.clip('t1/s0').envelopes[0].points.length, 1);
  const cleared = await write(sim, 't1/s0', 'volume:');
  assert.deepEqual(cleared.result, { id: '108', path: 't1/s0', envelopes: 1 });
  assert.deepEqual(sim.clip('t1/s0').envelopes, []);
  assert.match((await write(sim, 't1/s0', 'volume:')).result.detail, /there was no envelope to clear/);
});

test('one bad line does not stop the others, and the answer says which failed', async () => {
  const sim = createSimLive();
  const { result, isError } = await write(sim, 't1/s0', 'volume: 1|1 2\npan: 1|1 0.5');
  assert.equal(isError, false);
  assert.equal(result.envelopes, 1);
  assert.equal(result.detail, 'envelope "volume": value 2.0 is outside 0.0..1.0');
});

test('a mistake in the notation refuses the whole call and changes nothing', async () => {
  const sim = createSimLive();
  for (const bad of ['volume: 1|1', 'volume: 1|1 x', 'volume: 0|1 1', 'volume: 1|0 1', 'volume: 1.1 1', 'volume: 1|1 0 2|1 1',
    'volume: 1|1 0 /', 'volume: 1|1 0 ~1.2 2|1 1', 'volume 1|1 0', 'mod wheel: 1|1 0', 'pan: 1|1 0\npan: 1|1 1']) {
    const { result, isError } = await write(sim, 't1/s0', `send0: 1|1 0.5\n${bad}`);
    assert.equal(isError, true, bad);
    assert.match(result, /^Error: /);
  }
  assert.deepEqual(sim.clip('t1/s0').envelopes, []);
  assert.equal(sim.state.canUndo, false);
});

test('positions follow the meter of the clip', async () => {
  const sim = createSimLive();
  await sim.call('ppal-update-clip', { path: 't1/s0', timeSignature: '6/8' });
  await write(sim, 't1/s0', 'volume: 1|1 0 / 2|1 1 / 2|4.5 0.5 / 3|1+n/12 0.1');
  const times = sim.clip('t1/s0').envelopes[0].points.map((p) => p.t);
  [0, 3, 4.75, 6 + 1 / 3].forEach((t, i) => near(times[i], t));
});

test('what engine/notation.mjs writes is read back as the same points', async () => {
  const sim = createSimLive();
  const meter = { num: 4, den: 4 };
  const targets = [['86', { min: 0, max: 1 }], ['85', { min: -48, max: 48 }], ['pan', { min: -1, max: 1 }]];
  for (const { id: method } of METHODS.filter((m) => m.id !== 'drawn')) {
    for (const [writeTarget, limits] of targets) {
      const points = generate(defaultRecipe({ method, seed: 7, grid: 1 / 3, density: 0.8 }), { lengthBeats: 16, meter });
      const text = toNotation(points, { writeTarget, quantized: false, ...limits }, meter);
      const { result, isError } = await write(sim, 't1/s0', `${writeTarget}: ${text}`);
      assert.equal(isError, false, `${method}: ${result}`);
      assert.deepEqual([result.envelopes, result.detail], [1, undefined], method);
      const got = sim.clip('t1/s0').envelopes.find((e) => e.id === writeTarget || e.key === `t1/${writeTarget}`);
      const range = limits.max - limits.min;
      for (let t = 0.0113; t < 16; t += 0.37) near((valueAtTime(got, t) - limits.min) / range, valueAt(points, t), 0.004);
      const last = got.points.at(-1);
      near(last.t, 16, 0.001);
      near(last.v, points.at(-1).v, 0.001);
      assert.equal(got.points.filter((p) => p.join === 'bend').length, points.filter((p, i) => p.join === 'bend' && Math.abs(p.v - points[i - 1].v) > 1e-9).length, method);
    }
  }
});

// ---------------------------------------------------------------- writing to arrangement clips

test('an arrangement write changes the lane only over the clip, and the clip gets a new id', async () => {
  const sim = createSimLive();
  const before = sim.lane('t1/d1/p2');
  const [first] = (await sim.call('ppal-update-clip', { path: 't1[1|1]', arrangementSplit: '5|1, 9|1' })).result;
  const middle = sim.clip('t1[5|1]');
  const { result } = await write(sim, 't1[5|1]', '95: 1|1 0.9 / 5|1 0.1');
  assert.notEqual(result.id, middle.id);
  assert.equal(sim.clip(middle.id), null);
  assert.equal(sim.clip('t1[1|1]').id, first.id);
  const after = sim.lane('t1/d1/p2');
  for (const t of [0, 5, 15.9, 40, 60]) near(valueAtTime(after, t), valueAtTime(before, t));
  near(valueAtTime(after, 16, true), valueAtTime(before, 16));
  near(valueAtTime(after, 16), 0.9);
  near(valueAtTime(after, 24), 0.5);
  near(valueAtTime(after, 32, true), 0.1);
  near(valueAtTime(after, 32), 0.4);
});

test('a curve that is cut at the edge of a clip keeps its shape', async () => {
  const sim = createSimLive();
  await write(sim, 't1[1|1]', 'volume: 1|1 0 ~0.8 17|1 1');
  const before = sim.lane('t1/volume');
  await sim.call('ppal-update-clip', { path: 't1[1|1]', arrangementSplit: '5|1, 7|2' });
  await write(sim, 't1[5|1]', 'volume: 1|1 0.5');
  const after = sim.lane('t1/volume');
  for (let t = 0; t < 64; t += 1.7) if (t < 16 || t >= 25) near(valueAtTime(after, t), valueAtTime(before, t), 1e-5);
  near(valueAtTime(after, 20), 0.5);
});

test('points past the end of the clip never reach the lane', async () => {
  const sim = createSimLive();
  const { result } = await write(sim, 't2[15|3.5]', 'volume: 1|1 0 / 11|1 1');
  assert.match(result.detail, /point 11\|1 is past the clip end \(6\|2\.25\), so it never plays/);
  const lane = sim.lane('t2/volume');
  near(valueAtTime(lane, 79.75, true), 21.25 / 40);
  near(valueAtTime(lane, 79.75), 0.7);
});

test('a lane is not shown by any read tool, only by the state', async () => {
  const sim = createSimLive();
  await write(sim, 't1[1|1]', 'volume: 1|1 0.25');
  const { result } = await sim.call('ppal-read-clip', { path: 't1[1|1]', include: ['*'] });
  assert.match(result.envelopes, /its automation lives in the track's automation lane/);
  assert.equal(sim.state.tracks[1].lanes.some((l) => l.key === 't1/volume'), true);
});

test('a parameter of another track is refused', async () => {
  const sim = createSimLive();
  const id = sim.clickParameter('t2/d0/p1');
  const { result } = await write(sim, 't1[1|1]', `${id}: 1|1 0.5`);
  assert.equal(result.envelopes, 0);
  assert.match(result.detail, /is not on the clip's track \(t1\)/);
});

// ---------------------------------------------------------------- undo

test('each write call is one undo step, whatever it contains', async () => {
  const sim = createSimLive();
  const before = sim.state;
  await sim.call('ppal-create-clip', { path: 't2/s3', length: '4bar', name: 'Curve' });
  await write(sim, 't2/s3', 'volume: 1|1 0\npan: 1|1 0\nsend1: 1|1 0.5');
  const { result } = await sim.call('ppal-manage', { action: 'undo' });
  assert.deepEqual(result, { undone: 1, canUndo: true, canRedo: true });
  assert.deepEqual(sim.clip('t2/s3').envelopes, []);
  await sim.call('ppal-manage', { action: 'undo' });
  assert.deepEqual({ ...sim.state, canRedo: false }, before);
  await sim.call('ppal-manage', { action: 'redo', steps: 2 });
  assert.equal(sim.clip('t2/s3').envelopes.length, 3);
});

test('reads and refused writes are not undo steps', async () => {
  const sim = createSimLive();
  await sim.call('ppal-read-live-set', { include: ['*'] });
  await sim.call('ppal-select', { path: 't0' });
  await write(sim, 't1[1|1]', 'volume: 1|1 9');
  assert.equal(sim.state.canUndo, false);
});

// ---------------------------------------------------------------- switches

test('offline: nothing answers', async () => {
  const sim = createSimLive({ offline: true });
  await assert.rejects(sim.call('ppal-connect'), { code: 'ECONNREFUSED', status: 0 });
  sim.setSwitches({ offline: false });
  assert.equal((await sim.call('ppal-connect')).result.abletonLiveVersion, '12.4.5');
});

test('Lock Envelopes: a lane that existed before stays as it was, and the answer wrongly says it was written', async () => {
  const sim = createSimLive({ lockEnvelopes: true });
  const before = sim.lane('t2/volume');
  const { result } = await write(sim, 't2[5|1]', 'volume: 1|1 0');
  assert.equal(result.envelopes, 1);
  assert.deepEqual(sim.lane('t2/volume'), before);
});

test('failNext: an error, a lost answer, or one bad line, once', async () => {
  const sim = createSimLive({ failNext: 'Live is busy' });
  assert.deepEqual(await sim.call('ppal-connect'), { result: 'Error: Live is busy', isError: true, warnings: [] });
  assert.equal((await sim.call('ppal-connect')).isError, false);

  sim.setSwitches({ failNext: { tool: 'ppal-update-clip', status: 504, afterWriting: true } });
  await sim.call('ppal-connect');
  await assert.rejects(write(sim, 't1/s0', 'pan: 1|1 0'), { status: 504, code: 'timeout' });
  assert.equal(sim.clip('t1/s0').envelopes.length, 1, 'the change was made although the answer was lost');

  sim.setSwitches({ failNext: { lines: { volume: 'writing the envelope failed' } } });
  const { result } = await write(sim, 't1/s0', 'volume: 1|1 0\npan: 1|1 1');
  assert.equal(result.envelopes, 1);
  assert.equal(result.detail, 'envelope "volume": writing the envelope failed');
});

test('an unknown switch is refused', () => {
  assert.throws(() => createSimLive({ ofline: true }), /Unknown simulator option: ofline/);
});

// ---------------------------------------------------------------- arguments

test('unknown arguments are ignored with a warning; wrong types are refused', async () => {
  const sim = createSimLive();
  const { warnings, isError } = await sim.call('ppal-update-clip', { path: 't1/s0', nmae: 'x', name: 'y' });
  assert.equal(isError, false);
  assert.deepEqual(warnings, ['ignored unexpected argument(s): nmae']);
  await assert.rejects(sim.call('ppal-update-clip', { path: 't1/s0', name: 5 }), { status: 400, message: 'Validation failed' });
  await assert.rejects(sim.call('ppal-read-track', { path: 't1', include: ['device'] }), { status: 400 });
  await assert.rejects(sim.call('ppal-delete', {}), { status: 404, message: 'Unknown or disabled tool: ppal-delete' });
});

test('what the simulator does not do is an error that says so', async () => {
  const sim = createSimLive();
  for (const extra of [{ notes: 'C3 1|1' }, { toPath: 't1/s4' }, { arrangementLength: '2bar' }]) {
    const { result, isError } = await sim.call('ppal-update-clip', { path: 't1/s0', ...extra });
    assert.equal(isError, true);
    assert.match(result, /the simulated Live does not do this/);
  }
});

// ---------------------------------------------------------------- helpers and contents

test('the parameter clicked last is the one Live reports', async () => {
  const sim = createSimLive();
  sim.clickParameter('t1/d1/p2');
  const { result } = await sim.call('ppal-live-api', {
    path: 'live_set view selected_parameter',
    operations: ['name', 'min', 'max', 'value', 'is_quantized'].map((property) => ({ type: 'get-property', property })),
  });
  assert.deepEqual(result, { path: 'live_set tracks 1 devices 1 parameters 2', id: '95', results: ['Frequency', 0, 1, 0.62, 0] });
  assert.throws(() => sim.clickParameter('t1/d9/p0'), /no parameter "t1\/d9\/p0"/);
});

test('moving an automated parameter by hand stops its automation until the next write', async () => {
  const sim = createSimLive();
  sim.moveParameter('t2/volume', 0.2);
  const read = async () => (await sim.call('ppal-read-track', { path: 't2', include: ['mixer'] })).result.automation;
  assert.deepEqual(await read(), ['gainDb (overridden)']);
  assert.match((await write(sim, 't2[5|1]', 'volume: 1|1 0.4')).result.detail, /re-enabled its automation/);
  assert.deepEqual(await read(), ['gainDb']);
});

test('the Set has what Curve needs to be tried on', () => {
  const { tracks, scenes } = createSimLive().state;
  assert.deepEqual(tracks.map((t) => t.kind), ['midi', 'midi', 'midi', 'audio', 'return', 'return', 'main']);
  assert.ok(scenes.length >= 4);
  const params = tracks.flatMap((t) => t.params);
  assert.ok(params.some((p) => p.valueItems?.includes('Lowpass')));
  assert.ok(params.some((p) => p.min < -1));
  assert.ok(params.some((p) => p.key === 't0/d0/c1/volume'));
  assert.equal(new Set(params.map((p) => p.key)).size, params.length);
  assert.deepEqual(params.filter((p) => p.key.startsWith('t2/d2/')).map((p) => p.name), ['Device On'], 'a plug-in with nothing configured');
});

test('the state is a copy, and ids differ when asked to', () => {
  const sim = createSimLive();
  sim.state.tracks[0].params[0].value = 99;
  sim.lane('t2/volume').events[0].value = 99;
  assert.notEqual(sim.state.tracks[0].params[0].value, 99);
  assert.equal(sim.lane('t2/volume').events[0].value, 0.5);
  assert.notEqual(createSimLive({ firstId: 5000 }).state.tracks[0].id, sim.state.tracks[0].id);
});

test('everything but the server can run in a browser', async () => {
  const folder = new URL('../sim/', import.meta.url);
  for (const name of (await readdir(folder)).filter((n) => n !== 'server.mjs')) {
    const source = await readFile(new URL(name, folder), 'utf8');
    assert.doesNotMatch(source, /from 'node:|\b(?:process|Buffer|require|document)\s*[.(]/, name);
  }
});

// ---------------------------------------------------------------- over HTTP

test('the server answers like Curve\'s control surface', async (t) => {
  const { url, sim, close } = await startSimServer({ port: 0 });
  t.after(close);
  const post = async (tool, body, headers = {}) => {
    const res = await fetch(`${url}/api/tools/${tool}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
    return [res.status, await res.json()];
  };
  assert.deepEqual(await post('ppal-connect', '{"versionCheck":true}'), [200, { result: { scriptVersion: SCRIPT_VERSION, abletonLiveVersion: '12.4.5', start: 'simulated' }, isError: false }]);
  assert.deepEqual(await (await fetch(`${url}/ping`)).json(), { curve: true, scriptVersion: SCRIPT_VERSION });
  assert.equal((await post('ppal-read-track', '{"path":"t9"}'))[1].isError, true);
  assert.deepEqual(await post('nope', '{}'), [404, { error: 'Unknown or disabled tool: nope' }]);
  const operations = '{"operations":[{"type":"get","property":"tempo"}]}';
  assert.deepEqual((await post('ppal-live-api', operations))[1].result.results, [[122]]);
  assert.equal((await post('ppal-connect', '[]'))[0], 400);
  assert.equal((await post('ppal-connect?timeoutMs=99999', '{}'))[0], 400);
  assert.equal((await post('ppal-connect', '{}', { origin: 'https://example.com' }))[0], 403);
  assert.ok((await (await fetch(`${url}/api/tools`)).json()).tools.some((tool) => tool.name === 'ppal-update-clip'));
  sim.setSwitches({ offline: true });
  await assert.rejects(post('ppal-connect', '{}'));
});
