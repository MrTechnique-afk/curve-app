import assert from 'node:assert/strict';
import test from 'node:test';
import { validate, valueAt, valueBefore } from '../engine/curve.mjs';
import { followNotes } from '../engine/follow.mjs';
import { createLink } from '../live/link.mjs';
import { clipNotes } from '../live/notes.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { noteName } from '../web/follow-notes.mjs';

const note = (t, more = {}) => ({ t, pitch: 36, velocity: 100, length: 0.25, ...more });
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.003, `${a} is not ${b}`);
const base = { shape: 'dip', clipBeats: 4, lengthBeats: 8, beats: 1 };

test('a dip starts exactly on each note, recovers, and repeats with the clip', () => {
  const points = followNotes([note(0), note(2.5)], base);
  assert.deepEqual(validate(points, 8), []);
  for (const t of [0, 2.5, 4, 6.5]) {
    near(valueAt(points, t), 0);
    near(valueAt(points, t + 0.5), 0.5);
    near(valueAt(points, t + 1), 1);
  }
  near(valueBefore(points, 2.5), 1);
});

test('a note during the recovery starts it again, also across the end of the clip', () => {
  const points = followNotes([note(3.5), note(3.75)], base);
  near(valueBefore(points, 3.75), 0.25);
  near(valueAt(points, 3.75), 0);
  // The note at 3.75 of the round before is still recovering at the start.
  near(valueAt(points, 0), 0.25);
  near(valueAt(points, 0.75), 1);
  near(valueAt(points, 4), 0.25);
});

test('bends, strength and the upward shape', () => {
  const notes = [note(0), note(2, { velocity: 50 })];
  const slow = followNotes(notes, { ...base, bend: -0.5, byVelocity: true });
  near(valueAt(slow, 2), 0.5);
  assert.ok(valueAt(slow, 0.5) < 0.4);
  const up = followNotes(notes, { ...base, shape: 'hit', bend: -0.5, byVelocity: true });
  for (let t = 0; t < 8; t += 0.1) near(valueAt(up, t), 1 - valueAt(slow, t));
});

test('levels follow pitch or velocity and hold until the next note', () => {
  const notes = [note(1, { pitch: 40, velocity: 20 }), note(1, { pitch: 52, velocity: 10 }), note(2, { pitch: 46, velocity: 120 }), note(3, { pitch: 40, velocity: 70 })];
  const points = followNotes(notes, { ...base, shape: 'pitch' });
  assert.deepEqual(validate(points, 8), []);
  assert.deepEqual([0, 1.5, 2.5, 3.5, 4.5, 5.5].map((t) => valueAt(points, t)), [0, 1, 0.5, 0, 0, 1]);
  assert.deepEqual([1.5, 2.5, 3.5].map((t) => valueAt(followNotes(notes, { ...base, shape: 'velocity' }), t)), [0, 1, 0.5]);
});

test('without notes there is no line, and a clip longer than the lane is cut', () => {
  assert.equal(followNotes([], base), null);
  assert.equal(followNotes([note(5)], base), null);
  assert.deepEqual(validate(followNotes([note(0), note(9)], { ...base, clipBeats: 16 }), 8), []);
});

test('only the notes in the loop are used, and their times count from its start', async () => {
  const at = (time) => ({ time, pitch: 60, velocity: 100, length: 0.25 });
  const run = async () => ({ result: { notes: [at(-0.5), at(2), at(2 + 2 / 3), at(5.9), at(6)] } });
  const { notes, lengthBeats } = await clipNotes('t0/s0', { run, clip: { kind: 'midi', startBeat: 2, lengthBeats: 4 } });
  assert.equal(lengthBeats, 4);
  assert.deepEqual(notes.map(({ t }) => t), [0, 0.666667, 3.9]);
  assert.deepEqual(notes[0], { t: 0, pitch: 60, velocity: 100, length: 0.25 });
});

test('notes are read from a clip in Live, and an audio clip says why not', async () => {
  const sim = createSimLive();
  const link = createLink((tool, args) => sim.call(tool, args));
  const clips = await link.midiClips();
  assert.ok(clips.some((clip) => clip.path === 't0/s0') && clips.every((clip) => clip.midi));
  const { lengthBeats, notes } = await link.clipNotes('t0/s0');
  assert.equal(lengthBeats, 16);
  assert.deepEqual(notes.filter(({ pitch }) => pitch === 36).map(({ t }) => t), Array.from({ length: 16 }, (_, i) => i));
  await assert.rejects(link.clipNotes('t3/s1'), /only MIDI clips have notes/);
});

test('notes have the names that Live gives them', () => {
  assert.deepEqual([36, 60, 61, 0].map(noteName), ['C1', 'C3', 'C#3', 'C-2']);
});
