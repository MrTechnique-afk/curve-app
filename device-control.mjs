/**
 * Answers the buttons on the Curve device. An open page does the work, so that its history has every step. When no page
 * is open, or it does not react because its window is closed, the saved session is changed here.
 */
import { createLink } from './live/link.mjs';
import { barLength } from './engine/lanes.mjs';
import { newSession, parse } from './engine/session.mjs';
import { addKnob, loadFirst, selectedAutomation } from './web/knobs.mjs';
import { unpackWrite } from './web/last-write.mjs';
import { createMapMode } from './web/map-mode.mjs';
import { pictureOf } from './web/device-picture.mjs';
import { AUTO_ASKS, parseOwn } from './web/write-check.mjs';
import { learnScale } from './web/scales.mjs';
import { NO_LANES, autoText, autoWaits, isOwnButton, isQuickAction, placeKey, quickChange, settle, whereToSee, writeText, writeWithoutPage, writtenIds } from './web/quick.mjs';

/** How long a page has to take a task. After that it is done here, and the page is refused it. */
const TAKE_MS = 1500;
/** When Live is asked again for the texts of a control after it did not answer. */
const TEXTS_AGAIN_MS = 60 * 1000;
/** How long a page may work on a task that it took. A write can take several calls of up to 55 seconds each. */
const DONE_MS = 180 * 1000;
const PING_MS = 25 * 1000;
const MOST_STEPS = 20;
const CLICK = 'Click knobs in Live. Each one becomes a lane.';
const OPEN_FIRST = 'Click Open Curve and look at your lanes first.';

/**
 * @param {{store:{read:Function, write:Function}, call:Function, preview:object, keeper?:object}} options `call` asks Live, and `keeper` has what clips had before Curve, as in live/link.mjs; `preview` is from preview-control.mjs
 */
