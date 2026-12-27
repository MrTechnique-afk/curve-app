// Live is closed and opened again with the same Set: every object gets another number. Curve still knows what clips had. See README.md.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { addTarget, newSession } from '../engine/session.mjs';
import { createHttpCall, createLink } from '../live/link.mjs';
import { createRemoteKeeper } from '../live/originals.mjs';
import { startServer } from '../server.mjs';
import { startCurveScript, whyNoPython } from './python.mjs';
import { liveSet } from './set.mjs';

const skip = whyNoPython();
if (skip) console.log(skip);
const dataDir = mkdtempSync(path.join(tmpdir(), 'curve-restart-'));
const PORT = 3394;
let script;
let curve;
/** Curve, which keeps in its server what clips had. */
let link;
/** The person at work in Live. What this link writes is not Curve's. */
let person;

async function openCurve() {
  curve = await startServer({ port: 0, liveUrl: script.url, dataDir });
  const call = createHttpCall({ baseUrl: `${curve.url}live` });
  link = createLink(call, { keeper: createRemoteKeeper({ fetch: (address, options) => fetch(new URL(address, curve.url), options) }) });
  person = createLink(call);
}
async function restart({ andCurve = true } = {}) {
  await script.stopScript();
  // The control surface numbers its objects from the second in which it starts.
  await new Promise((done) => { setTimeout(done, 1100); });
  script = await startCurveScript({ port: PORT, sameLive: script.live, tick: 0.01 });
  if (andCurve) { await curve.close(); await openCurve(); }
}

before(async () => {
  if (skip) return;
  script = await startCurveScript({ port: PORT, live: liveSet, tick: 0.01 });
  await openCurve();
});
after(async () => {
  if (skip) return;
  await curve.close();
  script.close();
  rmSync(dataDir, { recursive: true, force: true });
  setImmediate(() => process.exit());
});
beforeEach(() => {
  if (skip) return;
  script.live.setUp((state) => {
    state.tracks[0].slots.forEach((slot, i) => { slot.clip = i < 3 ? script.live.newClip(1, { name: 'Mine', loopEnd: 16, endMarker: 16 }) : null; });
  });
});

const line = (...heights) => heights.map((v, i) => ({ t: (i * 16) / (heights.length - 1), v, join: 'line' }));
const targets = async () => (await link.targets('t0')).slice(0, 2);
async function put(by, scene, ...lines) {
  let session = newSession({ lengthBeats: 16, destination: { kind: 'session', scene } });
  for (const target of (await targets()).slice(0, lines.length)) session = addTarget(session, target);
  session = { ...session, lanes: session.lanes.map((lane, i) => ({ ...lane, points: lines[i] })) };
  const report = await by.write(await by.plan(session));
  assert.ok(report.ok, JSON.stringify(report.writes));
  return report;
}
const linesIn = async (scene) => (await link.clipAutomation(`t0/s${scene}`).catch(() => ({ lanes: [] }))).lanes.map(({ target, points }) => [target.key, points]);
const listed = async () => (await link.changedClips()).map(({ clip, originals }) => [clip.path, originals.length]);
async function putAllBack() {
  const { problems } = await link.putBack(await link.changedClips());
  assert.deepEqual(problems, []);
}

const OWN = line(0.2, 0.9, 0.4);
const FIRST = line(1, 0.1, 0.8, 0);
const SECOND = line(0, 0.7, 0.3, 1, 0.5);

test('a clip gets back what it had before Curve, after Live and Curve were closed', { skip }, async () => {
  await put(person, 0, OWN);
  const had = await linesIn(0);
  await put(link, 0, FIRST, SECOND);
  await restart();
  assert.deepEqual(await listed(), [['t0/s0', 2]]);
  await putAllBack();
  assert.deepEqual(await linesIn(0), had);
  assert.deepEqual(await listed(), []);
});

