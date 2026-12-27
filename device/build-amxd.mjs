/**
 * Writes Curve.amxd. Run: node device/build-amxd.mjs
 *
 * An unfrozen .amxd file is three chunks, each with a 4-letter name, a little-endian
 * 32-bit length and its data: `ampf` (device type), `meta`, and `ptch` (the Max patcher as
 * JSON, ended by a zero byte). The layout was read from Producer Pal's own devices.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { METHODS } from '../engine/generators.mjs';
import { QUICK_BARS, QUICK_METHODS } from '../web/quick.mjs';
import { previewBox } from './preview-patcher.mjs';

/** Type codes for the `ampf` chunk. The project's `amxdtype` holds the same code as a number. */
export const DEVICE_TYPES = { audio: 'aaaa', midi: 'mmmm', instrument: 'iiii' };

const START_TIMEOUT_MS = 20000;

/** @param {string} id @param {string} text @param {number[]} rect @param {number} inlets @param {string[]} outlets */
function object(id, text, rect, inlets, outlets, extra = {}) {
  return {
    box: {
      id, maxclass: 'newobj', text, patching_rect: rect, numinlets: inlets, numoutlets: outlets.length,
      ...(outlets.length ? { outlettype: outlets } : {}), ...extra,
    },
  };
}

function message(id, text, rect) {
  return { box: { id, maxclass: 'message', text, patching_rect: rect, numinlets: 2, numoutlets: 1, outlettype: [''] } };
}

function line(from, outlet, to, inlet) {
  return { patchline: { source: [from, outlet], destination: [to, inlet] } };
}

/**
 * The buttons that change the lanes or write them, in the sections in which they are shown. `action` is what web/quick.mjs knows.
 * The page has the same functions under the same names.
 */
export const SECTIONS = [
  { id: 'generate', title: 'Generate all', buttons: QUICK_METHODS.map((id) => {
    const { label: name, description } = METHODS.find((m) => m.id === id);
    return [name, id, `For every unlocked lane. ${description}`];
  }) },
  { id: 'change', title: 'Change all', buttons: [
    ['Reroll', 'reroll', 'The same kind of line with new random values.'],
    ['Vary', 'vary', 'Keeps the outline of each line and changes the details.'],
    ['Swap', 'swap', 'The lanes trade their lines.'],
    ['Opposite', 'opposites', 'Every second lane goes down where the lane above it goes up.'],
    ['1/2x', 'slower', 'Plays each line at half speed.'],
    ['2x', 'faster', 'Plays each line at double speed.'],
    ['Undo', 'undo', 'Takes back the last change to the lanes. It does not change what is in Live.'],
  ] },
  { id: 'length', title: 'Length in bars', buttons: QUICK_BARS.map((bars) => [String(bars), `bars ${bars}`, `Makes the lanes ${bars} bars long. The length that they have now is lit.`]) },
  { id: 'write', title: 'Write to Live', buttons: [
    ['Write', 'write', 'Writes the lanes to the place that is chosen in Curve. The automation that these controls have there is replaced.'],
    ['Auto', 'auto', 'While this is lit, every change is written to Live at once.'],
    ['Preview', 'preview', 'While this is lit and Live plays, the knobs follow the lanes, and nothing is written. Press Write to keep the lines. Press Preview again, and every knob is back at its own value. This is new and not tested in the real Live yet.'],
  ] },
];
const NAMES = { '1/2x': 'Half Speed', '2x': 'Double Speed', Opposite: 'Opposites', Auto: 'Auto Write' };
/** These stay lit while they apply. The script says which ones, as "lit <word> <0 or 1>". */
const LIT = [...QUICK_BARS.map((bars) => [`bars ${bars}`, `bars${bars}`]), ['auto', 'auto'], ['preview', 'preview'], ['knobs', 'knobs']];

