import test from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { barBeatToBeats, beatsToBarBeat, parseNotation, toNotation } from '../engine/notation.mjs';
import { validate } from '../engine/curve.mjs';

const FOUR = { num: 4, den: 4 };
const METERS = [FOUR, { num: 3, den: 4 }, { num: 6, den: 8 }, { num: 7, den: 8 }, { num: 5, den: 4 }, { num: 2, den: 2 }, { num: 15, den: 16 }];
const UNIT = { min: 0, max: 1 };

// Producer Pal's own parser, when its source is on this computer and Node can read it.
const source = `${homedir()}/ref/producer-pal/src/notation/barbeat`;
let producerPal = null;
if (existsSync(source)) {
  try {
    producerPal = {
      ...(await import(pathToFileURL(`${source}/envelope/envelope-notation.ts`).href)),
      ...(await import(pathToFileURL(`${source}/time/barbeat-time.ts`).href)),
    };
  } catch (error) {
    if (error.code !== 'ERR_UNKNOWN_FILE_EXTENSION') throw error;
  }
}
const withProducerPal = { skip: producerPal ? false : 'Producer Pal source is not available' };
const ppalMeter = ({ num, den }) => ({ timeSigNumerator: num, timeSigDenominator: den });

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomTimes(seed, count) {
  const r = random(seed);
  return Array.from({ length: count }, () => {
    const kind = r();
    if (kind < 0.3) return Math.floor(r() * 3000) / 12;
    if (kind < 0.5) return Math.floor(r() * 4000) / 16;
    if (kind < 0.6) return Math.floor(r() * 400) / 5;
    if (kind < 0.8) return Math.floor(r() * 256) + 1 - 10 ** -(2 + r() * 12);
    return r() * 256;
  });
}

function randomLane(seed) {
  const r = random(seed);
  const points = [{ t: 0, v: r(), join: 'line' }];
  const times = [...new Set(randomTimes(seed + 1, 40).map((t) => t / 4))].sort((a, b) => a - b).filter((t) => t > 0.01);
  for (const t of times) {
    const kind = r();
    if (kind < 0.3) points.push({ t, v: r(), join: 'line' });
    else if (kind < 0.5) points.push({ t, v: r(), join: 'hold' });
    else points.push({ t, v: r(), join: 'bend', bend: Math.round(r() * 198 - 99) / 100 || 1 });
    if (r() < 0.1) points.push({ t, v: r(), join: 'hold' });
  }
  return points;
}

test('spelling of times', () => {
  const cases = [
    [0, FOUR, '1|1'], [4, FOUR, '2|1'], [1.5, FOUR, '1|2.5'], [1 / 3, FOUR, '1|1+n/12'], [5 + 2 / 3, FOUR, '2|2+n/6'],
    [3.9999999999, FOUR, '2|1'], [3.99999, FOUR, '2|1'], [1.9999999, FOUR, '1|3'],
    [3, { num: 6, den: 8 }, '2|1'], [2.5, { num: 6, den: 8 }, '1|6'], [3.5, { num: 7, den: 8 }, '2|1'],
    [3.4999999, { num: 7, den: 8 }, '2|1'], [1 / 6, { num: 6, den: 8 }, '1|1+n/24'],
  ];
  for (const [beats, meter, text] of cases) assert.equal(beatsToBarBeat(beats, meter), text, `${beats}`);
  assert.throws(() => beatsToBarBeat(-1, FOUR));
  for (const bad of ['0|1', '1|0', '1', '1|1/3', 'x', '1|1+n/0', '01|1']) assert.throws(() => barBeatToBeats(bad, FOUR), bad);
  assert.equal(barBeatToBeats('2|1-n/8t', FOUR), 4 - 1 / 3);
  assert.equal(barBeatToBeats('1|1+n/4d', FOUR), 1.5);
});

