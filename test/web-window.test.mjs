/** What the page needs in Curve's own window on a Mac, which has Safari's engine. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { escapeCloses } from '../web/dom.mjs';
import { createStore } from '../web/transport.mjs';

const WEB = new URL('../web/', import.meta.url);

test('no text asks for something that only a browser has', () => {
  for (const file of readdirSync(WEB).filter((name) => name.endsWith('.mjs'))) {
    const text = readFileSync(new URL(file, WEB), 'utf8').replace(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '');
    // MIDI permission is only asked for in browsers that have MIDI.
    const found = [...text.matchAll(/[^'`]*(?:[Rr]eload(?:ing)? (?:the|this) page|[Tt]his browser)[^'`]*/g)].map(([match]) => match).filter((match) => !match.includes('allow MIDI devices'));
    assert.deepEqual(found, [], file);
  }
});

test('Escape in a search field closes its dialog only when the field is empty', () => {
  const search = Object.assign(new EventTarget(), { value: 'bass' });
  let closed = 0;
  escapeCloses(search, { close: () => { closed += 1; } });
  const press = (key) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
    search.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.deepEqual([press('Escape'), closed], [false, 0]);
  search.value = '';
  assert.deepEqual([press('a'), closed], [false, 0]);
  assert.deepEqual([press('Escape'), closed], [true, 1]);
});

test('changes are saved at once when the window is hidden', async (t) => {
  const kept = new Map();
  const page = Object.assign(new EventTarget(), { hidden: false });
  const before = ['document', 'localStorage'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => before.forEach(([name, old]) => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name])));
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: { setItem: (key, value) => kept.set(key, value) }, configurable: true });
  const store = createStore({ initial: {}, remote: false });
  store.set({ ui: 1 });
  page.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  assert.equal(kept.size, 0);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  await store.flush();
  assert.deepEqual([...kept.values()].map(JSON.parse), [{ ui: 1 }]);
});
