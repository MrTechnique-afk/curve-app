import test from 'node:test';
import assert from 'node:assert/strict';
import { valueAt, valueBefore, validate } from '../engine/curve.mjs';
import { METHODS, SHAPES } from '../engine/generators.mjs';
import { rng } from '../engine/random.mjs';
import * as L from '../engine/lanes.mjs';
import { addTarget, newSession } from '../engine/session.mjs';

const smooth = { key: 't0/d1/p5', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d1', deviceName: 'Auto Filter', paramName: 'Frequency', paramIndex: 5, writeTarget: '472', min: 20, max: 135, quantized: false, valueItems: null, value: 77.5 };
const stepped = { ...smooth, key: 't0/d1/p6', paramName: 'Type', min: 0, max: 4, quantized: true, valueItems: ['a', 'b', 'c', 'd', 'e'], value: 2 };
const onOff = { ...stepped, max: 1, valueItems: ['Off', 'On'], value: 0 };
const methods = METHODS.map((m) => m.id).filter((id) => id !== 'drawn');
const session = newSession({ lengthBeats: 32 });

function freeze(x) {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) Object.values(Object.freeze(x)).forEach(freeze);
  return x;
}
freeze(session);

function randomRecipe(random) {
  const lo = random.next() * 0.6;
  return {
    method: random.pick(methods), seed: random.int(0, 999999), lo, hi: lo + 0.2 + random.next() * (0.8 - lo),
    density: random.next(), smooth: random.pick([0, 0.5, 1]), grid: random.pick([2, 1, 0.5, 0.25, 1 / 3]),
    chance: random.next(), swing: random.pick([0, 0.5]), repeatBeats: random.pick([0, 0, 4, 8]),
    shape: random.pick(SHAPES).id, cycles: random.pick([1, 3, 8, 2.5]), jitter: random.next(), bendAmount: random.next() * 2 - 1,
  };
}

const inAny = (ranges, t) => ranges.some((r) => t >= r.start && t <= r.end);

/** Locked bars read the same before and after, edges have points, and the rest stays in the lane's range. */
function checkLocks(before, after, ranges, label) {
  assert.deepEqual(validate(after.points, 32), [], label);
  const { lo, hi } = after.recipe;
  for (const { start, end } of ranges) {
    for (const edge of [start, end]) assert.ok(after.points.some((p) => p.t === edge), `${label}: point at ${edge}`);
    const cutsBend = [start, end].some((edge) => before.points.some((p, i) => p.join === 'bend' && before.points[i - 1].t < edge && p.t > edge));
    // Only a bend cut by the edge is refitted, within 0.002.
    const allowed = cutsBend ? 0.0021 : 1e-9;
    assert.ok(Math.abs(valueAt(after.points, start) - valueAt(before.points, start)) < 1e-9, `${label}: start value`);
    assert.ok(Math.abs(valueBefore(after.points, end) - valueBefore(before.points, end)) < 1e-9, `${label}: end value`);
    for (let i = 1; i < 80; i++) {
      const t = start + ((end - start) * i) / 80;
      if (before.points.some((p) => Math.abs(p.t - t) < 1e-6)) continue;
      const gap = Math.abs(valueAt(after.points, t) - valueAt(before.points, t));
      assert.ok(gap <= allowed, `${label}: value at ${t} moved by ${gap}`);
    }
  }
  for (let t = 0.013; t < 32; t += 0.11) {
    if (inAny(ranges, t)) continue;
    const v = valueAt(after.points, t);
    assert.ok(v >= lo - 1e-9 && v <= hi + 1e-9, `${label}: ${v} at ${t} is outside ${lo}..${hi}`);
  }
}

test('a new lane follows the point rules, for every method and kind of target', () => {
  for (const target of [smooth, stepped, onOff]) {
    for (const method of methods) {
      const lane = L.makeLane(target, session, { method, seed: 5 });
      assert.equal(lane.recipe.seed, 5);
      assert.deepEqual(validate(lane.points, 32), []);
      if (target.quantized) assert.ok(lane.points.slice(1).every((p) => p.join === 'hold'));
    }
  }
  const drawn = L.makeLane(smooth, session, { method: 'drawn' });
  assert.deepEqual(drawn.points.map((p) => p.v), [0.5, 0.5]);
});