export function createDeviceControl({ store, call, preview, keeper }) {
  const link = createLink(call, { keeper, letGo: () => preview.hold() });
  /** Pages that listen, the newest last. */
  const pages = [];
  const tasks = new Map();
  let nextId = 1;
  let last = Promise.resolve();
  /** What Curve may replace in the Arrangement, after the last write made here. */
  let own = null;
  /** Sessions from before changes made here, for Undo. They only count while the file is as this left it. */
  let past = [];
  let leftAt = null;
  /** What adding knobs has to say, for as long as the device asks. */
  let knobsText = '';
  /** What the last write from here reported, to see whether it is still in Live. */
  let lastWrite = null;
  /** The same for the page, with what was written. */
  let kept = null;
  let running = 0;
  const knobs = createMapMode({
    link,
    isBusy: () => running > 0,
    onSelected: (target) => {
      if (target.devicePath !== null && !isOwnButton(target)) knobsText += ` ${target.paramName} was selected already. To add it, click another knob and then click it again.`;
    },
    onTarget: async (target) => {
      if (isOwnButton(target)) return;
      const { ok, text } = await inTurn(() => act({ action: 'add', target })).catch(() => ({ text: 'This knob could not be added. Click it again.' }));
      if (knobs.on) knobsText = ok ? `${text} Click more knobs, or choose a line on the right.` : `${text} ${CLICK}`;
    },
    onProblem: (text) => { knobsText = text; },
    onChange: (on, reason) => {
      if (reason) knobsText = reason;
      for (const page of pages) page.send('adding', { on });
    },
  });

  preview.watch((state) => { for (const page of pages) page.send('preview', state); });

  // --- Pages ---

  /** Keeps `response` open and sends it tasks. */
  async function listen(response) {
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const { revision } = await store.read();
    if (response.destroyed) return;
    const page = { send };
    pages.push(page);
    const ping = setInterval(() => response.write(':\n\n'), PING_MS);
    ping.unref();
    response.on('close', () => { clearInterval(ping); pages.splice(pages.indexOf(page), 1); });
    send('saved', { revision });
    send('adding', { on: knobs.on });
    send('preview', preview.state());
  }

  function take(id) {
    const task = tasks.get(id);
    if (!task || task.taken) return false;
    task.taken = true;
    task.onTake();
    return true;
  }

  const finish = (id, result) => tasks.get(id)?.onDone(result);

  /** @returns {Promise<{ok:boolean, text:string}|null>} null when the page did not take the task */
  async function askPage(page, order) {
    const id = nextId;
    nextId += 1;
    const task = { taken: false };
    const done = new Promise((resolve) => { task.onDone = resolve; });
    const taken = new Promise((resolve) => { task.onTake = resolve; });
    tasks.set(id, task);
    try {
      page.send('task', { id, ...order });
      await within(taken, TAKE_MS);
      if (!task.taken) return null;
      return await within(done, DONE_MS) ?? { ok: false, outcome: 'unsure', text: 'Curve did not finish. Click Open Curve to see what happened.' };
    } finally {
      tasks.delete(id);
    }
  }

  // --- Without a page ---

  async function runHere({ action, target, sure }) {
    const { value, revision } = await store.read();
    if (value.version > 1) return { ok: false, outcome: 'first', text: 'Your lanes were saved by a newer version of Curve. Open that version.' };
    if (revision !== leftAt) past = [];
    if (action === 'undo') return undo(value, revision);
    if (action === 'auto') return switchAuto(value, revision);
    const isAdding = action === 'add' || action === 'load';
    if (!value.session && !isAdding) return { ok: false, outcome: 'first', text: NO_LANES };
    const { session, problems } = value.session ? parse(value.session) : { session: newSession(), problems: [] };
    // The page keeps a copy of what it cannot read, so it has to open first.
    if (!session || problems.length) return { ok: false, outcome: 'first', text: `Some of your lanes could not be read. ${OPEN_FIRST}` };
    if (action === 'preview') return startPreview({ value, session, revision });
    if (action === 'write') {
      const result = await write(session, value.ui, sure);
      // Also after a write that failed in part, so that nobody is asked again about what was written.
      if (lastWrite) await save({ ...value, ui: { ...value.ui, own, ...(result.ok && { wroteTo: session.destination, lastWrite: kept, ...(value.ui?.autoWrite && { autoPlace: placeKey(session) }) }) } }, revision);
      return result.ok ? { ...result, text: `${result.text} ${whereToSee(session)}` } : result;
    }
    if (isAdding) return addHere(action, target, { value, session, revision });
    const seed = Math.floor(Math.random() * 1000000);
    const amount = value.ui?.varyAmount >= 0.05 && value.ui.varyAmount <= 1 ? value.ui.varyAmount : undefined;
    const { session: next, label, text } = quickChange(session, action, { seed, amount });
    if (!next) return { ok: false, text };
    return keep({ value, session, revision }, settle(next, session), label, text);
  }

  /** Saves a change, and writes it to Live when every change is to be written. */
  async function keep({ value, session, revision }, next, label, text) {
    await save({ ...value, version: 1, session: next }, revision);
    past = [...past, { session, label }].slice(-MOST_STEPS);
    return value.ui?.autoWrite ? writeChange(value.ui, next, text) : { ok: true, text: `${text} Not written yet.` };
  }

  async function write(session, ui, sure) {
    lastWrite = null;
    kept = null;
    return writeWithoutPage(link, session, { own: parseOwn(ui?.own), sure, onReport: (report, lines, packed) => { lastWrite = report; own = lines; kept = packed; } });
  }

  /** Writes a change, unless it would go to another place than the last write, or the last write was undone in Live. */
  async function writeChange(ui, session, text) {
    if (ui.autoPlace !== placeKey(session) || (lastWrite && !await link.isInLive(lastWrite))) return { ok: false, text: `${text} ${autoWaits(session, ui.wroteTo)}` };
    const written = await write(session, ui);
    const { value, revision } = await store.read();
    // Without this the page only says that something changed in Live, so a file that was just changed is left alone.
    if (kept) await save({ ...value, ui: { ...value.ui, own, lastWrite: kept } }, revision).catch((error) => { if (error.errorCode !== 'conflict') throw error; });
    return { ok: written.ok, text: `${text} ${written.outcome === 'ask' ? AUTO_ASKS : written.text}` };
  }

  async function addHere(action, target, { value, session: saved, revision }) {
    let session = saved;
    if (!session.lanes.length) {
      const { meter, tempo } = await link.readSet();
      session = { ...session, meter, tempo };
    }
    if (action === 'load') {
      const found = session.lanes.length ? null : await selectedAutomation(link, session);
      const loaded = found && loadFirst(session, found);
      if (!loaded) return { ok: false, text: '' };
      await save({ ...value, version: 1, session: loaded.session, ui: { ...value.ui, autoPlace: '' } }, revision);
      past = [...past, { session, label: loaded.label }].slice(-MOST_STEPS);
      return { ok: true, text: loaded.text };
    }
    const seed = Math.floor(Math.random() * 1000000);
    const { session: next, label, text } = await addKnob(link, session, target, seed);
    if (!next) return { ok: false, text };
    // A line that nobody has seen yet is not written, also when every change is.
    const ui = session.lanes.length ? value.ui : { ...value.ui, autoPlace: placeKey(next) };
    await save({ ...value, version: 1, session: next, ui }, revision);
    past = [...past, { session, label }].slice(-MOST_STEPS);
    return { ok: true, text: `${text} Not written yet.` };
  }

  /** The lanes as saved, and those of them that Live has already. */
  const forPreview = (session, ui) => [session, writtenIds(session, unpackWrite(ui?.lastWrite, session.lanes)?.written)];

  /** Auto writes each change, so there would be nothing left to preview. */
  async function startPreview({ value, session, revision }) {
    const answer = await preview.start(...forPreview(session, value.ui));
    if (!answer.ok || !value.ui?.autoWrite) return answer;
    await save({ ...value, ui: { ...value.ui, autoWrite: false } }, revision);
    return { ...answer, text: `${answer.text} Auto is off now.` };
  }

  async function switchAuto(value, revision) {
    const autoWrite = !value.ui?.autoWrite;
    if (autoWrite) preview.stop();
    const session = value.session ? parse(value.session).session ?? newSession() : newSession();
    await save({ ...value, version: 1, ui: { ...value.ui, autoWrite, autoPlace: placeKey(session) } }, revision);
    return { ok: true, text: autoText(autoWrite, session) };
  }

  async function undo(value, revision) {
    const step = past.at(-1);
    if (!step) return { ok: false, text: 'There is nothing to undo here. Click Open Curve to see the lanes, and use Live\'s own Undo for automation that was written.' };
    await save({ ...value, session: step.session }, revision);
    past = past.slice(0, -1);
    if (value.ui?.autoWrite && step.session.lanes.length) {
      return writeChange(value.ui, step.session, `Undone: ${step.label}.`);
    }
    return { ok: true, text: `Undone: ${step.label}. This does not change what is in Live.` };
  }

  async function save(value, base) {
    leftAt = await store.write(value, { base });
    // A page that is asleep loads the new lanes when it wakes.
    for (const page of pages) page.send('saved', { revision: leftAt });
    const session = preview.on && value.session ? parse(value.session).session : null;
    if (session) preview.follow(...forPreview(session, value.ui)).catch(() => {});
  }

  // --- The buttons ---

  async function act(order) {
    running += 1;
    try {
      const page = pages.at(-1);
      const answer = page && await askPage(page, order);
      return answer || await runHere(order);
    } catch (error) {
      if (error.errorCode === 'conflict') return { ok: false, outcome: 'first', text: 'The lanes were just changed in Curve. Click again.' };
      if (error.name === 'LinkError') return { ok: false, ...(['offline', 'curve-offline', 'outdated', 'not-ready'].includes(error.code) && { outcome: 'first' }), ...(['connection', 'timeout'].includes(error.code) && { outcome: 'unsure' }), text: error.message };
      throw error;
    } finally {
      running -= 1;
    }
  }

  /** One at a time, so that quick clicks build on each other. */
  function inTurn(work) {
    const result = last.then(work);
    last = result.catch(() => {});
    return result;
  }

  /** The first press starts adding knobs. The next press of any button ends it. */
  async function switchKnobs() {
    if (knobs.on) {
      knobs.stop();
      return { ok: true, text: 'Stopped adding knobs. Choose a line on the right, then press Write.' };
    }
    // Before Curve was chosen in Live, no click would arrive.
    const { live, problems } = await link.status();
    if (!live) return { ok: false, text: problems.join(' ') };
    const { ok, text } = await act({ action: 'load' });
    if (text && !ok) return { ok, text };
    knobsText = [text, CLICK].filter(Boolean).join(' ');
    knobs.start();
    return { ok: true, text: knobsText, adding: true };
  }

  /** The first thing a new user presses may be Write. How to connect to Live comes before how to add lanes. */
  async function writeNow(sure) {
    const { live, problems } = await link.status();
    if (!live) return { ok: false, outcome: 'first', text: problems.join(' ') };
    const result = await act({ action: 'write', ...(sure !== undefined && { sure }) });
    // A device from before 0.8.2 has no place for a question.
    if (result.outcome === 'ask' && sure === undefined) return { ok: false, outcome: 'first', text: `${result.text} Click Open Curve and press Write there to decide.` };
    // The device shows what each press of Write did, by one of the OUTCOMES in device/curve-picture.js.
    return { ...result, outcome: result.ok ? 'written' : result.outcome ?? 'failed' };
  }

  /** What `settings` answered for a file. The device asks every few seconds, and the file is mostly the same. */
  let answered = { revision: null, answer: null };
  /** What the device shows: what is chosen, where Write goes, and the lines. `bars` is null when the saved lanes cannot be read. */
  async function settings() {
    const saved = await savedSettings();
    readTexts().catch(() => {});
    return { ...saved, preview: preview.on, adding: knobs.on };
  }

  /** The controls whose texts were read, by what is written to. Another Live Set can give the same number to another control. */
  const textsRead = new Map();
  let shown = [];
  let readingTexts = false;
  /** Asks Live once what each control on the device shows for its values, such as "1.2 kHz". Until then there are percentages. */
  async function readTexts() {
    if (readingTexts || running) return;
    readingTexts = true;
    try {
      for (const target of shown) {
        const key = String(target.writeTarget ?? target.key);
        const what = [target.key, target.trackName, target.paramName].join('\n');
        const last = textsRead.get(key);
        if (target.quantized || (last?.what === what && (last.isDone || Date.now() - last.time < TEXTS_AGAIN_MS))) continue;
        if (running) return;
        textsRead.set(key, { what, time: Date.now(), isDone: false });
        const isNew = learnScale(target, await link.valueTexts(target));
        textsRead.set(key, { what, time: Date.now(), isDone: true });
        if (isNew) answered = { revision: null, answer: null };
      }
    } finally {
      readingTexts = false;
    }
  }

  async function savedSettings() {
    const { value, revision } = await store.read();
    if (revision && revision === answered.revision) return answered.answer;
    const session = value.session ? parse(value.session).session : newSession();
    const written = session && unpackWrite(value.ui?.lastWrite, session.lanes)?.written;
    const answer = {
      bars: session && session.lengthBeats / barLength(session.meter),
      auto: value.ui?.autoWrite === true,
      write: session ? writeText(session, written) || NO_LANES : '',
      picture: session ? pictureOf(session, written) : null,
    };
    shown = session ? session.lanes.filter((l) => l.on).map((l) => l.target) : [];
    answered = { revision, answer };
    return answer;
  }

  return {
    isAction: isQuickAction,
    /** `sure`: the key of the question that the user said yes to, or '' from a device that can ask one. */
    run: (action, { sure } = {}) => inTurn(() => {
      if (action === 'knobs') return switchKnobs();
      knobs.stop();
      if (action === 'preview' && preview.on) return preview.stop();
      return action === 'write' ? writeNow(sure) : act({ action });
    }),
    /** For the device, which asks this again and again while knobs are added. */
    stopAdding() {
      if (!knobs.on) return;
      knobsText = 'Adding knobs has stopped.';
      knobs.stop();
    },
    adding: () => ({ on: knobs.on, text: knobsText }),
    listen, take, finish, settings,
    /** The steps that were made without a page, oldest first, if the file is still as they left it. */
    steps: (revision) => (revision === leftAt ? past : []),
  };
}

/** The value of a promise, or null when it takes too long. */
function within(promise, ms) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
