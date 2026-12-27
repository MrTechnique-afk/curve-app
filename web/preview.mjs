/** Preview in the page: tells Curve's server which lines the knobs have to follow. preview-control.mjs does the rest. No DOM. */

/** While a line is drawn or dragged, it is sent this often at most. */
const SEND_MS = 80;

/**
 * @param {{onChange:(state:{on:boolean, text:string, hasSwitched:boolean}) => void, post?:Function}} options `onChange` is told when Preview goes on or off, or has something else to say
 */
export function createPagePreview({ onChange, post = postJson }) {
  let state = { on: false, text: '' };
  /** What the server has, and what it has to get. */
  let sent = '';
  let next = null;
  let sending = false;

  /** Also called with what the server says by itself, for example when the device was removed. */
  function setState({ on, text }) {
    if (on === state.on && text === state.text) return;
    const hasSwitched = on !== state.on;
    if (hasSwitched) sent = '';
    state = { on, text };
    onChange({ ...state, hasSwitched });
  }

  /** @returns {Promise<{ok:boolean, on:boolean, text:string}>} */
  async function start(session, written) {
    const body = { session, written };
    const answer = await post('/preview', { on: true, ...body });
    if (answer.ok) { setState(answer); sent = JSON.stringify(body); }
    return answer;
  }

  async function stop() {
    const answer = await post('/preview', { on: false });
    setState(answer);
    return answer;
  }

  /** The lanes as they are on the page now. Costs nothing while Preview is off. */
  function show(session, written) {
    if (!state.on) return;
    next = { session, written };
    if (!sending) send();
  }

  async function send() {
    sending = true;
    while (next && state.on) {
      const text = JSON.stringify(next);
      next = null;
      if (text === sent) continue;
      sent = text;
      // The server says by itself when Preview ends, so an answer that is missing needs no message.
      await post('/preview', JSON.parse(text)).catch(() => { sent = ''; });
      await new Promise((resolve) => { setTimeout(resolve, SEND_MS); });
    }
    next = null;
    sending = false;
  }

  return { start, stop, show, setState, get on() { return state.on; }, get text() { return state.text; } };
}

/** Before a write is planned: the device lets go of the knobs. Without an answer the write goes on, and says itself what is wrong. */
export const letGo = () => postJson('/preview/hold', {}).then(() => {}, () => {});

async function postJson(address, body) {
  const response = await fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error || 'Curve did not answer.');
  return answer;
}
