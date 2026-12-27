// The Open Curve button: the patcher, the script behind it, and Curve.app. Max and the Mac's `open` are stand-ins.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { buildAmxd, buildPatcher, parseAmxd } from '../device/build-amxd.mjs';
import { startFakeGithub } from '../scripts/fake-github.mjs';
import { collect } from '../scripts/package.mjs';
import { makeZip } from '../scripts/zip.mjs';

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'curve-device-')));
const skip = process.platform === 'win32' && 'the stand-in for `open` is a shell script';
// Under 32768, because Linux gives out the ports above that to outgoing connections, and Curve then starts on the next free port.
let nextPort = 10000 + (process.pid % 60) * 100;
const homes = [];
const children = [];

after(async () => {
  for (const child of children) child.kill('SIGKILL');
  for (const home of homes) await home.quit();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

async function until(check, what, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => { setTimeout(resolve, 30); });
  }
  throw new Error(`Timed out waiting for: ${typeof what === 'function' ? what() : what}`);
}

// --- The patcher ---

/** Runs the part of the patcher around the button, with what Max's documentation says about each object. */
function runPatcher() {
  const { patcher } = parseAmxd(buildAmxd(buildPatcher()));
  const boxes = new Map(patcher.boxes.map(({ box }) => [box.id, box]));
  const memory = new Map();
  const seen = { node: [], status: [], browser: [], title: '', lit: {}, outcomes: [], preview: [], window: [], timer: 0 };
  function send(id, outlet, value) {
    assert.ok(outlet < boxes.get(id).numoutlets, `${id} has outlet ${outlet}`);
    for (const { patchline: { source, destination } } of patcher.lines) {
      if (source[0] === id && source[1] === outlet) receive(destination[0], destination[1], value);
    }
  }
  function receive(id, inlet, value) {
    const box = boxes.get(id);
    assert.ok(inlet < box.numinlets, `${id} has inlet ${inlet}`);
    if (box.maxclass === 'message') {
      const text = box.text.replace('$1', value);
      if (text.startsWith(';\r')) seen.browser.push(text.slice(2));
      else send(id, 0, text);
      return;
    }
    if (box.maxclass === 'toggle') { memory.set(id, !memory.get(id)); send(id, 0, memory.get(id) ? 1 : 0); return; }
    if (box.maxclass === 'live.text') { assert.match(value, /^set [01]$/); assert.equal(box.mode, 1); seen.lit[id] = value === 'set 1'; }
    if (id === 'obj-title-length') seen.title = value.replace('set ', '');
    if (box.maxclass !== 'newobj') return;
    const [name, ...args] = box.text.split(' ');
    if (name === 'node.script') seen.node.push(value);
    else if (name === 'delay') seen.timer += value === 'stop' ? 0 : 1;
    else if (name === 'prepend') {
      if (id === 'obj-set') seen.status.push(value);
      if (id === 'obj-actions-first') seen.outcomes.push(value);
      send(id, 0, `${args.join(' ')} ${value}`);
    }
    else if (name === 'gate') {
      if (inlet === 0) memory.set(id, Number(value));
      else send(id, (memory.get(id) ?? Number(args[1])) - 1, value);
    } else if (name === 'onebang') {
      if (inlet === 1) memory.set(id, true);
      else if (memory.get(id)) { memory.set(id, false); send(id, 0, 'bang'); } else send(id, 1, 'bang');
    } else if (name === 't') {
      for (let i = args.length - 1; i >= 0; i -= 1) send(id, i, args[i] === 'b' ? 'bang' : value);
    } else if (name === 'route') {
      const [first, ...rest] = String(value).split(' ');
      const found = args.indexOf(first);
      send(id, found < 0 ? args.length : found, found < 0 ? value : rest.join(' ') || 'bang');
    } else if (name === 'sel') {
      const found = args.indexOf(String(value));
      send(id, found < 0 ? args.length : found, found < 0 ? value : 'bang');
    } else if (name === 'deferlow') send(id, 0, value);
    else if (id === 'obj-preview') seen.preview.push(value);
    else if (name === 'thispatcher' || name === 'live.thisdevice') {
      seen.window.push(`${name}: ${value}`);
    } else throw new Error(`The test does not know ${name}`);
  }
  return {
    seen,
    click: () => send('obj-button', 0, 'bang'),
    answer: (word) => send('obj-picture', 0, `answer ${word}`),
    press: (id) => send(id, 0, 'bang'),
    fromScript: (text) => send('obj-node', 0, text),
    fromMax: (text) => send('obj-node', 1, text),
    timeIsUp: () => send('obj-timer', 0, 'bang'),
  };
}