// The layout, in whole pixels, because Live draws other positions with unclear edges. A device is 169 pixels high.
const HEIGHT = 16;
const rowTop = (row) => 24 + row * 20;
const LANES = { left: 8, width: 142 };
const PICTURE = [172, 8, 180, 153];
/** Generate all has a second column. */
const COLUMN = { generate: 380, second: 435, change: 509, width: 52, rows: 7 };
const LAST = { left: 583, width: 159 };
const DIVIDERS = [158, 366, 495, 569];
/** The place of each button: [left, top, width, height]. */
function placeOfButton(section, i) {
  if (section === 'generate' || section === 'change') return [i < COLUMN.rows ? COLUMN[section] : COLUMN.second, rowTop(i % COLUMN.rows), COLUMN.width, HEIGHT];
  if (section === 'length') return [LAST.left + i * 32, rowTop(0), 31, HEIGHT];
  if (i === 0) return [LAST.left, 108, LAST.width, 32];
  return [LAST.left + (i - 1) * 81, rowTop(6), 78, HEIGHT];
}
/** The place of each section's title. Text in live.comment starts 3 pixels from its edge. */
const TITLES = {
  generate: [COLUMN.generate - 3, 4, 110, 16], change: [COLUMN.change - 3, 4, 60, 16],
  length: [LAST.left - 3, 4, LAST.width + 3, 16], write: [LAST.left - 3, rowTop(1) - 1, LAST.width + 3, 16],
};
/** Says which lanes are not in Live yet, and where Write puts them. */
const WRITE_TEXT = [LAST.left - 3, 60, LAST.width + 6, 47];
const STATUS = [LANES.left - 3, rowTop(1), LANES.width + 6, 120];

/** Colours and the font are left out, so the buttons have those of Live's theme. `isToggle`: it stays lit until it is set back. */
function textButton(id, text, name, hint, patching, presentation, isToggle = false) {
  return {
    box: {
      id, maxclass: 'live.text', mode: isToggle ? 1 : 0, text, texton: text, varname: name.toLowerCase().replace(/ /g, '-'), fontsize: 9.5,
      rounded: 3, ...(isToggle && { outputmode: 1 }),
      annotation_name: name, annotation: hint,
      numinlets: 1, numoutlets: 2, outlettype: ['', ''], parameter_enable: 1,
      patching_rect: patching, presentation: 1, presentation_rect: presentation,
      saved_attribute_attributes: {
        valueof: {
          // 2 is "hidden": a button that the script lights is then not a step in Live's Undo.
          parameter_enum: ['off', 'on'], parameter_invisible: 2, parameter_longname: name,
          parameter_mmax: 1, parameter_modmode: 0, parameter_shortname: text, parameter_type: 2,
        },
      },
    },
  };
}

/** `linecount` must stay out: Max keeps that count for the text in the file, and makes the box as narrow as that takes. */
function label(id, text, patching, presentation, extra = {}) {
  return {
    box: {
      id, maxclass: 'live.comment', text, fontsize: 9.5, textjustification: 0, numinlets: 1, numoutlets: 0,
      patching_rect: patching, presentation: 1, presentation_rect: presentation, ...extra,
    },
  };
}

function divider(left, i) {
  return {
    box: {
      id: `obj-divider-${i}`, varname: `divider-${i}`, maxclass: 'live.line', orientation: 0, justification: 1, numinlets: 1, numoutlets: 0,
      patching_rect: [700 + i * 20, 20, 5, 100], presentation: 1, presentation_rect: [left, 8, 5, 153],
    },
  };
}

function pictureBox(id, patching, presentation, extra = {}) {
  return {
    box: {
      id, maxclass: 'jsui', filename: 'curve-picture.js', border: 0, parameter_enable: 0, numinlets: 1, numoutlets: 1, outlettype: [''],
      patching_rect: patching, presentation: 1, presentation_rect: presentation, ...extra,
    },
  };
}

/**
 * The wide device: the lines have more than twice the room, the lengths and Write follow them, and then the buttons that
 * change the lanes. So Write stays in sight in a chain that does not show the whole device.
 */
