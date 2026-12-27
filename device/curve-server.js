'use strict';
// Runs inside Node for Max, started by Curve.amxd. CommonJS, so it loads in every version of
// Node for Max; server.mjs is an ES module and is loaded with import().
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const max = require('max-api');
const { FIRST_PORT, NO_WINDOW, cleanEnv, findCurve, hasWindows, isCurve, openWindow, windowProblem } = require('./find-curve.js');

const CHECK_MS = 3000;
const parentPid = process.ppid;

let own = null; // the server this device started
let port = null; // the port in use, here or in another Curve
let running = ''; // what the status line says while all is well
const READY = 'Curve is ready.';
let state = '';
let busy = false;
let wanted = false; // Open Curve was clicked, and Curve has not been opened yet
const STARTING = 'Starting. Curve opens as soon as it is ready.';

function show(text) {
  state = text;
  // Separate words, because Max may put quotation marks around one symbol that contains spaces.
  max.outlet('state', ...text.split(' '));
}

const LENGTHS = [2, 4, 8, 16, 32];
let lit = null; // the length, Auto and Preview, as Curve said last

const WRITTEN_MS = 7000;
let outcome = '';
let outcomeTimer;
/** Shows over the lines what a press of Write did: one of the OUTCOMES in curve-picture.js. '' shows the lines again. */
function showOutcome(kind, text = '') {
  clearTimeout(outcomeTimer);
  if (!kind && !outcome) return;
  outcome = kind;
  max.outlet('picture', 'outcome', kind || 'none', ...text.replace(/^Nothing was written\. /, '').split(' ').filter(Boolean));
  if (kind === 'written') outcomeTimer = setTimeout(showOutcome, WRITTEN_MS, '');
}

let drawn = '';
/** Sends the lines to curve-picture.js, which draws them. Only when they changed, because drawing takes time from Live. */
function showPicture(picture) {
  const { lanes = [], bars = 0, beats = 4, more = 0 } = picture ?? {};
  const text = JSON.stringify([lanes, bars, beats, more]);
  if (text === drawn) return;
  drawn = text;
  // Max may put quotation marks around a name that contains ordinary spaces.
  const word = (value) => String(value ?? '').replace(/\s/g, '\u00a0') || '\u00a0';
  for (const { name, full = name, isWritten, low, high, axis = ['', '', ''], values, texts = [] } of lanes) {
    max.outlet('picture', 'lane', isWritten ? 1 : 0, ...[name, full, low, high, ...axis].map(word), ...values);
    if (texts.length) max.outlet('picture', 'texts', ...texts.map(word));
  }
  max.outlet('picture', 'draw', bars, more, beats);
}

/** The device's files as they were when Live loaded them, because an update replaces them while Live goes on with the old ones. */
const readOwnFiles = () => ['Curve.amxd', 'curve-picture.js', 'curve-preview.js', 'curve-server.js', 'preview-listener.js'].map((name) => {
  try { return fs.readFileSync(path.join(__dirname, name)).toString('latin1'); } catch { return null; }
}).join();
const loadedFiles = readOwnFiles();
let seenVersion = null;
let looksLeft = 0;
let isReplaced = false;

/** Says in the status line that there is an update, or that Live has to load the device again after one. */
function showUpdate({ version, update }) {
  if (seenVersion && version !== seenVersion) looksLeft = 10;
  seenVersion = version ?? seenVersion;
  // Curve puts the files in place in the first moments after it has started.
  if (looksLeft > 0 && !isReplaced) { looksLeft -= 1; isReplaced = readOwnFiles() !== loadedFiles; }
  const before = running;
  if (isReplaced) running = 'Curve was updated. Save your Set and open it again to update this device.';
  else running = update ? `Curve ${update} is out. Click Open Curve to update.` : READY;
  // What a button has just said stays.
  if (running !== before && state === before) show(running);
}

/** Lights the length that the lanes have, and Auto, Preview and Add Knobs while they are on. A click has changed its own button already, so `always` sets all of them. */
async function showSettings(always = false) {
  const before = JSON.stringify(lit);
  const answer = port && await askServer('GET', '/device/settings').catch(() => null);
  // A Curve from before these lights has no such address, and answers with a text only.
  if (answer && typeof answer.auto === 'boolean') lit = { bars: answer.bars, auto: answer.auto, preview: answer.preview === true, write: answer.write, adding: answer.adding === true };
  if (answer?.picture !== undefined) showPicture(answer.picture);
  if (answer) showUpdate(answer);
  if (!always && (acting || waiting.length || JSON.stringify(lit) === before)) return;
  // The lanes were changed or written in Curve's window meanwhile, so what was said about them is out of date.
  if (!always) { question = ''; showOutcome(''); }
  for (const bars of LENGTHS) max.outlet('lit', `bars${bars}`, lit?.bars === bars ? 1 : 0);
  max.outlet('lit', 'auto', lit?.auto ? 1 : 0);
  max.outlet('lit', 'preview', lit?.preview ? 1 : 0);
  max.outlet('lit', 'knobs', lit?.adding ? 1 : 0);
  max.outlet('place', ...String(lit?.write || ' ').split(' '));
  // Curve's window has lengths for which there is no button here.
  max.outlet('length', 'Length', 'in', ...(lit?.bars && !LENGTHS.includes(lit.bars) ? ['bars:', String(lit.bars)] : ['bars']));
}

