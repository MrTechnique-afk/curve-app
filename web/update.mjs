/** The update button in the header, and its dialogs. Curve's server does the work, see install/updater.mjs. */
import { COMMAND, h, setText, showDialog } from './dom.mjs';

const CHECK_EVERY_MS = 60 * 60 * 1000;
/** How long the header says that Curve is up to date, before it offers to look again. */
const SAY_NEWEST_MS = 10000;
const RESTART_WAIT_MS = 90000;
const WARN_DAYS = 21;
const UPDATED = 'curve-updated';
const NOT_SAVED = `Your latest changes could not be saved, so Curve was not loaded again. Use Session > Export file to keep them, then press ${COMMAND}+R.`;

/**
 * What the header button says, or null for a Curve that cannot update itself.
 * @param {object|null} status the last answer
 * @param {{now?:number, isLooking?:boolean, isFresh?:boolean}} [more] isFresh: the answer has just come
 */
export function buttonText(status, { now = Date.now(), isLooking = false, isFresh = false } = {}) {
  if (!status?.installed) return null;
  if (isLooking) return 'Checking…';
  if (status.available) return `Update to ${status.latest}`;
  if (status.needsKey) return status.hasKey ? 'Renew update key' : 'Turn on updates';
  if (daysLeft(status, now) <= WARN_DAYS) return 'Renew update key';
  return isFresh && !status.problem ? 'Up to date' : 'Look for updates';
}

function daysLeft({ keyExpires }, now = Date.now()) {
  return keyExpires ? Math.max(0, Math.floor((Date.parse(keyExpires) - now) / 86400000)) : Infinity;
}

/**
 * @param {{button:HTMLButtonElement, flush:() => Promise<boolean>, isBusy:() => boolean}} options
 *   flush: saves what is not saved yet, and says whether that worked. isBusy: whether something is being written to Live
 */
export function createUpdates({ button, flush, isBusy }) {
  let status = null;
  let isLooking = false;
  let isFresh = false;
  let freshTimer;

  async function check(fresh = false) {
    isLooking = true;
    show();
    status = await ask('GET', fresh ? '/update?fresh' : '/update').catch(() => status);
    isLooking = false;
    isFresh = true;
    clearTimeout(freshTimer);
    freshTimer = setTimeout(() => { isFresh = false; show(); }, SAY_NEWEST_MS);
    show();
  }

  function show() {
    const text = buttonText(status, { isLooking, isFresh });
    button.hidden = text === null;
    if (!text) return;
    setText(button, text);
    // Not `disabled`, which would take the focus away from someone who uses the keyboard.
    button.setAttribute('aria-disabled', String(isLooking));
    button.classList.toggle('is-new', status.available && !isLooking);
    button.title = status.available ? '' : status.problem ?? `This is Curve ${status.version}. Curve also looks for updates by itself.`;
  }

  async function open() {
    if (!status || isLooking) return;
    if (status.available) await offer();
    else if (status.needsKey || daysLeft(status) <= WARN_DAYS) await askForKey();
    else {
      await check(true);
      if (status.problem) await tell('Look for updates', status.problem);
    }
  }

  async function offer() {
    const { version, latest, notes, needsInstaller, page } = status;
    const answer = await showDialog({
      title: `Update to Curve ${latest}`,
      body: [
        h('p', { text: `You have ${version}. Your sessions and presets stay as they are.` }),
        notes ? readNotes(notes) : null,
        needsInstaller ? h('p', {}, 'This update needs the installer. ', link(page, 'Open the download page')) : h('p', { text: 'Curve then starts again by itself. This takes a few seconds.' }),
      ],
      buttons: needsInstaller ? [{ label: 'Close', value: null }] : [{ label: 'Later', value: null }, { label: 'Update now', value: 'update', main: true }],
    });
    if (answer === 'update') await install();
  }

  /** @param {{isQuiet?:boolean}} [options] isQuiet: nobody pressed the button, so a failure is not worth a dialog. The button stays green */
  async function install({ isQuiet = false } = {}) {
    const say = (text) => (isQuiet ? undefined : tell('Update', text));
    if (isBusy()) return say('Curve is writing to Live. Wait until it is finished, then update.');
    if (!await flush()) return say(NOT_SAVED);
    // It covers the page, so that nothing is changed or written while Curve is replaced.
    const cover = h('dialog', { class: 'dialog', 'aria-label': 'Updating' }, h('p', { role: 'status', text: `Updating to Curve ${status.latest}. This takes a few seconds.` }));
    cover.addEventListener('cancel', (event) => event.preventDefault());
    cover.addEventListener('keydown', (event) => event.stopPropagation());
    document.body.append(cover);
    cover.showModal();
    try {
      const { version } = await ask('POST', '/update', {});
      const runs = await waitFor(version);
      if (runs && await flush()) {
        try { sessionStorage.setItem(UPDATED, JSON.stringify({ version, notes: status.notes })); } catch { /* then it is not said */ }
        location.reload();
        return;
      }
      cover.remove();
      if (runs) await tell('Update', NOT_SAVED);
      else await say(`Curve ${version} did not start, so the version you had goes on. Nothing was lost.`);
    } catch (error) {
      cover.remove();
      await say(error.message);
    }
    await check(true);
  }

  async function askForKey() {
    const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Access key' });
    const answer = await showDialog({
      title: status.hasKey ? 'Renew the update key' : 'Turn on updates',
      body: [
        status.hasKey && status.problem ? h('p', { text: status.problem }) : null,
        h('p', { text: 'GitHub does not let Curve read its updates without an access key. The key lets this computer read Curve’s repository, and nothing else.' }),
        h('ol', {},
          h('li', {}, link(status.keyPage, 'Open GitHub’s page for a new key'), '. Most of it is filled in.'),
          h('li', { text: 'Under Repository access, choose Only select repositories, then choose curve-app.' }),
          h('li', { text: 'Press Generate token at the bottom, then copy the key.' }),
          h('li', { text: 'Paste it here:' })),
        input,
        h('p', { text: 'Curve keeps the key on this computer. It works for one year, and Curve reminds you before it ends.' }),
      ],
      buttons: [{ label: 'Cancel', value: null }, { label: 'Save key', value: () => input.value, main: true }],
    });
    if (!answer?.trim()) return;
    try {
      status = await ask('PUT', '/update/key', { key: answer.trim() });
      show();
      if (status.available) await offer();
      else await tell('Updates are on', `Curve ${status.version} is the newest version. The button at the top turns green when there is a newer one.`);
    } catch (error) {
      await tell('The key was not saved', error.message);
    }
  }

  /** The part about versions in the help. */
  function help() {
    if (!status) return null;
    return [
      h('h3', { text: 'Version' }),
      h('p', { text: `This is Curve ${status.version}.${status.installed ? '' : ' It was not put in place by the installer, so it does not update itself.'}` }),
      status.installed ? h('p', { text: 'Curve looks for updates by itself. When there is one, the button at the top turns green and the device in Live says so.' }) : null,
      status.installed && status.hasKey ? h('p', { class: 'dialog-row' }, h('button', { type: 'button', onclick: askForKey }, 'Change update key')) : null,
    ];
  }

  button.addEventListener('click', open);
  sayUpdated();
  check().then(() => (status?.isAutomatic ? install({ isQuiet: true }) : undefined));
  setInterval(() => check(), CHECK_EVERY_MS);
  return { help };
}

