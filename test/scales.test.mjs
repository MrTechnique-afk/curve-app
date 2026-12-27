import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCall } from '../live/api.mjs';
import { createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { formatValue, parseValue } from '../web/format.mjs';
import { finerValue, learnScale, makeScale, textAt, valueOf } from '../web/scales.mjs';

const COUNT = 49;
const scaleFrom = (text) => makeScale(Array.from({ length: COUNT }, (_, i) => text(i / (COUNT - 1))));
const significant = (n) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
const hertz = (f) => (f >= 1000 ? `${significant(f / 1000)} kHz` : `${significant(f)} Hz`);
const frequency = (v) => 20 * 1000 ** v;
const inHertz = (text) => parseFloat(text) * (text.includes('kHz') ? 1000 : 1);

test('frequencies between the known values are right', () => {
  const scale = scaleFrom((v) => hertz(frequency(v)));
  for (let v = 0; v <= 1; v += 0.0037) {
    const text = textAt(scale, v);
    assert.ok(Math.abs(inHertz(text) / frequency(v) - 1) < 0.01, `${v}: ${text}, not ${hertz(frequency(v))}`);
  }
  for (const [typed, f] of [['500 Hz', 500], ['1.2k', 1200], ['1,2 kHz', 1200], ['440', 440], ['20 kHz', 20000], ['20hz', 20]]) {
    const v = valueOf(scale, typed);
    assert.ok(Math.abs(frequency(v) / f - 1) < 0.006, `${typed} gave ${frequency(v)}`);
  }
  assert.equal(textAt(scale, valueOf(scale, '500 Hz')), '500 Hz');
  for (const typed of ['25 kHz', '10', '3 dB', 'hello', '', '1/16']) assert.equal(valueOf(scale, typed), null, typed);
});

test('texts from close by make a typed value exact', () => {
  const scale = scaleFrom((v) => hertz(frequency(v)));
  for (const [typed, f] of [['500 Hz', 500], ['1.23k', 1230], ['440', 440], ['8 kHz', 8000]]) {
    const v = valueOf(scale, typed);
    const part = { from: Math.max(0, v - 0.02), to: Math.min(1, v + 0.02) };
    const labels = Array.from({ length: COUNT }, (_, i) => hertz(frequency(part.from + ((part.to - part.from) * i) / (COUNT - 1))));
    const better = finerValue(labels, typed, part);
    assert.ok(Math.abs(frequency(better) / f - 1) < 0.003, `${typed} gave ${frequency(better)}`);
    assert.equal(hertz(frequency(better)), hertz(f));
  }
  assert.equal(finerValue(['1 Hz', '2 Hz'], '5 Hz', { from: 0, to: 1 }), null);
});

test('a level with an end that is not a number', () => {
  const scale = scaleFrom((v) => (v === 0 ? '-inf dB' : `${(-60 + 66 * v).toFixed(1)} dB`));
  assert.equal(textAt(scale, 0), '−inf dB');
  assert.equal(textAt(scale, 0.01), null, 'there is no number between -inf and the next value');
  assert.equal(textAt(scale, 0.5), '−27.0 dB');
  assert.equal(valueOf(scale, '-inf'), 0);
  assert.equal(valueOf(scale, '−inf dB'), 0);
  assert.ok(Math.abs(valueOf(scale, '-6') - 54 / 66) < 1e-3);
  assert.ok(Math.abs(valueOf(scale, '+3 dB') - 63 / 66) < 1e-3);
});

test('times, pan, ratios, signs and words', () => {
  const time = scaleFrom((v) => { const ms = 0.5 * 20000 ** v; return ms >= 1000 ? `${significant(ms / 1000)} s` : `${significant(ms)} ms`; });
  assert.ok(Math.abs(0.5 * 20000 ** valueOf(time, '2 s') - 2000) < 15);
  assert.ok(Math.abs(0.5 * 20000 ** valueOf(time, '35 ms') - 35) < 0.3);
  const pan = scaleFrom((v) => { const side = Math.round(v * 100 - 50); return side === 0 ? 'C' : `${Math.abs(side)}${side < 0 ? 'L' : 'R'}`; });
  assert.equal(textAt(pan, 0.2), '30L');
  assert.equal(textAt(pan, 0.5), 'C');
  assert.ok(Math.abs(valueOf(pan, '30r') - 0.8) < 0.01);
  const pitch = scaleFrom((v) => { const st = Math.round(v * 96 - 48); return `${st > 0 ? '+' : ''}${st} st`; });
  assert.equal(textAt(pitch, 0.51), '+1 st');
  assert.ok(Math.abs(valueOf(pitch, '-12 st') - 36 / 96) < 1e-9);
  assert.ok(Math.abs(valueOf(pitch, '7') - 55 / 96) < 1e-9);
  const ratio = scaleFrom((v) => (v === 1 ? 'inf : 1' : `${(1 + 9 * v).toFixed(2)} : 1`));
  assert.ok(Math.abs(valueOf(ratio, '4') - 1 / 3) < 0.002);
  assert.equal(textAt(ratio, 1), 'inf : 1');
  const rate = scaleFrom((v) => ['1/16', '1/8', '1/4', '1/2'][Math.min(3, Math.floor(v * 4))]);
  assert.equal(textAt(rate, 0.1), '1/16');
  assert.equal(textAt(rate, 0.3), '1/8');
  assert.equal(textAt(rate, 11.5 / 48), null);
  assert.equal(valueOf(rate, '1/4') >= 0.5, true);
});

test('a control that shows the same text for every value has no scale', () => {
  assert.equal(makeScale(Array(COUNT).fill('440 Hz')), null);
});

test('typed values without a scale', () => {
  const plain = { key: 't0/d0/p1', writeTarget: '901', min: 0, max: 1, quantized: false, valueItems: null, paramName: 'Amount' };
  assert.equal(parseValue(plain, '40%'), 0.4);
  assert.equal(parseValue(plain, '40'), 0.4);
  for (const wrong of ['140', '40 dB', 'x', '', '-1']) assert.equal(parseValue(plain, wrong), null, wrong);
  assert.equal(parseValue({ ...plain, min: -1 }, '-50%'), 0.25);
  assert.equal(parseValue({ ...plain, max: 127 }, '127'), 1);
  assert.ok(Math.abs(parseValue({ ...plain, key: 't0/volume' }, '0 dB') - 0.85) < 1e-9);
  assert.equal(parseValue({ ...plain, key: 't0/volume' }, '-inf dB'), 0);
  assert.equal(parseValue({ ...plain, key: 't0/pan' }, '25L'), 0.25);
  const stepped = { ...plain, quantized: true, max: 2, valueItems: ['Low', 'Band', 'High'] };
  assert.equal(parseValue(stepped, 'band'), 0.5);
  assert.equal(parseValue(stepped, 'nothing'), null);
  assert.equal(parseValue({ ...stepped, valueItems: null, min: 1, max: 5 }, '2'), 0.25);
});

test('every value that is shown can be typed back, for each control of the simulated Set', async () => {
  const sim = createSimLive();
  const link = createLink(async (tool, args) => {
    assert.equal(checkCall(tool, args), null);
    const { status, body } = sim.request(tool, args, { liveApi: true });
    assert.equal(status, 200);
    return body;
  });
  const set = await link.readSet();
  let withScale = 0;
  for (const track of set.tracks.filter((t) => t.automatable)) {
    for (const target of await link.targets(track.path)) {
      const texts = await link.valueTexts(target);
      assert.equal(texts === null, target.quantized || /^t\d+\/pan$/.test(target.key), target.key);
      if (texts) { assert.equal(texts.length, 49); learnScale(target, texts); withScale += 1; }
      for (const v of [0, 0.13, 0.5, 0.77, 1]) {
        const text = formatValue(target, v);
        const back = parseValue(target, text);
        assert.notEqual(back, null, `${target.key} ${target.paramName}: ${text}`);
        assert.equal(formatValue(target, back), text, `${target.key} ${target.paramName}`);
      }
    }
  }
  assert.ok(withScale > 5);
});

test('the server passes on this one question and no other call', () => {
  const ask = (operation) => checkCall('ppal-live-api', { path: 'live_set', operations: [{ type: 'set-id', value: '5' }, operation] });
  assert.equal(ask({ type: 'call', method: 'str_for_value', args: [0.5] }), null);
  for (const bad of [
    { type: 'call', method: 'delete_device', args: [0] }, { type: 'call', method: 'str_for_value', args: ['0.5'] },
    { type: 'call', method: 'str_for_value', args: [0.5, 1] }, { type: 'call', method: 'str_for_value' },
    { type: 'call', method: 'str_for_value', args: [0.5], property: 'value' }, { type: 'call-method', method: 'str_for_value', args: [0.5] },
  ]) assert.notEqual(ask(bad), null, JSON.stringify(bad));
});

test('a text that a control shows on both sides of its middle keeps the side that was found', () => {
  const width = (v) => `${Math.abs(v * 200 - 100).toFixed(0)} %`;
  const part = { from: 0.4646, to: 0.5146, near: 0.4896 };
  const labels = Array.from({ length: COUNT }, (_, i) => width(part.from + ((part.to - part.from) * i) / (COUNT - 1)));
  const v = finerValue(labels, '2 %', part);
  assert.equal(width(v), '2 %');
  assert.ok(v < 0.5);
});
