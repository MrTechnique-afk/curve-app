// Preview: the knobs follow the lanes while Live plays, and nothing is written. Live, Max and its audio objects are stand-ins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import vm from 'node:vm';
import { buildPatcher } from '../device/build-amxd.mjs';
import { FRAMES, SLOTS, previewBox } from '../device/preview-patcher.mjs';
import { valueAt } from '../engine/curve.mjs';
import { addTarget, newSession, resize } from '../engine/session.mjs';
import { createLink } from '../live/link.mjs';
import { MOST_LANES, piecesOf, previewLanes, steadyPlaces } from '../live/preview.mjs';
import { startServer } from '../server.mjs';
import { startSimServer } from '../sim/server.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { createPagePreview } from '../web/preview.mjs';

const { listenForPreview } = createRequire(import.meta.url)('../device/preview-listener.js');
const code = readFileSync(new URL('../device/curve-preview.js', import.meta.url), 'utf8');
const near = (a, b, most, text) => assert.ok(Math.abs(a - b) <= most, `${text ?? ''} ${a} is not ${b}`);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(check, what) {
  const end = Date.now() + 8000;
  while (Date.now() < end) { if (await check()) return; await wait(10); }
  throw new Error(`Timed out waiting for: ${what}`);
}

// --- A device ---

/** curve-preview.js, with a stand-in for the slots that works as device/preview-patcher.mjs describes them. */
function startScript() {
  const slots = new Map();
  const said = [];
  const timers = [];
  let working = null;
  const slot = (n) => slots.get(n) ?? slots.set(n, { id: 0, values: new Float64Array(FRAMES) }).get(n);
  const context = vm.createContext({
    jsarguments: ['curve-preview.js', 'here-'], arrayfromargs: (args) => Array.from(args), autowatch: 0, inlets: 0, outlets: 0,
    outlet: (n, ...words) => {
      if (n === 0) slot(words[0])[words[1]] = words[2];
      else if (n === 1) said.push(words);
      else working = words[0] === 1;
    },
    LiveAPI: function LiveAPI(_, place) { this.id = /missing/.test(place) ? '0' : String([...place].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 1000003, 7)); this.place = place; },
    Buffer: function Buffer(name) { this.poke = (channel, at, values) => { slot(Number(name.replace('here-', ''))).values.set(values, at); }; },
    Task: function Task(run) { this.cancel = () => { this.isSet = false; }; this.schedule = () => { this.isSet = true; }; this.run = run; timers.push(this); },
  });
  vm.runInContext(code, context);
  context.loadbang();
  const held = () => [...slots].filter(([, { id }]) => id !== 0).map(([n]) => n);
  /** The value of the knob that a slot holds, or null. */
  const knob = (n, position) => {
    const { id, offset, loop, rate, last, values } = slot(n);
    if (id === 0 || !working) return null;
    const at = (((position + offset) % loop) + loop) % loop;
    return values[Math.max(0, Math.min(last, Math.floor(at * rate)))];
  };
  return { context, slot, said, held, knob, silence: () => { if (timers[0].isSet) timers[0].run(); }, isWorking: () => working, send: (word, ...rest) => context[word](...rest) };
}

/** A script and a listener in front of a real Curve server. */
function startDevice(server) {
  const script = startScript();
  const heard = [];
  let listener = null;
  listener = listenForPreview({ port: () => server.port, say: (...words) => { heard.push(words); script.send(...words); while (script.said.length) listener?.hear(...script.said.shift()); } });
  const live = (word, value) => { script.send(word, value); while (script.said.length) listener.hear(...script.said.shift()); };
  return { ...script, heard, live, close: () => listener.close() };
}

// --- The lines ---

const lane = (id, points, more = {}) => ({ id, on: true, points, target: { trackPath: 't1', quantized: false, min: 0, max: 1, ...more } });
const RISE = [{ t: 0, v: 0, bend: 0 }, { t: 16, v: 1, bend: 0 }];

