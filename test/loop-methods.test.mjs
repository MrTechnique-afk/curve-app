import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultRecipe, generate, METHODS } from '../engine/generators.mjs';
import { valueAt } from '../engine/curve.mjs';
import { loopSteps } from '../engine/looping.mjs';
import { RandomGenerator, RandomSequence, spreadSample, LagProcessor } from '../engine/marbles.mjs';
import { addTarget, newSession, parse, serialise } from '../engine/session.mjs';
import { quickChange } from '../web/quick.mjs';
import { ORIGINAL } from './loop-methods-original.mjs';

const FOUR = { num: 4, den: 4 };
const make = (recipe, lengthBeats = 32, more = {}) => generate(defaultRecipe(recipe), { lengthBeats, meter: FOUR, ...more });
const read = (points, from, to, step = 0.25) => Array.from({ length: Math.round((to - from) / step) }, (_, i) => valueAt(points, from + (i + 0.5) * step));
const difference = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

test('the port of Marbles gives the numbers of the original', () => {
  for (const { seed, length, dejaVu, bias, smooth, out } of ORIGINAL) {
    const sequence = new RandomSequence(new RandomGenerator(seed), { length, dejaVu });
    const lag = new LagProcessor();
    const got = [];
    for (let i = 0; i < out.length / 4; i++) {
      const u = sequence.nextValue();
      const level = spreadSample(u, Math.fround(bias));
      lag.resetRamp();
      let v;
      for (let k = 1; k <= 8; k++) v = lag.process(level, Math.fround(smooth), k / 8);
      got.push(u, sequence.replay(0xbeca55e5), level, v);
    }
    assert.deepEqual(got, out, JSON.stringify({ seed, length, dejaVu, bias, smooth }));
  }
});

test('the loop is a bar, or half or double that and so on', () => {
  const seven = { num: 7, den: 8 };
  assert.deepEqual([4, 2, 1, 0.5, 0.25, 1 / 3, 1 / 6].map((g) => loopSteps(g, FOUR)), [8, 8, 8, 8, 16, 12, 12]);
  assert.deepEqual([0.5, 0.25, 1].map((g) => loopSteps(g, seven)), [14, 14, 14]);
});

test('with Repeats at 100% every bar is the same', () => {
  for (const method of ['glideloop', 'steploop']) for (const smooth of [0, 0.8, 1]) for (let seed = 0; seed < 40; seed++) {
    const points = make({ method, seed, movement: seed, repeats: 1, smooth });
    const second = read(points, 4, 8);
    for (let bar = 0; bar < 8; bar++) assert.ok(difference(second, read(points, bar * 4, bar * 4 + 4)) < 0.02, `${method} ${smooth} ${seed} bar ${bar}`);
  }
});

test('less Repeats changes more, and changed bars stay in time', () => {
  for (const method of ['glideloop', 'steploop']) {
    const change = [1, 0.85, 0.6, 0].map((repeats) => {
      let sum = 0;
      for (let seed = 0; seed < 100; seed++) {
        const points = make({ method, seed, movement: seed, repeats });
        for (let bar = 1; bar < 8; bar++) sum += difference(read(points, bar * 4 - 4, bar * 4), read(points, bar * 4, bar * 4 + 4));
      }
      return sum / 700;
    });
    for (let i = 1; i < 4; i++) assert.ok(change[i] > change[i - 1] + 0.005, `${method} ${change}`);
  }
  // Between two bars, a step that was not replaced has the value of the same step one bar before.
  let same = 0;
  let all = 0;
  for (let seed = 0; seed < 100; seed++) {
    const points = make({ method: 'glideloop', seed, movement: seed, smooth: 0, density: 1 });
    const bars = Array.from({ length: 8 }, (_, bar) => read(points, bar * 4, bar * 4 + 4, 0.5));
    for (let bar = 1; bar < 8; bar++) bars[bar].forEach((v, i) => { all++; same += Math.abs(v - bars[bar - 1][i]) < 1e-6; });
  }
  assert.ok(Math.abs(same / all - 0.91) < 0.02, `${same / all}`);
});

test('lanes of Glide loop share the grid and have values of their own', () => {
  for (let movement = 0; movement < 60; movement++) {
    const [a, b] = [1, 2].map((seed) => make({ method: 'glideloop', seed, movement, smooth: 0, repeats: 1, density: 1 }));
    assert.deepEqual(a.map((p) => p.t), b.map((p) => p.t));
    assert.ok(difference(read(a, 0, 4), read(b, 0, 4)) > 0.03);
  }
});

test('Waves repeats exactly, and its four parts are different', () => {
  for (let movement = 0; movement < 60; movement++) {
    const parts = [0, 1, 2, 3].map((part) => make({ method: 'waves', seed: movement * 4 + part, movement, part, density: 0.75 }));
    for (const points of parts) assert.ok(difference(read(points, 0, 8), read(points, 8, 16)) < 0.001, `${movement}`);
    for (let i = 1; i < 4; i++) assert.ok(difference(read(parts[i], 0, 8), read(parts[i - 1], 0, 8)) > 0.02, `${movement} ${i}`);
  }
});

test('Step loop never stands still', () => {
  for (let seed = 0; seed < 300; seed++) {
    const points = make({ method: 'steploop', seed });
    for (let bar = 0; bar < 8; bar++) {
      const values = read(points, bar * 4, bar * 4 + 4, 0.5);
      assert.ok(Math.max(...values) - Math.min(...values) > 0.25, `${seed} bar ${bar}`);
    }
  }
});

test('the buttons on the device give the lanes one movement and each its own part, and a saved session keeps them', () => {
  const target = (n) => ({ key: `t0/d1/${n}`, trackPath: 't0', trackName: 'Bass', devicePath: 't0/d1', deviceName: 'Synth', paramName: `Knob ${n}`, paramIndex: n, writeTarget: `${n}`, min: 0, max: 1, quantized: false, valueItems: null, value: 0.5 });
  let session = newSession({ lengthBeats: 32 });
  for (let n = 1; n <= 5; n++) session = addTarget(session, target(n));
  for (const method of ['glideloop', 'steploop', 'waves']) {
    const next = quickChange(session, method, { seed: 5 }).session;
    assert.deepEqual(next.lanes.map((l) => l.recipe.part), [0, 1, 2, 3, 4]);
    assert.equal(new Set(next.lanes.map((l) => l.recipe.movement)).size, 1);
    assert.equal(new Set(next.lanes.map((l) => JSON.stringify(l.points))).size, 5);
    const opened = parse(serialise(next));
    assert.deepEqual((opened.session ?? opened).lanes.map((l) => l.recipe), next.lanes.map((l) => l.recipe));
  }
  assert.deepEqual(METHODS.filter((m) => m.sharesMovement).map((m) => m.id), ['together', 'glideloop', 'waves']);
});