test('times survive being written and read, in every meter', () => {
  for (const meter of METERS) {
    for (const t of randomTimes(meter.num, 3000)) {
      const text = beatsToBarBeat(t, meter);
      assert.ok(Math.abs(barBeatToBeats(text, meter) - t) < 0.0002, `${t} became ${text}`);
      assert.ok(Number(text.split('|')[1].split('+')[0]) < meter.num + 1, `${text} is past the bar`);
    }
  }
});

test('Producer Pal reads and spells the same times', withProducerPal, () => {
  for (const meter of METERS) {
    for (const t of randomTimes(meter.num + 50, 3000)) {
      const text = beatsToBarBeat(t, meter);
      producerPal.validateBarBeatPosition(text);
      assert.ok(Math.abs(producerPal.barBeatToAbletonBeats(text, meter.num, meter.den) - barBeatToBeats(text, meter)) < 1e-10, text);
      const theirs = producerPal.abletonBeatsToBarBeat(t, meter.num, meter.den);
      assert.ok(Math.abs(barBeatToBeats(theirs, meter) - t) < 0.0002, `${theirs} read back wrong for ${t}`);
    }
  }
});

test('the whole notation, including bends, jumps and level segments', () => {
  const lane = [
    { t: 0, v: 0.2, join: 'line' },
    { t: 4, v: 0.8, join: 'line' },
    { t: 8, v: 0.3, join: 'bend', bend: 0.7 },
    { t: 10, v: 0.6, join: 'bend', bend: -0.004 },
    { t: 12, v: 0.6, join: 'bend', bend: 0.5 },
    { t: 12, v: 0, join: 'hold' },
    { t: 14, v: 1, join: 'hold' },
  ];
  assert.equal(toNotation(lane, UNIT, FOUR), '1|1 0.2 / 2|1 0.8 ~0.7 3|1 0.3 / 3|3 0.6 / 4|1 0.6 _ 4|1 0 _ 4|3 1');
});

test('ranges of every kind, never with an exponent', () => {
  const two = (v, target) => toNotation([{ t: 0, v, join: 'line' }], target, FOUR).split(' ')[1];
  assert.equal(two(0.5, { min: -1, max: 1 }), '0');
  assert.equal(two(0.25, { min: -1, max: 1 }), '-0.5');
  assert.equal(two(1, { min: 0, max: 127 }), '127');
  assert.equal(two(0.5, { min: 0, max: 127 }), '63.5');
  assert.equal(two(0.5, { min: 0, max: 127, quantized: true }), '64');
  assert.equal(two(1e-9, UNIT), '0');
  assert.equal(two(0.4999999999, { min: -1, max: 1 }), '0');
  assert.equal(two(0, { min: 1e-7, max: 1 }), '0.0000001');
  for (const target of [UNIT, { min: 0, max: 1e-5 }, { min: 20, max: 20000 }, { min: -1e-3, max: 0.3333333 }, { min: 0, max: 1e7 }]) {
    for (let k = 0; k <= 1000; k++) {
      const text = two(k / 1000 + 1e-8 * (k < 1000), target);
      assert.match(text, /^-?\d+(\.\d+)?$/);
      assert.ok(Number(text) >= target.min && Number(text) <= target.max);
      const back = (Number(text) - target.min) / (target.max - target.min);
      assert.ok(Math.abs(back - k / 1000) < 1e-5, `${text} for ${k / 1000}`);
    }
  }
});

test('points that print at the same time become one jump', () => {
  const lane = [
    { t: 0, v: 0, join: 'line' },
    { t: 1.00001, v: 0.5, join: 'line' },
    { t: 1.000011, v: 0.6, join: 'line' },
    { t: 1.000012, v: 0.7, join: 'hold' },
    { t: 4, v: 1, join: 'line' },
  ];
  const text = toNotation(lane, UNIT, FOUR);
  assert.equal(text, '1|1 0 / 1|2 0.5 _ 1|2 0.7 / 2|1 1');
  const leading = [{ t: 0, v: 0.1, join: 'line' }, { t: 0, v: 0.9, join: 'hold' }, { t: 4, v: 0, join: 'line' }];
  assert.equal(toNotation(leading, UNIT, FOUR), '1|1 0.9 / 2|1 0');
});