/** The value between straight pieces, as curve-preview.js reads them. */
function between(pieces, t) {
  let i = 0;
  while (i < pieces.length && pieces[i] <= t) i += 2;
  if (i === 0) return pieces[1];
  if (i >= pieces.length) return pieces.at(-1);
  return pieces[i - 1] + ((t - pieces[i - 2]) / (pieces[i] - pieces[i - 2])) * (pieces[i + 1] - pieces[i - 1]);
}

test('straight pieces stay close to every kind of line, and steps stay on the values of the knob', () => {
  const session = resize(newSession(), 16);
  const target = { key: 't1/d1/p1', writeTarget: '1', trackPath: 't1', trackName: 'Bass', devicePath: 't1/d1', deviceName: 'Filter', paramName: 'Cutoff', min: 0, max: 1, quantized: false };
  for (const method of ['drift', 'arcs', 'steps', 'pulses', 'motif', 'wander']) {
    const { points } = addTarget(session, target, { method, seed: 4 }).lanes[0];
    const pieces = piecesOf(points, target);
    for (let t = 0.0131; t < 16; t += 0.0237) near(between(pieces, t), valueAt(points, t), 0.01, `${method} at ${t}:`);
  }
  assert.deepEqual(piecesOf([{ t: 0, v: 0.2 }, { t: 4, v: 0.9, join: 'hold' }], { quantized: true, min: 0, max: 4 }), [0, 0.25, 4, 0.25, 4, 1]);
});

test('each lane gets the place that its track plays, and what Live has already is left to Live', () => {
  const session = { ...newSession(), lengthBeats: 16, destination: { kind: 'session', scene: 0 }, lanes: [lane('a', RISE), lane('b', RISE, { trackPath: 't2' }), { ...lane('c', RISE), on: false }, lane('d', RISE)] };
  const controls = Object.fromEntries(['a', 'b', 'c'].map((id) => [id, { id: '9', path: `path ${id}`, problem: null }]));
  controls.d = { id: '', path: '', problem: 'gone' };
  const show = (places, written = [], s = session) => previewLanes(s, { controls, places: new Map(places), isWritten: (l) => written.includes(l.id) }).lanes.map(({ path: where, loop, offset, start, end }) => [where, loop, offset, start, end]);
  assert.deepEqual(show([]), [['path a', 16, 0, null, null], ['path b', 16, 0, null, null]]);
  assert.deepEqual(show([['t1', { offset: -20, loop: 8 }], ['t2', { offset: -20, loop: 0 }]]), [['path a', 8, 4, null, null], ['path b', 0, -20, null, null]]);
  assert.deepEqual(show([['t1', { offset: 0, loop: 8 }]], ['a', 'b']), [['path b', 16, 0, null, null]], 'the clip of a plays, and that of b does not');
  const arranged = { ...session, destination: { kind: 'arrangement', startBeat: 32 } };
  assert.deepEqual(show([], ['b'], arranged), [['path a', 0, -32, 32, 48]]);
  const many = { ...session, lanes: Array.from({ length: 40 }, () => lane('a', RISE)) };
  assert.equal(previewLanes(many, { controls, places: new Map(), isWritten: () => false }).more, 40 - MOST_LANES);
});

test('a place that Live reports a little late does not move the line', () => {
  const before = new Map([['t1', { offset: 7.99, loop: 8 }], ['t2', { offset: 1, loop: 8 }]]);
  const now = steadyPlaces(new Map([['t1', { offset: 0.005, loop: 8 }], ['t2', { offset: 1.5, loop: 8 }]]), before);
  assert.deepEqual([...now.values()], [{ offset: 7.99, loop: 8 }, { offset: 1.5, loop: 8 }]);
});

