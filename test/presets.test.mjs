import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, valueAt, valueBefore } from '../engine/curve.mjs';
import { defaultRecipe } from '../engine/generators.mjs';
import { lockRange, reroll, setPoints, vary } from '../engine/lanes.mjs';
import { applyPreset, BUILT_IN_PRESETS, makePreset, parsePreset, startingTop } from '../engine/presets.mjs';
import { addTarget, newSession, rerollAll, varyAll } from '../engine/session.mjs';

const smooth = { key: 't0/d1/p5', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d1', deviceName: 'Auto Filter', paramName: 'Frequency', paramIndex: 5, writeTarget: '472', min: 20, max: 135, quantized: false, valueItems: null, value: 60 };
const stepped = { ...smooth, key: 't0/d1/p6', paramName: 'Type', writeTarget: '473', min: 0, max: 3, quantized: true, valueItems: ['a', 'b', 'c', 'd'], value: 0 };
const make = (lengthBeats = 64) => addTarget(addTarget(newSession({ lengthBeats }), smooth), stepped);
const byId = (id) => BUILT_IN_PRESETS.find((p) => p.id === id);

test('every built-in preset is described and works at several lengths', () => {
  assert.equal(new Set(BUILT_IN_PRESETS.map((p) => p.name)).size, BUILT_IN_PRESETS.length);
  assert.ok(BUILT_IN_PRESETS.some((p) => p.for === 'smooth') && BUILT_IN_PRESETS.some((p) => p.for === 'stepped'));
  for (const preset of BUILT_IN_PRESETS) {
    assert.ok(preset.name && preset.description);
    for (const key of Object.keys(preset.recipe)) assert.ok(key in defaultRecipe(), key);
    for (const length of [4, 16, 64, 256]) {
      const s = make(length);
      for (const lane of s.lanes) {
        const { points, recipe } = applyPreset(preset, lane, s);
        assert.deepEqual(validate(points, length), [], preset.name);
        assert.equal(recipe.seed, lane.recipe.seed);
        const suits = preset.for === (lane.target.quantized ? 'stepped' : 'smooth');
        if (suits && length === 64) assert.ok(new Set(points.map((p) => p.v)).size > 1, `${preset.name} moves`);
      }
    }
  }
});

test('the duck is low on each beat and high before the next; the build-up rises; the gate closes', () => {
  const s = make(16);
  const [lane] = s.lanes;
  const duck = applyPreset(byId('sidechain-duck'), lane, s).points;
  for (let beat = 1; beat < 16; beat++) assert.ok(valueAt(duck, beat) < 0.15 && valueBefore(duck, beat) > 0.8);
  const rise = applyPreset(byId('build-up'), lane, s).points;
  assert.ok(valueAt(rise, 8) < 0.5 && valueAt(rise, 15.99) > 0.9);
  const gate = applyPreset(byId('gated-volume'), lane, s).points;
  for (let t = 0; t < 16; t += 0.5) assert.ok(valueAt(gate, t + 0.1) === 0.85 && valueAt(gate, t + 0.3) === 0);
});

test('a saved lane comes back exactly, also when it was varied, drawn or partly locked', () => {
  const s = make();
  const [lane] = s.lanes;
  const varied = vary(lane, s, { amount: 0.6, seed: 3 });
  const mixed = reroll(lockRange(lane, 8, 16, s), s, 77);
  const drawn = setPoints(lane, varied.points);
  assert.equal('points' in makePreset(lane, 'a', { session: s }), false);
  for (const l of [lane, varied, mixed, drawn]) {
    const { preset, problems } = parsePreset(JSON.stringify(makePreset(l, 'Verse', { session: s })));
    assert.deepEqual(problems, []);
    const back = applyPreset(preset, s.lanes[0], s);
    assert.deepEqual(back.points, l.points);
    assert.deepEqual(back.recipe, l.recipe);
  }
  const longer = make(100);
  assert.deepEqual(validate(applyPreset(makePreset(drawn, 'x'), longer.lanes[0], longer).points, 100), []);
  assert.deepEqual(validate(applyPreset(makePreset(drawn, 'x'), longer.lanes[1], longer).points, 100), []);
});

test('applying a preset leaves locked lanes and bars alone', () => {
  const s = make();
  const lane = lockRange(s.lanes[0], 4, 12, s);
  for (const preset of [...BUILT_IN_PRESETS, makePreset(vary(lane, s, { amount: 1, seed: 1 }), 'mine')]) {
    assert.equal(applyPreset(preset, { ...lane, locked: true }, s).points, lane.points);
    const after = applyPreset(preset, lane, s).points;
    for (let t = 4.01; t < 12; t += 0.13) assert.ok(Math.abs(valueAt(after, t) - valueAt(lane.points, t)) < 0.0021);
  }
});

test('session presets restore each lane by name', () => {
  const s = varyAll(rerollAll(make(), 5), { amount: 0.4, seed: 2 });
  const { preset } = parsePreset(JSON.stringify(makePreset(s, 'Everything')));
  assert.equal(preset.kind, 'session');
  const back = applyPreset(preset, make());
  assert.deepEqual(back.lanes.map((l) => l.points), s.lanes.map((l) => l.points));
  assert.notDeepEqual(applyPreset(byId('build-up'), s).lanes[0].points, s.lanes[0].points);
});

test('damaged presets are refused with a message', () => {
  for (const bad of ['{', '[]', '{}', '{"version":1,"kind":"lane","recipe":{"method":"x"}}', '{"version":1,"kind":"session"}',
    '{"version":1,"kind":"lane","recipe":{"method":"drawn"}}', '{"version":1,"kind":"lane","recipe":{"method":"drift"},"points":[1],"lengthBeats":4}']) {
    const { preset, problems } = parsePreset(bad);
    assert.equal(preset, null);
    assert.equal(problems.length, 1);
  }
});

const volume = { ...smooth, key: 't0/volume', devicePath: null, deviceName: null, paramName: 'Volume', min: 0, max: 1, value: 0.7 };
const laneFor = (target, recipe, lengthBeats = 64) => addTarget(newSession({ lengthBeats }), target, recipe);
const extent = (points) => [Math.min(...points.map((p) => p.v)), Math.max(...points.map((p) => p.v))];

test('no preset raises a level past 0 dB unless the lane already goes there', () => {
  const s = laneFor(volume, { hi: startingTop(volume) });
  const loud = makePreset(setPoints(laneFor(smooth).lanes[0], [{ t: 0, v: 0, join: 'line' }, { t: 64, v: 1, join: 'line' }]), 'mine');
  for (const preset of [...BUILT_IN_PRESETS, loud]) {
    assert.ok(extent(applyPreset(preset, s.lanes[0], s).points)[1] <= 0.85 + 1e-9, preset.name);
  }
  const raised = laneFor(volume, { lo: 0.4, hi: 1 });
  assert.equal(applyPreset(byId('build-up'), raised.lanes[0], raised).recipe.hi, 1);
  assert.equal(startingTop({ ...smooth, paramName: 'Output Gain', min: -36, max: 36, value: 0 }), 0.5);
  assert.equal(startingTop(smooth), 1);
});

test('a built-in preset keeps a range the user set, and replaces one from another preset', () => {
  const s = laneFor(smooth, { lo: 0.3, hi: 1 });
  const kept = applyPreset(byId('slow-filter-drift'), s.lanes[0], s);
  assert.deepEqual([kept.recipe.lo, kept.recipe.hi], [0.3, 1]);
  assert.ok(extent(kept.points)[0] >= 0.3);
  const plain = laneFor(smooth);
  const first = applyPreset(byId('sidechain-duck'), plain.lanes[0], plain);
  assert.equal(applyPreset(byId('slow-filter-drift'), first, plain).recipe.lo, 0.25);
});

test('the four-bar throw is up only for the last beat, and closed at the end, in any meter', () => {
  for (const [meter, bars] of [[{ num: 4, den: 4 }, 16], [{ num: 3, den: 4 }, 8], [{ num: 6, den: 8 }, 6]]) {
    const beat = 4 / meter.den;
    const every = 4 * meter.num * beat;
    const lengthBeats = bars * meter.num * beat;
    const s = addTarget(newSession({ lengthBeats, meter }), smooth);
    const { points } = applyPreset(byId('throw-every-four-bars'), s.lanes[0], s);
    assert.deepEqual(validate(points, lengthBeats), []);
    for (let t = beat / 4; t < lengthBeats; t += beat / 2) {
      assert.equal(valueAt(points, t), t % every > every - beat ? 0.8 : 0, `${meter.num}/${meter.den} at ${t}`);
    }
    assert.equal(points.at(-1).v, 0);
  }
});
