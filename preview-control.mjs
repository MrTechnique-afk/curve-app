/**
 * Preview: while Live plays, the knobs follow the lanes, and nothing is written. The Curve device moves the knobs
 * (`device/curve-preview.js`). This decides which lanes it gets, and makes it let go before anything is written.
 */
import { createLink } from './live/link.mjs';
import { previewLanes, steadyPlaces } from './live/preview.mjs';
import { readCandidates } from './web/quick.mjs';
import { count, nameOf } from './web/format.mjs';
import { rematch } from './engine/session.mjs';

/** How often Live is asked which clips play. */
const WHILE_PLAYING_MS = 500;
const WHILE_STOPPED_MS = 1000;
/** The device answers within a few milliseconds that it let go of the knobs. Without an answer the write goes on. */
const LET_GO_MS = 1000;
/** A write is several requests. After the last one, the knobs follow the lanes again. */
const AFTER_WRITE_MS = 1200;
/** The device stops by itself when it hears nothing for some seconds. */
const ALIVE_MS = 2000;
const MOST_FAILURES = 3;
const WRITES = new Set(['ppal-create-clip', 'ppal-update-clip', 'ppal-manage']);

const NO_DEVICE = 'Preview needs the Curve device in your Set. Drag it onto a track. If it is there already, save your Set and open it again.';
const NO_LANES = 'There is nothing to preview yet. Press Add Knobs, then click a knob in Live.';
const NO_ANSWER = 'The Preview part of the Curve device does not answer. Save your Set and open it again. The other buttons work without it.';
const UNTESTED = 'Preview is new and not tested in the real Live yet.';
const OFF = 'Preview is off. The knobs are back at their own values.';