test('round trip through our own reader', () => {
  for (const meter of METERS) {
    for (const target of [UNIT, { min: -1, max: 1 }, { min: 0, max: 127 }, { min: 20, max: 20000 }]) {
      // Points closer than times are written would join up; another test covers that.
      const lane = randomLane(meter.num * 100 + target.max).filter((p, i, all) => i === 0 || p.t === all[i - 1].t || p.t - all[i - 1].t > 0.001);
      const back = parseNotation(toNotation(lane, target, meter), target, meter);
      const last = lane[lane.length - 1].t;
      assert.deepEqual(validate(back, back[back.length - 1].t), []);
      assert.ok(Math.abs(back[back.length - 1].t - last) < 0.0005);
      assert.equal(back.length, lane.length);
      back.forEach((p, i) => {
        assert.ok(Math.abs(p.t - lane[i].t) < 0.0005);
        assert.ok(Math.abs(p.v - lane[i].v) < 1e-5);
        assert.equal(p.bend, lane[i].bend);
      });
    }
  }
});

test('Producer Pal reads every lane the same way', withProducerPal, () => {
  for (const meter of METERS) {
    for (let seed = 1; seed <= 40; seed++) {
      const target = [UNIT, { min: -1, max: 1 }, { min: 0, max: 127 }][seed % 3];
      const text = toNotation(randomLane(seed), target, meter);
      producerPal.checkEnvelopeNotation(text);
      const theirs = producerPal.parseEnvelopeNotation(text, ppalMeter(meter));
      const ours = parseNotation(text, target, meter);
      assert.equal(theirs.length, ours.length);
      theirs.forEach((p, i) => {
        assert.ok(Math.abs(p.time - ours[i].t) < 1e-9);
        assert.ok(Math.abs(p.value - (target.min + ours[i].v * (target.max - target.min))) < 1e-9);
        assert.equal(p.jump, i > 0 && ours[i].join === 'hold');
        assert.equal(p.curve, ours[i].bend);
      });
    }
  }
});

test('we read what Producer Pal reads back from a clip', withProducerPal, () => {
  const events = [
    { time: 0, value: 0.25, display: '112 Hz (low)', coefficients: [0.0625, 0.8125, 0.1875, 0.9375] },
    { time: 4, value: 1, display: '100 %' },
    { time: 6 + 1 / 3, value: 0.5, display: '0.50' },
    { time: 6 + 1 / 3, value: 0, display: '-inf dB' },
    { time: 8, value: 0.75, display: '1/8' },
  ];
  const text = producerPal.formatEnvelopeNotation(events, ppalMeter(FOUR));
  assert.ok(text.includes('(112 Hz [low])'));
  assert.deepEqual(parseNotation(text, UNIT, FOUR), [
    { t: 0, v: 0.25, join: 'line' },
    { t: 4, v: 1, join: 'bend', bend: 0.75 },
    { t: 6 + 1 / 3, v: 0.5, join: 'line' },
    { t: 6 + 1 / 3, v: 0, join: 'hold' },
    { t: 8, v: 0.75, join: 'line' },
  ]);
});

test('text that is wrong is refused in plain words', () => {
  const read = (text) => () => parseNotation(text, UNIT, FOUR);
  assert.deepEqual(read('  ')(), []);
  assert.throws(read('1|1 0 /'), /stops in the middle/);
  assert.throws(read('1|1 0 ~2 2|1 1'), /too large/);
  assert.throws(read('1|1 0 ~ 2|1 1'), /cannot join/);
  assert.throws(read('2|1 0 / 1|1 1'), /comes before/);
  assert.throws(read('1|1 0 / 2|1 1 _ 2|1 0 _ 2|1 1'), /three points/);
  assert.throws(read('1|1 loud'), /not a value/);
  assert.throws(read('1|1 0.5 (112 Hz'), /bracket/);
  assert.deepEqual(read('1|1 1e-1 ~0 2|1 1')(), [{ t: 0, v: 0.1, join: 'line' }, { t: 4, v: 1, join: 'line' }]);
});