test('new lanes get different ids and seeds', () => {
  const two = addTarget(addTarget(session, smooth), { ...smooth, key: 't1/d0/p1', writeTarget: '9001' });
  assert.notEqual(two.lanes[0].id, two.lanes[1].id);
  assert.notEqual(two.lanes[0].recipe.seed, two.lanes[1].recipe.seed);
});

test('ranges are limited, sorted, and joined when they overlap or touch', () => {
  const ranges = [{ start: 20, end: 90 }, { start: 4, end: 8 }, { start: 8, end: 10 }, { start: 9, end: 12 }, { start: -5, end: 1 }, { start: 15, end: 15 }, { start: 18, end: 16 }, { start: 40, end: 50 }, { start: NaN, end: 3 }];
  assert.deepEqual(L.normaliseRanges(ranges, 32), [{ start: 0, end: 1 }, { start: 4, end: 12 }, { start: 20, end: 32 }]);
  const lane = L.lockRange(L.makeLane(smooth, session), 0, 16, session);
  assert.deepEqual(L.unlockRange(lane, 4, 8, session).lockedRanges, [{ start: 0, end: 4 }, { start: 8, end: 16 }]);
});

test('rerolling 600 random lanes keeps locked bars and stays in range elsewhere', () => {
  for (let seed = 0; seed < 600; seed++) {
    const random = rng(seed);
    const target = random.pick([smooth, smooth, stepped, onOff]);
    let lane = L.makeLane(target, session, randomRecipe(random));
    const edge = () => (random.next() < 0.6 ? random.int(0, 8) * 4 : random.next() * 40 - 4);
    const raw = Array.from({ length: random.int(1, 4) }, () => ({ start: edge(), end: edge() }));
    lane = freeze({ ...lane, lockedRanges: raw });
    const ranges = L.normaliseRanges(raw, 32);
    if (target.quantized) lane = { ...lane, recipe: { ...lane.recipe, lo: 0, hi: 1 } };
    const label = `seed ${seed} ${lane.recipe.method}`;
    const once = freeze(L.reroll(lane, session, random.int(0, 999999)));
    checkLocks(lane, once, ranges, label);
    // Repeating does not add up to a drift: a second reroll moves nothing at all in the locked bars.
    const twice = L.reroll(once, session, random.int(0, 999999));
    const inside = (l) => l.points.filter((p) => ranges.some((r) => p.t > r.start && p.t < r.end));
    assert.deepEqual(inside(twice), inside(once), label);
    checkLocks(once, L.vary(once, session, { amount: random.next(), seed }), ranges, `${label} vary`);
    if (target.quantized) {
      for (const p of twice.points) assert.ok(Math.abs(p.v * (target.max) - Math.round(p.v * target.max)) < 1e-9);
    }
  }
});

test('locked values outside a new, narrower range stay, and the rest obeys the new range', () => {
  let lane = L.makeLane(smooth, session, { method: 'drift', seed: 3, lo: 0.6, hi: 1 });
  lane = { ...lane, lockedRanges: [{ start: 8, end: 12 }], recipe: { ...lane.recipe, lo: 0, hi: 0.3 } };
  checkLocks(lane, L.reroll(lane, session, 9), lane.lockedRanges, 'narrow');
});

test('a smooth lane does not jump at a lock edge', () => {
  for (let seed = 0; seed < 40; seed++) {
    let lane = L.makeLane(smooth, session, { method: 'drift', seed });
    lane = L.reroll(L.lockRange(lane, 8, 16, session), session, seed + 1000);
    for (const edge of [8, 16]) assert.ok(Math.abs(valueAt(lane.points, edge) - valueBefore(lane.points, edge)) < 1e-6);
  }
});

test('locked, fully locked and drawn lanes are not rerolled', () => {
  const lane = L.makeLane(smooth, session);
  const locked = { ...lane, locked: true };
  const full = { ...lane, lockedRanges: [{ start: 0, end: 16 }, { start: 16, end: 99 }] };
  const drawn = L.setPoints(lane, lane.points);
  for (const l of [locked, full, drawn]) {
    assert.equal(L.reroll(l, session, 7), l);
    assert.equal(L.canReroll(l, session), false);
  }
  for (const l of [locked, full]) assert.equal(L.vary(l, session, { amount: 1, seed: 7 }), l);
});

