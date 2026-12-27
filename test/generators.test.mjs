import test from 'node:test';
import assert from 'node:assert/strict';
import { rng, weightedIndex } from '../engine/random.mjs';
import { METHODS, SHAPES, GRIDS, defaultRecipe, generate, euclid } from '../engine/generators.mjs';
import { valueAt, valueBefore } from '../engine/curve.mjs';

const FOUR = { num: 4, den: 4 };
const METHOD_IDS = METHODS.map((m) => m.id).filter((id) => id !== 'drawn');
const make = (recipe, options = {}) => generate(defaultRecipe(recipe), { lengthBeats: 16, meter: FOUR, ...options });

/** The point rules of CONTRACT.md, checked here without relying on another module. */
function checkPoints(points, length, { lo = 0, hi = 1, holdsOnly = false } = {}, about = '') {
  const fail = (text) => assert.fail(`${text} ${about} ${JSON.stringify(points.slice(0, 12))}`);
  if (points.length < 2 || points.length > 1000) fail(`${points.length} points`);
  if (points[0].t !== 0 || points[0].join !== 'line') fail('bad first point');
  if (points.at(-1).t !== length) fail('last point is not at the end');
  points.forEach((p, i) => {
    if (!(p.v >= lo && p.v <= hi)) fail(`value ${p.v} out of range`);
    if (!Number.isFinite(p.t)) fail('time is not a number');
    if (!['line', 'hold', 'bend'].includes(p.join)) fail(`join ${p.join}`);
    if (p.join === 'bend') {
      if (!(Math.abs(p.bend) <= 1 && p.bend !== 0)) fail(`bend ${p.bend}`);
      if (Math.abs(p.bend * 100 - Math.round(p.bend * 100)) > 1e-9) fail(`bend ${p.bend} has more than 2 decimals`);
    } else if ('bend' in p) fail('bend on a point that is not bent');
    if (!i) return;
    if (holdsOnly && p.join !== 'hold') fail(`${p.join} on a stepped parameter`);
    if (p.t < points[i - 1].t) fail('not in order');
    if (p.t === points[i - 1].t) {
      if (p.join !== 'hold') fail('second point at a time must be a hold');
      if (i > 1 && points[i - 2].t === p.t) fail('three points at one time');
    } else if (p.t - points[i - 1].t < 0.0005) fail('points too close to write');
  });
}

const read = (points, length, n = 512) => Array.from({ length: n }, (_, i) => valueAt(points, ((i + 0.5) / n) * length));
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const spreadOf = (list) => Math.sqrt(mean(list.map((x) => (x - mean(list)) ** 2)));
const travel = (values) => values.slice(1).reduce((sum, v, i) => sum + Math.abs(v - values[i]), 0);

/** Average of a measurement over seeds, for each value of one control. */
function measure(recipe, control, settings, measurement, { seeds = 60, ...options } = {}) {
  const length = options.lengthBeats ?? 32;
  return settings.map((setting) => mean(Array.from({ length: seeds }, (_, seed) => {
    const points = make({ ...recipe, seed, [control]: setting }, { lengthBeats: length, ...options });
    return measurement(points, length);
  })));
}

function assertRising(numbers, about) {
  for (let i = 1; i < numbers.length; i++) assert.ok(numbers[i] > numbers[i - 1], `${about}: ${numbers.map((n) => n.toFixed(4))}`);
}

test('random numbers repeat for a seed, and forks do not depend on what was read before', () => {
  const a = rng(5);
  const b = rng(5);
  b.next();
  assert.equal(a.fork('x').next(), b.fork('x').next());
  assert.notEqual(a.fork('x').next(), a.fork('y').next());
  // Fixed values: a change here would alter every saved recipe.
  assert.deepEqual([rng(1).next(), rng(2).next(), rng(1).int(1, 1000)], [0.6566612702208174,0.11341541735614802,616]);
});

test('neighbouring seeds give evenly spread first numbers', () => {
  const firsts = Array.from({ length: 4000 }, (_, seed) => rng(seed).next());
  const counts = new Array(10).fill(0);
  firsts.forEach((v) => counts[Math.floor(v * 10)]++);
  counts.forEach((c) => assert.ok(c > 320 && c < 480, String(counts)));
  assert.ok(Math.abs(mean(firsts.slice(1).map((v, i) => (v - 0.5) * (firsts[i] - 0.5)))) < 0.006);
});

