import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createKeyStore } from '../install/key-store.mjs';
import { ROOT, compareVersions, findUserLibrary, placeDevice, placeScript, readCurrent, readLibraryConfig, versionFolder, withLock } from '../install/program.mjs';
import { readZip } from '../install/unzip.mjs';
import { UpdateError, askVersion, readExpiry, readRelease } from '../install/updater.mjs';
import { collect } from '../scripts/package.mjs';
import { makeZip } from '../scripts/zip.mjs';
import { createHttpCall } from '../live/api.mjs';
import { createLink } from '../live/link.mjs';
import { buttonText } from '../web/update.mjs';
import { KEY, startFakeGithub } from '../scripts/fake-github.mjs';

const temp = mkdtempSync(path.join(tmpdir(), 'curve-install-'));
const { FIRST_PORT } = createRequire(import.meta.url)('../device/find-curve.js');
// Each test process has its own ports, so that parts of this file can run at the same time.
let nextPort = 20000 + (process.pid % 60) * 200;
const homes = [];

after(async () => {
  for (const home of homes) await home.quit();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

/** Curve's files as another version, on ports that a Curve on this computer does not use. */
function files(version, port, change = (name, text) => text) {
  return collect().map((file) => {
    if (/\.(amxd|woff2?|png|wav)$/.test(file.name)) return file;
    let text = file.data.toString('utf8');
    if (file.name === 'Curve/package.json') text = JSON.stringify({ ...JSON.parse(text), version });
    if (/find-curve\.js$|server\.mjs$/.test(file.name)) text = text.replace(`FIRST_PORT = ${FIRST_PORT};`, `FIRST_PORT = ${port};`);
    return { ...file, data: Buffer.from(change(file.name, text)) };
  });
}

/** A user's home folder, with the files of the app in it. */
function makeHome(name, version, change) {
  const folder = path.join(temp, name);
  const port = nextPort;
  nextPort += 20;
  const app = path.join(folder, 'app');
  const place = (list, target = app) => {
    rmSync(target, { recursive: true, force: true });
    for (const file of list) {
      const to = path.join(target, file.name.slice('Curve/'.length));
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, file.data);
    }
  };
  place(files(version, port, change));
  mkdirSync(path.join(folder, 'Music/Ableton/User Library'), { recursive: true });
  const env = { ...process.env, HOME: folder, CURVE_DATA_DIR: path.join(folder, 'data'), CURVE_KEY_STORE: 'file', CURVE_GITHUB: 'http://127.0.0.1:9' };
  const home = {
    folder, port, app, env, place, dataDir: path.join(folder, 'data'),
    files: (v, c) => files(v, port, c),
    start: (...options) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(app, 'install/start.mjs'), '--no-open', ...options], { env });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output += part; });
      child.on('close', (code) => resolve({ code, output }));
    }),
    ask: (method, url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }),
    async quit() {
      for (let p = port; p < port + 10; p += 1) {
        await fetch(`http://127.0.0.1:${p}/quit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
      }
    },
  };
  homes.push(home);
  return home;
}

async function until(check, what, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

const device = (home) => path.join(home.folder, 'Music/Ableton/User Library/Presets/Audio Effects/Max Audio Effect/Curve');

const script = (home) => path.join(home.folder, 'Music/Ableton/User Library/Remote Scripts/Curve');

test('versions are compared as numbers', () => {
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.ok(compareVersions('0.2.0', '1.0.0') < 0);
  assert.equal(compareVersions('0.2.0', '0.2.0'), 0);
});

test('the place of the User Library comes from the newest Live', async () => {
  const home = path.join(temp, 'library');
  const config = (folder) => `<Ableton><UserLibrary><LibraryProject><ProjectName Value="User Library"/><ProjectPath Value="${folder}"/></LibraryProject></UserLibrary></Ableton>`;
  for (const [version, folder] of [['Live 12.4.9', 'old'], ['Live 12.4.17', 'A &amp; B']]) {
    mkdirSync(path.join(home, 'Library/Preferences/Ableton', version), { recursive: true });
    mkdirSync(path.join(home, folder.replace('&amp;', '&'), 'User Library'), { recursive: true });
    writeFileSync(path.join(home, 'Library/Preferences/Ableton', version, 'Library.cfg'), config(`${home}/${folder}/`));
  }
  if (process.platform !== 'win32') assert.equal(await findUserLibrary(home), path.join(home, 'A & B/User Library'));
  assert.equal(await findUserLibrary(path.join(temp, 'nobody')), null);
  assert.equal(readLibraryConfig('<UserLibrary></UserLibrary>'), null);
  assert.equal(await placeDevice(undefined, path.join(temp, 'somewhere')).then((folder) => existsSync(path.join(folder, 'Curve.amxd'))), true);
});

test('the control surface is placed whole, and only what changed is written again', async () => {
  const library = path.join(temp, 'with script');
  const folder = await placeScript(undefined, library);
  assert.equal(folder, path.join(library, 'Remote Scripts', 'Curve'));
  const source = path.join(ROOT, 'remote-script/Curve');
  const names = readdirSync(source).filter((name) => name !== '__pycache__').sort();
  assert.deepEqual(readdirSync(folder).sort(), names);
  assert.ok(names.includes('silence.wav') && names.includes('__init__.py'));
  for (const name of names) assert.deepEqual(readFileSync(path.join(folder, name)), readFileSync(path.join(source, name)), name);
  utimesSync(path.join(folder, 'tools.py'), 1, 1);
  writeFileSync(path.join(folder, 'version.py'), 'VERSION = 0');
  await placeScript(undefined, library);
  assert.equal(statSync(path.join(folder, 'tools.py')).mtimeMs, 1000);
  assert.deepEqual(readFileSync(path.join(folder, 'version.py')), readFileSync(path.join(source, 'version.py')));
  assert.equal(await placeScript(path.join(temp, 'an older Curve'), library), null);
});

test('the zip reader gives back what was packed and refuses the rest', () => {
  const packed = [{ name: 'Curve/a.txt', data: Buffer.from('a'.repeat(5000)), executable: false }, { name: 'Curve/b/ü.command', data: Buffer.from('x'), executable: true }];
  const zip = makeZip(packed);
  assert.deepEqual(readZip(zip), packed);
  assert.throws(() => readZip(zip.subarray(0, zip.length - 30)), /damaged/);
  assert.throws(() => readZip(Buffer.from('not a zip')), /damaged/);
  const broken = Buffer.from(zip);
  broken[zip.indexOf('.command') + '.command'.length] ^= 1;
  assert.throws(() => readZip(broken));
  for (const name of ['../a', '/a', 'Curve/../../a', 'C:\\a', 'Curve\\..\\a']) {
    assert.throws(() => readZip(makeZip([{ name, data: Buffer.from('x') }])), /not allowed/, name);
  }
});

test('a release must name a version, and its file must have a checksum', () => {
  const api = 'https://api.github.com';
  const asset = { name: 'Curve-1.2.3.zip', url: `${api}/x`, digest: `sha256:${'a'.repeat(64)}` };
  assert.equal(readRelease({ tag_name: 'v1.2.3', assets: [asset] }).zip, `${api}/x`);
  assert.equal(readRelease({ tag_name: 'v1.2.3', assets: [] }).zip, null);
  for (const release of [
    null, { tag_name: 'latest' }, { tag_name: 'v1.2.3', assets: [{ ...asset, digest: null }] },
    { tag_name: 'v1.2.3', assets: [{ ...asset, url: 'https://example.com/x' }] }, { tag_name: 'v1.2.3', assets: [{ ...asset, url: `${api}.example.com/x` }] },
  ]) assert.throws(() => readRelease(release), UpdateError);
});

test('the key file can only be read by the user', async () => {
  const keys = createKeyStore(path.join(temp, 'keys'), { platform: 'linux' });
  assert.equal(await keys.read(), null);
  await keys.write(KEY);
  assert.equal(await keys.read(), KEY);
  if (process.platform !== 'win32') assert.equal(statSync(path.join(temp, 'keys/github-key')).mode & 0o777, 0o600);
  await keys.write(null);
  assert.equal(await keys.read(), null);
});

test('the lock lets one process in at a time', async () => {
  const folder = path.join(temp, 'lock');
  let inside = 0;
  await Promise.all(Array.from({ length: 5 }, () => withLock(folder, async () => {
    inside += 1;
    assert.equal(inside, 1);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    inside -= 1;
  })));
  await assert.rejects(withLock(folder, () => { throw new Error('x'); }));
  assert.ok(!existsSync(path.join(folder, 'program/lock')));
});

test('a lock that was left behind does not stop Curve, and lets only one in', async () => {
  const folder = path.join(temp, 'left');
  const lock = path.join(folder, 'program/lock');
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const [text, age] of [[JSON.stringify({ pid: gone, token: 'a' }), 0], [JSON.stringify({ pid: process.pid, token: 'b' }), 600], [JSON.stringify({ pid: process.pid, token: 'c' }), -600]]) {
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, text);
    utimesSync(lock, Date.now() / 1000 - age, Date.now() / 1000 - age);
    let inside = 0;
    const from = Date.now();
    await Promise.all([1, 2, 3].map(() => withLock(folder, async () => {
      inside += 1;
      assert.equal(inside, 1);
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      inside -= 1;
    })));
    assert.ok(Date.now() - from < 3000);
  }
});

test('reads both ways in which GitHub writes the end of a key', () => {
  assert.equal(readExpiry('2027-12-01 09:00:00 UTC'), '2027-12-01T09:00:00.000Z');
  assert.equal(readExpiry('2027-12-01 09:00:00 -0500'), '2027-12-01T14:00:00.000Z');
  assert.equal(readExpiry(null), null);
});

test('the header button says what is needed', () => {
  const now = Date.parse('2026-12-25');
  const status = { installed: true, available: false, latest: '0.3.0', hasKey: true, needsKey: false, keyExpires: '2027-12-01T09:00:00Z' };
  assert.equal(buttonText(status, { now }), 'Look for updates');
  assert.equal(buttonText(status, { now, isFresh: true }), 'Up to date');
  assert.equal(buttonText({ ...status, problem: 'No internet.' }, { now, isFresh: true }), 'Look for updates');
  assert.equal(buttonText({ ...status, available: true }, { now, isLooking: true }), 'Checking…');
  assert.equal(buttonText({ ...status, available: true }, { now }), 'Update to 0.3.0');
  assert.equal(buttonText({ ...status, keyExpires: '2027-01-05T00:00:00Z' }, { now }), 'Renew update key');
  assert.equal(buttonText({ ...status, keyExpires: null }, { now }), 'Look for updates');
  assert.equal(buttonText({ ...status, needsKey: true, hasKey: false }, { now }), 'Turn on updates');
  assert.equal(buttonText({ ...status, installed: false, needsKey: true }, { now }), null);
  assert.equal(buttonText(null), null);
});

test('installs, starts once for two callers, and places the device', async () => {
  const home = makeHome('first', '1.0.0');
  const setup = await home.start('--setup');
  assert.equal(setup.code, 0, setup.output);
  assert.equal(readCurrent(home.dataDir).version, '1.0.0');
  assert.deepEqual(readdirSync(device(home)).sort(), ['Curve.amxd', 'curve-picture.js', 'curve-preview.js', 'curve-server.js', 'find-curve.js', 'package.json', 'preview-listener.js']);
  assert.ok(existsSync(path.join(script(home), '__init__.py')));
  assert.equal(await askVersion(home.port), null, 'setup alone does not start Curve');

  const both = await Promise.all([home.start(), home.start()]);
  for (const { code, output } of both) assert.match(output, new RegExp(`running at http://127.0.0.1:${home.port}/`), `${code} ${output}`);
  assert.equal(await askVersion(home.port + 1), null, 'only one was started');
  const running = await askVersion(home.port);
  assert.deepEqual({ ...running, pid: 0 }, { version: '1.0.0', installed: true, pid: 0 });

  // A newer installer replaces the Curve that runs. An older one does not.
  home.place(home.files('1.1.0'));
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).version, '1.1.0');
  home.place(home.files('1.0.0'));
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).version, '1.1.0');

  // After an update by an older Curve, the new version puts in place itself what that one does not know.
  assert.equal((await home.ask('POST', '/quit', {})).status, 200);
  await until(async () => await askVersion(home.port) === null, 'Curve stops');
  rmSync(script(home), { recursive: true });
  rmSync(path.join(device(home), 'curve-picture.js'));
  spawn(process.execPath, [path.join(versionFolder(home.dataDir, '1.1.0'), 'server.mjs'), '--background'], { env: home.env, stdio: 'ignore' }).unref();
  await until(() => existsSync(path.join(script(home), 'version.py')) && existsSync(path.join(device(home), 'curve-picture.js')), 'the control surface and the device');

  // A damaged file does not take the update away.
  writeFileSync(path.join(home.dataDir, 'program/current.json'), '');
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).version, '1.1.0');

  // An older installer goes back on purpose.
  assert.equal((await home.start('--setup')).code, 0);
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).version, '1.0.0');
  assert.equal((await home.ask('POST', '/quit', {})).status, 200);
  await until(async () => await askVersion(home.port) === null, 'Curve stops');
});

