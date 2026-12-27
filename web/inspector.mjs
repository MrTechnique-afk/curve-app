/**
 * The settings panel below the lanes. It shows the settings of the active lane and changes every selected lane.
 * On the left are sliders that change the lines as they are, including drawn ones.
 */
import { METHODS, SHAPES, GRIDS } from '../engine/generators.mjs';
import { attr, h, setOptions, setText, uid } from './dom.mjs';
import { AMOUNT_HINT, DIRECTIONS, sourceOptions } from './follow.mjs';
import { barLength, count, formatValue, nameOf, valueCount } from './format.mjs';

const percent = (v) => `${Math.round(v * 100)}%`;
const signed = (v) => `${v < 0 ? '−' : ''}${Math.round(Math.abs(v) * 100)}%`;
const lean = (v) => (Math.abs(v) < 0.005 ? 'Even' : `${v < 0 ? 'Low' : 'High'} ${Math.round(Math.abs(v) * 100)}%`);

/** Sliders by recipe field. */
const SLIDERS = {
  repeats: { label: 'Repeats', hint: '0% is always new, 100% is the same loop every time', text: percent },
  density: { label: 'Density', hint: 'How much happens', text: percent },
  smooth: { label: 'Smooth', hint: '0% has steps and corners, 100% is fully smooth', text: percent },
  chance: { label: 'Chance', hint: 'How often a grid step changes', text: percent },
  swing: { label: 'Swing', hint: 'Delays every second grid step', text: percent },
  bias: { label: 'Low or high', hint: 'Prefers the low or the high end of the range', min: -1, text: lean },
  bendAmount: { label: 'Bend', hint: 'How far lines bend above or below straight', min: -1, text: signed },
  phase: { label: 'Start point', hint: 'Where in its cycle the shape starts', text: percent },
  jitter: { label: 'Randomness', hint: 'How much repeats differ from each other', text: percent },
};
const ORDER = ['shape', 'cycles', 'repeats', 'density', 'chance', 'smooth', 'bendAmount', 'grid', 'swing', 'bias', 'phase', 'jitter', 'repeatBeats'];
const MAX_WEIGHTS = 32;

/** Recipe fields that change something for this lane. */
export function controlsFor(recipe, quantized) {
  const method = METHODS.find((m) => m.id === recipe.method);
  const fields = [...(method?.controls ?? []), ...(quantized ? method?.steppedControls ?? [] : [])];
  return new Set(quantized ? fields : fields.filter((field) => field !== 'weights'));
}

/** Position of a grid size in GRIDS, or -1. */
export const gridIndex = (beats) => GRIDS.findIndex((grid) => Math.abs(grid.beats - beats) < 1e-6);

/** Sliders that rest in the middle or at 0, and go back there when let go. */
const ADJUST = [
  { id: 'smooth', label: 'Smooth', hint: 'Rounds off corners and jumps', min: 0 },
  { id: 'depth', label: 'Depth', hint: 'Left makes the movement smaller, right makes it fill the range', min: -1 },
  { id: 'bend', label: 'Bend', hint: 'Left starts each ramp slowly, right starts it fast', min: -1 },
];