test('weights: zero is never picked, odd input is safe', () => {
  const r = rng(3);
  const counts = [0, 0, 0];
  for (let i = 0; i < 4000; i++) counts[r.weighted([0, 1, 3])]++;
  assert.equal(counts[0], 0);
  assert.ok(counts[2] / counts[1] > 2.5 && counts[2] / counts[1] < 3.5);
  assert.equal(weightedIndex([0, 0], 0.9), 1);
  assert.equal(weightedIndex([NaN, 1, -2], 0.9), 1);
});

test('lists and default recipes are complete', () => {
  const fields = ['method', 'seed', 'lo', 'hi', 'density', 'smooth', 'grid', 'swing', 'chance', 'bias', 'repeatBeats', 'weights', 'shape', 'cycles', 'phase', 'bendAmount', 'jitter', 'movement', 'repeats', 'part'];
  for (const m of METHODS) {
    assert.deepEqual(Object.keys(defaultRecipe({ method: m.id })).sort(), [...fields].sort());
    for (const c of [...m.controls, ...m.steppedControls]) assert.ok(fields.includes(c), c);
  }
  assert.equal(SHAPES.length, 13);
  assert.ok(GRIDS.every((g) => g.beats > 0 && g.label));
  assert.equal(defaultRecipe({ lo: undefined }).lo, 0);
});

test('drawn gives null; unknown names and lengths give a plain message', () => {
  assert.equal(make({ method: 'drawn' }), null);
  assert.throws(() => make({ method: 'zigzag' }), /no method called/);
  assert.throws(() => make({ shape: 'blob' }), /no shape called/);
  assert.throws(() => make({}, { lengthBeats: 0 }), /length/);
});

