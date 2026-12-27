/** Demo only: shows what the simulated Set contains, so the effect of Write can be seen. */
import { h, s, setOptions, uid } from './dom.mjs';
import { barLength, count, labelEvery } from './format.mjs';
import { valueAtTime } from '../sim/sim-live.mjs';

const WIDTH = 300;
const HEIGHT = 34;

/** @param {{sim:object}} options */
export function createDemoPanel({ sim }) {
  const selectId = uid('clicked');
  const clicked = h('select', { id: selectId, onchange: () => sim.clickParameter(clicked.value) });
  const body = h('div', { class: 'demo-body' });
  const heading = h('h3');
  const el = h('aside', { class: 'demo-panel', 'aria-label': 'Simulated Live Set' },
    h('h2', { text: 'Simulated Live Set' }),
    h('p', { class: 'demo-text', text: 'This stands in for Live. Write changes what is shown here.' }),
    h('label', { for: selectId, text: 'Last clicked control' }), clicked,
    h('p', { class: 'demo-text', text: 'In Live you would click the control. Here, press “Add knobs”, then choose controls here.' }),
    heading, body);

  function update(session, { highlight = new Set() } = {}) {
    const state = sim.state;
    setOptions(clicked, state.tracks.filter((t) => ['midi', 'audio'].includes(t.kind)).map((track) => ({
      group: track.name,
      options: track.params.filter((p) => !/\/d\d+\/c\d+/.test(p.key)).map((p) => ({ value: p.key, label: [track.name, deviceName(p.key), p.name].filter(Boolean).join(' › ') })),
    })), state.selectedParameter ?? undefined);
    const { destination } = session;
    const inSession = destination.kind === 'session';
    heading.textContent = inSession ? `Scene ${destination.scene + 1}` : 'Arrangement';
    const tracks = state.tracks.filter((t) => ['midi', 'audio'].includes(t.kind));
    const end = Math.max(32, ...tracks.flatMap((t) => t.arrangementClips.map((c) => c.end)),
      inSession ? 0 : destination.startBeat + session.lengthBeats);
    const range = { start: destination.startBeat, end: destination.startBeat + session.lengthBeats };
    body.replaceChildren(...tracks.map((track) => (inSession
      ? sessionTrack(track, destination.scene, highlight) : arrangementTrack(track, end, range, state.meter, highlight))));
  }

  function sessionTrack(track, scene, highlight) {
    const clip = track.sessionClips.find((c) => c.path === `${track.path}/s${scene}`);
    const bars = clip ? clip.length / barLength(clip.meter) : 0;
    return h('div', { class: 'demo-track' },
      h('p', { class: 'demo-name' }, h('strong', { text: track.name }), h('span', { text: clip ? `${clip.name || 'Clip'}, ${count(Number(bars.toFixed(2)), 'bar')}` : 'Empty slot' })),
      clip && !clip.envelopes.length ? h('p', { class: 'demo-text', text: 'No automation in this clip' }) : null,
      clip?.envelopes.map((e) => row(e, track, 0, clip.length, clip.meter, highlight)));
  }

  function arrangementTrack(track, end, range, meter, highlight) {
    const x = (beat) => (beat / end) * WIDTH;
    const clips = s('svg', { class: 'demo-clips', viewBox: `0 0 ${WIDTH} 14`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${count(track.arrangementClips.length, 'clip')} on ${track.name}` },
      s('rect', { class: 'demo-range', x: x(range.start), y: 0, width: x(range.end - range.start), height: 14 }),
      track.arrangementClips.map((c) => s('rect', { class: 'demo-clip', x: x(c.start) + 0.5, y: 2, width: Math.max(1, x(c.end - c.start) - 1), height: 10 })));
    return h('div', { class: 'demo-track' },
      h('p', { class: 'demo-name' }, h('strong', { text: track.name }), h('span', { text: count(track.arrangementClips.length, 'clip') })),
      clips, track.lanes.map((lane) => row(lane, track, 0, end, meter, highlight)));
  }

  function row(automation, track, start, end, meter, highlight) {
    const { min, max } = automation;
    const y = (raw) => 2 + (1 - (raw - min) / (max - min)) * (HEIGHT - 4);
    // Sampled left and right of each event as well, so jumps stay upright.
    const times = new Set(Array.from({ length: 201 }, (_, i) => start + ((end - start) * i) / 200));
    automation.events.forEach((e) => { if (e.time > start && e.time < end) times.add(e.time); });
    let d = '';
    for (const t of [...times].sort((a, b) => a - b)) {
      const x = (((t - start) / (end - start)) * WIDTH).toFixed(1);
      if (d) d += `L${x} ${y(valueAtTime(automation, t, true)).toFixed(1)}`;
      d += `${d ? 'L' : 'M'}${x} ${y(valueAtTime(automation, t)).toFixed(1)}`;
    }
    const bar = barLength(meter);
    const every = labelEvery(((bar / (end - start)) * WIDTH) * 2);
    let grid = '';
    for (let i = 0; i * bar < end - start; i += every) grid += `M${((i * bar) / (end - start)) * WIDTH} 0V${HEIGHT}`;
    const device = deviceName(automation.key);
    return h('div', { class: highlight.has(automation.key) ? 'demo-lane fresh' : 'demo-lane' },
      h('p', { text: device ? `${device} › ${automation.param}` : automation.param }),
      s('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `Automation of ${automation.param} on ${track.name}, ${automation.events.length} points` },
        s('path', { class: 'grid-bar', d: grid }), s('path', { class: 'curve', d })));
  }

  /** Device names by path. The simulated state has parameters but no devices. */
  const devices = new Map();
  const deviceName = (key) => devices.get(key.slice(0, key.lastIndexOf('/'))) ?? null;
  const learn = (set) => set.tracks.forEach((track) => track.devices.forEach((d) => devices.set(d.path, d.name)));
  return { el, update, learn };
}
