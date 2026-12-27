// Curve's own web server. It serves the page and passes a short list of requests on to
// Curve's control surface in Live, which has no password. For that reason it only answers this computer.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createDeviceControl } from './device-control.mjs';
import { parse } from './engine/session.mjs';
import { confirmVersion, defaultDataDir, placeDevice, placeScript, versionOf } from './install/program.mjs';
import { UpdateError, createUpdater, switchTo } from './install/updater.mjs';
import { MAX_TIMEOUT_MS, checkCall, httpError } from './live/api.mjs';
import { createPreview } from './preview-control.mjs';
import { createKeeper, isOriginal } from './live/originals.mjs';
import { createScriptClient } from './remote-script.mjs';
import { readReportFacts } from './report-log.mjs';
import { SoundError, findSound } from './sound-file.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ADDRESS = '127.0.0.1';
/** How long after its start Curve may install an update by itself. */
const AUTOMATIC_MS = 60 * 1000;
const FIRST_PORT = 3360;
const PORTS_TO_TRY = 10;
/** In the background Curve has no window to close, so it stops when nothing has asked for it for this long. */
const IDLE_CHECKS = 180;
const IDLE_CHECK_MS = 60 * 1000;
/** A write to Live is several requests, so it counts as finished when none came for this long. */
const LIVE_QUIET_MS = 2000;
const CONFIRM_MS = 60 * 1000;
const MAX_LIVE_BYTES = 2 * 1024 * 1024;
const MAX_ORIGINALS_BYTES = 16 * 1024 * 1024;
/** The oldest automation from before Curve is forgotten when the file gets larger. */
const MOST_KEPT_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 16 * 1024 * 1024;
const MAX_STORE_BYTES = 64 * 1024 * 1024;
const FOLDERS = ['web', 'engine', 'live', 'sim', 'vendor'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const SAFETY_HEADERS = {
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-cache',
};

class HttpError extends Error {
  constructor(status, message, errorCode) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
  }
}

/**
 * @param {{port?:number, open?:boolean, liveUrl?:string, dataDir?:string, github?:string, background?:boolean}} [options]
 *   `port`: only this port is tried; 0 means any free one. `liveUrl`: where the control surface answers, for the simulator.
 *   `background`: this process is only for the server and may end itself
 * @returns {Promise<{port:number, url:string, close:() => Promise<void>}>}
 */
export async function startServer({ port, open = false, liveUrl, dataDir = defaultDataDir(), github, background = false, fromLive = false } = {}) {
  let idle = 0;
  const context = {
    script: createScriptClient({ url: liveUrl ?? process.env.CURVE_LIVE_URL }),
    store: createStore(dataDir, versionOf()),
    updater: createUpdater({ dataDir, github }),
    dataDir,
    background,
    updating: false,
    fromLive,
    startedAt: Date.now(),
    deviceSeen: false,
    live: { running: 0, last: 0, closed: false },
  };
  context.originals = keepInFile(dataDir);
  context.preview = createPreview({ call: callFor(context) });
  context.device = createDeviceControl({ preview: context.preview, store: context.store, call: callFor(context), keeper: context.originals });
  const server = http.createServer((request, response) => {
    idle = 0;
    answer(request, response, context).catch((error) => sendError(response, error));
  });
  await listenOnFreePort(server, port);
  const used = server.address().port;
  const url = `http://${ADDRESS}:${used}/`;
  Object.assign(context, {
    port: used,
    stopListening: () => closeServer(server),
    listenAgain: () => listen(server, used),
  });
  if (open) openBrowser(url);
  // The updater of an older Curve does not know every file that belongs in the User Library, such as the control surface
  // before 0.7.0 or the device's picture before 0.8.0. So each version puts its own in place.
  if (background && context.updater.installed) {
    for (const put of [placeDevice, placeScript]) put().catch((error) => console.error(error));
  }
  if (background) {
    // Checks are counted, not hours, so that time spent asleep does not end Curve while its page is open.
    setInterval(() => { idle += 1; if (idle > IDLE_CHECKS) process.exit(0); }, IDLE_CHECK_MS).unref();
    setTimeout(() => keepVersion(context), CONFIRM_MS).unref();
  }
  return { port: used, url, close: () => closeServer(server) };
}

