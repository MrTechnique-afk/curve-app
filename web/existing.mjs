/** The dialog for loading automation that the open Live Set already has, in Session clips or in the Arrangement. */
import { toPath } from '../engine/curve.mjs';
import { cleanUp, isPart, offsetIn } from '../engine/load.mjs';
import { clipList, clipName } from './clips.mjs';
import { h, s, setText, uid } from './dom.mjs';
import { barLength, count, nameOf, rangeText } from './format.mjs';

/** From this many points on, a lane was most likely recorded by hand and cleaning up is suggested. */
const MANY_POINTS = 64;
const PREVIEW = { width: 160, height: 28 };
/** How often Curve looks for the scene that Live makes from the Arrangement. */
const LOOK_MS = 1200;

/**
 * @param {{link:object, taken:(target:object) => boolean, simulate?:(() => void)|null, session?:object|null}} options
 *   taken: tells whether a parameter already has a lane; simulate: the demo does with this what a person does in Live;
 *   session: the present lanes, when there are any
 * @returns {Promise<{clip:object, lengthBeats:number, lanes:object[], clean:boolean, startBeat?:number, isNew?:boolean}|null>}
 *   null when cancelled. `startBeat`: where the lines are in the Arrangement, when they come from there. `isNew`: Live made the scene for it just now
 */