test('stops while the page keeps asking which control is selected and where Live is playing', async () => {
  const home = makeHome('map-mode', '1.0.0');
  assert.equal((await home.start()).code, 0);
  const args = { path: 'live_set view selected_parameter', operations: [{ type: 'exists' }] };
  const link = createLink(createHttpCall({ baseUrl: `http://127.0.0.1:${home.port}/live` }));
  let [asked, positions] = [0, 0];
  const timer = setInterval(() => {
    home.ask('POST', '/live/ppal-live-api', args).then(({ status }) => { if (status !== 403) asked += 1; }).catch(() => {});
    // Live does not run here, so this always fails, but Curve's server gets the question.
    link.position({ destination: { kind: 'session', scene: 0 }, lanes: [] }).catch(({ code }) => { if (code !== 'curve-offline') positions += 1; });
  }, 100);
  try {
    await until(() => asked > 2 && positions > 2, 'the page asks');
    const answer = await Promise.race([home.ask('POST', '/quit', {}), new Promise((resolve) => { setTimeout(resolve, 8000, 'no answer'); })]);
    assert.equal(answer.status, 200);
  } finally {
    clearInterval(timer);
  }
});

test('goes back to the version before when the new one does not start', async () => {
  const home = makeHome('fallback', '1.0.0');
  assert.equal((await home.start()).code, 0);
  await home.quit();
  home.place(home.files('1.1.0', (name, text) => (name === 'Curve/server.mjs' ? 'throw new Error("broken")' : text)));
  const { code, output } = await home.start();
  assert.equal(code, 0, output);
  assert.equal((await askVersion(home.port)).version, '1.0.0');
  assert.equal(readCurrent(home.dataDir).version, '1.0.0');
});

