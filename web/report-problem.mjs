/** The dialog that makes a problem report. The whole report is shown before it is copied or saved, and nothing is sent. */
import { buildReport, dayAndTime } from '../live/problem-report.mjs';
import { copyText, h, setText, showDialog, uid } from './dom.mjs';

/** Kept while the page is open, so that closing the dialog does not lose what was typed. */
let typed = '';

/**
 * @param {{collect:() => object, demo:boolean}} options `collect`: what `buildReport` needs, except for the description, the time and the log
 */
export async function reportProblem({ collect, demo }) {
  const at = new Date();
  const { facts, ...rest } = collect();
  const server = demo ? { log: [], version: 'demo' } : await askServer();
  const what = { ...rest, at, log: server.log, facts: [['Curve', server.version], ...facts, ['System', server.system], ['Node', server.node], ['Curve\'s server', server.problem]] };

  const descriptionId = uid('report');
  const description = h('textarea', { id: descriptionId, class: 'report-description', maxlength: 5000, placeholder: 'For example: I pressed Write, and the clip on my bass track stayed empty.', oninput: () => show() });
  description.value = typed;
  const lanes = h('input', { type: 'checkbox', checked: true, onchange: () => show() });
  const names = h('input', { type: 'checkbox', onchange: () => show() });
  const area = h('textarea', { class: 'report-text', readonly: true, 'aria-label': 'The whole report', spellcheck: 'false' });
  const result = h('span', { role: 'status' });
  const show = () => {
    typed = description.value;
    area.value = buildReport({ ...what, description: typed }, { withNames: names.checked, withLanes: lanes.checked });
    setText(result, '');
  };
  show();
  // Inside another page, a download can be blocked without any sign of it.
  const framed = window.self !== window.top;
  const save = () => {
    saveText(area.value, `Curve problem ${dayAndTime(at).replace(':', '')}.txt`);
    setText(result, 'Now send the file to the person who gave you Curve.');
  };
  const copy = async () => setText(result, await copyText(area) ? 'Copied. Now paste it into a message to the person who gave you Curve.' : 'The text could not be copied. It is selected, so copy it yourself.');
  return showDialog({
    title: 'Report a problem',
    wide: true,
    body: [
      h('label', { for: descriptionId, text: 'What did you do, and what went wrong?' }), description,
      what.session?.lanes.length ? h('label', { class: 'check' }, lanes, 'Include the lines of my lanes, so that the problem can be repeated') : null,
      h('label', { class: 'check' }, names, 'Include names of sessions, tracks, clips, devices and controls. This helps if the problem is with one plug-in'),
      h('h3', { text: 'This is the whole report' }),
      h('p', { text: 'Curve does not send it. Read it, then save or copy it and send it to the person who gave you Curve. File paths and your update key are left out.' }),
      area,
      h('div', { class: 'dialog-row' }, framed ? null : h('button', { type: 'button', class: 'main', onclick: save }, 'Save file'),
        h('button', { type: 'button', onclick: copy }, 'Copy text'), result),
    ],
    buttons: [{ label: 'Close', value: null }],
  });
}

function saveText(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function askServer() {
  try {
    const response = await fetch('/report', { signal: AbortSignal.timeout(5000) });
    if (response.ok) return await response.json();
    return { log: [], problem: `answered with error ${response.status}` };
  } catch {
    return { log: [], problem: 'does not answer' };
  }
}
