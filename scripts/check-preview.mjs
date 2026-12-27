// Checks Preview in the real Live, with the Curve that is installed and its device. Have a new Set open that was never saved
// and has no clips, with the Curve device in it. Tracks and devices from a template may be there, and one needs a knob.
//
//   node scripts/check-preview.mjs           everything that needs nobody at the computer
//   node scripts/check-preview.mjs delete    turns Preview on and waits until somebody deletes the Curve device
//
// It moves knobs of one track, writes automation there and undoes it, and shows at the end that the Set is as it was.
import { createRequire } from 'node:module';
import { valueAt } from '../engine/curve.mjs';
import { addTarget, newSession, resize } from '../engine/session.mjs';
import { createHttpCall, createLink } from '../live/link.mjs';
import { createScriptClient } from '../remote-script.mjs';

const { findCurve } = createRequire(import.meta.url)('../device/find-curve.js');
const DEVICE = 'Curve';
const AUTOMATION = { 0: 'none', 1: 'on', 2: 'paused' };
/** Fractions of the knob's range, on average. */
const CLOSE = 0.03;
const LATEST_BEATS = 0.25;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const DELETING = process.argv[2] === 'delete';

let wrong = 0;
const print = (text) => console.log(text);
function check(isRight, text) { if (!isRight) wrong += 1; print(`${isRight ? 'OK   ' : 'WRONG'} ${text}`); return isRight; }
class Stop extends Error {}

// --- Curve and Live ---

async function postJson(address, body) {
  const response = await fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return response.json();
}
/** Straight to Curve's control surface, so that Live can be read while Curve is stopped. */
const client = createScriptClient();
const live = createLink(async (tool, args) => {
  const { status, body } = await client.ask(tool, args, 30000);
  if (status !== 200) throw Object.assign(new Error(body.error ?? `Live answered ${status}`), { status, body });
  return body;
});
async function read(operations) {
  const { status, body } = await client.ask('ppal-live-api', { path: 'live_set', operations }, 30000);
  if (status !== 200) throw new Error(body.error ?? `Live answered ${status}`);
  return (typeof body.result === 'string' ? JSON.parse(body.result) : body.result).results;
}
const get = (property) => ({ type: 'get-property', property });

let url;
let curve;
async function findPreview() {
  for (let i = 0; i < 60; i += 1) {
    const port = process.env.CURVE_PORT ?? await findCurve();
    if (port) {
      url = `http://127.0.0.1:${port}/`;
      const answer = await fetch(`${url}preview`).then((reply) => reply.ok && reply.json(), () => null);
      if (answer === false) throw new Stop('This Curve has no Preview. Update it first.');
      if (answer) {
        curve = createLink(createHttpCall({ baseUrl: `${url}live` }), { letGo: () => postJson(`${url}preview/hold`, {}) });
        return;
      }
    }
    await wait(500);
  }
  throw new Stop('Curve does not run. The Curve device in the Set starts it.');
}

/** Only a new Set, because the check writes and undoes. */
async function refuseUnlessNew() {
  const [name, file] = await Promise.all(['name', 'file_path'].map((property) => read([get(property)]).then(([text]) => text ?? null, () => null)));
  const [tracks] = await read([children('tracks')]);
  const problems = [];
  // Neither is there when this Live does not tell them, and then nobody knows whose Set it is.
  if (name === null && file === null) problems.push('Live does not say whether it was saved.');
  if (name || file) problems.push(`It was saved before${name ? ` as ${name}` : ''}.`);
  const trackIds = tracks.map(idIn);
  for (const [trackName, slots, arranged] of await readMany(trackIds, [get('name'), children('clip_slots'), children('arrangement_clips')])) {
    const inSlots = (await readMany(slots.map(idIn), [get('has_clip')])).filter((slot) => Number(slot?.[0]) === 1).length;
    // The slots of a group track say that they have a clip only when a track in the group has one, which is found there too.
    if (inSlots || arranged.length) problems.push(`The track ${trackName} has clips.`);
  }
  if (problems.length) throw new Stop(`This is not a new Set without clips, so nothing was done. ${problems.join(' ')} Open a new Set in Live, drag the Curve device into it, and try again.`);
}

// --- What must stay as it is ---

const idIn = (text) => String(text).replace('id ', '');
const children = (property) => ({ type: 'get-child-ids', property });
/** Reads the same of many objects. @returns {Promise<any[][]>} */
async function readMany(objectIds, operations) {
  const size = Math.floor(450 / (operations.length + 1));
  const found = [];
  for (let i = 0; i < objectIds.length; i += size) {
    const part = objectIds.slice(i, i + size);
    const results = await read(part.flatMap((id) => [{ type: 'set-id', value: id }, ...operations]));
    part.forEach((id, k) => {
      const own = results.slice(k * (operations.length + 1), (k + 1) * (operations.length + 1));
      // Live ignores the id of an object that is gone and keeps the one before it.
      found.push(idIn(own[0]) === id ? own.slice(1) : null);
    });
  }
  return found;
}