/** @param {object} actions from app.mjs; a lane id of null means every selected lane */
export function createInspector(actions) {
  let shown = null;
  let panel = null;

  const title = h('h2', { class: 'inspector-title' });
  const note = h('p', { class: 'inspector-note' });
  const adjust = h('fieldset', { class: 'adjust' }, h('legend', { text: 'Adjust the line' }), ADJUST.map(({ id, label, hint, min }) => {
    const output = h('output');
    const show = (value) => { setText(output, signed(value)); attr(input, 'aria-valuetext', signed(value)); };
    const input = h('input', { type: 'range', id: uid('adjust'), min, max: 1, step: 0.01, value: 0, data: { adjust: id },
      oninput: () => { show(Number(input.value)); actions.adjust(id, Number(input.value), false); },
      onchange: () => { actions.adjust(id, Number(input.value), true); input.value = 0; show(0); } });
    show(0);
    return h('div', { class: 'field', title: hint }, h('label', { for: input.id, text: label }), output, input);
  }));
  const controls = h('div', { class: 'lane-controls' });
  const body = h('div', { class: 'inspector-body' }, adjust, controls);
  const el = h('section', { class: 'inspector', 'aria-label': 'Lane settings' }, h('div', { class: 'inspector-head' }, title, note), body);

  /** @param {{lane:object|null, lanes:object[], session:object, presets:object[], scales:number}} next lanes: every selected lane; scales: changes when more is known about
   *   what Live shows for a value */
  function update(next) {
    if (shown && ['lane', 'presets', 'scales'].every((key) => shown[key] === next[key]) && shown.session.lengthBeats === next.session.lengthBeats
      && (!next.lane?.follow || shown.session === next.session) && shown.lanes.length === next.lanes.length && shown.lanes.every((l, i) => l === next.lanes[i])) return;
    shown = next;
    const { lane, lanes } = next;
    el.hidden = !lane;
    if (!lane) return;
    setText(title, lanes.length > 1 ? `${count(lanes.length, 'lane')} selected` : nameOf(lane.target));
    const locked = lanes.filter((l) => l.locked).length;
    setText(note, [lanes.length > 1 ? `Showing ${lane.target.paramName}. Changes apply to all ${lanes.length}.` : '',
      locked ? (locked === lanes.length ? 'Locked: unlock to change.' : `${count(locked, 'locked lane')} will not change.`) : ''].filter(Boolean).join(' '));
    const signature = [lane.id, lane.recipe.method, lane.target.quantized, valueCount(lane.target), lane.target.key, Boolean(lane.follow)].join();
    if (panel?.signature !== signature) {
      panel = buildPanel(lane, signature);
      controls.replaceChildren(...panel.nodes);
    }
    panel.update(next);
    const off = locked === lanes.length;
    for (const input of body.querySelectorAll('input, select, button')) if (!input.dataset.always) input.disabled = off;
  }

  /** Builds the controls for one method. `update` then only changes their values. */
  function buildPanel(lane, signature) {
    const fields = controlsFor(lane.recipe, lane.target.quantized);
    const updates = [];
    const nodes = [];
    const field = (label, input, output, hint) => {
      const inputId = uid('field');
      input.id = inputId;
      return h('div', { class: 'field', title: hint }, h('label', { for: inputId, text: label }), output, input);
    };

    const preset = h('button', { type: 'button', 'aria-haspopup': 'dialog', onclick: async (event) => {
      await actions.choosePreset();
      // Another method gives the panel new controls. The focus only stays here for the keyboard, so that Space plays after a click.
      if (event.detail === 0) controls.querySelector('[data-presets]')?.focus(); else document.activeElement?.blur();
    }, data: { presets: '1' } }, 'Apply a preset…');
    const save = h('button', { type: 'button', data: { always: '1' }, onclick: () => actions.savePreset(shown.lane.id) }, 'Save as preset…');
    const follows = Boolean(lane.follow);
    const drawn = lane.recipe.method === 'drawn' && !follows;
    const description = h('p', { class: 'method-text', text: follows ? 'This line comes from another lane. Editing or generating it here ends the link.' : drawn ? drawingHelp() : METHODS.find((m) => m.id === lane.recipe.method)?.description ?? '' });
    const flat = drawn ? h('button', { type: 'button', onclick: () => actions.flatten(null) }, 'Clear to a flat line') : null;
    const method = h('select', { onchange: () => actions.setMethod(null, method.value) });
    updates.push(({ lane: now }) => setOptions(method, [...(follows ? [{ value: '', label: 'Follows another lane', disabled: true }] : []),
      ...METHODS.map((m) => ({ value: m.id, label: m.label }))], follows ? '' : now.recipe.method));
    nodes.push(h('div', { class: 'preset-row' }, field('Method', method), preset, save, flat, description));

    const grid = h('div', { class: 'fields' });
    nodes.push(grid);

    const slider = (label, { min = 0, max = 1, step = 0.01, hint, text, read, write, type }) => {
      const output = type ? h('button', { type: 'button', class: 'type-value', title: 'Type a value', onclick: type }) : h('output');
      const input = h('input', { type: 'range', min, max, step,
        oninput: () => write(Number(input.value), false),
        onchange: () => write(Number(input.value), true) });
      updates.push(({ lane: now }) => {
        const value = read(now);
        if (Number(input.value) !== value) input.value = value;
        setText(output, text(value, now));
        attr(input, 'aria-valuetext', text(value, now));
        if (type) attr(output, 'aria-label', `${label}: ${text(value, now)}. Type a value`);
      });
      return field(label, input, output, hint);
    };
    const steps = valueCount(lane.target);
    const step = steps ? 1 / (steps - 1) : 0.005;
    const inRange = (v, now) => formatValue(now.target, v);
    grid.append(
      slider('Lowest', { step, text: inRange, hint: 'The lane never goes below this', read: (l) => l.recipe.lo,
        write: (v, final) => actions.setRange(null, v, null, final), type: () => actions.typeRange('lo') }),
      slider('Highest', { step, text: inRange, hint: 'The lane never goes above this', read: (l) => l.recipe.hi,
        write: (v, final) => actions.setRange(null, null, v, final), type: () => actions.typeRange('hi') }),
    );

    if (follows) {
      const source = h('select', { onchange: () => actions.setFollow({ laneId: source.value }, true) });
      updates.push(({ lane: now, session }) => setOptions(source, sourceOptions(session.lanes, now.id), now.follow.laneId));
      const direction = h('select', { onchange: () => actions.setFollow({ opposite: direction.value === 'opposite' }, true) });
      updates.push(({ lane: now }) => setOptions(direction, DIRECTIONS, now.follow.opposite ? 'opposite' : 'same'));
      const sourceField = field('Follows', source, null, 'The lane that this line comes from');
      sourceField.classList.add('source-field');
      grid.prepend(sourceField, field('Direction', direction, null, 'Opposite goes down where the other lane goes up'),
        slider('Amount', { hint: AMOUNT_HINT, text: percent, read: (l) => l.follow.amount, write: (v, final) => actions.setFollow({ amount: v }, final) }));
      grid.append(h('button', { type: 'button', class: 'stop-following', onclick: () => actions.stopFollowing(null) }, 'Stop following'));
      return { signature, nodes, update: (next) => updates.forEach((run) => run(next)) };
    }

    const recipeSelect = (label, options, key, { parse = String, format = String, hint } = {}) => {
      const input = h('select', { onchange: () => actions.setRecipe(null, { [key]: parse(input.value) }, true) });
      updates.push((next) => setOptions(input, options(next), format(next.lane.recipe[key])));
      return field(label, input, null, hint);
    };
    for (const key of ORDER) {
      if (!fields.has(key)) continue;
      if (SLIDERS[key]) {
        const { label, hint, min, text } = SLIDERS[key];
        grid.append(slider(label, { min, hint, text, read: (l) => l.recipe[key], write: (v, final) => actions.setRecipe(null, { [key]: v }, final) }));
      } else if (key === 'shape') {
        grid.append(recipeSelect('Shape', () => SHAPES.map((x) => ({ value: x.id, label: x.label })), 'shape'));
      } else if (key === 'grid') {
        grid.append(recipeSelect('Grid', () => GRIDS.map((g, i) => ({ value: String(i), label: g.label })), 'grid',
          { parse: (i) => GRIDS[i].beats, format: (beats) => String(gridIndex(beats)), hint: 'Changes happen on this note length' }));
      } else if (key === 'cycles') {
        const input = h('input', { type: 'number', min: 0.25, max: 256, step: 'any', inputmode: 'decimal', onchange: () => {
          const value = Number(input.value);
          if (value > 0) actions.setRecipe(null, { cycles: Math.min(256, value) }, true);
          else input.value = shown.lane.recipe.cycles;
        } });
        updates.push(({ lane: now }) => { input.value = Number(now.recipe.cycles.toFixed(3)); });
        grid.append(field('Cycles', input, null, 'How many times the shape repeats over the whole length'));
      } else if (key === 'repeatBeats') {
        const input = h('select', { onchange: () => {
          if (input.value !== 'other') { actions.setLoop(Number(input.value)); return; }
          input.value = String(shown.lane.recipe.repeatBeats);
          actions.askLoop();
        } });
        updates.push(({ session, lane: now }) => setOptions(input, repeatOptions(session, now.recipe.repeatBeats), String(now.recipe.repeatBeats)));
        grid.append(field('Repeat every', input, null, 'Loops the first part of the lane. It can be shorter or longer than the loops of other lanes. An edit in one repeat then changes all of them'));
      }
    }

    if (fields.has('seed')) {
      const input = h('input', { type: 'number', min: 0, max: 999999, step: 1, inputmode: 'numeric', class: 'seed',
        onchange: () => {
          const value = Math.round(Number(input.value));
          if (input.value !== '' && value >= 0 && value <= 999999) actions.reroll(shown.lane.id, value);
          else { input.value = shown.lane.recipe.seed; actions.say('A seed is a whole number from 0 to 999999.'); }
        } });
      updates.push(({ lane: now }) => { if (Number(input.value) !== now.recipe.seed || input.value === '') input.value = now.recipe.seed; });
      const copy = h('button', { type: 'button', data: { always: '1' }, onclick: () => actions.copy(String(shown.lane.recipe.seed)) }, 'Copy');
      const seed = field('Seed', input, null, 'The same seed and settings always give the same result');
      seed.classList.add('seed-field');
      seed.append(copy);
      grid.append(seed);
    }

    if (fields.has('weights')) nodes.push(buildWeights(lane, updates));
    return { signature, nodes, update: (next) => updates.forEach((run) => run(next)) };
  }

  function buildWeights(lane, updates) {
    const total = valueCount(lane.target);
    const shownCount = Math.min(total, MAX_WEIGHTS);
    const box = h('fieldset', { class: 'weights' }, h('legend', { text: 'How often each value is used' }));
    for (let i = 0; i < shownCount; i++) {
      const inputId = uid('weight');
      const output = h('output');
      const change = (final) => {
        const weights = [...(shown.lane.recipe.weights ?? Array(total).fill(1))];
        weights[i] = Number(input.value);
        if (!weights.some((w) => w > 0)) {
          actions.say('At least one value has to be used.');
          actions.cancel();
          input.value = shown.lane.recipe.weights?.[i] ?? 1;
          return;
        }
        actions.setRecipe(null, { weights }, final);
      };
      const input = h('input', { type: 'range', id: inputId, min: 0, max: 1, step: 0.05, oninput: () => change(false), onchange: () => change(true) });
      updates.push(({ lane: now }) => {
        const value = now.recipe.weights?.[i] ?? 1;
        if (Number(input.value) !== value) input.value = value;
        setText(output, value === 0 ? 'Never' : percent(value));
      });
      box.append(h('div', { class: 'field' }, h('label', { for: inputId, text: formatValue(lane.target, i / (total - 1)) }), output, input));
    }
    if (total > shownCount) box.append(h('p', { class: 'method-text', text: `Only the first ${shownCount} of ${total} values are listed.` }));
    return box;
  }


  return { el, update };
}

