// Starts Producer Pal's real programs around the stand-in for Live, all on this computer:
//   REST request -> mcp-server.mjs (real, Express) -> live-api-adapter.js (real) -> LiveAPI (stand-in)
//                                                  -> Producer_Pal remote script (real, Python) -> Live (stand-in)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { buildProducerPal } from './build.mjs';
import { createLive } from './live-model.mjs';
import { startPython } from './python.mjs';

export const CLONE = process.env.PRODUCER_PAL_REPO ?? path.join(homedir(), 'ref', 'producer-pal');
/** Max cuts text in one message at this size. */
const MAX_SYMBOL_BYTES = 32767;

/** @returns {string|null} why the checks cannot run here */
export function whyNot() {
  if (!existsSync(path.join(CLONE, 'remote-script', 'Producer_Pal', 'envelopes.py'))) {
    return `SKIPPED: no Producer Pal source code at ${CLONE}. Clone it there, or set PRODUCER_PAL_REPO.`;
  }
  if (!existsSync(path.join(CLONE, 'node_modules', 'rolldown'))) return `SKIPPED: run "npm install" in ${CLONE} first.`;
  if (!existsSync(path.join(CLONE, 'src/notation/barbeat/parser/generated-barbeat-parser.js'))) return `SKIPPED: run "npm run parser:build" in ${CLONE} first.`;
  return null;
}

/**
 * Can be started once in a process, because Producer Pal's server keeps its state in modules.
 * @param {{port:number, live?:object, tick?:number}} options `tick`: seconds between two turns of Live's Python.
 *   Real Live has about 0.1.
 */
export async function startProducerPal({ port, live: liveOptions, tick = 0.1 }) {
  const folder = mkdtempSync(path.join(tmpdir(), 'curve-real-'));
  // Producer Pal keeps settings in the home folder, so it gets one of its own.
  const home = path.join(folder, 'home');
  mkdirSync(home);
  const bundles = await buildProducerPal(CLONE, folder);
  const scripts = await installRemoteScript(path.join(folder, 'Remote Scripts'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  const live = createLive(liveOptions);
  const log = [];
  const python = await startPython({ scripts, script: 'Producer_Pal', tick, home, live, log });
  const max = connectMax(bundles.adapter, live, log);
  globalThis.curveTestMax = max.nodeSide;
  const release = keepOffTheInternet();
  process.argv.push('port', String(port));
  const started = max.next('started');
  await import(pathToFileURL(bundles.server).href);
  await started;
  return {
    live, log, url: `http://127.0.0.1:${port}`, sent: max.sent,
    stopRemoteScript: () => python.kill('SIGKILL'),
    close() {
      python.kill('SIGKILL');
      release();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

/** Writes the script's files as Producer Pal's own installer does: the shipped ones, with the version filled in. */
async function installRemoteScript(folder) {
  const load = (file) => import(pathToFileURL(path.join(CLONE, file)).href);
  const { readScriptSource } = await load('config/rolldown-plugin-embed-remote-script.mjs');
  const { shippedScriptFiles } = await load('src/mcp-server/rpc/remote-script/bundle/gen-ui-remote-script-files.ts');
  const files = shippedScriptFiles(readScriptSource(path.join(CLONE, 'remote-script', 'Producer_Pal')), false);
  const { version } = JSON.parse(readFileSync(path.join(CLONE, 'package.json'), 'utf8'));
  files['version.py'] = files['version.py'].replace(/^VERSION = ".*"$/m, `VERSION = "${version}"`);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(folder, 'Producer_Pal', name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return folder;
}

/** Max: the messages between the server (Node for Max) and the adapter (Max's own JavaScript). */
function connectMax(adapterFile, live, log) {
  const handlers = new Map();
  const waiting = new Map();
  const sent = [];
  const cut = (atom) => (typeof atom === 'string' && Buffer.byteLength(atom) > MAX_SYMBOL_BYTES
    ? Buffer.from(atom).subarray(0, MAX_SYMBOL_BYTES).toString() : atom);

  class Task {
    constructor(run) { this.run = run; }
    schedule(ms) {
      clearTimeout(this.timer);
      if (ms >= 0) this.timer = setTimeout(this.run, ms);
    }
  }
  // Only what Max's JavaScript has: no `process`, no timers, no `console`.
  const context = vm.createContext({
    LiveAPI: live.LiveAPI, Task, setoutletassist() {}, post: (...words) => log.push(`adapter: ${words.join(' ')}`),
    error: (...words) => log.push(`adapter error: ${words.join(' ')}`),
    outlet(_, message, ...atoms) {
      sent.push([message, ...atoms]);
      const handler = handlers.get(message);
      if (handler) setImmediate(() => handler(...atoms.map(cut)));
    },
  });
  vm.runInContext(readFileSync(adapterFile, 'utf8'), context, { filename: adapterFile });

  const nodeSide = {
    POST_LEVELS: { ERROR: 'error', INFO: 'info', WARN: 'warn' },
    addHandler: (message, handler) => handlers.set(message, handler),
    post: async (...words) => { log.push(`server: ${words.join(' ')}`); },
    outlet: async (message, ...atoms) => {
      sent.push([message, ...atoms]);
      waiting.get(message)?.();
      if (['mcp_request', 'node_response', 'code_exec_result'].includes(message)) {
        setImmediate(() => vm.runInContext(message, context)(...atoms.map(cut)));
      }
    },
  };
  return { nodeSide, sent, next: (message) => new Promise((resolve) => { waiting.set(message, resolve); }) };
}

/** Producer Pal looks for updates when it starts. These checks do not need the internet. */
function keepOffTheInternet() {
  const { fetch } = globalThis;
  globalThis.fetch = (address, options) => {
    const { hostname } = new URL(typeof address === 'string' ? address : address.url ?? address);
    return ['127.0.0.1', 'localhost'].includes(hostname) ? fetch(address, options) : Promise.reject(new TypeError('No internet in this check'));
  };
  return () => { globalThis.fetch = fetch; };
}
