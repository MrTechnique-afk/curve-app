import assert from 'node:assert/strict';
import test from 'node:test';
import { validate } from '../engine/curve.mjs';
import { addTarget, newSession, replaceLane } from '../engine/session.mjs';
import { clipsInScene, makeTakes, suggestScene, tracksOf, unchangedLanes } from '../engine/variations.mjs';
import { createLink } from '../live/link.mjs';
import { planTakes, writeTakes } from '../live/takes.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { outcomeOf } from '../web/variations.mjs';

const options = { count: 4, firstScene: 0, seed: 7, amount: 0.5 };

async function start(keys, lengthBeats = 16) {
  const sim = createSimLive();
  const link = createLink((tool, args) => sim.call(tool, args));
  let session = newSession({ lengthBeats, destination: { kind: 'arrangement', startBeat: 0 } });
  for (const key of keys) {
    const path = key.split('/')[0];
    session = addTarget(session, (await link.targets(path)).find((target) => target.key === key));
  }
  return { sim, link, session };
}

const clipsOf = (sim) => JSON.stringify(sim.state.tracks.map((track) => track.clips ?? track.session));
const failing = (sim, tool, nth, failure) => {
  let calls = 0;
  return createLink((name, args) => {
    calls += Number(name === tool);
    if (name === tool && calls === nth) throw failure;
    return sim.call(name, args);
  });
};

test('the first take is the session as it is, and the others differ and are repeatable', async () => {
  const { session } = await start(['t1/d1/p2', 't1/volume']);
  const takes = makeTakes(session, { ...options, firstScene: 2 });
  assert.deepEqual(takes.map(({ name, scene }) => [name, scene]), [['Original', 2], ['Variation 1', 3], ['Variation 2', 4], ['Variation 3', 5]]);
  assert.equal(takes[0].session.lanes, session.lanes);
  assert.deepEqual(takes[3].session.destination, { kind: 'session', scene: 5 });
  assert.equal(new Set(takes.map((take) => JSON.stringify(take.session.lanes[0].points))).size, 4);
  assert.deepEqual(makeTakes(session, { ...options, firstScene: 2 }), takes);
  for (const take of takes) assert.deepEqual(validate(take.session.lanes[0].points, 16), []);
  assert.equal(makeTakes(session, { ...options, count: 99 }).length, 8);
});

test('locked lanes stay the same in every take, and are named', async () => {
  const { session } = await start(['t1/d1/p2', 't1/volume']);
  const locked = replaceLane(session, { ...session.lanes[0], locked: true });
  for (const fresh of [false, true]) {
    assert.deepEqual(unchangedLanes(makeTakes(locked, { ...options, fresh })).map((lane) => lane.target.key), ['t1/d1/p2']);
  }
});

test('the suggested scenes have clips first, and then the least automation', () => {
  const clip = (track, scene, automated = false) => ({ path: `t${track}/s${scene}`, automated });
  const tracks = [{ path: 't0' }, { path: 't1' }];
  const both = (scene, automated) => [clip(0, scene, automated), clip(1, scene)];
  const suggest = (clips, sceneCount = 8) => suggestScene(clips, { tracks, sceneCount, count: 2 });
  assert.equal(suggest([]), 0);
  assert.equal(suggest([clip(0, 0), ...both(4), ...both(5)]), 4);
  assert.equal(suggest([...both(1, true), ...both(2, true), ...both(5), ...both(6)]), 5);
  assert.equal(suggest([], 1), 0);
  assert.deepEqual(clipsInScene([clip(1, 3)], tracks, 3).map(({ clip: found }) => found?.path ?? null), [null, 't1/s3']);
});