/** Every track, device and knob, apart from the Curve device. @returns {Promise<{things:string[], knobs:Map<string, object>}>} */
async function everything() {
  const things = [];
  const knobs = new Map();
  const [tracks, returns, [main]] = await read([children('tracks'), children('return_tracks'), children('master_track')]);
  const trackIds = [...tracks, ...returns, main].map(idIn);
  const names = (await readMany(trackIds, [get('name')])).map(([name]) => String(name));
  const add = async (ids, name) => {
    const values = await readMany(ids, [get('name'), get('value'), get('automation_state')]);
    ids.forEach((id, i) => { if (values[i]) knobs.set(id, { name: `${name} › ${values[i][0]}`, value: Number(values[i][1]), state: Number(values[i][2]) }); });
  };
  const addDevices = async (ids, where) => {
    for (const [i, found] of (await readMany(ids, [get('name'), children('parameters'), children('chains')])).entries()) {
      const [device, parameters, chains] = found ?? [];
      if (!found || device === DEVICE) continue;
      const name = `${where} › ${device}`;
      things.push(`${ids[i]} ${name}`);
      await add(parameters.map(idIn), name);
      for (const [k, chain] of (await readMany(chains.map(idIn), [children('devices')])).entries()) await addDevices(chain[0].map(idIn), `${name} chain ${k + 1}`);
    }
  };
  for (const [i, id] of trackIds.entries()) {
    things.push(`${id} ${names[i]}`);
    const [[devices, [mixer]]] = await readMany([id], [children('devices'), children('mixer_device')]);
    await addDevices(devices.map(idIn), names[i]);
    if (!mixer) continue;
    const [parts] = await readMany([idIn(mixer)], [children('volume'), children('panning'), children('sends')]);
    await add(parts.flat().map(idIn), `${names[i]} mixer`);
  }
  return { things, knobs };
}

const hasMoved = (a, b) => !b || a.state !== b.state || (a.state !== 1 && Math.abs(a.value - b.value) > 1e-4 * Math.max(1, Math.abs(a.value)));
let atStart;
/** Some knobs move by themselves while Live plays, for example under an LFO. Those are found first, by playing without Preview. */
async function rememberEverything() {
  const first = await everything();
  await playOnce({ destination: ARRANGEMENT(), meter, lanes });
  const before = await everything();
  atStart = { before, restless: new Set([...first.knobs].filter(([id, knob]) => hasMoved(knob, before.knobs.get(id))).map(([id]) => id)) };
}

async function checkEverything() {
  const { before, restless } = atStart;
  const after = await everything();
  check(JSON.stringify(after.things) === JSON.stringify(before.things), `The tracks and devices are the same (${before.things.length})`);
  const moved = [...before.knobs].filter(([id, knob]) => !restless.has(id) && hasMoved(knob, after.knobs.get(id)));
  const show = ([id, { name, value, state }]) => { const now = after.knobs.get(id); return `${name} was ${value} (${AUTOMATION[state]}) and is ${now ? `${now.value} (${AUTOMATION[now.state]})` : 'gone'}`; };
  check(!moved.length, `${moved.length ? `${moved.length} of ` : ''}${before.knobs.size - restless.size} knobs in the Set${moved.length ? ` changed: ${moved.slice(0, 10).map(show).join('; ')}` : ' and their automation are as before'}`);
  if (restless.size) print(`      Left out, because they also move without Preview: ${[...restless].slice(0, 10).map((id) => before.knobs.get(id)?.name).join(', ')}${restless.size > 10 ? ` and ${restless.size - 10} more` : ''}`);
}

let meter;
let marker = 0;
/** Playing from a place in the Arrangement moves Live's own start marker there. */
async function restoreMarker() {
  await live.play({ destination: ARRANGEMENT(marker), meter });
  await live.stop();
  await wait(300);
}

// --- Knobs ---

let lanes = [];
let controls = {};
/** Live's position, and every knob, at one moment. */
async function look() {
  const results = await read([get('current_song_time'), ...lanes.flatMap(({ id }) => [{ type: 'set-id', value: controls[id].id }, get('value'), get('automation_state')])]);
  return { at: Date.now(), time: Number(results[0]), knobs: lanes.map((_, i) => ({ value: Number(results[2 + i * 3]), state: Number(results[3 + i * 3]) })) };
}
const share = ({ target: { min, max } }, value) => (value - min) / (max - min);
const around = (value, length) => ((value % length) + length) % length;
const nameOf = (lane) => lane.target.paramName;

