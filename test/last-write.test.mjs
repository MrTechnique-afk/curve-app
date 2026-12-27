import assert from 'node:assert/strict';
import test from 'node:test';
import { addTarget, newSession } from '../engine/session.mjs';
import { createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { packWrite, unpackWrite } from '../web/last-write.mjs';
import { placeKey } from '../web/quick.mjs';

async function written() {
  const sim = createSimLive();
  const live = { shift: 0 };
  // Another start of Live gives every control another number.
  const link = createLink(async (tool, args, options) => {
    const answer = await sim.call(tool, args, options);
    if (tool !== 'ppal-read-clip' || !live.shift) return answer;
    return JSON.parse(JSON.stringify(answer).replace(/(\\?"id\\?":\\?")(\d+)/g, (_, key, id) => key + (Number(id) + live.shift)));
  });
  const { target } = (await link.mixerTargets('t1')).map((one) => ({ target: one })).find((one) => one.target.key.endsWith('volume'));
  const session = addTarget(newSession(), target, { seed: 3 });
  const report = await link.write(await link.plan(session));
  assert.ok(report.ok);
  return { sim, link, live, session, report, points: new Map(session.lanes.map((l) => [l.id, l.points])) };
}

test('a write that was kept in the file is known again, and can be undone', async () => {
  const { link, session, report, points } = await written();
  const file = JSON.parse(JSON.stringify(packWrite({ place: placeKey(session), points }, report)));
  const back = unpackWrite(file, session.lanes);
  assert.equal(back.written.place, placeKey(session));
  assert.equal(back.written.points.get(session.lanes[0].id), session.lanes[0].points);
  assert.ok(back.report.places.length > 0);
  assert.deepEqual(back.report.places, report.places, 'Undo compares the Set with these');
  assert.ok(await link.isInLive(back.report));
  assert.ok((await link.undo(back.report)).ok);
  assert.ok(!await link.isInLive(back.report));
});

test('a lane that changed since is not taken for written, and a damaged entry is left out', async () => {
  const { session, report, points } = await written();
  const file = packWrite({ place: placeKey(session), points }, report);
  const [lane] = session.lanes;
  assert.equal(unpackWrite(file, [{ ...lane, points: lane.points.map((p) => ({ ...p, v: p.v / 2 })) }]).written.points.get(lane.id), null);
  for (const bad of [null, undefined, 3, {}, { ...file, report: {} }, { ...file, lines: 'x' }, { ...file, report: { ...file.report, changedClips: [1] } }, { ...file, report: { ...file.report, places: [1] } }, { ...file, report: { ...file.report, places: 'x' } }]) assert.equal(unpackWrite(bad, session.lanes), null);
  assert.equal(packWrite({ place: '', points: new Map() }, report), null);
});

test('after Live was opened again, the same lines are recognised, and other lines are not', async () => {
  const { link, live, report, session } = await written();
  live.shift = 1000000;
  assert.ok(!await link.isInLive(report));
  const now = await link.reopened(report);
  assert.equal(now.undoSteps, 0);
  assert.ok(await link.isInLive(now));
  live.shift = 0;
  const other = addTarget(newSession(), session.lanes[0].target, { seed: 4 });
  await link.write(await link.plan(other));
  assert.equal(await link.reopened(report), null);
});
