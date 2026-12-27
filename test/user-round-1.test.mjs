// Problems that people had who used Curve for the first time. Live is simulated.
import assert from 'node:assert/strict';
import test from 'node:test';
import { valueAt, valueBefore, splice } from '../engine/curve.mjs';
import { createHistory } from '../engine/history.mjs';
import { regenerate } from '../engine/lanes.mjs';
import { addTarget, newSession, resize } from '../engine/session.mjs';
import { createLink } from '../live/link.mjs';
import { writeTakes } from '../live/takes.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { copyPoints, pastePoints, within } from '../web/edits.mjs';
import { writeWithoutPage } from '../web/quick.mjs';
import { ownAfter, parseOwn, questionFor, stillOwn } from '../web/write-check.mjs';
import { createTails } from '../web/tails.mjs';

const sim = createSimLive();
const link = createLink((tool, args, options) => sim.call(tool, args, options));
const targets = (await link.targets('t1/d1')).filter((t) => !t.quantized).slice(0, 3);
const session = targets.reduce((s, t) => addTarget(s, t, { method: 'drift', lo: 0.1, hi: 0.9 }), resize(newSession(), 64));
const [lane] = session.lanes;
const range = { start: 0, end: 32 };
const make = (l, bars, recipe) => within(l, session, bars, (x) => regenerate({ ...x, recipe: { ...x.recipe, ...recipe } }, session));

test('a rise over some bars covers those bars and cuts at their end', () => {
  for (const recipe of [{ method: 'build' }, { method: 'shape', shape: 'ramp-up', cycles: 1 }]) {
    for (const bars of [range, { start: 24, end: 32 }]) {
      const next = make(lane, bars, recipe);
      const [first, last] = [valueAt(next.points, bars.start), valueBefore(next.points, 32)];
      assert.ok(last > 0.85, `${recipe.method} ends high: ${last}`);
      if (recipe.method === 'build' && bars.start) assert.ok(Math.abs(first - valueAt(lane.points, bars.start)) < 0.01 || first < 0.3, `goes on from the line: ${first}`);
      else assert.ok(first < 0.3, `${recipe.method} starts low: ${first}`);
      assert.equal(valueAt(next.points, 40), valueAt(lane.points, 40), 'the other bars stay');
      assert.equal('part' in next, false);
    }
  }
});

test('a cut stays when the bars after it are generated', () => {
  const built = make(lane, range, { method: 'shape', shape: 'ramp-up', cycles: 1 });
  const next = make(built, { start: 32, end: 64 }, { method: 'motif', seed: 12, lo: 0.1, hi: 0.4 });
  assert.ok(valueBefore(next.points, 32) > 0.85);
  assert.ok(valueAt(next.points, 32) <= 0.4 + 1e-9);
});

test('without a cut the line still joins the bars beside it', () => {
  const next = make(lane, { start: 16, end: 32 }, { method: 'drift', seed: 5 });
  assert.ok(Math.abs(valueBefore(next.points, 16) - valueAt(next.points, 16)) < 0.02);
});

test('a shorter length and then a longer one bring the cut bars back, also when the first bars changed', () => {
  const tails = createTails();
  const drawn = { ...session, lanes: session.lanes.map((l) => make(l, { start: 20, end: 40 }, { method: 'steps' })) };
  const short = tails.keep(resize(drawn, 16), drawn);
  assert.deepEqual(tails.keep(resize(short, 64), short).lanes.map((l) => l.points), drawn.lanes.map((l) => l.points));
  const flat = [{ t: 0, v: 0.5, join: 'line' }, { t: 8, v: 0.5, join: 'line' }];
  const edited = { ...short, lanes: short.lanes.map((l) => ({ ...l, points: splice(l.points, flat, 0, 8) })) };
  const long = tails.keep(resize(edited, 64), edited);
  long.lanes.forEach((l, i) => {
    assert.equal(valueAt(l.points, 4), 0.5);
    for (const t of [20, 33, 50]) assert.ok(Math.abs(valueAt(l.points, t) - valueAt(drawn.lanes[i].points, t)) < 0.003, String(t));
  });
});

test('some bars of a whole copied line are pasted into the same bars', () => {
  const [from, to] = session.lanes;
  const next = pastePoints(to, session, copyPoints(from, session, null), { start: 32, end: 64 });
  assert.ok(Math.abs(valueAt(next.points, 40) - valueAt(from.points, 40)) < 0.003);
  const part = pastePoints(to, session, copyPoints(from, session, { start: 0, end: 16 }), { start: 32, end: 48 });
  assert.ok(Math.abs(valueAt(part.points, 40) - valueAt(from.points, 8)) < 0.003);
});

