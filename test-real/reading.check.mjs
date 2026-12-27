// What Curve reads, and what happens when something is wrong, with Curve's own script. See README.md.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { validate, valueAt } from '../engine/curve.mjs';
import { addTarget, newSession } from '../engine/session.mjs';
import { createHttpCall, createLink } from '../live/link.mjs';
import { startServer } from '../server.mjs';
import { startCurveScript, whyNoPython } from './python.mjs';
import { liveSet } from './set.mjs';

const skip = whyNoPython();
if (skip) console.log(skip);
let script;
let curve;
let link;

before(async () => {
  if (skip) return;
  script = await startCurveScript({ port: 3393, live: liveSet, tick: 0.02 });
  curve = await startServer({ port: 0, liveUrl: script.url, dataDir: '/nonexistent' });
  link = createLink(createHttpCall({ baseUrl: `${curve.url}live` }));
});
after(async () => {
  if (skip) return;
  await curve.close();
  script.close();
  setImmediate(() => process.exit());
});

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const oneLane = (target, destination) => addTarget(newSession({ lengthBeats: 4, destination }), target);
const inScene = (scene) => ({ kind: 'session', scene });

test('status, the Set, the loop and the selected parameter', { skip }, async () => {
  const status = await link.status();
  assert.match(status.start, /^\d+-\d+$/);
  assert.deepEqual(status, { ok: true, live: '12.4.6', problems: [], start: status.start });
  const set = await link.readSet();
  assert.deepEqual([set.tempo, set.meter, set.scenes.length], [124, { num: 4, den: 4 }, 8]);
  assert.deepEqual(set.tracks.map((t) => [t.path, t.name, t.kind, t.automatable]), [
    ['t0', 'Bass', 'midi', true], ['t1', '808', 'midi', true], ['t2', 'Vocal', 'audio', true], ['t3', 'Drums', 'group', false],
    ['t4', 'Helper', 'midi', true], ['rt0', 'Reverb', 'return', false], ['rt1', 'Delay', 'return', false], ['mt', 'Main', 'main', false],
  ]);
  assert.deepEqual(set.tracks[0].devices.map((d) => [d.path, d.name, d.depth]), [['t0/d0', 'Auto Filter', 0], ['t0/d1', 'Dub Rack', 0], ['t0/d1/c0/d0', 'Operator', 1]]);
  assert.deepEqual(await link.loopRange(), { startBeat: 8, lengthBeats: 16 });
  assert.equal(await link.selectedTarget(), null);
});

test('every parameter that can be picked is found again when it is the selected one', { skip }, async () => {
  const { tracks } = script.live.state;
  const findId = ({ devicePath, paramIndex }) => {
    const parts = devicePath.split('/').slice(1).map((part) => Number(part.slice(1)));
    let device = tracks[0].devices[parts[0]];
    for (let i = 1; i < parts.length; i += 2) device = device.chains[parts[i]].devices[parts[i + 1]];
    return device.parameters[paramIndex];
  };
  const listed = (await link.targets('t0')).filter((t) => t.paramIndex !== null);
  assert.ok(listed.some((t) => t.devicePath.includes('/c0/')));
  for (const target of listed) {
    script.live.setUp((state) => { state.selected = findId(target).id; });
    assert.deepEqual(await link.selectedTarget(), target);
  }
});

test('the id of the selected parameter is read in one call and leads to the same target', { skip }, async () => {
  const [device] = script.live.state.tracks[0].devices;
  script.live.setUp((state) => { state.selected = null; });
  assert.equal(await link.selectedId(), null);
  script.live.setUp((state) => { state.selected = device.parameters[2].id; });
  const id = await link.selectedId();
  assert.equal((await link.targetById(id)).key, 't0/d0/p2');
  assert.deepEqual(await link.targetById(id), await link.selectedTarget());
});

test('the script answers Curve\'s server, and no web page', { skip }, async () => {
  const reading = { path: 'live_set', operations: [{ type: 'get-property', property: 'tempo' }] };
  const answer = await post(`${curve.url}live/ppal-live-api`, reading);
  assert.equal(answer.status, 200);
  assert.deepEqual((await answer.json()).result.results, [124]);
  assert.equal((await post(`${curve.url}live/ppal-create-clip`, { path: 't0/s1', length: 7 })).status, 403);
  const direct = (headers) => post(`${script.url}/api/tools/ppal-live-api`, reading, headers);
  assert.equal((await direct()).status, 200);
  for (const headers of [{ origin: 'https://example.com' }, { 'sec-fetch-site': 'same-origin' }, { 'content-type': 'text/plain' }]) {
    assert.ok([403, 415].includes((await direct(headers)).status), JSON.stringify(headers));
  }
  assert.equal((await post(`${script.url}/api/tools/other`, {})).status, 404);
});

test('a clip that is not there is an error in words, not a success', { skip }, async () => {
  const answer = await (await post(`${curve.url}live/ppal-update-clip`, { id: '999999', envelopes: 'volume: 1|1 0' })).json();
  assert.ok(answer.isError || answer.warnings?.length || /not|no /.test(JSON.stringify(answer.result)), JSON.stringify(answer));
});

