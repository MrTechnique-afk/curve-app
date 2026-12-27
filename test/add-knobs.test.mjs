// Adding knobs from the device and writing every change, from an empty track to automation in the clip. Live is simulated.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createLink } from '../live/link.mjs';
import { startServer } from '../server.mjs';
import { startSimServer } from '../sim/server.mjs';
import { createSimLive } from '../sim/sim-live.mjs';

let sim;
let live;
let server;
let folder;

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'curve-knobs-'));
  sim = createSimLive();
  live = await startSimServer({ port: 0, sim });
  server = await startServer({ port: 0, dataDir: folder, liveUrl: live.url });
});
after(async () => {
  await server.close();
  await live.close();
  await rm(folder, { recursive: true, force: true });
});

const file = () => path.join(folder, 'curve.json');
const save = (value) => writeFile(file(), JSON.stringify(value));
const saved = async () => JSON.parse(await readFile(file(), 'utf8').catch(() => '{}'));
const press = async (action) => (await fetch(`${server.url}device`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: action }) })).json();
const until = async (what) => {
  for (let i = 0; i < 100; i += 1) {
    const value = await what();
    if (value) return value;
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  throw new Error('Waited too long');
};
const adding = async () => (await fetch(`${server.url}device/knobs`)).json();
const lanesInLive = async (clip) => (await createLink((tool, args, options) => sim.call(tool, args, options)).clipAutomation(clip)).lanes.map((l) => l.target.paramName);

test('from nothing: knobs that are clicked in Live become lanes, and the next button ends it', async () => {
  sim.clickParameter('t1/d1/p2');
  const first = await press('knobs');
  assert.deepEqual([first.ok, first.adding], [true, true]);
  await until(async () => /selected already/.test((await adding()).text));
  assert.equal((await saved()).session, undefined, 'nothing is added before a click');
  sim.clickParameter('t1/d1/p4');
  await until(async () => (await saved()).session?.lanes.length === 1);
  sim.clickParameter('t1/d1/p3');
  await until(async () => (await saved()).session.lanes.length === 2);
  // The words come a moment after the lane is saved.
  await until(async () => /2 lanes\. Not written yet\. Click more knobs/.test((await adding()).text));
  assert.match((await press('drift')).text, /^Drift: 2 lanes changed/);
  assert.equal((await adding()).on, false);
  assert.equal((await press('write')).ok, true);
  await press('knobs');
  assert.match((await press('knobs')).text, /^Stopped adding/);
});

test('an open page is told that Add Knobs is on, and can turn it off', async () => {
  const stop = new AbortController();
  const response = await fetch(`${server.url}device/events`, { signal: stop.signal });
  let text = '';
  (async () => { for await (const part of response.body.pipeThrough(new TextDecoderStream())) text += part; })().catch(() => {});
  const last = () => text.match(/event: adding\ndata: (.*)/g)?.at(-1);
  const lit = async () => (await (await fetch(`${server.url}device/settings`)).json()).adding;
  await until(() => /false/.test(last()));
  const pressed = press('knobs');
  await until(() => /true/.test(last()));
  assert.equal(await lit(), true);
  await pressed;
  assert.equal((await fetch(`${server.url}device/stop`, { method: 'POST' })).status, 200);
  await until(() => /false/.test(last()));
  assert.deepEqual([await lit(), (await adding()).on], [false, false]);
  stop.abort();
  await new Promise((done) => { setTimeout(done, 50); });
});

test('with Auto on, each change is in Live at once, and Undo changes it back', async () => {
  assert.deepEqual(await press('auto'), { ok: true, text: `Auto is on. Each change from now on is written to scene ${(await saved()).session.destination.scene + 1}.` });
  assert.match((await press('steps')).text, /^Steps: 2 lanes changed\. 2 lanes written into the scene \d clip on \w+\./);
  assert.match((await press('undo')).text, /^Undone: Steps: 2 lanes\. 2 lanes written/);
  const { session, ui } = await saved();
  const inScene = (scene) => save({ version: 1, ui, session: { ...session, destination: { kind: 'session', scene } } });
  await inScene(session.destination.scene + 1);
  assert.match((await press('vary')).text, /Not written yet\. The last write went to scene \d, and Write now goes to scene \d/, 'another scene waits for Write');
  assert.equal((await press('write')).ok, true);
  assert.match((await press('vary')).text, /2 lanes written/);
  assert.match((await press('bars 8')).text, /Not written yet\. Something changed since the last write to scene \d, such as the length/);
  await press('undo');
  await sim.call('ppal-manage', { action: 'undo', steps: 1 });
  assert.match((await press('vary')).text, /Not written yet. Something changed since the last write/, 'after Undo in Live');
  await press('auto');
  assert.match((await press('steps')).text, /Not written yet\.$/);
});

test('the automation of the clip that is selected in Live becomes the first lanes', async () => {
  await press('write');
  const inLive = await lanesInLive('t1/s0');
  await save({ version: 1 });
  sim.clickParameter('t1/d1/p2');
  const { text } = await press('knobs');
  await press('knobs');
  assert.match(text, /that the selected clip automates already/);
  assert.deepEqual((await saved()).session.lanes.map((l) => l.target.paramName).sort(), inLive.sort());
});