test('each scene gets its own line, and one undo takes all of them back', async () => {
  const { sim, link, session } = await start(['t1/d1/p2', 't0/volume']);
  assert.deepEqual(tracksOf(session).map(({ path }) => path), ['t1', 't0']);
  const before = clipsOf(sim);
  const planned = await planTakes(link, makeTakes(session, options));
  assert.equal(clipsOf(sim), before, 'planning only reads');
  const outcome = await writeTakes(link, planned);
  assert.deepEqual(outcome.results.map((result) => outcomeOf(result).state), Array(4).fill('written'));
  for (const { take } of outcome.results) {
    const loaded = await link.clipAutomation(`t1/s${take.scene}`);
    const points = loaded.lanes.find((lane) => lane.target.key === 't1/d1/p2').points;
    const wanted = take.session.lanes[0].points;
    assert.equal(points.length, wanted.length);
    points.forEach((point, i) => assert.ok(Math.abs(point.v - wanted[i].v) < 0.001));
  }
  const undone = await link.undo(outcome);
  assert.ok(undone.ok, undone.message);
  assert.equal(clipsOf(sim), before);
});

test('scenes that do not exist yet are added, and undo removes them', async () => {
  const { sim, link, session } = await start(['t1/d1/p2']);
  const { scenes } = await link.readSet();
  const outcome = await writeTakes(link, await planTakes(link, makeTakes(session, { ...options, firstScene: scenes.length - 1 })));
  assert.deepEqual(outcome.results.map((result) => outcomeOf(result).state), Array(4).fill('written'));
  assert.equal((await link.readSet()).scenes.length, scenes.length + 3);
  assert.ok((await link.undo(outcome)).ok);
  assert.equal((await link.readSet()).scenes.length, scenes.length);
  assert.ok(sim);
});

test('an audio track without a clip is left out of that scene, and the report says so', async () => {
  // The Vocal track has a clip in scene 2, an unwarped one in scene 3 and none in scene 1.
  const { link, session } = await start(['t1/volume', 't3/volume']);
  const outcome = await writeTakes(link, await planTakes(link, makeTakes(session, { ...options, count: 3 })));
  const found = outcome.results.map(outcomeOf);
  assert.deepEqual(found.map(({ state }) => state), ['without', 'written', 'without']);
  assert.match(found[0].problems[0], /no clip in scene 1/);
  assert.match(found[2].problems[0], /Warp is off/);
});

test('a lane that is left out does not stop the scenes that have to be added', async () => {
  const { link, session } = await start(['t1/volume', 't3/volume']);
  const { scenes } = await link.readSet();
  const outcome = await writeTakes(link, await planTakes(link, makeTakes(session, { ...options, count: 3, firstScene: scenes.length })));
  assert.deepEqual(outcome.results.map((result) => outcomeOf(result).state), ['without', 'without', 'without']);
  assert.equal((await link.readSet()).scenes.length, scenes.length + 3);
});

test('when an answer stays away, the later scenes are not touched', async () => {
  const { sim, session } = await start(['t1/volume']);
  const lost = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const link = failing(sim, 'ppal-update-clip', 2, lost);
  const outcome = await writeTakes(link, await planTakes(link, makeTakes(session, options)));
  const found = outcome.results.map(outcomeOf);
  assert.deepEqual(found.map(({ state }) => state), ['written', 'failed', 'failed', 'failed']);
  assert.match(found[1].problems[0], /may have been made anyway/);
  assert.match(found[2].problems[0], /earlier scene/);
  assert.ok(outcome.warnings.some((text) => /does not know/.test(text)));
  // The write in scene 1 is certain, so undo takes that one back.
  assert.ok(outcome.undoSteps >= 1);
});

test('one refused scene does not stop the others', async () => {
  const { sim, session } = await start(['t1/volume']);
  const link = createLink(async (tool, args) => {
    if (tool === 'ppal-update-clip' && !link.refused) {
      link.refused = true;
      return { result: 'Error: no', isError: true };
    }
    return sim.call(tool, args);
  });
  const outcome = await writeTakes(link, await planTakes(link, makeTakes(session, options)));
  assert.deepEqual(outcome.results.map((result) => outcomeOf(result).state), ['failed', 'written', 'written', 'written']);
  assert.ok((await link.undo(outcome)).ok);
});