async function listenOnFreePort(server, port) {
  const ports = port === undefined
    ? Array.from({ length: PORTS_TO_TRY }, (_, i) => FIRST_PORT + i) : [port];
  for (const candidate of ports) {
    try {
      await listen(server, candidate);
      return;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error(`Curve could not start, because ${ports.length > 1 ? `the ports ${ports[0]} to ${ports.at(-1)} are` : `port ${ports[0]} is`} in use. Close other copies of Curve, then try again.`);
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, ADDRESS, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

// --- Requests ---

async function answer(request, response, context) {
  refuseOtherSites(request);
  const { pathname, searchParams } = readUrl(request.url);
  const tool = /^\/live\/([a-z-]+)$/.exec(pathname)?.[1];
  if (tool && request.method !== 'GET' && request.method !== 'HEAD') {
    allowMethods(request, ['POST']);
    await passToLive(request, response, { tool, timeout: searchParams.get('timeoutMs'), repeated: searchParams.has('repeated'), context });
  } else if (pathname === '/store') {
    allowMethods(request, ['GET', 'PUT']);
    await handleStore(request, response, context.store);
  } else if (pathname === '/version') {
    allowMethods(request, ['GET']);
    sendJson(response, 200, { version: context.updater.version, installed: context.updater.installed, pid: process.pid, ...(context.failed && { failed: context.failed }) });
  } else if (pathname === '/update') {
    allowMethods(request, ['GET', 'POST']);
    if (request.method === 'GET') {
      refuseCrossSite(request);
      // Only a page that has loaded asks this, so this version works.
      keepVersion(context);
      const status = await context.updater.check({ fresh: searchParams.has('fresh') });
      sendJson(response, 200, { ...status, isAutomatic: await isAutomatic(status, context) });
    } else await handleUpdate(request, response, context);
  } else if (pathname === '/update/key') {
    allowMethods(request, ['PUT', 'DELETE']);
    refuseCrossSite(request);
    const { key } = await readJson(request, 1000);
    try {
      if (request.method === 'PUT') await context.updater.setKey(key);
      else await context.updater.removeKey();
    } catch (error) {
      throw error instanceof UpdateError ? new HttpError(422, error.message) : error;
    }
    sendJson(response, 200, await context.updater.check());
  } else if (pathname === '/sound') {
    allowMethods(request, ['GET']);
    refuseCrossSite(request);
    await sendSound(response, searchParams.get('clip'), context);
  } else if (pathname === '/report') {
    allowMethods(request, ['GET']);
    refuseCrossSite(request);
    sendJson(response, 200, await readReportFacts(context));
  } else if (pathname === '/originals') {
    allowMethods(request, ['GET', 'POST']);
    refuseCrossSite(request);
    if (request.method === 'POST') await changeOriginals(await readJson(request, MAX_ORIGINALS_BYTES), context.originals);
    sendJson(response, 200, { originals: await context.originals.list() });
  } else if (pathname === '/preview' || pathname.startsWith('/preview/')) {
    await handlePreview(request, response, { action: pathname.slice('/preview/'.length), preview: context.preview });
  } else if (pathname === '/device' || pathname.startsWith('/device/')) {
    await handleDevice(request, response, { action: pathname.slice('/device/'.length), searchParams, device: context.device, updater: context.updater });
    if (pathname === '/device/settings') context.deviceSeen = true;
  } else if (pathname === '/quit') {
    allowMethods(request, ['POST']);
    refuseCrossSite(request);
    const { replacing } = await readJson(request, 100);
    if (!context.background) throw new HttpError(409, 'This Curve was not started by the Curve app. Close the window where it was started, or remove the Curve device in Live, to stop it.');
    await closeLive(context.live);
    // Being asked to stop is not a failure, so the next start uses this version again. A Curve that is putting
    // another version in place holds the lock while it waits for this answer.
    if (!replacing) await keepVersion(context);
    response.on('close', () => setTimeout(() => process.exit(0), 50));
    sendJson(response, 200, { ok: true });
  } else {
    allowMethods(request, ['GET', 'HEAD']);
    await sendFile(request, response, pathname);
  }
}

function readUrl(url) {
  try {
    // Parsed by hand, because URL removes ".." before it could be refused.
    const [rawPath, query = ''] = url.split('?', 2);
    return { pathname: decodeURIComponent(rawPath), searchParams: new URLSearchParams(query) };
  } catch {
    throw new HttpError(400, 'This address is not valid.');
  }
}

/**
 * Other websites open in the same browser must not reach Live through this server.
 * The Host check stops a foreign name that points to 127.0.0.1 (DNS rebinding).
 */
function refuseOtherSites({ headers, socket }) {
  const port = socket.localPort;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (port === 80) hosts.push('127.0.0.1', 'localhost');
  if (!hosts.includes(String(headers.host).toLowerCase())) {
    throw new HttpError(403, `Curve only answers at http://127.0.0.1:${port}.`);
  }
  const { origin } = headers;
  if (origin !== undefined && !hosts.some((host) => origin.toLowerCase() === `http://${host}`)) {
    throw new HttpError(403, 'Curve does not answer other websites.');
  }
}

/** A page of another site can send some requests without an Origin, but browsers mark those. */
function refuseCrossSite({ headers }) {
  const site = headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    throw new HttpError(403, 'Curve does not answer other websites.');
  }
}

function allowMethods(request, methods) {
  if (!methods.includes(request.method)) throw new HttpError(405, `This address does not take ${request.method} requests.`);
}

async function readJson(request, maxBytes) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'The request must be sent as JSON.');
  }
  const tooLarge = () => new HttpError(413, `The request is larger than ${maxBytes / 1024 / 1024} MB.`);
  if (Number(request.headers['content-length']) > maxBytes) throw tooLarge();
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > maxBytes) throw tooLarge();
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request is not valid JSON.');
  }
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, { ...SAFETY_HEADERS, 'content-type': TYPES['.json'], ...headers });
  response.end(JSON.stringify(value));
}

