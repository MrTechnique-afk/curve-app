'use strict';
// Hears from Curve which lanes the knobs have to follow, and passes that on to curve-preview.js. Runs in Node for Max,
// as a part of curve-server.js. CommonJS for the same reason.
const http = require('node:http');

const TRY_AGAIN_MS = 2000;
/** Curve says that it is there every two seconds. */
const SILENCE_MS = 6000;
/** The numbers of a line that go into one message. */
const CHUNK = 1000;

/**
 * @param {{port:() => number|null, say:(...words:(string|number)[]) => void, onProblem?:(error:Error) => void}} options
 *   port: where Curve is now, or null; say: sends one message to curve-preview.js
 */
function listenForPreview({ port, say: pass, onProblem = () => {} }) {
  /** What each slot has, as text. A lane keeps its slot, so that its knob is not let go when its line changes. */
  const slots = new Map();
  let request = null;
  let timer = null;
  let closed = false;

  // An error in a callback would end the whole script, and every other button of the device with it.
  function say(...words) {
    // In Max, sending is a promise.
    try { Promise.resolve(pass(...words)).catch(onProblem); } catch (error) { onProblem(error); }
  }

  function rest() {
    slots.clear();
    say('off');
  }

  function show(lanes) {
    const wanted = new Map(lanes.map((lane) => [lane.id, lane]));
    for (const [slot, { id }] of slots) {
      if (wanted.has(id)) continue;
      slots.delete(slot);
      say('clear', slot);
    }
    for (const lane of lanes) {
      const own = [...slots].find(([, { id }]) => id === lane.id)?.[0];
      let slot = own ?? 1;
      while (own === undefined && slots.has(slot)) slot += 1;
      const text = JSON.stringify(lane);
      if (slots.get(slot)?.text === text) continue;
      slots.set(slot, { id: lane.id, text });
      const { id, path, isStepped, beats, loop, offset, start, end, line } = lane;
      say('lane', slot, `k${id}`, isStepped ? 1 : 0, beats, loop, offset, start ?? -1, end ?? -1, ...path.split(' '));
      for (let i = 0; i < line.length; i += CHUNK) say('line', slot, ...line.slice(i, i + CHUNK));
      say('show', slot);
    }
  }

  function take(type, data) {
    if (type === 'lanes') show(data.lanes);
    else if (type === 'off') rest();
    else if (type === 'hold') { slots.clear(); say('hold', data.id); } else if (type === 'alive') say('alive');
  }

  function listen() {
    clearTimeout(timer);
    if (closed) return;
    if (!port()) { again(); return; }
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      if (slots.size) rest();
      again();
    };
    request = http.get({ host: '127.0.0.1', port: port(), path: '/preview/events', headers: { accept: 'text/event-stream' }, timeout: SILENCE_MS }, (response) => {
      // A Curve from before Preview has no such address.
      if (response.statusCode !== 200) { response.resume(); end(); return; }
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (part) => {
        text += part;
        for (let cut = text.indexOf('\n\n'); cut >= 0; cut = text.indexOf('\n\n')) {
          const [, type, data] = /^event: (\w+)\ndata: (.*)$/.exec(text.slice(0, cut)) ?? [];
          text = text.slice(cut + 2);
          try {
            if (type) take(type, JSON.parse(data));
          } catch (error) {
            onProblem(error);
            rest();
            request.destroy();
            return;
          }
        }
      });
      response.on('close', end);
      response.on('error', end);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', end);
    request.on('close', end);
  }

  function again() {
    clearTimeout(timer);
    if (!closed) timer = setTimeout(listen, TRY_AGAIN_MS);
  }

  /** What curve-preview.js says: `held <n>`, `state <playing> <inside>` or `lost <slot>`. */
  function hear(word, first, second) {
    if (word === 'held') tell({ held: first });
    else if (word === 'state') tell({ playing: first === 1, inside: second === 1 });
  }

  function tell(body) {
    if (!port()) return;
    const text = JSON.stringify(body);
    const sending = http.request({
      host: '127.0.0.1', port: port(), path: '/preview/device', method: 'POST', timeout: SILENCE_MS,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
    }, (response) => response.resume());
    sending.on('error', () => {});
    sending.on('timeout', () => sending.destroy());
    sending.end(text);
  }

  listen();
  return { hear, close() { closed = true; clearTimeout(timer); request?.destroy(); } };
}

module.exports = { listenForPreview };
