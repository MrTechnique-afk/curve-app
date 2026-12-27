import assert from 'node:assert/strict';
import test from 'node:test';
import { validate, valueAt, valueBefore } from '../engine/curve.mjs';
import { RECORD_TOLERANCE, createKnob, createTake, readMidi, recordedLine } from '../engine/record.mjs';
import { listenToMidi } from '../web/record.mjs';

const cc = (value, control = 70) => readMidi([0xb0, control, value]);
/** 120 BPM: a beat takes 500 ms. */
const takeOf = (more) => createTake({ tempo: 120, beats: 8, countIn: 4, now: 1000, level: 0.5, ...more });

/** What a knob sends for a move: whole steps, and only when the step changes. */
function record(take, move, { from, to, every = 5 }) {
  let last = null;
  for (let ms = from; ms < to; ms += every) {
    const step = Math.round(move((ms - from) / 500) * 127);
    if (step !== last) take.add(step / 127, ms);
    last = step;
  }
}

test('control changes and pitch bend are read, and everything else is ignored', () => {
  assert.deepEqual(readMidi([0xb2, 70, 64]), { source: 'cc 3 70', label: 'control 70, channel 3', value: 64, steps: 127 });
  assert.equal(readMidi([0xe0, 0, 64]).value, 8192);
  for (const data of [null, [0xf8], [0x90, 60, 100], [0xb0, 123, 0]]) assert.equal(readMidi(data), null);
});

test('the first knob that moves is followed, until it is forgotten', () => {
  const knob = createKnob();
  assert.equal(knob.label, null);
  assert.equal(knob.take(cc(64)), 64 / 127);
  assert.equal(knob.take(cc(10, 71)), null);
  assert.equal(knob.take(cc(0)), 0);
  assert.equal(knob.label, 'control 70, channel 1');
  knob.forget();
  assert.equal(knob.label, null);
  assert.equal(knob.take(cc(127 - 7, 71)), 120 / 127);
});

test('a knob that sends steps is found out, and one at the end of its range is not mistaken for it', () => {
  const relative = createKnob({ level: 0.5 });
  assert.equal(relative.take(cc(1)), null);
  assert.ok(Math.abs(relative.take(cc(1)) - (0.5 + 2 / 127)) < 1e-9);
  assert.ok(Math.abs(relative.take(cc(127)) - (0.5 + 1 / 127)) < 1e-9);
  assert.equal(relative.sendsSteps, true);
  for (let i = 0; i < 300; i += 1) relative.take(cc(1));
  assert.equal(relative.take(cc(1)), 1);

  const absolute = createKnob();
  assert.equal(absolute.take(cc(127)), null);
  assert.equal(absolute.take(cc(126)), 126 / 127);
  for (const value of [90, 40, 3, 1, 1, 0, 1, 2, 127, 127]) assert.equal(absolute.take(cc(value)), value / 127);
  assert.equal(absolute.sendsSteps, false);

  const chosen = createKnob({ level: 0.5 });
  chosen.setMode('steps');
  assert.ok(chosen.take(cc(3)) > 0.5);
  chosen.setMode('position');
  assert.equal(chosen.take(cc(3)), 3 / 127);
});

test('a recording starts after the count, ends by itself, and keeps the level from before', () => {
  const take = takeOf();
  assert.deepEqual(take.at(1000), { phase: 'count-in', beat: -4 });
  take.add(0.2, 1500);
  assert.equal(take.moved, false);
  assert.deepEqual(take.at(3500), { phase: 'recording', beat: 1 });
  assert.equal(take.at(7000).phase, 'done');
  take.add(0.9, 7100);
  assert.deepEqual(take.finish(), [{ t: 0, v: 0.2, join: 'line' }, { t: 8, v: 0.2, join: 'line' }]);
});

