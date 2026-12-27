import assert from 'node:assert/strict';
import test from 'node:test';
import { createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';

test('a new lane is meant for the clip that plays on its track, or else for the one in the scene', async () => {
  const sim = createSimLive();
  const link = createLink((tool, args) => sim.call(tool, args));
  assert.deepEqual(await link.clipFor('t1', 0), { scene: 0, name: 'Bassline', lengthBeats: 16 });
  await link.play({ destination: { kind: 'session', scene: 1 }, lanes: [] });
  assert.equal((await link.clipFor('t1', 0)).name, 'Bassline opening');
  assert.equal(await link.clipFor('t2', 1), null, 'no clip there');
  assert.equal(await link.clipFor('t3', 2).then((clip) => clip?.name ?? null), 'Vocal loop', 'the clip that plays, not the one in the scene');
  await link.stop();
  assert.equal(await link.clipFor('t3', 2), null, 'an unwarped clip cannot be written');
  assert.equal(await link.clipFor('t9', 0), null);
});
