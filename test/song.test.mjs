import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLink } from '../live/link.mjs';
import { splice, validate, valueAt, valueBefore } from '../engine/curve.mjs';
import { makeLane } from '../engine/lanes.mjs';
import { ROLES, partFromName, partsFromLocators, roleOf, songLine, suggestParts } from '../engine/song.mjs';
import { levelsOf, relevel, rememberedParts, rememberLines, rememberParts, startOf } from '../engine/song-memory.mjs';
import { newSession, parse, serialise } from '../engine/session.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { followSong } from '../web/edits.mjs';
import { fillLast } from '../web/song-parts.mjs';

const BAR = 4;
const PARTS = [{ type: 'verse', beats: 16 }, { type: 'build', beats: 16 }, { type: 'drop', beats: 32 }];
const target = (key, paramName, more = {}) => ({ key, paramName, trackName: 'Bass', deviceName: 'Filter', min: 0, max: 1, value: 0.5, quantized: false, ...more });
const session = { version: 1, lengthBeats: 64, meter: { num: 4, den: 4 }, tempo: 120, destination: { kind: 'arrangement', startBeat: 0 }, lanes: [] };
const options = { parts: PARTS, role: 'up', bar: BAR, seed: 1, keep: false };

test('names of locators give the kind of part', () => {
  const names = { 'Build 2': 'build', 'Pre-Chorus': 'build', Chorus: 'drop', 'DROP 1': 'drop', Breakdown: 'break', Intro: 'intro', Outro: 'outro', 'Verse A': 'verse', '17': 'verse' };
  for (const [name, type] of Object.entries(names)) assert.equal(partFromName(name), type, name);
});

test('controls get a role that suits them', () => {
  const roles = [['t0/d0/p1', 'Frequency', 'up'], ['t0/d0/p2', 'Resonance', 'build'], ['t0/volume', 'Volume', 'gap'], ['t0/pan', 'Pan', 'none'], ['t0/send0', 'Send A', 'build']];
  for (const [key, name, role] of roles) assert.equal(roleOf(target(key, name)), role, name);
  assert.equal(roleOf(target('t0/d0/p3', 'Type', { quantized: true })), 'none');
});

test('locators become parts that fill the range', () => {
  const locators = [{ name: 'Drop', beat: 64 }, { name: 'Build', beat: 32 }, { name: 'Outro', beat: 200 }];
  assert.deepEqual(partsFromLocators(locators, { startBeat: 0, lengthBeats: 96 }),
    [{ type: 'intro', beats: 32 }, { type: 'build', beats: 32, name: 'Build' }, { type: 'drop', beats: 32, name: 'Drop' }]);
  assert.deepEqual(partsFromLocators(locators, { startBeat: 48, lengthBeats: 32 }), [{ type: 'build', beats: 16, name: 'Build' }, { type: 'drop', beats: 16, name: 'Drop' }]);
  assert.deepEqual(partsFromLocators(locators, { startBeat: 100, lengthBeats: 32 }), []);
});

test('the suggested parts fill any length', () => {
  for (const beats of [1, 4, 12, 32, 60, 64, 128, 192, 512]) {
    const parts = suggestParts(beats, BAR);
    assert.equal(parts.reduce((sum, part) => sum + part.beats, 0), beats);
    assert.ok(parts.every((part) => part.beats > 0));
  }
});

test('every role gives a valid line for every length and seed', () => {
  for (const beats of [1, 12, 32, 192]) for (const { id } of ROLES.filter((role) => role.id !== 'none')) for (let seed = 0; seed < 12; seed++) {
    assert.deepEqual(validate(songLine(suggestParts(beats, BAR), id, { bar: BAR, seed }), beats), [], `${id} ${beats} ${seed}`);
  }
});

test('a build rises over its bars and cuts exactly at the drop', () => {
  for (let seed = 0; seed < 20; seed++) {
    const line = songLine(PARTS, 'build', { bar: BAR, seed });
    let previous = -1;
    for (let t = 16; t < 32; t += 0.25) { const v = valueAt(line, t); assert.ok(v >= previous - 1e-9); previous = v; }
    assert.ok(valueBefore(line, 32) > 0.99);
    assert.equal(valueAt(line, 32), 0);
  }
});

test('a volume dips only for the last beat before a drop', () => {
  const line = songLine(PARTS, 'gap', { bar: BAR });
  assert.deepEqual([30.9, 31, 31.9, 32, 63].map((t) => valueAt(line, t)), [1, 0, 0, 1, 1]);
});

test('lanes rise together, but not all as steeply', () => {
  const at = (lane) => valueAt(songLine(PARTS, 'up', { bar: BAR, seed: 1, lane }), 24);
  assert.notEqual(at('a'), at('b'));
});