/** Once, after the page was loaded again by an update. */
async function sayUpdated() {
  let done = null;
  try {
    done = JSON.parse(sessionStorage.getItem(UPDATED));
    sessionStorage.removeItem(UPDATED);
  } catch { /* nothing to say */ }
  if (!done) return;
  await showDialog({
    title: `Curve is now version ${done.version}`,
    body: [h('p', { text: 'If a Set with the Curve device is open in Live, save it and open it again.' }), done.notes ? readNotes(done.notes) : null],
    buttons: [{ label: 'Close', value: null, main: true }],
  });
}

const tell = (title, text) => showDialog({ title, body: [h('p', { text })], buttons: [{ label: 'Close', value: null, main: true }] });
const link = (href, text) => (href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text }) : null);

/** The notes of a release are short lines, and some start with "- ". */
function readNotes(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const items = lines.filter((line) => /^[-*] /.test(line));
  return [
    ...lines.filter((line) => !items.includes(line)).map((line) => h('p', { text: line.replace(/^#+ /, '') })),
    items.length ? h('ul', {}, items.map((line) => h('li', { text: line.slice(2) }))) : null,
  ];
}

async function ask(method, url, body) {
  let response;
  try {
    response = await fetch(url, { method, ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error(`Curve does not answer. Open the Curve app, then press ${COMMAND}+R here.`);
  }
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error ?? 'Curve could not do this. Try again.');
  return answer;
}

/** Curve does not answer for a moment while the new version takes over. */
async function waitFor(version) {
  const end = Date.now() + RESTART_WAIT_MS;
  const from = Date.now();
  let gone = false;
  while (Date.now() < end) {
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    const answer = await ask('GET', '/version').catch(() => null);
    if (answer?.version === version) return true;
    if (answer?.failed === version) return false;
    // The old version answers again only when the new one did not start.
    if (answer && (gone || Date.now() - from > 45000)) return false;
    gone ||= !answer;
  }
  return false;
}