const sessionWith = (recipe, seed, destination, only = lanes) => ({
  ...only.reduce((s, { target }, i) => addTarget(s, target, { method: target.quantized ? 'steps' : recipe, seed: seed + i }), resize({ ...newSession(), meter, destination }, 16)),
});
const ARRANGEMENT = (startBeat = 0) => ({ kind: 'arrangement', startBeat });
const SCENE = { kind: 'session', scene: 0 };

/** The smallest average difference of a knob from a line within a short time. */
function compare(points, i, looks, beatOf) {
  const { quantized, min, max } = lanes[i].target;
  const line = (t) => { const v = valueAt(points, t); return quantized ? Math.round(v * (max - min)) / (max - min) : v; };
  let best = { off: Infinity, shift: 0 };
  for (let shift = -LATEST_BEATS; shift <= LATEST_BEATS; shift += 0.01) {
    const all = looks.map(({ time, knobs }) => [beatOf(time) + shift, share(lanes[i], knobs[i].value)]).filter(([t]) => t >= 0 && t < 16);
    const off = all.length ? all.reduce((sum, [t, v]) => sum + Math.abs(line(t) - v), 0) / all.length : Infinity;
    if (off < best.off) best = { off, shift };
  }
  return best;
}

function checkFollowing(what, session, looks, beatOf = (time) => time - session.destination.startBeat) {
  const all = session.lanes.map((lane) => ({ lane, ...compare(lane.points, lanes.findIndex((l) => l.target.key === lane.target.key), looks, beatOf) }));
  const bad = all.filter(({ off }) => !(off < CLOSE));
  const show = ({ lane, off, shift }) => `${nameOf(lane)} ${off === Infinity ? 'was never seen there' : `${(off * 100).toFixed(1)}% off at ${shift.toFixed(2)} beats`}`;
  check(!bad.length, `${what}: ${all.map(show).join(', ')} (${looks.length} looks)`);
}

async function watch(ms) {
  const looks = [];
  for (const end = Date.now() + ms; Date.now() < end;) { looks.push(await look()); await wait(30); }
  return looks;
}

const preview = async (session) => {
  const answer = await postJson(`${url}preview`, session ? { on: true, session, written: [], alone: true } : { on: false });
  if (session && !answer.ok) throw new Stop(`Preview did not start. ${answer.text ?? answer.error}`);
  await wait(400);
};
const change = (session) => postJson(`${url}preview`, { session, written: [], alone: true });

/** A knob whose automation is on has the value of its line, wherever Live is, so only the state counts. */
function checkBack(what, before, after) {
  const bad = lanes.filter((lane, i) => {
    const [was, is] = [before.knobs[i], after.knobs[i]];
    return was.state !== is.state || (was.state !== 1 && Math.abs(share(lane, was.value) - share(lane, is.value)) > 1e-4);
  });
  const show = (lane) => { const i = lanes.indexOf(lane); return `${nameOf(lane)} was ${before.knobs[i].value} (automation ${AUTOMATION[before.knobs[i].state]}) and is ${after.knobs[i].value} (${AUTOMATION[after.knobs[i].state]})`; };
  check(!bad.length, `${what}: ${bad.length ? bad.map(show).join('; ') : 'every knob and its automation are as before'}`);
}

/** The writes that are still in Live, the newest last. */
const writes = [];
async function undoWrites() {
  while (writes.length) {
    const { ok, message } = await curve.undo(writes.pop());
    if (!ok) print(`      ${message}`);
  }
}

async function write(session) {
  const plan = await curve.plan(session);
  if (plan.blocked.length) print(`      Not possible: ${plan.blocked.map(({ reason }) => reason).join(' ')}`);
  const report = await curve.write(plan, { confirm: true });
  writes.push(report);
  return !plan.blocked.length && !report.failed?.length;
}

/** Playing can change by itself what is automated, for example when a clip starts. So the look before Preview comes after this. */
async function playOnce(session) {
  await live.play(session);
  await wait(1200);
  await live.stop();
  await wait(400);
  return look();
}

// --- The parts of the check ---

