import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { addTarget, newSession, parse } from '../engine/session.mjs';
import { buildReport, createEventList, hideKeys, hidePaths, noteFailures, sessionInReport } from '../live/problem-report.mjs';
import { readReportFacts } from '../report-log.mjs';
import { startServer } from '../server.mjs';

const KEYS = [
  `github_pat_11ABCDEFG0${'aB3_'.repeat(18)}`, `ghp_${'a1B2'.repeat(9)}`, `ghs_${'x9'.repeat(18)}`,
  // An old key without a prefix, which Curve also accepts.
  '0123456789abcdef0123456789abcdef01234567',
];
const target = { key: 't0/d1/p2', trackPath: 't0', trackName: 'Dana vocals', devicePath: 't0/d1', deviceName: 'Secret chain', paramName: 'Dirt', paramIndex: 2, writeTarget: '7', min: 0, max: 1, quantized: true, valueItems: ['Off', 'Song for Lee'], value: 0 };
const session = () => addTarget({ ...newSession(), name: 'Lee demo' }, target);
const what = (more = {}) => ({ at: new Date(2026, 0, 2, 3, 4), description: 'It broke', facts: [['Live', '12.4']], events: [], steps: [], log: [], session: session(), names: [], ...more });
const event = (text) => ({ at: new Date(2026, 0, 2, 3, 4), kind: 'Message', text, times: 1 });
const choices = { withNames: false, withLanes: true };

test('a key is never in the report, wherever it was', () => {
  for (const key of KEYS) {
    const named = { ...session(), name: key };
    const report = buildReport(what({
      description: `my key ${key}`, facts: [['Page', key]], events: [event(`authorization: Bearer ${key}`), event(`${'x '.repeat(290)}${key}`)],
      steps: [`Open ${key}`], log: [`{"token":"${key}"}`, `https://${key}@github.com/x`], session: named,
    }), { withNames: true, withLanes: true });
    assert.ok(!report.includes(key.slice(0, 16)), report);
    assert.ok(!report.includes(key.slice(-12)), report);
  }
  assert.equal(hideKeys('Bearer abcdefghijklmnop1'), 'Bearer (key removed)');
});

test('paths and the name of the account are left out, and Curve\'s own files stay readable', () => {
  const known = { folders: [['/Users/dana/Library/Application Support/Curve', '(Curve data)']], user: 'dana' };
  assert.equal(hidePaths('at x (/Users/dana/Library/Application Support/Curve/a.mjs:3:4)', known), 'at x ((Curve data)/a.mjs:3:4)');
  for (const text of ["ENOENT, open '/Users/dana/Music/Lee Song.als'", '/Volumes/Lee Disk/a b.wav is missing', 'file:///Users/dana/Lee.wav', 'C:\\Users\\dana\\Lee x.als', '"C:/Users/dana/Lee x.als"', 'for dana', '"~/Lee/x"']) {
    assert.doesNotMatch(hidePaths(text, known), /dana|Lee/i, text);
  }
  assert.equal(hidePaths('http://127.0.0.1:3360/web/app.mjs:3:4'), 'http://127.0.0.1:3360/web/app.mjs:3:4');
});

test('names from the Set are only in the report when they are asked for', () => {
  const given = what({
    events: [event('Dana vocals, scene 2: the clip "Lee hook" is 4 bars long.'), event('“Dirt” was lost'), event(`${'a '.repeat(1245)}Dana vocals`)],
    steps: ['Reroll: Dirt', 'Mute A-Bus / $1 (x) [y] +*?.\\ {z}|^'], log: ['Error: Secret chain'], names: [{ kind: 'Track', name: 'Other song' }, { kind: 'Track', name: '1' }, { kind: 'Track', name: 'A-Bus / $1 (x) [y] +*?.\\ {z}|^' }],
  });
  const report = buildReport(given, choices);
  assert.doesNotMatch(report, /Dana|Lee|Secret|Dirt|Other song|A-Bus/);
  assert.match(report, /“Track 1”, scene 2: the clip “\(name removed\)” is 4 bars long/);
  assert.match(report, /“Control 1” was lost/);
  assert.match(report, /Reroll: “Control 1”/);
  const open = buildReport(given, { withNames: true, withLanes: false });
  assert.match(open, /Dana vocals, scene 2: the clip "Lee hook"/);
  assert.ok(!open.includes('"lanes"'));
});

