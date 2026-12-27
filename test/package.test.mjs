import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAmxd, buildPatcher, parseAmxd } from '../device/build-amxd.mjs';
import { makePackage } from '../scripts/package.mjs';
import { buildDemo, ESBUILD } from '../scripts/build-demo.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const temp = mkdtempSync(path.join(tmpdir(), 'curve-test-'));
const children = [];
after(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(temp, { recursive: true, force: true });
});

async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

test('Curve.amxd on disk is what the generator makes', () => {
  assert.deepEqual(readFileSync(path.join(ROOT, 'device/Curve.amxd')), buildAmxd(buildPatcher()));
});

test('Curve.amxd is an audio effect whose audio passes through', () => {
  const { type, meta, patcher } = parseAmxd(readFileSync(path.join(ROOT, 'device/Curve.amxd')));
  assert.equal(type, 'aaaa');
  assert.equal(meta, 1);
  assert.equal(patcher.project.amxdtype, 1633771873);
  const wires = patcher.lines.map(({ patchline: p }) => [...p.source, ...p.destination].join(' '));
  assert.ok(wires.includes('obj-in 0 obj-out 0') && wires.includes('obj-in 1 obj-out 1'));
  assert.equal(wires.filter((w) => / obj-out \d$/.test(w)).length, 2, 'nothing else reaches the audio output');
});

test('every wire in the device joins an outlet and an inlet that exist', () => {
  const { patcher } = parseAmxd(buildAmxd(buildPatcher()));
  const boxes = new Map(patcher.boxes.map(({ box }) => [box.id, box]));
  assert.equal(boxes.size, patcher.boxes.length, 'ids are unique');
  for (const { patchline: { source, destination } } of patcher.lines) {
    assert.ok(source[1] < boxes.get(source[0]).numoutlets, `outlet ${source}`);
    assert.ok(destination[1] < boxes.get(destination[0]).numinlets, `inlet ${destination}`);
  }
});

const producerPal = path.join(process.env.HOME ?? '', 'ref/producer-pal/max-for-live-device/Producer_Pal.amxd');
test('the parser reads a real device', { skip: !existsSync(producerPal) }, () => {
  const device = parseAmxd(readFileSync(producerPal));
  assert.equal(device.type, 'mmmm');
  assert.equal(device.meta, 1);
  assert.ok(device.patcher.boxes.length > 10);
});

test('launchers have the right line endings and permission', () => {
  const mac = path.join(ROOT, 'Start Curve.command');
  assert.ok(!readFileSync(mac, 'latin1').includes('\r'));
  assert.ok(statSync(mac).mode & 0o100);
  assert.equal(spawnSync('bash', ['-n', mac]).status, 0);
  assert.ok(!/[^\r]\n/.test(readFileSync(path.join(ROOT, 'Start Curve.bat'), 'latin1')));
});