test('the same seed gives the same reroll, and another seed a different one', () => {
  const lane = L.makeLane(smooth, session);
  assert.deepEqual(L.reroll(lane, session, 12), L.reroll(lane, session, 12));
  assert.notDeepEqual(L.reroll(lane, session, 12).points, L.reroll(lane, session, 13).points);
});

// --- vary ---

const difference = (a, b) => {
  let total = 0;
  for (let i = 0; i < 400; i++) total += Math.abs(valueAt(a, i * 0.08 + 0.001) - valueAt(b, i * 0.08 + 0.001));
  return total / 400;
};

test('vary: 0 changes nothing, larger amounts change more, and the result is related', () => {
  const totals = [0, 0, 0, 0];
  let unrelated = 0;
  for (let seed = 0; seed < 150; seed++) {
    const random = rng(seed + 5000);
    const lane = freeze(L.makeLane(smooth, session, { ...randomRecipe(random), lo: 0.1, hi: 0.9 }));
    assert.equal(L.vary(lane, session, { amount: 0, seed }), lane);
    const amounts = [0.1, 0.3, 0.6, 1].map((amount) => L.vary(lane, session, { amount, seed }));
    amounts.forEach((v, i) => {
      assert.deepEqual(validate(v.points, 32), []);
      assert.ok(v.points.every((p) => p.v >= 0.1 - 1e-9 && p.v <= 0.9 + 1e-9));
      assert.deepEqual(v.points.map((p) => p.t), lane.points.map((p) => p.t), 'turning points stay in place');
      totals[i] += difference(lane.points, v.points);
    });
    unrelated += difference(lane.points, L.reroll(lane, session, seed + 1).points);
  }
  assert.ok(totals[0] > 0.1 && totals[0] < totals[1] && totals[1] < totals[2] && totals[2] < totals[3], String(totals));
  assert.ok(totals[1] < unrelated * 0.5, `vary ${totals[1]} against reroll ${unrelated}`);
});

test('vary keeps highs above their neighbouring lows, and does something at a small amount', () => {
  for (let seed = 0; seed < 60; seed++) {
    const lane = L.makeLane(smooth, session, { method: 'arcs', seed, smooth: 0, density: 0.5 });
    const after = L.vary(lane, session, { amount: 1, seed }).points;
    lane.points.forEach((p, i) => {
      const rise = p.v - lane.points[i - 1]?.v;
      if (Math.abs(rise) > 0.1) assert.equal(Math.sign(after[i].v - after[i - 1].v), Math.sign(rise));
    });
    assert.ok(difference(lane.points, L.vary(lane, session, { amount: 0.1, seed }).points) > 0.001);
  }
});

test('vary keeps the closed level of a gate closed', () => {
  const lane = L.makeLane(smooth, session, { method: 'pulses', seed: 4, density: 0.4, grid: 1, smooth: 0 });
  const after = L.vary(lane, session, { amount: 1, seed: 2 });
  lane.points.forEach((p, i) => p.v === 0 && i > 0 && i < lane.points.length - 1 && assert.ok(after.points[i].v < 1e-6));
  assert.notDeepEqual(after.points, lane.points);
});

test('vary on stepped lanes uses allowed values only and changes few steps at a small amount', () => {
  for (let seed = 0; seed < 100; seed++) {
    const weights = [1, 0, 1, 2, 1];
    const lane = L.makeLane(stepped, session, { method: 'steps', seed, grid: 1, chance: 0.6, weights });
    const small = L.vary(lane, session, { amount: 0.1, seed });
    const large = L.vary(lane, session, { amount: 1, seed });
    for (const l of [small, large]) {
      assert.deepEqual(validate(l.points, 32), []);
      assert.ok(l.points.slice(1).every((p) => p.join === 'hold'));
      assert.ok(l.points.every((p) => weights[Math.round(p.v * 4)] > 0));
    }
    const d = [small, large].map((l) => difference(lane.points, l.points));
    assert.ok(d[0] > 0 && d[0] <= d[1] + 0.05);
    const switches = L.makeLane(onOff, session, { method: 'steps', seed, grid: 1, chance: 0.4 });
    const moved = L.vary(switches, session, { amount: 0.5, seed });
    assert.equal(moved.points.length, switches.points.length, 'on/off lanes keep their number of changes');
    assert.deepEqual(validate(moved.points, 32), []);
  }
});