test('the name of the clip that a line was loaded from is left out of the lanes and the steps', () => {
  const loaded = session();
  loaded.lanes[0] = { ...loaded.lanes[0], loaded: { key: target.key, startBeat: null, clipName: 'Lee opening', lengthBeats: 16, at: 0, heights: [] } };
  const report = buildReport(what({ session: loaded, steps: ['Load 1 lane from “Lee opening”', 'Load 1 lane from “Lee gone”', 'Load 1 lane from Lee opening'] }), choices);
  assert.doesNotMatch(report, /Lee/);
  assert.match(report, /"clipName":"Clip 1"/);
});

test('Curve opens the lanes of a report, with the same lines', () => {
  const { session: read, problems } = parse(sessionInReport(buildReport(what(), choices)));
  assert.deepEqual(problems, []);
  assert.deepEqual(read.lanes[0].points, session().lanes[0].points);
  assert.equal(read.lanes[0].target.key, target.key);
  assert.equal(sessionInReport('{"version":1}'), '{"version":1}');
});

test('events in a row are counted, and only the last ones are kept', () => {
  const events = createEventList();
  for (let i = 0; i < 100; i += 1) events.add('Live', 'offline');
  assert.deepEqual(events.all().map((e) => e.times), [100]);
  for (let i = 0; i < 100; i += 1) events.add('Live', `${i}`);
  assert.equal(events.all().length, 60);
  assert.equal(events.all().at(-1).text, '99');
});

test('failed requests are noted, and their answers and errors are passed on', async () => {
  const noted = [];
  const answers = { good: { result: 1 }, bad: { isError: true, result: 'no such clip' } };
  const call = noteFailures(async (tool) => { if (tool === 'lost') throw Object.assign(new Error('gone'), { code: 'offline' }); return answers[tool]; }, (kind, text) => noted.push(text));
  assert.equal(await call('good', {}, {}), answers.good);
  assert.equal(await call('bad', {}, {}), answers.bad);
  await assert.rejects(call('lost', {}, {}), /gone/);
  assert.equal(noted.length, 2);
  assert.match(noted[0], /^bad failed after .*no such clip$/);
  assert.match(noted[1], /^lost failed after .*offline, gone$/);
});

test('the server gives the end of its log without keys and paths, and refuses other sites', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'curve report-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const log = [...Array.from({ length: 200 }, (_, i) => `line ${i}`), KEYS[0], `at ${pathToFileURL(dataDir).href}/x.mjs:1:2`, `open '${homedir()}/Music/Lee.als'`, `for ${userInfo().username}!`];
  await writeFile(path.join(dataDir, 'curve.log'), log.join('\n'));
  await writeFile(path.join(dataDir, 'github-key'), KEYS[1]);
  const updater = { version: '1.2.3', installed: true };
  const facts = await readReportFacts({ dataDir, background: true, updater });
  const text = facts.log.join('\n');
  assert.equal(facts.version, '1.2.3');
  assert.equal(facts.log.length, 81);
  assert.match(text, /at \(Curve data\)\/x\.mjs:1:2/);
  assert.ok(!text.includes('Lee') && !text.includes(KEYS[0]) && !text.includes(`for ${userInfo().username}`));
  assert.deepEqual((await readReportFacts({ dataDir, background: false, updater })).log, []);

  const server = await startServer({ port: 0, dataDir });
  t.after(() => server.close());
  const answer = await fetch(`${server.url}report`);
  assert.equal(answer.status, 200);
  assert.ok(!(await answer.text()).includes(KEYS[1]));
  assert.equal((await fetch(`${server.url}report`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(`${server.url}report`, { method: 'POST' })).status, 405);
});
