import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canFollow, stopFollowing, updateFollowers } from '../engine/links.mjs';
import { validate, valueAt } from '../engine/curve.mjs';
import { makeLane, reroll } from '../engine/lanes.mjs';
import { addTarget, newSession, parse, removeLane, resize, serialise } from '../engine/session.mjs';
import { createHistory } from '../engine/history.mjs';

const target = (n, more) => ({
  key: `t0/d0/p${n}`, trackPath: 't0', trackName: 'Bass', devicePath: 't0/d0', deviceName: 'Filter', paramName: `P${n}`, paramIndex: n,
  writeTarget: String(n), min: 0, max: 1, quantized: false, valueItems: null, value: 0.5, ...more,
});
const CURVED = { method: 'arcs', seed: 3, smooth: 1, density: 0.6, grid: 1 };
const start = (recipes = [CURVED, { lo: 0.2, hi: 0.6 }, {}], more = []) =>
  recipes.reduce((s, r, i) => addTarget(s, target(i, more[i]), { seed: i, ...r }), newSession({ lengthBeats: 16 }));
const patch = (s, i, change) => ({ ...s, lanes: s.lanes.map((l, n) => (n === i ? { ...l, ...change(l, s) } : l)) });
/** Links lane `i` to lane `to`, and works its line out. */
const link = (s, i, to, more = {}) =>
  updateFollowers(patch(s, i, () => ({ follow: { laneId: s.lanes[to].id, opposite: false, amount: 1, ...more } })), s).session;
const rerolled = (s, i, seed = 77) => patch(s, i, (l) => reroll(l, s, seed));
const near = (a, b, text) => assert.ok(Math.abs(a - b) < 0.006, `${text}: ${a} and ${b}`);
const times = Array.from({ length: 80 }, (_, i) => i * 0.2 + 0.05);

test('a follower gets the line of its source, scaled into its own range, with the bends', () => {
  const s = link(start(), 1, 0);
  const [source, follower] = s.lanes;
  assert.ok(source.points.some((p) => p.join === 'bend'));
  assert.deepEqual(follower.points.map((p) => [p.t, p.join, p.bend]), source.points.map((p) => [p.t, p.join, p.bend]));
  for (const t of times) near(valueAt(follower.points, t), 0.2 + valueAt(source.points, t) * 0.4, `at ${t}`);
  assert.deepEqual(validate(follower.points, 16), []);
});

test('opposite and amount work around the middle of the range', () => {
  const s = link(start(), 1, 0, { opposite: true, amount: 0.5 });
  const [source, follower] = s.lanes;
  for (const t of times) near(valueAt(follower.points, t), 0.4 - (valueAt(source.points, t) - 0.5) * 0.2, `at ${t}`);
  const flat = link(start(), 1, 0, { amount: 0 }).lanes[1];
  assert.ok(flat.points.every((p) => Math.abs(p.v - 0.4) < 1e-9));
  assert.deepEqual(validate(flat.points, 16), []);
});

test('a change to the source reaches followers of followers, whatever their order', () => {
  let s = link(start(), 1, 2);
  s = link(s, 2, 0);
  const { session: after, stopped } = updateFollowers(rerolled(s, 0), s);
  assert.deepEqual(stopped, []);
  assert.notDeepEqual(after.lanes[1].points, s.lanes[1].points);
  for (const t of times) near(valueAt(after.lanes[1].points, t), 0.2 + valueAt(after.lanes[0].points, t) * 0.4, `at ${t}`);
});

test('nothing changes when nothing happened, also when everything is worked out again', () => {
  const s = link(patch(start(), 1, () => ({ lockedRanges: [{ start: 3.3, end: 6.1 }] })), 1, 0);
  assert.equal(updateFollowers(s, s).session, s);
  const again = updateFollowers(s).session;
  assert.deepEqual(updateFollowers(again).session, again);
  assert.equal(updateFollowers(start()).stopped.length, 0);
});

test('stepped followers only get values that the range and the weights allow', () => {
  const stepped = { quantized: true, max: 4 };
  const recipe = { method: 'steps', grid: 0.5, lo: 0.25, hi: 1, weights: [1, 1, 0, 1, 1] };
  for (const more of [{}, { opposite: true }, { amount: 0.4 }, { amount: 0 }]) {
    const { points } = link(start([CURVED, recipe], [{}, stepped]), 1, 0, more).lanes[1];
    assert.deepEqual(validate(points, 16), []);
    assert.ok(points.every((p, i) => [0.25, 0.75, 1].includes(p.v) && (i === 0 || p.join === 'hold')), JSON.stringify(more));
  }
  assert.ok(link(start([CURVED, recipe], [{}, stepped]), 1, 0).lanes[1].points.length > 4);
});

test('a smooth lane can follow a stepped one', () => {
  const s = link(start([{ method: 'steps', grid: 1 }, {}], [{ quantized: true, max: 3 }]), 1, 0);
  assert.deepEqual(s.lanes[1].points, s.lanes[0].points);
});

test('locked lanes and locked bars stay, and are brought up to date when unlocked', () => {
  const linked = link(start(), 1, 0);
  const locked = patch(linked, 1, () => ({ locked: true }));
  const after = updateFollowers(rerolled(locked, 0), locked).session;
  assert.equal(after.lanes[1], locked.lanes[1]);
  const open = updateFollowers(patch(after, 1, () => ({ locked: false })), after).session;
  assert.deepEqual(open.lanes[1].points, updateFollowers(rerolled(linked, 0), linked).session.lanes[1].points);

  const held = patch(linked, 1, () => ({ lockedRanges: [{ start: 4, end: 8 }] }));
  const changed = updateFollowers(rerolled(held, 0), held).session.lanes[1];
  for (const t of times.filter((x) => x > 4 && x < 8)) near(valueAt(changed.points, t), valueAt(held.lanes[1].points, t), `locked at ${t}`);
  assert.ok(times.some((t) => (t < 4 || t > 8) && Math.abs(valueAt(changed.points, t) - valueAt(held.lanes[1].points, t)) > 0.05));
  assert.deepEqual(validate(changed.points, 16), []);
});