test('the place of a clip stays the same while Live plays, also after its loop, and an unwarped clip has none', async () => {
  const time = { now: 0 };
  const sim = createSimLive({ clock: () => time.now });
  const link = createLink((tool, args) => sim.call(tool, args));
  const session = { destination: { kind: 'session', scene: 0 }, lanes: [lane('a', RISE, { trackPath: 't1' }), lane('b', RISE, { trackPath: 't2' })] };
  assert.deepEqual(await link.places(session), { playing: false, places: new Map() });
  await link.play(session);
  const offsets = [];
  for (time.now of [500, 9000, 31000]) {
    const { playing, places } = await link.places(session);
    assert.equal(playing, true);
    offsets.push([...places.values()].map(({ offset, loop }) => [Math.round((((offset % loop) + loop) % loop) * 1000) / 1000 % loop, loop]));
  }
  assert.equal(offsets[0].length, 2);
  assert.deepEqual(offsets[1], offsets[0]);
  assert.deepEqual(offsets[2], offsets[0]);
  assert.equal((await link.places({ ...session, destination: { kind: 'session', scene: 1 } })).places.size, 0);
});

// --- The script in Max ---

const START = ['lane', 1, 'ka', 0, 16, 16, 0, -1, -1, 'live_set', 'tracks', '0', 'devices', '1', 'parameters', '2'];

test('the script holds a knob only while Live plays, and follows the line at Live’s position', () => {
  const s = startScript();
  assert.equal(s.isWorking(), false, 'Max can rest the slots');
  s.send(...START);
  s.send('line', 1, 0, 0, 8, 1);
  s.send('line', 1, 8, 0.5, 16, 0);
  s.send('show', 1);
  assert.deepEqual([s.held(), s.isWorking()], [[], true]);
  s.send('running', 1);
  assert.deepEqual(s.held(), [1]);
  for (const [position, value] of [[4, 0.5], [7.99, 0.999], [8, 0.5], [12, 0.25], [20, 0.5]]) near(s.knob(1, position), value, 0.003, `at ${position}:`);
  s.send('running', 0);
  assert.deepEqual(s.held(), []);
  s.send('running', 1);
  s.send('off');
  assert.deepEqual([s.held(), s.isWorking()], [[], false]);
  s.send('running', 1);
  assert.deepEqual(s.held(), [], 'off stays off');
});

test('in the Arrangement a knob is only held inside the bars of the lane', () => {
  const s = startScript();
  s.send('running', 1);
  s.send('lane', 1, 'ka', 0, 16, 0, -32, 32, 48, 'live_set', 'tracks', '0');
  s.send('line', 1, 0, 0, 16, 1);
  s.send('show', 1);
  const states = [[0, []], [32, [1]], [47.9, [1]], [48, []], [40, [1]]];
  for (const [position, held] of states) { s.send('position', position); assert.deepEqual(s.held(), held, String(position)); }
  near(s.knob(1, 40), 0.5, 0.003);
  assert.deepEqual(s.said.filter(([word]) => word === 'state').map((words) => words.slice(1)), [[1, 0], [1, 1], [1, 0], [1, 1]]);
});

test('a changed line keeps hold of its knob, another knob is taken, and silence lets everything go', () => {
  const s = startScript();
  s.send('running', 1);
  s.send(...START);
  s.send('line', 1, 0, 0, 16, 0);
  s.send('show', 1);
  const { id } = s.slot(1);
  s.send(...START);
  s.send('line', 1, 0, 1, 16, 1);
  s.send('show', 1);
  assert.deepEqual([s.slot(1).id, s.knob(1, 3)], [id, 1]);
  s.send(...START.slice(0, 2), 'kb', ...START.slice(3, -1), '7');
  s.send('line', 1, 0, 1, 16, 1);
  s.send('show', 1);
  assert.notEqual(s.slot(1).id, id);
  s.send('alive');
  s.silence();
  assert.deepEqual(s.held(), []);
  s.said.length = 0;
  s.send('lane', 2, 'kc', 0, 16, 16, 0, -1, -1, 'live_set', 'missing');
  s.send('show', 2);
  assert.deepEqual([s.held(), s.said[0]], [[], ['lost', 2]]);
});

