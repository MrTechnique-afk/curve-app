import assert from 'node:assert/strict';
import test from 'node:test';
import { validate, valueAt } from '../engine/curve.mjs';
import { CLEAN_TOLERANCE, cleanUp, loadLanes, movedLines, offsetIn } from '../engine/load.mjs';
import { updateFollowers } from '../engine/links.mjs';
import { lockRange, regenerate } from '../engine/lanes.mjs';
import { within } from '../web/edits.mjs';
import { addTarget, newSession, parse, replaceLane, resize, serialise, varyAll } from '../engine/session.mjs';

const target = (key, more = {}) => ({ key, trackPath: 't0', trackName: 'Bass', devicePath: 't0/d0', deviceName: 'Filter', paramName: key, paramIndex: 1, writeTarget: '5', min: 0, max: 1, quantized: false, valueItems: null, value: 0.5, ...more });
const ramp = [{ t: 0, v: 0.2, join: 'line' }, { t: 4, v: 0.6, join: 'bend', bend: 0.5 }];
const long = [{ t: 0, v: 0.2, join: 'line' }, { t: 16, v: 0.8, join: 'line' }];
const clip = { lengthBeats: 4, lanes: [{ target: target('a'), points: ramp }] };

test('an empty session takes the length of the clip and its exact points', () => {
  const { session, laneIds, locked } = loadLanes(newSession({ lengthBeats: 64 }), clip);
  assert.equal(session.lengthBeats, 4);
  assert.deepEqual(session.lanes[0].points, ramp);
  assert.deepEqual([laneIds, locked], [['lane-1'], []]);
  assert.equal(session.lanes[0].recipe.method, 'drawn');
  assert.deepEqual(parse(serialise(session)).session, session);
});

test('in a longer session the clip repeats, as it does in Live', () => {
  const { session } = loadLanes(addTarget(newSession({ lengthBeats: 10 }), target('other', { writeTarget: '6' })), clip);
  const { points } = session.lanes[1];
  assert.equal(session.lengthBeats, 10);
  assert.deepEqual(validate(points, 10), []);
  for (const t of [1, 3]) assert.ok(Math.abs(valueAt(points, t) - valueAt(points, t + 4)) < 1e-9);
  assert.equal(valueAt(points, 4), 0.2);
});

test('a lane for the same parameter gets the new points, and a locked one is left alone', () => {
  const empty = addTarget(newSession({ lengthBeats: 4 }), target('a'));
  const replaced = loadLanes(empty, clip).session;
  assert.equal(replaced.lanes.length, 1);
  assert.deepEqual(replaced.lanes[0].points, ramp);
  const locked = replaceLane(empty, lockRange(empty.lanes[0], 0, 1, empty));
  const kept = loadLanes(locked, clip);
  assert.equal(kept.session, locked);
  assert.deepEqual([kept.laneIds, kept.locked.map((one) => one.key)], [[], ['a']]);
});

test('variations of a loaded lane stay between its lowest and highest value', () => {
  const points = Array.from({ length: 9 }, (_, i) => ({ t: i * 2, v: i % 2 ? 0.7 : 0.3, join: 'line' }));
  const { session } = loadLanes(newSession(), { lengthBeats: 16, lanes: [{ target: target('a'), points }] });
  for (let seed = 0; seed < 50; seed += 1) {
    const varied = varyAll(session, { amount: 1, seed }).lanes[0].points;
    assert.notDeepEqual(varied, points);
    assert.ok(varied.every(({ v }) => v >= 0.3 && v <= 0.7));
  }
});

test('cleaning up a recorded move leaves few points and stays close', () => {
  const recorded = Array.from({ length: 641 }, (_, i) => ({ t: i / 40, v: 0.5 - 0.4 * Math.cos((i / 640) * 2 * Math.PI) + 0.002 * Math.sin(i * 7), join: 'line' }));
  const cleaned = cleanUp(recorded);
  assert.ok(cleaned.length <= 12, `${cleaned.length} points`);
  for (let t = 0; t <= 16; t += 0.01) assert.ok(Math.abs(valueAt(cleaned, t) - valueAt(recorded, t)) <= CLEAN_TOLERANCE + 1e-9);
});