const WIDE_PICTURE = 520;
const GROWTH = WIDE_PICTURE - PICTURE[2];
const LAST_WIDTH = DIVIDERS[3] - DIVIDERS[1];
const WIDE_WIDTH = LAST.left + LAST.width + GROWTH + 11;
/** How far to the right a box goes when the device gets wide. */
function shiftOf(left) {
  if (left < DIVIDERS[1]) return 0;
  // The columns between the lines and Write change places with it.
  return left < DIVIDERS[3] ? GROWTH + (LAST.left + LAST.width + 14 - DIVIDERS[3]) : GROWTH - LAST_WIDTH;
}
/** One message for each width, with the place of everything that moves. */
function placeMessages(boxes) {
  const moving = boxes.map(({ box }) => box).filter((box) => box.presentation && (box.id === 'obj-picture' || shiftOf(box.presentation_rect[0])));
  const wide = ({ id, presentation_rect: [x, y, w, h] }) => (id === 'obj-picture' ? [x, y, WIDE_PICTURE, h] : [x + shiftOf(x), y, w, h]);
  const text = (placeOf) => moving.map((box) => `script sendbox ${box.varname} presentation_rect ${placeOf(box).join(' ')}`).join(', ');
  return [
    message('obj-places-wide', text(wide), [560, 760, 200, 22]),
    message('obj-places-narrow', text((box) => box.presentation_rect), [780, 760, 200, 22]),
  ];
}

/** Each button has a message of its own, and all go through one gate, which knows whether the script runs. */
function actionButtons() {
  const boxes = [];
  const lines = [];
  const names = {};
  SECTIONS.forEach(({ id: section, title, buttons }, row) => {
    const y = 700 + row * 100;
    boxes.push(label(`obj-title-${section}`, title, [20, y - 24, 160, 18], TITLES[section], { varname: `title-${section}` }));
    buttons.forEach(([text, action, hint], i) => {
      const id = `obj-do-${action.replace(' ', '-')}`;
      const name = /^\d+$/.test(text) ? `${text} Bars` : NAMES[text] ?? text;
      boxes.push(
        textButton(id, text, name, hint, [20 + i * 130, y, 60, 22], placeOfButton(section, i), LIT.some(([known]) => known === action)),
        message(`${id}-text`, `action ${action}`, [20 + i * 130, y + 30, 110, 22]),
      );
      lines.push(line(id, 0, `${id}-text`, 0), line(`${id}-text`, 0, 'obj-actions-gate', 1));
      names[id] = [name, text, 0];
    });
  });
  // "set" lights a button without pressing it.
  boxes.push(object('obj-lit', `route ${LIT.map(([, word]) => word).join(' ')}`, [420, 1000, 160, 22], LIT.length + 1, Array(LIT.length + 1).fill('')));
  LIT.forEach(([action], i) => {
    const id = `obj-do-${action.replace(' ', '-')}`;
    boxes.push(object(`${id}-set`, 'prepend set', [420 + i * 90, 1030, 80, 22], 1, ['']));
    lines.push(line('obj-lit', i, `${id}-set`, 0), line(`${id}-set`, 0, id, 0), line('obj-none-lit', 0, id, 0));
  });
  boxes.push(
    textButton('obj-do-knobs', 'Add Knobs', 'Add Knobs', 'Press this, then click knobs in Live. Each one becomes a lane. It is lit until you press it or any other button.', [20, 650, 80, 22], [82, rowTop(0), 68, HEIGHT], true),
    message('obj-do-knobs-text', 'action knobs', [110, 650, 110, 22]),
    // A click that does not reach the script has lit its button all the same.
    message('obj-none-lit', 'set 0', [650, 1060, 50, 22]),
    object('obj-actions-gate', 'gate 3 1', [20, 1000, 60, 22], 2, ['', '', '']),
    object('obj-actions-early', 't b', [20, 1030, 24, 22], 1, ['bang']),
    message('obj-actions-wait', 'Curve is still starting. Click again in a moment.', [20, 1060, 260, 22]),
    // The same words over the lines, because a press must never seem to do nothing.
    object('obj-actions-first', 'prepend outcome first', [320, 1090, 130, 22], 1, ['']),
    object('obj-actions-late', 't b', [320, 1030, 24, 22], 1, ['bang']),
    message('obj-actions-stopped', 'Curve has stopped. Click Open Curve to start it again.', [320, 1060, 300, 22]),
  );
  names['obj-do-knobs'] = ['Add Knobs', 'Add Knobs', 0];
  lines.push(
    line('obj-do-knobs', 0, 'obj-do-knobs-text', 0), line('obj-do-knobs-text', 0, 'obj-actions-gate', 1),
    line('obj-actions-gate', 0, 'obj-actions-early', 0), line('obj-actions-early', 0, 'obj-actions-wait', 0), line('obj-actions-wait', 0, 'obj-set', 0), line('obj-actions-wait', 0, 'obj-actions-first', 0),
    line('obj-actions-early', 0, 'obj-none-lit', 0), line('obj-actions-late', 0, 'obj-none-lit', 0), line('obj-has-ended', 0, 'obj-none-lit', 0),
    line('obj-actions-gate', 1, 'obj-node', 0),
    line('obj-actions-gate', 2, 'obj-actions-late', 0), line('obj-actions-late', 0, 'obj-actions-stopped', 0), line('obj-actions-stopped', 0, 'obj-set', 0), line('obj-actions-stopped', 0, 'obj-actions-first', 0), line('obj-actions-first', 0, 'obj-picture', 0),
    ...['obj-is-starting', 'obj-is-ready', 'obj-has-ended'].map((state) => line(state, 0, 'obj-actions-gate', 0)),
  );
  return { boxes, lines, names };
}

