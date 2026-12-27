/**
 * Decides what the page talks to: Live through Curve's own server, or a simulated Set inside the page.
 * Also keeps sessions and presets: in the server's file, or in this browser for the demo.
 */
import { createLink, createHttpCall, createRemoteKeeper, createSoundReader } from '../live/link.mjs';
import { noteFailures } from '../live/problem-report.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { COMMAND } from './dom.mjs';
import { letGo } from './preview.mjs';

const KEY = 'curve-store';
const SAVE_DELAY_MS = 400;
const MOST_UNANSWERED = 20;
const TRY_AGAIN_MS = 5000;
const VERSION = 1;

/** @returns {boolean} true when the page was opened as a demo */
export function wantsDemo(place = globalThis.location) {
  return globalThis.CURVE_DEMO === true || place?.protocol === 'file:' || new URLSearchParams(place?.search ?? '').has('demo');
}

/**
 * @param {(kind:string, text:string) => void} note is told of every request to Live that failed
 * @returns {Promise<{demo:boolean, link:object, sim:object|null, store:ReturnType<typeof createStore>}>}
 */
export async function connectTransport(note = () => {}) {
  const first = wantsDemo() ? null : await readServerStore();
  if (first) return { demo: false, sim: null, link: createLink(noteFailures(createHttpCall(), note), { readSoundFile: createSoundReader(), keeper: createRemoteKeeper(), letGo }), store: createStore({ initial: first.data, remote: true, unreadable: first.data === null, revision: first.revision, damaged: first.damaged }) };
  const sim = createSimLive({ clock: () => performance.now() });
  sim.clickParameter('t1/d1/p2');
  return { demo: true, sim, link: createLink(noteFailures((tool, args, options) => sim.call(tool, args, options), note), { readSoundFile: async (id) => sim.soundFile(id) }), store: createStore({ initial: readLocal(), remote: false }) };
}

/** null when no Curve server answers. A server that answers with an error still counts as a server. */
async function readServerStore() {
  try {
    const response = await fetch('/store', { headers: { accept: 'application/json' } });
    if (!(response.headers.get('content-type') || '').includes('json')) return response.status >= 500 ? { data: null } : null;
    const data = await response.json();
    return { data: response.ok ? data : null, revision: response.headers.get('etag'), damaged: response.headers.get('x-curve-damaged') };
  } catch {
    return null;
  }
}

function readLocal() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}

/**
 * Saves the whole store a moment after the last change, and at once when the page closes.
 * When the saved data could not be read, nothing is written, so it is not replaced with an empty file.
 * `revision` is what the server's file held when this page read it. The server refuses a save when another
 * page has saved since, because each save replaces the whole file.
 * @param {{initial:any, remote:boolean, unreadable?:boolean, revision?:string|null, damaged?:string|null}} options
 */
export function createStore({ initial, remote, unreadable = false, revision = null, damaged = null }) {
  const page = Math.random().toString(36).slice(2);
  const notice = damaged ? `The file with your saved sessions was damaged, so Curve started with an empty one. The damaged file was kept as ${damaged} in the folder where Curve saves.` : null;
  let data = initial && typeof initial === 'object' && !Array.isArray(initial) ? initial : {};
  let timer = null;
  let pending = false;
  let sending = Promise.resolve(true);
  let onError = () => {};
  let saved = JSON.stringify(data);
  /** What this page sent since the last save that was answered. Any of it may have reached the file. */
  let sent = [];
  let failed = false;
  /** Counts the saves, so that the server can tell which of two is the later one. */
  let count = 0;
  /** A file from a newer Curve can hold things that this version would leave out, so it is not replaced. */
  const newer = data.version > VERSION;

  async function send(keepalive) {
    if (unreadable || newer) throw new Error('not read');
    const body = JSON.stringify(data);
    // A page that only looked must not count as a page that changed something.
    if (body === saved) return;
    if (!remote) { localStorage.setItem(KEY, body); saved = body; return; }
    // A browser refuses keepalive requests over 64 KB, so larger ones go out as ordinary requests.
    const small = keepalive && new TextEncoder().encode(body).length < 60000;
    count += 1;
    const order = count;
    const headers = { 'content-type': 'application/json', 'x-curve-page': page, 'x-curve-save': String(order), ...(revision && { 'if-match': revision }) };
    sent = [...sent.slice(-MOST_UNANSWERED), body];
    let response = await fetch('/store', { method: 'PUT', headers, body, keepalive: small });
    // If the answer to an earlier save was lost, the file holds what this page sent, and saving can go on from there.
    if (response.status === 412 && sent.length > 1) {
      const now = await fetch('/store', { headers: { accept: 'application/json' } });
      const text = now.ok ? JSON.stringify(await now.json()) : null;
      if (text !== null && sent.includes(text)) {
        revision = now.headers.get('etag');
        response = await fetch('/store', { method: 'PUT', headers: { ...headers, ...(revision && { 'if-match': revision }) }, body });
      }
    }
    if (!response.ok) throw Object.assign(new Error(`status ${response.status}`), { status: response.status });
    revision = response.headers?.get('etag') ?? revision;
    // The answer to an earlier save can come after the answer to a later one.
    if (order < count) return;
    saved = body;
    sent = [];
  }

  /** @returns {Promise<boolean>} whether everything is saved */
  function flush(keepalive = false) {
    clearTimeout(timer);
    if (!pending) return sending;
    pending = false;
    const attempt = () => send(keepalive).then(() => { failed = false; onError(notice); return true; }).catch((error) => {
      failed = true;
      if (remote && !unreadable && !newer && ![412, 413].includes(error.status)) {
        pending = true;
        clearTimeout(timer);
        timer = setTimeout(flush, TRY_AGAIN_MS);
        timer.unref?.();
      }
      onError(error.status === 412 ? `Another Curve page saved changes after this one was opened, so changes here are not being saved. To keep this session, use Export file. Then press ${COMMAND}+R to load Curve again, and use only one at a time.`
        : error.status === 413 ? 'There is too much saved data to save again. Delete saved sessions that you do not need, or use Export file to keep this session.'
        : newer ? 'Your sessions were saved by a newer version of Curve, so this version does not save over them. Open the newer version, or use Export file to keep changes made here.'
        : unreadable ? `Your saved sessions could not be read, so changes are not being saved. Press ${COMMAND}+R to load Curve again. If this stays, use Export file to keep this session.` : remote ? 'Your changes could not be saved. Check that Curve is still running. Curve tries again every few seconds.'
        : 'Changes cannot be saved here. Use Export file to keep this session.');
      return false;
    });
    sending = keepalive ? attempt() : sending.then(attempt);
    return sending;
  }

  globalThis.addEventListener?.('pagehide', () => flush(true));
  // A window of its own can be closed without the page being told, but it is hidden first.
  globalThis.document?.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  globalThis.addEventListener?.('beforeunload', (event) => { if (failed) event.preventDefault(); });
  return {
    unreadable,
    get: () => data,
    revision: () => revision,
    /** True when the file has everything that is on this page. */
    isSaved: () => !failed && JSON.stringify(data) === saved,
    set(changes) {
      data = { ...data, ...changes };
      pending = true;
      clearTimeout(timer);
      timer = setTimeout(flush, SAVE_DELAY_MS);
    },
    flush,
    /** @param {(message:string|null) => void} handler called after every save; null means it worked */
    whenSaved(handler) {
      onError = handler;
      if (notice) handler(notice);
    },
  };
}