test('a version that stops soon after its start is not used again', async () => {
  const home = makeHome('crash', '1.0.0');
  assert.equal((await home.start()).code, 0);
  await home.quit();
  home.place(home.files('1.1.0', (name, text) => (name === 'Curve/server.mjs' ? `setTimeout(() => { throw new Error('later'); }, 1500);\n${text}` : text)));
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).version, '1.1.0');
  await until(async () => await askVersion(home.port) === null, 'it stops');
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).version, '1.0.0');
  assert.match(readFileSync(path.join(home.dataDir, 'curve-before.log'), 'utf8'), /later/);
});

test('a version whose page was opened is kept', async () => {
  const home = makeHome('kept', '1.0.0');
  home.env.CURVE_GITHUB = 'http://127.0.0.1:9';
  assert.equal((await home.start()).code, 0);
  assert.equal(readCurrent(home.dataDir).state, 'started');
  await home.ask('GET', '/update');
  await until(() => readCurrent(home.dataDir).state === 'good', 'it is kept');
});

test('a data folder that is a link still counts as installed', async () => {
  const home = makeHome('link', '1.0.0');
  mkdirSync(path.join(home.folder, 'elsewhere'));
  symlinkSync(path.join(home.folder, 'elsewhere'), home.dataDir, 'junction');
  assert.equal((await home.start()).code, 0);
  assert.equal((await askVersion(home.port)).installed, true);
});

