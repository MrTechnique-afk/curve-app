// Serves the simulated Set the way Curve's control surface serves the real one: 127.0.0.1:3370.
//
//   npm run sim                      the ordinary Set
//   npm run sim -- --lockEnvelopes   with a switch on; also --offline,
//                                    --liveVersion=12.3, --withGroup, --port=3371
//
// Extra addresses for trying things by hand:
//   GET  /sim/state                  everything in the Set, lanes included
//   POST /sim/switches  {"lockEnvelopes":true}
//   POST /sim/click     {"parameter":"t1/d1/p2"}

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { SCRIPT_VERSION } from '../live/api.mjs';
import { createSimLive, SimHttpError } from './sim-live.mjs';

const MAX_BODY = 2 * 1024 * 1024;
const MAX_TIMEOUT = 55_000;

/**
 * @param {object} [options]
 * @param {number} [options.port] 0 picks a free port
 * @param {ReturnType<createSimLive>} [options.sim]
 * @returns {Promise<{port:number, url:string, sim:ReturnType<createSimLive>, close:()=>Promise<void>}>}
 */
export function startSimServer({ port = 3370, sim = createSimLive() } = {}) {
  const server = createServer((req, res) => answer(sim, req, res));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const used = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
      const close = () => new Promise((done) => { server.close(() => done()); server.closeAllConnections?.(); });
      resolve({ port: used, url: `http://127.0.0.1:${used}`, sim, close });
    });
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function answer(sim, req, res) {
  try {
    await route(sim, req, res);
  } catch (error) {
    // The offline switch: close the connection without an answer, as when nothing is listening.
    if (error instanceof SimHttpError && error.status === 0) req.socket.destroy();
    else if (error.status) send(res, error.status, { error: error.message });
    else send(res, 500, { error: 'Internal server error', detail: error.message });
  }
}

const httpError = (status, message) => Object.assign(new Error(message), { status });

async function route(sim, req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (foreignOrigin(req)) throw httpError(403, 'cross-site /api/tools calls are not allowed');
  if (url.pathname.startsWith('/sim/')) return simRoute(sim, req, res, url.pathname);
  // Curve looks for its control surface here, and must find this one in its place.
  if (url.pathname === '/ping' && !sim.switches.offline) return send(res, 200, { curve: true, scriptVersion: SCRIPT_VERSION });
  if (url.pathname === '/api/tools' && req.method === 'GET') {
    if (sim.switches.offline) throw new SimHttpError(0, {});
    return send(res, 200, sim.toolList());
  }
  const tool = /^\/api\/tools\/([^/]+)$/.exec(url.pathname)?.[1];
  if (!tool || req.method !== 'POST') throw httpError(404, 'Not found');
  checkQuery(url.searchParams);
  const args = await readBody(req);
  const { status, body } = sim.request(decodeURIComponent(tool), args);
  return send(res, status, body);
}

async function simRoute(sim, req, res, path) {
  if (path === '/sim/state' && req.method === 'GET') return send(res, 200, sim.state);
  if (req.method !== 'POST') throw httpError(404, 'Not found');
  const body = await readBody(req);
  try {
    if (path === '/sim/switches') sim.setSwitches(body);
    else if (path === '/sim/click') sim.clickParameter(body.parameter);
    else throw httpError(404, 'Not found');
  } catch (error) {
    throw httpError(error.status ?? 400, error.message);
  }
  return send(res, 200, { switches: sim.switches, selectedParameter: sim.state.selectedParameter });
}

/** A page on another site may not use the simulator. Programs that send no Origin may. */
function foreignOrigin(req) {
  const { origin, host } = req.headers;
  return req.method !== 'GET' && origin != null && origin !== `http://${host}`;
}

function checkQuery(params) {
  const format = params.get('format');
  if (format != null && format !== 'json') {
    throw httpError(400, format === 'compact' ? "the simulated Live does not do format=compact. Use 'json'" : "Invalid format query param. Use 'json' or 'compact'.");
  }
  const timeout = params.get('timeoutMs');
  if (timeout != null && !(/^[1-9]\d*$/.test(timeout) && Number(timeout) <= MAX_TIMEOUT)) {
    throw httpError(400, `Invalid timeoutMs query param. Use a positive integer up to ${MAX_TIMEOUT}.`);
  }
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw httpError(413, 'request entity too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'Request body must be a JSON object of tool arguments.');
  }
}

/** `--name` turns a switch on; `--name=value` gives it a value. */
function switchesFrom(argv) {
  return Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
    const [name, value = 'true'] = a.slice(2).split('=');
    return [name, value === 'true' ? true : value === 'false' ? false : value];
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { port = 3370, ...switches } = switchesFrom(process.argv.slice(2));
  try {
    const { url } = await startSimServer({ port: Number(port), sim: createSimLive({ ...switches, clock: () => performance.now() }) });
    console.log(`The simulated Live Set is at ${url}. Nothing here touches the real Live. Press Ctrl+C to stop.`);
  } catch (error) {
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${port} is already in use. If Live is open, that is probably Curve in Live. Close Live, or run this with --port=3371.`
      : error.message);
    process.exitCode = 1;
  }
}
