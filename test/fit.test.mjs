import test from 'node:test';
import assert from 'node:assert/strict';
import { fitBends } from '../engine/fit.mjs';
import { validate, valueAt, valueBefore } from '../engine/curve.mjs';

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth random movement with a new target every `cell` beats. */
function drift(seed, cell) {
  const r = random(seed);
  const level = Array.from({ length: 4000 }, r);
  const at = (i) => level[(i + 4000) % 4000];
  return (t) => {
    const i = Math.floor(t / cell);
    const u = t / cell - i;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const v = 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u ** 3);
    return Math.min(1, Math.max(0, v));
  };
}

/** Largest error over many places, plus places packed closely around every point. */
function worstError(f, points, start, end, count = 40000) {
  let worst = 0;
  const check = (t) => (worst = Math.max(worst, Math.abs(f(t) - valueAt(points, t))));
  for (let i = 0; i < count; i++) check(start + ((end - start) * (i + 0.5)) / count);
  for (const p of points) {
    for (const d of [1e-7, 1e-5, 1e-4, 1e-3, 5e-3, 0.02]) {
      if (p.t - d > start) check(p.t - d);
      if (p.t + d < end) check(p.t + d);
    }
  }
  return worst;
}

function checkFit(f, options, name) {
  const { start, end, tolerance = 0.01 } = options;
  const points = fitBends(f, options);
  const worst = worstError(f, points, start, end);
  assert.ok(worst <= tolerance, `${name}: error ${worst} is over ${tolerance}`);
  if (start === 0) assert.deepEqual(validate(points, end), [], name);
  for (const p of points) {
    if (p.join === 'bend') assert.ok(p.bend !== 0 && Math.abs(p.bend * 100 - Math.round(p.bend * 100)) < 1e-9);
  }
  return points;
}

test('random smooth movement stays within tolerance', () => {
  let seed = 1;
  for (const tolerance of [0.03, 0.01, 0.003]) {
    for (const cell of [8, 4, 2, 4 / 3, 1, 0.5, 1 / 3]) {
      for (let k = 0; k < 8; k++) checkFit(drift(seed++, cell), { start: 0, end: 32, tolerance }, `cell ${cell} seed ${seed}`);
    }
  }
});

test('random sums of waves stay within tolerance', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = random(seed);
    const waves = Array.from({ length: 4 }, () => [r() * 0.12, 0.1 + r() * 4, r() * 7]);
    const f = (t) => waves.reduce((sum, [size, speed, phase]) => sum + size * Math.sin(speed * t + phase), 0.5);
    checkFit(f, { start: r() * 5, end: 20 + r() * 9 }, `seed ${seed}`);
  }
});

test('undeclared jumps and corners at awkward times are found', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = random(seed);
    const cuts = Array.from({ length: 6 }, () => r() * 32).sort((a, b) => a - b);
    const smooth = Array.from({ length: 7 }, (_, i) => drift(seed * 10 + i, 3));
    const f = (t) => smooth[cuts.filter((c) => c <= t).length](t);
    checkFit(f, { start: 0, end: 32 }, `seed ${seed}`);
  }
  for (const period of [3, 4 / 3, 0.7]) {
    checkFit((t) => Math.abs(((t / period) % 1) - 0.5) * 2, { start: 0, end: 16 }, `triangle ${period}`);
  }
});

test('very steep and very narrow functions', () => {
  checkFit((t) => 0.5 + 0.5 * Math.tanh((t - 3.3) * 400), { start: 0, end: 8 }, 'steep');
  checkFit((t) => Math.cbrt(t / 8), { start: 0, end: 8 }, 'vertical start');
  checkFit((t) => 1 - Math.sqrt(1 - ((t / 4) % 1) ** 2), { start: 0, end: 8 }, 'vertical end');
  checkFit((t) => Math.exp(-6 * (t % 1)), { start: 0, end: 16, breaks: [1, 2, 3] }, 'decay');
  checkFit((t) => 0.5 + 0.5 * Math.sin(t * Math.PI * 32), { start: 0, end: 4 }, 'a wave in step with the sampling');
});

test('one bend comes back as one bend', () => {
  for (const [from, to] of [[0.1, 0.95], [0.9, 0.2]]) {
    for (let k = -100; k <= 100; k += 5) {
      if (k === 0) continue;
      const source = [{ t: 0, v: from, join: 'line' }, { t: 5, v: to, join: 'bend', bend: k / 100 }];
      const points = checkFit((t) => valueAt(source, t), { start: 0, end: 5 }, `bend ${k}`);
      assert.equal(points.length, 2, `bend ${k} needed ${points.length} points`);
    }
  }
});