test('an update lets a write to Live finish, and goes on when the page is gone', async () => {
  const home = makeHome('busy', '1.0.0');
  const github = await startFakeGithub();
  home.env.CURVE_GITHUB = github.url;
  github.isPrivate = false;
  github.publish('1.1.0', makeZip(home.files('1.1.0')));
  let asked = 0;
  const live = http.createServer((request, response) => {
    request.resume();
    asked += 1;
    setTimeout(() => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"result":"{}","isError":false}'); }, 1500);
  });
  await new Promise((resolve) => { live.listen(0, '127.0.0.1', resolve); });
  home.env.CURVE_LIVE_URL = `http://127.0.0.1:${live.address().port}`;
  try {
    assert.equal((await home.start('--setup')).code, 0);
    assert.equal((await home.start()).code, 0);
    const write = home.ask('POST', '/live/ppal-connect', { versionCheck: true });
    await until(() => asked === 1, 'the request reaches Live');
    // The page goes away while the new version is being downloaded.
    const stop = new AbortController();
    github.change = (zip) => { stop.abort(); return zip; };
    await assert.rejects(fetch(`http://127.0.0.1:${home.port}/update`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: stop.signal }));
    assert.equal((await write).status, 200);
    await until(async () => (await askVersion(home.port))?.version === '1.1.0', 'the new version');
  } finally {
    await home.quit();
    await github.close();
    live.closeAllConnections();
    live.close();
  }
});