/** The port is only of use to someone who looks for a fault, so it is in the Max Console and not on the device. */
function usePort(next, isShared = false) {
  port = next;
  max.post(`Curve runs on port ${next}${isShared ? ' and was started by another Curve' : ''}.`);
  // The patcher may show that Curve was still starting.
  outcome ||= 'first';
  showOutcome('');
  running = READY;
  show(running);
}

async function stopOwn() {
  const server = own;
  own = null;
  if (server) await server.close();
}

async function connect() {
  port = null;
  const found = await findCurve();
  if (found) {
    usePort(found, true);
    return;
  }
  if (await startInstalled()) return;
  const { startServer } = await import(pathToFileURL(path.join(__dirname, '..', 'server.mjs')).href);
  own = await startServer({});
  const { placeScript } = await import(pathToFileURL(path.join(__dirname, '..', 'install', 'program.mjs')).href);
  await placeScript().catch((error) => max.post(`Curve's control surface was not put in place: ${error.message}`));
  // Two devices in one Set load at the same moment and can both start. The lower port stays.
  const lower = await findCurve({ first: FIRST_PORT, end: own.port });
  if (lower) {
    await stopOwn();
    usePort(lower, true);
  } else {
    usePort(own.port);
  }
}

/**
 * After the installer, only this folder's files are in Live's User Library. Curve itself is elsewhere,
 * so that updates do not depend on Live. It then runs on its own, with its own copy of Node.
 */
async function startInstalled() {
  // In an unpacked zip the device is in Curve's own "device" folder, and Curve is beside it.
  if (path.basename(__dirname) === 'device') return false;
  const current = readInstalled();
  if (!current) throw new Error('not installed');
  const start = path.join(installedFolder(), 'install', 'start.mjs');
  if (!fs.existsSync(start) || !fs.existsSync(String(current.node))) throw new Error('not installed');
  await new Promise((resolve, reject) => {
    execFile(current.node, [start, '--no-open'], { env: cleanEnv(), timeout: 120000 }, (error) => (error ? reject(error) : resolve()));
  });
  const found = await findCurve();
  if (!found) throw new Error('Curve did not answer after it was started.');
  usePort(found);
  return true;
}

/** @returns {{version:string, node:string}|null} what the installer or an update wrote last */
function readInstalled() {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataFolder(), 'program', 'current.json'), 'utf8'));
  } catch {
    return null;
  }
}

function installedFolder() {
  const current = readInstalled();
  return current && path.join(dataFolder(), 'program', 'versions', String(current.version));
}

/** The folder of the version that runs. Just after an update, current.json can still name the one before. */
async function runningFolder() {
  const { version, installed } = await askServer('GET', '/version').catch(() => ({}));
  const folder = installed && /^[\w.-]+$/.test(version) && path.join(dataFolder(), 'program', 'versions', version);
  return folder && fs.existsSync(folder) ? folder : installedFolder();
}

/**
 * Only after a click. When Curve comes back on another port, the window is not sent there by itself, because that
 * would put it in front of Live, or open it again after it was closed.
 */
async function openCurve() {
  try {
    if (await openWindow(port, await runningFolder())) {
      show(running);
      return;
    }
  } catch (error) {
    max.post(`Curve: ${error.message}`, max.POST_LEVELS.ERROR);
    show(windowProblem(port));
    return;
  }
  max.outlet('browse', `http://127.0.0.1:${port}/`);
  show(hasWindows ? NO_WINDOW : running);
}

/** The same folder as in install/program.mjs, which this file cannot load after it is copied. */
function dataFolder() {
  if (process.env.CURVE_DATA_DIR) return process.env.CURVE_DATA_DIR;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Curve');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Curve');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'curve');
}

function explain(error) {
  max.post(`Curve: ${error && error.stack ? error.stack : error}`, max.POST_LEVELS.ERROR);
  if (/in use/.test(error?.message)) return 'The ports that Curve needs are in use. Restart the computer and try again.';
  if (error?.message === 'not installed') return 'Curve is not installed on this computer. Open the Curve app once, or run the Curve installer.';
  return error && error.code === 'ERR_MODULE_NOT_FOUND'
    ? 'Some Curve files are missing. Keep the whole Curve folder together.'
    : 'Curve could not start. The Max Console shows the reason.';
}

