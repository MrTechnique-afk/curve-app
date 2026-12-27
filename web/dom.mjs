/**
 * Small helpers for building the page. Text always goes in as text, never as HTML,
 * because track, device and parameter names come from the user's Set.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Make an element.
 * @param {string} tag
 * @param {Record<string, any>} [props] `class`, `text`, `data`, `on*` handlers, other attributes. null/false are skipped.
 * @param {...(Node|string|null|undefined|false|Array<any>)} children
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
  return build(document.createElement(tag), props, children);
}

/** Same as `h`, for SVG elements. */
export function s(tag, props = {}, ...children) {
  return build(document.createElementNS(SVG_NS, tag), props, children);
}

function build(el, props, children) {
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.setAttribute('class', value);
    else if (key === 'data') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'indeterminate') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(3)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

/** Set an attribute only when it changed. */
export function attr(el, name, value) {
  const text = String(value);
  if (el.getAttribute(name) !== text) el.setAttribute(name, text);
}

/** Set text only when it changed. */
export function setText(el, value) {
  const text = String(value);
  if (el.textContent !== text) el.textContent = text;
}

/** Fill a select with options. Keeps the DOM as it is when the options are the same. */
export function setOptions(select, options, value) {
  const signature = JSON.stringify(options);
  if (select.dataset.options !== signature) {
    select.dataset.options = signature;
    const nodes = [];
    for (const option of options) {
      if (option.group) {
        nodes.push(h('optgroup', { label: option.group },
          option.options.map((o) => h('option', { value: o.value, text: o.label }))));
      } else nodes.push(h('option', { value: option.value, text: option.label, disabled: option.disabled }));
    }
    select.replaceChildren(...nodes);
  }
  if (value !== undefined && select.value !== String(value)) select.value = String(value);
}

/** The name of the command key here. With R it loads Curve again, in a browser and in its own window. */
export const COMMAND = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? 'Cmd' : 'Ctrl';

/** In Safari's engine, Escape in a search field only clears it, even when it is empty. In an empty one it closes the dialog here. */
export function escapeCloses(search, dialog) {
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || search.value) return;
    event.preventDefault();
    dialog.close();
  });
}

/** Copies from a field that is on the page. This also works in a frame where the Clipboard API is blocked. */
export function copyField(field) {
  field.focus({ preventScroll: true });
  field.select();
  try { return document.execCommand('copy'); } catch { return false; }
}

/** Copies all text of a field, in either way that works here. @returns {Promise<boolean>} */
export async function copyText(field) {
  return copyField(field) || await navigator.clipboard?.writeText(field.value).then(() => true, () => false) || false;
}

let nextId = 0;
/** A unique id for connecting labels to controls. */
export const uid = (prefix = 'c') => `${prefix}-${++nextId}`;

/**
 * Open a menu next to a button. Arrow keys move, Escape closes.
 * @param {HTMLElement} button
 * @param {Array<{label:string, run?:Function, disabled?:boolean, checked?:boolean}|null>} items null draws a divider
 */
export function openMenu(button, items) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const item of items) {
    if (!item) { menu.append(h('div', { class: 'menu-line', role: 'separator' })); continue; }
    menu.append(h('button', {
      type: 'button', class: 'menu-item', disabled: item.disabled,
      role: item.checked === undefined ? 'menuitem' : 'menuitemradio',
      'aria-checked': item.checked === undefined ? null : String(item.checked),
      // From the keyboard, the focus goes back to where it was. A dialog opened by `run` takes it from there.
      onclick: (event) => { closeMenu(); if (event.detail === 0) button.focus(); item.run?.(); },
    }, item.label));
  }
  document.body.append(menu);
  button.setAttribute('aria-expanded', 'true');
  const box = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  menu.style.left = `${Math.max(4, Math.min(box.left, innerWidth - width - 4))}px`;
  const below = box.bottom + 2;
  menu.style.top = `${below + height > innerHeight ? Math.max(4, box.top - height - 2) : below}px`;
  const onKey = (event) => {
    // After a mouse click, Safari's engine does not count the focus as visible when the arrow keys move it.
    menu.classList.add('by-keys');
    const list = [...menu.querySelectorAll('button:not(:disabled)')];
    const at = list.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(); button.focus(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); list[(at + 1) % list.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }
    else if (event.key === 'Home') { event.preventDefault(); list[0]?.focus(); }
    else if (event.key === 'End') { event.preventDefault(); list.at(-1)?.focus(); }
    else if (event.key === 'Tab') closeMenu();
    event.stopPropagation();
  };
  const onDown = (event) => { if (!menu.contains(event.target) && !button.contains(event.target)) closeMenu(); };
  const onScroll = (event) => { if (!menu.contains(event.target)) closeMenu(); };
  menu.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('scroll', onScroll, true);
  openMenu.close = () => {
    menu.remove();
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('scroll', onScroll, true);
    openMenu.close = null;
    openMenu.owner = null;
  };
  openMenu.owner = button;
  menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}

/** Close the open menu, if there is one. */
export function closeMenu() { openMenu.close?.(); }

/** Open the menu, or close it when this button already has it open. */
export function toggleMenu(button, items) {
  if (openMenu.owner === button) closeMenu();
  else openMenu(button, items());
}

/**
 * Show a dialog and wait for it to close.
 * @param {{title:string, body:Array<any>, buttons:Array<{label:string, value:any, main?:boolean, disabled?:boolean}>, wide?:boolean}} options
 * @returns {Promise<any>} the value of the button pressed, or null when closed another way
 */
export function showDialog({ title, body, buttons, wide = false }) {
  return new Promise((resolve) => {
    let result = null;
    const id = uid('dialog');
    const dialog = h('dialog', { class: wide ? 'dialog wide' : 'dialog', 'aria-labelledby': id },
      h('h2', { id, text: title }),
      h('div', { class: 'dialog-body' }, body),
      h('div', { class: 'dialog-buttons' }, buttons.map((b) => h('button', {
        type: 'button', class: b.main ? 'main' : null, disabled: b.disabled,
        onclick: () => { result = typeof b.value === 'function' ? b.value() : b.value; dialog.close(); },
      }, b.label))));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    dialog.showModal();
    // The first button gets the focus, which can scroll a long dialog down past its title.
    dialog.scrollTop = 0;
  });
}

/**
 * Ask for a line of text. Returns null when cancelled.
 * @param {{value?:string, accept?:string, more?:Array<any>, typing?:boolean}} [options] accept: the button; more: shown below the field;
 *   typing: the value is what was typed so far, so the next key is added to it
 */
export async function askText(title, label, { value = '', accept = 'Save', more = [], typing = false } = {}) {
  const id = uid('ask');
  const input = h('input', { id, type: 'text', value, maxlength: 80, autocomplete: 'off' });
  let accepted = false;
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !input.value.trim()) return;
    // Otherwise the same key press also presses the button that gets the focus back.
    event.preventDefault();
    accepted = true;
    input.closest('dialog').close();
  });
  const promise = showDialog({
    title,
    body: [h('label', { for: id, text: label }), input, more],
    buttons: [{ label: 'Cancel', value: null }, { label: accept, value: () => input.value, main: true }],
  });
  if (typing) input.setSelectionRange(value.length, value.length); else input.select();
  const answer = await promise;
  const text = (accepted ? input.value : answer || '').trim();
  return text || null;
}
