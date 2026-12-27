import test from 'node:test';
import assert from 'node:assert/strict';
import { METHODS, SHAPES, defaultRecipe, generate } from '../engine/generators.mjs';
import { validate, valueAt, valueBefore } from '../engine/curve.mjs';
import { rng } from '../engine/random.mjs';
import { applyPreset, BUILT_IN_PRESETS } from '../engine/presets.mjs';
import { addTarget, newSession, resize } from '../engine/session.mjs';

const FOUR = { num: 4, den: 4 };
const NEW = ['motif', 'breathe', 'wobble', 'gate', 'kicks', 'throws', 'build', 'roll'];
const make = (recipe, lengthBeats = 32, options = {}) => generate(defaultRecipe(recipe), { lengthBeats, meter: FOUR, ...options });
const read = (points, length = 32, n = 1024) => Array.from({ length: n }, (_, i) => valueAt(points, ((i + 0.5) / n) * length));
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const travel = (values) => values.slice(1).reduce((sum, v, i) => sum + Math.abs(v - values[i]), 0);
const average = (recipe, measurement, seeds = 60) => mean(Array.from({ length: seeds }, (_, seed) => measurement(make({ ...recipe, seed }))));
const jumpsUp = (points) => points.filter((p, i) => i && p.join === 'hold' && p.v > points[i - 1].v + 0.01).map((p) => p.t);
const smooth = { key: 't0/d1/p5', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d1', deviceName: 'Auto Filter', paramName: 'Frequency', paramIndex: 5, writeTarget: '472', min: 20, max: 135, quantized: false, valueItems: null, value: 60 };

function assertRising(numbers, about) {
  for (let i = 1; i < numbers.length; i++) assert.ok(numbers[i] > numbers[i - 1], `${about}: ${numbers.map((n) => n.toFixed(4))}`);
}

test('every method and shape has a short label and a description of its own', () => {
  for (const list of [METHODS, SHAPES]) assert.equal(new Set(list.map((x) => x.label)).size, list.length);
  for (const x of [...METHODS, ...SHAPES]) assert.ok(x.label.length <= 10, x.label);
});

test('controls have the effect that their names say', () => {
  const amount = (points) => mean(read(points));
  const movement = (points) => travel(read(points));
  for (const [method, control, measurement, settings, extra = {}] of [
    ['motif', 'density', (p) => p.length, [0, 0.3, 0.6, 1]], ['wobble', 'density', movement, [0, 0.3, 0.6, 1]],
    ['gate', 'density', amount, [0, 0.3, 0.6, 1]], ['kicks', 'density', (p) => p.length, [0.1, 0.5, 0.75, 1]],
    ['throws', 'density', amount, [0, 0.3, 0.6, 1]], ['build', 'density', movement, [0, 0.4, 0.7, 1]], ['roll', 'density', movement, [0, 0.4, 0.7, 1]],
    ['gate', 'chance', amount, [0, 0.4, 0.7, 1]],
    ...['motif', 'breathe', 'wobble', 'gate', 'throws'].map((m) => [m, 'bias', amount, [-1, 0, 1]]),
    ...['motif', 'wobble', 'kicks', 'throws', 'build', 'roll'].map((m) => [m, 'bendAmount', amount, [-1, 0, 1]]),
    // Without smoothing a gate has no curves to bend.
    ['gate', 'bendAmount', amount, [-1, 0, 1], { smooth: 0.6 }],
  ]) {
    assertRising(settings.map((value) => average({ method, ...extra, [control]: value }, measurement)), `${method} ${control}`);
  }
});

test('riff: without random changes the main bar repeats; with them it changes', () => {
  const differences = (jitter) => mean(Array.from({ length: 40 }, (_, seed) => {
    const points = make({ method: 'motif', seed, jitter });
    // Bars 1 and 5 have the same place in the phrase.
    return mean(read(points).slice(0, 100).map((v, i) => Math.abs(v - valueAt(points, 16 + (i + 0.5) / 32))));
  }));
  assert.ok(differences(0) < 1e-6);
  assert.ok(differences(1) > 0.05);
});

test('kick duck: density 50% has a kick on every beat, and nothing else without randomness', () => {
  for (let seed = 0; seed < 50; seed++) {
    const points = make({ method: 'kicks', seed, jitter: 0 });
    for (let beat = 1; beat < 32; beat++) assert.ok(valueAt(points, beat) === 0 && valueBefore(points, beat) > 0.99);
    assert.equal(points.filter((p) => p.join === 'hold').length, 31);
    const varied = make({ method: 'kicks', seed, jitter: 1 });
    for (let beat = 0; beat < 32; beat++) assert.ok(valueAt(varied, beat) < 0.56, `seed ${seed} beat ${beat}`);
  }
});

test('kick duck: low density keeps the first beat of each bar and moves some kicks off the beat', () => {
  let offBeat = 0;
  for (let seed = 0; seed < 60; seed++) {
    const points = make({ method: 'kicks', seed, density: 0.3, jitter: 0 });
    for (let bar = 1; bar < 8; bar++) assert.equal(valueAt(points, bar * 4), 0);
    if (points.some((p) => p.join === 'hold' && p.t % 1 === 0.5)) offBeat++;
  }
  assert.ok(offBeat > 20, String(offBeat));
});

test('gate: three bars alike, the fourth different; always closes between notes', () => {
  let changed = 0;
  for (let seed = 0; seed < 50; seed++) {
    const points = make({ method: 'gate', seed });
    const starts = jumpsUp(points);
    const inBar = (bar) => starts.filter((t) => t > bar * 4 && t < bar * 4 + 4).map((t) => t - bar * 4).join();
    assert.equal(inBar(0), inBar(1));
    assert.equal(inBar(1), inBar(2));
    if (inBar(3) !== inBar(2)) changed++;
    for (const t of starts) assert.equal(valueBefore(points, t), 0);
  }
  assert.ok(changed > 25, String(changed));
});

test('throws: at the lowest value most of the time, with the end of every fourth bar marked', () => {
  const shares = [];
  for (let seed = 0; seed < 100; seed++) {
    const points = make({ method: 'throws', seed });
    const values = read(points);
    const share = values.filter((v) => v < 0.001).length / values.length;
    assert.ok(share > 0.45, `seed ${seed}`);
    shares.push(share);
    assert.equal(valueAt(points, 0), 0);
    for (const end of [16, 32]) {
      const last = values.filter((_, i) => i / 32 > end - 2 && i / 32 < end);
      assert.ok(Math.max(...last) > 0.8, `seed ${seed} before beat ${end}`);
    }
  }
  assert.ok(mean(shares) > 0.65, String(mean(shares)));
});

test('build: each wave goes higher, the end is the highest, and density 0 is a single rise', () => {
  for (let seed = 0; seed < 100; seed++) {
    const points = make({ method: 'build', seed }, 64);
    const peaks = points.filter((p, i) => i && p.v > points[i - 1].v && (points[i + 1]?.v ?? 0) < p.v).map((p) => p.v);
    assertRising(peaks, `seed ${seed}`);
    const values = read(points, 64);
    assert.ok(mean(values.slice(768)) > 2 * mean(values.slice(0, 256)), `seed ${seed}`);
    assert.equal(points.at(-1).v, 1);
    assert.ok(Math.max(...values) <= 1 && values.slice(0, 900).every((v) => v < 1));
    assert.equal(make({ method: 'build', seed, density: 0 }, 64).length, 2);
  }
});

test('speed-up: pulses only get faster, except for a last one that fills the end', () => {
  for (let seed = 0; seed < 100; seed++) {
    const points = make({ method: 'roll', seed, smooth: 0 });
    const starts = [0, ...jumpsUp(points)];
    const gaps = starts.slice(1).map((t, i) => t - starts[i]);
    gaps.slice(1).forEach((gap, i) => assert.ok(gap <= gaps[i] * 1.31 + 1e-5, `seed ${seed}: ${gaps}`));
    assert.ok(gaps[0] >= 4 * gaps.at(-1), `seed ${seed}`);
  }
});

test('wobble: speeds change on the grid and the first bar comes back in bar 3', () => {
  for (let seed = 0; seed < 40; seed++) {
    const points = make({ method: 'wobble', seed });
    for (let t = 0; t <= 32; t += 2) assert.ok(valueAt(points, t) < 1e-6, `seed ${seed} beat ${t}`);
    for (let t = 0.03; t < 4; t += 0.11) assert.ok(Math.abs(valueAt(points, t) - valueAt(points, t + 8)) < 1e-4);
  }
});

test('evolve: the height of the waves differs along the lane and the end joins the start', () => {
  for (let seed = 0; seed < 60; seed++) {
    const points = make({ method: 'breathe', seed });
    const values = read(points);
    const heights = Array.from({ length: 16 }, (_, i) => values.slice(i * 64, i * 64 + 64)).map((w) => Math.max(...w) - Math.min(...w));
    assert.ok(Math.max(...heights) - Math.min(...heights) > 0.25, `seed ${seed}`);
    assert.ok(Math.abs(points[0].v - points.at(-1).v) < 1e-5);
  }
});

test('smooth settings use bends, not many short lines', () => {
  for (const method of NEW) {
    const points = make({ method, smooth: 1 });
    const bends = points.filter((p) => p.join === 'bend').length;
    const lines = points.filter((p, i) => i && p.join === 'line' && Math.abs(p.v - points[i - 1].v) > 0.02).length;
    assert.ok(bends > 0 && lines <= bends * 0.1, `${method}: ${bends} bends, ${lines} sloping lines`);
  }
});

test('new shapes have the right outline', () => {
  const at = (shape, x) => valueAt(make({ method: 'shape', shape, cycles: 1 }, 16), x * 16);
  assert.deepEqual([at('plateau', 0), at('plateau', 0.3), at('plateau', 0.7)], [0, 1, 1]);
  assert.ok(at('rise-cut', 0.93) > 0.9 && at('rise-cut', 0.95) === 0 && at('rise-cut', 0.5) < 0.5);
  [0, 1, 2, 3].forEach((i) => assert.ok(Math.abs(at('stairs', i / 4 + 0.1) - i / 3) < 1e-5));
  assert.ok(at('bounce', 0) === 1 && at('bounce', 0.28) < 0.01 && Math.abs(at('bounce', 0.45) - 0.55) < 1e-5 && at('bounce', 0.96) < 0.12);
  assert.ok(at('settle', 0.12) > 0.999 && at('settle', 0.27) < 0.31 && Math.abs(at('settle', 0.95) - 0.6) < 0.03);
});

test('a build made longer still ends at the end', () => {
  for (const method of ['build', 'roll']) {
    const s = addTarget(newSession({ lengthBeats: 16 }), smooth, { method });
    const { points } = resize(s, 64).lanes[0];
    const values = read(points, 64);
    assert.ok(mean(values.slice(0, 256)) < mean(values.slice(768)));
    assert.equal(points.at(-1).t, 64);
    assert.deepEqual(points, make({ ...s.lanes[0].recipe }, 64));
  }
});

test('the cut before the drop is a beat in 4 bars and a bar in 16', () => {
  for (const [length, gap] of [[16, 1], [64, 4]]) {
    const s = addTarget(newSession({ lengthBeats: length }), smooth);
    const { points } = applyPreset(BUILT_IN_PRESETS.find((p) => p.id === 'build-and-cut'), s.lanes[0], s);
    assert.ok(valueBefore(points, length - gap) > 0.99 && Math.abs(valueAt(points, length - gap) - 0.1) < 1e-9);
  }
});

test('long lanes and short repeats stay within 1000 points', () => {
  for (const { id: method } of METHODS.filter((m) => m.id !== 'drawn')) {
    for (const lengthBeats of [600, 2048]) {
      for (const repeatBeats of [0, 1, 4]) {
        for (let seed = 0; seed < 4; seed++) assert.ok(make({ method, seed, repeatBeats }, lengthBeats).length <= 1000, `${method} ${lengthBeats} ${repeatBeats} ${seed}`);
      }
    }
  }
  for (const { id: shape } of SHAPES) {
    for (const lengthBeats of [308, 400, 1200]) {
      for (const phase of [0, 0.3]) assert.ok(make({ method: 'shape', shape, repeatBeats: 4, phase, jitter: 0.5 }, lengthBeats).length <= 1000, `${shape} ${lengthBeats} ${phase}`);
    }
  }
  for (let seed = 0; seed < 60; seed++) assert.ok(make({ method: 'motif', seed }, 2048).length <= 1000, `riff ${seed}`);
});

test('kick duck: no beat is lost in a lane of 100 bars', () => {
  for (let seed = 0; seed < 30; seed++) {
    const points = make({ method: 'kicks', seed }, 400);
    for (let beat = 1; beat < 400; beat++) assert.ok(valueAt(points, beat) < 0.3 && valueBefore(points, beat) > 0.9, `seed ${seed} beat ${beat}`);
  }
});

test('stepped parameters follow the kicks and the throws', () => {
  const stepped = { quantized: true, valueCount: 4 };
  for (let seed = 0; seed < 40; seed++) {
    for (const grid of [4, 2, 1, 0.25]) assert.ok(make({ method: 'kicks', seed, grid }, 32, stepped).length > 16, `kicks ${seed} ${grid}`);
    const swells = make({ method: 'throws', seed, smooth: 1, grid: 2 }, 32, stepped);
    assert.ok(swells.some((p) => p.v === 1), `throws ${seed}`);
    for (const method of ['breathe', 'wobble', 'throws', 'build', 'roll']) {
      assert.deepEqual(make({ method, seed, swing: 1 }, 16, stepped), make({ method, seed }, 16, stepped));
    }
  }
});

test('evolve stays a wave with a short repeat in a long lane', () => {
  for (const lengthBeats of [356, 400]) {
    for (let seed = 0; seed < 20; seed++) {
      const points = make({ method: 'breathe', seed, repeatBeats: 4 }, lengthBeats);
      assert.ok(points.every((p) => p.join !== 'hold'), `seed ${seed}`);
    }
  }
});

test('cutting a steep bend does not change the curve before it', () => {
  const recipe = { method: 'arcs', seed: 676453, density: 0.2351602398384166, smooth: 0.13178856314788923, grid: 0.5, bias: -0.6474413647152264, repeatBeats: 7.35, bendAmount: 1 };
  const points = make(recipe, 10.5);
  const whole = make(recipe, 14.7);
  const off = Array.from({ length: 5000 }, (_, i) => Math.abs(valueAt(points, (i * 10.5) / 5000) - valueAt(whole, (i * 10.5) / 5000))).filter((d) => d > 0.02);
  assert.ok(off.length < 25, String(off.length));
  points.slice(1).forEach((p, i) => assert.ok(p.t === points[i].t || p.t - points[i].t >= 0.0005));
});

test('cutting very steep bends always gives points that can be written', () => {
  // Settings that used to give three points at one time, or a point earlier than the one before it.
  for (const seed of Array.from({ length: 1500 }, (_, i) => i)) {
    const r = rng(seed).fork('cut');
    const recipe = {
      method: r.pick(['pulses', 'shape', 'arcs']), seed, shape: r.pick(['swell', 'ramp-up', 'ramp-down', 'duck']), phase: r.pick([0, 0.3]), cycles: r.pick([1, 2.5, 4]),
      density: r.next(), smooth: r.next(), grid: r.pick([1, 0.5, 1 / 6]), jitter: r.next(), repeatBeats: 1 + 2 * r.next(), bendAmount: r.pick([-1, 1, 0.99, -0.99]),
    };
    assert.deepEqual(validate(make(recipe, 10.5), 10.5), [], JSON.stringify(recipe));
  }
});
