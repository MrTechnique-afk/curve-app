/** The dialog for recording a move with a MIDI knob, or with a slider on the page. */
import { toPath } from '../engine/curve.mjs';
import { repeatPoints } from '../engine/lanes.mjs';
import { createKnob, createTake, readMidi } from '../engine/record.mjs';
import { attr, h, s, setText, uid } from './dom.mjs';
import { barLength, count } from './format.mjs';

const GRAPH = { width: 440, height: 120 };
const SLIDER_STEPS = 1000;
const MODES = [['auto', 'Find out by itself'], ['position', 'Its position'], ['steps', 'Steps up and down (relative)']];

/** The page's own time. MIDI messages and slider moves carry times of the same clock. */
const PAGE_CLOCK = {
  now: () => performance.now(),
  frame: (run) => requestAnimationFrame(run),
  cancel: (id) => cancelAnimationFrame(id),
};

/**
 * Listens to every MIDI input, also to ones that are connected later.
 * @param {{requestMIDIAccess?:Function}} browser
 * @param {{onMessage:(event:{data:Uint8Array, timeStamp:number}) => void, onChange:(state:{ready:boolean, text:string}) => void}} handlers
 * @returns {() => void} stops listening
 */
export function listenToMidi(browser, { onMessage, onChange }) {
  let access = null;
  let stopped = false;
  if (typeof browser?.requestMIDIAccess !== 'function') {
    const { protocol, origin } = globalThis.location ?? {};
    onChange({ ready: false, text: `MIDI controllers cannot be read here, nor in Safari. To use a knob, close Curve here and open ${protocol === 'http:' ? origin : 'the same address'} in Chrome, Edge or Firefox. The slider below works everywhere.` });
    return () => {};
  }

  function connect() {
    const inputs = [...access.inputs.values()].filter((input) => input.state !== 'disconnected');
    for (const input of inputs) input.onmidimessage = onMessage;
    const names = [...new Set(inputs.map((input) => input.name || 'a MIDI controller'))].join(', ');
    onChange(inputs.length ? { ready: true, text: `Listening to ${names}. Move the knob that you want to use.` }
      : { ready: false, text: 'No MIDI controller was found. Connect one, and it appears here by itself. You can also use the slider below.' });
  }

  onChange({ ready: false, text: 'Looking for MIDI controllers. If the browser asks, allow Curve to use them.' });
  // Without system exclusive messages, which could change the controller's own settings.
  Promise.resolve().then(() => browser.requestMIDIAccess({ sysex: false })).then((given) => {
    if (stopped) return;
    access = given;
    access.onstatechange = connect;
    connect();
  }).catch((error) => {
    if (stopped) return;
    const refused = error?.name === 'SecurityError' || error?.name === 'NotAllowedError';
    onChange({ ready: false, text: refused
      ? 'The browser does not let Curve use MIDI controllers. Open the site settings beside the address, allow MIDI devices, and reload the page. You can also use the slider below.'
      : 'The browser could not open the MIDI controllers. Restart the browser and try again, or use the slider below.' });
  });

  return () => {
    stopped = true;
    if (!access) return;
    access.onstatechange = null;
    for (const input of access.inputs.values()) input.onmidimessage = null;
  };
}

/** Lengths to choose from: the whole lane, or 1, 2, 4… bars that then repeat. */
function lengthOptions(lengthBeats, bar) {
  const bars = [];
  for (let n = 1; n * bar < lengthBeats - 1e-6; n *= 2) bars.push(n);
  return [[lengthBeats, `The whole lane (${count(Number((lengthBeats / bar).toFixed(2)), 'bar')})`],
    ...bars.reverse().map((n) => [n * bar, `${count(n, 'bar')}, then repeat`])];
}

/**
 * @param {{name:string, lengthBeats:number, meter:{num:number, den:number}, tempo:number, level?:number,
 *   browser?:{requestMIDIAccess?:Function}, clock?:typeof PAGE_CLOCK}} options
 *   name: the lane's parameter; level: where the slider starts, from 0 to 1; browser and clock: replaced in tests
 * @returns {Promise<{points:object[]}|null>} a line from 0 to 1 for the whole lane, or null when cancelled
 */