test('looking through History and coming back is not a step for Undo', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => ({ name }));
  const history = createHistory(a);
  const first = history.currentId;
  history.push(b);
  const second = history.currentId;
  history.push(c);
  const third = history.currentId;
  history.restore(first);
  history.restore(second);
  assert.equal(history.undo(), c, 'one step for two choices');
  history.restore(first);
  history.restore(third);
  assert.equal(history.undo(), b);
});

test('a write says what it replaced and added, and whether it is still in Live', async () => {
  const at = (scene) => ({ ...resize(session, 16), destination: { kind: 'session', scene } });
  const send = async (s) => link.write(await link.plan(s));
  const first = await send(at(5));
  assert.equal(first.added.length, 1);
  assert.deepEqual(first.replaced, []);
  const second = await send(at(5));
  assert.deepEqual(second.added, []);
  assert.deepEqual(second.replaced.map((r) => r.laneId), session.lanes.map((l) => l.id));
  assert.equal(await link.isInLive(second), true);
  await sim.call('ppal-manage', { action: 'undo', steps: 2 });
  assert.equal(await link.isInLive(second), false);
});

test('a build at the end of a build goes on from where it is', () => {
  const built = make(lane, range, { method: 'build', seed: 3 });
  const steeper = make(built, { start: 24, end: 32 }, { method: 'build', seed: 4 });
  const level = valueAt(built.points, 24);
  assert.ok(level < 0.7, String(level));
  assert.ok(Math.abs(valueAt(steeper.points, 24) - level) < 0.02);
  assert.ok(valueBefore(steeper.points, 32) > 0.85);
});

test('a new line after a shorter length does not get the old bars behind it', () => {
  const tails = createTails();
  const short = tails.keep(resize(session, 16), session);
  const riff = { ...short, lanes: short.lanes.map((l) => regenerate({ ...l, recipe: { ...l.recipe, method: 'motif', seed: 77 } }, short)) };
  const long = resize(riff, 64);
  assert.deepEqual(tails.keep(long, riff).lanes, long.lanes);
});

test('a dense loop keeps its line in a longer lane', () => {
  const short = resize(session, 16);
  for (const method of ['roll', 'wobble', 'gate', 'pulses', 'motif', 'wander']) {
    for (const seed of [8190, 611605, 5, 71]) {
      const dense = regenerate({ ...short.lanes[0], recipe: { ...short.lanes[0].recipe, method, seed, density: 1, grid: 0.25, repeatBeats: 3 } }, short);
      const long = resize({ ...short, lanes: [dense] }, 48).lanes[0];
      for (const t of [0.6, 1.3, 2.7]) assert.ok(Math.abs(valueAt(long.points, t + 33) - valueAt(long.points, t)) < 0.12, `${method} ${seed} ${t}`);
    }
  }
});

test('a send that was replaced is named too', async () => {
  const mixer = (await link.mixerTargets('t1')).find((t) => /^send/.test(t.writeTarget));
  const s = { ...addTarget(resize(newSession(), 16), mixer, { method: 'drift' }), destination: { kind: 'session', scene: 6 } };
  await link.write(await link.plan(s));
  assert.equal((await link.write(await link.plan(s))).replaced.length, 1);
});

test('a loop that is still as generated has the same line in every repeat of a longer lane', () => {
  for (const method of ['pulses', 'motif', 'kicks', 'throws', 'together']) {
    for (const seed of [1, 2, 3, 4, 7]) {
      const s = addTarget(resize(newSession(), 16), targets[0], { method, seed, density: 0.5, repeatBeats: 3 });
      const { points } = resize(s, 48).lanes[0];
      for (const at of [0.03, 1.02, 1.35, 2.23]) {
        for (let start = 3; start < 48; start += 3) assert.ok(Math.abs(valueAt(points, start + at) - valueAt(points, at)) < 0.002, `${method} ${seed} ${start + at}`);
      }
    }
  }
});