function sendError(response, error) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const known = error instanceof HttpError;
  if (!known) console.error(error);
  // The rest of a refused body is not read, so the connection cannot be used again.
  response.setHeader('connection', 'close');
  sendJson(response, known ? error.status : 500, {
    error: known ? error.message : 'Curve\'s server had a problem. The reason is in curve.log, or in the window where Curve was started.',
    ...(known && error.errorCode ? { errorCode: error.errorCode } : {}),
  });
}

// --- Updates ---

/** Answers when the new version is on the disk. The change to it follows, and the page waits for that. */
/**
 * Whether the page may install the update without a click: only right after the Curve app has started Curve. A Curve device
 * that is loaded in Live keeps Curve running, so there is none then, and no Set has to be opened again.
 */
async function isAutomatic({ available, needsInstaller, latest }, { background, fromLive, deviceSeen, startedAt, updating, updater }) {
  return available && !needsInstaller && background && !fromLive && !deviceSeen && !updating
    && Date.now() - startedAt < AUTOMATIC_MS && !await updater.wasTried(latest);
}

async function handleUpdate(request, response, context) {
  refuseCrossSite(request);
  await readJson(request, 100);
  if (!context.background) throw new HttpError(409, 'This Curve was not started by the Curve app, so it cannot update itself. Close it, open the Curve app, then try again.');
  if (context.updating) throw new HttpError(409, 'An update is already being made.');
  context.updating = true;
  context.failed = null;
  let version;
  try {
    version = await context.updater.fetchLatest();
  } catch (error) {
    context.updating = false;
    if (error instanceof UpdateError) throw new HttpError(502, error.message);
    console.error(error);
    throw new HttpError(500, 'The update could not be put in place. Curve was not changed.');
  }
  // The page may be gone after a long download. The update goes on without it.
  if (response.destroyed) return void replaceSelf(version, context);
  response.on('close', () => replaceSelf(version, context));
  return sendJson(response, 200, { version });
}

async function keepVersion({ background, updater, dataDir }) {
  if (background && updater.installed) await confirmVersion(dataDir, updater.version).catch((error) => console.error(error));
}

/** Lets a write to Live finish, then takes no more. */
async function closeLive(live) {
  while (live.running > 0 || Date.now() - live.last < LIVE_QUIET_MS) await new Promise((resolve) => { setTimeout(resolve, 50); });
  live.closed = true;
}

async function replaceSelf(version, context) {
  try {
    const { port, dataDir, stopListening, listenAgain, live } = context;
    await closeLive(live);
    if (await switchTo(dataDir, version, { port, release: stopListening, takeBack: listenAgain })) process.exit(0);
    console.error(`Curve ${version} did not start, so ${context.updater.version} goes on.`);
    live.closed = false;
    // The page waits for an answer to this.
    context.failed = version;
  } catch (error) {
    // Curve may no longer answer on its port. The app and the device start it again.
    console.error(error);
    process.exit(1);
  }
  context.updating = false;
}

// --- Live ---

