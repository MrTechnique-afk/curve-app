import assert from 'node:assert/strict';
import test from 'node:test';
import { bendCoefficients, sample, valueAt, validate } from '../engine/curve.mjs';
import { toNotation } from '../engine/notation.mjs';
import { bendFrom, eventsToPoints } from '../live/existing.mjs';
import { checkCall, createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';

const unit = { min: 0, max: 1 };
const start = (options) => {
  const sim = createSimLive(options);
  const calls = [];
  const link = createLink((tool, args) => {
    assert.equal(checkCall(tool, args), null);
    calls.push(tool);
    return sim.call(tool, args);
  });
  return { sim, link, calls };
};

test('only clips that have automation are listed', async () => {
  const { link } = start();
  assert.deepEqual((await link.automatedClips()).map(({ path, trackName, name }) => [path, trackName, name]), [['t1/s1', 'Bass', 'Bassline opening']]);
});

test('a clip\'s automation comes back with its bends, and with a target that Curve can write to', async () => {
  const { link, calls } = start();
  const { lengthBeats, lanes, notes } = await link.clipAutomation('t1/s1');
  assert.equal(lengthBeats, 16);
  assert.deepEqual(notes, []);
  assert.equal(lanes.length, 1);
  assert.deepEqual(lanes[0].target, (await link.targets('t1/d1')).find((target) => target.key === 't1/d1/p2'));
  assert.deepEqual(lanes[0].points, [
    { t: 0, v: 0.2, join: 'line' }, { t: 12, v: 0.8, join: 'bend', bend: -0.6 }, { t: 16, v: 0.3, join: 'line' },
  ]);
  assert.equal(calls.filter((tool) => tool === 'ppal-read-clip').length, 1);
});

test('many points are read in full, in one call', async () => {
  const { sim, link, calls } = start();
  const points = Array.from({ length: 65 }, (_, i) => ({ t: i / 4, v: (i * 37 % 100) / 100, join: 'line' }));
  const text = toNotation(points, unit, { num: 4, den: 4 });
  await sim.call('ppal-update-clip', { path: 't1/s0', envelopes: `volume: ${text}` });
  const { lanes } = await link.clipAutomation('t1/s0');
  assert.equal(calls.filter((tool) => tool === 'ppal-read-clip').length, 1);
  assert.equal(lanes[0].count, 65);
  assert.equal(lanes[0].target.key, 't1/volume');
  lanes[0].points.forEach((point, i) => assert.ok(Math.abs(point.v - points[i].v) < 1e-6 && point.t === points[i].t));
});

test('what cannot be read is said in words', async () => {
  const { sim, link } = start();
  await assert.rejects(link.clipAutomation('t1/s6'), /not in Live any more/);
  await assert.rejects(link.clipAutomation('t99/s0'), /not in Live any more/);
  sim.setSwitches({ offline: true });
  await assert.rejects(link.clipAutomation('t1/s1'), { code: 'offline' });
});

const readFrom = async (answer, clip) => {
  const { clipAutomation } = await import('../live/existing.mjs');
  const target = { key: 't0/d0/c1/d2/p3', ...unit };
  return clipAutomation('t0/s0', {
    run: async () => ({ result: answer }), targetOf: async () => target,
    clip: { startBeat: 0, lengthBeats: 8, meter: { num: 4, den: 4 }, warped: true, ...clip },
  });
};
const envelopeOf = (events) => ({ parameter: 'Cutoff', id: '5', eventCount: events.length, events });

test('only the part of the clip that plays is returned, from its start', async () => {
  const { lanes } = await readFrom({ envelopes: [envelopeOf([{ time: 2, value: 0.2 }, { time: 6, value: 1 }])] }, { startBeat: 4 });
  assert.deepEqual(validate(lanes[0].points, 8), []);
  assert.deepEqual([0, 1, 2, 8].map((t) => Number(valueAt(lanes[0].points, t).toFixed(6))), [0.6, 0.8, 1, 1]);
});

test('a parameter without points is left out, and the others are read', async () => {
  const { lanes, notes } = await readFrom({ envelopes: [envelopeOf([]), envelopeOf([{ time: 0, value: 0.5 }])] });
  assert.equal(lanes.length, 1);
  assert.match(notes[0], /^Cutoff was left out/);
});

test('a clip that has only modulation says so', async () => {
  await assert.rejects(readFrom({ envelopes: [], onlyOther: true }), /only modulation/);
});

test('Live\'s curve numbers give back the bend they were made from', () => {
  for (const rising of [true, false]) {
    for (let bend = -100; bend <= 100; bend += 1) assert.equal(bendFrom(bendCoefficients(bend / 100, rising), rising), bend / 100);
  }
  // Live's editor keeps steps of 1/256.
  const rounded = bendCoefficients(0.4, true).map((n) => Math.round(n * 256) / 256);
  assert.ok(Math.abs(bendFrom(rounded, true) - 0.4) <= 0.01);
});

test('events become points: jumps, held values and ranges other than 0 to 1', () => {
  const events = [{ time: 0, value: -1 }, { time: 1, value: -1 }, { time: 1, value: 1 }, { time: 2, value: 0 }, { time: 2, value: 1 }];
  assert.deepEqual(eventsToPoints(events, { min: -1, max: 1 }), [
    { t: 0, v: 0, join: 'line' }, { t: 1, v: 1, join: 'hold' }, { t: 2, v: 0.5, join: 'line' }, { t: 2, v: 1, join: 'hold' },
  ]);
  assert.equal(sample(eventsToPoints(events, { min: -1, max: 1 }), 5).length, 5);
});

test('Curve asks for nothing else than clip automation', () => {
  assert.equal(checkCall('ppal-read-clip', { path: 't0/s1', include: ['envelopes'] }), null);
  for (const args of [{ path: 't0/s1' }, { path: 't0/s1', include: ['*'] }, { path: 't0[1|1]', include: ['envelopes'] }]) assert.notEqual(checkCall('ppal-read-clip', args), null);
});

test('automation in the Arrangement is read from the scene that Live makes of it', async () => {
  const { sim, link } = start();
  const before = await link.sceneIds();
  sim.consolidateTime(0, 32);
  const after = await link.sceneIds();
  const scene = after.findIndex((id) => !before.includes(id));
  const { lengthBeats, lanes, clips, notes } = await link.sceneAutomation(scene);
  assert.equal(lengthBeats, 32);
  assert.ok(clips >= 2 && lanes.length >= 2);
  assert.deepEqual(notes, []);
  assert.ok(new Set(lanes.map(({ target }) => target.trackName)).size > 1, 'from more than one track');
  for (const { target, points } of lanes) {
    assert.deepEqual(validate(points, 32), []);
    const there = eventsToPoints(sim.lane(target.key).events, target);
    for (let t = 0.5; t < 32; t += 1.7) assert.ok(Math.abs(valueAt(points, t) - valueAt(there, t)) < 0.002, `${target.paramName} at ${t}`);
  }
});

test('with Lock Envelopes on, the scene from the Arrangement has no automation', async () => {
  const { sim, link } = start({ lockEnvelopes: true });
  sim.consolidateTime(0, 32);
  assert.deepEqual((await link.sceneAutomation((await link.sceneIds()).length - 1)).lanes, []);
});