test('the Mac launcher explains what to do without Node', () => {
  // A copy whose usual places for Node do not exist, because this computer may have Node in one of them.
  const folder = path.join(temp, 'no-node');
  mkdirSync(path.join(folder, 'device'), { recursive: true });
  for (const file of ['server.mjs', 'device/launch.mjs']) writeFileSync(path.join(folder, file), '');
  const launcher = path.join(folder, 'Start Curve.command');
  writeFileSync(launcher, readFileSync(path.join(ROOT, 'Start Curve.command'), 'utf8').replaceAll(/\/(?:usr\/local|opt|Applications)\//g, '/nowhere/'));
  const run = spawnSync('/bin/bash', [launcher], {
    env: { PATH: '/usr/bin:/bin', HOME: folder }, input: 'x', encoding: 'utf8', timeout: 10000,
  });
  if (/Node/.test(run.stdout) === false && existsSync('/usr/bin/node')) return; // Node came from the PATH
  assert.equal(run.status, 1);
  assert.match(run.stdout, /https:\/\/nodejs\.org/);
});

/** A copy of the device folder with a stand-in for Max and for server.mjs. */
function deviceCopy(name, firstPort) {
  const root = path.join(temp, name);
  cpSync(path.join(ROOT, 'device'), path.join(root, 'device'), { recursive: true });
  const api = path.join(root, 'node_modules/max-api');
  mkdirSync(api, { recursive: true });
  writeFileSync(path.join(api, 'index.js'),
    `module.exports = { POST_LEVELS: { ERROR: 'error' }, post: (t) => console.log('post ' + t), outlet: (...a) => console.log(a.join(' ')), addHandler() {} };`);
  for (const file of ['package.json', 'device-control.mjs', 'preview-control.mjs', 'remote-script.mjs', 'report-log.mjs', 'sound-file.mjs']) cpSync(path.join(ROOT, file), path.join(root, file));
  for (const folder of ['engine', 'install', 'live', 'remote-script', 'sim', 'vendor', 'web']) cpSync(path.join(ROOT, folder), path.join(root, folder), { recursive: true });
  // Other ports, so that a Curve already running on this computer does not take part.
  for (const file of ['server.mjs', 'device/find-curve.js']) {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(text, /FIRST_PORT = 3360;/);
    writeFileSync(path.join(root, file), text.replace('FIRST_PORT = 3360;', `FIRST_PORT = ${firstPort};`));
  }
  return root;
}

function startDevice(root) {
  const child = spawn(process.execPath, [path.join(root, 'device/curve-server.js')], {
    cwd: temp, env: { ...process.env, HOME: temp, APPDATA: temp, XDG_DATA_HOME: temp },
  });
  const device = { child, output: '' };
  child.stdout.on('data', (d) => { device.output += d; });
  child.stderr.on('data', (d) => { device.output += d; });
  children.push(child);
  return device;
}

const lastPort = (device) => Number([...device.output.matchAll(/^post Curve runs on port (\d+)/gm)].at(-1)?.[1]);

test('two devices share one server, and the second takes over when the first goes', async () => {
  const root = deviceCopy('two', 43360);
  const devices = [startDevice(root), startDevice(root)];
  const settled = () => devices.every((d) => /^state Curve is ready/m.test(d.output)) && lastPort(devices[0]) === lastPort(devices[1]);
  await until(settled, 'both devices running').catch((error) => {
    throw new Error(`${error.message}\n${devices.map((d) => d.output).join('\n---\n')}`);
  });
  const port = lastPort(devices[0]);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);

  const isShared = (d) => /started by another Curve/.test(d.output.match(/^post Curve runs.*$/gm).at(-1));
  const [owner, other] = isShared(devices[0]) ? [devices[1], devices[0]] : devices;
  owner.child.kill('SIGTERM');
  await until(() => !isShared(other) && other.output.trim().endsWith('state Curve is ready.'), 'the other device takes over');
  assert.equal((await fetch(`http://127.0.0.1:${lastPort(other)}/`)).status, 200);
  other.child.kill('SIGTERM');
});

test('the device works when a Preview file is missing or broken', async () => {
  for (const [name, port, spoil] of [['no-preview', 43390, (file) => rmSync(file)], ['bad-preview', 43400, (file) => writeFileSync(file, 'this is no script')]]) {
    const root = deviceCopy(name, port);
    spoil(path.join(root, 'device/preview-listener.js'));
    const device = startDevice(root);
    await until(() => /^state Curve is ready/m.test(device.output), 'Curve is ready');
    assert.match(device.output, /^post Curve: Preview does not work/m);
    assert.equal((await fetch(`http://127.0.0.1:${lastPort(device)}/`)).status, 200);
    device.child.kill('SIGTERM');
  }
});

test('the device says so when files are missing', async () => {
  const root = deviceCopy('missing', 43380);
  rmSync(path.join(root, 'server.mjs'));
  const device = startDevice(root);
  await until(() => /^state Some Curve files are missing/m.test(device.output), 'a message');
  device.child.kill('SIGTERM');
});

test('another program on the port is not taken for Curve', async () => {
  const { default: { isCurve } } = await import('../device/find-curve.js');
  const server = createServer((_, response) => response.end('<title>Something else</title>'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  assert.equal(await isCurve(server.address().port), false);
  server.close();
});

test('the zip starts from an unpacked copy', async () => {
  const { file, result } = await makePackage(path.join(temp, 'dist'));
  assert.match(result, /files served/);
  const names = spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' }).stdout;
  assert.match(names, /^Curve\/device\/Curve\.amxd$/m);
  assert.match(names, /^Curve\/remote-script\/Curve\/__init__\.py$/m);
  assert.doesNotMatch(names, /test|__pycache__|CONTRACT|build-amxd|node_modules|\.git/);
});

test('the demo is one file', { skip: !existsSync(ESBUILD) }, async () => {
  const html = await buildDemo();
  assert.match(html, /<title>/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link/);
});
