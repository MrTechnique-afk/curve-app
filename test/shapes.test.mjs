import assert from 'node:assert/strict';
import test from 'node:test';
import { validate, valueAt } from '../engine/curve.mjs';
import { lockRange } from '../engine/lanes.mjs';
import { doesLoop, setLoop } from '../engine/loops.mjs';
import { parsePreset } from '../engine/presets.mjs';
import { rng } from '../engine/random.mjs';
import { addTarget, newSession, replaceLane } from '../engine/session.mjs';
import { applyShape, makeShape, parseShape } from '../engine/shapes.mjs';

const target = (more = {}) => ({ key: 'a', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d0', deviceName: 'Filter', paramName: 'Cutoff', paramIndex: 1, writeTarget: '5', min: 0, max: 1, quantized: false, valueItems: null, value: 0.5, ...more });
const line = [{ t: 0, v: 0.4, join: 'line' }, { t: 1, v: 0.6, join: 'bend', bend: 0.3 }, { t: 4, v: 0.5, join: 'line' }, { t: 16, v: 0.5, join: 'hold' }];
const start = (points = line, lengthBeats = 16, more = {}) => {
  const session = addTarget(newSession({ lengthBeats }), target(more), {});
  const [lane] = session.lanes;
  return replaceLane(session, { ...lane, points, recipe: { ...lane.recipe, method: 'drawn' } });
};
const BARS = { start: 0, end: 4 };

test('chosen bars become a shape from 0 to 1, and it repeats between the limits of another lane', () => {
  const from = start();
  const shape = makeShape(from.lanes[0], 'Mine', from, BARS);
  assert.equal(shape.lengthBeats, 4);
  assert.deepEqual([Math.min(...shape.points.map((p) => p.v)), Math.max(...shape.points.map((p) => p.v))], [0, 1]);
  const other = start(line, 10);
  const lane = applyShape(shape, { ...other.lanes[0], recipe: { ...other.lanes[0].recipe, lo: 0.2, hi: 0.4 } }, other);
  assert.deepEqual(validate(lane.points, 10), []);
  for (let t = 0.05; t < 10; t += 0.3) assert.ok(Math.abs(valueAt(lane.points, t) - (0.2 + 0.2 * valueAt(shape.points, t % 4))) < 0.003, `at ${t}`);
  assert.equal(lane.recipe.repeatBeats, 4);
  assert.ok(doesLoop(lane, other));
});

test('in chosen bars the shape is stretched, and nothing else changes', () => {
  const session = start();
  const [lane] = session.lanes;
  const shape = makeShape(lane, 'Mine', session, BARS);
  const next = applyShape(shape, lane, session, { start: 8, end: 16 });
  for (let t = 0.05; t < 8; t += 0.3) assert.ok(Math.abs(valueAt(next.points, t) - valueAt(line, t)) < 1e-6);
  for (let t = 8.05; t < 16; t += 0.3) assert.ok(Math.abs(valueAt(next.points, t) - valueAt(shape.points, (t - 8) / 2)) < 0.003, `at ${t}`);
});

test('locked bars and locked lanes stay', () => {
  const session = start();
  const shape = makeShape(session.lanes[0], 'Mine', session, BARS);
  const lane = lockRange(session.lanes[0], 4, 8, session);
  for (const range of [null, { start: 0, end: 16 }]) {
    const next = applyShape(shape, lane, session, range);
    for (let t = 4.05; t < 8; t += 0.3) assert.ok(Math.abs(valueAt(next.points, t) - 0.5) < 1e-6);
  }
  const locked = { ...lane, locked: true };
  assert.equal(applyShape(shape, locked, session), locked);
});

test('a lane that repeats gives one repeat, and a flat line gives nothing', () => {
  const session = start();
  const looped = replaceLane(session, setLoop(session.lanes[0], 3, session));
  assert.equal(makeShape(looped.lanes[0], 'Mine', looped).lengthBeats, 3);
  assert.equal(makeShape(session.lanes[0], 'Mine', session).lengthBeats, 16);
  assert.equal(makeShape(session.lanes[0], 'Mine', session, { start: 8, end: 12 }), null);
});

test('a stepped lane gets held steps', () => {
  const session = start();
  const shape = makeShape(session.lanes[0], 'Mine', session, BARS);
  const stepped = start([{ t: 0, v: 0, join: 'line' }, { t: 16, v: 0, join: 'hold' }], 16, { quantized: true, max: 3 });
  const lane = applyShape(shape, stepped.lanes[0], stepped);
  assert.deepEqual(validate(lane.points, 16), []);
  assert.ok(lane.points.slice(1).every((p) => p.join === 'hold' && Math.abs(p.v * 3 - Math.round(p.v * 3)) < 1e-9));
  assert.ok(new Set(lane.points.map((p) => p.v)).size > 2);
});

test('a saved shape is read back, damaged ones are not, and the preset reader leaves it alone', () => {
  const session = start();
  const shape = makeShape(session.lanes[0], 'Mine', session, BARS);
  assert.deepEqual(parseShape(JSON.parse(JSON.stringify(shape))), shape);
  assert.equal(parsePreset(shape).preset, null);
  for (const bad of [null, {}, { ...shape, kind: 'lane' }, { ...shape, lengthBeats: 0 }, { ...shape, lengthBeats: 'x' }, { ...shape, points: [] }, { ...shape, points: [{ t: 'a' }, { t: 4 }] }]) {
    assert.equal(parseShape(bad), null);
  }
});

test('random lines saved and used anywhere give points that can be written', () => {
  const random = rng(11);
  let full = 0;
  for (let round = 0; round < 300; round += 1) {
    const lengthBeats = random.pick([4, 7, 16, 64]);
    const from = addTarget(newSession({ lengthBeats }), target(), { method: random.pick(['arcs', 'steps', 'wander', 'pulses', 'motif']), seed: round, density: random.next() });
    const at = random.pick([null, { start: 0, end: 1 }, { start: 1, end: 3.5 }]);
    const shape = makeShape(from.lanes[0], 'x', from, at);
    if (!shape) continue;
    const length = random.pick([4, 5.5, 32, 512]);
    const to = start([{ t: 0, v: 0.3, join: 'line' }, { t: length, v: 0.6, join: 'line' }], length, random.next() < 0.3 ? { quantized: true, max: 4 } : {});
    const lane = applyShape(shape, to.lanes[0], to, random.pick([null, { start: 1, end: 3 }]));
    if (!lane) {
      assert.ok(shape.points.length * (length / shape.lengthBeats) > 700, `round ${round} was refused`);
      full += 1;
      continue;
    }
    assert.deepEqual(validate(lane.points, length), [], `round ${round}`);
    assert.ok(lane.points.length <= 1000);
  }
  assert.ok(full < 60, `${full} refused`);
});

test('a short shape that would need too many points is refused, and not thinned out', () => {
  const shape = { version: 1, kind: 'shape', name: 'x', lengthBeats: 1, points: [{ t: 0, v: 0, join: 'line' }, { t: 0.3, v: 1, join: 'line' }, { t: 0.6, v: 0.2, join: 'line' }, { t: 1, v: 0.7, join: 'line' }] };
  const long = start([{ t: 0, v: 0, join: 'line' }, { t: 1024, v: 1, join: 'line' }], 1024);
  assert.equal(applyShape(shape, long.lanes[0], long), null);
  const fits = start([{ t: 0, v: 0, join: 'line' }, { t: 128, v: 1, join: 'line' }], 128);
  const lane = applyShape(shape, { ...fits.lanes[0], recipe: { ...fits.lanes[0].recipe, lo: 0, hi: 1 } }, fits);
  for (let t = 0.05; t < 128; t += 0.77) assert.ok(Math.abs(valueAt(lane.points, t) - valueAt(shape.points, t % 1)) < 0.004, `at ${t}`);
});