async function inTheArrangement() {
  const [first, second] = [sessionWith('drift', 1, ARRANGEMENT()), sessionWith('arcs', 50, ARRANGEMENT())];
  const before = await look();
  await preview(first);
  await live.play(first);
  await wait(500);
  checkFollowing('Knobs follow in the Arrangement', first, await watch(3500));
  await change(second);
  await wait(400);
  checkFollowing('Changed lines are heard at once', second, await watch(1500));
  await live.play(sessionWith('drift', 1, ARRANGEMENT(9)));
  await wait(400);
  checkFollowing('After a jump', second, await watch(1800));
  await preview(null);
  const playing = await look();
  checkBack('After Preview, while Live still plays', before, playing);
  await live.stop();
  await wait(300);
  checkBack('After Preview, with Live stopped', before, await look());
}

async function withAutomation() {
  const [old, next] = [sessionWith('arcs', 90, ARRANGEMENT(), lanes.slice(0, 1)), sessionWith('drift', 130, ARRANGEMENT())];
  await preview(next);
  await live.play(next);
  await wait(600);
  check(await write(old), 'Writing while Preview is on');
  await wait(2000);
  const { knobs } = await look();
  check(knobs[0].state !== 0, 'The written automation is in Live');
  await preview(null);
  await live.stop();
  await wait(300);
  const before = await playOnce(next);
  check(before.knobs[0].state === 1, 'The automation is on before Preview');
  await preview(next);
  await live.play(next);
  await wait(500);
  checkFollowing('Knobs with automation follow Preview', next, await watch(3000));
  await preview(null);
  await live.play(next);
  await wait(500);
  const looks = await watch(3000);
  checkFollowing('Then the automation plays again by itself', { ...old, lanes: old.lanes.slice(0, 1) }, looks);
  await live.stop();
  await wait(300);
  await undoWrites();
}

async function inAClip() {
  const [written, next] = [sessionWith('arcs', 170, SCENE), sessionWith('drift', 210, SCENE)];
  check(await write({ ...written, lanes: written.lanes.slice(1, 2) }), 'Writing into a new Session clip');
  const before = await playOnce(next);
  await preview(next);
  await live.play(next);
  await wait(1500);
  const { places } = await live.places(next);
  const place = places.get(lanes[0].target.trackPath);
  if (check(Boolean(place), 'The Session clip plays')) checkFollowing('Knobs follow the position in the clip', next, await watch(5000), (time) => around(time + place.offset, place.loop || 16));
  await preview(null);
  await live.stop();
  await wait(500);
  const after = await look();
  checkBack('After Preview in a clip', before, after);
  await undoWrites();
}

/** Undo takes back one step at a time. When a write is gone after as many steps with Preview as without, Preview made none. */
async function undoSteps() {
  const trackId = lanes[0].target.trackId ?? (await read([{ type: 'get-child-ids', property: 'tracks' }]))[0][Number(lanes[0].target.trackPath.slice(1))].replace('id ', '');
  const place = ARRANGEMENT(64);
  const session = sessionWith('drift', 250, place, [lanes[1]]);
  const shape = async () => JSON.stringify([(await read([{ type: 'set-id', value: String(trackId) }, { type: 'get-child-ids', property: 'arrangement_clips' }]))[1].length, (await look()).knobs[1].state]);
  const count = async (most, between) => {
    const before = await shape();
    if (!await write(session) || await shape() === before) return 'nothing written';
    await between();
    writes.length = 0; // It is undone here, one step at a time.
    for (let steps = 1; steps <= most; steps += 1) {
      await client.ask('ppal-manage', { action: 'undo', steps: 1 }, 30000);
      await wait(200);
      if (await shape() === before) return steps;
    }
    return `more than ${most}`;
  };
  const play = async () => { await live.play(session); await wait(1500); await live.stop(); await wait(500); };
  const without = await count(8, play);
  const withPreview = await count(Number.isInteger(without) ? without + 4 : 8, async () => {
    for (const seed of [300, 350]) {
      const lines = sessionWith('drift', seed, ARRANGEMENT(64));
      await preview(lines);
      await play();
      await preview(null);
    }
  });
  check(Number.isInteger(without) && without === withPreview, `Preview adds no steps to Undo. Steps to undo a write: ${without} without Preview, ${withPreview} with it`);
}

async function withoutCurve() {
  const session = sessionWith('drift', 400, ARRANGEMENT(32));
  const before = await playOnce(session);
  await preview(session);
  await live.play(session);
  await wait(1000);
  checkFollowing('Knobs follow before Curve stops', session, await watch(1500));
  const reply = await postJson(`${url}quit`, {});
  if (!reply.ok) { print(`      Left out: ${reply.error}`); await preview(null); await live.stop(); return; }
  const from = Date.now();
  let after;
  do { await wait(100); after = await look(); } while (Date.now() - from < 8000 && before.knobs.some(({ value, state }, i) => state !== after.knobs[i].state || (state !== 1 && Math.abs(value - after.knobs[i].value) > 1e-4)));
  checkBack(`After Curve stopped (${Date.now() - from} ms)`, before, after);
  await live.stop();
  await findPreview();
  check(true, 'The device started Curve again');
}

