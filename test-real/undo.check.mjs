// Undo in Curve takes back what Curve wrote, and not what the user did before. See README.md.
// Live's Python gets a turn every 0.1 seconds here, as in Live, because undo depends on it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addTarget, newSession } from '../engine/session.mjs';
import { makeTakes } from '../engine/variations.mjs';
import { createHttpCall, createLink } from '../live/link.mjs';
import { planTakes, writeTakes } from '../live/takes.mjs';
import { startServer } from '../server.mjs';
import { startCurveScript, whyNoPython } from './python.mjs';
import { liveSet } from './set.mjs';

const skip = whyNoPython();
if (skip) console.log(skip);
const meter = { num: 4, den: 4 };
let script;
let curve;
let link;
let targets;

before(async () => {
  if (skip) return;
  script = await startCurveScript({ port: 3392, live: liveSet, tick: 0.1 });
  curve = await startServer({ port: 0, liveUrl: script.url, dataDir: '/nonexistent' });
  link = createLink(createHttpCall({ baseUrl: `${curve.url}live` }));
  targets = Object.fromEntries(await Promise.all(['t0', 't1'].map(async (path) => [path, (await link.targets(path)).slice(0, 2)])));
});
after(async () => {
  if (skip) return;
  await curve.close();
  script.close();
  setImmediate(() => process.exit());
});

const track = (index) => script.live.state.tracks[index];
const setClips = (spans) => script.live.setUp((state) => {
  for (const t of [state.tracks[0], state.tracks[1]]) {
    t.lanes = {};
    t.clips = spans.map(([start, end], i) => script.live.newClip(1, { name: `Part ${i}`, start, end, loopEnd: end - start, endMarker: end - start }));
  }
});
const picture = () => JSON.stringify([0, 1].map((n) => [track(n).clips.map((c) => [c.name, c.start, c.end]), track(n).slots.map((s) => s.clip?.name ?? null), track(n).lanes, track(n).name]));

async function writeAndUndo(destination, steps, lanes = 2, isCounted = true) {
  // The user's last edit before the write: undo must leave it alone.
  script.live.userEdit((state) => { state.tracks[0].slots[0].clip = script.live.newClip(1, { name: `Edit ${Math.random()}`, loopEnd: 4, endMarker: 4 }); });
  const before = picture();
  const undoStepsBefore = script.live.undoSteps();
  let session = newSession({ lengthBeats: 32, meter, destination });
  for (const target of [...targets.t0.slice(0, lanes), ...targets.t1.slice(0, lanes)]) session = addTarget(session, target);
  const plan = await link.plan(session);
  assert.deepEqual(plan.steps.map((step) => step.action).sort(), steps);
  const report = await link.write(plan, { confirm: true });
  assert.ok(report.ok, JSON.stringify(report));
  await new Promise((done) => { setTimeout(done, 300); });
  // The page asks for these texts at any time, also between a write and its undo.
  assert.equal((await link.valueTexts(targets.t0[0]))?.length, 49);
  await new Promise((done) => { setTimeout(done, 300); });
  const made = script.live.undoSteps() - undoStepsBefore;
  // As measured in Live 12.4.17: each write of automation in the Arrangement is one step more than Curve counts.
  const more = destination.kind === 'arrangement' ? steps.filter((action) => action === 'write').length : 0;
  if (isCounted) assert.equal(made, report.undoSteps + more, 'Live made another number of undo steps');
  else assert.ok(made > report.undoSteps + more);
  const result = await link.undo(report);
  assert.ok(result.ok, result.message);
  assert.equal(script.live.undoSteps(), undoStepsBefore, 'older work was undone, or a step is left');
  assert.equal(picture(), before, 'the Set is not as it was before the write');
}

test('two new session clips on two tracks', { skip }, () => writeAndUndo({ kind: 'session', scene: 3 }, ['create-clip', 'create-clip', 'write', 'write']));

test('empty places in the arrangement', { skip }, async () => {
  setClips([[4, 8], [16, 20]]);
  await writeAndUndo({ kind: 'arrangement', startBeat: 0 }, [...Array(6).fill('create-clip'), ...Array(10).fill('write')]);
});

test('clips that are split at both ends, with an empty place between', { skip }, async () => {
  setClips([[0, 12], [20, 40]]);
  await writeAndUndo({ kind: 'arrangement', startBeat: 4 }, [...Array(2).fill('create-clip'), ...Array(4).fill('split'), ...Array(6).fill('write')]);
});