test('a click goes to the script, and waits while the script is starting', () => {
  const { seen, click, fromScript } = runPatcher();
  click();
  click();
  assert.deepEqual(seen.node, []);
  assert.match(seen.status.at(-1), /opens as soon as it is ready/);
  fromScript('state Starting');
  assert.deepEqual(seen.node, ['opencurve']);
  fromScript('state Curve is ready.');
  assert.deepEqual(seen.node, ['opencurve'], 'only once');
  assert.equal(seen.status.at(-1), 'Curve is ready.');
  click();
  assert.deepEqual(seen.node, ['opencurve', 'opencurve']);
  assert.deepEqual(seen.browser, []);
  fromScript('browse http://127.0.0.1:3361/');
  assert.deepEqual(seen.browser, ['max launchbrowser http://127.0.0.1:3361/']);
});

test('a click after the script has ended starts it again, then opens Curve', () => {
  for (const end of ['terminated success', 'start error', 'time']) {
    const { seen, click, fromScript, fromMax, timeIsUp } = runPatcher();
    if (end === 'time') timeIsUp();
    else { fromScript('state Curve is ready.'); fromMax(end); }
    click();
    assert.deepEqual(seen.node, ['script start'], end);
    assert.equal(seen.timer, 1, 'a script that does not answer is noticed again');
    fromScript('state Starting');
    assert.deepEqual(seen.node, ['script start', 'opencurve'], end);
  }
});

test('the other buttons reach the script only while it runs, and otherwise say why not', () => {
  const { seen, press, fromScript, fromMax } = runPatcher();
  press('obj-do-drift');
  assert.deepEqual(seen.node, []);
  assert.match(seen.status.at(-1), /still starting/);
  fromScript('state Curve is ready.');
  press('obj-do-drift');
  press('obj-do-bars-16');
  assert.deepEqual(seen.node, ['action drift', 'action bars 16']);
  fromScript('preview hold 3');
  assert.deepEqual(seen.preview, ['hold 3']);
  fromMax('terminated success');
  assert.deepEqual(seen.preview, ['hold 3', 'off'], 'without the script the knobs go back');
  press('obj-do-write');
  assert.equal(seen.node.length, 2);
  assert.match(seen.status.at(-1), /has stopped/);
  assert.deepEqual(seen.outcomes.map((text) => /still starting|has stopped/.exec(text)?.[0]), ['still starting', 'has stopped'], 'also over the lines');
});

test('the script lights the length and Auto, and a click that does not reach it leaves nothing lit', () => {
  const { seen, press, fromScript, fromMax } = runPatcher();
  press('obj-do-auto');
  assert.equal(seen.lit['obj-do-auto'], false, 'the script is still starting');
  fromScript('state Curve is ready.');
  for (const text of ['lit bars8 1', 'lit bars16 0', 'lit auto 1', 'lit preview 1', 'length Length in bars: 6']) fromScript(text);
  assert.deepEqual([seen.lit['obj-do-bars-8'], seen.lit['obj-do-bars-16'], seen.lit['obj-do-auto'], seen.lit['obj-do-preview']], [true, false, true, true]);
  assert.equal(seen.title, 'Length in bars: 6');
  assert.deepEqual(seen.node, [], 'lighting a button does not press it');
  fromMax('terminated success');
  assert.ok(Object.values(seen.lit).every((on) => !on));
});