test('a kept line goes as high as the part allows', () => {
  const line = [{ t: 0, v: 0.9, join: 'line' }, { t: 64, v: 0.9, join: 'line' }];
  const result = relevel(startOf(undefined, { points: line }, BAR).start, levelsOf('up', songLine(PARTS, 'up', { bar: BAR })), { lo: 0.1, hi: 0.9 });
  assert.ok(Math.abs(valueAt(result, 32) - (0.1 + 0.8 * 0.75)) < 0.02);
  assert.ok(valueBefore(result, 32) > 0.88);
  assert.ok(Math.abs(valueAt(result, 0) - (0.1 + 0.8 * 0.45)) < 0.02);
});

test('locked bars, bars outside the range and the volume in Live stay', () => {
  const lane = { ...makeLane(target('t0/d0/p1', 'Frequency'), session), lockedRanges: [{ start: 8, end: 12 }] };
  const locked = followSong(lane, session, null, options);
  for (let t = 8; t < 12; t += 0.5) assert.ok(Math.abs(valueAt(locked.points, t) - valueAt(lane.points, t)) < 1e-3);
  const some = followSong({ ...lane, lockedRanges: [] }, session, { start: 32, end: 64 }, { ...options, parts: [{ type: 'build', beats: 32 }] });
  for (let t = 0; t < 32; t += 0.5) assert.ok(Math.abs(valueAt(some.points, t) - valueAt(lane.points, t)) < 1e-3);
  const volume = makeLane(target('t0/volume', 'Volume', { value: 0.7 }), session);
  assert.equal(Math.max(...followSong(volume, session, null, { ...options, role: 'gap' }).points.map((p) => p.v)), 0.7);
  assert.equal(followSong(lane, session, null, { ...options, role: 'none' }), lane);
});

test('the last part takes what is left', () => {
  assert.deepEqual(fillLast(PARTS, 40).map((part) => part.beats), [16, 16, 8]);
  assert.equal(fillLast(PARTS, 32), null);
  assert.equal(fillLast([{ type: 'build', beats: NaN }, PARTS[0]], 32), null);
});

test('a lane that rises only in builds has its own level in the other parts', () => {
  const build = { ...options, role: 'build' };
  const lane = makeLane(target('t0/send0', 'Send A', { value: 0.4 }), session);
  const fresh = followSong(lane, session, null, build);
  for (const t of [0, 15, 32, 60]) assert.ok(Math.abs(valueAt(fresh.points, t) - 0.4) < 1e-6);
  assert.ok(valueBefore(fresh.points, 32) > lane.recipe.hi - 0.01);
  const kept = followSong(lane, session, null, { ...build, keep: true });
  for (let t = 0.3; t < 64; t += 1.7) if (t < 16 || t > 32) assert.ok(Math.abs(valueAt(kept.points, t) - valueAt(lane.points, t)) < 0.01, `at ${t}`);
  assert.ok(valueBefore(kept.points, 32) > lane.recipe.hi - 0.01);
});

test('every suggested role except “leave” changes at the drop', () => {
  for (const role of ['up', 'down', 'build', 'gap']) {
    const line = songLine(PARTS, role, { bar: BAR, seed: 3 });
    assert.ok(Math.abs(valueBefore(line, 32) - valueAt(line, 32)) > 0.2, role);
  }
});

test('parts are remembered for all bars or for some of them', () => {
  const song = rememberParts(undefined, 0, PARTS, { roles: [['a', 'up']], keep: true });
  assert.deepEqual(rememberedParts(song, 0, 64), PARTS);
  assert.deepEqual(rememberedParts(song, 8, 24), [{ type: 'verse', beats: 8 }, { type: 'build', beats: 8 }]);
  assert.deepEqual(rememberedParts(song, 0, 80).at(-1), { type: 'drop', beats: 48 });
  const next = rememberParts(song, 16, [{ type: 'break', beats: 16 }], { roles: [['b', 'gap']], keep: false });
  assert.deepEqual(rememberedParts(next, 0, 64).map((part) => part.type), ['verse', 'break', 'drop']);
  assert.deepEqual(next.roles, [['a', 'up'], ['b', 'gap']]);
  assert.deepEqual(rememberedParts(rememberParts(undefined, 16, PARTS, { roles: [], keep: false }), 0, 80), []);
  assert.deepEqual(rememberedParts(undefined, 0, 64), []);
});

