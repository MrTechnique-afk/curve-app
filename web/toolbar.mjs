/**
 * Makes a row of buttons one stop for the Tab key. Left and right move along the row, Home and End go to its ends.
 * Fields in the row stay stops of their own, because they use the arrow keys themselves.
 */

import { attr } from './dom.mjs';

const canFocus = (button) => !button.disabled && !button.hidden && button.offsetParent !== null;

/**
 * @param {HTMLElement[]} rows
 * @returns {() => void} to be called when buttons were turned on or off, shown or hidden
 */
export function connectToolbars(rows) {
  /** Read each time, because saved shapes add buttons. */
  const buttonsOf = (bar) => [...bar.row.querySelectorAll('button')];
  const bars = rows.map((row) => ({ row, current: null }));

  function update(bar) {
    const buttons = buttonsOf(bar);
    if (!buttons.includes(bar.current) || !canFocus(bar.current)) bar.current = buttons.find(canFocus) ?? null;
    for (const button of buttons) {
      const index = button === bar.current ? 0 : -1;
      // Always written out, because on a Mac the Tab key passes over buttons without it.
      attr(button, 'tabindex', index);
    }
  }

  for (const bar of bars) {
    bar.row.addEventListener('focusin', (event) => {
      if (!buttonsOf(bar).includes(event.target)) return;
      bar.current = event.target;
      update(bar);
    });
    bar.row.addEventListener('keydown', (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || !buttonsOf(bar).includes(event.target)) return;
      const list = buttonsOf(bar).filter(canFocus);
      const at = list.indexOf(event.target);
      const next = { ArrowRight: list[(at + 1) % list.length], ArrowLeft: list[(at - 1 + list.length) % list.length], Home: list[0], End: list.at(-1) }[event.key];
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
  }
  return () => bars.forEach(update);
}