/** Where each box with a place is, narrow or wide, after the messages that the patcher sends. */
function placesAfter(id) {
  const boxes = buildPatcher().patcher.boxes.map(({ box }) => box);
  const shown = boxes.filter((box) => box.presentation);
  const places = new Map(shown.map((box) => [box.varname ?? box.id, box.presentation_rect]));
  for (const part of id ? boxes.find((box) => box.id === id).text.split(', ') : []) {
    const [, name, numbers] = /^script sendbox (\S+) presentation_rect ([\d ]+)$/.exec(part);
    assert.ok(places.has(name), name);
    places.set(name, numbers.split(' ').map(Number));
  }
  return { shown, places: [...places] };
}

test('a click on the lines makes the device wide, and the next one narrow again, also before the script runs', () => {
  const { seen, press } = runPatcher();
  press('obj-picture');
  assert.match(seen.window[0], /^live\.thisdevice: setwidth \d+$/, 'first the room, then the places');
  assert.match(seen.window[1], /^thispatcher: script sendbox .*picture presentation_rect 172 8 520 153/);
  press('obj-picture');
  assert.match(seen.window[2], /^thispatcher: script sendbox .*picture presentation_rect 172 8 210 153/);
  assert.equal(seen.window[3], 'live.thisdevice: setwidth 0');
  assert.deepEqual(seen.node, [], 'Curve\'s own window stays closed');
  assert.deepEqual(placesAfter('obj-places-narrow').places, placesAfter().places);
  const width = Number(/\d+$/.exec(seen.window[0]));
  const right = Math.max(...placesAfter('obj-places-wide').places.map(([, [x, , w]]) => x + w));
  assert.ok(width >= right && width < right + 20, `${width} for ${right}`);
});

test('a yes or no to a question reaches the script', () => {
  const { seen, click, fromScript, answer } = runPatcher();
  click();
  fromScript('state Curve is ready.');
  answer('yes');
  assert.equal(seen.node.at(-1), 'action answer yes');
  assert.deepEqual(seen.window, []);
});

