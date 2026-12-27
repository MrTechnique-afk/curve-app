import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, valueAt } from '../engine/curve.mjs';
import { METHODS } from '../engine/generators.mjs';
import { rng } from '../engine/random.mjs';
import { lockRange, reroll, setPoints, vary } from '../engine/lanes.mjs';
import {
  addTarget, newSession, parse, rematch, rematchCandidates, removeLane, replaceLane, rerollAll, resize, retarget, serialise, varyAll,
  sameParameter,
} from '../engine/session.mjs';

const target = (over = {}) => ({
  key: 't0/d1/p5', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d1', deviceName: 'Auto Filter', paramName: 'Frequency',
  paramIndex: 5, writeTarget: '472', min: 20, max: 135, quantized: false, valueItems: null, value: 60, ...over,
});
const type = (over = {}) => target({ key: 't0/d1/p6', paramName: 'Type', paramIndex: 6, writeTarget: '473', min: 0, max: 2, quantized: true, valueItems: ['Low', 'High', 'Band'], value: 0, ...over });
const volume = (over = {}) => target({ key: 't0/volume', devicePath: null, deviceName: null, paramName: 'Volume', paramIndex: null, writeTarget: 'volume', min: 0, max: 1, value: 0.8, ...over });

const demo = (length = 32) => [target(), type(), volume()].reduce((s, t) => addTarget(s, t), newSession({ lengthBeats: length }));

test('adding, removing and replacing lanes', () => {
  const s = demo();
  assert.equal(s.lanes.length, 3);
  assert.equal(addTarget(s, target()), s);
  assert.equal(removeLane(s, s.lanes[0].id).lanes.length, 2);
  assert.equal(replaceLane(s, { ...s.lanes[1], on: false }).lanes[1].on, false);
  assert.equal(s.lanes[1].on, true);
});

test('rerollAll changes only lanes that are on and unlocked, and repeats with the same seed', () => {
  const s = demo();
  s.lanes[0] = { ...s.lanes[0], on: false };
  s.lanes[2] = { ...s.lanes[2], locked: true };
  const after = rerollAll(s, 42);
  assert.equal(after.lanes[0], s.lanes[0]);
  assert.equal(after.lanes[2], s.lanes[2]);
  assert.notEqual(after.lanes[1].recipe.seed, s.lanes[1].recipe.seed);
  assert.deepEqual(rerollAll(s, 42), after);
  const others = varyAll(demo(), { amount: 0.5, seed: 1 });
  assert.notDeepEqual(others.lanes[0].points, others.lanes[2].points);
  assert.deepEqual(varyAll(s, { amount: 0.5, seed: 1 }).lanes[0], s.lanes[0]);
});

test('resize keeps what was there', () => {
  for (const { id: method, fillsLength } of METHODS) {
    for (const t of [target(), type()]) {
      const s = addTarget(newSession({ lengthBeats: 32 }), t, { method: method === 'drawn' ? 'arcs' : method, seed: 4 });
      if (method === 'drawn') s.lanes[0] = setPoints(s.lanes[0], s.lanes[0].points);
      const [long, short] = [resize(s, 50), resize(s, 10.5)];
      assert.deepEqual(validate(long.lanes[0].points, 50), []);
      assert.deepEqual(validate(short.lanes[0].points, 10.5), []);
      for (let x = 0.03; x < 31.9; x += 0.21) {
        const v = valueAt(s.lanes[0].points, x);
        if (!fillsLength) assert.ok(Math.abs(valueAt(long.lanes[0].points, x) - v) < 1e-6, `${method} ${x}`);
        if (x < 10.4) assert.ok(Math.abs(valueAt(short.lanes[0].points, x) - v) < 0.0021);
      }
      if (method === 'drawn') assert.ok(Math.abs(valueAt(long.lanes[0].points, 33.3) - valueAt(s.lanes[0].points, 1.3)) < 1e-6);
    }
  }
  const s = demo();
  assert.equal(resize(s, 'x'), s);
  const locked = { ...s, lanes: s.lanes.map((l) => lockRange(l, 8, 20, s)) };
  assert.deepEqual(resize(locked, 12).lanes[0].lockedRanges, [{ start: 8, end: 12 }]);
});

