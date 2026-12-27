import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory } from '../engine/history.mjs';

const s = (n) => Object.freeze({ n });

test('undo and redo', () => {
  const h = createHistory(s(0));
  assert.deepEqual([h.canUndo, h.canRedo, h.current.n], [false, false, 0]);
  h.push(s(1), { label: 'Reroll', seed: 5 });
  h.push(s(2));
  assert.equal(h.undo().n, 1);
  assert.equal(h.undo().n, 0);
  assert.equal(h.undo().n, 0);
  assert.equal(h.redo().n, 1);
  assert.deepEqual([h.canUndo, h.canRedo], [true, true]);
  assert.deepEqual([h.redo().n, h.redo().n, h.canRedo], [2, 2, false]);
});

test('a result left behind by undo is still listed and can be restored', () => {
  const h = createHistory(s(0));
  h.push(s(1), { label: 'Reroll', seed: 5 });
  h.undo();
  h.push(s(2), { label: 'Reroll', seed: 6 });
  assert.equal(h.canRedo, false);
  assert.deepEqual(h.entries.map((e) => e.session.n), [2, 1, 0]);
  const lost = h.entries.find((e) => e.seed === 5);
  assert.equal(lost.label, 'Reroll');
  assert.equal(h.restore(lost.id).n, 1);
  assert.equal(h.currentId, lost.id);
  assert.equal(h.entries.length, 3);
  assert.equal(h.undo().n, 2);
  assert.equal(h.restore(999).n, 2);
});

test('keeps 100 results and ignores a push of the current session', () => {
  const h = createHistory(s(0));
  for (let i = 1; i <= 250; i++) h.push(s(i), { seed: i });
  h.push(h.current);
  assert.equal(h.entries.length, 100);
  assert.equal(h.entries[0].seed, 250);
  let undos = 0;
  while (h.canUndo) { h.undo(); undos++; }
  assert.equal(undos, 99);
  assert.equal(h.current.n, 151);
});