test('the layout fits a device, narrow and wide, nothing overlaps, and no text has a stored number of lines', () => {
  for (const box of placesAfter().shown) assert.equal(box.linecount ?? box.presentation_linecount, undefined, `${box.id}: Max would make the box narrower to keep the count`);
  for (const id of [undefined, 'obj-places-wide']) {
    const { places } = placesAfter(id);
    for (const [name, [x, y, w, h]] of places) {
      assert.ok([x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 0 && y + h <= 169, name);
      for (const [other, [x2, y2, w2, h2]] of places) {
        if (other !== name) assert.ok(x >= x2 + w2 || x2 >= x + w || y >= y2 + h2 || y2 >= y + h, `${name} and ${other}`);
      }
    }
  }
});

// --- The script and the app ---

/** A home folder in which the installer has run. */
async function makeHome(name, { window = true } = {}) {
  const folder = path.join(temp, name);
  const contents = path.join(folder, 'Applications/Curve.app/Contents');
  const port = nextPort;
  nextPort += 10;
  const node = path.join(contents, 'Resources/node/x64/node');
  const program = 'window/Curve Window.app/Contents/MacOS/CurveWindow';
  const helper = (version) => path.join(folder, 'data/program/versions', version, 'window/Curve Window.app');
  // collect() has the real window program only after it was built, on a Mac.
  const files = (version, withWindow = window) => collect().filter(({ name }) => !name.startsWith('Curve/window/')).map((file) => {
    let { data } = file;
    if (file.name === 'Curve/package.json') data = Buffer.from(JSON.stringify({ ...JSON.parse(data), version }));
    if (/find-curve\.js$|server\.mjs$/.test(file.name)) data = Buffer.from(data.toString().replace('FIRST_PORT = 3360;', `FIRST_PORT = ${port};`));
    return { ...file, data };
  }).concat(withWindow ? { name: `Curve/${program}`, data: Buffer.from('window'), executable: true } : []);
  for (const file of files('1.0.0')) {
    const to = path.join(contents, 'Resources/curve', file.name.slice('Curve/'.length));
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, file.data);
  }
  mkdirSync(path.dirname(node), { recursive: true });
  copyFileSync(process.execPath, node);
  const library = path.join(folder, 'Music/Ableton/User Library');
  mkdirSync(library, { recursive: true });

  const open = path.join(folder, 'open');
  const log = path.join(folder, 'opened');
  writeFileSync(open, `#!/bin/sh\n[ -z "$NODE_OPTIONS" ] || echo "NODE_OPTIONS" >> "${log}"\necho "$@" >> "${log}"\n[ ! -e "${log}-fails" ]\n`);
  chmodSync(open, 0o755);
  const env = { ...process.env, HOME: folder, CURVE_DATA_DIR: path.join(folder, 'data'), CURVE_KEY_STORE: 'file', CURVE_OPEN: open, CURVE_GITHUB: 'http://127.0.0.1:9' };
  delete env.NODE_OPTIONS;
  const home = {
    folder, contents, port, env, files, helper,
    windowCall: (version = '1.0.0') => `-a ${helper(version)} curve-window://open?port=${port}`,
    opened: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []),
    fail: () => writeFileSync(`${log}-fails`, ''),
    ask: (method, url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }),
    quit: () => home.ask('POST', '/quit', {}).catch(() => {}),
    start: (...options) => new Promise((resolve) => {
      const child = spawn(node, [path.join(contents, 'Resources/curve/install/start.mjs'), ...options], { env });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output += part; });
      child.on('close', (code) => resolve({ code, output }));
    }),
    /** The device in Live. Each line of its input is a message to the script. */
    device() {
      const place = path.join(library, 'Presets/Audio Effects/Max Audio Effect/Curve');
      const api = path.join(place, 'node_modules/max-api');
      mkdirSync(api, { recursive: true });
      writeFileSync(path.join(api, 'index.js'), `
        const handlers = new Map();
        require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => { const [name, ...words] = line.split(' '); handlers.get(name)(...words); });
        module.exports = {
          POST_LEVELS: { ERROR: 'error' }, post: (text) => console.log('post ' + text), outlet: (...words) => console.log(words.join(' ')),
          addHandler: (name, handler) => handlers.set(name, handler),
        };`);
      const child = spawn(process.execPath, [path.join(place, 'curve-server.js')], { env: { ...env, NODE_OPTIONS: '--no-warnings' } });
      children.push(child);
      const device = { child, output: '', click: () => child.stdin.write('opencurve\n'), status: () => device.output.match(/^state .*$/gm)?.at(-1) };
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { device.output += part; });
      return device;
    },
  };
  homes.push(home);
  const setup = await home.start('--setup');
  assert.equal(setup.code, 0, setup.output);
  return home;
}

const hasOpened = (home, count, device) => until(() => home.opened().length >= count, () => `${count} calls of open\n${home.opened()}\n${device?.output}`);

test('the device opens the window: before Curve runs, while it runs, and after it has stopped', { skip }, async () => {
  const home = await makeHome('window');
  const device = home.device();
  device.click();
  await until(() => /^state Starting\. Curve opens/m.test(device.output), 'an answer to the click');
  await hasOpened(home, 1, device);
  assert.deepEqual(home.opened(), [home.windowCall()], 'once, and without the settings of Max');
  await until(() => device.status() === `state Curve is ready.`, 'the port');

  device.click();
  await hasOpened(home, 2, device);

  device.child.stdin.write('action drift\n');
  await until(() => /^state There are no lanes yet/.test(device.status()), () => device.output);

  const lit = () => Object.fromEntries([...device.output.matchAll(/^lit (\S+) ([01])$/gm)].map(([, word, on]) => [word, on]));
  device.child.stdin.write('action auto\n');
  await until(() => lit().auto === '1', () => device.output);
  assert.deepEqual(lit(), { bars2: '0', bars4: '0', bars8: '0', bars16: '1', bars32: '0', auto: '1', preview: '0', knobs: '0' });

  device.child.stdin.write('action write\n');
  await until(() => /^picture outcome first .*\w/m.test(device.output), () => device.output);
  assert.match(device.output, /^picture outcome running /m);
  assert.equal(device.output.match(/^picture draw 16 0 4$/gm).length, 1, 'an empty picture is sent once');

  device.child.stdin.write('action answer yes\n');
  await until(() => /changed since that question/.test(device.status()), () => device.output);

  await home.quit();
  device.click();
  await hasOpened(home, 3, device);
  // The old Curve can still be closing when the click comes, and the device then starts a new one at its next look.
  await until(async () => (await home.ask('GET', '/version').catch(() => null))?.status === 200, 'Curve runs again');
  assert.deepEqual(home.opened(), Array(3).fill(home.windowCall()));
  assert.doesNotMatch(device.output, /^browse/m);
  device.child.kill('SIGKILL');
});

