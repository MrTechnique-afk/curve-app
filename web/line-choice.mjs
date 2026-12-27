/** A row of simple lines for one control, such as one rise over all bars. For someone who wants one or two lanes, and knows what they should do. */
import { barLength } from '../engine/lanes.mjs';
import { attr, h, setText } from './dom.mjs';
import { recipePicture } from './icons.mjs';

const shape = (id, cycles, bendAmount = 0) => ({ method: 'shape', shape: id, cycles, bendAmount, phase: 0, jitter: 0 });
/** `recipe` gets the number of bars and of beats in the lanes. `steps`: also for a control that only has steps. */
export const LINES = [
  { id: 'rise', label: 'Rise', hint: 'Goes up once, over all bars', steps: true, recipe: () => shape('ramp-up', 1, -0.35) },
  { id: 'fall', label: 'Fall', hint: 'Goes down once, over all bars', steps: true, recipe: () => shape('ramp-down', 1, -0.35) },
  { id: 'rise-cut', label: 'Rise + cut', hint: 'Goes up, and drops just before the end', recipe: () => shape('rise-cut', 1) },
  { id: 'up-down', label: 'Up + down', hint: 'Goes up and comes back once, over all bars', steps: true, recipe: () => shape('swell', 1) },
  { id: 'bars', label: 'Every bar', hint: 'Goes up and down once in each bar', recipe: ({ bars }) => shape('swell', bars) },
  { id: 'switch', label: 'Switch', hint: 'High for half a bar, then low for half a bar', steps: true, only: 'steps', recipe: ({ bars }) => shape('square', bars) },
  { id: 'duck', label: 'Duck', hint: 'Drops on every beat and comes back up', recipe: ({ beats }) => shape('duck', beats) },
  { id: 'drift', label: 'Drift', hint: 'Slow random movement', recipe: () => ({ method: 'drift' }) },
  { id: 'random', label: 'Steps', hint: 'Jumps to random values', steps: true, recipe: () => ({ method: 'steps' }) },
];

/** The lines that suit a control. */
export const linesFor = (target) => LINES.filter((line) => (target?.quantized ? line.steps : line.only !== 'steps'));

/** @param {string} id of a line @param {{lengthBeats:number, meter:{num:number, den:number}}} session */
export const lineRecipe = (id, { lengthBeats, meter }) => LINES.find((line) => line.id === id).recipe({ bars: Math.max(1, lengthBeats / barLength(meter)), beats: Math.max(1, lengthBeats) });

/**
 * @param {(id:string) => void} choose
 * @returns {{el:HTMLElement, update:(target:object|null, text:string) => void}} without a target the buttons are off
 */
export function createLineChoice(choose) {
  const text = h('span', { class: 'line-choice-text', role: 'status' });
  const buttons = LINES.map((line) => {
    const picture = line.id === 'random' ? { method: 'steps' } : line.recipe({ bars: 4, beats: 5 });
    return { line, el: h('button', { type: 'button', title: line.hint, data: { line: line.id }, onclick: () => choose(line.id) }, recipePicture(picture), line.label) };
  });
  const row = h('div', { class: 'tool-row makers', role: 'group', 'aria-label': 'Lines' }, buttons.map(({ el }) => el));
  return {
    el: h('div', { class: 'line-choice' }, text, row),
    update(target, words) {
      setText(text, words);
      attr(row, 'aria-label', target ? `Lines for ${target.paramName}` : 'Lines');
      const suited = linesFor(target);
      for (const { line, el } of buttons) {
        el.hidden = !suited.includes(line);
        el.disabled = !target;
      }
    },
  };
}

const ASK_EVERY_MS = 700;

/**
 * Asks Live again and again which control was clicked last, while `canAsk` allows it.
 * @param {{link:{selectedId:() => Promise<string|null>, targetById:(id:string) => Promise<object>}, canAsk:() => boolean,
 *   onChange:(target:object|null) => void, setTimer?:(run:() => void, ms:number) => unknown}} options
 *   onChange: null when nothing is selected, or something that cannot have a lane
 */
export function watchSelected({ link, canAsk, onChange, setTimer = setTimeout }) {
  let last;
  async function ask() {
    try {
      if (canAsk()) {
        const id = await link.selectedId();
        if (id !== last) {
          const target = id === null ? null : await link.targetById(id).catch((error) => {
            // Without a connection the same control is asked about again.
            if (['not-automatable', 'no-parameters', 'missing', 'refused'].includes(error.code)) return null;
            throw error;
          });
          last = id;
          onChange(target);
        }
      } else last = undefined;
    } catch { /* The status check says when Live is gone. */ }
    setTimer(ask, ASK_EVERY_MS);
  }
  ask();
}