export function buildPatcher() {
  const actions = actionButtons();
  const boxes = [
    // Audio goes straight through.
    object('obj-in', 'plugin~', [20, 20, 60, 22], 2, ['signal', 'signal']),
    object('obj-out', 'plugout~', [20, 70, 60, 22], 2, ['signal', 'signal']),

    object('obj-node', 'node.script curve-server.js @autostart 1', [140, 120, 260, 22], 1, ['', ''], {
      saved_object_attributes: { autostart: 1, defer: 0, node_bin_path: '', npm_bin_path: '', watch: 0 },
      textfile: { filename: 'curve-server.js', flags: 0, embed: 0, autowatch: 0 },
    }),
    object('obj-free', 'freebang', [140, 60, 60, 22], 1, ['bang']),
    message('obj-stop', 'script stop', [140, 90, 70, 22]),

    // From the script: "state <words>", "browse <address>", "lit <button> <0 or 1>" "length <words>", the title above the lengths,
    // "place <words>", the text above Write, "picture ..." for curve-picture.js, and "preview ..." for curve-preview.js.
    object('obj-route', 'route state browse lit length place picture preview', [140, 160, 270, 22], 8, ['', '', '', '', '', '', '', '']),
    previewBox('obj-preview', [140, 640, 110, 22]),
    // Without the script nobody can turn Preview off, so the knobs go back.
    message('obj-preview-off', 'off', [80, 640, 36, 22]),
    object('obj-place', 'prepend set', [390, 330, 80, 22], 1, ['']),
    object('obj-length', 'prepend set', [300, 330, 80, 22], 1, ['']),
    // It works from right to left: show the words, stop the timer, let clicks through, then pass on a click that waited.
    object('obj-heard', 't b b b l', [140, 190, 70, 22], 1, ['bang', 'bang', 'bang', '']),
    object('obj-set', 'prepend set', [180, 330, 80, 22], 1, ['']),

    // If the script never reports, its file was not found.
    object('obj-this', 'live.thisdevice', [440, 20, 90, 22], 1, ['bang', 'int', 'int']),
    object('obj-timer', `delay ${START_TIMEOUT_MS}`, [440, 230, 80, 22], 2, ['bang']),
    message('obj-cancel', 'stop', [380, 230, 36, 22]),
    message('obj-missing', 'Curve did not start. Run the Curve installer again, or keep Curve.amxd in the device folder it came in.', [440, 260, 300, 22]),

    // From Max about the script: "start error ...", "terminated ...".
    object('obj-life', 'route start loadstart loadend terminated', [440, 160, 230, 22], 5, ['', '', '', '', '']),
    object('obj-error', 'route error', [440, 190, 70, 22], 2, ['', '']),
    object('obj-error-bang', 't b', [530, 190, 24, 22], 1, ['bang']),
    message('obj-failed', 'Curve could not start. Click Open Curve to try again.', [530, 290, 300, 22]),
    object('obj-ended', 't b', [680, 190, 24, 22], 1, ['bang']),
    message('obj-stopped', 'Curve has stopped. Click Open Curve to start it again.', [680, 320, 300, 22]),

    // The button sends "opencurve" to the script. Max drops messages to a script that does not run, so the gate
    // knows its state: 1 it is starting, 2 it listens, 3 it has ended.
    object('obj-gate', 'gate 3 1', [20, 410, 60, 22], 2, ['', '', '']),
    message('obj-is-starting', '1', [20, 300, 24, 22]),
    message('obj-is-ready', '2', [50, 300, 24, 22]),
    message('obj-has-ended', '3', [80, 300, 24, 22]),
    message('obj-open', 'opencurve', [90, 440, 70, 22]),
    // Starting: the click waits in onebang, which passes one bang on for each bang in its right inlet.
    object('obj-wait', 't b b', [20, 440, 40, 22], 1, ['bang', 'bang']),
    object('obj-held', 'onebang', [90, 360, 60, 22], 2, ['bang', 'bang']),
    message('obj-waits', 'Starting. Curve opens as soon as it is ready.', [180, 440, 260, 22]),
    // Ended: the click starts the script again and then waits in the same way.
    object('obj-again', 't b b b b', [20, 470, 70, 22], 1, ['bang', 'bang', 'bang', 'bang']),
    message('obj-start', 'script start', [100, 470, 70, 22]),

    // Without a window program, the script asks Max to open the web browser.
    message('obj-browse', ';\rmax launchbrowser $1', [260, 190, 150, 35]),

    label('obj-title-lanes', 'Lanes', [20, 500, 100, 22], [LANES.left - 3, 4, 100, 16]),
    textButton('obj-button', 'Open Curve', 'Open Curve', 'Opens the Curve window. If this computer has no Curve window, Curve opens in your web browser.',
      [20, 380, 100, 24], [LANES.left, rowTop(0), 70, HEIGHT]),
    label('obj-state', 'Starting', [180, 500, STATUS[2], STATUS[3]], STATUS, { varname: 'state' }),
    label('obj-write-text', 'Write puts your lanes into Live.', [360, 500, WRITE_TEXT[2], WRITE_TEXT[3]], WRITE_TEXT, { varname: 'write-text' }),
    // The sizes once more, for every version of Max that would fit the box to the first words.
    message('obj-write-size', `presentation_rect ${WRITE_TEXT.join(' ')}`, [650, 60, 200, 22]),
    message('obj-state-size', `presentation_rect ${STATUS.join(' ')}`, [440, 60, 200, 22]),
    pictureBox('obj-picture', [560, 500, PICTURE[2], PICTURE[3]], PICTURE, {
      varname: 'picture', annotation_name: 'Lines',
      annotation: 'The lines that Write puts into Live. Orange lines are not in Live yet, blue ones are. Hold the mouse over a line to read its values. Click to make the device wide and the lines larger, and click again to go back.',
    }),
    // A click on the lines is "bang", and one on a button under a question is "answer yes" or "answer no".
    object('obj-clicked', 'route answer', [560, 640, 80, 22], 2, ['', '']),
    object('obj-answer', 'prepend action answer', [660, 640, 130, 22], 1, ['']),
    // A click on the lines makes the device wide, and the next one narrow. Only Live's own devices can open a view above the chain.
    { box: { id: 'obj-is-wide', maxclass: 'toggle', numinlets: 1, numoutlets: 1, outlettype: ['int'], parameter_enable: 0, patching_rect: [560, 670, 22, 22] } },
    object('obj-which-width', 'sel 1 0', [600, 670, 60, 22], 1, ['bang', 'bang', '']),
    object('obj-widen', 't b b', [560, 700, 40, 22], 1, ['bang', 'bang']),
    object('obj-narrow', 't b b', [620, 700, 40, 22], 1, ['bang', 'bang']),
    message('obj-width-wide', `setwidth ${WIDE_WIDTH}`, [680, 700, 90, 22]),
    // 0 is the width that the objects need.
    message('obj-width-narrow', 'setwidth 0', [780, 700, 80, 22]),
    // Live only takes a new width from the low-priority queue.
    object('obj-later', 'deferlow', [680, 730, 60, 22], 1, ['']),
    object('obj-patcher', 'thispatcher', [780, 730, 70, 22], 1, ['', '']),
    ...DIVIDERS.map(divider),
    ...actions.boxes,
  ];

  boxes.push(...placeMessages(boxes));

  const lines = [
    line('obj-in', 0, 'obj-out', 0), line('obj-in', 1, 'obj-out', 1),
    line('obj-free', 0, 'obj-stop', 0), line('obj-stop', 0, 'obj-node', 0),
    line('obj-node', 0, 'obj-route', 0), line('obj-node', 1, 'obj-life', 0),
    line('obj-route', 0, 'obj-heard', 0),
    line('obj-heard', 3, 'obj-set', 0), line('obj-heard', 2, 'obj-cancel', 0),
    line('obj-heard', 1, 'obj-is-ready', 0), line('obj-heard', 0, 'obj-held', 0),
    line('obj-route', 1, 'obj-browse', 0), line('obj-route', 2, 'obj-lit', 0),
    line('obj-route', 3, 'obj-length', 0), line('obj-length', 0, 'obj-title-length', 0),
    line('obj-route', 4, 'obj-place', 0), line('obj-place', 0, 'obj-write-text', 0),
    line('obj-route', 5, 'obj-picture', 0),
    line('obj-route', 6, 'obj-preview', 0), line('obj-preview', 0, 'obj-node', 0),
    line('obj-has-ended', 0, 'obj-preview-off', 0), line('obj-preview-off', 0, 'obj-preview', 0),
    line('obj-picture', 0, 'obj-clicked', 0), line('obj-clicked', 1, 'obj-is-wide', 0), line('obj-clicked', 0, 'obj-answer', 0), line('obj-answer', 0, 'obj-actions-gate', 1),
    line('obj-is-wide', 0, 'obj-which-width', 0),
    line('obj-which-width', 0, 'obj-widen', 0), line('obj-widen', 1, 'obj-width-wide', 0), line('obj-widen', 0, 'obj-places-wide', 0),
    line('obj-which-width', 1, 'obj-narrow', 0), line('obj-narrow', 1, 'obj-places-narrow', 0), line('obj-narrow', 0, 'obj-width-narrow', 0),
    line('obj-width-wide', 0, 'obj-later', 0), line('obj-width-narrow', 0, 'obj-later', 0), line('obj-later', 0, 'obj-this', 0),
    line('obj-places-wide', 0, 'obj-patcher', 0), line('obj-places-narrow', 0, 'obj-patcher', 0),
    line('obj-is-starting', 0, 'obj-gate', 0), line('obj-is-ready', 0, 'obj-gate', 0), line('obj-has-ended', 0, 'obj-gate', 0),
    line('obj-button', 0, 'obj-gate', 1),
    line('obj-gate', 0, 'obj-wait', 0), line('obj-gate', 1, 'obj-open', 0), line('obj-gate', 2, 'obj-again', 0),
    line('obj-wait', 1, 'obj-held', 1), line('obj-wait', 0, 'obj-waits', 0), line('obj-waits', 0, 'obj-set', 0),
    line('obj-held', 0, 'obj-open', 0), line('obj-open', 0, 'obj-node', 0),
    line('obj-again', 3, 'obj-is-starting', 0), line('obj-again', 2, 'obj-wait', 0),
    line('obj-again', 1, 'obj-timer', 0), line('obj-again', 0, 'obj-start', 0), line('obj-start', 0, 'obj-node', 0),
    line('obj-this', 0, 'obj-timer', 0), line('obj-this', 0, 'obj-state-size', 0), line('obj-state-size', 0, 'obj-state', 0),
    line('obj-this', 0, 'obj-write-size', 0), line('obj-write-size', 0, 'obj-write-text', 0), line('obj-cancel', 0, 'obj-timer', 0),
    line('obj-timer', 0, 'obj-missing', 0), line('obj-timer', 0, 'obj-has-ended', 0), line('obj-missing', 0, 'obj-set', 0),
    line('obj-life', 0, 'obj-error', 0), line('obj-life', 1, 'obj-error', 0), line('obj-life', 2, 'obj-error', 0),
    line('obj-error', 0, 'obj-error-bang', 0), line('obj-error-bang', 0, 'obj-failed', 0),
    line('obj-error-bang', 0, 'obj-has-ended', 0),
    line('obj-failed', 0, 'obj-set', 0),
    line('obj-life', 3, 'obj-ended', 0), line('obj-ended', 0, 'obj-has-ended', 0), line('obj-ended', 0, 'obj-stopped', 0), line('obj-stopped', 0, 'obj-set', 0),
    line('obj-set', 0, 'obj-state', 0),
    ...actions.lines,
  ];

  return {
    patcher: {
      fileversion: 1,
      appversion: { major: 9, minor: 0, revision: 0, architecture: 'x64', modernui: 1 },
      classnamespace: 'box',
      rect: [100, 100, 900, 1120],
      openrect: [0, 0, 0, 169],
      openinpresentation: 1,
      default_fontsize: 10,
      default_fontname: 'Arial Bold',
      gridsize: [8, 8],
      boxes,
      lines,
      parameters: { 'obj-button': ['Open Curve', 'Open Curve', 0], ...actions.names, parameterbanks: {}, inherited_shortname: 1 },
      dependency_cache: [
        { name: 'curve-server.js', bootpath: '.', patcherrelativepath: '.', type: 'TEXT', implicit: 1 },
        { name: 'curve-picture.js', bootpath: '.', patcherrelativepath: '.', type: 'TEXT', implicit: 1 },
        { name: 'curve-preview.js', bootpath: '.', patcherrelativepath: '.', type: 'TEXT', implicit: 1 },
        { name: 'preview-listener.js', bootpath: '.', patcherrelativepath: '.', type: 'TEXT', implicit: 1 },
      ],
      latency: 0,
      is_mpe: 0,
      minimum_live_version: '12.4',
      minimum_max_version: '9',
      project: {
        version: 1, creationdate: 3590052786, modificationdate: 3590052786, viewrect: [0, 0, 300, 500],
        autoorganize: 0, hideprojectwindow: 1, showdependencies: 1, autolocalize: 0,
        contents: { patchers: {} }, layout: {}, searchpath: {}, detailsvisible: 0,
        amxdtype: Buffer.from(DEVICE_TYPES.audio, 'latin1').readUInt32BE(0),
        readonly: 0, devpathtype: 0, devpath: '.', sortmode: 0, viewmode: 0, includepackages: 0,
      },
      autosave: 0,
    },
  };
}

