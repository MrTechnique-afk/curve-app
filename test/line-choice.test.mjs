import assert from 'node:assert/strict';
import test from 'node:test';
import { valueAt } from '../engine/curve.mjs';
import { addTarget, newSession, resize } from '../engine/session.mjs';
import { LINES, lineRecipe, linesFor, watchSelected } from '../web/line-choice.mjs';

const target = (more) => ({ key: 't0/d0/p1', trackPath: 't0', devicePath: 't0/d0', trackName: 'Bass', deviceName: 'Filter', paramName: 'Frequency', min: 0, max: 1, quantized: false, valueItems: null, ...more });
const lineOf = (id, bars, more) => {
  const session = resize(newSession(), bars * 4);
  return addTarget(session, target(more), { ...lineRecipe(id, session), seed: 1, lo: 0, hi: 1 }).lanes[0].points;
};

test('a rise is one rise, however long the lanes are', () => {
  for (const bars of [1, 4, 32]) {
    const points = lineOf('rise', bars);
    const values = Array.from({ length: 9 }, (_, i) => valueAt(points, (i / 8) * bars * 4 * 0.999));
    assert.ok(values.every((v, i) => i === 0 || v > values[i - 1]), `${bars} bars: ${values}`);
    assert.ok(values[0] < 0.01 && values.at(-1) > 0.98);
  }
});

test('Every bar has one peak in each bar, and Duck one dip on each beat', () => {
  const peaks = (points) => points.filter((p) => p.v > 0.95).length;
  assert.equal(peaks(lineOf('bars', 4)), 4);
  assert.equal(peaks(lineOf('bars', 8)), 8);
  const duck = lineOf('duck', 2);
  for (let beat = 0; beat < 8; beat += 1) assert.ok(valueAt(duck, beat + 0.02) < valueAt(duck, beat + 0.9));
});

test('every line can be made for its kind of control, also in a length that is not a whole bar', () => {
  for (const kind of [{}, { quantized: true, max: 3, valueItems: ['A', 'B', 'C', 'D'] }]) {
    const lines = linesFor(target(kind));
    assert.ok(lines.length >= 5);
    for (const { id } of lines) for (const bars of [0.5, 2.5, 128]) assert.ok(lineOf(id, bars, kind).length >= 2, `${id}, ${bars} bars`);
  }
  assert.ok(!linesFor(target()).some((line) => line.id === 'switch'));
  assert.equal(new Set(LINES.map((line) => line.label)).size, LINES.length);
});

test('the control that is selected in Live is handed on once, and again after a pause', async () => {
  let next;
  const live = { id: '1', can: true, error: null };
  const seen = [];
  const link = {
    selectedId: async () => { if (live.error) throw live.error; return live.id; },
    targetById: async (id) => { if (id === 'bad') throw Object.assign(new Error('no'), { code: 'not-automatable' }); return id; },
  };
  const step = async () => { const run = next; next = null; run?.(); await new Promise((r) => { setImmediate(r); }); };
  watchSelected({ link, canAsk: () => live.can, onChange: (t) => seen.push(t), setTimer: (run) => { next = run; } });
  await step(); await step();
  assert.deepEqual(seen, ['1']);
  live.id = 'bad'; await step(); await step();
  assert.deepEqual(seen, ['1', null]);
  live.error = new Error('offline'); await step();
  live.error = null; live.id = '2'; await step();
  assert.deepEqual(seen, ['1', null, '2']);
  live.can = false; await step(); live.can = true; await step();
  assert.deepEqual(seen, ['1', null, '2', '2']);
});