test('a recording can start at the first move', () => {
  const take = takeOf({ onMove: true });
  assert.equal(take.at(90000).phase, 'waiting');
  take.add(0.6, 100000);
  take.add(0.62, 100500);
  assert.deepEqual(take.at(100500), { phase: 'recording', beat: 1 });
  assert.ok(Math.abs(valueAt(take.finish(), 1) - 0.62) <= RECORD_TOLERANCE);
});

test('a smooth move leaves few points and no steps', () => {
  const moves = {
    sweep: (t) => t / 8,
    slow: (t) => 0.4 + t / 200,
    wave: (t) => 0.5 - 0.4 * Math.cos((t / 8) * 4 * Math.PI),
  };
  for (const [name, move] of Object.entries(moves)) {
    const take = takeOf({ level: move(0) });
    record(take, move, { from: 3000, to: 7000 });
    const points = take.finish();
    assert.deepEqual(validate(points, 8), [], name);
    assert.ok(points.length <= 16, `${name}: ${points.length} points`);
    assert.ok(points.every((p) => p.join !== 'hold'), name);
    for (let t = 0; t < 7.9; t += 0.01) {
      const miss = Math.abs(valueAt(points, t) - move(t));
      assert.ok(miss < RECORD_TOLERANCE + 1 / 127, `${name} at ${t}: ${miss}`);
    }
  }
});

test('a jump after a pause stays a jump, and the level before it holds', () => {
  const take = takeOf({ level: 0.25 });
  take.add(0.75, 5000);
  take.add(0.7, 6500);
  const points = take.finish();
  assert.deepEqual(validate(points, 8), []);
  assert.deepEqual([valueAt(points, 3.9), valueBefore(points, 4), valueAt(points, 4)].map((v) => Math.round(v * 100) / 100), [0.25, 0.25, 0.75]);
  // A smaller change after a pause does not turn into a slope over the whole pause.
  assert.ok(Math.abs(valueAt(points, 6.8) - 0.75) < 0.012);
});

test('two values at one time, and a move at the very start, leave valid points', () => {
  const points = recordedLine([{ t: 0, v: 0.3 }, { t: 1, v: 0.4 }, { t: 1, v: 0.5 }], { first: 0.1, beats: 4, beatsPerSecond: 2 });
  assert.deepEqual(validate(points, 4), []);
  assert.equal(points[0].v, 0.3);
});

test('a long and busy recording is finished quickly', () => {
  const take = takeOf({ beats: 128, level: 0.5 });
  record(take, (t) => 0.5 + 0.3 * Math.sin(t * 1.3) + 0.15 * Math.sin(t * 3.1), { from: 3000, to: 67000 });
  const start = performance.now();
  const points = take.finish();
  assert.ok(performance.now() - start < 3000);
  assert.ok(points.length < 300, `${points.length} points`);
});

test('missing support, a refusal and controllers that come and go are said in words', async () => {
  const run = async (browser) => {
    const said = [];
    const heard = [];
    const stop = listenToMidi(browser, { onMessage: (event) => heard.push(event), onChange: (state) => said.push(state) });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    return { said, heard, stop };
  };
  assert.match((await run({})).said.at(-1).text, /Chrome/);
  const refused = await run({ requestMIDIAccess: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } });
  assert.match(refused.said.at(-1).text, /allow MIDI devices/);

  let asked = null;
  const access = { inputs: new Map() };
  const found = await run({ requestMIDIAccess: async (options) => { asked = options; return access; } });
  assert.deepEqual(asked, { sysex: false });
  assert.match(found.said.at(-1).text, /No MIDI controller/);
  const input = { name: 'MPK mini', state: 'connected' };
  access.inputs.set('1', input);
  access.onstatechange();
  assert.deepEqual([found.said.at(-1).ready, /MPK mini/.test(found.said.at(-1).text)], [true, true]);
  input.onmidimessage({ data: [0xb0, 70, 1] });
  assert.equal(found.heard.length, 1);
  found.stop();
  assert.equal(input.onmidimessage, null);
});