test('a write to the Arrangement says which controls have automation there already', async () => {
  const inArrangement = { ...addTarget(resize(newSession(), 64), targets[0], { method: 'drift' }), destination: { kind: 'arrangement', startBeat: 0 } };
  const plan = await link.plan(inArrangement);
  assert.deepEqual(plan.mayReplace, [inArrangement.lanes[0].id]);
  const question = questionFor(inArrangement, plan, null);
  assert.match(question.text, /^This replaces any automation that .+ already has in bars 1 to 16\.$/);
  const refused = await writeWithoutPage(link, inArrangement);
  assert.deepEqual([refused.ok, refused.outcome, refused.key, refused.text], [false, 'ask', question.key, question.text]);
  assert.equal((await writeWithoutPage(link, inArrangement, { sure: 'another question' })).outcome, 'ask');

  let own = null;
  const write = async (session, sure) => writeWithoutPage(link, session, { own, sure, onReport: (report, next) => { own = next; } });
  assert.equal((await write(inArrangement, question.key)).ok, true);
  assert.equal((await write(inArrangement)).ok, true, 'not asked again in the same place');
  own = parseOwn(JSON.parse(JSON.stringify(own)));
  assert.match((await write(resize(inArrangement, 16))).text, /^The clip “.+” is cut at bar 5\. Its notes and sound stay\.$/, 'Curve may replace its own line, and only asks about the clip');

  const longer = resize(inArrangement, 128);
  const more = await write(longer);
  assert.match(more.text, /already has in bars 17 to 32\./, 'only the bars that are new');
  assert.equal((await write(longer, more.key)).ok, true);
  assert.equal((await write(longer)).ok, true);
  assert.equal((await write(inArrangement)).ok, true, 'a part of it');

  await sim.call('ppal-manage', { action: 'undo', steps: 1 });
  assert.equal((await write(inArrangement)).ok, true, 'the yes for these bars is still valid after Undo');
  const restarted = { ...link, status: async () => ({ ...await link.status(), start: 'later' }) };
  assert.equal(await stillOwn(restarted, own), null, 'ids and answers end when Live is opened again');
});

test('without a yes, a line of Curve may be replaced only while its clip is in Live', async () => {
  const session = { ...addTarget(resize(newSession(), 16), targets[1], { method: 'drift' }), destination: { kind: 'arrangement', startBeat: 0 } };
  const plan = { ...await link.plan(session), mayReplace: [session.lanes[0].id], splits: [] };
  const report = { start: (await link.status()).start, clips: [{ id: 'gone', was: 'x', startBeat: 0, endBeat: 16, laneIds: [session.lanes[0].id] }] };
  const own = ownAfter(null, session, plan, report);
  assert.equal(questionFor(session, plan, own), null);
  assert.ok(questionFor(session, plan, await stillOwn(link, own)), 'after Undo in Live the line of the user is back');
  // The next write gives the clip another id. It keeps the lines of other controls.
  const next = ownAfter(own, session, plan, { ...report, clips: [{ id: 'new', was: 'gone', startBeat: 0, endBeat: 16, laneIds: [] }] });
  assert.equal(questionFor(session, plan, { ...next, lines: next.lines.filter(({ clip }) => clip === 'new') }), null);
  // A yes ends when the control had no automation at the next write: what comes later is the user's.
  const said = ownAfter(null, session, plan, { ...report, clips: [] }, [{ lane: session.lanes[0], from: 0, to: 16 }]);
  assert.equal(questionFor(session, plan, said), null);
  assert.deepEqual(ownAfter(said, session, { ...plan, mayReplace: [] }, { ...report, clips: [] }).answers, []);
});

test('undoing variations refuses when one of them was undone in Live already', async () => {
  const s = addTarget(resize(newSession(), 16), targets[1], { method: 'drift' });
  const outcome = await writeTakes(link, await Promise.all([7, 8].map(async (scene) => {
    const take = { ...s, destination: { kind: 'session', scene } };
    return { take: { scene, session: take }, plan: await link.plan(take, { scenesToCome: scene - 7 }) };
  })));
  assert.ok(outcome.results.every(({ report }) => report?.ok), JSON.stringify(outcome.results.map((r) => r.problem)));
  await sim.call('ppal-manage', { action: 'undo', steps: 1 });
  await assert.rejects(link.undo(outcome), { code: 'changed' });
  await sim.call('ppal-manage', { action: 'redo', steps: 1 });
  const undone = await link.undo(outcome);
  assert.equal(undone.ok, true, undone.message);
});

test('a build after a level stretch starts at that level', () => {
  const level = splice(lane.points, [{ t: 0, v: 0.3, join: 'line' }, { t: 16, v: 0.3, join: 'line' }], 0, 16);
  const built = make({ ...lane, points: level }, { start: 16, end: 32 }, { method: 'build', seed: 3 });
  assert.ok(Math.abs(valueAt(built.points, 16) - 0.3) < 0.02, String(valueAt(built.points, 16)));
});
