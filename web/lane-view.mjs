/** One lane on the page: a narrow heading and the graph. Its settings are in the panel below the lanes (inspector.mjs). */
import { METHODS } from '../engine/generators.mjs';
import { canReroll } from '../engine/lanes.mjs';
import { createGraph } from './graph.mjs';
import { attr, h, setText, toggleMenu, uid } from './dom.mjs';
import { icon } from './icons.mjs';
import { lockText, nameOf } from './format.mjs';

const LANE_COLOURS = 8;

/** Each lane keeps its colour for as long as it exists, because it comes from the number in its id. */
const colourOf = (id) => {
  const number = Number(/(\d+)$/.exec(id)?.[1] ?? 1);
  return `var(--lane-${((number - 1) % LANE_COLOURS) + 1})`;
};

/**
 * @param {string} id lane id
 * @param {object} actions from app.mjs; every one takes the lane id first
 */
export function createLaneView(id, actions) {
  let shown = null;

  const nameId = uid('lane-name');
  const onBox = h('input', { type: 'checkbox', title: 'Lane on: included in Generate and Write', onchange: () => actions.toggleOn(id) });
  const onLabel = h('span', { class: 'sr-only' });
  const name = h('h3', { id: nameId, class: 'lane-name' });
  const followWord = h('span', { class: 'follow-word' });
  const placeText = h('span');
  const place = h('p', { class: 'lane-place' }, icon('follow'), icon('opposite'), followWord, placeText);
  const iconButton = (props, ...icons) => h('button', { type: 'button', class: 'icon-button', ...props }, icons);
  const lock = iconButton({ class: 'icon-button lock-toggle', onclick: () => actions.toggleLock(id) }, icon('lock'), icon('unlock'));
  const reroll = iconButton({ onclick: () => actions.reroll(id) }, icon('reroll'));
  const enlarge = iconButton({ onclick: () => actions.enlarge(id) }, icon('enlarge'), icon('shrink'));
  const more = iconButton({ 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'More', onclick: () => toggleMenu(more, () => actions.menu(id)) }, icon('more'));
  const problemText = h('p');
  const problem = h('div', { class: 'lane-problem', hidden: true }, problemText,
    h('button', { type: 'button', onclick: () => actions.chooseTarget(id) }, 'Choose parameter…'));

  const graph = createGraph({
    select: (event) => actions.select(id, event ? { toggle: (event.metaKey || event.ctrlKey) && !shown.selected, add: shown.selected } : { add: shown.selected }),
    isSelected: () => shown?.selected === true,
    points: (points, label, final) => actions.setPoints(id, points, label, final),
    range: (lo, hi, final) => actions.setRange(id, lo, hi, final),
    askValue: (v, typed) => actions.askValue(id, v, typed),
    cancel: actions.cancel,
    say: actions.say,
  });

  const head = h('div', { class: 'lane-head' },
    h('label', { class: 'on-box' }, onBox, onLabel),
    h('div', { class: 'lane-names' }, name, place),
    h('div', { class: 'lane-buttons' }, reroll, lock, enlarge, more));
  head.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button, .on-box')) return;
    actions.select(id, { toggle: event.metaKey || event.ctrlKey, upTo: event.shiftKey });
  });
  const el = h('section', { class: 'lane', 'aria-labelledby': nameId, data: { lane: id }, style: `--line: ${colourOf(id)}` },
    h('div', { class: 'lane-row' }, head, graph.el), problem);
  // Moving through the page with the keyboard selects the lane that has the focus.
  el.addEventListener('focusin', (event) => { if (event.target.matches(':focus-visible') && !shown?.selected) actions.select(id, {}); });

  /** @param {{lane:object, session:object, ui:object, view:object, selected:boolean, active:boolean, enlarged:boolean, hidden:boolean, issue:string|null,
   *   follows:string|null, changed:boolean, noClip:{start:number, end:number}[]|undefined}} next follows: name of the lane that this one follows; changed: edited since it was generated */
  function update(next) {
    const old = shown;
    const { lane, session, ui, view } = next;
    if (old && ['lane', 'ui', 'view', 'selected', 'active', 'enlarged', 'hidden', 'issue', 'follows', 'changed', 'noClip'].every((key) => old[key] === next[key])
      && old.session.lengthBeats === session.lengthBeats && old.session.meter === session.meter) return;
    shown = next;
    el.hidden = next.hidden;
    const { target, recipe } = lane;
    for (const [className, on] of Object.entries({ selected: next.selected, active: next.active, off: !lane.on, locked: lane.locked, enlarged: next.enlarged })) el.classList.toggle(className, on);
    if (onBox.checked !== lane.on) onBox.checked = lane.on;
    setText(onLabel, `${target.paramName} on`);
    setText(name, target.paramName);
    const word = !next.follows ? '' : lane.follow.opposite ? 'Opposite of ' : 'Follows ';
    const locks = lockText(lane.lockedRanges, session.meter);
    attr(head, 'title', `${nameOf(target)}${next.follows ? `. ${word}${next.follows}` : ''}${locks ? `. ${locks}` : ''}`);
    place.classList.toggle('follows', Boolean(next.follows));
    place.classList.toggle('opposite', Boolean(next.follows) && lane.follow.opposite);
    setText(followWord, word);
    setText(placeText, next.follows ?? `${target.deviceName || 'Mixer'} · ${METHODS.find((m) => m.id === recipe.method)?.label ?? ''}${next.changed ? ', changed' : ''}`);
    const label = (button, text, pressed) => {
      attr(button, 'title', text);
      attr(button, 'aria-label', `${text}: ${target.paramName}`);
      if (pressed !== undefined) attr(button, 'aria-pressed', pressed);
    };
    label(lock, lane.locked ? 'Unlock this lane' : 'Lock this lane', lane.locked);
    label(enlarge, next.enlarged ? 'Show all lanes' : 'Enlarge this lane', next.enlarged);
    label(more, 'More');
    reroll.disabled = !canReroll(lane, session);
    label(reroll, recipe.method === 'drawn' ? 'A drawn lane has no random settings. Choose a method to reroll it' : reroll.disabled ? 'Everything in this lane is locked' : next.follows ? 'Reroll this lane. It then stops following' : 'Reroll this lane');
    problem.hidden = !next.issue;
    setText(problemText, next.issue || '');
    if (!next.hidden) graph.update(lane, { ...view, noClip: next.noClip, lengthBeats: session.lengthBeats, meter: session.meter, snap: ui.snap, grid: ui.grid, tool: ui.tool });
  }

  return { el, update, typeValue: () => graph.typeValue(), focus: () => graph.el.querySelector('.plot').focus({ preventScroll: true }), destroy() { graph.destroy(); el.remove(); } };
}
