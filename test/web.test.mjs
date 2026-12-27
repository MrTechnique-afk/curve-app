import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  formatValue, hitTest, isLocked, lockText, matches, positionText, rangeText, readBars, readReport, setLock, snapTime, snapValue,
} from '../web/format.mjs';
import { createStore, wantsDemo } from '../web/transport.mjs';
import { valueAt } from '../engine/curve.mjs';

const four = { num: 4, den: 4 };
const target = (more) => ({ key: 't0/d0/p1', trackName: 'Bass', deviceName: 'Filter', paramName: 'Frequency', min: 0, max: 1, quantized: false, valueItems: null, ...more });

test('values are shown as Live shows them where that is known', () => {
  assert.equal(formatValue(target(), 0.42), '42%');
  assert.equal(formatValue(target({ key: 't0/volume' }), 0.85), '0.0 dB');
  assert.equal(formatValue(target({ key: 't0/volume' }), 0), '−inf dB');
  assert.equal(formatValue(target({ key: 't0/send1' }), 1), '0.0 dB');
  assert.equal(formatValue(target({ key: 't0/pan', min: -1 }), 0.5), 'C');
  assert.equal(formatValue(target({ key: 't0/pan', min: -1 }), 0), '50L');
  assert.equal(formatValue(target({ max: 127 }), 1), '127');
  const type = target({ quantized: true, max: 2, valueItems: ['Low', 'Band', 'High'] });
  assert.equal(formatValue(type, 0.5), 'Band');
  assert.equal(snapValue(type, 0.6), 0.5);
});

test('times snap to the grid and to the end of the lane', () => {
  assert.equal(snapTime(1.1, 0.25, 16), 1);
  assert.equal(snapTime(1.1, 0, 16), 1.1);
  assert.equal(snapTime(9.9, 4, 10), 10);
  assert.equal(positionText(9.5, four), '3|2.5');
  assert.equal(positionText(3.999, four), '2|1');
});

test('a point is hit before the line, and the line before the range limit', () => {
  const points = [{ t: 0, v: 0, join: 'line' }, { t: 8, v: 1, join: 'line' }, { t: 16, v: 1, join: 'line' }];
  const view = { width: 160, height: 100, lengthBeats: 16, lo: 0, hi: 1, reach: 6, valueAt };
  assert.deepEqual(hitTest(points, 81, 2, view), { kind: 'point', index: 1 });
  assert.deepEqual(hitTest(points, 40, 50, view), { kind: 'segment', index: 1 });
  assert.deepEqual(hitTest(points, 120, 1, view), { kind: 'segment', index: 2 });
  assert.deepEqual(hitTest(points, 40, 99, view), { kind: 'limit', which: 'lo' });
  assert.equal(hitTest(points, 20, 30, view), null);
});

test('locking bars merges ranges, and unlocking can split one', () => {
  const locked = setLock(setLock([], 0, 4, true), 4, 16, true);
  assert.deepEqual(locked, [{ start: 0, end: 16 }]);
  const split = setLock(locked, 4, 8, false);
  assert.deepEqual(split, [{ start: 0, end: 4 }, { start: 8, end: 16 }]);
  assert.equal(isLocked(split, 4, 8), false);
  assert.equal(lockText(split, four), 'Bars 1, 3 to 4 locked');
});

test('a lane written to only some of its clips is not reported as written', () => {
  const lane = (id, on = true) => ({ id, on, target: target() });
  const session = { lanes: [lane('a'), lane('b'), lane('c'), lane('d', false), lane('e')] };
  const report = { writes: [
    { laneIds: ['a', 'b'], where: 'one', ok: true, message: '' },
    { laneIds: ['b'], where: 'two', ok: false, message: 'No answer' },
  ] };
  const result = readReport(session, { blocked: [{ laneId: 'c', reason: 'Frozen' }] }, report);
  assert.deepEqual(result.written.map((w) => w.lane.id), ['a']);
  assert.deepEqual(result.failed.map((f) => [f.lane.id, f.partly]), [['b', true], ['c', false], ['e', false]]);
  assert.deepEqual(result.skipped.map((s) => s.lane.id), ['d']);
});

test('search needs every word', () => {
  assert.equal(matches('Bass › Auto Filter › Frequency', 'freq bass'), true);
  assert.equal(matches('Bass › Auto Filter › Frequency', 'freq pad'), false);
});

test('the demo is chosen by address', () => {
  assert.equal(wantsDemo({ protocol: 'http:', search: '?demo' }), true);
  assert.equal(wantsDemo({ protocol: 'http:', search: '' }), false);
});

test('saved data that could not be read is never replaced', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return { ok: true }; };
  try {
    const store = createStore({ initial: null, remote: true, unreadable: true });
    let problem = null;
    store.whenSaved((text) => { problem = text; });
    store.set({ session: {} });
    await store.flush();
    assert.equal(calls, 0);
    assert.match(problem, /could not be read/);
  } finally { globalThis.fetch = realFetch; }
});

test('saving goes on after an answer is lost and the server then stops for a while', async () => {
  const realFetch = globalThis.fetch;
  let mode = 'answer lost';
  let file = '{}';
  const etag = () => `"${file}"`;
  const answer = (status, body) => ({ ok: status < 300, status, json: async () => JSON.parse(body), headers: new Map([['etag', etag()]]) });
  globalThis.fetch = async (_, { method = 'GET', headers, body }) => {
    if (mode === 'stopped') throw new TypeError('refused');
    if (method === 'GET') return answer(200, file);
    if (headers['if-match'] !== etag()) return answer(412, '{}');
    file = body;
    if (mode === 'answer lost') throw new TypeError('reset');
    return answer(200, '{}');
  };
  try {
    const store = createStore({ initial: {}, remote: true, revision: '"{}"' });
    for (const [n, next] of [[1, 'answer lost'], [2, 'stopped'], [3, 'works']]) {
      mode = next;
      store.set({ n });
      assert.equal(await store.flush(), n === 3);
    }
    assert.equal(file, '{"n":3}');
    file = '{"other":"page"}';
    store.set({ n: 4 });
    assert.equal(await store.flush(), false);
    assert.equal(file, '{"other":"page"}', 'the work of another page was replaced');
  } finally { globalThis.fetch = realFetch; }
});

test('the page never inserts HTML from text and loads nothing from other sites', () => {
  const folder = new URL('../web/', import.meta.url);
  for (const file of readdirSync(folder)) {
    const text = readFileSync(new URL(file, folder), 'utf8');
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, file);
    assert.doesNotMatch(text.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\//, file);
  }
});

test('typed bars become stretches of beats, and anything else is refused', () => {
  assert.deepEqual(readBars('9-12', four, 64), [{ start: 32, end: 48 }]);
  assert.deepEqual(readBars(' 1, 5 to 6 ', four, 64), [{ start: 0, end: 4 }, { start: 16, end: 24 }]);
  assert.deepEqual(readBars('2', { num: 3, den: 4 }, 5), [{ start: 3, end: 5 }]);
  for (const bad of ['', '0', '12-9', '17', '9-17', 'nine', '1,,2']) assert.equal(readBars(bad, four, 64), null, bad);
});

test('an Arrangement range names the last bar that is inside it', () => {
  assert.equal(rangeText(32, 96, four), 'Bars 9 to 24');
  assert.equal(rangeText(0, 4, four), 'Bar 1');
  assert.equal(rangeText(2, 6, four), 'From 1|3 to 2|3');
});