test('a stepped parameter keeps whole steps', () => {
  const stepped = target('type', { quantized: true, max: 3 });
  const points = [{ t: 0, v: 0, join: 'line' }, { t: 2, v: 2 / 3, join: 'hold' }, { t: 4, v: 1, join: 'line' }];
  const { session } = loadLanes(newSession(), { lengthBeats: 4, lanes: [{ target: stepped, points }] });
  assert.deepEqual(validate(session.lanes[0].points, 4), []);
  assert.ok(session.lanes[0].points.every((p, i) => Number.isInteger(Math.round(p.v * 3 * 1e6) / 1e6) && (i === 0 || p.join === 'hold')));
});

test('a loaded line stays, also when the lane follows another one that is loaded with it', () => {
  const s = addTarget(addTarget(newSession({ lengthBeats: 4 }), target('a')), target('b', { writeTarget: '6' }));
  const linked = replaceLane(s, { ...s.lanes[1], follow: { laneId: s.lanes[0].id, opposite: true, amount: 1 } });
  const other = [{ t: 0, v: 0.9, join: 'line' }, { t: 4, v: 0.8, join: 'line' }];
  const { session } = loadLanes(linked, { lengthBeats: 4, lanes: [...clip.lanes, { target: target('b', { writeTarget: '6' }), points: other }] });
  assert.deepEqual(updateFollowers(session, linked).session.lanes[1].points, other);
});

test('repeats that need too many points are cleaned up, or left out, and never thinned to another line', () => {
  const wave = (n, noise) => Array.from({ length: n + 1 }, (_, i) => ({ t: (i * 4) / n, v: 0.5 + 0.4 * Math.sin((i / n) * 2 * Math.PI * (noise ? n / 2.7 : 1)), join: 'line' }));
  const session = addTarget(newSession({ lengthBeats: 256 }), target('other', { writeTarget: '6' }));
  const smooth = loadLanes(session, { lengthBeats: 4, lanes: [{ target: target('a'), points: wave(32, false) }] });
  assert.deepEqual([smooth.cleaned.length, smooth.tooLong.length, smooth.laneIds.length], [1, 0, 1]);
  const { points } = smooth.session.lanes.at(-1);
  for (let t = 0.05; t < 256; t += 1.37) assert.ok(Math.abs(valueAt(points, t) - valueAt(wave(32, false), t % 4)) < 0.015, `at ${t}`);
  const rough = loadLanes(session, { lengthBeats: 4, lanes: [{ target: target('a'), points: wave(32, true) }] });
  assert.deepEqual([rough.cleaned.length, rough.tooLong.length, rough.laneIds.length], [0, 1, 0]);
  assert.equal(rough.session, session);
});

test('bars of the Arrangement stay at their place in the lanes', () => {
  const place = { kind: 'arrangement', startBeat: 0 };
  assert.equal(offsetIn({ lengthBeats: 64, destination: place }, { startBeat: 16, lengthBeats: 48 }), 16);
  assert.equal(offsetIn({ lengthBeats: 32, destination: place }, { startBeat: 16, lengthBeats: 48 }), null);
  assert.equal(offsetIn({ lengthBeats: 64, destination: { kind: 'arrangement', startBeat: 32 } }, { startBeat: 16, lengthBeats: 8 }), null);
  assert.equal(offsetIn({ lengthBeats: 64, destination: { kind: 'session', scene: 0 } }, { startBeat: 16, lengthBeats: 8 }), null);

  const named = (n) => target(`p${n}`, { writeTarget: `${n}` });
  const before = addTarget({ ...newSession(), lengthBeats: 64, destination: place }, named(1));
  const points = [{ t: 0, v: 0.2, join: 'line' }, { t: 16, v: 0.8, join: 'line' }];
  const { session, incomplete } = loadLanes(before, { lengthBeats: 16, lanes: [1, 2].map((n) => ({ target: named(n), points })) }, { at: 16 });
  // Writing a new lane would replace bars in Live that were not loaded.
  assert.deepEqual(incomplete, [named(2)]);
  assert.equal(session.lanes.length, 1);
  const [lane] = session.lanes;
  assert.deepEqual(validate(lane.points, 64), []);
  assert.ok(Math.abs(valueAt(lane.points, 24) - 0.5) < 1e-6);
  for (const t of [3.3, 15, 40.1, 60]) assert.ok(Math.abs(valueAt(lane.points, t) - valueAt(before.lanes[0].points, t)) < 1e-2, `outside at ${t}`);

  const all = loadLanes(before, { lengthBeats: 64, lanes: [{ target: named(2), points: [points[0], { t: 64, v: 0.8, join: 'line' }] }] }, { at: 0 });
  assert.deepEqual([all.incomplete, all.session.lanes.length], [[], 2]);
});