async function passToLive(request, response, { tool, timeout, repeated, context }) {
  refuseCrossSite(request);
  const args = await readJson(request, MAX_LIVE_BYTES);
  const refusal = checkCall(tool, args);
  if (refusal) throw new HttpError(403, refusal);
  const asked = Math.round(Number(timeout));
  const timeoutMs = asked >= 1 ? Math.min(asked, MAX_TIMEOUT_MS) : MAX_TIMEOUT_MS;
  const answered = await askLive({ tool, args, timeoutMs, repeated, context });
  sendJson(response, answered.status, answered.body);
}

async function askLive({ tool, args, timeoutMs, repeated, context: { script, live, preview } }) {
  if (live.closed) throw new HttpError(503, 'Curve is being updated. Try again in a moment.');
  live.running += 1;
  try {
    await preview.before(tool);
    return await script.ask(tool, args, timeoutMs);
  } catch (error) {
    if (!error.errorCode) throw error;
    throw new HttpError(error.errorCode === 'timeout' ? 504 : 502, error.message, error.errorCode);
  } finally {
    preview.after(tool);
    live.running -= 1;
    // The page asks these all the time, also when nothing is being written: every few seconds whether Live is there,
    // in map mode three times a second which control is selected, and, marked as repeated, where Live is playing.
    const isRepeated = tool === 'ppal-connect' || (tool === 'ppal-live-api' && (repeated || args.path === 'live_set view selected_parameter'));
    if (!isRepeated) live.last = Date.now();
  }
}

/** Asks Live for the server itself, with the same list of allowed requests as for the page. For createLink. */
function callFor(context) {
  return async (tool, args, { timeoutMs = 30000, repeated = false } = {}) => {
    const refusal = checkCall(tool, args);
    if (refusal) throw new HttpError(403, refusal);
    let answered;
    try {
      answered = await askLive({ tool, args, timeoutMs, repeated, context });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      answered = { status: error.status, body: { error: error.message, errorCode: error.errorCode } };
    }
    if (answered.status < 200 || answered.status > 299) throw httpError(answered.status, answered.body);
    return { warnings: [], ...answered.body };
  };
}

// --- The buttons on the device ---