export function recordKnob({ name, lengthBeats, meter, tempo, level = 0.5, browser = globalThis.navigator, clock = PAGE_CLOCK }) {
  return new Promise((resolve) => {
    let result = null;
    let now = level;
    let take = null;
    let timer = null;
    /** The finished recording. */
    let points = null;
    let midi = { ready: false, text: '' };
    const bar = barLength(meter);
    const beat = 4 / meter.den;
    const knob = createKnob({ level });

    const titleId = uid('record');
    const select = (label, options, onchange) => {
      const input = h('select', { onchange }, options.map(([value, text]) => h('option', { value: String(value), text })));
      return { input, row: h('label', { class: 'record-field' }, label, input) };
    };
    const length = select('Record', lengthOptions(lengthBeats, bar), () => clear());
    const starts = select('Start', [['count', 'After a count of one bar'], ['move', 'When the knob or slider first moves']], () => clear());
    const mode = select('The knob sends', MODES, () => { knob.setMode(mode.input.value); showMidi(); });
    const midiText = h('p', { class: 'record-midi', role: 'status' });
    const other = h('button', { type: 'button', onclick: () => { knob.forget(); showMidi(); } }, 'Use another knob');

    const line = s('path', {});
    const playhead = s('line', { y1: 0, y2: GRAPH.height, class: 'record-head' });
    const graph = s('svg', { class: 'record-graph', viewBox: `0 -2 ${GRAPH.width} ${GRAPH.height + 4}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, line, playhead);
    const lamps = Array.from({ length: meter.num }, () => h('span', { class: 'record-lamp' }));
    const beats = h('div', { class: 'record-beats', 'aria-hidden': 'true' }, lamps);
    const state = h('p', { class: 'record-state', role: 'status' });
    const slider = h('input', { type: 'range', min: 0, max: SLIDER_STEPS, step: 10, 'aria-label': `Level of ${name}` });
    slider.value = String(Math.round(level * SLIDER_STEPS));
    slider.addEventListener('input', (event) => {
      const to = Number(slider.value) / SLIDER_STEPS;
      knob.setLevel(to);
      moved(to, event.timeStamp);
    });

    const start = h('button', { type: 'button', onclick: () => (isBusy() ? clear() : begin()) });
    const accept = h('button', { type: 'button', class: 'main', onclick: () => { result = { points: repeatPoints(points, lengthBeats) }; dialog.close(); } }, 'Use this line');
    const dialog = h('dialog', { class: 'dialog record', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: `Record ${name}` }),
      h('div', { class: 'record-knob' }, midiText, other), mode.row, length.row, starts.row,
      h('div', { class: 'record-now' }, beats, state), graph,
      h('label', { class: 'record-field' }, 'Level', slider),
      h('p', { class: 'picker-note', text: `Curve counts at ${Number(tempo.toFixed(2))} BPM. Live does not play in time with the recording.` }),
      h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), start, accept));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());

    const recordBeats = () => Number(length.input.value);
    const isBusy = () => Boolean(take);

    function moved(to, time) {
      now = to;
      take?.add(to, time);
    }

    function onMessage({ data, timeStamp }) {
      const message = readMidi(data);
      if (!message) return;
      const wasKnown = knob.label;
      const to = knob.take(message);
      if (!wasKnown && knob.label) showMidi();
      if (to === null) return;
      slider.value = String(Math.round(to * SLIDER_STEPS));
      moved(to, timeStamp || clock.now());
    }

    function showMidi() {
      setText(midiText, knob.label ? `Using the knob on ${knob.label}.` : midi.text);
      other.hidden = !knob.label;
      mode.row.hidden = !midi.ready;
    }

    function begin() {
      points = null;
      take = createTake({ tempo, beats: recordBeats(), countIn: bar, onMove: starts.input.value === 'move', now: clock.now(), level: now });
      showButtons();
      // So that the arrow keys move the slider at once.
      slider.focus();
      tick();
    }

    /** Stops, and removes what was recorded. */
    function clear() {
      clock.cancel(timer);
      take = null;
      points = null;
      attr(line, 'd', '');
      showLamps(-1);
      playhead.setAttribute('visibility', 'hidden');
      setText(state, 'Press Start, then move the knob or the slider.');
      showButtons();
    }

    function showButtons() {
      setText(start, isBusy() ? 'Stop' : points ? 'Record again' : 'Start');
      start.classList.toggle('main', !points && !isBusy());
      accept.hidden = !points;
      for (const { input } of [length, starts, mode]) input.disabled = isBusy();
      other.disabled = isBusy();
    }

    function showLamps(active) {
      lamps.forEach((lamp, i) => lamp.classList.toggle('on', i === active));
    }

    function draw(drawn, to) {
      attr(line, 'd', toPath(drawn, { ...GRAPH, lengthBeats: recordBeats() }));
      const x = (to / recordBeats()) * GRAPH.width;
      attr(playhead, 'x1', x);
      attr(playhead, 'x2', x);
      playhead.setAttribute('visibility', points ? 'hidden' : 'visible');
    }

    function tick() {
      const { phase, beat: at } = take.at(clock.now());
      if (phase === 'done') { finish(); return; }
      const inBar = Math.floor((phase === 'count-in' ? at + bar : at) / beat) % meter.num;
      showLamps(phase === 'waiting' ? -1 : inBar);
      if (phase === 'waiting') setText(state, 'Move the knob or the slider to start.');
      else if (phase === 'count-in') setText(state, `Starts in ${Math.ceil(-at / beat)}…`);
      else {
        setText(state, `Recording bar ${Math.floor(at / bar) + 1} of ${Math.ceil(recordBeats() / bar)}`);
        draw(take.lineTo(at), at);
      }
      timer = clock.frame(tick);
    }

    function finish() {
      points = take.finish();
      const { moved: hasMoves } = take;
      take = null;
      showLamps(-1);
      draw(points, 0);
      setText(state, hasMoves ? `Recorded in ${count(points.length, 'point')}. You can move and bend them in the lane.`
        : 'Nothing moved, so the line is flat. Record again, or use it as it is.');
      showButtons();
      accept.focus();
    }

    const stopListening = listenToMidi(browser, { onMessage, onChange: (changed) => { midi = changed; showMidi(); } });
    dialog.addEventListener('close', () => {
      clock.cancel(timer);
      stopListening();
      dialog.remove();
      resolve(result);
    });
    clear();
    showMidi();
    document.body.append(dialog);
    dialog.showModal();
  });
}
