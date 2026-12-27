import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultRecipe, generate } from '../engine/generators.mjs';
import { sharedMovement } from '../engine/together.mjs';
import { valueAt } from '../engine/curve.mjs';
import { reroll } from '../engine/lanes.mjs';
import { addTarget, newSession, parse, rerollAll, serialise } from '../engine/session.mjs';
import { quickChange } from '../web/quick.mjs';

const FOUR = { num: 4, den: 4 };
const make = (recipe, lengthBeats = 64) => generate(defaultRecipe({ method: 'together', ...recipe }), { lengthBeats, meter: FOUR });
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
/** The highest value in each bar. */
const tops = (points, bars = 16) => Array.from({ length: bars }, (_, bar) => Math.max(...Array.from({ length: 64 }, (_, i) => valueAt(points, bar * 4 + (i + 0.5) / 16))));
function alike(a, b) {
  const [ma, mb] = [mean(a), mean(b)];
  const sum = (f) => a.reduce((s, x, i) => s + f(x - ma, b[i] - mb), 0);
  return sum((x, y) => x * y) / Math.sqrt(sum((x) => x * x) * sum((_, y) => y * y) || 1);
}
const target = (n) => ({ key: `t${n}/d0/p1`, trackPath: `t${n}`, trackName: `Track ${n}`, devicePath: `t${n}/d0`, deviceName: 'Auto Filter', paramName: 'Frequency', paramIndex: 1, writeTarget: String(n + 5), min: 0, max: 1, quantized: false, valueItems: null, value: 0 });
const three = () => [0, 1, 2].reduce((s, n) => addTarget(s, target(n), { method: 'together' }), newSession({ lengthBeats: 64 }));

test('lanes with one movement rise and fall together, and other movements do not', () => {
  const same = [];
  const other = [];
  for (let seed = 0; seed < 80; seed++) {
    const a = tops(make({ seed, movement: seed }));
    same.push(alike(a, tops(make({ seed: seed + 1000, movement: seed }))));
    other.push(alike(a, tops(make({ seed: seed + 1000, movement: seed + 500 }))));
  }
  assert.ok(mean(same) > 0.7, `together ${mean(same)}`);
  assert.ok(Math.abs(mean(other)) < 0.2, `apart ${mean(other)}`);
});

test('without randomness the lanes are the movement itself, and with it each has a pattern of its own', () => {
  const movement = sharedMovement(7, { length: 64, meter: FOUR });
  const plain = make({ seed: 1, movement: 7, jitter: 0 });
  for (let t = 0; t < 64; t += 0.37) assert.ok(Math.abs(valueAt(plain, t) - valueAt(movement, t)) < 1e-6);
  assert.deepEqual(plain, make({ seed: 2, movement: 7, jitter: 0 }));
  let differ = 0;
  for (let seed = 0; seed < 50; seed++) {
    const [a, b] = [make({ seed, movement: 7 }), make({ seed: seed + 100, movement: 7 })];
    differ += mean(Array.from({ length: 500 }, (_, i) => Math.abs(valueAt(a, i / 8) - valueAt(b, i / 8)))) > 0.03;
  }
  assert.ok(differ > 45, String(differ));
});

test('the movement ends where it starts, for any length and meter', () => {
  for (let movement = 0; movement < 300; movement++) {
    for (const [length, meter] of [[1, FOUR], [16, FOUR], [21, { num: 7, den: 8 }], [2048, FOUR]]) {
      const points = sharedMovement(movement, { length, meter });
      assert.equal(points.at(-1).t, length);
      assert.ok(points.length <= 200);
      assert.ok(Math.abs(points[0].v - points.at(-1).v) < 1e-6 || points.at(-1).join !== 'bend', `${movement} ${length}`);
    }
  }
});

test('reroll of every lane gives them one new movement; reroll of one lane keeps it in step', () => {
  const s = rerollAll(three(), 42);
  const [first] = s.lanes;
  assert.equal(new Set(s.lanes.map((l) => l.recipe.movement)).size, 1);
  assert.equal(new Set(s.lanes.map((l) => l.recipe.seed)).size, 3);
  assert.notEqual(rerollAll(s, 43).lanes[0].recipe.movement, first.recipe.movement);
  assert.equal(reroll(first, s, 9).recipe.movement, first.recipe.movement);
});

test('the button on the device makes lanes that move together, and a saved session keeps them', () => {
  const { session } = quickChange(three(), 'together', { seed: 5 });
  assert.equal(new Set(session.lanes.map((l) => l.recipe.movement)).size, 1);
  assert.deepEqual(session, quickChange(three(), 'together', { seed: 5 }).session);
  const again = parse(serialise(session));
  assert.deepEqual(again.problems, []);
  assert.deepEqual(again.session, session);
  const damaged = JSON.parse(serialise(session));
  damaged.lanes[0].recipe.movement = 'x';
  assert.equal(parse(damaged).session.lanes[0].recipe.movement, 1);
});
