import assert from 'node:assert/strict';
import test from 'node:test';
import { splice, validate, valueAt } from '../engine/curve.mjs';
import { METHODS } from '../engine/generators.mjs';
import { lockRange, movePoint, addPoint, vary } from '../engine/lanes.mjs';
import { doesLoop, fitsClip, loopLength, repeatSession, setLoop, stretchLoop, updateLoops } from '../engine/loops.mjs';
import { rng } from '../engine/random.mjs';
import { addTarget, newSession, parse, replaceLane, resize, serialise } from '../engine/session.mjs';

const target = (more = {}) => ({ key: 'a', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d0', deviceName: 'Filter', paramName: 'Cutoff', paramIndex: 1, writeTarget: '5', min: 0, max: 1, quantized: false, valueItems: null, value: 0.5, ...more });
const start = (recipe, lengthBeats = 16, more = {}) => addTarget(newSession({ lengthBeats }), target(more), recipe);
const drawn = (points, lengthBeats = 16) => {
  const session = start({}, lengthBeats);
  const [lane] = session.lanes;
  return replaceLane(session, { ...lane, points, recipe: { ...lane.recipe, method: 'drawn' } });
};
const line = [{ t: 0, v: 0.2, join: 'line' }, { t: 4, v: 0.8, join: 'bend', bend: 0.4 }, { t: 12, v: 0.2, join: 'line' }, { t: 16, v: 0.9, join: 'line' }];
const looped = (beats = 6, points = line, lengthBeats = 16) => {
  const session = drawn(points, lengthBeats);
  return replaceLane(session, setLoop(session.lanes[0], beats, session));
};
/** What the page does with an edit. */
const edit = (session, change) => updateLoops(replaceLane(session, change(session.lanes[0])), session).lanes[0];

test('a drawn line repeats its first beats, and the last repeat is cut off', () => {
  const session = looped();
  const { points } = session.lanes[0];
  assert.deepEqual(validate(points, 16), []);
  for (let t = 0.1; t < 16; t += 0.3) assert.ok(Math.abs(valueAt(points, t) - valueAt(line, t % 6)) < 0.004, `at ${t}`);
  assert.ok(doesLoop(session.lanes[0], session));
  const off = setLoop(session.lanes[0], 0, session);
  assert.equal(off.points, points, 'the line changed when the loop was turned off');
});

test('an edit in any repeat changes all of them', () => {
  for (const at of [1, 7, 13]) {
    const session = looped();
    const lane = edit(session, (l) => ({ ...l, points: addPoint(l.points, { t: at, v: 0.95 }) }));
    for (const t of [1, 7, 13]) assert.ok(Math.abs(valueAt(lane.points, t) - 0.95) < 0.004, `edited at ${at}, read at ${t}`);
    assert.deepEqual(validate(lane.points, 16), []);
    assert.ok(doesLoop(lane, session));
  }
});

test('locked bars keep their line', () => {
  let session = looped(4);
  session = replaceLane(session, lockRange(session.lanes[0], 8, 12, session));
  const lane = edit(session, (l) => ({ ...l, points: addPoint(l.points, { t: 1, v: 0.05 }) }));
  for (const t of [1, 5, 13]) assert.ok(Math.abs(valueAt(lane.points, t) - 0.05) < 0.004);
  assert.ok(Math.abs(valueAt(lane.points, 9) - valueAt(session.lanes[0].points, 9)) < 1e-9);
});

test('a smooth place where the loop starts again stays smooth when it is moved', () => {
  const session = looped(4, [{ t: 0, v: 0.5, join: 'line' }, { t: 2, v: 0.9, join: 'line' }, { t: 4, v: 0.5, join: 'line' }, { t: 16, v: 0, join: 'line' }]);
  const { points } = session.lanes[0];
  const index = points.findIndex((p) => p.t === 8);
  const lane = edit(session, (l) => ({ ...l, points: movePoint(l.points, index, { t: 8, v: 0.1 }) }));
  assert.ok(lane.points.every((p) => p.join !== 'hold'), JSON.stringify(lane.points));
  for (const t of [0, 4, 8, 12]) assert.equal(valueAt(lane.points, t), 0.1);
});

test('a lane whose repeats differ already is not changed by the loop setting', () => {
  const session = drawn(line);
  const old = replaceLane(session, { ...session.lanes[0], recipe: { ...session.lanes[0].recipe, repeatBeats: 4 } });
  const points = addPoint(line, { t: 1, v: 0.95 });
  assert.equal(edit(old, (l) => ({ ...l, points })).points, points);
});

test('a longer session goes on with the loop, and a shorter one cuts it', () => {
  const session = looped(6);
  const longer = resize(session, 40).lanes[0];
  for (let t = 0.1; t < 40; t += 0.7) assert.ok(Math.abs(valueAt(longer.points, t) - valueAt(line, t % 6)) < 0.004, `at ${t}`);
  assert.deepEqual(validate(resize(session, 8).lanes[0].points, 8), []);
});

test('half and double speed change the length of the loop', () => {
  const session = looped(6);
  const fast = stretchLoop(session.lanes[0], 0.5, session);
  assert.equal(loopLength(fast, 16), 3);
  for (let t = 0.1; t < 16; t += 0.3) assert.ok(Math.abs(valueAt(fast.points, t) - valueAt(line, (t % 3) * 2)) < 0.006, `at ${t}`);
  const back = stretchLoop(fast, 2, session);
  for (let t = 0.1; t < 16; t += 0.3) assert.ok(Math.abs(valueAt(back.points, t) - valueAt(session.lanes[0].points, t)) < 0.01, `at ${t}`);
  assert.equal(stretchLoop(start({}).lanes[0], 2, session), null);
});

test('a lane with too many points is left alone', () => {
  const busy = Array.from({ length: 201 }, (_, i) => ({ t: i / 100, v: (i * 7) % 10 / 10, join: 'line' }));
  const session = drawn([...busy, { t: 64, v: 0, join: 'line' }], 64);
  assert.equal(setLoop(session.lanes[0], 2, session), null);
});

test('random loops of every method, edited and varied, stay valid and keep repeating', () => {
  const random = rng(5);
  for (let round = 0; round < 400; round += 1) {
    const { id } = random.pick(METHODS);
    const lengthBeats = random.pick([4, 7, 16, 32]);
    const beats = random.pick([0.5, 1, 1.5, 3, 5, 6, 12]);
    const quantized = random.next() < 0.3;
    let session = start({ method: id === 'drawn' ? 'arcs' : id, seed: round }, lengthBeats, quantized ? { quantized, max: 4 } : {});
    if (random.next() < 0.5) session = replaceLane(session, { ...session.lanes[0], recipe: { ...session.lanes[0].recipe, method: 'drawn' } });
    const lane = setLoop(session.lanes[0], beats, session);
    if (!lane) continue;
    session = replaceLane(session, lane);
    assert.deepEqual(validate(lane.points, lengthBeats), [], `${round} ${id}`);
    const loops = doesLoop(lane, session);
    if (lane.recipe.method === 'drawn' && beats < lengthBeats) assert.ok(loops, `${round} ${id} ${beats} of ${lengthBeats}`);
    const changed = edit(session, (l) => vary(l, session, { amount: 0.6, seed: round }));
    assert.deepEqual(validate(changed.points, lengthBeats), [], `${round} ${id} varied`);
    if (loops) assert.ok(doesLoop(changed, session), `${round} ${id} ${beats} of ${lengthBeats} after an edit`);
  }
});

test('a drawn line from 0.3.0 with a repeat that did nothing is opened as it is, with the repeat off', () => {
  const session = drawn(line);
  const [lane] = session.lanes;
  const old = replaceLane(session, { ...lane, recipe: { ...lane.recipe, repeatBeats: 4 } });
  const opened = parse(serialise(old));
  assert.deepEqual(opened.problems, []);
  assert.deepEqual(opened.session.lanes[0].points, line);
  assert.equal(opened.session.lanes[0].recipe.repeatBeats, 0);
  const now = looped(6);
  assert.deepEqual(parse(serialise(now)).session.lanes, now.lanes);
});

test('an edit beside locked bars does not copy the locked line into the other repeats', () => {
  // Every repeat is 8 beats. Beats 8 to 12 are locked with another line, and an edit comes after them.
  const flat = [{ t: 0, v: 0.5, join: 'line' }, { t: 32, v: 0.5, join: 'line' }];
  let session = looped(8, flat, 32);
  const points = splice(session.lanes[0].points, [{ t: 8, v: 0.9, join: 'line' }, { t: 12, v: 0.9, join: 'line' }], 8, 12);
  session = replaceLane(session, lockRange({ ...session.lanes[0], points }, 8, 12, session));
  assert.ok(doesLoop(session.lanes[0], session));
  const lane = edit(session, (l) => ({ ...l, points: addPoint(l.points, { t: 14, v: 0.1 }) }));
  for (const t of [6, 14, 22, 30]) assert.ok(Math.abs(valueAt(lane.points, t) - 0.1) < 0.004, `at ${t}`);
  assert.ok(Math.abs(valueAt(lane.points, 10) - 0.9) < 1e-9);
  for (const t of [2, 18, 26]) assert.ok(Math.abs(valueAt(lane.points, t) - 0.5) < 0.004, `the locked line is at ${t}`);
});

test('a repeat that a method cannot make as short as wanted is refused', () => {
  const session = start({ method: 'pulses', seed: 3 }, 64);
  assert.equal(setLoop(session.lanes[0], 0.5, session), null);
  const lane = setLoop(session.lanes[0], 2, session);
  assert.ok(doesLoop(lane, session));
});

test('an edit goes to every repeat also when the lane has many points', () => {
  const busy = Array.from({ length: 22 }, (_, i) => ({ t: (i * 4) / 21, v: (i * 7) % 10 / 10, join: 'line' }));
  const session = looped(4, [...busy, { t: 160, v: 0, join: 'line' }], 160);
  assert.ok(session.lanes[0].points.length > 700);
  const lane = edit(session, (l) => ({ ...l, points: movePoint(l.points, 5, { t: l.points[5].t, v: 0.03 }) }));
  assert.ok(doesLoop(lane, session));
  assert.ok(Math.abs(valueAt(lane.points, 80 + busy[5].t) - 0.03) < 0.004);
});

test('a session that is made longer by repeating plays the same, also for lines that were edited', () => {
  const short = resize(newSession(), 16);
  const target = (key) => ({ key, trackPath: 't0', devicePath: 't0/d0', trackName: 'Bass', deviceName: 'Filter', paramName: key, min: 0, max: 1, quantized: false, valueItems: null });
  let session = addTarget(addTarget(short, target('t0/d0/p1'), { method: 'shape', shape: 'ramp-up', cycles: 1 }), target('t0/d0/p2'), { seed: 5 });
  session = { ...session, lanes: session.lanes.map((l, i) => (i ? { ...l, points: l.points.map((p, k) => (k === 1 ? { ...p, v: 1 - p.v } : p)) } : l)) };
  const long = repeatSession(session, 32);
  long.lanes.forEach((lane, i) => {
    for (let t = 0.1; t < 32; t += 0.7) assert.ok(Math.abs(valueAt(lane.points, t) - valueAt(session.lanes[i].points, t % 16)) < 0.002, `${i} at ${t}`);
    assert.ok(fitsClip(lane, long, 16) && !fitsClip(lane, long, 24) && !fitsClip(lane, long, 8));
  });
  assert.ok(!fitsClip(session.lanes[0], session, 16));
});