async function deleted() {
  const session = sessionWith('drift', 500, ARRANGEMENT(32));
  const before = await playOnce(session);
  await preview(session);
  await live.play(session);
  await wait(1000);
  checkFollowing('Knobs follow before the device is deleted', session, await watch(1500));
  print(`\nNow delete the device "${DEVICE}" in Live. Waiting for up to 10 minutes.`);
  const count = async () => (await live.readSet()).tracks.flatMap(({ devices }) => devices).filter(({ name }) => name === DEVICE).length;
  const devices = await count();
  for (const end = Date.now() + 600000; await count() >= devices;) {
    if (Date.now() > end) { await preview(null); await live.stop(); throw new Stop('The device was not deleted.'); }
    await wait(500);
  }
  await wait(1000);
  checkBack('After the device was deleted', before, await look());
  await restoreMarker();
  await checkEverything();
}

// --- Start ---

/** Up to three knobs of one track's devices and its volume, pan and first send. */
async function chooseKnobs(set) {
  const usable = set.tracks.filter(({ automatable }) => automatable);
  let best = [];
  for (const track of usable) {
    const inDevices = [];
    for (const { path, name, depth } of track.devices) {
      if (depth > 0 || name === DEVICE) continue;
      try { inDevices.push(...(await live.targets(path)).filter(({ paramName }) => paramName !== 'Device On')); } catch (error) { if (error.name !== 'LinkError') throw error; }
    }
    if (!inDevices.length) continue;
    const mixer = await live.mixerTargets(track.path).catch(() => []);
    const smooth = inDevices.filter(({ quantized }) => !quantized);
    const chosen = [smooth[0], mixer.find(({ key }) => key.endsWith('/pan')), ...smooth.slice(1, 3), inDevices.find(({ quantized }) => quantized),
      ...['volume', 'send0'].map((end) => mixer.find(({ key }) => key.endsWith(`/${end}`)))].filter(Boolean);
    const isOpen = await live.controls({ lanes: chosen.map((target, i) => ({ id: String(i), on: true, target })) });
    const free = chosen.filter((_, i) => isOpen[i].path);
    if (track.kind === 'midi' && free.length > best.length) best = free;
    if (best.length >= 6) break;
  }
  if (best.length < 3) throw new Stop('No MIDI track in this Set has an instrument or effect with knobs that can be automated. Add one, for example Simpler and Auto Filter, and try again.');
  return best;
}

async function start() {
  await findPreview();
  const { live: version, problems } = await live.status();
  if (!version) throw new Stop(problems.join(' '));
  await refuseUnlessNew();
  const set = await live.readSet();
  ({ meter } = set);
  [marker] = (await read([get('start_time')])).map((value) => Number(value) || 0);
  const chosen = await chooseKnobs(set);
  lanes = chosen.reduce((s, target) => addTarget(s, target, { method: 'drift', seed: 1 }), resize(newSession(), 16)).lanes;
  controls = await live.controls({ lanes });
  // When Preview does not work at all, the rest is not worth trying.
  await preview(sessionWith('drift', 1, ARRANGEMENT()));
  await preview(null);
  print('Reading all the tracks. A large Set takes a while.');
  await rememberEverything();
  print(`Live ${version}. Knobs on ${lanes[0].target.trackName}: ${lanes.map(nameOf).join(', ')}.\n`);
}

async function part(title, run) {
  print(title);
  try { await run(); } catch (error) {
    if (error instanceof Stop && DELETING) throw error;
    check(false, `This part ended early. ${error.stack ?? error}`);
    await preview(null).catch(() => {});
    await live.stop().catch(() => {});
  }
  print('');
}

try {
  await start();
  if (DELETING) await part('Deleting the device', deleted);
  else {
    await part('1. In the Arrangement', inTheArrangement);
    await part('2. Steps in Undo', undoSteps);
    await part('3. With automation', withAutomation);
    await part('4. In a Session clip', inAClip);
    await part('5. When Curve stops', withoutCurve);
    await part('6. The rest of the Set', async () => { await undoWrites(); await restoreMarker(); await checkEverything(); });
  }
  print(wrong ? `${wrong} WRONG.` : 'Everything is OK.');
} catch (error) {
  print(error instanceof Stop ? error.message : error.stack);
  wrong += 1;
  if (url && !DELETING) await preview(null).catch(() => {});
}
process.exit(wrong ? 1 : 0);
