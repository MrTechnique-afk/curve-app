/** The dialog for choosing a preset, with a picture of the line that each one makes. */
import { applyPreset, BUILT_IN_PRESETS } from '../engine/presets.mjs';
import { makeLane } from '../engine/lanes.mjs';
import { escapeCloses, h, setText, uid } from './dom.mjs';
import { count, matches } from './format.mjs';
import { linePicture } from './icons.mjs';

const PICTURE = { width: 120, height: 30 };
const [SHORTEST, USUAL, LONGEST] = [4, 16, 32];
const meter = { num: 4, den: 4 };

/** How many beats the picture covers: about four cycles of a shape, or the length that a drawn line was saved with. */
function pictureLength({ cycleBeats, throwEveryBars, lengthBeats }) {
  if (cycleBeats) return Math.min(LONGEST, Math.max(SHORTEST, cycleBeats * 4));
  return throwEveryBars ? LONGEST : lengthBeats ?? USUAL;
}

const pictures = new WeakMap();
/** @param {object} preset @param {object} target the parameter it is for, because a stepped one has its own number of values */
function picture(preset, target) {
  const old = pictures.get(preset);
  if (old?.key === target.key) return old.svg.cloneNode(true);
  let points = null;
  const lengthBeats = pictureLength(preset);
  try {
    const session = { lengthBeats, meter, lanes: [] };
    // The key and name of a volume control would lower the picture to 0 dB, and other lanes have a range of their own.
    const plain = { ...target, key: 'picture', paramName: '' };
    points = applyPreset(preset, makeLane(plain, session, { seed: 7 }), session).points;
  } catch { /* A preset without a picture can still be chosen. */ }
  const svg = linePicture(points, { ...PICTURE, lengthBeats });
  pictures.set(preset, { key: target.key, svg });
  return svg.cloneNode(true);
}

/** The presets that suit a parameter, built-in ones and the user's own. `value` is what actions.applyPreset takes. */
export function presetsFor(target, saved) {
  const kind = target.quantized ? 'stepped' : 'smooth';
  const suits = ({ preset }) => preset.kind === 'lane' && preset.for === kind;
  return {
    saved: saved.map((preset, i) => ({ preset, value: `saved:${i}` })).filter(suits),
    builtIn: BUILT_IN_PRESETS.map((preset) => ({ preset, value: `built-in:${preset.id}` })).filter(suits),
  };
}

/**
 * @param {{target:object, presets:object[], lanes:number}} options presets: the user's own; lanes: how many are selected
 * @returns {Promise<string|null>} the value of the chosen preset, or null when cancelled
 */
export function choosePreset({ target, presets, lanes }) {
  return new Promise((resolve) => {
    let result = null;
    const { saved, builtIn } = presetsFor(target, presets);
    const [titleId, searchId] = [uid('presets'), uid('search')];

    const card = ({ preset, value }) => {
      const button = h('button', { type: 'button', class: 'preset-card', title: preset.description || null, onclick: () => { result = value; dialog.close(); } },
        picture(preset, target), h('span', { class: 'preset-name', text: preset.name }), preset.description ? h('span', { class: 'preset-text', text: preset.description }) : null);
      return { button, text: `${preset.name} ${preset.description ?? ''}` };
    };
    const groups = [['Saved', saved], ['Built-in', builtIn]].filter(([, list]) => list.length).map(([label, list]) => {
      const cards = list.map(card);
      const id = uid('preset-group');
      return { cards, el: h('section', { 'aria-labelledby': id }, h('h3', { id, text: label }), h('div', { class: 'preset-grid' }, cards.map((c) => c.button))) };
    });

    const state = h('p', { class: 'picker-state', role: 'status' });
    const shown = () => groups.flatMap((g) => g.cards).filter((c) => !c.button.hidden).map((c) => c.button);
    const search = h('input', { id: searchId, type: 'search', placeholder: 'For example: filter', autocomplete: 'off', spellcheck: 'false', oninput: () => filter() });
    const list = h('div', { class: 'picker-list preset-list' }, groups.map((g) => g.el));
    function filter() {
      const query = search.value.trim();
      for (const { cards, el } of groups) {
        for (const { button, text } of cards) button.hidden = Boolean(query) && !matches(text, query);
        el.hidden = cards.every((c) => c.button.hidden);
      }
      const total = shown().length;
      setText(state, query && !total ? 'No preset matches. Try another word.'
        : `${count(total, 'preset')}. Press one to apply it to ${lanes > 1 ? `the ${lanes} selected lanes` : 'the selected lane'}.`);
      list.scrollTop = 0;
    }

    const dialog = h('dialog', { class: 'dialog wide picker', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: 'Apply a preset' }), h('label', { for: searchId, text: 'Search presets' }), search, state, list,
      h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel')));
    dialog.addEventListener('keydown', (event) => { event.stopPropagation(); moveFocus(event, search, shown()); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    filter();
    escapeCloses(search, dialog);
    document.body.append(dialog);
    dialog.showModal();
    // On a phone, a field with the focus opens the keyboard over the list.
    if (matchMedia('(pointer: coarse)').matches) shown()[0]?.focus({ preventScroll: true });
  });
}

/** Arrow keys move between the presets, and from the search field to the first one. */
function moveFocus(event, search, buttons) {
  const at = buttons.indexOf(document.activeElement);
  const { key } = event;
  if (event.altKey || event.ctrlKey || event.metaKey || !buttons.length) return;
  let next = null;
  if (at < 0) {
    if (document.activeElement === search && (key === 'ArrowDown' || key === 'Enter')) [next] = buttons;
  } else if (key === 'ArrowRight') next = buttons[at + 1];
  else if (key === 'ArrowLeft') next = buttons[at - 1];
  else if (key === 'Home') [next] = buttons;
  else if (key === 'End') next = buttons.at(-1);
  else if (key === 'ArrowDown' || key === 'ArrowUp') next = rowNeighbour(buttons, at, key === 'ArrowDown' ? 1 : -1) ?? (key === 'ArrowUp' ? search : null);
  else return;
  if (at < 0 && !next) return;
  event.preventDefault();
  next?.focus();
}

/** The button above or below, nearest to the same column. */
function rowNeighbour(buttons, at, step) {
  const from = buttons[at].getBoundingClientRect();
  const boxes = buttons.map((button) => ({ button, box: button.getBoundingClientRect() })).filter(({ box }) => (box.top - from.top) * step > 1);
  if (!boxes.length) return null;
  const row = step > 0 ? Math.min(...boxes.map(({ box }) => box.top)) : Math.max(...boxes.map(({ box }) => box.top));
  return boxes.filter(({ box }) => Math.abs(box.top - row) < 1)
    .reduce((best, x) => (Math.abs(x.box.left - from.left) < Math.abs(best.box.left - from.left) ? x : best)).button;
}