test('a build-up covers the new length when resized', () => {
  const s = addTarget(newSession({ lengthBeats: 16 }), target(), { method: 'shape', shape: 'ramp-up', cycles: 1 });
  const { points } = resize(s, 32).lanes[0];
  assert.ok(valueAt(points, 16) < 0.6 && valueAt(points, 31.9) > 0.95);
});

test('saving and loading gives the same session', () => {
  for (let seed = 0; seed < 40; seed++) {
    let s = rerollAll(demo(rng(seed).pick([7, 16, 33.5, 64])), seed);
    s = varyAll(s, { amount: 0.5, seed });
    s.lanes[0] = reroll(lockRange(s.lanes[0], 2, 5.3, s), s, seed + 1);
    s.lanes[2] = vary({ ...s.lanes[2], locked: true, on: false }, s);
    s.destination = seed % 2 ? { kind: 'arrangement', startBeat: 12 } : { kind: 'session', scene: 3 };
    assert.deepEqual(parse(serialise(s)), { session: s, problems: [] });
  }
});

test('files that are not sessions give a message and no session', () => {
  for (const bad of ['', '{', 'null', '[]', '3', '{}', '{"version":2,"lanes":[]}', '{"version":1}', undefined, null]) {
    const { session, problems } = parse(bad);
    assert.equal(session, null);
    assert.equal(problems.length, 1);
  }
});

test('loading drops damaged lanes, limits values, and ignores unknown or dangerous keys', () => {
  const raw = JSON.parse(serialise(demo()));
  const good = raw.lanes[0];
  const change = (fn) => { const lane = structuredClone(good); fn(lane); return lane; };
  raw.lanes = [
    change((l) => { l.recipe.density = 900; l.recipe.lo = 0.9; l.recipe.hi = 0.1; l.recipe.extra = 1; l.points[1].v = 1.5; l.lockedRanges = [{ start: -4, end: 3 }, 'x', { start: 'a', end: 4 }]; }),
    change((l) => { l.points[0].t = 'zero'; }),
    change((l) => { l.points = Array.from({ length: 1001 }, (_, i) => ({ t: i / 1000, v: 0, join: 'line' })); }),
    change((l) => { l.recipe.method = '__proto__'; }),
    change((l) => { l.target.min = 5; l.target.max = 5; }),
    change((l) => { l.target.key = '<img src=x>'; }),
    change((l) => { delete l.target; }),
    change((l) => { l.points.reverse(); }),
    null, 'lane', [],
    change((l) => { l.id = '__proto__'; l.target.writeTarget = '1: 1|1 0\nvolume'; l.target.trackName = 'A\nB'; }),
    change((l) => { l.id = 'constructor'; }),
    change(() => {}),
  ];
  const json = JSON.stringify(raw).replace('{', '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},')
    .replace('"recipe":{', '"recipe":{"__proto__":{"polluted":1,"seed":7},');
  const { session, problems } = parse(json);
  assert.equal(session.lanes.length, 4);
  assert.equal(problems.length, 10);
  assert.match(problems[0], /^Lane 2 was left out: /);
  const [first, second] = session.lanes;
  assert.deepEqual([first.recipe.density, first.recipe.lo, first.recipe.hi, first.points[1].v], [1, 0.1, 0.9, 1]);
  assert.equal('extra' in first.recipe, false);
  assert.deepEqual(first.lockedRanges, [{ start: 0, end: 3 }]);
  assert.equal(second.target.writeTarget, null);
  assert.equal(second.target.trackName, 'A B');
  assert.equal(new Set(session.lanes.map((l) => l.id)).size, 4);
  assert.equal({}.polluted, undefined);
  for (const o of [session, first, first.recipe]) {
    assert.equal(o.polluted, undefined);
    assert.equal(Object.getPrototypeOf(o), Object.prototype);
  }
});