for (const method of METHOD_IDS) {
  test(`${method}: 1000 seeds with random settings give valid, repeatable points`, () => {
    const lengths = [1, 3.5, 7, 16, 21, 32];
    const signs = [{ num: 4, den: 4 }, { num: 7, den: 8 }, { num: 3, den: 4 }, { num: 5, den: 4 }];
    for (let seed = 0; seed < 1000; seed++) {
      const r = rng(seed).fork('settings');
      const [a, b] = [r.next(), r.next()];
      const recipe = {
        method, seed, lo: Math.min(a, b), hi: Math.max(a, b), density: r.next(), smooth: r.pick([0, 0.3, 0.7, 1]), grid: r.pick(GRIDS).beats,
        swing: r.pick([0, 0.5, 1]), chance: r.next(), bias: r.next() * 2 - 1, repeatBeats: r.pick([0, 0, 1, 4, 3.5]), shape: r.pick(SHAPES).id,
        cycles: r.pick([0.5, 1, 2, 3.7, 8]), phase: r.pick([0, 0.25, r.next()]), bendAmount: r.next() * 2 - 1, jitter: r.pick([0, r.next()]),
        weights: r.pick([null, [1, 0, 2, 5]]), repeats: r.pick([0, 0.5, 1]), part: r.int(0, 9), movement: r.int(0, 99),
      };
      const quantized = seed % 5 === 4;
      const options = { lengthBeats: r.pick(lengths), meter: r.pick(signs), quantized, valueCount: quantized ? r.pick([0, 2, 4, 12]) : 0 };
      const points = make(recipe, options);
      checkPoints(points, options.lengthBeats, { lo: recipe.lo, hi: recipe.hi, holdsOnly: quantized }, JSON.stringify({ recipe, options }));
      if (seed % 20 === 0) assert.deepEqual(make(recipe, options), points);
    }
  });

  test(`${method}: different seeds give different results`, () => {
    const seen = new Set();
    for (let seed = 0; seed < 300; seed++) seen.add(JSON.stringify(make({ method, seed, jitter: 0.5 })));
    // A throw at the end of a short lane has few ways to differ.
    assert.ok(seen.size >= (method === 'throws' ? 250 : 300), String(seen.size));
  });

  test(`${method}: uses most of the range`, () => {
    for (let seed = 0; seed < 100; seed++) {
      const points = make({ method, seed, lo: 0.2, hi: 0.8 }, { lengthBeats: 64 });
      const values = points.map((p) => p.v);
      assert.ok(Math.max(...values) - Math.min(...values) > 0.6 * 0.82, `seed ${seed}`);
    }
  });

  test(`${method}: repeats are identical, also when the last one is cut short`, () => {
    for (let seed = 0; seed < 40; seed++) {
      const lengthBeats = seed % 2 ? 16 : 14.6;
      const points = make({ method, seed, repeatBeats: 4, cycles: 2, phase: seed % 3 ? 0 : 0.3, jitter: 0.5, smooth: [0, 0.5, 1][seed % 3], swing: 0.5 }, { lengthBeats });
      for (let t = 0.013; t < lengthBeats - 4; t += 0.0917) {
        const d = Math.abs(valueAt(points, t) - valueAt(points, t + 4));
        assert.ok(d < 0.0045, `seed ${seed} beat ${t}: ${d}`);
      }
      const whole = points.filter((p) => p.t > 4 && p.t < 8).map((p) => [+(p.t - 4).toFixed(6), p.v, p.bend]);
      const after = points.filter((p) => p.t > 8 && p.t < 12).map((p) => [+(p.t - 8).toFixed(6), p.v, p.bend]);
      assert.deepEqual(whole, after);
    }
  });

  test(`${method}: odd lengths, grids and ranges`, () => {
    for (const seed of [1, 2, 3]) {
      for (const lengthBeats of [0.25, 0.4, 1, 3.5, 17.3]) {
        for (const grid of [4, 16, 1 / 6]) {
          for (const quantized of [false, true]) {
            const options = { lengthBeats, meter: { num: 7, den: 8 }, quantized, valueCount: quantized ? 5 : 0 };
            checkPoints(make({ method, seed, grid, swing: 1 }, options), lengthBeats, { holdsOnly: quantized });
          }
        }
      }
      const flat = make({ method, seed, lo: 0.3, hi: 0.3 });
      checkPoints(flat, 16, { lo: 0.3, hi: 0.3 });
      checkPoints(make({ method, seed, lo: 0.4, hi: 0.45 }, { quantized: true, valueCount: 3 }), 16, { lo: 0.4, hi: 0.45, holdsOnly: true });
      checkPoints(make({ method, seed, lo: 0.9, hi: 0.1, density: NaN, cycles: -2, grid: 0, repeatBeats: -4, weights: 'x' }), 16, { lo: 0.1, hi: 0.9 });
    }
    for (const repeatBeats of [0, 0.5, 4]) {
      for (const quantized of [false, true]) {
        const busy = { method, seed: 4, density: 1, chance: 1, smooth: 0.5, grid: 1 / 6, cycles: 5000, phase: 0.4, jitter: 1, repeatBeats };
        checkPoints(make(busy, { lengthBeats: 1024, quantized, valueCount: quantized ? 8 : 0 }), 1024, { holdsOnly: quantized }, `repeat ${repeatBeats}`);
      }
    }
  });
}

test('drift, arcs and wander end where they start, so a clip loops without a jump', () => {
  for (const method of ['drift', 'arcs', 'wander']) {
    for (let seed = 0; seed < 50; seed++) {
      const points = make({ method, seed });
      assert.equal(points[0].v, points.at(-1).v);
    }
  }
});

test('shape: whole cycles end where they start, at any phase', () => {
  for (const shape of ['sine', 'triangle', 'swell']) {
    for (const phase of [0, 0.2, 0.5, 0.8]) {
      const points = make({ method: 'shape', shape, phase, cycles: 3, jitter: 0.6, seed: 9 });
      assert.ok(Math.abs(points[0].v - points.at(-1).v) < 1e-5, `${shape} ${phase}`);
    }
  }
});

test('shape: each shape has the right outline', () => {
  const at = (shape, x) => valueAt(make({ method: 'shape', shape, cycles: 1 }), x * 16);
  for (let x = 0; x < 1; x += 0.05) {
    assert.ok(Math.abs(at('sine', x) - (1 - Math.cos(2 * Math.PI * x)) / 2) < 0.03, `sine ${x}`);
    assert.ok(Math.abs(at('ramp-up', x) - x) < 1e-5);
    assert.ok(Math.abs(at('ramp-down', x) - (1 - x)) < 1e-5);
  }
  assert.deepEqual([at('triangle', 0.25), at('triangle', 0.5), at('square', 0.2), at('square', 0.7), at('duck', 0), at('duck', 0.9)], [0.5, 1, 1, 0, 0, 1]);
  assert.ok(at('swell', 0.4) < 0.4 && at('swell', 0.75) === 1);
  assert.ok(at('s-curve', 0.2) < 0.15 && at('s-curve', 0.8) > 0.85);
  assert.ok(make({ method: 'shape', shape: 'sine', cycles: 1 }).some((p) => p.join === 'bend'));
});