test('Curve\'s own first line is not taken for the original by a write after the restart', { skip }, async () => {
  await put(person, 0, OWN);
  const had = await linesIn(0);
  await put(link, 0, FIRST);
  await restart();
  await put(link, 0, SECOND);
  await restart();
  await put(link, 0, FIRST);
  await putAllBack();
  assert.deepEqual(await linesIn(0), had);
});

test('it also works when only Live was closed, and the clip was moved and renamed before', { skip }, async () => {
  await put(person, 1, OWN);
  const had = await linesIn(1);
  await put(link, 1, FIRST);
  const { start } = await link.status();
  script.live.setUp((state) => { const [a, b, c] = state.tracks[0].slots; [b.clip, c.clip] = [null, b.clip]; c.clip.name = 'Other'; a.clip = null; });
  await restart({ andCurve: false });
  assert.notEqual((await link.status()).start, start, 'a restart shows');
  assert.deepEqual(await listed(), [['t0/s2', 1]]);
  await putAllBack();
  assert.deepEqual(await linesIn(2), had);
});

test('a line that the person made after the restart is theirs', { skip }, async () => {
  await put(link, 0, FIRST);
  await restart();
  await put(person, 0, OWN);
  const had = await linesIn(0);
  assert.deepEqual(await listed(), [], 'Curve did not write this');
  await put(link, 0, SECOND);
  await putAllBack();
  assert.deepEqual(await linesIn(0), had);
});

test('clips with the same line from Curve each get their own back', { skip }, async () => {
  await put(person, 0, OWN);
  await put(person, 1, line(0.6, 0.1, 0.7, 0.2, 0.9, 0.3));
  const had = [await linesIn(0), await linesIn(1)];
  for (const scene of [0, 1]) await put(link, scene, FIRST);
  // A copy of one of them, and nobody can say of which.
  script.live.setUp((state) => { const { slots } = state.tracks[0]; const env = structuredClone(slots[0].clip.env); slots[2].clip.env = env; });
  await restart();
  assert.deepEqual(await listed(), [['t0/s0', 1], ['t0/s1', 1]]);
  await putAllBack();
  assert.deepEqual([await linesIn(0), await linesIn(1)], had);
});

test('a flat line only counts in the same place', { skip }, async () => {
  await put(person, 0, OWN);
  await put(link, 0, line(0.5, 0.5));
  script.live.setUp((state) => { state.tracks[0].slots[1].clip.env = structuredClone(state.tracks[0].slots[0].clip.env); });
  await restart();
  assert.deepEqual(await listed(), [['t0/s0', 1]]);
});

test('a damaged file does not stop Curve', { skip }, async () => {
  const file = path.join(dataDir, 'originals.json');
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).originals.length > 0);
  writeFileSync(file, '{"originals":[{');
  await restart();
  assert.deepEqual(await listed(), []);
  await put(link, 0, FIRST);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).originals.length, 1);
});

test('a list of clips from before the restart still puts back the right lines, and says so only when it did', { skip }, async () => {
  await put(person, 0, OWN);
  const own = await linesIn(0);
  await put(link, 0, FIRST);
  await put(link, 1, SECOND);
  await put(link, 2, SECOND);
  const old = await link.changedClips();
  assert.equal(old.length, 3);
  await restart({ andCurve: false });
  script.live.setUp((state) => { state.tracks[0].slots[2].clip = null; });
  const { done, problems, report } = await link.putBack(old);
  assert.equal(done, 2);
  assert.match(problems.join(), /scene 3: this clip is not in Live any more/);
  assert.deepEqual([await linesIn(0), await linesIn(1)], [own, []]);
  assert.equal((await link.undo(report)).ok, true);
  assert.notDeepEqual(await linesIn(0), own);
});

test('a write from before the restart is not undone', { skip }, async () => {
  const report = await put(link, 0, FIRST);
  await restart({ andCurve: false });
  await assert.rejects(link.undo(report), /opened again after this write/);
  assert.equal((await linesIn(0)).length, 1);
});
