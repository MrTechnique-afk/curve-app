import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bendCoefficients, bendShape, sample, simplify, slice, splice, toPath, validate, valueAt, valueBefore,
} from '../engine/curve.mjs';

/** Small repeatable random source, so these tests do not depend on other modules. */
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A lane of random lines, holds, jumps and bends (also the extreme ones). */
function randomLane(seed, length = 32) {
  const r = random(seed);
  const points = [{ t: 0, v: r(), join: 'line' }];
  for (let t = r() * 3 + 0.1; t < length; t += r() * 3 + 0.1) {
    const kind = r();
    if (kind < 0.25) points.push({ t, v: r(), join: 'line' });
    else if (kind < 0.45) points.push({ t, v: r(), join: 'hold' });
    else {
      const bend = r() < 0.2 ? (r() < 0.5 ? -1 : 1) : Math.round((r() * 2 - 1) * 100) / 100 || 0.5;
      points.push({ t, v: r(), join: 'bend', bend });
      if (r() < 0.25) points.push({ t, v: r(), join: 'hold' });
    }
  }
  points.push({ t: length, v: r(), join: 'bend', bend: 0.4 });
  return points;
}

/** Producer Pal's formula, from its envelope-curves.ts. */
function producerPalCoefficients(amount, rising) {
  if (amount === 0) return [0.5, 0.5, 0.5, 0.5];
  const t = Math.abs(amount);
  const direction = amount > 0 !== rising ? [0.75, -0.25, 0.25, -0.75] : [-0.25, 0.75, -0.75, 0.25];
  return [0.25, 0.25, 0.75, 0.75].map((origin, i) => Math.round((origin + direction[i] * t) * 1e6) / 1e6);
}

const near = (a, b, room, why) => assert.ok(Math.abs(a - b) <= room, `${why ?? ''} ${a} is not within ${room} of ${b}`);

test('bend control points match Producer Pal for every amount', () => {
  for (let i = -1000; i <= 1000; i++) {
    for (const rising of [true, false]) {
      assert.deepEqual(bendCoefficients(i / 1000, rising), producerPalCoefficients(i / 1000, rising));
    }
  }
});

test('a bend read at a time lies on the Bezier those control points draw', () => {
  for (const bend of [-1, -0.73, -0.2, -0.01, 0.01, 0.35, 0.9, 1]) {
    for (const [from, to] of [[0.1, 0.9], [0.9, 0.1]]) {
      const lane = [{ t: 0, v: from, join: 'line' }, { t: 4, v: to, join: 'bend', bend }];
      const [x1, y1, x2, y2] = producerPalCoefficients(bend, to > from);
      for (let k = 0; k <= 100; k++) {
        const s = k / 100;
        const mix = (a, b) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3;
        // At amount 1 the curve is vertical at one end, so a rounding error in x matters there.
        near(valueAt(lane, 4 * mix(x1, x2)), from + (to - from) * mix(y1, y2), 2e-5, `bend ${bend}`);
      }
      const straight = (from + to) / 2;
      assert.equal(valueAt(lane, 2) > straight, bend > 0, 'positive is above the line, up or down');
    }
  }
});

test('bends only move one way and rise with the amount', () => {
  for (let x = 0.01; x < 1; x += 0.01) {
    for (let a = -100; a < 100; a++) assert.ok(bendShape((a + 1) / 100, x) >= bendShape(a / 100, x) - 1e-9);
  }
  for (let a = -100; a <= 100; a++) {
    for (let k = 0; k < 200; k++) assert.ok(bendShape(a / 100, (k + 1) / 200) >= bendShape(a / 100, k / 200));
  }
});

test('values at and around jumps, and outside the points', () => {
  const lane = [
    { t: 0, v: 0.2, join: 'line' },
    { t: 2, v: 0.6, join: 'line' },
    { t: 2, v: 0.1, join: 'hold' },
    { t: 4, v: 0.9, join: 'hold' },
    { t: 5, v: 0.9, join: 'line' },
  ];
  assert.equal(valueBefore(lane, 2), 0.6);
  assert.equal(valueAt(lane, 2), 0.1);
  assert.equal(valueAt(lane, 3.999), 0.1);
  assert.equal(valueBefore(lane, 4), 0.1);
  assert.equal(valueAt(lane, 4), 0.9);
  assert.equal(valueAt(lane, -1), 0.2);
  assert.equal(valueAt(lane, 9), 0.9);
  assert.equal(valueBefore(lane, 0), 0.2);
  assert.deepEqual(sample(lane, 3), [{ t: 0, v: 0.2 }, { t: 2.5, v: 0.1 }, { t: 5, v: 0.9 }]);
});

test('the drawn path uses real curves', () => {
  const lane = [
    { t: 0, v: 0, join: 'line' },
    { t: 4, v: 1, join: 'bend', bend: 1 },
    { t: 6, v: 0.5, join: 'line' },
    { t: 8, v: 0.25, join: 'hold' },
  ];
  assert.equal(
    toPath(lane, { width: 800, height: 100, lengthBeats: 8 }),
    'M0 100 C0 0 0 0 400 0 L600 50 H800 V75',
  );
});

test('slice keeps the values, exactly at both edges', () => {
  let worst = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const lane = randomLane(seed);
    const r = random(seed + 5000);
    const start = seed % 3 === 0 ? lane[2].t : r() * 20;
    const end = seed % 5 === 0 ? lane[lane.length - 2].t : start + 0.05 + r() * 11;
    const part = slice(lane, start, end);
    assert.deepEqual(validate(part, end - start), [], `seed ${seed}`);
    assert.equal(part[0].v, valueAt(lane, start));
    assert.equal(part[part.length - 1].v, valueBefore(lane, end));
    for (let k = 1; k < 400; k++) {
      const t = ((end - start) * (k + 0.317)) / 401;
      worst = Math.max(worst, Math.abs(valueAt(part, t) - valueAt(lane, start + t)));
    }
  }
  assert.ok(worst <= 0.002, `worst error ${worst}`);
});