function chunk(name, data) {
  const head = Buffer.alloc(8);
  head.write(name, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data]);
}

/** @param {object} patcher @param {string} type a value of DEVICE_TYPES */
export function buildAmxd(patcher, type = DEVICE_TYPES.audio) {
  const meta = Buffer.alloc(4);
  meta.writeUInt32LE(1); // what Max writes for a device that is not frozen
  const body = Buffer.concat([Buffer.from(JSON.stringify(patcher, null, 2), 'utf8'), Buffer.from([0])]);
  return Buffer.concat([chunk('ampf', Buffer.from(type, 'latin1')), chunk('meta', meta), chunk('ptch', body)]);
}

/** Reads an unfrozen .amxd. Throws if the layout is not what buildAmxd describes. */
export function parseAmxd(bytes) {
  const chunks = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) throw new Error('Unfinished chunk header');
    const name = bytes.toString('latin1', at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    if (at + 8 + length > bytes.length) throw new Error(`Chunk ${name} is cut short`);
    chunks.push({ name, data: bytes.subarray(at + 8, at + 8 + length) });
    at += 8 + length;
  }
  if (chunks.map((c) => c.name).join() !== 'ampf,meta,ptch') throw new Error('Not an unfrozen .amxd file');
  const body = chunks[2].data;
  if (body[body.length - 1] !== 0) throw new Error('The patcher is not ended by a zero byte');
  return {
    type: chunks[0].data.toString('latin1'),
    meta: chunks[1].data.readUInt32LE(0),
    patcher: JSON.parse(body.toString('utf8', 0, body.length - 1)).patcher,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = fileURLToPath(new URL('./Curve.amxd', import.meta.url));
  const bytes = buildAmxd(buildPatcher());
  parseAmxd(bytes);
  writeFileSync(file, bytes);
  console.log(`Wrote ${file} (${bytes.length} bytes)`);
}