test('simple shapes use few points, at natural places', () => {
  assert.deepEqual(fitBends((t) => t / 256, { start: 0, end: 256 }), [
    { t: 0, v: 0, join: 'line' }, { t: 256, v: 1, join: 'line' },
  ]);
  assert.equal(fitBends(() => 0.3, { start: 0, end: 64 }).length, 2);
  const sine = (t) => 0.5 + 0.5 * Math.sin((t * Math.PI) / 4);
  const points = checkFit(sine, { start: 0, end: 8 }, 'sine');
  assert.ok(points.length <= 9);
  assert.ok(points.some((p) => p.t === 2 && p.v === 1), 'the high is a point');
  assert.ok(points.some((p) => p.t === 6 && p.v < 1e-9), 'the low is a point');
  assert.ok(points.filter((p) => p.join === 'bend').length >= 6, 'drawn with bends');
  assert.equal(checkFit(sine, { start: 0, end: 8, tolerance: 0.03 }, 'loose sine').length, 5);
  let total = 0;
  for (let seed = 1; seed <= 10; seed++) total += checkFit(drift(seed, 4), { start: 0, end: 64 }, 'slow').length;
  assert.ok(total / 10 <= 60, `16 bars of slow movement took ${total / 10} points`);
});

test('steps become holds, with one point per step', () => {
  const breaks = Array.from({ length: 47 }, (_, i) => (i + 1) / 3);
  const f = (t) => (Math.floor(t * 3 + 1e-12) % 2 ? 0.8 : 0.1);
  const points = checkFit(f, { start: 0, end: 16 - 1e-6, breaks }, 'steps');
  assert.equal(points.length, 49);
  assert.ok(points.slice(1, -1).every((p) => p.join === 'hold'));
  assert.deepEqual(points.slice(1, -1).map((p) => p.t), breaks);
  // The same jumps, without being told where they are.
  const found = fitBends((t) => (t % 1 < 0.5 ? 0.2 : 0.9), { start: 0, end: 8 });
  assert.deepEqual(found.slice(1).map((p) => p.t), Array.from({ length: 16 }, (_, i) => (i + 1) / 2));
});

test('breaks always get a point, and jumps at them are kept', () => {
  const smooth = drift(5, 4);
  const plain = fitBends(smooth, { start: 0, end: 16, breaks: [1.7, 9.1, 9.1, -3, 40] });
  assert.ok([1.7, 9.1].every((b) => plain.some((p) => p.t === b && p.v === smooth(b))));
  const saw = fitBends((t) => (t / 4) % 1, { start: 0, end: 12, breaks: [4, 8] });
  assert.equal(valueBefore(saw, 4) > 0.999, true);
  assert.equal(valueAt(saw, 4), 0);
  assert.equal(saw.length, 7);
});

test('values never leave the range of the function', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const f = drift(seed, 2);
    for (const p of fitBends((t) => 0.3 + 0.2 * f(t), { start: 0, end: 32 })) assert.ok(p.v >= 0.3 && p.v <= 0.5);
  }
});

test('too many points is an error, never a worse fit', () => {
  assert.throws(() => fitBends(drift(1, 0.25), { start: 0, end: 256, maxPoints: 100 }), { code: 'TOO_MANY_POINTS' });
  assert.throws(() => fitBends(() => NaN, { start: 0, end: 4 }), /no value/);
  assert.throws(() => fitBends(() => 0, { start: 4, end: 4 }), /after its start/);
});

test('a 64-bar lane fits quickly', () => {
  const run = (cell) => {
    const f = drift(9, cell);
    for (let i = 0; i < 10; i++) fitBends(f, { start: 0, end: 256 });
    const times = Array.from({ length: 9 }, () => {
      const from = performance.now();
      fitBends(f, { start: 0, end: 256 });
      return performance.now() - from;
    }).sort((a, b) => a - b);
    return times[4];
  };
  const [slow, fast] = [run(4), run(1)];
  console.log(`64 bars: ${slow.toFixed(1)} ms slow movement, ${fast.toFixed(1)} ms fast movement`);
  // Generous, since test machines are shared; the usual figures are printed above.
  assert.ok(slow < 50 && fast < 100, `${slow} ms, ${fast} ms`);
});