test('a long lane fits in the memory of a slot', () => {
  const s = startScript();
  s.send('running', 1);
  s.send('lane', 1, 'ka', 0, 512, 512, 0, -1, -1, 'live_set');
  s.send('line', 1, 0, 0, 512, 1);
  s.send('show', 1);
  assert.ok(s.slot(1).last < FRAMES);
  for (const beat of [1, 256, 511]) near(s.knob(1, beat), beat / 512, 0.001);
});

// --- The objects in Max ---

test('every wire in the device joins an outlet to an inlet that is there, and each slot has its own memory', () => {
  assert.equal(SLOTS, MOST_LANES);
  assert.match(code, new RegExp(`FRAMES = ${FRAMES};`));
  const names = [];
  const check = ({ boxes, lines }) => {
    const byId = new Map(boxes.map(({ box }) => [box.id, box]));
    assert.equal(byId.size, boxes.length);
    for (const { patchline: { source, destination } } of lines) {
      assert.ok(source[1] < byId.get(source[0])?.numoutlets, `${source}`);
      assert.ok(destination[1] < byId.get(destination[0])?.numinlets, `${destination}`);
    }
    for (const { box } of boxes) {
      if (box.text?.startsWith('buffer~')) names.push(box.text.split(' ')[1]);
      if (box.text?.startsWith('live.remote~')) assert.equal(box.saved_object_attributes._persistence, 0);
      if (!box.patcher) continue;
      for (const kind of ['inlet', 'outlet']) assert.equal(box.patcher.boxes.filter((b) => b.box.maxclass === kind).length, box[`num${kind}s`], box.text);
      check(box.patcher);
    }
  };
  check(buildPatcher().patcher);
  assert.equal(new Set(names).size, SLOTS);
  assert.ok(previewBox('x', [0, 0, 1, 1]).box.patcher.boxes.some(({ box }) => box.text === 'js curve-preview.js ---curve-preview-'));
});

// --- Together ---

let sim;
let live;
let server;
let folder;
let session;
let device;
const file = () => path.join(folder, 'curve.json');
const save = (value) => writeFile(file(), JSON.stringify(value));
const saved = async () => JSON.parse(await readFile(file(), 'utf8'));
const post = async (address, body) => (await fetch(new URL(address, server.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const press = (action, sure) => post('/device', { do: action, ...(sure !== undefined && { sure }) });
const turnOn = (s = session, written = []) => post('/preview', { on: true, session: s, written });

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'curve-preview-'));
  sim = createSimLive();
  live = await startSimServer({ port: 0, sim });
  server = await startServer({ port: 0, dataDir: folder, liveUrl: live.url });
  const link = createLink((tool, args) => sim.call(tool, args));
  const targets = (await link.targets('t1/d1')).filter((t) => !t.quantized).slice(0, 3);
  session = targets.reduce((s, target) => addTarget(s, target, { method: 'drift' }), resize(newSession(), 16));
});
after(async () => {
  device?.close();
  await server.close();
  await live.close();
  await rm(folder, { recursive: true, force: true });
});
beforeEach(async () => {
  await sim.call('ppal-playback', { action: 'stop' });
  await post('/preview', { on: false });
  await save({ version: 1, session, ui: {} });
});

test('without the device Preview says what to do', async () => {
  const answer = await turnOn();
  assert.deepEqual([answer.ok, answer.on], [false, false]);
  assert.match(answer.text, /needs the Curve device/);
  assert.match((await press('preview')).text, /needs the Curve device/);
});

