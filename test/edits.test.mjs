import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bendAll, copyPoints, createStroke, depth, doubleSpeed, drawInto, editPoints, halfSpeed, movePoints, oppositePairs, panView, pastePoints,
  removePoints, restoreLocked, smooth, spreadLine, swapLines, swing, within, zoomView,
} from '../web/edits.mjs';
import { gridLines } from '../web/graph.mjs';
import { exampleTargets } from '../web/example.mjs';
import { validate, valueAt } from '../engine/curve.mjs';
import { invert, makeLane, reroll, reverse } from '../engine/lanes.mjs';
import { newSession } from '../engine/session.mjs';
import { createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';

const meter = { num: 4, den: 4 };
const session = { lengthBeats: 16, meter, lanes: [] };
const target = (n, more) => ({ key: `t0/d0/p${n}`, trackPath: 't0', trackName: 'Bass', deviceName: 'Filter', paramName: `P${n}`, min: 0, max: 1, quantized: false, valueItems: null, value: 0.5, ...more });
const lane = (n, recipe = {}, more = {}) => ({ ...makeLane(target(n, more), session, { method: 'arcs', seed: n + 1, smooth: 1, ...recipe }), id: `lane-${n + 1}` });
const same = (a, b, from, to) => { for (let t = from; t < to - 0.01; t += 0.13) assert.ok(Math.abs(valueAt(a, t) - valueAt(b, t)) < 0.004, `at ${t}`); };
const valid = (l) => assert.deepEqual(validate(l.points, 16), []);
const bars = { start: 4, end: 8 };

test('zooming keeps the time under the pointer in place and stays inside the lane', () => {
  assert.deepEqual(zoomView({ from: 0, to: 16 }, 0.5, 4, 16), { from: 2, to: 10 });
  assert.deepEqual(zoomView({ from: 8, to: 16 }, 8, 12, 16), { from: 0, to: 16 });
  const near = zoomView({ from: 0, to: 16 }, 0.001, 16, 16);
  assert.deepEqual(near, { from: 15, to: 16 });
  assert.deepEqual(panView({ from: 2, to: 6 }, 100, 16), { from: 12, to: 16 });
});

test('a reroll in some bars leaves the others and the locks as they were', () => {
  const before = { ...lane(0), lockedRanges: [{ start: 12, end: 16 }] };
  const after = within(before, session, bars, (l) => reroll(l, session, 999));
  same(before.points, after.points, 0, 4);
  same(before.points, after.points, 8, 16);
  assert.notDeepEqual(before.points, after.points);
  assert.deepEqual(after.lockedRanges, before.lockedRanges);
  valid(after);
  const locked = { ...before, locked: true };
  assert.equal(within(locked, session, bars, (l) => reroll(l, session, 5)), locked);
});

test('edits work on the chosen bars, leave locked bars alone, and always give valid points', () => {
  const changes = { halfSpeed, doubleSpeed, swing: swing(0.5, 0.5), more: depth(0.7), less: depth(-0.7), bend: bendAll(0.6), smooth: smooth(0.6), invert: (p, _, l) => invert(p, l.recipe) };
  const kinds = [lane(0), lane(1, { method: 'steps', smooth: 0 }), lane(2, { method: 'pulses' }), lane(3, { method: 'steps' }, { quantized: true, max: 4 })];
  for (const [name, change] of Object.entries(changes)) {
    for (const before of kinds) {
      for (const range of [null, bars]) {
        const held = { ...before, lockedRanges: [{ start: 0, end: 2 }] };
        const after = editPoints(held, session, range, change);
        assert.deepEqual(validate(after.points, 16), [], `${name} ${before.recipe.method}`);
        same(held.points, after.points, 0, 2);
        if (range) { same(held.points, after.points, 0, 4); same(held.points, after.points, 8, 16); }
        if (before.target.quantized) assert.ok(after.points.every((p) => Math.abs(p.v * 4 - Math.round(p.v * 4)) < 1e-9), name);
      }
      const locked = { ...before, locked: true };
      assert.equal(editPoints(locked, session, null, change), locked);
    }
  }
});

test('half and double speed read the line at the right times', () => {
  const l = lane(0);
  const slow = editPoints(l, session, null, halfSpeed);
  const fast = editPoints(l, session, null, doubleSpeed);
  for (const t of [1, 3.3, 7]) {
    assert.ok(Math.abs(valueAt(slow.points, t * 2) - valueAt(l.points, t)) < 0.01);
    assert.ok(Math.abs(valueAt(fast.points, t / 2) - valueAt(l.points, t)) < 0.01);
    assert.ok(Math.abs(valueAt(fast.points, 8 + t / 2) - valueAt(l.points, t)) < 0.01);
  }
});

test('depth -1 is flat, and 1 fills the range of the lane', () => {
  const l = lane(0, { lo: 0.2, hi: 0.8 });
  const values = (x) => x.points.map((p) => p.v);
  const flat = values(editPoints(l, session, null, depth(-1)));
  assert.ok(Math.max(...flat) - Math.min(...flat) < 1e-9);
  const full = values(editPoints(l, session, null, depth(1)));
  assert.ok(Math.abs(Math.min(...full) - 0.2) < 1e-9 && Math.abs(Math.max(...full) - 0.8) < 1e-9);
});

test('a hand-drawn stroke becomes a few points where it was drawn', () => {
  const l = lane(0);
  const stroke = createStroke({ step: 0.02, steps: false });
  for (let t = 10; t >= 5; t -= 0.1) stroke.add(t, 0.5 + 0.4 * Math.sin(t));
  const points = drawInto(l, session, stroke.result(16));
  assert.deepEqual(validate(points, 16), []);
  same(l.points, points, 0, 4.9);
  same(l.points, points, 10.1, 16);
  for (let t = 5.1; t < 9.9; t += 0.2) assert.ok(Math.abs(valueAt(points, t) - (0.5 + 0.4 * Math.sin(t))) < 0.03);
  assert.ok(points.filter((p) => p.t > 5 && p.t < 10).length < 15);
});

test('drawing in steps fills whole grid steps, also at the end of the lane', () => {
  const l = lane(0);
  const stroke = createStroke({ step: 1, steps: true });
  stroke.add(13.2, 0.2);
  stroke.add(16, 0.9);
  const points = drawInto(l, session, stroke.result(16));
  assert.deepEqual(validate(points, 16), []);
  assert.ok(valueAt(points, 13) < 0.4);
  assert.equal(valueAt(points, 13.9), valueAt(points, 13));
  assert.ok(valueAt(points, 15.5) > 0.7);
  same(l.points, points, 0, 13);
});

test('paste fits the range of the other lane and starts at the chosen bars', () => {
  const from = lane(0, { lo: 0, hi: 1 });
  const to = lane(1, { lo: 0.4, hi: 0.6 });
  const copied = copyPoints(from, session, { start: 0, end: 4 });
  const after = pastePoints(to, session, copied, { start: 8, end: 16 });
  valid(after);
  same(to.points, after.points, 0, 8);
  same(to.points, after.points, 12, 16);
  assert.ok(Math.abs(valueAt(after.points, 9.5) - (0.4 + valueAt(from.points, 1.5) * 0.2)) < 0.01);
  same(pastePoints(from, session, copyPoints(from, session, null), null).points, from.points, 0, 16);
});

test('points moved together keep their distances and do not pass others', () => {
  const points = [0, 2, 4, 6, 8, 16].map((t, i) => ({ t, v: i % 2 ? 0.8 : 0.3, join: 'line' }));
  const moved = movePoints(points, new Set([1, 2]), { dt: 5, dv: 0.5 });
  assert.ok(moved[2].t < 6 && Math.abs(moved[2].t - moved[1].t - 2) < 1e-9);
  assert.ok(Math.abs(moved[1].v - 1) < 1e-9 && Math.abs(moved[2].v - 0.5) < 1e-9);
  assert.equal(movePoints(points, new Set([0, 5]), { dt: 3 })[0].t, 0);
  assert.deepEqual(removePoints(points, new Set([0, 1, 3, 5])).map((p) => p.t), [0, 4, 8, 16]);
});

test('lanes trade, mirror and spread lines without touching locked lanes', () => {
  const lanes = [lane(0), lane(1), { ...lane(2), locked: true }, lane(3)];
  const swapped = swapLines(lanes, session, null, 5);
  assert.equal(swapped[2], lanes[2]);
  for (const i of [0, 1, 3]) assert.notDeepEqual(swapped[i].points, lanes[i].points);
  const pairs = oppositePairs([lanes[0], lanes[1]], session, null);
  for (const t of [1, 5, 9]) assert.ok(Math.abs(valueAt(pairs[0].points, t) + valueAt(pairs[1].points, t) - 1) < 0.01);
  const spread = spreadLine(lanes[0], lanes, session, null, { amount: 0.5, seed: 3 });
  assert.equal(spread[0], lanes[0]);
  assert.equal(spread[2], lanes[2]);
  assert.notDeepEqual(spread[1].points, spread[3].points);
  spread.forEach(valid);
});

test('grid lines stay inside the view and are never too close', () => {
  const view = { from: 4, to: 8, lengthBeats: 16, meter, grid: 0.25 };
  const { minor, bars: lines } = gridLines(view, 400);
  assert.deepEqual(lines, [4, 8]);
  assert.equal(minor.length, 17);
  assert.ok(gridLines({ ...view, from: 0, to: 2048, lengthBeats: 2048 }, 400).bars.length <= 100);
});

test('every example lane of the demo is found in the simulated Set', async () => {
  const sim = createSimLive();
  const { lanes } = await exampleTargets(createLink((tool, args, options) => sim.call(tool, args, options)));
  assert.equal(lanes.length, 8);
});

// --- Found in review ---

const everyStep = (length, step, value) => {
  const points = [];
  for (let i = 0; i * step < length; i++) points.push({ t: i * step, v: value(i), join: i ? 'hold' : 'line' });
  return [...points, { t: length, v: points.at(-1).v, join: 'hold' }];
};
const readAt = (points, from, to) => Array.from({ length: 60 }, (_, i) => valueAt(points, from + ((to - from) * (i + 0.5)) / 60));

test('changing one bar of a stepped lane leaves the other bars exactly as they were', () => {
  const target = { key: 'q', path: 'q', trackPath: 't0', trackName: 'T', paramName: 'Type', min: 0, max: 4, value: 0, quantized: true, valueItems: ['a', 'b', 'c', 'd', 'e'] };
  const s = newSession({ lengthBeats: 16 });
  const lane = { ...makeLane(target, s, { method: 'steps', grid: 4 }), lockedRanges: [], points: everyStep(16, 0.25, (i) => (i % 5) / 4) };
  for (const start of [4, 12]) {
    const next = editPoints(lane, s, { start, end: start + 4 }, (_, length) => [{ t: 0, v: 0, join: 'line' }, { t: length, v: 1, join: 'line' }]);
    assert.notEqual(next, lane);
    for (const bar of [0, 4, 8, 12].filter((b) => b !== start)) assert.deepEqual(readAt(next.points, bar, bar + 4), readAt(lane.points, bar, bar + 4));
  }
});

test('a locked bar does not change what an edit does to the unlocked bars', () => {
  const s = newSession({ lengthBeats: 16 });
  const base = makeLane({ key: 'c', path: 'c', trackPath: 't0', trackName: 'T', paramName: 'Cutoff', min: 0, max: 1, value: 0 }, s, { hi: 0.6 });
  const points = [{ t: 0, v: 0.9, join: 'line' }, { t: 12, v: 0.9, join: 'line' }, { t: 16, v: 0.7, join: 'line' }];
  const lane = { ...base, points, lockedRanges: [{ start: 0, end: 4 }] };
  const next = editPoints(lane, s, { start: 12, end: 16 }, (part) => reverse(part));
  assert.deepEqual(readAt(next.points, 0, 12), readAt(points, 0, 12));
  assert.ok(Math.abs(valueAt(next.points, 15.99) - 0.9) < 0.01);
});

test('double speed also plays a dense line twice', () => {
  const s = newSession({ lengthBeats: 256 });
  const lane = { target: {}, recipe: { grid: 0.25, lo: 0, hi: 1 }, lockedRanges: [], points: everyStep(256, 0.375, (i) => (i % 7) / 7) };
  const next = editPoints(lane, s, null, doubleSpeed);
  assert.ok(next.points.length <= 1000);
  assert.ok(new Set(readAt(next.points, 200, 250)).size > 3);
});

test('a little smoothing changes little, also in long lanes', () => {
  const s = newSession({ lengthBeats: 256 });
  const lane = { target: {}, recipe: { grid: 0.25, lo: 0, hi: 1 }, lockedRanges: [], points: everyStep(256, 0.5, (i) => (i % 7) / 7) };
  const next = editPoints(lane, s, null, smooth(0.01));
  const [a, b] = [readAt(lane.points, 0, 256), readAt(next.points, 0, 256)];
  assert.ok(a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length < 0.03);
});

test('a stroke changes only the chosen bars, and edits by hand leave locked bars alone', () => {
  const s = newSession({ lengthBeats: 16 });
  const lane = { target: {}, recipe: { grid: 1, lo: 0, hi: 1 }, lockedRanges: [{ start: 0, end: 4 }], points: [{ t: 0, v: 0.5, join: 'line' }, { t: 16, v: 0.5, join: 'line' }] };
  const stroke = { start: 2, end: 10, points: [{ t: 2, v: 1, join: 'line' }, { t: 10, v: 1, join: 'line' }] };
  const drawn = drawInto(lane, s, stroke, { start: 0, end: 8 });
  assert.deepEqual([3, 6, 9].map((t) => valueAt(drawn, t)), [0.5, 1, 0.5]);
  assert.equal(drawInto(lane, s, stroke, { start: 12, end: 16 }), lane.points);
  const moved = restoreLocked(lane, [{ t: 0, v: 1, join: 'line' }, { t: 16, v: 0.5, join: 'line' }]);
  assert.equal(valueAt(moved, 2), 0.5);
  assert.ok(valueAt(moved, 5) > 0.5);
});
