/** The dialog for making a lane follow a sound: an audio clip in the Session, an audio track in the Arrangement, or a file. */
import { hear, readSound, soundFrom } from '../engine/audio.mjs';
import { toPath } from '../engine/curve.mjs';
import { SOUND_SHAPES, followSound, isHits, soundOutline, soundStretches } from '../engine/follow-sound.mjs';
import { MAX_POINTS } from '../engine/lanes.mjs';
import { clipList, clipName } from './clips.mjs';
import { attr, h, s, setText, uid } from './dom.mjs';
import { barLength, count, rangeText } from './format.mjs';

const PREVIEW = { width: 600, height: 130 };
const MOST_NUMBERS = 12;
const LENGTHS = [[0.25, '1/16'], [0.5, '1/8'], [0.75, '3/16'], [1, '1/4'], [1.5, '3/8'], [2, '1/2'], [4, '1/1']];
const FALLS = [[0, 'At once'], [0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, '1/1']];
const CURVES = [[-0.4, 'Slow at first'], [0, 'Straight'], [0.4, 'Fast at first']];
const RANGES = [[18, 'Only loud parts'], [36, 'Normal'], [54, 'Quiet parts too']];
/** Any rate will do for measuring. The browser converts the file to this one. */
const RATE = 44100;

/**
 * @param {ArrayBuffer} buffer
 * @returns {Promise<import('../engine/audio.mjs').Sound>}
 */
async function decode(buffer) {
  const plain = readSound(buffer);
  if (plain) return plain;
  try {
    const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(buffer);
    return soundFrom({ sampleRate: decoded.sampleRate, channels: Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)) });
  } catch {
    throw new Error('Curve cannot read this sound file. WAV, AIFF, MP3 and FLAC work.');
  }
}

/**
 * @param {{link:object, lane:object, session:object, range:{start:number, end:number}|null, draw:(points:object[], ranges:{start:number, end:number}[]|null) => object}} options
 *   range: the chosen bars; draw: puts a line from 0 to 1 into the lane, in some bars or in all of them
 * @returns {Promise<{lane:object, from:string}|null>} the changed lane, or null when cancelled
 */