test('the button moves the knobs without changing the Set, a reroll is heard at once, and the button puts them back', async () => {
  device = startDevice(server);
  await until(() => device.heard.length, 'the device listens');
  const before = JSON.stringify(sim.state);
  const answer = await press('preview');
  assert.equal(answer.ok, true, answer.text);
  assert.match(answer.text, /Press play in Live.*Nothing is written until you press Write/);
  await until(() => device.isWorking(), 'the lanes');
  device.live('running', 1);
  assert.deepEqual(device.held(), [1, 2, 3]);
  const follows = (s) => s.lanes.every((l, i) => [0.5, 6.2, 15.4].every((t) => Math.abs(device.knob(i + 1, t + 32) - valueAt(l.points, t)) < 0.02));
  assert.ok(follows(session));
  const settings = async () => (await fetch(`${server.url}device/settings`)).json();
  assert.equal((await settings()).preview, true);

  device.heard.length = 0;
  await press('steps');
  const next = (await saved()).session;
  assert.notDeepEqual(next.lanes[0].points, session.lanes[0].points);
  await until(() => device.heard.filter(([word]) => word === 'show').length === 3, 'the new lines');
  assert.ok(follows(next));
  assert.ok(!device.heard.some(([word]) => ['off', 'hold', 'clear'].includes(word)), 'no knob is let go for that');
  assert.equal(JSON.stringify(sim.state), before, 'nothing changed in Live');

  assert.match((await press('preview')).text, /back at their own values/);
  await until(() => !device.isWorking(), 'the end');
  assert.deepEqual([device.held(), (await settings()).preview], [[], false]);
});

test('the device lets go before a write begins, and what was written is left to Live', async () => {
  await turnOn();
  await until(() => device.isWorking(), 'the lanes');
  device.live('running', 1);
  const heldAtWrite = [];
  const { call } = sim;
  const realRequest = sim.request;
  sim.request = (tool, args) => { if (/create-clip|update-clip/.test(tool)) heldAtWrite.push(device.held().length); return realRequest(tool, args); };
  sim.call = async (tool, args, options) => { if (/create-clip|update-clip/.test(tool)) heldAtWrite.push(device.held().length); return call(tool, args, options); };
  try {
    let result = await press('write', '');
    if (result.outcome === 'ask') result = await press('write', result.key);
    assert.equal(result.ok, true, result.text);
  } finally { sim.request = realRequest; sim.call = call; }
  assert.ok(heldAtWrite.length > 0);
  assert.ok(heldAtWrite.every((n) => n === 0), String(heldAtWrite));
  await until(() => device.held().length === 3, 'the knobs follow again, because the clip does not play');
  await sim.call('ppal-playback', { action: 'play-scene', path: 's0' });
  await until(() => device.held().length === 0, 'Live plays the clip itself');
  await press('reroll');
  await until(() => device.held().length === 3, 'a changed line is heard from Curve');
});

test('a question before a write leaves Preview on', async () => {
  sim.setSwitches({});
  const arranged = { ...session, destination: { kind: 'arrangement', startBeat: 0 } };
  await save({ version: 1, session: arranged, ui: {} });
  assert.equal((await press('preview')).ok, true);
  const answer = await press('write', '');
  if (answer.outcome === 'ask') assert.equal((await (await fetch(`${server.url}preview`)).json()).on, true);
});

test('Auto and Preview turn each other off', async () => {
  await save({ version: 1, session, ui: { autoWrite: true, autoPlace: '' } });
  assert.match((await press('preview')).text, /Auto is off now/);
  assert.equal((await saved()).ui.autoWrite, false);
  await press('auto');
  assert.equal((await (await fetch(`${server.url}preview`)).json()).on, false);
  await until(() => !device.isWorking(), 'the knobs are free');
});

test('a second device takes over, and Preview ends when the last one is gone', async () => {
  await turnOn();
  await until(() => device.isWorking(), 'the lanes');
  const second = startDevice(server);
  await until(() => second.isWorking() && !device.isWorking(), 'the newest device has them');
  second.close();
  await until(() => device.isWorking(), 'the first one again');
  device.close();
  await until(async () => !(await (await fetch(`${server.url}preview`)).json()).on, 'off');
  await until(() => !device.isWorking(), 'the device let go itself');
});