test('randomly damaged files never throw, and whatever loads is usable', () => {
  const text = serialise(demo());
  const junk = [null, -1, 1e308, '', '__proto__', [], {}, true];
  for (let seed = 0; seed < 1500; seed++) {
    const random = rng(seed);
    const root = JSON.parse(text);
    for (let n = 0; n < 3; n++) {
      let node = root;
      for (let depth = random.int(0, 5); depth > 0; depth--) {
        const next = node[random.pick(Object.keys(node))];
        if (!next || typeof next !== 'object' || !Object.keys(next).length) break;
        node = next;
      }
      node[random.pick(Object.keys(node))] = random.pick(junk);
    }
    const { session, problems } = parse(JSON.stringify(root));
    if (!session) { assert.ok(problems.length); continue; }
    for (const lane of session.lanes) {
      assert.deepEqual(validate(lane.points, session.lengthBeats), [], `seed ${seed}`);
    }
    if (session.lengthBeats < 200) rerollAll(session, seed);
    assert.deepEqual(parse(serialise(session)).session, session);
  }
});

// --- rematch ---

test('rematch refreshes ids, range and value names, and keeps the points', () => {
  const s = demo();
  const { session, problems } = rematch(s, [
    target({ key: 't2/d0/p5', trackPath: 't2', devicePath: 't2/d0', writeTarget: '9001', min: 10, max: 140 }),
    type({ writeTarget: '9002', valueItems: ['Lowpass', 'Highpass', 'Bandpass'] }),
    volume({ key: 't2/volume', trackPath: 't2' }), volume({ key: 't0/d0/c1/volume', trackPath: 't0' }),
    volume({ key: 't3/volume', trackName: 'Pad' }),
  ]);
  assert.deepEqual(problems, []);
  const [a, b, c] = session.lanes;
  assert.deepEqual([a.target.writeTarget, a.target.min, a.target.max, a.target.trackPath], ['9001', 10, 140, 't2']);
  assert.equal(b.target.valueItems[0], 'Lowpass');
  assert.equal(c.target.key, 't2/volume');
  session.lanes.forEach((lane, i) => assert.equal(lane.points, s.lanes[i].points));
  assert.equal(s.lanes[0].target.writeTarget, '472');
});

test('rematch reports two matching devices and missing parameters instead of guessing', () => {
  const s = demo();
  const twin = target({ key: 't0/d3/p5', devicePath: 't0/d3', writeTarget: '88' });
  const { session, problems } = rematch(s, { targets: [target(), twin, volume()] });
  assert.deepEqual(problems.map((p) => p.reason), ['ambiguous', 'missing']);
  assert.equal(problems[0].candidates.length, 2);
  assert.match(problems[0].message, /matches 2 places/);
  assert.equal(session.lanes[0].target.writeTarget, null);
  assert.equal(session.lanes[1].target.writeTarget, null);
  assert.equal(session.lanes[0].points, s.lanes[0].points);
  assert.equal(retarget(session, session.lanes[0].id, twin).lanes[0].target.writeTarget, '88');
});

test('two parameters with one name in one device are told apart by position', () => {
  const s = addTarget(newSession(), target());
  const { session, problems } = rematch(s, [target({ writeTarget: '1' }), target({ key: 't0/d1/p9', paramIndex: 9, writeTarget: '2' })]);
  assert.deepEqual(problems, []);
  assert.equal(session.lanes[0].target.writeTarget, '1');
});

test('a stepped parameter with more values keeps its settings and is reported', () => {
  const s = addTarget(newSession(), type());
  const { session, problems } = rematch(s, [type({ max: 4, valueItems: ['a', 'b', 'c', 'd', 'e'] })]);
  assert.equal(problems[0].reason, 'changed');
  session.lanes[0].points.forEach((p, i) => assert.equal(Math.round(p.v * 4), Math.round(s.lanes[0].points[i].v * 2)));
});

test('rematchCandidates lists what to read from Live', () => {
  const tracks = [
    { path: 't0', name: 'Bass', devices: [{ path: 't0/d0', name: 'EQ Eight' }, { path: 't0/d1', name: 'Auto Filter' }] },
    { path: 't1', name: 'Pad', devices: [{ path: 't1/d0', name: 'Auto Filter' }] },
  ];
  assert.deepEqual(rematchCandidates(demo(), { tracks }), { devicePaths: ['t0/d1'], mixerTrackPaths: ['t0'] });
});

