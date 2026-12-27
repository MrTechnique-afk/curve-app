import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTarget, newSession } from '../engine/session.mjs';
import { createKeeper, createLink } from '../live/link.mjs';
import { createRemoteKeeper, isOriginal } from '../live/originals.mjs';
import { startServer } from '../server.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** A Set with a session for scene 2, where the bass clip has automation for one control. */
async function start(options) {
  const sim = createSimLive(options);
  const keeper = createKeeper();
  const link = createLink((...args) => sim.call(...args), { keeper });
  const targets = [...await link.targets('t1/d1'), ...await link.mixerTargets('t1')];
  const automated = targets.find((target) => target.key === 't1/d1/p2');
  const other = targets.find((target) => target.key === 't1/d1/p3') ?? targets.find((target) => target.key.startsWith('t1/d1/') && target !== automated && !target.quantized);
  const volume = targets.find((target) => target.key === 't1/volume');
  const base = { ...newSession(), lengthBeats: 16, destination: { kind: 'session', scene: 1 } };
  const session = [automated, other, volume].reduce((s, target) => addTarget(s, target), base);
  const write = async (s = session) => link.write(await link.plan(s));
  const envelopes = (path = 't1/s1') => sim.clip(path).envelopes;
  return { sim, keeper, link, session, write, envelopes, automated };
}

test('after several writes, a clip gets exactly what it had before the first', async () => {
  const { link, session, write, envelopes } = await start();
  const before = envelopes();
  assert.equal(before.length, 1);
  assert.ok((await write()).ok);
  assert.equal(envelopes().length, 3);
  assert.ok((await write({ ...session, lanes: session.lanes.map((lane) => ({ ...lane, points: [{ t: 0, v: 0.1, join: 'line' }, { t: 16, v: 0.9, join: 'line' }] })) })).ok);
  const clips = await link.changedClips();
  assert.deepEqual(clips.map(({ clip, originals }) => [clip.path, originals.length]), [['t1/s1', 3]]);
  const { done, problems, report } = await link.putBack(clips);
  assert.deepEqual([done, problems], [1, []]);
  assert.deepEqual(envelopes(), before);
  assert.deepEqual(await link.changedClips(), [], 'nothing is left to put back');
  assert.ok((await link.undo(report)).ok);
  assert.equal(envelopes().length, 3);
  assert.equal((await link.changedClips())[0].originals.length, 3, 'it can be put back again');
});

test('after putting back and Undo in Live, the original is still known', async () => {
  const { sim, link, session, write, envelopes } = await start();
  const before = envelopes();
  await write();
  const flat = { ...session, lanes: session.lanes.map((lane) => ({ ...lane, points: [{ t: 0, v: 0.3, join: 'line' }, { t: 16, v: 0.3, join: 'line' }] })) };
  await write(flat);
  await link.putBack(await link.changedClips());
  assert.deepEqual(await link.changedClips(), []);
  // One step brings back the last write, and two the one before it.
  for (const steps of [1, 2]) {
    for (let i = 0; i < steps; i++) sim.undo();
    assert.equal((await link.changedClips())[0]?.originals.length, 3, `${steps} undone`);
    await write(flat);
    await link.putBack(await link.changedClips());
    assert.deepEqual(envelopes(), before);
  }
});

test('a line that the person made after putting back is the new original', async () => {
  const { sim, link, session, write, envelopes } = await start();
  await write();
  await link.putBack(await link.changedClips());
  // Another link stands for the person at work in Live.
  const person = createLink((...args) => sim.call(...args));
  const own = { ...session, lanes: session.lanes.slice(0, 1).map((lane) => ({ ...lane, points: [{ t: 0, v: 0.95, join: 'line' }, { t: 16, v: 0.05, join: 'line' }] })) };
  await person.write(await person.plan(own));
  const theirs = envelopes();
  assert.deepEqual(await link.changedClips(), [], 'Curve did not write this');
  await write();
  await link.putBack(await link.changedClips());
  assert.deepEqual(envelopes(), theirs);
});

test('a clip that Curve made is emptied, and stays', async () => {
  const { sim, link, session, write } = await start();
  const scene = sim.state.tracks[1].sessionClips.length ? 5 : 0;
  assert.ok((await write({ ...session, destination: { kind: 'session', scene } })).ok);
  assert.equal(sim.clip(`t1/s${scene}`).envelopes.length, 3);
  assert.equal((await link.putBack(await link.changedClips())).done, 1);
  assert.deepEqual(sim.clip(`t1/s${scene}`).envelopes, []);
});

test('a clip that was deleted in Live is left out', async () => {
  const { sim, link, write } = await start();
  await write();
  const [{ clip, originals }] = await link.changedClips();
  assert.equal(clip.id, originals[0].clipId);
  const slot = sim.context.set.nodes[sim.context.set.nodes[clip.id].parent];
  await sim.call('ppal-live-api', { path: `id ${slot.id}`, operations: [{ type: 'call', method: 'delete_clip', args: [] }] });
  assert.deepEqual(await link.changedClips(), []);
});

test('undo of the write leaves nothing to do, and that is no problem', async () => {
  const { link, write, envelopes } = await start();
  const before = envelopes();
  const report = await write();
  const listed = await link.changedClips();
  await link.undo(report);
  assert.deepEqual(await link.changedClips(), []);
  const { done, problems, report: { undoSteps } } = await link.putBack(listed);
  assert.deepEqual([done, problems, undoSteps], [1, [], 0], 'without a write, Undo would take back something else');
  assert.deepEqual(envelopes(), before);
});

test('what cannot be read is said, and is not cleared', async () => {
  const { link, keeper, write, envelopes, automated } = await start();
  const [{ id }] = (await link.sessionClips()).filter((clip) => clip.path === 't1/s1');
  await keeper.set([{ clipId: id, target: automated, lengthBeats: 16, meter: null, points: null, unreadable: true, wrote: [] }]);
  await write();
  const { done, problems } = await link.putBack(await link.changedClips());
  assert.equal(done, 0);
  assert.match(problems[0], /could not read/);
  assert.equal(envelopes().length, 1);
});

test('the Arrangement keeps nothing', async () => {
  const { link, session } = await start();
  await link.write(await link.plan({ ...session, destination: { kind: 'arrangement', startBeat: 64 } }), { confirm: true });
  assert.deepEqual(await link.changedClips(), []);
});

test('the page and the device share one list in the server, which takes nothing else', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'curve-originals-'));
  const server = await startServer({ port: 0, dataDir });
  try {
    const keeper = createRemoteKeeper({ fetch: (address, options) => fetch(new URL(address, server.url), options) });
    const one = { clipId: '12', target: { key: 't0/volume', writeTarget: 'volume', trackId: '3' }, lengthBeats: 16, meter: { num: 4, den: 4 }, points: null, wrote: [[0.5]] };
    assert.ok(isOriginal(one));
    await keeper.set([one]);
    await keeper.set([{ ...one, isBack: true }]);
    assert.deepEqual(await keeper.list(), [{ ...one, isBack: true }]);
    await assert.rejects(keeper.set([{ clipId: '../x' }]));
  } finally {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
