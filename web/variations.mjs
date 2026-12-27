/** Variations across scenes: the dialog that makes and writes them, and the report about them. */
import { FEWEST, MOST, clipsInScene, makeTakes, suggestScene, tracksOf, unchangedLanes } from '../engine/variations.mjs';
import { planTakes, writeTakes } from '../live/takes.mjs';
import { clipName } from './clips.mjs';
import { h, setText, uid } from './dom.mjs';
import { count, nameOf, readReport } from './format.mjs';

const EMPTY = 'empty slot';

/**
 * Nothing is written before the last button. It stands below a list of everything that will change.
 * @param {{link:object, session:object, amount:number, seed:number}} options amount: the page's "Vary by"
 * @returns {Promise<{results:object[], undoSteps:number, warnings:string[]}|null>} null when cancelled
 */
export function writeVariations({ link, session, amount, seed }) {
  return new Promise((resolve) => {
    let result = null;
    let closed = false;
    let writing = false;
    let clips = [];
    let scenes = [];
    let firstScene = 0;
    /** Until the person picks a scene, the suggestion follows the number of scenes. */
    let picked = false;
    let planned = null;
    const tracks = tracksOf(session);

    const titleId = uid('variations');
    const field = (label, input) => h('label', { class: 'follow-field' }, label, input);
    const option = ([value, text]) => h('option', { value: String(value), text });
    const number = h('select', { onchange: () => showScenes() },
      Array.from({ length: MOST - FEWEST + 1 }, (_, i) => option([FEWEST + i, count(FEWEST + i, 'scene')])));
    number.value = '4';
    const first = h('select', { onchange: () => { picked = true; firstScene = Number(first.value); showScenes(); } });
    const kind = h('select', {}, [['vary', `Change the details, by ${Math.round(amount * 100)}% (Vary by)`], ['fresh', 'Make new lines from the settings of each lane']].map(option));
    // Changed details are hard to tell apart in Live. Drawn lines have no settings to make a new one from.
    if (session.lanes.some((l) => l.on && l.recipe.method !== 'drawn')) kind.value = 'fresh';
    const state = h('p', { class: 'picker-state', role: 'status' });
    const settings = h('div', { class: 'follow-settings' }, field('Write to', number), field('Starting at', first), field('Variations', kind));
    const list = h('div', { class: 'picker-list variations-list', tabindex: '0' });
    const back = h('button', { type: 'button', onclick: () => showScenes() }, 'Back');
    const cancel = h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel');
    const next = h('button', { type: 'button', class: 'main', onclick: () => (planned ? write() : check()) });
    const dialog = h('dialog', { class: 'dialog picker variations', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: 'Write variations to scenes' }), state, settings, list,
      h('div', { class: 'dialog-buttons' }, back, cancel, next));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    // Closing in the middle would hide what was written.
    dialog.addEventListener('cancel', (event) => { if (writing) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      if (writing) { dialog.showModal(); return; }
      closed = true;
      dialog.remove();
      resolve(result);
    });

    const sceneName = (scene) => {
      const name = scenes[scene]?.name;
      return `Scene ${scene + 1}${name ? `, ${name}` : ''}${scene < scenes.length ? '' : ' (new)'}`;
    };
    const takeRow = ({ name, scene }, lines) => h('div', { class: 'variations-scene' },
      h('h3', { text: `${sceneName(scene)}: ${name}` }), h('ul', {}, lines.map((text) => h('li', { text }))));

    function buttons({ label, isMain = true, ready = true }) {
      setText(next, label);
      next.classList.toggle('main', isMain);
      next.disabled = !ready;
      back.hidden = !planned;
      settings.hidden = Boolean(planned);
    }

    function showScenes() {
      planned = null;
      const wanted = Number(number.value);
      if (!picked) firstScene = suggestScene(clips, { tracks, sceneCount: scenes.length, count: wanted });
      first.replaceChildren(...Array.from({ length: scenes.length + 1 }, (_, i) => option([i, sceneName(i)])));
      first.value = String(firstScene);
      const rows = Array.from({ length: wanted }, (_, i) => ({ name: i ? `Variation ${i}` : 'Original', scene: firstScene + i, found: clipsInScene(clips, tracks, firstScene + i) }));
      const isMissing = rows.some((row) => row.found.some(({ clip }) => !clip));
      setText(state, 'The first scene gets the lines as they are now. Launch the scenes in Live to compare them.');
      list.replaceChildren(
        isMissing ? h('p', { class: 'picker-note', text: 'Some of these slots are empty. An empty slot on a MIDI track gets a clip without notes, and one on an audio track is left out. To hear every variation with the same music, duplicate the scene in Live first: right-click it and choose Duplicate Scene. Then open this again.' }) : '',
        ...rows.map((row) => takeRow(row, row.found.map(({ track, clip }) =>
          `${track.name}: ${clip ? `${clipName(clip)}${clip.automated ? ', has automation' : ''}` : EMPTY}`))));
      list.scrollTop = 0;
      buttons({ label: 'Check what changes', isMain: true });
    }

    async function check() {
      next.disabled = true;
      setText(state, 'Checking in Live. Nothing is written yet…');
      const takes = makeTakes(session, { count: Number(number.value), firstScene, seed, amount, fresh: kind.value === 'fresh' });
      try {
        const found = await planTakes(link, takes);
        if (!closed) { planned = found; showPlan(takes); }
      } catch (error) {
        if (closed) return;
        setText(state, error.message);
        next.disabled = false;
      }
    }

    function showPlan(takes) {
      const same = unchangedLanes(takes).map((lane) => nameOf(lane.target));
      const writable = planned.filter(({ plan }) => plan.steps.some((step) => step.action === 'write'));
      const notes = [...new Set(planned.flatMap(({ plan }) => plan.notes))];
      setText(state, writable.length ? 'This is what Curve will do. Nothing is written yet.' : 'None of these scenes can be written.');
      list.replaceChildren(
        same.length ? h('p', { class: 'picker-note', text: `The same in every scene, because the line is level, locked or drawn: ${same.join(', ')}.` }) : '',
        ...planned.map(({ take, plan }) => takeRow(take, planLines(take, plan))),
        notes.length ? h('div', { class: 'variations-scene' }, h('h3', { text: 'Notes' }), h('ul', {}, notes.map((text) => h('li', { text })))) : '');
      list.scrollTop = 0;
      buttons({ label: `Write ${count(writable.length, 'scene')}`, ready: writable.length > 0 });
    }

    function planLines(take, plan) {
      const target = (id) => session.lanes.find((lane) => lane.id === id).target;
      const lines = plan.steps.map((step) => {
        if (step.action === 'create-clip') return `${step.trackName}: add a clip named “Curve”, without notes`;
        const clip = clips.find((one) => one.path === step.where);
        const names = step.laneIds.map((id) => target(id).paramName).join(', ');
        return `${step.trackName}: write ${names}${clip?.automated ? `. The clip has automation, and what it has for ${step.laneIds.length > 1 ? 'these controls' : 'this control'} is replaced` : ''}`;
      });
      return [...lines, ...plan.blocked.map(({ laneId, reason }) => `Left out, ${nameOf(target(laneId))}: ${reason}`)];
    }

    async function write() {
      writing = true;
      for (const button of [back, cancel, next]) button.disabled = true;
      try {
        result = await writeTakes(link, planned, ({ scene, name }) => setText(state, `Writing ${sceneName(scene)}: ${name}…`));
      } finally {
        writing = false;
        dialog.close();
      }
    }

    async function start() {
      setText(state, 'Reading the scenes…');
      back.hidden = true;
      buttons({ label: 'Check what changes', ready: false });
      try {
        [clips, { scenes }] = await Promise.all([link.sessionClips(), link.readSet()]);
        if (!closed) showScenes();
      } catch (error) {
        if (!closed) setText(state, error.message);
      }
    }

    document.body.append(dialog);
    dialog.showModal();
    start();
  });
}