test('shape: cycles, phase, bendAmount and jitter', () => {
  const peaks = (cycles) => make({ method: 'shape', shape: 'triangle', cycles }).filter((p) => p.v === 1).length;
  assert.deepEqual([1, 2, 5].map(peaks), [1, 2, 5]);
  const plain = make({ method: 'shape', cycles: 2 });
  const shifted = make({ method: 'shape', cycles: 2, phase: 0.25 });
  for (let t = 0; t < 13; t += 0.31) assert.ok(Math.abs(valueAt(shifted, t) - valueAt(plain, t + 2)) < 0.0045);
  for (const shape of ['sine', 'triangle', 'ramp-up', 'ramp-down', 'swell', 'duck', 's-curve']) {
    assertRising(measure({ method: 'shape', shape }, 'bendAmount', [-1, -0.5, 0, 0.5, 1], (p, l) => mean(read(p, l)), { seeds: 1 }), shape);
  }
  const unevenPeaks = (p, l) => spreadOf(Array.from({ length: 4 }, (_, i) => Math.max(...read(p, l).slice(i * 128, i * 128 + 128))));
  assertRising(measure({ method: 'shape' }, 'jitter', [0, 0.3, 0.6, 1], unevenPeaks), 'jitter');
});

test('density: more density means more movement', () => {
  for (const method of ['drift', 'arcs', 'wander', 'pulses']) {
    assertRising(measure({ method }, 'density', [0, 0.25, 0.5, 0.75, 1], (p, l) => travel(read(p, l))), method);
  }
});

test('density: raising it keeps the turning points that were there', () => {
  for (let seed = 0; seed < 30; seed++) {
    const times = (density) => make({ method: 'arcs', seed, density, smooth: 0 }).map((p) => p.t);
    const more = new Set(times(0.7));
    assert.ok(times(0.4).every((t) => more.has(t)));
  }
});

test('chance: more chance means more changes; 0 means none', () => {
  for (const method of ['steps', 'pulses']) {
    assertRising(measure({ method, density: 0.6 }, 'chance', [0, 0.25, 0.5, 0.75, 1], (p) => p.length), method);
    assert.equal(new Set(make({ method, chance: 0 }).map((p) => p.v)).size, 1);
  }
  const every = make({ method: 'steps', chance: 1 });
  assert.equal(every.length, 17);
  for (let i = 1; i < 16; i++) assert.ok(Math.abs(every[i].v - every[i - 1].v) > 0.1);
});

test('smooth: 0 has the sharpest corners and jumps, 1 the softest', () => {
  // Average change of slope at the points where the line turns, compared with the speed of the line.
  const sharpness = (p) => {
    let total = 0;
    let count = 0;
    for (let i = 1; i < p.length - 1; i++) {
      if ((p[i].v - p[i - 1].v) * (p[i + 1].v - p[i].v) >= 0) continue;
      const step = 0.02;
      total += Math.abs(valueAt(p, p[i].t + step) + valueBefore(p, p[i].t - step) - 2 * p[i].v) / step;
      count++;
    }
    return count ? total / count : 0;
  };
  for (const method of ['arcs', 'wander']) {
    assertRising(measure({ method }, 'smooth', [1, 0.75, 0.5, 0.25, 0], sharpness), method);
  }
  assertRising(measure({ method: 'drift' }, 'smooth', [1, 0.66, 0.33, 0], (p, l) => travel(read(p, l))), 'drift');
  const steepest = (p, l) => {
    const values = read(p, l, 2048);
    return mean(values.slice(1).map((v, i) => (v - values[i]) ** 2));
  };
  assertRising(measure({ method: 'steps' }, 'smooth', [1, 0.75, 0.5, 0.25, 0], steepest), 'steps');
  assertRising(measure({ method: 'pulses' }, 'smooth', [0, 0.25, 0.5, 0.75, 1], (p, l) => mean(read(p, l))), 'pulses');
  assert.ok(make({ method: 'steps', smooth: 0 }).slice(1).every((p) => p.join === 'hold'));
  assert.ok(make({ method: 'steps', smooth: 1 }).every((p) => p.join !== 'hold'));
});

