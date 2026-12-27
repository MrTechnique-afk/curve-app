/** The dialog that makes a lane follow another one. What a link does is in engine/links.mjs. */
import { canFollow } from '../engine/links.mjs';
import { attr, h, setText, showDialog, uid } from './dom.mjs';
import { nameOf } from './format.mjs';

export const DIRECTIONS = [{ value: 'same', label: 'Same' }, { value: 'opposite', label: 'Opposite' }];
export const AMOUNT_HINT = '100% fills the range of this lane, 0% is a flat line in the middle of it';

/** The lanes that `laneId` can follow, for a list. Lanes that would make a loop are left out. */
export const sourceOptions = (lanes, laneId) =>
  lanes.filter((l) => canFollow(lanes, laneId, l.id)).map((l) => ({ value: l.id, label: nameOf(l.target) }));

/**
 * @param {object} lane
 * @param {object[]} lanes all lanes, in the order they are shown
 * @param {string} [suggested] the lane that is chosen at first
 * @returns {Promise<import('../engine/links.mjs').Follow|null>} null when cancelled
 */
export async function askFollow(lane, lanes, suggested) {
  const options = sourceOptions(lanes, lane.id);
  if (!options.length) {
    await showDialog({ title: 'Follow another lane', body: [h('p', { text: 'Every other lane already follows this one. Stop that first, or add another lane.' })], buttons: [{ label: 'Close', value: null }] });
    return null;
  }
  const now = lane.follow ?? { laneId: suggested, opposite: false, amount: 1 };
  const first = options.some((o) => o.value === now.laneId) ? now.laneId : options[0].value;
  const choice = (name, { value, label }, checked) => h('label', { class: 'picker-row' }, h('input', { type: 'radio', name, value, checked }), h('span', { text: label }));
  const [sourceName, directionName, amountId] = [uid('source'), uid('direction'), uid('amount')];
  const sources = h('div', { class: 'follow-sources', role: 'radiogroup', 'aria-label': 'Lane to follow' }, options.map((o) => choice(sourceName, o, o.value === first)));
  const directions = h('div', { class: 'dialog-row', role: 'radiogroup', 'aria-label': 'Direction' },
    DIRECTIONS.map((d) => choice(directionName, d, (d.value === 'opposite') === now.opposite)));
  const output = h('output', { for: amountId });
  const amount = h('input', { type: 'range', id: amountId, min: 0, max: 1, step: 0.01, value: now.amount, oninput: () => show() });
  const show = () => { const text = `${Math.round(amount.value * 100)}%`; setText(output, text); attr(amount, 'aria-valuetext', text); };
  show();
  const chosen = (box) => box.querySelector('input:checked').value;
  return showDialog({
    title: `${lane.target.paramName}: follow another lane`,
    body: [
      h('p', { text: 'The line is worked out from the other lane again whenever that lane changes. It is fitted to the range of this lane, and locked bars stay.' }),
      h('h3', { text: 'Lane to follow' }), sources,
      h('h3', { text: 'Direction' }), directions,
      h('div', { class: 'follow-amount', title: AMOUNT_HINT }, h('label', { for: amountId, text: 'Amount' }), amount, output),
      h('p', { class: 'soft-text', text: `${AMOUNT_HINT}.` }),
    ],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Follow', main: true, value: () => ({ laneId: chosen(sources), opposite: chosen(directions) === 'opposite', amount: Number(amount.value) }) }],
  });
}