test('a device whose Preview part is gone gets nothing, and the text says so', async () => {
  const silent = listenForPreview({ port: () => server.port, say: () => {} });
  try {
    await until(async () => !/needs the Curve device/.test((await turnOn()).text), 'the device listens');
    const answer = await turnOn();
    assert.deepEqual([answer.ok, answer.on], [false, false]);
    assert.match(answer.text, /does not answer.*The other buttons work without it/);
  } finally { silent.close(); }
});

test('an open window does not replace the lanes of the check', async () => {
  const own = startDevice(server);
  try {
    await until(async () => (await post('/preview', { on: true, session, written: [], alone: true })).ok, 'Preview is on');
    await until(() => own.isWorking(), 'the lanes');
    own.heard.length = 0;
    const others = { ...session, lanes: session.lanes.map((l, i) => ({ ...l, points: session.lanes[(i + 1) % 3].points })) };
    await post('/preview', { session: others, written: [] });
    await wait(100);
    assert.ok(!own.heard.some(([word]) => word === 'lane'));
    await post('/preview', { session: others, written: [], alone: true });
    await until(() => own.heard.some(([word]) => word === 'lane'), 'lines from the check itself');
  } finally {
    await post('/preview', { on: false });
    own.close();
  }
});

test('broken events and errors in Max do not end the script, and the knobs are let go', async () => {
  const events = ['event: lanes\ndata: {"lanes": [\n\n', 'event: lanes\ndata: {}\n\n', 'event: lanes\ndata: {"lanes":[{"id":"a"}]}\n\n', 'event: hold\ndata: null\n\n'];
  for (const event of events) {
    const broken = createServer((request, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(event); });
    await new Promise((resolve) => { broken.listen(0, '127.0.0.1', resolve); });
    const heard = [];
    const problems = [];
    const listener = listenForPreview({ port: () => broken.address().port, say: (...words) => { heard.push(words[0]); }, onProblem: (error) => problems.push(error) });
    await until(() => problems.length, event);
    assert.equal(heard.at(-1), 'off', event);
    listener.close();
    broken.closeAllConnections();
    await new Promise((resolve) => { broken.close(resolve); });
  }
  for (const say of [() => { throw new Error('Max'); }, () => Promise.reject(new Error('Max'))]) {
    const problems = [];
    const listener = listenForPreview({ port: () => server.port, say, onProblem: (error) => problems.push(error.message) });
    await until(() => problems.length, 'the error is caught');
    assert.equal(problems[0], 'Max');
    listener.close();
  }
});

test('wrong requests are refused', async () => {
  assert.match((await post('/preview', { on: true })).error, /no lanes/);
  assert.equal((await fetch(`${server.url}preview/nothing`)).status, 404);
  assert.equal((await fetch(`${server.url}preview`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://example.com' }, body: '{}' })).status, 403);
});

test('the page sends the newest lines only, and nothing while Preview is off', async () => {
  const posts = [];
  const states = [];
  const page = createPagePreview({ onChange: ({ on }) => states.push(on), post: async (address, body) => { posts.push(body); return { ok: true, on: body.on !== false, text: 'text' }; } });
  page.show({ n: 0 }, []);
  assert.equal(posts.length, 0);
  await page.start({ n: 0 }, []);
  page.show({ n: 0 }, []);
  for (let n = 1; n < 6; n += 1) page.show({ n }, []);
  await wait(250);
  assert.deepEqual(posts.map(({ session: s }) => s.n), [0, 1, 5]);
  await page.stop();
  page.show({ n: 9 }, []);
  assert.equal(posts.length, 4);
  assert.deepEqual(states, [true, false]);
});