test('vary changes a repeating lane the same way in each repeat', () => {
  const lane = L.makeLane(smooth, session, { method: 'steps', seed: 8, grid: 0.5, chance: 0.7, repeatBeats: 8 });
  const { points } = L.vary(lane, session, { amount: 0.8, seed: 3 });
  for (let t = 8.1; t < 16; t += 0.25) assert.ok(Math.abs(valueAt(points, t) - valueAt(points, t + 8)) < 1e-6);
});

// --- editing ---

const line = [{ t: 0, v: 0.2, join: 'line' }, { t: 8, v: 0.8, join: 'line' }, { t: 16, v: 0.4, join: 'bend', bend: 0.5 }, { t: 32, v: 0.4, join: 'hold' }];
freeze(line);

test('point edits work on points and on lanes', () => {
  assert.deepEqual(L.movePoint(line, 1, { t: 99, v: 2 })[1], { t: 15.999, v: 1, join: 'line' });
  assert.equal(L.movePoint(line, 0, { t: 5, v: 0.5 })[0].t, 0);
  assert.equal(L.movePoint(line, 3, { t: 5 })[3].t, 32);
  assert.equal(L.addPoint(line, { t: 4 })[1].v, 0.5);
  assert.equal(L.addPoint(line, { t: 8, v: 0.1 }).length, 4);
  assert.equal(L.removePoint(line, 1).length, 3);
  assert.equal(L.removePoint(line, 0).length, 4);
  assert.deepEqual(L.bendSegment(line, 1, -0.456)[1], { t: 8, v: 0.8, join: 'bend', bend: -0.46 });
  assert.equal(L.bendSegment(line, 2, 0)[2].join, 'line');
  const lane = L.movePoint(L.makeLane(smooth, session), 0, { v: 0.123 });
  assert.equal(lane.points[0].v, 0.123);
  assert.equal(lane.recipe.method, 'drawn');
});

test('random edits always leave usable points', () => {
  for (let seed = 0; seed < 200; seed++) {
    const random = rng(seed);
    let points = L.makeLane(smooth, session, randomRecipe(random)).points;
    for (let i = 0; i < 25; i++) {
      const index = random.int(0, points.length - 1);
      const to = { t: random.next() * 34 - 1, v: random.next() * 1.2 - 0.1 };
      points = random.pick([
        () => L.movePoint(points, index, to), () => L.addPoint(points, to), () => L.removePoint(points, index),
        () => L.bendSegment(points, index, random.next() * 2 - 1),
      ])();
      if (points.length <= 1000) assert.deepEqual(validate(points, 32), [], `seed ${seed}`);
    }
  }
});

test('setPoints tidies hand-drawn points', () => {
  const lane = L.makeLane(smooth, session);
  const messy = [{ t: 9, v: 3, join: 'line' }, { t: 2, v: 0.5, join: 'line' }, { t: 9, v: 0.1 }, { t: 9, v: 0.3 }, { t: 50, v: 1 }, { t: NaN, v: 1 }, null];
  const { points } = L.setPoints(lane, messy);
  assert.deepEqual(validate(points, 32), []);
  assert.equal(points[0].v, 0.5);
  assert.equal(L.setPoints(lane, []).points, lane.points);
  const many = Array.from({ length: 5000 }, (_, i) => ({ t: (i / 4999) * 32, v: 0.5 + 0.4 * Math.sin(i / 200), join: 'line' }));
  assert.deepEqual(validate(L.setPoints(lane, many).points, 32), []);
  const noisy = many.map((p, i) => ({ ...p, v: i % 2 }));
  assert.deepEqual(validate(L.setPoints(lane, noisy).points, 32), []);
  const steps = L.setPoints(L.makeLane(stepped, session), many).points;
  assert.ok(steps.slice(1).every((p) => p.join === 'hold') && steps.every((p) => Number.isInteger(p.v * 4)));
});

