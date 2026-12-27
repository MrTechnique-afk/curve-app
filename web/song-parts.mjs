/** The dialog for making lanes go along with the parts of a song, such as a build and a drop. */
import { toPath } from '../engine/curve.mjs';
import { isAsGenerated } from '../engine/lanes.mjs';
import { MAX_BEATS, resize } from '../engine/session.mjs';
import { PARTS, ROLES, partsFromLocators, roleOf, songLine, suggestParts } from '../engine/song.mjs';
import { isAlike, levelsOf, newStart, rememberLines, rememberedParts, rememberParts, resizeLevels, spliceLevels, startOf } from '../engine/song-memory.mjs';
import { attr, h, s, setText, uid } from './dom.mjs';
import { followSong, restoreLocked, songBase } from './edits.mjs';
import { barLength, count, nameOf, placeOf } from './format.mjs';

const PREVIEW = { width: 200, height: 28 };
const MOST_PARTS = 24;
const SMALL = 1e-6;
/** What often comes after a part. */
const AFTER = { intro: 'verse', verse: 'build', build: 'drop', drop: 'break', break: 'build', outro: 'outro' };

/** Bars as text, without needless decimals. */
const bars = (beats, bar) => String(Math.round((beats / bar) * 100) / 100);

/**
 * Gives the last part the beats that the others leave.
 * @param {{type:string, beats:number}[]} parts
 * @param {number} lengthBeats
 * @returns {{type:string, beats:number}[]|null} null when nothing is left for the last part
 */
export function fillLast(parts, lengthBeats) {
  const rest = lengthBeats - parts.slice(0, -1).reduce((sum, part) => sum + part.beats, 0);
  if (rest <= SMALL || parts.some((part) => !(part.beats > 0))) return null;
  return parts.map((part, i) => (i === parts.length - 1 ? { ...part, beats: rest } : part));
}

/**
 * The length of all parts together.
 * @param {{type:string, beats:number}[]} parts
 * @returns {number|null} null when a length is wrong, or when they are too long for lanes
 */
export function songLength(parts) {
  const total = parts.reduce((sum, part) => sum + part.beats, 0);
  return parts.every((part) => part.beats > 0) && total <= MAX_BEATS ? total : null;
}

/**
 * With chosen bars, the parts divide those bars. Otherwise they set how long the lanes are.
 * @param {{link:object, session:object, lanes:object[], range:{start:number, end:number}|null, seed:() => number, note?:string}} options
 *   lanes: the ones that may change; seed: gives a new random number; note: why other lanes are missing
 * @returns {Promise<{session:object, changed:number, seed:number}|null>} the session with the changed lanes; null when cancelled
 */