/** @param {{call:Function, times?:object}} options `call` asks Live, as in live/link.mjs */
export function createPreview({ call, times = {} }) {
  const wait = { playing: WHILE_PLAYING_MS, stopped: WHILE_STOPPED_MS, letGo: LET_GO_MS, afterWrite: AFTER_WRITE_MS, alive: ALIVE_MS, ...times };
  const link = createLink(call);
  /** Curve devices in the open Set, the newest last. Only that one moves knobs. */
  const devices = [];
  const watchers = new Set();
  let on = false;
  /** scripts/check-preview.mjs plays lanes of its own, and an open window must not replace them. */
  let isAlone = false;
  let session = null;
  let written = new Set();
  let controls = {};
  let places = new Map();
  let playing = false;
  /** What the device said last: whether Live plays inside the bars of the lanes. */
  let inside = true;
  let more = 0;
  let sent = '';
  let failures = 0;
  let pollTimer;
  let holdTimer;
  let held = null;
  let nextHold = 1;
  /** Questions whether the device works, by their number. */
  const asked = new Map();
  /** Counts the changes of the lanes, so that a slow answer from Live does not bring an older state back. */
  let turn = 0;

  const send = (type, data) => devices.at(-1)?.send(type, data);

  // --- The device ---

  /** Keeps `response` open and sends it the lanes. */
  function listen(response) {
    const device = { send: (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`) };
    // The one before lets go, so that two devices never hold one knob.
    if (on) send('off', {});
    devices.push(device);
    const alive = setInterval(() => device.send('alive', {}), wait.alive);
    alive.unref?.();
    response.on('close', () => {
      clearInterval(alive);
      const wasUsed = devices.at(-1) === device;
      devices.splice(devices.indexOf(device), 1);
      if (!wasUsed || !on) return;
      if (devices.length) { sent = ''; show(); } else stop('Preview has stopped, because the Curve device is gone from the Set.');
    });
    sent = '';
    if (on) show();
    else device.send('off', {});
  }

  /** What the device says: that it let go, or where Live plays. */
  function hear({ held: id, playing: plays, inside: isInside }) {
    if (held && id === held.id) held.done();
    asked.get(id)?.();
    if (typeof plays === 'boolean' && typeof isInside === 'boolean' && (plays !== playing || isInside !== inside)) {
      playing = plays;
      inside = isInside;
      tell();
    }
  }

  function show() {
    if (!on || held || !session) return;
    const plan = previewLanes(session, { controls, places, isWritten: (lane) => written.has(lane.id) });
    ({ more } = plan);
    const text = JSON.stringify(plan.lanes);
    if (text === sent) return;
    sent = text;
    send('lanes', { lanes: plan.lanes });
  }

  // --- The lanes ---

  /**
   * The lanes to play from now on.
   * @param {object} next a session
   * @param {Iterable<string>} ids of the lanes whose line is in Live as it is
   */
  async function follow(next, ids = [], { alone = false } = {}) {
    if (on && isAlone && !alone) return;
    await play(next, ids);
  }

  async function play(next, ids) {
    session = next;
    written = new Set(ids);
    if (!on) return;
    turn += 1;
    const mine = turn;
    // Lanes that are known change at once. New ones have to be found in Live first.
    show();
    const isKnown = (lane) => controls[lane.id]?.key === keyOf(lane.target);
    const news = session.lanes.filter((lane) => lane.on && !isKnown(lane));
    // A control that the device holds is turned off for everybody else, so it is not looked up again.
    if (news.length) {
      const found = await findControls({ ...session, lanes: news });
      if (mine !== turn || !on) return;
      const kept = Object.fromEntries(session.lanes.filter(isKnown).map((lane) => [lane.id, controls[lane.id]]));
      controls = { ...kept, ...found };
    }
    show();
    tell();
  }

  const keyOf = ({ key, writeTarget, paramName }) => JSON.stringify([key, writeTarget, paramName]);

  async function findControls(wanted) {
    const asked = Object.fromEntries(wanted.lanes.map((lane) => [lane.id, keyOf(lane.target)]));
    let found = await link.controls(wanted);
    if (Object.values(found).some((control) => control.problem)) {
      // The addresses of parameters change each time Live opens a Set.
      const again = rematch(wanted, await readCandidates(link, wanted, await link.readSet())).session;
      found = await link.controls(again);
    }
    return Object.fromEntries(Object.entries(found).map(([id, control]) => [id, { ...control, key: asked[id] }]));
  }

  function plan(ms) {
    clearTimeout(pollTimer);
    if (!on) return;
    pollTimer = setTimeout(poll, ms);
    pollTimer.unref?.();
  }

  /** In the Arrangement the device knows by itself where Live is. In Session, only Live knows when a clip was started. */
  async function poll() {
    if (session?.destination.kind !== 'session') {
      places = new Map();
      show();
      return plan(wait.stopped);
    }
    let isPlaying = false;
    try {
      const mine = turn;
      const answer = await link.places(session);
      failures = 0;
      isPlaying = answer.playing;
      if (on && mine === turn) {
        places = steadyPlaces(answer.places, places);
        show();
      }
    } catch (error) {
      failures += 1;
      if (on && failures >= MOST_FAILURES) return stop(`Preview has stopped. ${error.message}`);
    }
    return plan(isPlaying ? wait.playing : wait.stopped);
  }

  // --- On and off ---

  /** @returns {Promise<{ok:boolean, on:boolean, text:string}>} */
  async function start(next, ids, { alone = false } = {}) {
    if (!devices.length) return { ok: false, on, text: NO_DEVICE };
    if (!next?.lanes.some((lane) => lane.on)) return { ok: false, on, text: NO_LANES };
    const { live, problems } = await link.status();
    if (!live) return { ok: false, on, text: problems.join(' ') };
    if (!on && !await isWorking()) return { ok: false, on, text: NO_ANSWER };
    on = true;
    isAlone = alone;
    sent = '';
    failures = 0;
    controls = {};
    places = new Map();
    inside = true;
    try {
      await play(next, ids);
    } catch (error) {
      stop();
      return { ok: false, on, text: error.message };
    }
    if (!on) return { ok: false, on, text: OFF };
    const heard = session.lanes.filter((lane) => lane.on && controls[lane.id] && !controls[lane.id].problem);
    if (!heard.length) {
      const text = `None of the lanes can be previewed. ${problemText()}`.trim();
      stop();
      return { ok: false, on, text };
    }
    await poll();
    tell();
    return { ok: on, on, text: `${stateText()} Nothing is written until you press Write.` };
  }

  /** Whether curve-preview.js is there: it has nothing to let go of, but it answers. */
  async function isWorking() {
    const id = nextHold;
    nextHold += 1;
    return new Promise((resolve) => {
      const limit = setTimeout(answer, wait.letGo, false);
      function answer(isThere) { clearTimeout(limit); asked.delete(id); resolve(isThere); }
      asked.set(id, () => answer(true));
      send('hold', { id });
    });
  }

  function stop(text = OFF) {
    clearTimeout(pollTimer);
    clearTimeout(holdTimer);
    held?.done();
    held = null;
    turn += 1;
    if (on) send('off', {});
    on = false;
    controls = {};
    tell(text);
    return { ok: true, on, text };
  }

  function problemText() {
    const bad = session.lanes.filter((lane) => lane.on && controls[lane.id]?.problem);
    if (!bad.length) return '';
    return `${nameOf(bad[0].target)}: ${controls[bad[0].id].problem}${bad.length > 1 ? ` The same goes for ${count(bad.length - 1, 'other lane')}.` : ''}`;
  }

  function stateText() {
    if (!on) return OFF;
    const { destination } = session;
    const first = !playing ? 'Preview is on. Press play in Live to hear your lines.'
      : destination.kind === 'arrangement' && !inside ? 'Preview is on, but Live is playing outside the bars of your lanes. Move the playhead there to hear them.'
        : 'Preview is on. You hear your lines.';
    return [first, UNTESTED, more > 0 && `${count(more, 'lane')} too many: only the first ones are heard.`, problemText()].filter(Boolean).join(' ');
  }

  function tell(text = stateText()) {
    for (const watcher of watchers) watcher({ on, text });
  }

  // --- Writing ---

  /** Lets go of every knob, because Live does not take automation for a knob that something else holds. */
  async function hold(ms = wait.afterWrite) {
    if (!on) return;
    clearTimeout(holdTimer);
    if (!held) {
      const id = nextHold;
      nextHold += 1;
      let done;
      const answered = new Promise((resolve) => { done = resolve; });
      const limit = setTimeout(done, wait.letGo);
      held = { id, done, answered: answered.finally(() => clearTimeout(limit)) };
      sent = '';
      send('hold', { id });
    }
    holdTimer = setTimeout(goOn, ms);
    holdTimer.unref?.();
    await held.answered;
    if (!held) return;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(goOn, ms);
    holdTimer.unref?.();
  }

  function goOn() {
    held?.done();
    held = null;
    show();
  }

  return {
    listen, hear, start, stop, hold, follow,
    /** Before every request to Live. Time counts from the end of the last one that writes. */
    before: (tool) => (WRITES.has(tool) ? hold(60 * 1000) : undefined),
    after: (tool) => (WRITES.has(tool) ? hold() : undefined),
    get on() { return on; },
    state: () => ({ on, text: stateText() }),
    /** @param {(state:{on:boolean, text:string}) => void} watcher is told of every change @returns {() => void} ends it */
    watch(watcher) { watchers.add(watcher); return () => watchers.delete(watcher); },
  };
}
