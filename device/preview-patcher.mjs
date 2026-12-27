/**
 * The part of the device that moves knobs for Preview, as Max objects for build-amxd.mjs. `curve-preview.js` tells it what to do.
 *
 *   Live's position -> [+~ offset] -> [%~ loop] -> [*~ values per beat] -> [clip~] -> [index~ the line] -> [live.remote~ the knob]
 *
 * All of it runs at audio rate, so the knobs do not wait for Live's or Max's slower work.
 */
export const SLOTS = 32;
/** Values in the buffer of one slot: 32 bars of 4/4 with 240 for each beat. Longer lanes get fewer for each beat. */
export const FRAMES = 30720;
const NAME = '---curve-preview-';
const POSITION_MS = 20;

const signal = (count) => Array(count).fill('signal');
function object(id, text, rect, inlets, outlets, extra = {}) {
  return { box: { id, maxclass: 'newobj', text, patching_rect: rect, numinlets: inlets, numoutlets: outlets.length, ...(outlets.length ? { outlettype: outlets } : {}), ...extra } };
}
const line = (from, outlet, to, inlet) => ({ patchline: { source: [from, outlet], destination: [to, inlet] } });
const inlet = (id, index, x) => ({ box: { id, maxclass: 'inlet', index, numinlets: 0, numoutlets: 1, outlettype: [''], patching_rect: [x, 20, 30, 30] } });
const outlet = (id, index, x) => ({ box: { id, maxclass: 'outlet', index, numinlets: 1, numoutlets: 0, patching_rect: [x, 400, 30, 30] } });

function patcher(boxes, lines, rect) {
  return {
    patcher: {
      fileversion: 1, appversion: { major: 9, minor: 0, revision: 0, architecture: 'x64', modernui: 1 }, classnamespace: 'box', rect, boxes, lines,
    },
  };
}

/** One slot: what reaches it is `<word> <value>`. */
function slot(n) {
  const x = 40 + ((n - 1) % 8) * 460;
  const y = 120 + Math.floor((n - 1) / 8) * 330;
  const id = (part) => `slot-${n}-${part}`;
  return {
    boxes: [
      object(id('route'), 'route offset loop rate last smoothing id', [x, y, 260, 22], 7, ['', '', '', '', '', '', '']),
      object(id('offset'), '+~ 0.', [x, y + 40, 50, 22], 2, signal(1)),
      object(id('loop'), '%~ 16.', [x, y + 70, 50, 22], 2, signal(1)),
      object(id('rate'), '*~ 240.', [x, y + 100, 50, 22], 2, signal(1)),
      object(id('clip'), `clip~ 0. ${FRAMES - 1}.`, [x, y + 130, 110, 22], 3, signal(1)),
      object(id('line'), `index~ ${NAME}${n}`, [x, y + 160, 170, 22], 2, signal(1)),
      object(id('buffer'), `buffer~ ${NAME}${n} @samps ${FRAMES}`, [x + 180, y + 160, 250, 22], 1, ['float', 'bang']),
      object(id('smoothing'), 'prepend smoothing', [x + 180, y + 40, 110, 22], 1, ['']),
      object(id('id'), 'prepend id', [x + 300, y + 40, 80, 22], 1, ['']),
      // The link is never saved in the Set: after a crash nothing holds a knob, and letting go is not a step in Undo.
      object(id('remote'), 'live.remote~ @normalized 1', [x, y + 190, 170, 22], 2, [''], { saved_object_attributes: { _persistence: 0, normalized: 1, smoothing: 3.0 } }),
    ],
    lines: [
      line(id('route'), 0, id('offset'), 1), line(id('route'), 1, id('loop'), 1), line(id('route'), 2, id('rate'), 1), line(id('route'), 3, id('clip'), 2),
      line(id('route'), 4, id('smoothing'), 0), line(id('smoothing'), 0, id('remote'), 0),
      line(id('route'), 5, id('id'), 0), line(id('id'), 0, id('remote'), 1),
      line(id('offset'), 0, id('loop'), 0), line(id('loop'), 0, id('rate'), 0), line(id('rate'), 0, id('clip'), 0),
      line(id('clip'), 0, id('line'), 0), line(id('line'), 0, id('remote'), 0),
    ],
  };
}

function slotsPatcher() {
  const slots = Array.from({ length: SLOTS }, (_, i) => slot(i + 1));
  const numbers = slots.map((_, i) => i + 1);
  return patcher([
    inlet('in-orders', 1, 40), inlet('in-position', 2, 400),
    object('orders', `route ${numbers.join(' ')}`, [40, 70, 600, 22], SLOTS + 1, Array(SLOTS + 1).fill('')),
    ...slots.flatMap(({ boxes }) => boxes),
  ], [
    line('in-orders', 0, 'orders', 0),
    ...numbers.flatMap((n) => [line('orders', n - 1, `slot-${n}-route`, 0), line('in-position', 0, `slot-${n}-offset`, 0)]),
    ...slots.flatMap(({ lines }) => lines),
  ], [60, 60, 1200, 800]);
}

/**
 * `p "Curve preview"`: messages for curve-preview.js go into its inlet, and `preview held <n>`, `preview state <playing> <inside>`
 * and `preview lost <slot>` come out, for curve-server.js.
 */
export function previewBox(id, rect) {
  const inside = patcher([
    inlet('in', 1, 40), outlet('out', 1, 300),
    object('script', `js curve-preview.js ${NAME}`, [40, 200, 200, 22], 1, ['', '', '']),
    object('say', 'prepend preview', [300, 260, 110, 22], 1, ['']),
    // Live's own position, a few hundred times a second: outlet 1 is whether it plays, and outlet 7 is the position in beats.
    object('sync', 'plugsync~', [500, 60, 220, 22], 1, ['int', 'int', 'int', 'float', 'list', 'float', 'float', 'int', 'int']),
    object('plays', 'change', [500, 110, 50, 22], 1, ['', 'int', 'int']),
    object('running', 'prepend running', [500, 140, 100, 22], 1, ['']),
    object('slower', `speedlim ${POSITION_MS}`, [640, 110, 70, 22], 2, ['']),
    object('position', 'prepend position', [640, 140, 100, 22], 1, ['']),
    object('beats', 'sig~ 0.', [760, 110, 50, 22], 1, signal(1)),
    // While Preview is off, the slots take no processor time.
    object('is-on', '== 0', [220, 240, 40, 22], 2, ['int']),
    object('rest', 'mute~', [220, 270, 45, 22], 1, ['']),
    object('slots', 'p slots', [40, 320, 60, 22], 2, [], slotsPatcher()),
  ], [
    line('in', 0, 'script', 0),
    line('script', 0, 'slots', 0), line('script', 1, 'say', 0), line('say', 0, 'out', 0),
    line('script', 2, 'is-on', 0), line('is-on', 0, 'rest', 0), line('rest', 0, 'slots', 0),
    line('sync', 0, 'plays', 0), line('plays', 0, 'running', 0), line('running', 0, 'script', 0),
    line('sync', 6, 'slower', 0), line('slower', 0, 'position', 0), line('position', 0, 'script', 0),
    line('sync', 6, 'beats', 0), line('beats', 0, 'slots', 1),
  ], [60, 60, 900, 500]);
  return object(id, 'p "Curve preview"', rect, 1, [''], inside);
}
