// The buttons on the device: what they do without a page, and how a page takes the work over. Live is simulated.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { SECTIONS, buildPatcher } from '../device/build-amxd.mjs';
import { addTarget, newSession, resize } from '../engine/session.mjs';
import { validate } from '../engine/curve.mjs';
import { createLink } from '../live/link.mjs';
import { startServer } from '../server.mjs';
import { startSimServer } from '../sim/server.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { OWN_BUTTONS, isQuickAction, quickChange, writeText } from '../web/quick.mjs';

const SEE = 'To see it in Live, double-click the clip in scene 1 and open its Envelopes tab.';
let sim;
let live;
let server;
let folder;
let session;

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'curve-buttons-'));
  sim = createSimLive();
  live = await startSimServer({ port: 0, sim });
  server = await startServer({ port: 0, dataDir: folder, liveUrl: live.url });
  const link = createLink((tool, args, options) => sim.call(tool, args, options));
  const targets = (await link.targets('t1/d1')).filter((t) => !t.quantized).slice(0, 3);
  session = targets.reduce((s, target) => addTarget(s, target, { method: 'drift' }), resize(newSession(), 16));
});
after(async () => {
  await server.close();
  await live.close();
  await rm(folder, { recursive: true, force: true });
});
beforeEach(() => save({ version: 1, session, sessions: ['kept'], ui: { varyAmount: 0.5 } }));