test('the device uses the browser with an app that has no window, and says what to do', { skip }, async () => {
  const home = await makeHome('no-window', { window: false });
  const device = home.device();
  device.click();
  await until(() => device.output.includes(`browse http://127.0.0.1:${home.port}/`), () => device.output);
  await until(() => /web browser.*update Curve or run its newest installer/.test(device.status()), () => device.output);
  assert.deepEqual(home.opened(), []);
  device.child.kill('SIGKILL');
});

test('the device says so when the window does not open', { skip }, async () => {
  const home = await makeHome('fails');
  home.fail();
  const device = home.device();
  device.click();
  await until(() => /window did not open.*installer/.test(device.status()), () => device.output);
  assert.match(device.output, /^post Curve: Command failed/m);
  assert.doesNotMatch(device.output, /^browse/m);
  device.child.kill('SIGKILL');
});

test('a click gets the reason when Curve cannot start', { skip }, async () => {
  const home = await makeHome('gone');
  rmSync(path.join(home.folder, 'data/program'), { recursive: true });
  const device = home.device();
  device.click();
  await until(() => /Curve is not installed/.test(device.status()), () => device.output);
  assert.deepEqual(home.opened(), []);
  device.child.kill('SIGKILL');
});

test('opening the app opens the window, also when Curve runs, and the browser without the window program', { skip }, async () => {
  const home = await makeHome('app');
  for (const count of [1, 2]) {
    const { code, output } = await home.start();
    assert.equal(code, 0, output);
    await hasOpened(home, count);
  }
  assert.deepEqual(home.opened(), Array(2).fill(home.windowCall()));
  assert.equal((await home.start('--no-open')).code, 0);
  assert.equal(home.opened().length, 2);
  renameSync(home.helper('1.0.0'), `${home.helper('1.0.0')}.away`);
  const { output } = await home.start();
  assert.match(output, /web browser/);
  await hasOpened(home, 3);
  assert.equal(home.opened()[2], `http://127.0.0.1:${home.port}/`);
});

test('the app says so when the window does not open', { skip: skip || (process.platform === 'darwin' && 'it would show a real message') }, async () => {
  const home = await makeHome('app-fails');
  home.fail();
  const { output } = await home.start();
  assert.match(output, /window did not open/);
  assert.equal(home.opened().length, 1, 'no browser');
});

test('an update brings the window to a Curve that had none, and its newest version to one that had', { skip }, async () => {
  const github = await startFakeGithub();
  github.isPrivate = false;
  try {
    for (const window of [false, true]) {
      const home = await makeHome(`update-${window}`, { window });
      home.env.CURVE_GITHUB = github.url;
      github.publish('1.1.0', makeZip(home.files('1.1.0', true)));
      assert.equal((await home.start('--no-open')).code, 0);
      const status = await (await home.ask('GET', '/update')).json();
      assert.deepEqual([status.available, status.needsInstaller], [true, false]);
      assert.equal((await home.ask('POST', '/update', {})).status, 200);
      await until(() => home.ask('GET', '/version').then((answer) => answer.json()).then(({ version }) => version === '1.1.0', () => false), 'the new version');
      const program = path.join(home.helper('1.1.0'), 'Contents/MacOS/CurveWindow');
      assert.ok(statSync(program).mode & 0o100, 'it can be run');
      const device = home.device();
      device.click();
      await hasOpened(home, 1, device);
      assert.deepEqual(home.opened(), [home.windowCall('1.1.0')]);
      device.child.kill('SIGKILL');
    }
  } finally {
    await github.close();
  }
});