test('automation that was overridden is made active again, and the report says so', { skip }, async () => {
  const target = (await link.targets('t0')).find((t) => t.paramName === 'Frequency');
  const song = { kind: 'arrangement', startBeat: 0 };
  assert.ok((await link.write(await link.plan(oneLane(target, song)))).ok);
  script.live.setUp((state) => { state.tracks[0].devices[0].parameters[target.paramIndex].overridden = true; });
  const report = await link.write(await link.plan(oneLane(target, song)));
  assert.ok(report.ok, JSON.stringify(report));
  assert.match(report.warnings.join(), /Its automation is on again/);
});

test('with Lock Envelopes on, the report says that nothing was written and what to do', { skip }, async () => {
  const target = (await link.targets('t0')).find((t) => t.paramName === 'Resonance');
  script.live.lockEnvelopes = true;
  const report = await link.write(await link.plan(oneLane(target, { kind: 'arrangement', startBeat: 0 })));
  script.live.lockEnvelopes = false;
  assert.equal(report.ok, false);
  assert.match(report.writes[0].message, /check that Lock Envelopes has no tick/);
});

test('a parameter that cannot be changed, and an unwarped audio clip, are refused before writing', { skip }, async () => {
  script.live.setUp((state) => { state.tracks[2].slots[1].clip = script.live.newClip(0, { warping: 0, loopEnd: 16, endMarker: 16 }); });
  const list = await link.targets('t2');
  assert.ok(!list.some((t) => t.paramName === 'Off By Macro'));
  assert.ok(list.notes.length > 0);
  const plan = await link.plan(oneLane(list[0], inScene(1)));
  assert.match(plan.blocked[0]?.reason ?? '', /Warp is off/);
});

test('play and stop are accepted', { skip }, async () => {
  await link.play(newSession({ lengthBeats: 4, destination: inScene(0) }));
  await link.play(newSession({ lengthBeats: 4, destination: { kind: 'arrangement', startBeat: 6 } }));
  await link.stop();
});

test('automation that Curve wrote is loaded again, short or long, with the same bends', { skip }, async () => {
  const wanted = ['Odd Range', 'Tiny Range', 'Wide Range', 'Filter Type', 'Frequency', 'Pan'];
  const targets = (await link.targets('t0')).filter((target) => wanted.includes(target.paramName));
  assert.equal(targets.length, wanted.length);
  let session = newSession({ lengthBeats: 32, destination: inScene(6) });
  targets.forEach((target, seed) => { session = addTarget(session, target, { method: target.paramName === 'Frequency' ? 'steps' : 'arcs', grid: 0.25, density: 1, seed }); });
  const report = await link.write(await link.plan(session));
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.ok((await link.automatedClips()).some((clip) => clip.path === 't0/s6'));
  const { lengthBeats, lanes, notes } = await link.clipAutomation('t0/s6');
  assert.deepEqual([lengthBeats, notes, lanes.length], [32, [], wanted.length]);
  assert.ok(lanes.some((lane) => lane.count > 32));
  for (const { target, points } of lanes) {
    const lane = session.lanes.find((one) => one.target.key === target.key);
    assert.deepEqual(target, lane.target);
    assert.deepEqual(validate(points, 32), []);
    for (let t = 0.05; t < 32; t += 0.1) {
      const miss = Math.abs(valueAt(points, t) - valueAt(lane.points, t));
      assert.ok(miss < 0.01, `${target.paramName} at ${t}: ${miss}`);
    }
  }
});

test('the notes of a clip are read at the right times, without muted ones', { skip }, async () => {
  const note = (start_time, pitch, velocity, more) => ({ note_id: start_time * 100, pitch, start_time, duration: 0.25, velocity, mute: 0, probability: 1, velocity_deviation: 0, release_velocity: 64, ...more });
  const notes = [note(3, 36, 100), note(4, 36, 100), note(4 + 1 / 3, 38, 64, { probability: 0.5 }), note(5.0625, 36, 90, { velocity_deviation: 10 }), note(6, 36, 100, { mute: 1 }), note(9, 36, 100)];
  script.live.setUp((state) => { state.tracks[1].slots[2].clip = script.live.newClip(1, { num: 6, den: 8, loopStart: 4, startMarker: 4, loopEnd: 7, endMarker: 7, notes }); });
  assert.ok((await link.midiClips()).some((clip) => clip.path === 't1/s2'));
  const found = await link.clipNotes('t1/s2');
  assert.equal(found.lengthBeats, 3);
  assert.deepEqual(found.notes.map(({ t, pitch, velocity }) => [Number(t.toFixed(4)), pitch, velocity]), [[0, 36, 100], [0.3333, 38, 64], [1.0625, 36, 90]]);
});

test('nothing was asked of the stand-in for Live that it does not know', { skip }, () => {
  assert.deepEqual([...script.live.unknown], []);
});

test('without the control surface Curve writes nothing and says why', { skip }, async () => {
  const target = (await link.targets('t0'))[0];
  const plan = await link.plan(oneLane(target, inScene(4)));
  await script.stopScript();
  await assert.rejects(link.write(plan), (error) => /choose Curve in a row that says None/.test(error.message) && /^Nothing was written/.test(error.message));
  assert.equal(script.live.state.tracks[0].slots[4].clip, null);
});