test('slice of the whole lane, or at existing points, changes nothing', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const lane = randomLane(seed);
    assert.deepEqual(slice(lane, 0, 32), lane);
  }
  const jumpAtEnd = [{ t: 0, v: 0, join: 'line' }, { t: 4, v: 1, join: 'line' }, { t: 4, v: 0, join: 'hold' }];
  assert.deepEqual(slice(jumpAtEnd, 0, 4), jumpAtEnd);
  const steps = [0, 1, 2, 3, 4].map((t) => ({ t, v: t / 4, join: t ? 'hold' : 'line' }));
  assert.deepEqual(slice(steps, 0.5, 2), [
    { t: 0, v: 0, join: 'line' }, { t: 0.5, v: 0.25, join: 'hold' }, { t: 1.5, v: 0.25, join: 'hold' },
  ]);
});

test('slice past the end of the points continues the last value', () => {
  const lane = [{ t: 0, v: 0, join: 'line' }, { t: 4, v: 1, join: 'line' }];
  assert.deepEqual(slice(lane, 2, 6), [
    { t: 0, v: 0.5, join: 'line' }, { t: 2, v: 1, join: 'line' }, { t: 4, v: 1, join: 'line' },
  ]);
  assert.deepEqual(validate(slice(lane, 5, 7), 2), []);
});

test('splice changes only what is inside', () => {
  let worstOutside = 0;
  let worstInside = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const base = randomLane(seed);
    const patch = randomLane(seed + 900);
    const before = structuredClone([base, patch]);
    const r = random(seed + 77);
    let start = r() * 20;
    let end = start + 0.2 + r() * 11;
    if (seed % 4 === 0) start = 0;
    if (seed % 4 === 1) end = 32;
    if (seed % 7 === 0) [start, end] = [base[2].t, base[base.length - 2].t];
    const joined = splice(base, patch, start, end);
    assert.deepEqual([base, patch], before, 'inputs are left alone');
    assert.deepEqual(validate(joined, 32), [], `seed ${seed}`);
    near(valueAt(joined, start), valueAt(patch, start), 1e-9);
    if (start > 0) near(valueBefore(joined, start), valueBefore(base, start), 1e-9);
    if (end < 32) near(valueAt(joined, end), valueAt(base, end), 1e-9);
    near(valueBefore(joined, end), valueBefore(patch, end), 1e-9);
    for (let k = 0; k < 3000; k++) {
      const t = (32 * (k + 0.317)) / 3000;
      const inside = t >= start && t < end;
      const miss = Math.abs(valueAt(joined, t) - valueAt(inside ? patch : base, t));
      if (inside) worstInside = Math.max(worstInside, miss);
      else worstOutside = Math.max(worstOutside, miss);
    }
  }
  assert.ok(worstOutside <= 0.002, `outside ${worstOutside}`);
  assert.ok(worstInside <= 0.002, `inside ${worstInside}`);
});

test('splicing a lane into itself, and steps into steps', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const lane = randomLane(seed);
    const joined = splice(lane, lane, 8, 16);
    for (let t = 0.011; t < 32; t += 0.037) near(valueAt(joined, t), valueAt(lane, t), 0.002);
  }
  const steps = (offset) => [0, 1, 2, 3, 4].map((t) => ({ t, v: (t + offset) / 10, join: t ? 'hold' : 'line' }));
  const joined = splice(steps(0), steps(5), 1.5, 2.5);
  assert.deepEqual(joined.map((p) => p.t), [0, 1, 1.5, 2, 2.5, 3, 4]);
  assert.ok(joined.slice(1).every((p) => p.join === 'hold'));
});

test('simplify stays within its tolerance and never adds points', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const lane = randomLane(seed);
    const fewer = simplify(lane, { tolerance: 0.02 });
    assert.ok(fewer.length <= lane.length);
    assert.deepEqual(validate(fewer, 32), []);
    for (let t = 0.003; t < 32; t += 0.0171) near(valueAt(fewer, t), valueAt(lane, t), 0.02, `seed ${seed} at ${t}`);
  }
  const ramp = Array.from({ length: 65 }, (_, i) => ({ t: i / 4, v: i / 64, join: 'line' }));
  assert.equal(simplify(ramp).length, 2);
  const steps = Array.from({ length: 33 }, (_, i) => ({ t: i, v: i % 8 < 4 ? 0.2 : 0.7, join: i ? 'hold' : 'line' }));
  const fewer = simplify(steps);
  assert.equal(fewer.length, 9);
  assert.ok(fewer.slice(1).every((p) => p.join === 'hold'));
});

test('validate names what is wrong', () => {
  assert.deepEqual(validate([], 4), ['There are no points.']);
  const bad = [
    { t: 1, v: 0, join: 'line' },
    { t: 2, v: 1.5, join: 'line' },
    { t: 2, v: 0, join: 'line' },
    { t: 2, v: 0.5, join: 'hold' },
    { t: 1.5, v: NaN, join: 'bend', bend: 0 },
  ];
  assert.ok(validate(bad, 4).length >= 5);
  assert.equal(validate([{ t: 0, v: 0, join: 'line' }, { t: 4, v: 1, join: 'bend' }], 4).length, 1);
});