function maxHasGone() {
  if (process.ppid !== parentPid) return true;
  try {
    process.kill(parentPid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

async function check() {
  if (maxHasGone()) process.exit(0);
  if (busy) return;
  busy = true;
  do {
    const open = wanted;
    wanted = false;
    try {
      // The Curve that was in use may have been closed; then this device starts its own.
      if (!own && !(port && (await isCurve(port)))) {
        if (open) show(STARTING);
        await connect();
      } else if (!open) show(state);
      if (open || wanted) {
        wanted = false;
        await openCurve();
      }
      await showSettings();
    } catch (error) {
      // A click is then answered by the reason. Curve must not open by itself much later.
      wanted = false;
      show(explain(error));
    }
  } while (wanted);
  busy = false;
}

// The patcher holds a click back until the first "state", because Max drops messages to a script that is not ready.
max.addHandler('opencurve', () => {
  wanted = true;
  if (!own && !port) show(STARTING);
  check();
});

// --- The other buttons ---

/** A write can take several calls of up to 55 seconds each. */
const ACTION_TIMEOUT_MS = 200 * 1000;
let acting = false;
/** One at a time. A button that is clicked more often than this can follow is not carried out much later. */
const MOST_WAITING = 5;
const waiting = [];
/** The key of the question over the lines, or ''. Curve only takes a yes for the question that was shown. */
let question = '';

/** @returns {Promise<{text:string, adding?:boolean}>} what the Curve on this port says about the action */
function askCurve(action, sure) {
  return askServer('POST', '/device', JSON.stringify({ do: action, ...(action === 'write' && { sure }) }));
}

function askServer(method, address, body = '') {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path: address, method, timeout: ACTION_TIMEOUT_MS,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (response) => {
      let answer = '';
      response.setEncoding('utf8');
      response.on('data', (part) => { answer += part; });
      response.on('error', reject);
      response.on('end', () => {
        // A Curve from before the buttons has no such address.
        if (response.statusCode === 404 || response.statusCode === 405) return resolve({ outcome: 'first', text: 'This device is newer than Curve. Click Open Curve and update Curve.' });
        try {
          const { error, ...result } = JSON.parse(answer);
          return resolve({ ...result, text: String(result.text || error || '') });
        } catch (error) {
          return reject(error);
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('Curve did not answer.')));
    request.on('error', reject);
    request.end(body);
  });
}

async function act() {
  if (acting) return;
  acting = true;
  while (waiting.length) {
    let action = waiting.shift();
    const asked = question;
    question = '';
    if (action.startsWith('answer ')) {
      if (action === 'answer no' || !asked) {
        showOutcome('');
        show(asked ? 'Nothing was written.' : 'The lanes have changed since that question. Press Write again.');
        continue;
      }
      action = 'write yes';
    }
    const sure = action === 'write yes' ? asked : '';
    action = action.replace(' yes', '');
    if (action === 'write') {
      show('Writing into Live.');
      showOutcome('running', 'Your lines are on their way into Live.');
    } else showOutcome('');
    try {
      const { text, adding, outcome: kind = 'failed', key = '' } = await askCurve(action, sure);
      if (action === 'write' && kind === 'ask') question = key;
      show(question ? 'Curve has a question about this write.' : text);
      if (action === 'write') showOutcome(kind, text);
      if (adding) followAdding();
    } catch (error) {
      max.post(`Curve: ${error.message}`, max.POST_LEVELS.ERROR);
      show('Curve did not answer. Wait a few seconds, then try again.');
      if (action === 'write') showOutcome('unsure', 'Curve did not answer, so it is not known if anything was written. Look at the clip in Live. Then wait a few seconds and try again.');
      waiting.length = 0;
    }
    if (!waiting.length) await showSettings(true);
  }
  acting = false;
}

const ADDING_MS = 400;
let following = false;
/** While knobs are added, Curve says which ones it got. */
async function followAdding() {
  if (following) return;
  following = true;
  let shown = state;
  for (;;) {
    await new Promise((resolve) => { setTimeout(resolve, ADDING_MS); });
    // A button was pressed meanwhile, and its answer comes by itself.
    if (acting || waiting.length) continue;
    const answer = await askServer('GET', '/device/knobs').catch(() => null);
    if (acting || !answer) { if (!answer) break; continue; }
    if ((answer.on || /stopped/.test(answer.text)) && answer.text && answer.text !== shown) { shown = answer.text; show(shown); showSettings(); }
    if (!answer.on) break;
  }
  following = false;
  showSettings();
}

max.addHandler('action', (...words) => {
  if (!port) {
    show('Curve is still starting. Click again in a moment.');
    showOutcome('first', 'Curve is still starting. Click again in a moment.');
    showSettings(true);
    return;
  }
  if (waiting.length < MOST_WAITING) waiting.push(words.join(' '));
  act();
});

// The rest of the device works without Preview, whatever is wrong with it.
try {
  const { listenForPreview } = require('./preview-listener.js');
  const preview = listenForPreview({
    port: () => port, say: (...words) => max.outlet('preview', ...words),
    onProblem: (error) => max.post(`Curve: Preview: ${error.stack}`, max.POST_LEVELS.ERROR),
  });
  max.addHandler('preview', (...words) => preview.hear(...words));
} catch (error) {
  max.post(`Curve: Preview does not work: ${error.stack}`, max.POST_LEVELS.ERROR);
}

process.on('disconnect', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
process.on('SIGHUP', () => process.exit(0));

show('Starting');
check();
setInterval(check, CHECK_MS);