test('rematch does not trust a numbered track name after tracks move', () => {
  const target = { key: 't0/volume', trackPath: 't0', trackName: '1-MIDI', devicePath: null, deviceName: null, paramName: 'Volume', paramIndex: null, writeTarget: 'volume', min: 0, max: 1, quantized: false, valueItems: null, value: 0.5 };
  const added = addTarget(newSession(), target);
  const session = added.session ?? added;
  const same = rematch(session, [target]);
  assert.equal(same.problems.length, 0);
  const moved = rematch(session, [{ ...target, key: 't2/volume', trackPath: 't2' }]);
  assert.equal(moved.problems[0].reason, 'ambiguous');
  assert.equal(moved.session.lanes[0].target.writeTarget, null);
});

test('a saved session remembers which track a parameter was on', () => {
  const session = demo();
  const saved = { ...session, lanes: session.lanes.map((lane) => ({ ...lane, target: { ...lane.target, trackId: '10' } })) };
  assert.deepEqual(parse(serialise(saved)), { session: saved, problems: [] });
  const odd = { ...saved, lanes: saved.lanes.map((lane) => ({ ...lane, target: { ...lane.target, trackId: { toString: 'x' } } })) };
  assert.equal(parse(odd).session.lanes[0].target.trackId, undefined);
});

test('when one of two devices with the same name is gone, the lanes for both are not connected to the other', () => {
  const second = target({ key: 't0/d3/p5', devicePath: 't0/d3', writeTarget: '88' });
  const s = addTarget(addTarget(newSession(), target()), second);
  const { session, problems } = rematch(s, [target({ writeTarget: '472' })]);
  assert.deepEqual(problems.map((p) => p.reason), ['ambiguous', 'ambiguous']);
  assert.deepEqual(session.lanes.map((lane) => lane.target.writeTarget), [null, null]);
  // Two lanes that were for one parameter already stay connected, because nothing is unclear.
  const twice = { ...s, lanes: [s.lanes[0], { ...s.lanes[0], id: 'other', on: false }] };
  assert.deepEqual(rematch(twice, [target({ writeTarget: '9' })]).problems, []);
});

test('a lane does not move to another track that now has the name of its own track', () => {
  const s = addTarget(newSession(), volume({ trackId: '10' }));
  const tracks = [volume({ trackId: '10', trackName: 'Old bass' }), volume({ key: 't3/volume', trackPath: 't3', trackId: '13' })];
  const { session, problems } = rematch(s, tracks);
  assert.equal(problems[0].reason, 'ambiguous');
  assert.equal(problems[0].candidates.length, 2);
  assert.equal(session.lanes[0].target.writeTarget, null);
  const set = { tracks: tracks.map((t) => ({ path: t.trackPath, id: t.trackId, name: t.trackName, devices: [] })) };
  assert.deepEqual(rematchCandidates(s, set).mixerTrackPaths, ['t0', 't3']);
});

test('a lane with too many points is thinned out when it is opened, not lost', () => {
  const s = demo();
  const points = Array.from({ length: 1501 }, (_, i) => ({ t: (i * 32) / 1500, v: 0.5 + 0.4 * Math.sin(i / 10), join: 'line' }));
  const { session, problems } = parse(serialise(replaceLane(s, { ...s.lanes[0], points })));
  assert.deepEqual(problems, []);
  const opened = session.lanes[0].points;
  assert.ok(opened.length <= 1000);
  assert.deepEqual(validate(opened, 32), []);
  for (let t = 0; t < 32; t += 0.37) assert.ok(Math.abs(valueAt(opened, t) - valueAt(points, t)) < 0.03);
});

test('the same parameter is recognised after its position changed, and another one in its place is not', () => {
  assert.equal(sameParameter(target(), target({ key: 't4/d1/p5' })), true);
  assert.equal(sameParameter(target(), target({ writeTarget: '99' })), false);
  const pan = (over) => volume({ writeTarget: 'pan', trackId: '10', ...over });
  assert.equal(sameParameter(pan(), pan({ key: 't4/pan' })), true);
  assert.equal(sameParameter(pan(), pan({ trackId: '11' })), false);
  assert.equal(sameParameter(target({ writeTarget: null }), target({ writeTarget: '9' })), true);
});
