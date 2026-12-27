import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const program = read('install/mac/window.m');
const build = read('scripts/build-window.sh');
const check = read('scripts/check-window.sh');

test('the device opens the link that the window program is registered for', () => {
  const [, scheme] = build.match(/<key>CFBundleURLSchemes<\/key><array><string>([^<]+)</);
  assert.equal(scheme, 'curve-window');
  assert.ok(program.includes(`isEqual:@"${scheme}"`));
  assert.ok(check.includes(`${scheme}://open?port=`));
  assert.ok(read('device/find-curve.js').includes(`${scheme}://open?port=`));
});

test('the bundle has the names that the rest of Curve uses', () => {
  assert.match(build, /\/Curve Window\.app"/);
  assert.match(build, /<key>CFBundleIdentifier<\/key><string>app\.curve\.window</);
  assert.match(build, /<key>CFBundleExecutable<\/key><string>CurveWindow</);
  assert.match(build, /-o "\$app\/Contents\/MacOS\/CurveWindow"/);
  assert.match(build, /<key>LSUIElement<\/key><true\/>/);
});

test('the window takes the ports that the server can use', () => {
  const server = read('server.mjs');
  const first = Number(server.match(/FIRST_PORT = (\d+)/)[1]);
  const tries = Number(server.match(/PORTS_TO_TRY = (\d+)/)[1]);
  const [, from, to] = program.match(/FIRST_PORT = (\d+), LAST_PORT = (\d+)/).map(Number);
  assert.deepEqual([from, to], [first, first + tries - 1]);
});

test('the grey behind the page is the page\'s own', () => {
  const [light, dark] = [...read('web/style.css').matchAll(/--bg: #(\w+)/g)].map((m) => m[1]);
  const [, darkPart, lightPart] = program.match(/dark \? 0x(\w\w) : 0x(\w\w)/);
  assert.deepEqual([light, dark], [lightPart.repeat(3), darkPart.repeat(3)]);
});

test('the scripts can be run and have no syntax errors', { skip: process.platform === 'win32' }, () => {
  for (const file of ['scripts/build-window.sh', 'scripts/check-window.sh']) {
    assert.ok(statSync(path.join(ROOT, file)).mode & 0o100, `${file} is not executable`);
    const { status, stderr } = spawnSync('bash', ['-n', path.join(ROOT, file)], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
  }
});

test('the Info.plist is well-formed', { skip: spawnSync('python3', ['--version']).status !== 0 }, () => {
  const plist = build.match(/<<PLIST\n([\s\S]*?)\nPLIST/)[1].replaceAll('$version', '1.2.3').replaceAll('$icon_entry', '');
  const { status, stdout, stderr } = spawnSync('python3', ['-c',
    'import json, plistlib, sys; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))'], { input: plist, encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  const info = JSON.parse(stdout);
  assert.equal(info.CFBundleShortVersionString, '1.2.3');
  assert.equal(info.NSAppTransportSecurity.NSAllowsLocalNetworking, true);
});