test('undo after splits is complete when Live makes more steps than Curve counted', { skip }, async () => {
  script.live.stepAfterCopy = true;
  try {
    setClips([[0, 40]]);
    await writeAndUndo({ kind: 'arrangement', startBeat: 4 }, ['split', 'split', 'write', 'write'], 1, false);
    // The controls have automation already, so only the clips show what is undone.
    setClips([[0, 12], [20, 40]]);
    assert.ok((await link.write(await link.plan(addTarget(newSession({ lengthBeats: 12, meter, destination: { kind: 'arrangement', startBeat: 0 } }), targets.t0[0])))).ok);
    script.live.setUp(() => {});
    await writeAndUndo({ kind: 'arrangement', startBeat: 4 }, [...Array(2).fill('create-clip'), ...Array(4).fill('split'), ...Array(6).fill('write')], 1, false);
  } finally {
    script.live.stepAfterCopy = false;
  }
});

test('writes can be undone one after another, also when one went over automation that was there', { skip }, async () => {
  setClips([]);
  const session = (startBeat, lengthBeats) => addTarget(newSession({ lengthBeats, meter, destination: { kind: 'arrangement', startBeat } }), targets.t0[0]);
  const reports = [];
  const pictures = [];
  for (const place of [[8, 16], [12, 4], [8, 4], [8, 4]]) {
    pictures.push(picture());
    const report = await link.write(await link.plan(session(...place)), { confirm: true });
    assert.ok(report.ok, JSON.stringify(report));
    reports.push(report);
  }
  for (const i of [3, 2, 1]) {
    // The last two cover the same clip and control, so nothing that Curve can read tells them apart once the ids are new.
    if (i === 2) {
      await assert.rejects(link.undo(reports[i]), { code: 'changed' });
      script.live.userUndo(2);
    } else {
      const result = await link.undo(reports[i]);
      assert.ok(result.ok, result.message);
    }
    assert.equal(picture(), pictures[i]);
  }
  // Undo and redo in Live: the clips have other ids, and the write is there all the same.
  script.live.userUndo(3);
  assert.equal(await link.isInLive(reports[0]), false);
  script.live.userRedo(3);
  assert.equal(await link.isInLive(reports[0]), true);
  assert.ok((await link.undo(reports[0])).ok);
  assert.equal(picture(), pictures[0]);
  assert.equal(script.live.undoSteps(), 0);
});

test('many new clips in a row, each with little to write', { skip }, async () => {
  setClips([[4, 8], [12, 16], [20, 24]]);
  await writeAndUndo({ kind: 'arrangement', startBeat: 0 }, [...Array(8).fill('create-clip'), ...Array(14).fill('write')], 1);
});

test('variations in four scenes, some of them new, are one undo', { skip }, async () => {
  script.live.userEdit((state) => { state.tracks[0].slots[0].clip = script.live.newClip(1, { name: 'Edit before variations', loopEnd: 4, endMarker: 4 }); });
  const whole = () => JSON.stringify([picture(), script.live.state.scenes.length, script.live.state.tracks.map((t) => t.slots)]);
  const before = whole();
  const undoStepsBefore = script.live.undoSteps();
  let session = newSession({ lengthBeats: 16, meter, destination: { kind: 'session', scene: 0 } });
  for (const target of [targets.t0[0], targets.t1[0]]) session = addTarget(session, target);
  const firstScene = script.live.state.scenes.length - 2;
  const outcome = await writeTakes(link, await planTakes(link, makeTakes(session, { count: 4, firstScene, seed: 5, amount: 0.4 })));
  assert.deepEqual(outcome.results.flatMap(({ report, problem }) => (report?.ok ? [] : [problem ?? report.writes])), []);
  for (const { take } of outcome.results) {
    const { lanes } = await link.clipAutomation(`t0/s${take.scene}`);
    const wanted = take.session.lanes[0].points;
    assert.equal(lanes[0].points.length, wanted.length);
    lanes[0].points.forEach((point, i) => assert.ok(Math.abs(point.v - wanted[i].v) < 0.01, `scene ${take.scene}, point ${i}`));
  }
  await new Promise((done) => { setTimeout(done, 300); });
  assert.equal(outcome.undoSteps, script.live.undoSteps() - undoStepsBefore, 'Curve and Live count different undo steps');
  const undone = await link.undo(outcome);
  assert.ok(undone.ok, undone.message);
  assert.equal(whole(), before);
});

test('two new clips in a scene that does not exist yet', { skip }, async () => {
  const count = script.live.state.scenes.length;
  await writeAndUndo({ kind: 'session', scene: count }, ['create-clip', 'create-clip', 'write', 'write']);
  assert.equal(script.live.state.scenes.length, count, 'the new scene is still there');
});