function drawingHelp() {
  return matchMedia('(pointer: coarse)').matches
    ? 'Use Draw or Steps under Edit, or double-tap the graph to add a point. Drag a point to move it. Drag a sloping line up or down to bend it. Hold a point to remove it.'
    : 'Use Draw or Steps under Edit, or double-click the graph to add a point, or a point to remove it. Drag a point to move it. Drag a sloping line up or down to bend it.';
}

/** Lengths in beats of the meter, which also make patterns that shift against the bars, then whole bars. */
function repeatOptions({ meter, lengthBeats }, current) {
  const bar = barLength(meter);
  const beat = 4 / meter.den;
  const inBars = (beats) => count(Number((beats / bar).toFixed(2)), 'bar');
  const lengths = new Map();
  for (const beats of [1, 2, 3, 5, 6, 7]) lengths.set(beats * beat, count(beats, 'beat'));
  for (const bars of [1, 2, 3, 4, 5, 6, 7, 8, 12, 16]) lengths.set(bars * bar, inBars(bars * bar));
  if (current && !lengths.has(current)) lengths.set(current, current % bar ? count(Number((current / beat).toFixed(3)), 'beat') : inBars(current));
  const fitting = [...lengths].filter(([beats]) => beats < lengthBeats || beats === current).sort(([a], [b]) => a - b);
  return [{ value: '0', label: 'Off' }, ...fitting.map(([beats, label]) => ({ value: String(beats), label })), { value: 'other', label: 'Other…' }];
}