test('updates from a private repository, and keeps sessions', async () => {
  const home = makeHome('update', '1.0.0');
  const github = await startFakeGithub();
  home.env.CURVE_GITHUB = github.url;
  try {
    assert.equal((await home.start()).code, 0);
    assert.equal((await home.ask('PUT', '/store', { hello: 1 })).status, 200);
    github.publish('1.1.0', makeZip(home.files('1.1.0')));

    const before = await (await home.ask('GET', '/update')).json();
    assert.equal(before.needsKey, true);
    assert.equal(before.available, false);
    assert.match(before.keyPage, /contents=read/);
    assert.equal((await home.ask('PUT', '/update/key', { key: 'nonsense' })).status, 422);
    const refused = await home.ask('PUT', '/update/key', { key: `${KEY}X` });
    assert.equal(refused.status, 422);
    assert.match((await refused.json()).error, /no longer accepts/);
    const other = await fetch(`http://127.0.0.1:${home.port}/update/key`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://example.com' }, body: '{}' });
    assert.equal(other.status, 403);

    const accepted = await home.ask('PUT', '/update/key', { key: ` ${KEY}\n` });
    const text = await accepted.text();
    assert.equal(accepted.status, 200, text);
    assert.ok(!text.includes(KEY), 'the key never goes back to the page');
    const status = JSON.parse(text);
    assert.equal(status.latest, '1.1.0');
    assert.equal(status.available, true);
    assert.equal(status.keyExpires, '2027-12-01T09:00:00.000Z');

    // A file that was changed on the way is not used.
    github.change = (zip) => Buffer.concat([zip, Buffer.from('x')]);
    const changed = await home.ask('POST', '/update', {});
    assert.equal(changed.status, 502);
    assert.match((await changed.json()).error, /changed on the way/);
    github.change = (zip) => zip;

    const update = await home.ask('POST', '/update', {});
    assert.deepEqual(await update.json(), { version: '1.1.0' });
    await until(async () => (await askVersion(home.port))?.version === '1.1.0', 'the new version');
    await until(() => readCurrent(home.dataDir).version === '1.1.0', 'the new version is kept');
    assert.equal(readCurrent(home.dataDir).previous, '1.0.0');
    assert.deepEqual(await (await home.ask('GET', '/store')).json(), { hello: 1 });
    const [backup] = readdirSync(path.join(home.dataDir, 'backups'));
    assert.match(backup, /from 1\.0\.0\.json$/);
    assert.equal(readFileSync(path.join(home.dataDir, 'backups', backup), 'utf8'), readFileSync(path.join(home.dataDir, 'curve.json'), 'utf8'));
    const seen = github.seen.filter(({ host }) => host === 'files');
    assert.ok(seen.length >= 2 && seen.every(({ authorization }) => authorization === undefined), 'only GitHub sees the key');

    // A version that does not start is replaced by the one that ran.
    github.publish('1.2.0', makeZip(home.files('1.2.0', (name, content) => (name === 'Curve/server.mjs' ? 'process.exit(1)' : content))));
    assert.equal((await home.ask('POST', '/update', {})).status, 200);
    await until(async () => await askVersion(home.port) === null, 'the old version makes room', 5000).catch(() => {});
    await until(async () => (await askVersion(home.port))?.version === '1.1.0', 'the old version again');
    assert.equal(readCurrent(home.dataDir).version, '1.1.0');

    // A version that needs a newer Node is not put in place.
    github.publish('1.3.0', makeZip(home.files('1.3.0', (name, content) => (name === 'Curve/package.json' ? content.replace('>=18', '>=99') : content))));
    const needsNode = await home.ask('POST', '/update', {});
    assert.match((await needsNode.json()).error, /needs its installer/);
    assert.ok(!existsSync(versionFolder(home.dataDir, '1.3.0')));

    // A release without a zip is for the installer.
    github.publish('2.0.0', null);
    const big = await (await home.ask('GET', '/update?fresh')).json();
    assert.equal(big.needsInstaller, true);
    assert.equal((await home.ask('POST', '/update', {})).status, 502);

    // The same Curve works without a key when the repository is public.
    assert.equal((await home.ask('DELETE', '/update/key', {})).status, 200);
    github.isPrivate = false;
    const open = await (await home.ask('GET', '/update?fresh')).json();
    assert.deepEqual([open.available, open.hasKey, open.needsKey], [true, false, false]);
  } finally {
    await home.quit();
    await github.close();
  }
});

test('updates from the main branch, with or without a release', async () => {
  const home = makeHome('branch', '1.0.0');
  const github = await startFakeGithub();
  home.env.CURVE_GITHUB = github.url;
  try {
    assert.equal((await home.start()).code, 0);
    github.merge('1.1.0', makeZip(home.files('1.1.0')));
    assert.equal((await (await home.ask('GET', '/update')).json()).needsKey, true);
    const status = await (await home.ask('PUT', '/update/key', { key: KEY })).json();
    assert.deepEqual([status.available, status.latest, status.notes, status.keyExpires], [true, '1.1.0', '- Something new', '2027-12-01T09:00:00.000Z']);

    // The newer of the two is offered.
    const latest = async () => (await (await home.ask('GET', '/update?fresh')).json()).latest;
    github.publish('1.2.0', makeZip(home.files('1.2.0')));
    assert.equal(await latest(), '1.2.0');
    github.publish('0.9.0', makeZip(home.files('0.9.0')));
    assert.equal(await latest(), '1.1.0');

    github.change = (zip) => Buffer.concat([zip, Buffer.from('x')]);
    assert.match((await (await home.ask('POST', '/update', {})).json()).error, /changed on the way/);
    github.change = (zip) => zip;
    assert.deepEqual(await (await home.ask('POST', '/update', {})).json(), { version: '1.1.0' });
    await until(async () => (await askVersion(home.port))?.version === '1.1.0', 'the new version');
    github.update.about.sha256 = 'x';
    assert.match((await (await home.ask('GET', '/update?fresh')).json()).problem, /not complete/);
  } finally {
    await home.quit();
    await github.close();
  }
});

test('updates/ holds the version that it names', () => {
  const { version, sha256, notes } = JSON.parse(readFileSync(path.join(ROOT, 'updates/latest.json'), 'utf8'));
  const zip = readFileSync(path.join(ROOT, 'updates/Curve.zip'));
  assert.equal(createHash('sha256').update(zip).digest('hex'), sha256);
  const files = readZip(zip);
  assert.equal(JSON.parse(files.find(({ name }) => name === 'Curve/package.json').data).version, version);
  assert.ok(files.find(({ name }) => name === 'Curve/window/Curve Window.app/Contents/MacOS/CurveWindow').executable);
  assert.ok(notes.length > 0);
});

test('the device says that there is an update, and after it that the Set has to be opened again', async () => {
  const github = await startFakeGithub();
  github.isPrivate = false;
  const home = makeHome('told', '1.0.0');
  home.env.CURVE_GITHUB = github.url;
  let child;
  try {
    // An update puts another device in place.
    github.merge('1.1.0', makeZip(home.files('1.1.0', (name, text) => (name === 'Curve/device/curve-picture.js' ? `${text}// newer\n` : text))));
    assert.equal((await home.start()).code, 0);
    const api = path.join(device(home), 'node_modules/max-api');
    mkdirSync(api, { recursive: true });
    writeFileSync(path.join(api, 'index.js'),
      'module.exports = { POST_LEVELS: { ERROR: 1 }, post() {}, outlet: (...a) => console.log(a.join(" ")), addHandler() {} };');
    let output = '';
    child = spawn(process.execPath, [path.join(device(home), 'curve-server.js')], { env: { ...home.env, NODE_OPTIONS: '--no-warnings' } });
    child.stdout.on('data', (part) => { output += part; });
    await until(() => output.includes('state Curve 1.1.0 is out. Click Open Curve to update.'), 'the update on the device');
    assert.equal((await home.ask('POST', '/update', {})).status, 200);
    await until(async () => (await askVersion(home.port))?.version === '1.1.0', 'the new version');
    await until(() => output.includes('state Curve was updated. Save your Set and open it again'), 'what to do after the update');
  } finally {
    child?.kill('SIGKILL');
    await home.quit();
    await github.close();
  }
});

test('only the Curve app makes an update install itself, and only once for each version', async () => {
  const github = await startFakeGithub();
  github.isPrivate = false;
  const home = makeHome('itself', '1.0.0');
  home.env.CURVE_GITHUB = github.url;
  const isAutomatic = async () => (await (await home.ask('GET', '/update?fresh')).json()).isAutomatic;
  // As the app starts Curve. `home.start()` is what the device in Live does.
  const startApp = async () => {
    spawn(process.execPath, [path.join(versionFolder(home.dataDir, '1.0.0'), 'server.mjs'), '--background'], { env: home.env, stdio: 'ignore' }).unref();
    await until(async () => await askVersion(home.port), 'Curve starts');
  };
  const stop = async () => { await home.quit(); await until(async () => await askVersion(home.port) === null, 'Curve stops'); };
  try {
    github.merge('1.1.0', makeZip(home.files('1.1.0', (name, text) => (name === 'Curve/server.mjs' ? 'throw new Error("broken")' : text))));
    assert.equal((await home.start()).code, 0);
    assert.equal(await isAutomatic(), false, 'started by the device');
    await stop();
    await startApp();
    assert.equal(await isAutomatic(), true);
    await home.ask('GET', '/device/settings');
    assert.equal(await isAutomatic(), false, 'a device is loaded');
    await stop();
    await startApp();
    assert.equal((await home.ask('POST', '/update', {})).status, 200);
    await until(async () => (await askVersion(home.port))?.failed === '1.1.0', 'the old version goes on, and says so');
    assert.equal(await isAutomatic(), false, 'this version did not start');
    github.merge('1.2.0', makeZip(home.files('1.2.0')));
    assert.equal(await isAutomatic(), true, 'a newer one can work');
  } finally {
    await home.quit();
    await github.close();
  }
});

test('the device never waits for GitHub', async () => {
  const slow = http.createServer(() => {});
  await new Promise((resolve) => { slow.listen(0, '127.0.0.1', resolve); });
  const home = makeHome('slow', '1.0.0');
  home.env.CURVE_GITHUB = `http://127.0.0.1:${slow.address().port}`;
  try {
    assert.equal((await home.start()).code, 0);
    const from = Date.now();
    const answer = await home.ask('GET', '/device/settings');
    assert.equal((await answer.json()).update, null);
    assert.ok(Date.now() - from < 2000);
  } finally {
    await home.quit();
    slow.closeAllConnections();
    slow.close();
  }
});

test('the device in the User Library starts the installed Curve', async () => {
  const home = makeHome('live', '1.0.0');
  assert.equal((await home.start('--setup')).code, 0);
  const api = path.join(device(home), 'node_modules/max-api');
  mkdirSync(api, { recursive: true });
  writeFileSync(path.join(api, 'index.js'),
    'module.exports = { POST_LEVELS: { ERROR: 1 }, post: (t) => console.log("post " + t), outlet: (...a) => console.log(a.join(" ")), addHandler() {} };');
  const run = () => {
    const child = spawn(process.execPath, [path.join(device(home), 'curve-server.js')], { env: { ...home.env, NODE_OPTIONS: '--no-warnings' } });
    const state = { child, output: '' };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { state.output += part; });
    return state;
  };
  const first = run();
  try {
    await until(() => first.output.includes(`Curve runs on port ${home.port}.`), 'the device runs').catch((error) => { throw new Error(`${error.message}\n${first.output}`); });
    assert.equal((await askVersion(home.port)).installed, true);
  } finally { first.child.kill('SIGKILL'); }
  assert.ok(await askVersion(home.port), 'Curve goes on when the device is removed');
  await home.quit();
  rmSync(path.join(home.dataDir, 'program'), { recursive: true, force: true });
  const second = run();
  try {
    await until(() => /state Curve is not installed/.test(second.output), 'a message').catch((error) => { throw new Error(`${error.message}\n${second.output}`); });
  } finally { second.child.kill('SIGKILL'); }
});