async function handleDevice(request, response, { action, searchParams, device, updater }) {
  refuseCrossSite(request);
  if (action === 'events') {
    allowMethods(request, ['GET']);
    response.writeHead(200, { ...SAFETY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8' });
    await device.listen(response);
  } else if (action === 'steps') {
    allowMethods(request, ['GET']);
    sendJson(response, 200, { steps: device.steps(searchParams.get('revision')) });
  } else if (action === 'knobs') {
    allowMethods(request, ['GET']);
    sendJson(response, 200, device.adding());
  } else if (action === 'stop') {
    allowMethods(request, ['POST']);
    device.stopAdding();
    sendJson(response, 200, { ok: true });
  } else if (action === 'settings') {
    allowMethods(request, ['GET']);
    sendJson(response, 200, { ...await device.settings(), version: updater.version, update: updater.newer() });
  } else if (action === 'take' || action === 'done') {
    allowMethods(request, ['POST']);
    const { id, ok, outcome, text, key } = await readJson(request, 10000);
    if (action === 'done') device.finish(id, { ok: ok === true, text: String(text), ...(['written', 'partly', 'failed', 'unsure', 'first', 'ask'].includes(outcome) && { outcome }), ...(outcome === 'ask' && { key: String(key) }) });
    else if (!device.take(id)) throw new HttpError(409, 'This was done already.');
    sendJson(response, 200, { ok: true });
  } else if (action === '') {
    allowMethods(request, ['POST']);
    const { do: wanted, sure } = await readJson(request, 1000);
    if (!device.isAction(wanted)) throw new HttpError(400, 'This Curve does not know that button. Update Curve.');
    sendJson(response, 200, await device.run(wanted, { sure: typeof sure === 'string' ? sure : undefined }));
  } else throw new HttpError(404, 'There is no such file.');
}

// --- Preview ---

async function handlePreview(request, response, { action, preview }) {
  refuseCrossSite(request);
  if (action === 'events') {
    allowMethods(request, ['GET']);
    response.writeHead(200, { ...SAFETY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8' });
    preview.listen(response);
  } else if (action === 'device') {
    allowMethods(request, ['POST']);
    preview.hear(await readJson(request, 1000));
    sendJson(response, 200, { ok: true });
  } else if (action === 'hold') {
    allowMethods(request, ['POST']);
    await readJson(request, 1000);
    await preview.hold();
    sendJson(response, 200, { ok: true });
  } else if (action === '') {
    allowMethods(request, ['GET', 'POST']);
    if (request.method === 'GET') { sendJson(response, 200, preview.state()); return; }
    sendJson(response, 200, await changePreview(await readJson(request, MAX_PREVIEW_BYTES), preview));
  } else throw new HttpError(404, 'There is no such file.');
}

/** `on` turns it on or off. Without it, `session` replaces the lanes of a Preview that is on. `alone`: then only requests that say so too can replace them. */
async function changePreview({ on, session: raw, written = [], alone = false }, preview) {
  if (on === false) return preview.stop();
  const { session } = raw ? parse(raw) : {};
  if (!session || !Array.isArray(written)) throw new HttpError(400, 'These are no lanes that Curve can play.');
  if (on === true) return preview.start(session, written, { alone });
  await preview.follow(session, written, { alone });
  return { ok: true, ...preview.state() };
}

// --- Files ---

/** The file of an audio clip in the open Set. The request names the clip, and Live says which file that is, so no other file can be asked for. */
/** What Session clips had before Curve wrote into them. The page and the device add to one list. */
async function changeOriginals({ set }, originals) {
  if (!Array.isArray(set) || !set.every(isOriginal)) throw new HttpError(400, 'This is not automation of a clip.');
  await originals.set(set);
}

async function sendSound(response, clipId, context) {
  let found;
  try {
    found = await findSound(clipId, callFor(context));
  } catch (error) {
    if (error instanceof SoundError) throw new HttpError(422, error.message);
    if (error?.name === 'LinkError') throw new HttpError(502, error.message, error.code);
    throw error;
  }
  response.writeHead(200, { ...SAFETY_HEADERS, 'content-type': 'application/octet-stream', 'content-length': found.size, 'cache-control': 'no-store' });
  await pipeline(found.file.createReadStream(), response).catch(() => {});
}

async function sendFile(request, response, pathname) {
  const file = await findFile(pathname);
  const type = file && TYPES[path.extname(file).toLowerCase()];
  if (!type) throw new HttpError(404, 'There is no such file.');
  const content = await readFile(file);
  response.writeHead(200, { ...SAFETY_HEADERS, 'content-type': type, 'content-length': content.length });
  response.end(request.method === 'HEAD' ? undefined : content);
}

/** The real path of a file that may be served, or null. `/x` means `web/x`. */
async function findFile(pathname) {
  const parts = pathname.split('/').slice(1);
  if (/[\\\0:]/.test(pathname) || parts.some((part) => part.startsWith('.'))) return null;
  if (parts.at(-1) === '') parts[parts.length - 1] = 'index.html';
  const inside = FOLDERS.includes(parts[0]) && parts.length > 1 ? parts : ['web', ...parts];
  try {
    const folder = await realpath(path.join(ROOT, inside[0]));
    const file = await realpath(path.join(ROOT, ...inside));
    // Compared after links are followed, so a link cannot lead out of the folder.
    if (!file.startsWith(folder + path.sep) || !(await stat(file)).isFile()) return null;
    return file;
  } catch {
    return null;
  }
}

// --- Saved sessions and presets ---

async function handleStore(request, response, store) {
  refuseCrossSite(request);
  if (request.method === 'GET') {
    const { value, revision, damaged } = await store.read();
    sendJson(response, 200, value, { etag: revision, ...(damaged && { 'x-curve-damaged': damaged }) });
    return;
  }
  const value = await readJson(request, MAX_STORE_BYTES);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'The saved data must be a JSON object.');
  }
  const revision = await store.write(value, { base: request.headers['if-match'], page: request.headers['x-curve-page'], order: Number(request.headers['x-curve-save']) || 0 });
  sendJson(response, 200, { ok: true }, { etag: revision });
}

const revisionOf = (text) => (text === null ? '"none"' : `"${createHash('sha256').update(text).digest('hex').slice(0, 32)}"`);

/** @param {string} folder @param {string} version of this Curve */
function createStore(folder, version) {
  const file = path.join(folder, 'curve.json');
  let last = Promise.resolve();
  let count = 0;
  /** The page that saved last, and what the file held after that. */
  let latest = null;

  /**
   * A copy from before the first save by this version, made once. An older Curve leaves out lanes that it does not
   * know, so whoever goes back to it needs this. The installer makes copies too, but a Curve from the zip has none.
   */
  async function keepCopy() {
    try {
      await mkdir(path.join(folder, 'backups'), { recursive: true });
      await copyFile(file, path.join(folder, 'backups', `before ${version}.json`), constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== 'EEXIST') console.error(error);
    }
  }

  /** One at a time, so that a read never meets a half-finished change. */
  const inTurn = (action) => {
    const result = last.then(action);
    last = result.catch(() => {});
    return result;
  };

  /** The text in the file, or null when there is none. */
  const readText = () => readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

  async function read() {
    const text = await readText();
    const empty = { value: {}, revision: revisionOf(null) };
    if (text === null) return empty;
    try {
      const value = JSON.parse(text);
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return { value, revision: revisionOf(text) };
    } catch { /* handled below, like any other content that is not Curve's */ }
    // Kept under another name, because the next save would replace it.
    const damaged = `curve-damaged-${Date.now()}.json`;
    await rename(file, path.join(folder, damaged));
    return { ...empty, damaged };
  }

  /**
   * Writes a new file and then swaps it in, so a crash cannot leave half a file.
   * `base` is the revision the page started from. If another page saved since, nothing is written.
   */
  async function write(value, { base, page, order = 0 }) {
    const before = await readText();
    const now = revisionOf(before);
    // The same page may send a second save before it has the answer to the first.
    const isOwn = page !== undefined && latest?.page === page && latest.revision === now;
    if (base !== undefined && base !== now && !isOwn) {
      throw new HttpError(412, 'Another Curve page saved changes after this page was opened.', 'conflict');
    }
    // They can also arrive the other way round, because a page that closes does not wait. The later one stays.
    if (isOwn && order < latest.order) return now;
    const text = JSON.stringify(value, null, 1);
    await mkdir(folder, { recursive: true });
    if (!count && before !== null) await keepCopy();
    count += 1;
    const draft = `${file}.${process.pid}-${count}.tmp`;
    try {
      await writeFile(draft, text, { mode: 0o600, flush: true });
      await rename(draft, file);
    } catch (error) {
      await rm(draft, { force: true });
      throw error;
    }
    latest = { page, order, revision: revisionOf(text) };
    return latest.revision;
  }

  return { read: () => inTurn(read), write: (value, from = {}) => inTurn(() => write(value, from)) };
}

/**
 * What Session clips had before Curve wrote into them. In a file, because Curve closes with Live, and the clips are known
 * again later. Without the file it still works until Curve is closed.
 * @param {string} folder @returns {import('./live/originals.mjs').Keeper}
 */
function keepInFile(folder) {
  const file = path.join(folder, 'originals.json');
  let last = Promise.resolve();
  let keeper = null;
  async function open() {
    let first = [];
    try {
      first = JSON.parse(await readFile(file, 'utf8')).originals.filter(isOriginal);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(error);
    }
    return createKeeper(first);
  }
  async function save() {
    const texts = (await keeper.list()).map((one) => JSON.stringify(one));
    for (let size = texts.reduce((sum, text) => sum + text.length, 0); size > MOST_KEPT_BYTES;) size -= texts.shift().length;
    const draft = `${file}.${process.pid}.tmp`;
    await mkdir(folder, { recursive: true });
    await writeFile(draft, `{"originals":[${texts.join(',\n')}]}`, { mode: 0o600, flush: true });
    await rename(draft, file);
  }
  const inTurn = (action) => {
    const result = last.then(async () => { keeper ??= await open(); return action(); });
    last = result.catch(() => {});
    return result;
  };
  return {
    list: () => inTurn(() => keeper.list()),
    set: (originals) => inTurn(async () => { await keeper.set(originals); await save().catch((error) => console.error(error)); }),
  };
}

// --- Started by hand ---

function openBrowser(url) {
  const [command, args] = {
    darwin: ['open', [url]], win32: ['cmd', ['/c', 'start', '', url]],
  }[process.platform] ?? ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

async function isRunDirectly() {
  if (!process.argv[1]) return false;
  const started = await realpath(process.argv[1]).catch(() => '');
  return started === await realpath(fileURLToPath(import.meta.url));
}

if (await isRunDirectly()) {
  try {
    const { url } = await startServer({
      open: process.argv.includes('--open'),
      background: process.argv.includes('--background'),
      fromLive: process.argv.includes('--from-live'),
      port: process.argv.includes('--port') ? Number(process.argv[process.argv.indexOf('--port') + 1]) : undefined,
    });
    console.log(`Curve is running at ${url}\nKeep this window open while you use Curve. To stop, press Ctrl+C.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