export function chooseExisting({ link, taken, simulate = null, session = null }) {
  return new Promise((resolve) => {
    let result = null;
    let closed = false;
    /** The clip that is open, with its lanes. */
    let open = null;
    /** Counts the clips that were clicked, so that a slow answer about an earlier one is ignored. */
    let request = 0;
    const chosen = new Set();
    /** True while Curve looks for the scene that Live makes from the Arrangement. */
    let waiting = false;
    /** @type {object[]} */
    let clips = [];

    const titleId = uid('existing');
    const state = h('p', { class: 'picker-state', role: 'status' });
    const list = h('div', { class: 'picker-list' });
    const cleanBox = h('input', { type: 'checkbox', onchange: () => showLanes() });
    const clean = h('label', { class: 'picker-row' }, cleanBox, 'Clean up: draw each line with fewer points. It changes by 1% at most.');
    const startBar = h('input', { type: 'number', min: '1', step: 'any', inputmode: 'decimal', oninput: () => showButtons() });
    /** For a clip that goes into lanes for the Arrangement: whether it fills all bars, or has a place like the bars it was copied from. */
    const repeatBox = h('input', { type: 'checkbox', onchange: () => showLanes() });
    const repeatRow = h('label', { class: 'picker-row' }, repeatBox, 'Repeat it over all bars of the lanes');
    const startRow = h('label', { class: 'picker-row' }, 'Starts at bar', startBar);
    /** Offers Live's loop as the place, when Curve did not see the copy being made. */
    const loopNote = h('p', { class: 'picker-note', hidden: true });
    const placeNote = h('p', { class: 'picker-note', role: 'status', hidden: true });
    const back = h('button', { type: 'button', onclick: () => showClips() }, 'Back to clips');
    const arranged = h('button', { type: 'button', onclick: () => showSteps() }, 'From the Arrangement…');
    const load = h('button', { type: 'button', class: 'main', onclick: finish });
    const dialog = h('dialog', { class: 'dialog picker existing', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: 'Load automation from Live' }), state, list, repeatRow, startRow, loopNote, placeNote, clean,
      h('div', { class: 'dialog-buttons' }, back, arranged, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), load));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => { closed = true; dialog.remove(); resolve(result); });

    /** The loop can have moved since these bars were copied, so the person decides whether it is their place. */
    function offerLoop(loop, found) {
      const fits = loop && found.lanes.length && Math.abs(loop.lengthBeats - found.lengthBeats) < 0.01;
      const bar = fits && barOf(loop.startBeat, found.meter);
      startBar.value = '';
      loopNote.replaceChildren(...(fits ? [`Live’s loop is now ${rangeText(loop.startBeat, loop.startBeat + loop.lengthBeats, found.meter).toLowerCase()}. If these bars were copied from there: `,
        h('button', { type: 'button', onclick: () => { startBar.value = bar; showButtons(); } }, `Use bar ${bar}`)] : ['Type the bar of the Arrangement that this was copied from.']));
    }

    function finish() {
      result = { ...open, lanes: loadable(), clean: cleanBox.checked, ...((open.fromArrangement || inArrangement()) && { startBeat: startBeat() }) };
      dialog.close();
    }

    const barOf = (beat, meter) => String(Math.round((beat / barLength(meter) + 1) * 1000) / 1000);
    const startBeat = () => (Number(startBar.value) - 1) * barLength(open.meter);
    /** Both the lanes and the automation have a place in the Arrangement, so the bars have to match. */
    const isForArrangement = () => session?.destination.kind === 'arrangement';
    const inArrangement = () => isForArrangement() && (Boolean(open.fromArrangement) || !repeatBox.checked);

    /**
     * Some bars of the Arrangement are not enough for a control without a lane: the new lane would cover the other bars too,
     * and Write would replace what the control does there in Live, which Curve does not know.
     */
    const isIncomplete = (target) => inArrangement() && !taken(target) && isPart(session, open.lengthBeats);
    const loadable = () => open.lanes.filter(({ target }) => chosen.has(target.key) && !isIncomplete(target));
    const barsText = (start, length) => rangeText(start, start + length, open.meter).toLowerCase();

    /** Why the automation has no place in the lanes, or ''. */
    function placeProblem() {
      if (!open?.lanes.length || !inArrangement() || !(Number(startBar.value) >= 1)) return '';
      const part = { startBeat: startBeat(), lengthBeats: open.lengthBeats };
      if (offsetIn(session, part) !== null) return '';
      return `This is ${barsText(part.startBeat, part.lengthBeats)}, and your lanes are for ${barsText(session.destination.startBeat, session.lengthBeats)}. To load it, first change the start and the length of the lanes so that they cover these bars, or press Session and then New for an empty one.`;
    }

    function showButtons() {
      clean.hidden = !open?.lanes.length;
      repeatRow.hidden = !(open?.lanes.length && !open.fromArrangement && isForArrangement());
      startRow.hidden = !(open?.lanes.length && (open.fromArrangement || inArrangement()));
      arranged.hidden = Boolean(open) || waiting;
      loopNote.hidden = startRow.hidden || Boolean(open.isNew) || startBar.value !== '';
      load.hidden = !open?.lanes.length;
      back.hidden = !open && !waiting;
      const size = open ? loadable().length : 0;
      setText(load, `Load ${count(size, 'lane')}`);
      const problem = placeProblem();
      setText(placeNote, problem);
      placeNote.hidden = !problem;
      load.disabled = size === 0 || Boolean(problem) || (!startRow.hidden && !(Number(startBar.value) >= 1));
    }

    function showClips() {
      open = null;
      waiting = false;
      request += 1;
      showButtons();
      setText(state, clips.length ? 'Choose a clip. Curve only reads it. Automation in the Arrangement is not in this list.'
        : 'No Session clip in this Live Set has automation. Automation in the Arrangement is not in a clip. Press From the Arrangement to load that.');
      list.replaceChildren(...clipList(clips, openClip));
    }

    /** Only Live itself can copy automation out of the Arrangement, so the person does that and Curve waits for the result. */
    async function showSteps(range = null) {
      request += 1;
      const mine = request;
      const isCurrent = () => !closed && mine === request;
      waiting = true;
      open = null;
      showButtons();
      list.replaceChildren(h('ol', { class: 'steps' },
        h('li', { text: `In the Arrangement in Live, select ${range ?? 'the bars that you want'}, on every track that you want.` }),
        h('li', { text: 'Press Cmd+L (Ctrl+L on Windows). Live’s loop then covers these bars, and Curve knows where they are.' }),
        h('li', { text: 'Check that Lock Envelopes is off in Live’s Options menu. While it is on, Live leaves the automation out.' }),
        h('li', { text: 'Right-click the selected bars and choose Consolidate Time to New Scene.' })),
      h('p', { class: 'picker-note', text: 'Live then makes a scene with a copy of these bars, and Curve reads the automation from it. The Arrangement stays as it is. You can delete the scene afterwards.' }),
      h('p', { class: 'picker-note' }, 'Did you do this already? ', h('button', { type: 'button', onclick: openLast }, 'Read the last scene')),
      simulate ? h('p', { class: 'picker-note' }, h('button', { type: 'button', onclick: simulate }, 'Do this in the simulated Set')) : '');
      setText(state, 'Do this in Live. Curve waits for the new scene.');
      let before = null;
      while (isCurrent()) {
        try {
          const now = await link.sceneIds();
          const added = before && now.findIndex((id) => !before.includes(id));
          before = now;
          if (isCurrent() && added !== null && added >= 0) { await openScene(added, isCurrent); return; }
        } catch (error) {
          if (isCurrent()) setText(state, error.message);
        }
        await new Promise((done) => { setTimeout(done, LOOK_MS); });
      }
    }

    /** For someone who made the scene before this dialog was open. */
    async function openLast() {
      const automated = clips.length ? clips : await link.automatedClips().catch(() => []);
      if (!waiting || closed) return;
      if (!automated.length) { setText(state, 'No scene has automation yet. Do the steps in Live first.'); return; }
      request += 1;
      const mine = request;
      await openScene(Math.max(...automated.map((clip) => clip.scene)), () => !closed && mine === request, false);
    }

    async function openScene(scene, isCurrent, isNew = true) {
      setText(state, `Reading scene ${scene + 1}…`);
      try {
        const [found, loop] = await Promise.all([link.sceneAutomation(scene), link.loopRange()]);
        if (!isCurrent()) return;
        waiting = false;
        const fits = Math.abs(loop.lengthBeats - found.lengthBeats) < 0.01;
        if (!found.lanes.length) found.notes.push('The new scene has no automation that Curve can read. Check that Lock Envelopes is off in Live’s Options menu and that these bars have automation. Then go back and try again.');
        else if (isNew && !fits) found.notes.push('Live’s loop does not cover the same bars, so type the bar at which this part starts.');
        offerLoop(loop, found);
        // Curve saw Live make this scene, so the loop still covers the bars that were copied.
        if (isNew && found.lanes.length && fits) startBar.value = barOf(loop.startBeat, found.meter);
        show({ clip: { name: 'the Arrangement', scene }, fromArrangement: true, isNew, ...found });
      } catch (error) {
        if (isCurrent()) { waiting = false; setText(state, error.message); showButtons(); }
      }
    }

    function show(found) {
      open = found;
      chosen.clear();
      found.lanes.forEach((lane) => chosen.add(lane.target.key));
      cleanBox.checked = found.lanes.some((lane) => lane.count >= MANY_POINTS);
      showLanes();
    }

    async function openClip(clip) {
      request += 1;
      const mine = request;
      setText(state, `Reading ${clipName(clip)}…`);
      try {
        const [found, loop] = await Promise.all([link.clipAutomation(clip.path), isForArrangement() ? link.loopRange() : null]);
        if (closed || mine !== request) return;
        repeatBox.checked = false;
        offerLoop(loop, found);
        show({ clip, ...found });
      } catch (error) {
        if (!closed && mine === request) setText(state, error.message);
      }
    }

    function showLanes() {
      const { clip, lanes } = open;
      const bars = (beats) => count(Math.round((beats / barLength(open.meter)) * 100) / 100, 'bar');
      const notes = lanes.length && session && !inArrangement() && session.lengthBeats < open.lengthBeats - 0.01
        ? [`The lanes you have are ${bars(session.lengthBeats)} long, so only the first ${bars(session.lengthBeats)} of ${bars(open.lengthBeats)} will be loaded. To load everything, cancel and set Length to ${bars(open.lengthBeats)} first.`, ...open.notes] : [...open.notes];
      setText(state, open.fromArrangement ? (lanes.length ? open.isNew ? `Scene ${clip.scene + 1}, copied from the Arrangement` : `Scene ${clip.scene + 1} is the last one with automation. Load it only if you copied it from the Arrangement.` : 'Nothing was found.')
        : lanes.length ? `${clip.trackName}, ${clipName(clip)}` : 'Nothing in this clip can be loaded.');
      if (lanes.length && isForArrangement() && !open.fromArrangement && repeatBox.checked) notes.unshift(`The line starts at bar ${barOf(session.destination.startBeat, session.meter)} of the Arrangement and repeats. If the clip is a copy of some bars of the Arrangement, untick “Repeat it” and type the bar at which it belongs.`);
      if (lanes.some(({ target }) => isIncomplete(target))) {
        const all = barsText(session.destination.startBeat, session.lengthBeats);
        notes.unshift(h('p', { class: 'picker-note' }, `A control without a lane can only be loaded with ${all} together, because Write replaces all these bars in Live. `,
          h('button', { type: 'button', onclick: () => showSteps(all) }, `Show how to copy ${all}`)));
      }
      list.replaceChildren(...lanes.map(laneRow), ...notes.map((note) => (typeof note === 'string' ? h('p', { class: 'picker-note', text: note }) : note)));
      showButtons();
    }

    function laneRow({ target, points, count: number }) {
      const box = h('input', { type: 'checkbox', checked: chosen.has(target.key) && !isIncomplete(target), disabled: isIncomplete(target), onchange: () => {
        if (box.checked) chosen.add(target.key); else chosen.delete(target.key);
        showButtons();
      } });
      const drawn = cleanBox.checked ? cleanUp(points) : points;
      const size = drawn.length < points.length ? `${count(number, 'point')}, cleaned up to ${drawn.length}` : count(number, 'point');
      const picture = s('svg', { viewBox: `0 -1 ${PREVIEW.width} ${PREVIEW.height + 2}`, 'aria-hidden': 'true' },
        s('path', { d: toPath(drawn, { ...PREVIEW, lengthBeats: open.lengthBeats }) }));
      return h('label', { class: 'existing-row' }, box, picture,
        h('span', {}, nameOf(target), h('span', { class: 'count', text: isIncomplete(target) ? `No lane yet. Needs ${barsText(session.destination.startBeat, session.lengthBeats)}` : taken(target) ? `${size}. ${inArrangement() && isPart(session, open.lengthBeats) ? 'Changes these bars of the lane you have' : 'Replaces the lane you have'}` : size })));
    }

    async function start() {
      setText(state, 'Looking for clips with automation…');
      showButtons();
      try {
        clips = await link.automatedClips();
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
