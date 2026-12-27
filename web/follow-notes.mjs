/** The dialog for making a lane follow the notes of a clip. */
import { toPath } from '../engine/curve.mjs';
import { FOLLOW_SHAPES, followNotes } from '../engine/follow.mjs';
import { clipList, clipName } from './clips.mjs';
import { attr, h, s, setText, uid } from './dom.mjs';
import { count } from './format.mjs';

const PREVIEW = { width: 440, height: 60 };
const LENGTHS = [[0.25, '1/16'], [0.5, '1/8'], [0.75, '3/16'], [1, '1/4'], [1.5, '3/8'], [2, '1/2'], [4, '1/1']];
const CURVES = [[-0.4, 'Slow at first'], [0, 'Straight'], [0.4, 'Fast at first']];
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** As Live names notes: 60 is C3. */
export const noteName = (pitch) => `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 2}`;

/**
 * @param {{link:object, name:string, lengthBeats:number}} options name: the lane's parameter
 * @returns {Promise<{points:object[], from:string}|null>} a line from 0 to 1, or null when cancelled
 */
export function chooseNotes({ link, name, lengthBeats }) {
  return new Promise((resolve) => {
    let result = null;
    let closed = false;
    let clips = [];
    /** The clip that is open, with its notes. */
    let open = null;
    let request = 0;
    let points = null;
    const pitches = new Set();

    const titleId = uid('follow');
    const select = (label, options, value) => {
      const input = h('select', { onchange: () => draw() }, options.map(([v, text]) => h('option', { value: String(v), text })));
      input.value = String(value);
      return { input, row: h('label', { class: 'follow-field' }, label, input) };
    };
    const shape = select('Shape', FOLLOW_SHAPES.map(({ id, label }) => [id, label]), 'dip');
    const beats = select('Time to recover', LENGTHS, 1);
    const curve = select('Curve', CURVES, -0.4);
    const softer = h('input', { type: 'checkbox', onchange: () => draw() });
    const softerRow = h('label', { class: 'picker-row' }, softer, 'Softer notes move it less');
    const line = s('path', {});
    const preview = s('svg', { class: 'follow-preview', viewBox: `0 -2 ${PREVIEW.width} ${PREVIEW.height + 4}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, line);

    const state = h('p', { class: 'picker-state', role: 'status' });
    const list = h('div', { class: 'picker-list' });
    const settings = h('div', { class: 'follow-settings' }, preview, shape.row, beats.row, curve.row, softerRow);
    const back = h('button', { type: 'button', onclick: () => showClips() }, 'Back to clips');
    const accept = h('button', { type: 'button', class: 'main', onclick: () => { result = { points, from: clipName(open.clip) }; dialog.close(); } }, 'Use this line');
    const dialog = h('dialog', { class: 'dialog picker follow', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: `Make ${name} follow notes` }), state, list, settings,
      h('div', { class: 'dialog-buttons' }, back, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), accept));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => { closed = true; dialog.remove(); resolve(result); });

    function showParts() {
      for (const part of [settings, back, accept]) part.hidden = !open;
    }

    function showClips() {
      open = null;
      request += 1;
      showParts();
      setText(state, clips.length ? 'Choose the clip with the notes. It can be on any track. Curve only reads it.' : 'This Live Set has no MIDI clips in the Session.');
      list.replaceChildren(...clipList(clips, openClip));
    }

    async function openClip(clip) {
      request += 1;
      const mine = request;
      setText(state, `Reading ${clipName(clip)}…`);
      try {
        const found = await link.clipNotes(clip.path);
        if (closed || mine !== request) return;
        if (!found.notes.length) { setText(state, `${clipName(clip)} has no notes that play.`); return; }
        open = { clip, ...found };
        showNotes();
      } catch (error) {
        if (!closed && mine === request) setText(state, error.message);
      }
    }

    function showNotes() {
      const uses = new Map();
      for (const { pitch } of open.notes) uses.set(pitch, (uses.get(pitch) ?? 0) + 1);
      const found = [...uses].sort(([a], [b]) => a - b);
      pitches.clear();
      // In a drum clip the lowest note is most often the kick.
      pitches.add(found[0][0]);
      list.replaceChildren(h('div', { class: 'picker-rows' }, found.map(([pitch, times]) => {
        const box = h('input', { type: 'checkbox', checked: pitches.has(pitch), onchange: () => {
          if (box.checked) pitches.add(pitch); else pitches.delete(pitch);
          draw();
        } });
        return h('label', { class: 'picker-row' }, box, noteName(pitch), h('span', { class: 'count', text: count(times, 'note') }));
      })));
      showParts();
      draw();
    }

    function draw() {
      const moves = ['dip', 'hit'].includes(shape.input.value);
      for (const row of [beats.row, curve.row, softerRow]) row.hidden = !moves;
      points = followNotes(open.notes.filter((note) => pitches.has(note.pitch)), {
        shape: shape.input.value, clipBeats: open.lengthBeats, lengthBeats,
        beats: Number(beats.input.value), bend: Number(curve.input.value), byVelocity: softer.checked,
      });
      setText(state, points ? `${clipName(open.clip)}: choose the notes to follow.` : 'Choose at least one note.');
      attr(line, 'd', points ? toPath(points, { ...PREVIEW, lengthBeats }) : '');
      accept.disabled = !points;
    }

    async function start() {
      setText(state, 'Looking for MIDI clips…');
      showParts();
      try {
        clips = await link.midiClips();
        if (!closed) showClips();
      } catch (error) {
        if (!closed) setText(state, error.message);
      }
    }

    document.body.append(dialog);
    dialog.showModal();
    start();
  });
}