const file = () => path.join(folder, 'curve.json');
const save = (value) => writeFile(file(), JSON.stringify(value));
const saved = async () => JSON.parse(await readFile(file(), 'utf8'));
const ask = (address, body) => fetch(`${server.url}device${address}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const press = async (action) => (await ask('', { do: action })).json();
const lines = (s) => s.lanes.map((l) => JSON.stringify(l.points));

test('every button on the device is known, and has its own name in Live', () => {
  const buttons = SECTIONS.flatMap((section) => section.buttons);
  for (const [, action] of buttons) assert.ok(isQuickAction(action), action);
  const names = Object.values(buildPatcher().patcher.parameters).filter(Array.isArray).map(([name]) => name);
  assert.equal(names.length, buttons.length + 2);
  assert.deepEqual(new Set(names), OWN_BUTTONS);
  for (const wrong of ['bars 3', 'constructor', '', null, 'drawn']) assert.equal(isQuickAction(wrong), false, String(wrong));
});

test('each change gives usable lines and leaves out lanes that are locked, off or follow another', () => {
  const [a, b, c] = session.lanes;
  for (const [, action] of SECTIONS.flatMap((section) => section.buttons).filter(([, x]) => !['undo', 'write', 'auto', 'preview', 'bars 4'].includes(x))) {
    const { session: next, text } = quickChange(session, action, { seed: 7 });
    assert.ok(next, `${action}: ${text}`);
    for (const lane of next.lanes) assert.deepEqual(validate(lane.points, next.lengthBeats), [], action);
  }
  const held = { ...session, lanes: [{ ...a, locked: true }, { ...b, on: false }, c] };
  const { session: next } = quickChange(held, 'steps', { seed: 7 });
  assert.deepEqual(next.lanes.map((l, i) => l === held.lanes[i]), [true, true, false]);
  assert.match(quickChange(held, 'swap', { seed: 7 }).text, /at least two/);
  assert.match(quickChange({ ...held, lanes: held.lanes.slice(0, 2) }, 'vary', { seed: 7 }).text, /locked, turned off/);
  assert.match(quickChange({ ...session, lanes: [] }, 'drift', { seed: 7 }).text, /no lanes yet/);
  assert.match(quickChange(session, 'bars 4', { seed: 7 }).text, /already/);
});

test('without a page the saved lanes change, and Undo goes back through the changes', async () => {
  const before = await saved();
  const answer = await press('steps');
  assert.deepEqual(answer, { ok: true, text: 'Steps: 3 lanes changed. Not written yet.' });
  const first = await saved();
  assert.notDeepEqual(lines(first.session), lines(before.session));
  assert.deepEqual([first.sessions, first.ui], [before.sessions, before.ui]);
  assert.equal((await press('bars 8')).ok, true);
  assert.equal((await saved()).session.lengthBeats, 32);
  await press('undo');
  assert.deepEqual((await saved()).session, first.session);
  await press('undo');
  assert.deepEqual((await saved()).session.lanes, before.session.lanes);
  assert.equal((await press('undo')).ok, false);
});

test('the device is told the length and whether Auto is on', async () => {
  const settings = async () => (await fetch(`${server.url}device/settings`)).json();
  const now = await settings();
  assert.deepEqual([now.bars, now.auto], [session.lengthBeats / 4, false]);
  await press('bars 8');
  await press('auto');
  const later = await settings();
  assert.deepEqual([later.bars, later.auto], [8, true]);
  await save({ version: 1 });
  assert.equal((await settings()).auto, false);
  assert.match((await settings()).write, /no lanes yet.*Add Knobs/);
});

test('the device is told where Write goes, and which lanes are not in Live yet', async () => {
  const text = async () => (await (await fetch(`${server.url}device/settings`)).json()).write;
  assert.match(await text(), /^These 3 lanes are only in Curve\. Write puts them into the scene 1 clip on \w+\.$/);
  await press('write');
  assert.match(await text(), /^Written to the scene 1 clip on \w+\.$/);
  const { session: now, ...rest } = await saved();
  await save({ ...rest, session: { ...now, lanes: now.lanes.map((l, i) => (i ? l : { ...l, points: [{ ...l.points[0], v: 0.123 }, ...l.points.slice(1)] })) } });
  assert.match(await text(), /^1 of 3 lanes is not in Live yet\. Write puts it into /);
});

test('the place of a write is said for one track, several tracks and the Arrangement', () => {
  const [a, b, c] = session.lanes;
  const on = (path, lane) => ({ ...lane, target: { ...lane.target, trackPath: path } });
  assert.match(writeText({ ...session, lanes: [a] }, null), /^This lane is only in Curve\. Write puts it into the scene 1 clip on /);
  assert.match(writeText({ ...session, lanes: [a, on('t8', b), on('t9', c)] }, null), /into 3 clips in scene 1\.$/);
  assert.match(writeText({ ...session, destination: { kind: 'arrangement', startBeat: 16 } }, null), /into the Arrangement from bar 5\.$/);
  assert.match(writeText({ ...session, lanes: [{ ...a, on: false }] }, null), /turned off/);
  assert.equal(writeText({ ...session, lanes: [] }, null), '');
});

test('Undo does not go back past a change that a page made', async () => {
  await press('steps');
  const value = await saved();
  await save({ ...value, session: { ...value.session, name: 'From the page' } });
  assert.equal((await press('undo')).ok, false);
  assert.equal((await saved()).session.name, 'From the page');
});

test('quick clicks follow one another', async () => {
  const answers = await Promise.all(['drift', 'vary', 'swap', 'faster'].map(press));
  assert.deepEqual(answers.map((a) => a.ok), [true, true, true, true]);
  for (let i = 0; i < 4; i += 1) assert.equal((await press('undo')).ok, true);
  assert.deepEqual((await saved()).session.lanes, session.lanes);
});

test('without a page the lanes are written to Live, at the addresses of today', async () => {
  await save({ version: 1, session: { ...session, lanes: session.lanes.map((l) => ({ ...l, target: { ...l.target, writeTarget: '999999' } })) } });
  assert.deepEqual(await press('write'), { ok: true, outcome: 'written', text: `3 lanes written into the scene 1 clip on ${session.lanes[0].target.trackName}. ${SEE}` });
  const link = createLink((tool, args, options) => sim.call(tool, args, options));
  const { lanes } = await link.clipAutomation('t1/s0');
  for (const lane of session.lanes) assert.ok(lanes.some((l) => l.target.paramName === lane.target.paramName), lane.target.paramName);
  await press('bars 8');
  assert.deepEqual(await press('write'), { ok: true, outcome: 'written', text: `3 lanes written into the scene 1 clip on ${session.lanes[0].target.trackName}. A clip there is not as long as the lanes. ${SEE}` });
});

test('the device shows values in the units of Live, which are read once for each control', async () => {
  const picture = async () => (await (await fetch(`${server.url}device/settings`)).json()).picture;
  let shown = await picture();
  assert.equal(shown.lanes.length, 3);
  for (let i = 0; i < 50 && !/Hz/.test(shown.lanes[0].high); i += 1) { await new Promise((resolve) => { setTimeout(resolve, 20); }); shown = await picture(); }
  assert.match(shown.lanes[0].high, /Hz$/);
  assert.match(shown.lanes[0].texts[0], /Hz$/);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const { request } = sim;
  let calls = 0;
  sim.request = (...args) => { calls += 1; return request.apply(sim, args); };
  try {
    await picture();
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    assert.equal(calls, 0);
    await save({ version: 1, session: { ...session, lanes: session.lanes.map((l) => ({ ...l, target: { ...l.target, key: `${l.target.key}-other` } })) } });
    await picture();
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    assert.ok(calls > 0, 'another control has the same number, as after another Set was opened');
  } finally { sim.request = request; }
});

test('each press of Write ends as written, not written, or something to do first', async () => {
  const outcome = async (value) => { await save({ version: 1, ...value }); const answer = await press('write'); assert.ok(answer.text.length > 20, answer.text); return [answer.ok, answer.outcome]; };
  const of = (change) => ({ session: { ...session, lanes: session.lanes.map((l) => ({ ...l, ...change(l) })) } });
  assert.deepEqual(await outcome({ session }), [true, 'written']);
  assert.deepEqual(await outcome({ session }), [true, 'written'], 'a second time too');
  assert.deepEqual(await outcome({}), [false, 'first'], 'no lanes');
  assert.deepEqual(await outcome(of(() => ({ on: false }))), [false, 'first'], 'all lanes off');
  assert.deepEqual(await outcome({ session: { ...session, meter: { num: 3, den: 4 } } }), [false, 'first'], 'another time signature');
  assert.deepEqual(await outcome(of((l) => ({ target: { ...l.target, trackName: 'Gone', trackId: undefined } }))), [false, 'failed'], 'the track is gone');
  sim.setSwitches({ offline: true });
  const [ok, kind] = await outcome({ session });
  sim.setSwitches({ offline: false });
  assert.equal(ok, false);
  assert.equal(kind, 'first', 'Live could not be read, so nothing was sent');
});

test('the device can answer a question about a write, and an older device is sent to the window', async () => {
  await save({ version: 1, session: { ...session, destination: { kind: 'arrangement', startBeat: 0 } } });
  const write = async (sure) => (await ask('', { do: 'write', ...(sure !== undefined && { sure }) })).json();
  const old = await write();
  assert.deepEqual([old.ok, old.outcome], [false, 'first']);
  assert.match(old.text, /Click Open Curve and press Write there/);
  const question = await write('');
  assert.deepEqual([question.ok, question.outcome], [false, 'ask']);
  assert.equal((await write('1')).outcome, 'ask', 'a yes to another question');
  assert.equal((await write(question.key)).outcome, 'written');
  assert.equal((await write('')).outcome, 'written', 'the answer is kept');
  const page = await openPage(async ({ id, sure }) => { await ask('/take', { id }); await ask('/done', { id, ok: false, outcome: 'ask', key: `k${sure}`, text: 'page' }); });
  assert.deepEqual(await write('7'), { ok: false, outcome: 'ask', key: 'k7', text: 'page' });
  await page.close();
});

test('a page says what a press of Write did, and other words are not passed on', async () => {
  for (const [sent, wanted] of [['first', 'first'], ['unsure', 'unsure'], ['partly', 'partly'], [undefined, 'failed'], ['<b>', 'failed']]) {
    const page = await openPage(async ({ id }) => { await ask('/take', { id }); await ask('/done', { id, ok: false, outcome: sent, text: 'page' }); });
    assert.deepEqual(await press('write'), { ok: false, outcome: wanted, text: 'page' });
    await page.close();
  }
});

test('what cannot be done is said in words', async () => {
  sim.setSwitches({ offline: true });
  assert.match((await press('write')).text, /connection to Live broke/);
  sim.setSwitches({ offline: false });
  await save({ version: 1, session: { ...session, lanes: session.lanes.map((l) => ({ ...l, target: { ...l.target, trackName: 'Gone', trackId: undefined } })) } });
  assert.match((await press('write')).text, /^Nothing was written\. .+/);
  await save({ version: 1 });
  for (const action of ['drift', 'write']) assert.match((await press(action)).text, /no lanes yet/);
  await save({ version: 2, session });
  assert.match((await press('drift')).text, /newer version/);
  assert.equal((await ask('', { do: 'format' })).status, 400);
  const foreign = await fetch(`${server.url}device`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://example.com' }, body: '{"do":"drift"}' });
  assert.equal(foreign.status, 403);
});

/** A page that listens, and does with each task what `onTask` says. */
async function openPage(onTask) {
  const stop = new AbortController();
  const response = await fetch(`${server.url}device/events`, { signal: stop.signal });
  const events = [];
  (async () => {
    let text = '';
    for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
      text += part;
      const whole = text.split('\n\n');
      text = whole.pop();
      for (const item of whole) {
        const [, type, data] = /^event: (.*)\ndata: (.*)$/.exec(item) ?? [];
        if (!type) continue;
        events.push([type, JSON.parse(data)]);
        if (type === 'task') onTask?.(JSON.parse(data));
      }
    }
  })().catch(() => {});
  while (!events.length) await new Promise((resolve) => { setTimeout(resolve, 5); });
  return { events, close: async () => { stop.abort(); await new Promise((resolve) => { setTimeout(resolve, 50); }); } };
}

test('an open page does the work, and the file is left to it', async () => {
  const page = await openPage(async ({ id, action }) => {
    assert.equal((await ask('/take', { id })).status, 200);
    assert.equal((await ask('/take', { id })).status, 409, 'only once');
    await ask('/done', { id, ok: true, text: `page: ${action}` });
  });
  assert.deepEqual(await press('vary'), { ok: true, text: 'page: vary' });
  assert.deepEqual((await saved()).session, JSON.parse(JSON.stringify(session)));
  await page.close();
  assert.match((await press('vary')).text, /^Vary: /);
});

test('a page that is asleep loses the task, and is told that the file changed', async () => {
  const page = await openPage();
  assert.match((await press('vary')).text, /^Vary: 3 lanes changed/);
  const [, { id }] = page.events.find(([type]) => type === 'task');
  assert.equal((await ask('/take', { id })).status, 409);
  const { revision } = page.events.at(-1)[1];
  assert.equal((await fetch(`${server.url}store`)).headers.get('etag'), revision);
  const { steps } = await (await fetch(`${server.url}device/steps?revision=${encodeURIComponent(revision)}`)).json();
  assert.equal(steps.length, 1);
  assert.deepEqual(lines(steps[0].session), lines(session));
  await page.close();
});

test('before Curve was chosen in Live, Add Knobs and Write say how to do that', async () => {
  // Nothing listens on this port any more.
  const gone = await startSimServer({ port: 0, sim: createSimLive() });
  await gone.close();
  const alone = await startServer({ port: 0, dataDir: path.join(folder, 'new user'), liveUrl: gone.url });
  try {
    for (const action of ['knobs', 'write']) {
      const response = await fetch(`${alone.url}device`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: action }) });
      const { ok, text, adding } = await response.json();
      assert.deepEqual([ok, adding], [false, undefined]);
      assert.match(text, /choose Curve in a row that says None/);
    }
  } finally {
    await alone.close();
  }
});