test('a session knows which loaded lines would go to other bars, also after it was saved', () => {
  const place = (startBeat) => ({ kind: 'arrangement', startBeat });
  const empty = { ...newSession({ lengthBeats: 16 }), destination: place(16) };
  const points = [{ t: 0, v: 0.2, join: 'line' }, { t: 16, v: 0.8, join: 'line' }];
  const { session } = loadLanes(empty, { lengthBeats: 16, lanes: [{ target: target('a'), points }] }, { startBeat: 16 });
  const moves = (s) => movedLines(s).map(({ from, to, repeats }) => [from, to, repeats]);
  assert.deepEqual(moves(session), []);
  const saved = parse(serialise({ ...session, destination: place(0) })).session;
  assert.deepEqual(moves(saved), [[16, 0, null]]);
  const longer = resize(session, 32);
  assert.deepEqual(moves(longer), [[16, 16, { start: 32, end: 48 }]]);
  // Bars that were drawn after that are not a repeat any more.
  const [lane] = longer.lanes;
  const own = replaceLane(longer, { ...lane, points: [...points, { t: 32, v: 0.8, join: 'line' }] });
  assert.deepEqual(moves(own), []);
  assert.deepEqual(moves({ ...saved, destination: { kind: 'session', scene: 0 } }), []);
  assert.deepEqual(moves(replaceLane(saved, { ...saved.lanes[0], target: target('b', { writeTarget: '6' }) })), []);
  assert.equal(loadLanes(session, { lengthBeats: 16, lanes: [{ target: target('a'), points }] }).session.lanes[0].loaded.startBeat, null, 'loaded again, from a Session clip');
  assert.equal('loaded' in parse({ ...saved, lanes: [{ ...saved.lanes[0], loaded: { key: 'a', startBeat: 'x' } }] }).session.lanes[0], false);
});

test('bars that were loaded are still known after another method made some of the others', () => {
  const place = (startBeat) => ({ kind: 'arrangement', startBeat });
  const loaded = loadLanes(newSession(), { lengthBeats: 16, lanes: [{ target: target('a'), points: long }] }, { startBeat: 16 }).session;
  const [lane] = loaded.lanes;
  const partly = within(lane, loaded, { start: 12, end: 16 }, (l) => regenerate({ ...l, recipe: { ...l.recipe, method: 'steps', seed: 3 } }, loaded));
  const whole = regenerate({ ...lane, recipe: { ...lane.recipe, method: 'steps', seed: 3 } }, loaded);
  const moved = (l) => movedLines({ ...loaded, lanes: [l], destination: place(0) }).length;
  assert.deepEqual([moved(lane), moved(partly), moved(whole)], [1, 1, 0]);
  const read = parse(serialise({ ...loaded, lanes: [partly], destination: place(0) })).session;
  assert.equal(movedLines(read).length, 1, 'also after the session was saved');
  assert.equal(movedLines({ ...loaded, lanes: [partly], destination: place(16) }).length, 0);
});

test('a line from a Session clip has no bars in the Arrangement, so it is always named there', () => {
  const { session } = loadLanes(newSession(), { lengthBeats: 16, lanes: [{ target: target('a'), points: long }] }, { clipName: 'Consolidated' });
  assert.deepEqual(movedLines({ ...session, destination: { kind: 'session', scene: 0 } }), []);
  const [{ from, to, lane }] = movedLines({ ...session, destination: { kind: 'arrangement', startBeat: 0 } });
  assert.deepEqual([from, to, lane.loaded.clipName], [null, 0, 'Consolidated']);
});