test('a lane cannot follow itself, a missing lane, or a lane that follows it', () => {
  const s = link(link(start(), 1, 0), 2, 1);
  const [a, b, c] = s.lanes.map((l) => l.id);
  assert.equal(canFollow(s.lanes, a, a), false);
  assert.equal(canFollow(s.lanes, a, c), false);
  assert.equal(canFollow(s.lanes, a, 'lane-99'), false);
  assert.equal(canFollow(s.lanes, c, a), true);
  assert.equal(canFollow(s.lanes, b, a), true);
});

test('a follower that is edited stops following and keeps the edit', () => {
  const s = link(start(), 1, 0);
  const edited = rerolled(s, 1);
  const { session: after, stopped } = updateFollowers(edited, s);
  assert.deepEqual(stopped, [s.lanes[1].id]);
  assert.equal(after.lanes[1].follow, undefined);
  assert.equal(after.lanes[1].points, edited.lanes[1].points);
});

test('a follower changed together with its source keeps following', () => {
  const s = link(start(), 1, 0);
  const { session: after, stopped } = updateFollowers(rerolled(rerolled(s, 0), 1, 5), s);
  assert.deepEqual(stopped, []);
  assert.deepEqual(after.lanes[1].points, updateFollowers(rerolled(s, 0), s).session.lanes[1].points);
});

test('a new range, a new length and turning a lane off do not end the link', () => {
  const s = link(start(), 1, 0);
  const ranged = updateFollowers(patch(s, 1, (l) => ({ recipe: { ...l.recipe, lo: 0.5, hi: 1 } })), s);
  assert.deepEqual(ranged.stopped, []);
  for (const t of times) near(valueAt(ranged.session.lanes[1].points, t), 0.5 + valueAt(s.lanes[0].points, t) * 0.5, `at ${t}`);
  for (const length of [8, 40]) {
    const { session: after, stopped } = updateFollowers(resize(s, length), s);
    assert.deepEqual(stopped, []);
    assert.deepEqual(validate(after.lanes[1].points, length), []);
    near(valueAt(after.lanes[1].points, length - 1), 0.2 + valueAt(after.lanes[0].points, length - 1) * 0.4, `length ${length}`);
  }
  assert.deepEqual(updateFollowers(patch(s, 1, () => ({ on: false })), s).stopped, []);
});

test('removing the source ends the link and keeps the line', () => {
  const s = link(start(), 1, 0);
  const { session: after, stopped } = updateFollowers(removeLane(s, s.lanes[0].id), s);
  assert.deepEqual(stopped, [s.lanes[1].id]);
  assert.deepEqual(after.lanes[0], stopFollowing(s.lanes[1]));
});

test('undo brings back the source and its followers in one step', () => {
  const s = link(start(), 1, 0);
  const history = createHistory(s);
  history.push(updateFollowers(rerolled(s, 0), s).session);
  assert.equal(history.undo(), s);
  assert.equal(updateFollowers(history.current, s).session, s);
});

test('the link is saved, and sessions without links load unchanged', () => {
  const plain = start();
  assert.deepEqual(parse(serialise(plain)), { session: plain, problems: [] });
  assert.ok(plain.lanes.every((l) => !('follow' in l)));
  const s = link(plain, 1, 0, { opposite: true, amount: 0.3 });
  assert.deepEqual(parse(serialise(s)), { session: s, problems: [] });
});

test('links to a missing lane, loops and damaged links are removed when a session is opened', () => {
  const s = link(start(), 1, 0);
  const missing = parse({ ...s, lanes: s.lanes.slice(1) });
  assert.equal(missing.session.lanes[0].follow, undefined);
  assert.deepEqual(missing.session.lanes[0].points, s.lanes[1].points);
  assert.match(missing.problems[0], /P1 no longer follows/);

  const loop = patch(s, 0, () => ({ follow: { laneId: s.lanes[1].id, opposite: false, amount: 1 } }));
  const opened = parse(serialise(loop)).session;
  assert.equal(opened.lanes.filter((l) => l.follow).length, 1);

  const wild = parse(serialise(patch(s, 1, () => ({ follow: { laneId: s.lanes[0].id, opposite: 'yes', amount: 9, more: 1 } })))).session;
  assert.deepEqual(wild.lanes[1].follow, { laneId: s.lanes[0].id, opposite: false, amount: 1 });
  for (const follow of ['x', 3, [], { laneId: 7 }, { laneId: '__proto__' }]) {
    assert.equal(parse(serialise(patch(s, 1, () => ({ follow })))).session.lanes[1].follow, undefined);
  }
});

test('a link never points to a lane that only got its id while the file was read', () => {
  const s = start([{}, {}]);
  const file = { ...s, lanes: [{ ...s.lanes[0], id: 'not usable!' }, { ...s.lanes[1], id: 'other', follow: { laneId: 'lane-1' } }] };
  const { session: opened } = parse(file);
  assert.equal(opened.lanes[0].id, 'lane-1');
  assert.equal(opened.lanes[1].follow, undefined);
});

test('makeLane does not add a link', () => assert.equal('follow' in makeLane(target(1), newSession()), false));