/**
 * What showReport() needs after a run. A scene counts as written only when every lane that is on got there.
 * @param {{results:object[], undoSteps:number, warnings:string[]}} outcome
 * @param {{play:(scene:number) => void, keep:(take:object, whole:boolean) => void}} actions
 * @returns {{title:string, body:any[]}}
 */
export function variationsReport({ results, warnings }, { play, keep }) {
  const rows = results.map((result) => ({ ...result, ...outcomeOf(result) }));
  const whole = rows.filter((row) => ['written', 'without'].includes(row.state)).length;
  const leftOut = rows.some((row) => row.state === 'without');
  const some = rows.some((row) => row.state !== 'failed');
  const title = whole === rows.length ? `${count(whole, 'scene')} written${leftOut ? ', without the lanes that were left out' : ''}` : some ? `${whole} of ${count(rows.length, 'scene')} fully written` : 'Nothing was written';
  const row = ({ take, state, problems }) => h('li', {},
    h('div', { class: 'variations-result' },
      h('span', { text: `Scene ${take.scene + 1}: ${take.name}${{ written: '', without: '', partly: ', only partly written', failed: ', not written' }[state]}` }),
      state === 'failed' ? null : h('button', { type: 'button', onclick: () => play(take.scene) }, 'Play', h('span', { class: 'sr-only', text: ` scene ${take.scene + 1}` })),
      state === 'failed' ? null : h('button', { type: 'button', onclick: () => keep(take, state === 'written') }, 'Keep this one', h('span', { class: 'sr-only', text: `: ${take.name}` }))),
    problems.length ? h('ul', {}, problems.map((text) => h('li', { text }))) : null);
  return { title, body: [
    h('ul', { class: 'variations-results' }, rows.map(row)),
    some ? h('p', { text: 'Keep this one puts its lines in the lanes here, to edit further. The other scenes stay in Live. Undo takes back all of them. It takes back the newest changes in Live first, so if you changed something there after these writes, that change is undone too, or instead.' }) : null,
    warnings.length ? [h('h3', { text: 'Check' }), h('ul', {}, warnings.map((text) => h('li', { text })))] : null,
  ] };
}

/** `without`: only lanes are missing that Curve had said it would leave out. @returns {{state:'written'|'without'|'partly'|'failed', problems:string[]}} */
export function outcomeOf({ take, plan, report, problem }) {
  if (problem) return { state: 'failed', problems: [problem] };
  const { written, failed } = readReport(take.session, plan, report);
  const announced = new Set(plan.blocked.map(({ laneId }) => laneId));
  const problems = failed.map(({ lane, text }) => `${announced.has(lane.id) ? 'Left out, ' : ''}${nameOf(lane.target)}: ${text}`);
  if (failed.length && written.length && failed.every(({ lane }) => announced.has(lane.id))) return { state: 'without', problems };
  return { state: !failed.length ? 'written' : written.length || failed.some((one) => one.partly) ? 'partly' : 'failed', problems };
}