export function chooseSongParts({ link, session, lanes, range, seed: newSeed, note = '' }) {
  const { start, end } = range ?? { start: 0, end: session.lengthBeats };
  const lengthBeats = end - start;
  const bar = barLength(session.meter);
  const { destination } = session;
  const before = rememberedParts(session.song, start, end);
  return new Promise((resolve) => {
    let result = null;
    let closed = false;
    let seed = session.song?.seed ?? newSeed();
    let parts = before.length ? before : suggestParts(lengthBeats, bar);
    /** The parts with their final lengths; null while the lengths are wrong. */
    let filled = null;
    /** Someone who has changed the parts does not get them replaced by the locators. */
    let touched = before.length > 0;
    let fromLive = [];
    /** The lanes in the length that the parts have together. */
    let base = session;
    // Song parts used again start from the lines before the last time, or they would change the lines more and more.
    const earlier = new Map(lanes.map((lane) => [lane.id, startOf(session.song, lane, bar, isAsGenerated(lane, session))]));
    const original = { ...session, lanes: lanes.map((lane) => ({ ...lane, points: earlier.get(lane.id).start.points })) };
    /** The same in the length of `base`. */
    let starts = earlier;
    const chosen = new Map(session.song?.roles);
    const suggested = new Map(lanes.map((lane) => [lane.id, roleOf(lane.target)]));
    const roles = new Map(lanes.map((lane) => [lane.id, chosen.get(lane.id) ?? suggested.get(lane.id)]));

    const titleId = uid('song');
    const state = h('p', { class: 'picker-state', role: 'status' });
    const partList = h('div', { class: 'song-parts' });
    const add = h('button', { type: 'button', onclick: () => addPart(parts.length - 1) }, 'Add a part');
    const locators = h('button', { type: 'button', hidden: true, onclick: () => { parts = fromLive; touched = true; showParts(); } }, 'Use the locators in Live');
    const how = h('select', { onchange: () => draw() },
      h('option', { value: 'new', text: 'Draw new lines' }), h('option', { value: 'keep', text: 'Keep the lines, and change how high they go' }));
    // A line that was drawn, recorded, loaded or edited is not replaced unless the person asks for it.
    how.value = session.song?.keep || lanes.some((lane) => (lane.recipe.method === 'drawn' || !isAsGenerated(lane, session)) && earlier.get(lane.id).edited) ? 'keep' : 'new';
    const every = h('select', { onchange: () => {
      for (const { lane, role } of rows) { roles.set(lane.id, every.value === 'suggested' ? suggested.get(lane.id) : every.value); role.value = roles.get(lane.id); }
      draw();
    } }, h('option', { value: '', text: 'Different for each lane', disabled: true }), h('option', { value: 'suggested', text: 'As Curve suggests' }), ROLES.map(({ id, label }) => h('option', { value: id, text: label })));
    const again = h('button', { type: 'button', title: 'The builds rise in another way', onclick: () => { seed = newSeed(); draw(); } }, 'Other builds');
    const rows = lanes.map(laneRow);
    const list = h('div', { class: 'picker-list song-lanes' }, rows.map((row) => row.element));
    const accept = h('button', { type: 'button', class: 'main', onclick: use });
    const dialog = h('dialog', { class: 'dialog picker song', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: 'Song parts' }),
      partList, h('div', { class: 'song-tools' }, add, locators), state,
      h('div', { class: 'song-tools' }, h('label', { class: 'follow-field' }, 'Lines', how), again, lanes.length > 1 ? h('label', { class: 'follow-field' }, 'All lanes', every) : null), note && h('p', { class: 'picker-note', text: note }), list,
      h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), accept));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => { closed = true; dialog.remove(); resolve(result); });

    /** `earlier` for lanes that get longer or shorter. */
    function resizeStarts(total) {
      const longer = resize(original, total);
      return new Map(longer.lanes.map(({ id, points, recipe }) => {
        const { start: { ref }, levels, edited } = earlier.get(id);
        const fit = (one) => resizeLevels(one, total, recipe.method === 'drawn');
        return [id, { start: { points, ref: fit(ref) }, levels: fit(levels), edited }];
      }));
    }

    function changeFor() {
      const [wanted, keep, own] = [filled, how.value === 'keep', seed];
      return (lane) => {
        const next = followSong(lane, base, range, { parts: wanted, role: roles.get(lane.id) ?? 'none', bar, seed: own, keep, start: starts.get(lane.id).start });
        const points = restoreLocked(lane, next.points);
        return isAlike(points, lane.points, { start: 0, end: base.lengthBeats }) ? lane : { ...next, points };
      };
    }

    /** What has to be known about a changed lane when the parts are used again. */
    function memoryOf(lane) {
      const part = range ?? { start: 0, end: base.lengthBeats };
      const { start: from, levels } = starts.get(lane.id);
      const role = roles.get(lane.id);
      return {
        id: lane.id, after: lane.points,
        start: how.value === 'keep' ? from : newStart(from, songBase(lane, role), part),
        levels: spliceLevels(levels, levelsOf(role, songLine(filled, role, { bar, seed, lane: lane.id })), part),
      };
    }

    function laneRow(lane) {
      const line = s('path', {});
      const role = h('select', { 'aria-label': `What ${nameOf(lane.target)} does`, onchange: () => { roles.set(lane.id, role.value); draw(); } },
        ROLES.map(({ id, label }) => h('option', { value: id, text: label })));
      role.value = roles.get(lane.id);
      const element = h('div', { class: 'existing-row' },
        s('svg', { viewBox: `0 -1 ${PREVIEW.width} ${PREVIEW.height + 2}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, line),
        h('span', {}, lane.target.paramName, h('span', { class: 'count', text: placeOf(lane.target) })), role);
      return { lane, line, element, role };
    }

    function use() {
      const change = changeFor();
      const wanted = new Set(lanes.map((lane) => lane.id));
      const next = base.lanes.map((lane) => (wanted.has(lane.id) ? change(lane) : lane));
      const song = rememberParts(range ? session.song : { ...session.song, roles: session.song?.roles ?? [], parts: [] }, start, filled, { roles: [...roles], keep: how.value === 'keep' });
      const changed = next.filter((lane, i) => lane !== base.lanes[i]);
      result = { session: { ...base, lanes: next, song: rememberLines({ ...song, seed }, changed.map(memoryOf)) }, changed: changed.length, seed };
      dialog.close();
    }

    /** Adds a part after another. In chosen bars it takes the second half of that part, and otherwise the lanes get longer. */
    function addPart(i) {
      touched = true;
      const old = (filled ?? parts)[i];
      const usual = AFTER[old.type];
      const type = usual !== parts[i + 1]?.type ? usual : old.type === 'break' ? 'verse' : 'break';
      const whole = Math.max(1, Math.floor(old.beats / bar / 2)) * bar;
      const half = whole < old.beats ? whole : old.beats / 2;
      const added = range ? [{ ...old, beats: half }, { type, beats: old.beats - half }] : [old, { type, beats: old.beats > 0 ? old.beats : bar }];
      parts = [...parts.slice(0, i), ...added, ...parts.slice(i + 1)];
      showParts();
      partList.querySelectorAll('select')[i + 1].focus();
    }

    function removePart(i) {
      touched = true;
      parts = parts.filter((_, n) => n !== i);
      showParts();
      partList.querySelectorAll('select')[Math.min(i, parts.length - 1)].focus();
    }

    function showParts() {
      partList.replaceChildren(...parts.map((part, i) => {
        const takesRest = Boolean(range) && i === parts.length - 1;
        const number = `Part ${i + 1}`;
        const type = h('select', { 'aria-label': number, onchange: () => { touched = true; parts[i] = { ...parts[i], type: type.value }; draw(); } },
          PARTS.map(({ id, label }) => h('option', { value: id, text: label })));
        type.value = part.type;
        const size = h('input', { type: 'number', min: '0.25', max: '512', step: 'any', inputmode: 'decimal', 'aria-label': `${number}, bars`, disabled: takesRest,
          title: takesRest ? 'The last part takes the bars that are left' : '',
          oninput: () => { touched = true; parts[i] = { ...parts[i], beats: Number(size.value) * bar }; draw(); } });
        size.value = bars(part.beats, bar);
        return h('div', { class: 'song-part' }, type, size, h('span', { text: 'bars' }),
          part.name ? h('span', { class: 'song-name', text: part.name }) : null,
          h('button', { type: 'button', class: 'icon-button', 'aria-label': `Add a part after part ${i + 1}`, title: 'Add a part after this one', disabled: parts.length >= MOST_PARTS, onclick: () => addPart(i) }, '+'),
          h('button', { type: 'button', class: 'icon-button', 'aria-label': `Remove part ${i + 1}`, title: 'Remove this part', disabled: parts.length === 1, onclick: () => removePart(i) }, '×'));
      }));
      add.disabled = parts.length >= MOST_PARTS;
      draw();
    }

    function lengthText() {
      const now = bars(session.lengthBeats, bar);
      if (range) return filled ? `${bars(lengthBeats, bar)} bars, only the chosen ones. The last part takes the bars that are left.` : `The parts are longer than the chosen bars, which are ${bars(lengthBeats, bar)}.`;
      if (!filled) return `Every part needs a length, and together they can have ${bars(MAX_BEATS, bar)} bars at most.`;
      const total = songLength(filled);
      return Math.abs(total - session.lengthBeats) < SMALL ? `${now} bars, as long as the lanes are now.`
        : `${bars(total, bar)} bars together. The lanes have ${now} now and get ${total > session.lengthBeats ? 'longer' : 'shorter'}.`;
    }

    function draw() {
      const total = songLength(parts);
      filled = range ? fillLast(parts, lengthBeats) : total && parts;
      if (range) partList.querySelector('.song-part:last-child input').value = filled ? bars(filled.at(-1).beats, bar) : '0';
      // Bars in thirds can add up to a little more or less.
      const isSame = range || !filled || Math.abs(total - session.lengthBeats) < SMALL;
      base = isSame ? session : resize(session, total);
      starts = isSame ? earlier : resizeStarts(total);
      setText(state, lengthText());
      const change = filled && changeFor();
      let changed = 0;
      for (const { lane: { id }, line, element } of rows) {
        const lane = base.lanes.find((one) => one.id === id);
        const next = change ? change(lane) : lane;
        if (next !== lane) changed += 1;
        element.classList.toggle('unchanged', next === lane);
        attr(line, 'd', toPath(next.points, { ...PREVIEW, lengthBeats: base.lengthBeats }));
      }
      const values = lanes.map((lane) => roles.get(lane.id));
      every.value = lanes.every((lane) => roles.get(lane.id) === suggested.get(lane.id)) ? 'suggested' : values.every((role) => role === values[0]) ? values[0] : '';
      setText(accept, `Change ${count(changed, 'lane')}`);
      accept.disabled = changed === 0;
    }

    async function askLive() {
      if (destination.kind !== 'arrangement') return;
      try {
        fromLive = partsFromLocators(await link.locators(), { startBeat: destination.startBeat + start, lengthBeats });
      } catch {
        // Without Live, the parts can still be typed.
        return;
      }
      if (closed || !fromLive.length || fromLive.length > MOST_PARTS) return;
      locators.hidden = false;
      if (!touched) { parts = fromLive; showParts(); }
    }

    document.body.append(dialog);
    dialog.showModal();
    showParts();
    askLive();
  });
}