test('with Lock Envelopes on nothing is written, and undo takes back what was made', { skip }, async () => {
  setClips([[4, 8]]);
  script.live.userEdit((state) => { state.tracks[0].slots[0].clip = script.live.newClip(1, { name: 'Edit', loopEnd: 4, endMarker: 4 }); });
  const before = picture();
  const stepsBefore = script.live.undoSteps();
  const session = addTarget(newSession({ lengthBeats: 8, meter, destination: { kind: 'arrangement', startBeat: 0 } }), targets.t0[0]);
  script.live.lockEnvelopes = true;
  try {
    const report = await link.write(await link.plan(session), { confirm: true });
    assert.equal(report.ok, false);
    await new Promise((done) => { setTimeout(done, 300); });
    assert.ok(report.undoSteps <= script.live.undoSteps() - stepsBefore, 'Curve counts steps that Live did not make');
    const result = await link.undo(report);
    assert.ok(result.ok, result.message);
    assert.equal(picture(), before);
  } finally {
    script.live.lockEnvelopes = false;
  }
});

test('undo in Curve leaves the Set alone when the write was already undone in Live', { skip }, async () => {
  setClips([[0, 16]]);
  script.live.userEdit((state) => { state.tracks[1].slots[0].clip = script.live.newClip(1, { name: 'Work', loopEnd: 4, endMarker: 4 }); });
  const before = picture();
  const stepsBefore = script.live.undoSteps();
  const session = addTarget(newSession({ lengthBeats: 16, meter, destination: { kind: 'arrangement', startBeat: 0 } }), targets.t0[0]);
  const report = await link.write(await link.plan(session));
  assert.ok(report.ok, JSON.stringify(report));
  await new Promise((done) => { setTimeout(done, 300); });
  script.live.userUndo(script.live.undoSteps() - stepsBefore);
  assert.equal(picture(), before);
  await assert.rejects(link.undo(report), { code: 'changed' });
  assert.equal(picture(), before, 'older work was undone');
});

test('a write into a Session clip that was there already', { skip }, async () => {
  script.live.userEdit((state) => { state.tracks[0].slots[0].clip = script.live.newClip(1, { name: 'Riff', loopEnd: 16, endMarker: 16 }); });
  const riff = () => JSON.stringify(track(0).slots[0].clip);
  const before = riff();
  const session = addTarget(newSession({ lengthBeats: 16, meter, destination: { kind: 'session', scene: 0 } }), targets.t0[0]);
  const writeOnce = async () => {
    const report = await link.write(await link.plan(session));
    assert.ok(report.ok, JSON.stringify(report));
    assert.notEqual(riff(), before);
    await new Promise((done) => { setTimeout(done, 300); });
    return report;
  };
  const result = await link.undo(await writeOnce());
  assert.ok(result.ok, result.message);
  assert.equal(riff(), before);

  const report = await writeOnce();
  script.live.userUndo(report.undoSteps);
  await assert.rejects(link.undo(report), { code: 'changed' });
  assert.equal(riff(), before);
});

test('putting clips back gives a clip the automation it had before two writes, and clears what had none', { skip }, async () => {
  const [had, hadNone] = targets.t0;
  const at = { kind: 'session', scene: 0 };
  script.live.userEdit((state) => { state.tracks[0].slots[0].clip = script.live.newClip(1, { name: 'Mine', loopEnd: 16, endMarker: 16 }); });
  const own = createLink(createHttpCall({ baseUrl: `${curve.url}live` }));
  const of = (list) => list.reduce((session, target) => addTarget(session, target), newSession({ lengthBeats: 16, meter, destination: at }));
  // This link stands for the user, so what it writes is what the clip had before Curve.
  assert.ok((await own.write(await own.plan(of([had])))).ok);
  const lines = async () => (await link.clipAutomation('t0/s0')).lanes.map(({ target, points }) => [target.key, points]);
  const before = await lines();
  assert.equal(before.length, 1);
  for (const lanes of [[had, hadNone], [hadNone, had]]) assert.ok((await link.write(await link.plan(of(lanes)))).ok);
  assert.equal((await lines()).length, 2);
  const { problems } = await link.putBack((await link.changedClips()).filter(({ clip }) => clip.path === 't0/s0'));
  assert.deepEqual(problems, []);
  assert.deepEqual(await lines(), before);
});

test('nothing was asked of the stand-in for Live that it does not know, or that crashes the real one', { skip }, () => {
  assert.deepEqual([[...script.live.unknown], script.live.crashes], [[], 0]);
});
