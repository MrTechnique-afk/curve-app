'use strict';
// Finds a Curve server that is already running, so a second device or window uses it
// and does not start another one. It also opens Curve's window. CommonJS, because Node for Max loads curve-server.js
// that way. Both are in one file, because an update from 0.4.0 puts only the device files of 0.4.0 in the User Library.
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const FIRST_PORT = 3360;
const PORTS_TO_TRY = 10;

/**
 * @param {number} port
 * @returns {Promise<boolean>} whether the Curve page is served on this port
 */
function isCurve(port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (part) => {
        body += part;
        if (body.length > 65536) request.destroy();
      });
      response.on('end', () => resolve(response.statusCode === 200 && /<title>\s*Curve\b/i.test(body)));
      response.on('close', () => resolve(false));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

/**
 * @param {{first?:number, end?:number}} [range] looks at first..end-1
 * @returns {Promise<number|null>} the lowest port that serves Curve
 */
async function findCurve({ first = FIRST_PORT, end = first + PORTS_TO_TRY } = {}) {
  const ports = Array.from({ length: Math.max(0, end - first) }, (_, i) => first + i);
  const found = await Promise.all(ports.map((port) => isCurve(port)));
  const index = found.indexOf(true);
  return index < 0 ? null : ports[index];
}

// --- Curve's window ---

/** Tests put another command here, and are then treated as a Mac. */
const TEST_OPEN = process.env.CURVE_OPEN;
const hasWindows = process.platform === 'darwin' || TEST_OPEN !== undefined;
const WINDOW_APP = 'Curve Window.app';
const OPEN_TIMEOUT_MS = 30000;
const NO_WINDOW = 'Opened in your web browser. To give Curve its own window, update Curve or run its newest installer.';
const windowProblem = (port) => `Curve's window did not open. Run the newest Curve installer, or go to http://127.0.0.1:${port}/ in your web browser.`;

/** Settings that Max uses for its own Node must not reach the programs that are started from it. */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NODE_|DYLD_)/.test(name)));
}

/**
 * @param {string|null|undefined} folder an installed version. An update brings the window in the same way as the rest
 * @returns {string|null} the window program in it, or null when there is none
 */
function findWindow(folder) {
  if (!hasWindows || !folder) return null;
  const app = path.join(folder, 'window', WINDOW_APP);
  return fs.existsSync(app) ? app : null;
}

/**
 * Opens Curve's window, or brings it to the front.
 * @returns {Promise<boolean>} false when there is no window program. Rejects when there is one but it did not open
 */
function openWindow(port, folder) {
  const app = findWindow(folder);
  if (!app) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    execFile(TEST_OPEN ?? '/usr/bin/open', ['-a', app, `curve-window://open?port=${port}`], { env: cleanEnv(), timeout: OPEN_TIMEOUT_MS },
      (error) => (error ? reject(error) : resolve(true)));
  });
}

function openBrowser(url) {
  const [command, args] = hasWindows ? [TEST_OPEN ?? '/usr/bin/open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => console.log(`Open ${url} in your browser.`)).unref();
}

/** For the app and the start files. The device uses Max to open the browser. Rejects like openWindow. */
async function openCurve(port, folder) {
  if (await openWindow(port, folder)) return;
  openBrowser(`http://127.0.0.1:${port}/`);
  if (hasWindows) console.log(NO_WINDOW);
}

module.exports = {
  FIRST_PORT, PORTS_TO_TRY, NO_WINDOW, hasWindows, isCurve, findCurve, cleanEnv, openWindow, openCurve, windowProblem,
};