/** Uses the parts on a lane as the dialog does, and remembers it. */
function use(lane, song, parts) {
  const { start, edited } = startOf(song, lane, BAR);
  const next = followSong(lane, session, null, { ...options, keep: true, parts, start });
  const levels = levelsOf('up', songLine(parts, 'up', { bar: BAR, seed: 1, lane: lane.id }));
  return { lane: next, edited, song: rememberLines(song ?? rememberParts(undefined, 0, parts, { roles: [], keep: true }), [{ id: lane.id, start, levels, after: next.points }]) };
}
const near = (lane, t, v) => assert.ok(Math.abs(valueAt(lane.points, t) - v) < 0.02, `${valueAt(lane.points, t)} at ${t}, not ${v}`);
const level = (v) => [{ t: 0, v, join: 'line' }, { t: 64, v, join: 'line' }];
const flatLane = (v) => { const lane = makeLane(target('t0/d0/p1', 'Frequency'), session); return { ...lane, points: level(v), recipe: { ...lane.recipe, lo: 0, hi: 1 } }; };

test('using the parts again changes nothing, and moving the drop back and forth gives the same line', () => {
  const first = use(flatLane(0.8), undefined, PARTS);
  near(first.lane, 40, 0.8 * 0.734);
  const again = use(first.lane, first.song, PARTS);
  assert.equal(again.edited, false);
  for (let t = 0.3; t < 64; t += 0.9) near(again.lane, t, valueAt(first.lane.points, t));
  const moved = use(again.lane, again.song, [{ type: 'verse', beats: 24 }, { type: 'build', beats: 16 }, { type: 'drop', beats: 24 }]);
  near(moved.lane, 20, 0.8 * 0.49);
  const back = use(moved.lane, moved.song, PARTS);
  for (let t = 0.3; t < 64; t += 0.9) near(back.lane, t, valueAt(first.lane.points, t));
});

test('bars edited after using the parts keep their height, and follow when a part moves', () => {
  const first = use(flatLane(0.8), undefined, PARTS);
  const patch = level(0.9).map((p) => ({ ...p, t: p.t / 16 }));
  // Two bars of the verse, drawn higher than a verse goes.
  const edited = { ...first.lane, points: splice(first.lane.points, patch.map((p) => ({ ...p, t: p.t * 2 + 4 })), 4, 12) };
  const again = use(edited, first.song, PARTS);
  assert.equal(again.edited, true);
  for (let t = 0.3; t < 64; t += 0.9) near(again.lane, t, valueAt(edited.points, t));
  const third = use(again.lane, again.song, PARTS);
  for (let t = 0.3; t < 64; t += 0.9) near(third.lane, t, valueAt(edited.points, t));
  // With a break there, these bars get lower like the others.
  const lower = use(third.lane, third.song, [{ type: 'break', beats: 16 }, ...PARTS.slice(1)]);
  assert.ok(valueAt(lower.lane.points, 6) < 0.6 && valueAt(lower.lane.points, 6) > 0.35);
  near(lower.lane, 1, 0.8 * 0.25);
});

test('a line that was generated after using the parts counts as a new one', () => {
  const { song, lane } = use(flatLane(0.8), undefined, PARTS);
  const fresh = { ...lane, points: level(0.6) };
  const { start } = startOf(song, fresh, BAR, true);
  assert.deepEqual(start.points, fresh.points);
  assert.ok(start.ref.scale.every((p) => p.v === 1) && start.ref.lift.every((p) => p.v === 0));
});

test('a session keeps the lines without the parts, and leaves out damaged ones', () => {
  const { song } = use(flatLane(0.8), undefined, PARTS);
  const kept = { ...song, seed: 5 };
  assert.deepEqual(parse(serialise({ ...newSession({ lengthBeats: 64 }), song: kept })).session.song, kept);
  const damaged = { ...song, lines: [['a', { before: [{ t: 0 }], after: 'x' }], ['b', 3], ['c', null]] };
  assert.equal('lines' in parse({ ...newSession({ lengthBeats: 64 }), song: damaged }).session.song, false);
});

test('a saved session keeps its parts, and damaged ones are left out', () => {
  const song = rememberParts(undefined, 0, PARTS, { roles: [['a', 'up']], keep: true });
  assert.deepEqual(parse(serialise({ ...newSession({ lengthBeats: 64 }), song })).session.song, song);
  const bad = { parts: [{ type: 'x', start: 0, end: 4 }, { type: 'drop', start: 'a', end: 4 }, null, { type: 'drop', start: 60, end: 900 }], roles: [['a', 'x'], null], keep: 1 };
  assert.deepEqual(parse({ ...newSession({ lengthBeats: 64 }), song: bad }).session.song, { parts: [{ type: 'drop', start: 60, end: 64 }], roles: [], keep: false });
  assert.equal('song' in parse({ ...newSession(), song: 7 }).session, false);
});

test('Live gives its locators', async () => {
  const link = createLink((...args) => createSimLive().call(...args));
  assert.deepEqual(await link.locators(), [{ name: 'Intro', beat: 0 }, { name: 'Drop', beat: 32 }]);
});