test('bias and bendAmount raise the average', () => {
  for (const method of ['drift', 'arcs', 'steps', 'wander', 'pulses']) {
    assertRising(measure({ method }, 'bias', [-1, -0.5, 0, 0.5, 1], (p, l) => mean(read(p, l))), method);
    assertRising(measure({ method }, 'bias', [-1, 0, 1], (p, l) => mean(read(p, l)), { quantized: true, valueCount: 6 }), `${method}, stepped`);
  }
  for (const method of ['arcs', 'pulses']) {
    assertRising(measure({ method }, 'bendAmount', [-1, -0.5, 0, 0.5, 1], (p, l) => mean(read(p, l))), method);
  }
});

test('swing delays every second step by up to a third of a step', () => {
  for (const [method, extra] of [['steps', { chance: 1 }], ['arcs', { density: 1, smooth: 0 }], ['wander', { density: 1, smooth: 0 }], ['pulses', { density: 1, grid: 1 }]]) {
    for (const swing of [0, 0.5, 1]) {
      const times = make({ method, swing, ...extra }).map((p) => p.t);
      for (let i = 0; i < 16; i++) {
        const want = i + (i % 2 ? swing / 3 : 0);
        assert.ok(times.some((t) => Math.abs(t - want) < 1e-5), `${method} ${swing}: no point at ${want}`);
      }
    }
  }
});

test('changes land on the grid, and bar starts are picked more often', () => {
  let bars = 0;
  let others = 0;
  for (let seed = 0; seed < 100; seed++) {
    for (const p of make({ method: 'arcs', seed, smooth: 0, grid: 0.5, density: 0.4 }, { lengthBeats: 32 })) {
      assert.ok(Number.isInteger(p.t * 2));
      if (p.t === 0 || p.t === 32) continue;
      if (p.t % 4 === 0) bars++;
      else others++;
    }
  }
  assert.ok(bars / 7 > (2 * others) / 56);
});

test('pulses are spread evenly', () => {
  assert.deepEqual(euclid(3, 8).map(Number), [1, 0, 0, 1, 0, 0, 1, 0]);
  for (let n = 1; n <= 24; n++) for (let k = 0; k <= n; k++) assert.equal(euclid(k, n, 5).filter(Boolean).length, k);
});

test('stepped parameters land on their values and follow the weights', () => {
  for (const method of METHOD_IDS) {
    const counts = [0, 0, 0, 0];
    for (let seed = 0; seed < 100; seed++) {
      const points = make({ method, seed, weights: [1, 0, 1, 4], chance: 1, jitter: 0.5 }, { quantized: true, valueCount: 4 });
      for (const v of read(points, 16, 64)) {
        assert.ok(Math.abs(v * 3 - Math.round(v * 3)) < 1e-9);
        counts[Math.round(v * 3)]++;
      }
    }
    assert.equal(counts[1], 0, method);
    if (method === 'steps') assert.ok(Math.abs(counts[3] / 6400 - 4 / 6) < 0.05, String(counts));
  }
  const all = make({ method: 'steps', chance: 1 }, { quantized: true, valueCount: 3 });
  assert.equal(all.length, 17, 'without weights every change goes to another value');
});

test('the point count stays small enough to edit by hand', () => {
  const typical = (method) => {
    const counts = Array.from({ length: 60 }, (_, seed) => make({ method, seed }, { lengthBeats: 64 }).length).sort((a, b) => a - b);
    return counts[30];
  };
  for (const [method, most] of [['drift', 60], ['arcs', 60], ['steps', 60], ['wander', 60], ['pulses', 80], ['shape', 20]]) {
    assert.ok(typical(method) <= most, `${method}: ${typical(method)}`);
  }
});

test('a recipe is not changed by using it', () => {
  const recipe = Object.freeze(defaultRecipe({ method: 'arcs', weights: Object.freeze([1, 2]) }));
  generate(recipe, Object.freeze({ lengthBeats: 8, meter: Object.freeze({ ...FOUR }) }));
});