test('invert, reverse and scaleToRange', () => {
  for (let seed = 0; seed < 100; seed++) {
    const lane = freeze(L.makeLane(smooth, session, randomRecipe(rng(seed))));
    const { lo, hi } = lane.recipe;
    const upside = L.invert(lane);
    const back = L.reverse(lane);
    const scaled = L.scaleToRange(lane, 0.7, 0.5);
    for (const l of [upside, back, scaled]) assert.deepEqual(validate(l.points, 32), []);
    for (let t = 0.0137; t < 32; t += 0.37) {
      const v = valueAt(lane.points, t);
      assert.ok(Math.abs(valueAt(upside.points, t) - (lo + hi - v)) < 1e-6);
      const jumpNear = lane.points.some((p) => p.join === 'hold' && Math.abs(p.t - t) < 1e-6);
      if (!jumpNear) assert.ok(Math.abs(valueAt(back.points, 32 - t) - v) < 1e-6);
      const s = valueAt(scaled.points, t);
      assert.ok(s >= 0.5 - 1e-9 && s <= 0.7 + 1e-9);
    }
    assert.deepEqual([scaled.recipe.lo, scaled.recipe.hi], [0.5, 0.7]);
    const locked = { ...lane, lockedRanges: [{ start: 4, end: 9 }] };
    checkLocks(locked, L.reverse(locked), locked.lockedRanges, 'reverse');
    checkLocks(locked, L.invert(locked), locked.lockedRanges, 'invert');
  }
});

test('copyShape fits the other lane, opposite if asked, and stepped targets stay stepped', () => {
  const from = L.makeLane(smooth, session, { method: 'arcs', seed: 2, lo: 0, hi: 1 });
  const to = L.makeLane(smooth, session, { seed: 9, lo: 0.4, hi: 0.6 });
  const same = L.copyShape(from, to, session);
  const other = L.copyShape(from, to, session, { opposite: true });
  for (let t = 0.1; t < 32; t += 0.5) {
    const v = valueAt(from.points, t);
    assert.ok(Math.abs(valueAt(same.points, t) - (0.4 + 0.2 * v)) < 1e-6);
    assert.ok(Math.abs(valueAt(other.points, t) - (0.6 - 0.2 * v)) < 1e-6);
  }
  const steps = L.copyShape(from, L.makeLane(stepped, session), session);
  assert.ok(steps.points.slice(1).every((p) => p.join === 'hold'));
  assert.ok(steps.points.length > 3);
});

test('stepped lanes keep whole steps beside locked bars, also when the range lies between two steps', () => {
  const lane = { ...L.makeLane(stepped, session, { method: 'steps', lo: 0.3, hi: 0.45, seed: 3 }), points: [{ t: 0, v: 0, join: 'line' }, { t: 4, v: 1, join: 'hold' }, { t: 8, v: 0.5, join: 'hold' }, { t: 32, v: 0.5, join: 'hold' }] };
  const locked = L.lockRange(lane, 8, 12, session);
  for (const changed of [L.reverse(locked), L.invert(locked), L.regenerate(locked, session)]) {
    changed.points.forEach((p) => assert.equal(p.v * 4, Math.round(p.v * 4), JSON.stringify(changed.points)));
  }
});

test('values drawn outside the range stay when the lane is reversed beside a locked bar', () => {
  const made = L.makeLane(smooth, session, { lo: 0.2, hi: 0.6 });
  const drawn = L.setPoints(made, [{ t: 0, v: 0.9, join: 'line' }, { t: 16, v: 0.9, join: 'line' }, { t: 32, v: 0.4, join: 'line' }]);
  const back = L.reverse(L.lockRange(drawn, 0, 1, session));
  assert.ok(Math.abs(valueAt(back.points, 24) - 0.9) < 1e-9, `${valueAt(back.points, 24)}`);
});

test('a lane with the most points allowed can be played backwards', () => {
  const points = Array.from({ length: 1000 }, (_, i) => ({ t: i === 999 ? 32 : i / 32, v: ((i * 7) % 10) / 10, join: i === 999 ? 'line' : 'hold' }));
  assert.equal(points.length, 1000);
  assert.ok(L.reverse(points).length <= 1000);
});