export function chooseSound({ link, lane, session, range: bars, draw: drawInto }) {
  const { lengthBeats, destination, tempo, meter } = session;
  const name = lane.target.paramName;
  const isArranged = destination.kind === 'arrangement';
  return new Promise((resolve) => {
    let result = null;
    let closed = false;
    let sources = [];
    /** The sound that is open: what was measured, and its name. */
    let open = null;
    let request = 0;
    let next = null;

    const titleId = uid('follow');
    const select = (label, options, value) => {
      const input = h('select', { onchange: () => draw() }, options.map(([v, text]) => h('option', { value: String(v), text })));
      input.value = String(value);
      return { input, row: h('label', { class: 'follow-field' }, label, input) };
    };
    const checkbox = (label) => {
      const input = h('input', { type: 'checkbox', onchange: () => draw() });
      return { input, row: h('label', { class: 'picker-row' }, input, label) };
    };
    const shape = select('Shape', SOUND_SHAPES.map(({ id, label }) => [id, label]), 'loud');
    const fall = select('Time to fall', FALLS, 0.5);
    const range = select('Listen to', RANGES, 36);
    const opposite = checkbox('Opposite: down where the sound goes up');
    const lowOnly = checkbox('Only kicks and other low hits');
    const beats = select('Time to recover', LENGTHS, 1);
    const curve = select('Curve', CURVES, -0.4);
    const softer = checkbox('Softer hits move it less');
    const where = select('Change', [['sound', 'Only where the sound plays'], ['all', bars ? 'All chosen bars' : 'The whole line']], 'sound');
    const [line, old, grid, wave] = ['new-line', 'old-line', 'bar-lines', 'wave'].map((kind) => s('path', { class: kind }));
    const preview = s('svg', { class: 'follow-preview', viewBox: `0 -2 ${PREVIEW.width} ${PREVIEW.height + 4}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, wave, grid, old, line);

    const numbers = h('div', { class: 'follow-bars', 'aria-hidden': 'true' });
    const note = h('p', { class: 'soft-text' });
    const state = h('p', { class: 'picker-state', role: 'status' });
    const list = h('div', { class: 'picker-list' });
    const settings = h('div', { class: 'follow-settings' }, h('div', {}, numbers, preview), note, where.row, shape.row, fall.row, range.row, opposite.row, beats.row, curve.row, lowOnly.row, softer.row);
    const back = h('button', { type: 'button', onclick: () => showSources() }, 'Back to the list');
    const picked = h('input', { type: 'file', accept: 'audio/*,.wav,.aif,.aiff,.mp3,.flac,.m4a', hidden: true, onchange: () => { if (picked.files[0]) openFile(picked.files[0]); } });
    const fromFile = h('button', { type: 'button', onclick: () => { picked.value = ''; picked.click(); } }, 'Choose a file…');
    const accept = h('button', { type: 'button', class: 'main', onclick: () => { result = { lane: next, from: open.name }; dialog.close(); } }, 'Use this line');
    const dialog = h('dialog', { class: 'dialog picker follow', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: `Make ${name} follow a sound` }), state, list, settings, picked,
      h('div', { class: 'dialog-buttons' }, back, fromFile, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), accept));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => { closed = true; dialog.remove(); resolve(result); });

    function showParts() {
      for (const part of [settings, back, accept]) part.hidden = !open;
      for (const part of [list, fromFile]) part.hidden = Boolean(open);
    }

    function showSources() {
      open = null;
      request += 1;
      showParts();
      if (isArranged) {
        setText(state, sources.length ? 'Choose the audio track to follow in this part of the Arrangement. Curve only reads it.' : 'No audio track has a clip in this part of the Arrangement. You can choose a file instead.');
        list.replaceChildren(h('div', { class: 'picker-rows' }, sources.map((track) => h('button', { type: 'button', class: 'picker-row', onclick: () => openTrack(track) },
          track.name, h('span', { class: 'count', text: count(track.clips, 'clip') })))));
      } else {
        setText(state, sources.length ? 'Choose the audio clip to follow. It can be on any track. Curve only reads it.' : 'This Live Set has no audio clips in the Session. You can choose a file instead.');
        list.replaceChildren(...clipList(sources, openClip));
      }
    }

    /** Runs the steps of opening a sound. Only the last sound that was asked for is shown. */
    async function opening(title, run) {
      request += 1;
      const mine = request;
      const isCurrent = () => !closed && mine === request;
      setText(state, `Listening to ${title}…`);
      try {
        const { pieces, lengthBeats: soundBeats, files } = await run();
        const sounds = new Map();
        for (const id of new Set(pieces.map((piece) => piece.sound))) {
          if (!isCurrent()) return;
          sounds.set(id, await decode(files ? await files.arrayBuffer() : await link.soundFile(id)));
        }
        // Lets the text above appear before the measuring, which can take a second.
        await new Promise((done) => { setTimeout(done, 20); });
        if (!isCurrent()) return;
        const heard = hear(pieces, (id) => sounds.get(id), soundBeats);
        // A short clip in the Session starts again and again.
        const repeats = Array.from({ length: Math.ceil(lengthBeats / soundBeats - 1e-6) }, (_, i) => i * soundBeats);
        const stretches = repeats.flatMap((at) => soundStretches(heard, barLength(meter)).map(({ start, end }) => ({ start: at + start, end: Math.min(lengthBeats, at + end) }))).filter(({ start, end }) => end > start);
        open = { name: title, heard, stretches, soundBeats };
        showParts();
        draw();
      } catch (error) {
        if (isCurrent()) setText(state, error.message);
      }
    }

    const openClip = (clip) => opening(clipName(clip), () => link.clipSound(clip.path));
    const openTrack = (track) => opening(track.name, () => link.arrangedSound(track.path, { startBeat: destination.startBeat, lengthBeats }));
    /** A file starts at the first bar and plays at the tempo of the Set. */
    const openFile = (file) => opening(file.name, async () => (
      { files: file, lengthBeats, pieces: [{ sound: 'file', knots: [{ t: 0, s: 0 }, { t: lengthBeats, s: (lengthBeats * 60) / tempo }] }] }));

    function draw() {
      const byHits = isHits(shape.input.value);
      for (const { row } of [fall, opposite]) row.hidden = byHits;
      range.row.hidden = byHits || shape.input.value === 'bright';
      for (const { row } of [beats, curve, lowOnly, softer]) row.hidden = !byHits;
      let points = followSound(open.heard, {
        shape: shape.input.value, lengthBeats, smooth: Number(fall.input.value), range: Number(range.input.value), opposite: opposite.input.checked,
        lowOnly: lowOnly.input.checked, beats: Number(beats.input.value), bend: Number(curve.input.value), byStrength: softer.input.checked,
      });
      const hits = open.heard.hits.filter((hit) => hit.low || !lowOnly.input.checked).length;
      setText(state, points ? `${open.name}${byHits ? `: ${count(hits, 'hit')} found.` : ''}` : byHits ? `${open.name} has no clear hits. Follow how loud it is instead.` : `${open.name} is silent here.`);
      if (points?.length > MAX_POINTS) {
        setText(state, `This line needs ${points.length} points, and a lane can have ${MAX_POINTS}. ${lowOnly.input.checked ? 'Make the lanes shorter' : 'Follow only the low hits, or make the lanes shorter'}.`);
        points = null;
      }
      const ranges = rangesToChange();
      // Nothing to choose when the sound plays all the time.
      where.row.hidden = JSON.stringify(rangesToChange('sound')) === JSON.stringify(rangesToChange('all'));
      next = points && (ranges === null || ranges.length) ? drawInto(points, ranges) : null;
      showPreview(ranges);
      setText(note, next ? `Grey: the sound. Dashed: the line that ${name} has now. ${changeText(ranges)}` : points ? 'The sound is silent in the bars you chose.' : '');
      accept.disabled = !next || next === lane;
    }

    /** Draws the bars that change, with one bar around them, so that single words and hits can be seen. */
    function showPreview(ranges) {
      const bar = barLength(meter);
      const around = ranges?.length ? ranges : [{ start: 0, end: lengthBeats }];
      const from = Math.max(0, (Math.floor(around[0].start / bar) - 1) * bar);
      const to = Math.min(lengthBeats, (Math.ceil(around.at(-1).end / bar) + 1) * bar);
      const { width, height } = PREVIEW;
      // Everything is drawn in full, and the picture shows a part of it.
      const box = { width: (width * lengthBeats) / (to - from), height, lengthBeats };
      const xOf = (beat) => (beat / lengthBeats) * box.width;
      attr(preview, 'viewBox', `${xOf(from).toFixed(2)} -2 ${width} ${height + 4}`);
      const columns = Math.ceil((width * open.soundBeats) / (to - from));
      const outline = soundOutline(open.heard, columns);
      const tops = Array.from({ length: width + 1 }, (_, x) => {
        const beat = Math.min(lengthBeats - 1e-6, from + (x * (to - from)) / width);
        const level = outline[Math.min(columns - 1, Math.floor(((beat % open.soundBeats) / open.soundBeats) * columns))];
        return `L${(xOf(from) + x).toFixed(1)} ${(height * (1 - level)).toFixed(1)}`;
      });
      attr(wave, 'd', `M${xOf(from).toFixed(1)} ${height}${tops.join('')}V${height}Z`);
      const starts = Array.from({ length: Math.ceil((to - from) / bar - 1e-6) }, (_, i) => from + i * bar);
      attr(grid, 'd', starts.slice(1).map((beat) => `M${xOf(beat).toFixed(1)} 0V${height}`).join(''));
      const every = Math.ceil(starts.length / MOST_NUMBERS);
      numbers.replaceChildren(...starts.filter((_, i) => i % every === 0).map((beat) => {
        const number = h('span', { text: String(Math.round(beat / bar) + 1) });
        number.style.left = `${((beat - from) / (to - from)) * 100}%`;
        return number;
      }));
      attr(old, 'd', toPath(lane.points, box));
      attr(line, 'd', next ? toPath(next.points, box) : '');
    }

    /** The bars that get the new line, or null for the whole lane. */
    function rangesToChange(choice = where.input.value) {
      const [start, end] = [bars?.start ?? 0, bars?.end ?? lengthBeats];
      if (choice === 'all') return bars ? [bars] : null;
      const inside = open.stretches.map((part) => ({ start: Math.max(start, part.start), end: Math.min(end, part.end) })).filter((part) => part.end - part.start > 0.01);
      const isAll = !bars && inside.length === 1 && inside[0].start < 0.01 && inside[0].end > lengthBeats - 0.01;
      return isAll ? null : inside;
    }

    function changeText(ranges) {
      if (!ranges) return 'The whole line is replaced. To keep some of it, cancel and drag along the bar numbers first.';
      if (ranges.length > 3) return `It changes in ${ranges.length} places. The rest stays.`;
      const texts = ranges.map(({ start, end }) => rangeText(start, end, meter).toLowerCase());
      return `It changes ${texts.map((text) => (text.startsWith('from') ? text : `in ${text}`)).join(' and ')}. The rest stays.`;
    }

    async function start() {
      setText(state, 'Looking for audio…');
      showParts();
      try {
        sources = isArranged ? await link.audioTracks({ startBeat: destination.startBeat, lengthBeats }) : await link.audioClips();
        if (!closed && !open) showSources();
      } catch (error) {
        if (!closed && !open) setText(state, `${error.message} You can still choose a file.`);
      }
    }

    document.body.append(dialog);
    dialog.showModal();
    start();
  });
}
