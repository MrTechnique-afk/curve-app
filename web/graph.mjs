/**
 * The graph for one lane: the line with its points, range and locked bars. The bar numbers are on the shared
 * ruler (ruler.mjs). It reports edits through callbacks and draws whatever lane it is given; it keeps no lane data of its own
 * except while a drag is in progress.
 */
import { doesLoop, loopLength } from '../engine/loops.mjs';
import { toPath, valueAt, valueBefore } from '../engine/curve.mjs';
import { movePoint, addPoint, removePoint, bendSegment } from '../engine/lanes.mjs';
import { createStroke, drawInto, movePoints, removePoints } from './edits.mjs';
import { h, s, attr, setText, uid } from './dom.mjs';
import { barLength, formatValue, hitTest, nameOf, positionText, rangeText, snapTime, snapValue, valueCount } from './format.mjs';

/** Space at the left and right of the line, in pixels. The ruler uses the same, so that bars line up. */
export const PAD = 7;
export const GRIP = 20;
const PAD_Y = 5;
/** A narrower part has no room for the words. */
const NO_CLIP_TEXT_WIDTH = 110;
const LONG_PRESS_MS = 550;
const DOUBLE_TAP_MS = 400;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * @param {{
 *   select: (event?:PointerEvent) => void,
 *   isSelected: () => boolean,
 *   points: (points:Array<object>, label:string, final:boolean) => void,
 *   range: (lo:number, hi:number, final:boolean) => void,
 *   cancel: () => void,
 *   say: (text:string) => void,
 * }} on
 */
export function createGraph(on) {
  const helpId = uid('graph-help');
  const patternId = uid('hatch');

  const clipId = uid('clip');
  const plot = s('svg', { class: 'plot', tabindex: 0, role: 'group', 'aria-describedby': helpId });
  const hatch = s('pattern', { id: patternId, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
    s('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: 'hatch' }));
  const area = s('g', { transform: `translate(${PAD} ${PAD_Y})` });
  const outsideTop = s('rect', { class: 'outside' });
  const outsideBottom = s('rect', { class: 'outside' });
  const gridMinor = s('path', { class: 'grid-minor' });
  const gridBar = s('path', { class: 'grid-bar' });
  /** Where the lane starts its loop again. */
  const loopMarks = s('path', { class: 'loop-marks' });
  const locks = s('g');
  /** Bars where Live has no clip to write into. They lie over the line. */
  const noClip = s('g', { class: 'no-clip' });
  const range = s('rect', { class: 'time-range', y: -PAD_Y, visibility: 'hidden' });
  const fill = s('path', { class: 'curve-fill' });
  const levels = s('g', { class: 'levels' });
  const limitHi = s('path', { class: 'limit' });
  const limitLo = s('path', { class: 'limit' });
  const line = s('path', { class: 'curve' });
  const hoverLine = s('path', { class: 'curve hover' });
  const handles = s('path', { class: 'handles' });
  const pickedMarks = s('path', { class: 'picked-points' });
  const marquee = s('rect', { class: 'marquee', visibility: 'hidden' });
  const active = s('circle', { class: 'active-point', r: 5, visibility: 'hidden' });
  const gripHi = s('path', { class: 'grip' });
  const gripLo = s('path', { class: 'grip' });
  const textHi = s('text', { class: 'limit-text', 'text-anchor': 'end' });
  const textLo = s('text', { class: 'limit-text', 'text-anchor': 'end' });
  const clipBox = s('rect', { x: -PAD, y: -PAD_Y });
  // The line is drawn for the whole lane and moved sideways when only part of the lane is shown.
  const wide = s('g', {}, fill, line);
  const inside = s('g', { 'clip-path': `url(#${clipId})` }, range, locks, wide, hoverLine, handles, pickedMarks, noClip, active, marquee);
  area.append(outsideTop, outsideBottom, gridMinor, gridBar, loopMarks, limitHi, limitLo, levels, inside, gripHi, gripLo, textHi, textLo);
  plot.append(s('defs', {}, hatch, s('clipPath', { id: clipId }, clipBox)), area);

  const readout = h('div', { class: 'readout', hidden: true });
  const help = h('p', { id: helpId, class: 'sr-only',
    text: 'Left and right choose a point. Up and down change its value. Alt with left or right moves it in time. Plus and minus bend the line before it. Enter adds a point after it. Delete removes it. Typing a number sets its value. Escape leaves the points.' });
  const el = h('div', { class: 'graph' }, plot, readout, help);

  let lane = null;
  let view = null;
  let width = 0;
  let height = 0;
  let chosen = -1;
  let hover = null;
  let drag = null;
  let lastTap = null;
  /** Points chosen by dragging a box around them, by index. */
  let picked = new Set();
  let stroke = null;
  /** The points this graph sent last. Other points in update() come from elsewhere, such as Undo. */
  let sent = null;
  /** Whether the lane was selected before the finger that is now down touched it. */
  let readyForTouch = false;
  let drawnGrid = '';

  const send = (points, label, final) => { sent = points; on.points(points, label, final); };
  const total = () => view.lengthBeats;
  const innerWidth = () => Math.max(20, width - PAD * 2 - GRIP);
  const innerHeight = () => Math.max(20, height - PAD_Y * 2);
  const span = () => view.to - view.from;
  /** Width of the whole lane at this zoom, and how much of it is to the left of the graph. */
  const fullWidth = () => (innerWidth() * total()) / span();
  const hidden = () => (view.from / total()) * fullWidth();
  const px = (t) => ((t - view.from) / span()) * innerWidth();
  const timeAt = (x) => clamp(view.from + (x / innerWidth()) * span(), 0, total());
  const py = (v) => (1 - v) * innerHeight();

  // --- Drawing ---

  function update(nextLane, nextView) {
    const sameLane = lane && lane.id === nextLane.id;
    if (!sameLane) { chosen = -1; hover = null; }
    // Chosen points are known by position in the list, which only this graph's own changes keep.
    if (!drag && nextLane.points !== lane?.points && nextLane.points !== sent) { picked = new Set(); chosen = -1; hover = null; }
    lane = nextLane;
    view = nextView;
    if (chosen >= lane.points.length) chosen = -1;
    draw();
  }

  function resize() {
    const next = el.clientWidth;
    const nextHeight = plot.clientHeight;
    if (!next || (next === width && nextHeight === height)) return;
    width = next;
    height = nextHeight;
    if (lane) draw();
  }

  function draw() {
    if (!width || !lane) return;
    drawGrid();
    drawLoop();
    drawLocks(lane.lockedRanges);
    drawRange();
    drawLine();
    drawNoClip(view.noClip ?? []);
    drawHandles();
    drawHover();
    const bars = Number((total() / barLength(view.meter)).toFixed(2));
    attr(plot, 'aria-label', `Graph of ${nameOf(lane.target)}, ${lane.points.length} points over ${bars} bars${view.noClip?.length ? `. Not written where there is no audio clip: ${view.noClip.map(({ start, end }) => rangeText(start, end, view.meter)).join('; ')}` : ''}`);
  }

  function drawNoClip(ranges) {
    const [left, right] = [-PAD, innerWidth() + PAD];
    noClip.replaceChildren(...ranges.flatMap(({ start, end }) => {
      const [from, to] = [Math.max(left, px(start)), Math.min(right, px(end))];
      if (to - from < 1) return [];
      const box = s('rect', { x: from, width: to - from, y: -PAD_Y, height: innerHeight() + PAD_Y * 2 });
      return to - from < NO_CLIP_TEXT_WIDTH ? [box] : [box, s('text', { x: (from + to) / 2, y: innerHeight() / 2 + 4, 'text-anchor': 'middle' }, 'No audio clip here')];
    }));
  }

  function drawLine() {
    const d = toPath(lane.points, { width: fullWidth(), height: innerHeight(), lengthBeats: total() });
    attr(line, 'd', d);
    attr(fill, 'd', `${d}V${innerHeight() + PAD_Y}H0Z`);
    attr(wide, 'transform', `translate(${(-hidden()).toFixed(2)} 0)`);
    attr(clipBox, 'width', innerWidth() + PAD * 2);
    attr(clipBox, 'height', innerHeight() + PAD_Y * 2);
  }

  function drawGrid() {
    const signature = [width, height, total(), view.from, view.to, view.meter.num, view.meter.den, view.grid, lane.target.key, lane.target.trackName].join();
    if (signature === drawnGrid) return;
    drawnGrid = signature;
    const [w, hgt] = [innerWidth(), innerHeight()];
    const { minor, bars } = gridLines(view, w);
    const draw = (times) => times.map((t) => `M${px(t).toFixed(2)} ${-PAD_Y}V${hgt + PAD_Y}`).join('');
    attr(gridMinor, 'd', draw(minor));
    attr(gridBar, 'd', draw(bars) + (view.to >= total() - 1e-6 ? `M${w} ${-PAD_Y}V${hgt + PAD_Y}` : ''));
    drawLevels();
  }

  let [markedLane, markedLoop] = [null, 0];
  /** Marks where the line starts again. Bars edited by themselves in an earlier version can make the repeats different, and then there are none. */
  function drawLoop() {
    if (markedLane !== lane) {
      markedLane = lane;
      markedLoop = !lane.follow && doesLoop(lane, view) ? loopLength(lane, total()) : 0;
    }
    const loop = markedLoop;
    const starts = loop ? Array.from({ length: Math.ceil(total() / loop - 1e-6) - 1 }, (_, i) => (i + 1) * loop) : [];
    const seen = starts.filter((t) => px(t) >= 0 && px(t) <= innerWidth());
    // Very short loops would cover the graph with marks.
    attr(loopMarks, 'd', seen.length > innerWidth() / 12 ? '' : seen.map((t) => `M${px(t).toFixed(2)} ${-PAD_Y}V${innerHeight() + PAD_Y}`).join(''));
  }

  /** Names of the values of a stepped parameter, on their own height. */
  function drawLevels() {
    const steps = valueCount(lane.target);
    if (!steps) { levels.replaceChildren(); return; }
    const gap = innerHeight() / (steps - 1);
    const every = Math.max(1, Math.ceil(13 / gap));
    const nodes = [];
    for (let i = 0; i < steps; i++) {
      const y = py(i / (steps - 1));
      if (gap >= 5) nodes.push(s('path', { d: `M0 ${y}H${innerWidth()}` }));
      if (i % every === 0) nodes.push(s('text', { x: 3, y: clamp(y + 3.5, 9, innerHeight() - 1), text: formatValue(lane.target, i / (steps - 1)) }));
    }
    levels.replaceChildren(...nodes);
  }

  function drawLocks(ranges) {
    const plotRects = [];
    for (const { start, end } of ranges) {
      const box = { x: px(start), width: Math.max(1, px(end) - px(start)) };
      if (box.x > innerWidth() + PAD || box.x + box.width < -PAD) continue;
      const tall = { y: -PAD_Y, height: innerHeight() + PAD_Y * 2 };
      plotRects.push(s('rect', { ...box, ...tall, class: 'lock-fill' }));
      plotRects.push(s('rect', { ...box, ...tall, fill: `url(#${patternId})` }));
    }
    locks.replaceChildren(...plotRects);
    const chosenTime = view.range;
    attr(range, 'visibility', chosenTime ? 'visible' : 'hidden');
    if (chosenTime) {
      attr(range, 'x', px(chosenTime.start)); attr(range, 'width', Math.max(1, px(chosenTime.end) - px(chosenTime.start)));
      attr(range, 'height', innerHeight() + PAD_Y * 2);
    }
  }

  function drawRange() {
    const { lo, hi } = lane.recipe;
    const [w, hgt] = [innerWidth(), innerHeight()];
    const [yHi, yLo] = [py(hi), py(lo)];
    for (const [rect, y, size] of [[outsideTop, -PAD_Y, yHi + PAD_Y], [outsideBottom, yLo, hgt - yLo + PAD_Y]]) {
      attr(rect, 'y', y); attr(rect, 'width', w); attr(rect, 'height', Math.max(0, size));
    }
    attr(limitHi, 'd', `M0 ${yHi}H${w}`);
    attr(limitLo, 'd', `M0 ${yLo}H${w}`);
    attr(gripHi, 'd', `M${w + 3} ${yHi}l8 -6h7v12h-7z`);
    attr(gripLo, 'd', `M${w + 3} ${yLo}l8 -6h7v12h-7z`);
    const grips = on.isSelected() ? 'visible' : 'hidden';
    for (const mark of [gripHi, limitHi, limitLo]) attr(mark, 'visibility', grips);
    attr(gripLo, 'visibility', grips);
    const dragging = drag?.hit?.kind === 'limit' || hover?.kind === 'limit';
    // In a low lane the two values would cover the line and each other.
    const room = height >= 70 && on.isSelected();
    const showHi = dragging || (room && hi < 0.999);
    const showLo = dragging || (room && lo > 0.001);
    attr(textHi, 'visibility', showHi ? 'visible' : 'hidden');
    attr(textLo, 'visibility', showLo ? 'visible' : 'hidden');
    if (showHi) { setText(textHi, formatValue(lane.target, hi)); attr(textHi, 'x', w - 4); attr(textHi, 'y', yHi < 14 ? yHi + 12 : yHi - 4); }
    if (showLo) { setText(textLo, formatValue(lane.target, lo)); attr(textLo, 'x', w - 4); attr(textLo, 'y', yLo > hgt - 14 ? yLo - 4 : yLo + 12); }
  }

  /** Points are only shown on selected lanes, so that many lanes stay easy to read. */
  function drawHandles() {
    const visible = on.isSelected() ? lane.points.map((point, i) => ({ point, i })).filter(({ point }) => px(point.t) >= -PAD && px(point.t) <= innerWidth() + PAD) : [];
    const spacing = innerWidth() / Math.max(1, visible.length);
    const r = spacing < 8 ? 1.75 : 2.75;
    const dot = ({ point }, size) => `M${(px(point.t) - size).toFixed(2)} ${py(point.v).toFixed(2)}a${size} ${size} 0 1 0 ${2 * size} 0a${size} ${size} 0 1 0 ${-2 * size} 0`;
    attr(handles, 'd', visible.map((p) => dot(p, r)).join(''));
    attr(pickedMarks, 'd', visible.filter(({ i }) => picked.has(i)).map((p) => dot(p, r + 1)).join(''));
  }

  function drawHover() {
    const index = drag?.hit?.kind === 'point' ? drag.hit.index : hover?.kind === 'point' ? hover.index : chosen;
    const point = lane.points[index];
    attr(active, 'visibility', point ? 'visible' : 'hidden');
    if (point) { attr(active, 'cx', px(point.t)); attr(active, 'cy', py(point.v)); }
    const segment = drag?.hit?.kind === 'segment' ? drag.hit.index : hover?.kind === 'segment' ? hover.index : -1;
    attr(hoverLine, 'd', segment > 0 && lane.points[segment] ? segmentPath(segment) : '');
    attr(limitHi, 'class', isLimit('hi') ? 'limit on' : 'limit');
    attr(limitLo, 'class', isLimit('lo') ? 'limit on' : 'limit');
  }

  const isLimit = (which) => (drag?.hit || hover)?.kind === 'limit' && (drag?.hit || hover).which === which;

  function segmentPath(index) {
    const [a, b] = [lane.points[index - 1], lane.points[index]];
    const count = b.join === 'bend' ? 24 : 1;
    let d = `M${px(a.t)} ${py(a.v)}`;
    for (let i = 1; i <= count; i++) {
      const t = a.t + ((b.t - a.t) * i) / count;
      d += `L${px(t).toFixed(2)} ${py(i === count ? valueBefore(lane.points, b.t) : valueAt(lane.points, t)).toFixed(2)}`;
    }
    return d;
  }

  function showReadout(text, x, y) {
    readout.hidden = false;
    setText(readout, text);
    const left = clamp(x + PAD - readout.offsetWidth / 2, 0, width - readout.offsetWidth);
    // Above the pointer, over the lane above if need be. The first lane has the ruler there.
    const above = y + PAD_Y - readout.offsetHeight - 10;
    readout.style.transform = `translate(${Math.round(left)}px, ${Math.round(above < -height * 0.4 ? y + PAD_Y + 14 : above)}px)`;
  }
  const hideReadout = () => { readout.hidden = true; };

  const where = (t) => positionText(t, view.meter);
  const describe = (index) => {
    const point = lane.points[index];
    return point ? `${where(point.t)}  ${formatValue(lane.target, point.v)}` : '';
  };

  // --- Pointer ---

  function locate(event) {
    const box = plot.getBoundingClientRect();
    return { x: event.clientX - box.left - PAD, y: event.clientY - box.top - PAD_Y };
  }

  function find({ x, y }, touch) {
    const { lo, hi } = lane.recipe;
    if (x > innerWidth() + PAD) {
      const [toHi, toLo] = [Math.abs(py(hi) - y), Math.abs(py(lo) - y)];
      if (Math.min(toHi, toLo) > (touch ? 22 : 9)) return null;
      return { kind: 'limit', which: toHi < toLo || (toHi === toLo && y < py(hi)) ? 'hi' : 'lo' };
    }
    // The dashed lines themselves are not dragged: in a low lane they are too close to everything else.
    const hit = hitTest(lane.points, x + hidden(), y, { width: fullWidth(), height: innerHeight(), lengthBeats: total(), lo, hi, reach: touch ? 18 : 7, valueAt });
    return hit?.kind === 'limit' ? null : hit;
  }

  /** With touch, a lane has to be selected before its line can be edited, so scrolling the page never changes it. */
  const canTouch = (touch) => !touch || readyForTouch;

  plot.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    if (event.touches.length === 1 && canTouch(true) && !lane.locked && (view.tool !== 'point' || find(locate(touch), true))) event.preventDefault();
  }, { passive: false });

  plot.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !lane) return;
    const touch = event.pointerType !== 'mouse';
    const at = locate(event);
    const wasSelected = on.isSelected();
    readyForTouch = wasSelected;
    // A finger on another lane may be about to scroll, so that lane is only selected when the finger lifts.
    if (event.pointerType === 'touch' && !wasSelected) { drag = { hit: null, start: at, lane, moved: false, touch, id: event.pointerId, selects: true }; return; }
    const editable = canTouch(touch) && !lane.locked;
    on.select(event);
    plot.focus({ preventScroll: true });
    if (!on.isSelected()) return;
    if (lane.locked) { on.say('This lane is locked. Unlock it to change it.'); return; }
    if (!editable && !wasSelected) return;
    const hit = find(at, touch);
    if (view.tool !== 'point' && hit?.kind !== 'limit') { startStroke(at, event); return; }
    drag = { hit, start: at, lane, moved: false, touch, id: event.pointerId };
    if (hit?.kind !== 'point' || !picked.has(hit.index)) picked = new Set();
    // A box around points needs a mouse or pen. With touch, the same movement scrolls the page.
    if (!hit && event.pointerType !== 'touch') { drag.box = true; plot.setPointerCapture(event.pointerId); }
    if (hit?.kind === 'point') { chosen = hit.index; showReadout(describe(chosen), px(lane.points[chosen].t), py(lane.points[chosen].v)); }
    else if (hit) chosen = -1;
    if (hit) {
      plot.setPointerCapture(event.pointerId);
      if (touch && hit.kind === 'point') drag.timer = setTimeout(() => longPress(hit.index), LONG_PRESS_MS);
    }
    drawHandles();
    drawHover();
  });

  plot.addEventListener('pointermove', (event) => {
    if (!lane) return;
    const at = locate(event);
    if (stroke) { if (event.pointerId === stroke.id) moveStroke(event); return; }
    if (!drag) {
      if (event.pointerType === 'mouse') hoverAt(at);
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(at.x - drag.start.x, at.y - drag.start.y) < (drag.touch ? 6 : 3)) return;
    drag.moved = true;
    clearTimeout(drag.timer);
    if (drag.hit) dragTo(at, event, false);
    else if (drag.box) dragBox(at);
  });

  plot.addEventListener('pointerup', (event) => {
    if (stroke) { if (event.pointerId === stroke.id) endStroke(); return; }
    if (!drag || event.pointerId !== drag.id) return;
    clearTimeout(drag.timer);
    const at = locate(event);
    const { moved, hit, done, selects } = drag;
    if (selects) { drag = null; if (!moved) { on.select(event); plot.focus({ preventScroll: true }); } return; }
    if (moved && hit && !done) dragTo(at, event, true);
    drag = null;
    // Locked bars can make the result differ from what was sent, and then the positions no longer fit.
    if (moved && hit && lane.points !== sent && hit.kind !== 'limit') { picked = new Set(); chosen = -1; drawHandles(); }
    attr(marquee, 'visibility', 'hidden');
    if (!moved && !done) tap(at, hit, event);
    if (event.pointerType !== 'mouse') hideReadout();
    drawRange();
    drawHover();
  });

  plot.addEventListener('pointercancel', () => {
    if (stroke) { stroke = null; on.cancel(); hideReadout(); return; }
    if (!drag) return;
    clearTimeout(drag.timer);
    const { moved, done, box } = drag;
    drag = null;
    attr(marquee, 'visibility', 'hidden');
    if (moved && !done && !box) on.cancel();
    hideReadout();
    drawHover();
  });

  plot.addEventListener('pointerleave', () => { if (!drag) { hover = null; hideReadout(); drawRange(); drawHover(); } });

  function hoverAt(at) {
    const found = lane.locked ? null : find(at, false);
    const drawing = view.tool !== 'point' && !lane.locked && found?.kind !== 'limit';
    const next = drawing ? null : found;
    hover = next;
    plot.style.cursor = drawing ? 'crosshair' : !next ? 'default' : next.kind === 'point' ? 'move' : 'ns-resize';
    if (next?.kind === 'point') showReadout(describe(next.index), px(lane.points[next.index].t), py(lane.points[next.index].v));
    else if (at.x >= 0 && at.x <= innerWidth()) {
      const t = timeAt(at.x);
      showReadout(`${where(t)}  ${formatValue(lane.target, valueAt(lane.points, t))}`, at.x, py(valueAt(lane.points, t)));
    } else hideReadout();
    drawRange();
    drawHover();
  }

  function dragTo(at, event, final) {
    const { hit, start } = drag;
    const original = drag.lane.points;
    if (hit.kind === 'limit') return dragLimit(at, hit.which, final);
    if (hit.kind === 'point') {
      const free = event.metaKey || event.ctrlKey || event.altKey;
      const point = original[hit.index];
      const grid = view.snap !== free ? view.grid : 0;
      const wanted = event.shiftKey || Math.abs(at.x - start.x) < 3 ? point.t
        : snapTime(clamp(point.t + ((at.x - start.x) / innerWidth()) * span(), 0, total()), grid, total());
      const v = snapValue(lane.target, point.v - (at.y - start.y) / innerHeight());
      const together = picked.size > 1 && picked.has(hit.index);
      const points = together ? movePoints(original, picked, { dt: wanted - point.t, dv: v - point.v }) : movePoint(original, hit.index, { t: wanted, v });
      send(points, together ? 'Moved points' : 'Moved a point', final);
      showReadout(describe(hit.index), px(points[hit.index].t), py(points[hit.index].v));
      return;
    }
    const { points, text } = pull(original, hit.index, (start.y - at.y) / innerHeight());
    send(points, text.startsWith('Bend') ? 'Bent the line' : 'Moved the line', final);
    showReadout(text, px((original[hit.index - 1].t + original[hit.index].t) / 2), at.y);
  }

  /** Drag over an empty part of the graph to choose the points in a box. */
  function dragBox(at) {
    const [left, right] = [Math.min(at.x, drag.start.x), Math.max(at.x, drag.start.x)];
    const [top, bottom] = [Math.min(at.y, drag.start.y), Math.max(at.y, drag.start.y)];
    for (const [name, value] of Object.entries({ x: left, y: top, width: right - left, height: bottom - top, visibility: 'visible' })) attr(marquee, name, value);
    picked = new Set(lane.points.flatMap(({ t, v }, i) => (px(t) >= left && px(t) <= right && py(v) >= top && py(v) <= bottom ? [i] : [])));
    chosen = picked.size ? Math.min(...picked) : -1;
    drawHandles();
    drawHover();
  }

  // --- Drawing with the pointer ---

  function startStroke(at, event) {
    const stepped = valueCount(lane.target) > 0;
    // Stepped parameters have no lines between their values, so they are always drawn in steps.
    const steps = view.tool === 'steps' || stepped;
    const step = steps ? view.grid : span() / innerWidth();
    stroke = { id: event.pointerId, lane, steps, paint: createStroke({ step, steps }) };
    chosen = -1;
    picked = new Set();
    plot.setPointerCapture(event.pointerId);
    moveStroke(event);
  }

  function moveStroke(event) {
    const all = event.getCoalescedEvents?.() ?? [];
    for (const one of all.length ? all : [event]) {
      const { x, y } = locate(one);
      stroke.paint.add(timeAt(x), snapValue(lane.target, clamp(1 - y / innerHeight(), 0, 1)));
    }
    showStroke(false);
    const { x, y } = locate(event);
    showReadout(`${where(timeAt(x))}  ${formatValue(lane.target, clamp(1 - y / innerHeight(), 0, 1))}`, x, y);
  }

  function showStroke(final) {
    const points = drawInto(stroke.lane, { lengthBeats: total(), meter: view.meter }, stroke.paint.result(total()), view.range);
    if (points !== stroke.lane.points) stroke.inside = true;
    send(points, stroke.steps ? 'Drew steps' : 'Drew a line', final);
  }

  function endStroke() {
    showStroke(true);
    if (view.range && !stroke.inside) on.say('Nothing was drawn. Draw in the chosen bars, or clear them first.');
    stroke = null;
    hideReadout();
  }

  /** Drag a line up or down. A ramp bends. A level part has nothing to bend, so it moves. */
  function pull(points, index, amount) {
    const [from, to] = [points[index - 1], points[index]];
    if (to.join !== 'hold' && Math.abs(from.v - to.v) > 0.004) {
      let bend = clamp((to.join === 'bend' ? to.bend : 0) + amount * 2, -1, 1);
      if (Math.abs(bend) < 0.04) bend = 0;
      bend = Math.round(bend * 100) / 100;
      return { points: bendSegment(points, index, bend), text: `Bend ${bend < 0 ? '−' : ''}${Math.round(Math.abs(bend) * 100)}%` };
    }
    const v = snapValue(lane.target, from.v + amount);
    let moved = movePoint(points, index - 1, { v });
    if (to.join !== 'hold' || index === points.length - 1) moved = movePoint(moved, index, { v });
    return { points: moved, text: formatValue(lane.target, v) };
  }

  function dragLimit(at, which, final) {
    const { recipe } = drag.lane;
    const v = snapValue(lane.target, 1 - at.y / innerHeight());
    const lo = which === 'lo' ? Math.min(v, recipe.hi) : recipe.lo;
    const hi = which === 'hi' ? Math.max(v, recipe.lo) : recipe.hi;
    on.range(lo, hi, final);
    hideReadout();
  }

  function tap(at, hit, event) {
    const now = event.timeStamp;
    const second = lastTap && now - lastTap.now < DOUBLE_TAP_MS && Math.hypot(at.x - lastTap.x, at.y - lastTap.y) < 14;
    if (!second) { lastTap = { now, ...at }; return; }
    lastTap = null;
    if (hit?.kind === 'point') return remove(hit.index);
    if (at.x > innerWidth() + PAD) return;
    const free = event.metaKey || event.ctrlKey || event.altKey;
    const t = snapTime(timeAt(at.x), view.snap !== free ? view.grid : 0, total());
    add(t, snapValue(lane.target, 1 - at.y / innerHeight()));
  }

  function longPress(index) {
    if (!drag || drag.moved) return;
    drag.done = true;
    remove(index);
    hideReadout();
  }

  // --- Changes shared by pointer and keyboard ---

  function add(t, v) {
    const points = addPoint(lane.points, { t, v });
    chosen = points.findLastIndex((p) => Math.abs(p.t - t) < 0.001);
    send(points, 'Added a point', true);
  }

  function remove(index) {
    if (index <= 0 || index >= lane.points.length - 1) {
      on.say('The first and last points cannot be removed. They can be moved up and down.');
      return;
    }
    const points = removePoint(lane.points, index);
    chosen = -1;
    hover = null;
    send(points, 'Removed a point', true);
    on.say('Point removed. Undo brings it back.');
  }

  function removePicked() {
    const points = removePoints(lane.points, picked);
    const removed = lane.points.length - points.length;
    [picked, chosen, hover] = [new Set(), -1, null];
    if (removed) send(points, 'Removed points', true);
    on.say(removed ? `${removed} points removed. Undo brings them back.` : 'The first and last points cannot be removed.');
  }

  /** Asks for the value of the chosen points. @param {string} [typed] the first digit, when that is what opened the question */
  async function typeValue(typed) {
    if (chosen < 0) { on.say('Click a point first. Then you can type its value.'); return; }
    if (lane.locked) { on.say('This lane is locked. Unlock it to change it.'); return; }
    const [{ points }, indexes] = [lane, new Set([...picked, chosen])];
    const v = await on.askValue(points[chosen].v, typed);
    if (v === null) return;
    if (lane.points !== points) { on.say('The lane changed meanwhile, so nothing was set.'); return; }
    send(points.map((p, i) => (indexes.has(i) ? { ...p, v: snapValue(lane.target, v) } : p)), 'Typed a value', true);
  }

  plot.addEventListener('keydown', (event) => {
    if (!lane || event.metaKey || event.ctrlKey) return;
    const { key } = event;
    if (key === 'Escape' && (chosen >= 0 || picked.size)) { event.preventDefault(); event.stopPropagation(); chosen = -1; picked = new Set(); hideReadout(); drawHandles(); drawHover(); return; }
    const last = lane.points.length - 1;
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && !event.altKey) {
      handled();
      on.select();
      picked = new Set();
      chosen = clamp(chosen < 0 ? 0 : chosen + (key === 'ArrowRight' ? 1 : -1), 0, last);
      drawHover();
      showReadout(describe(chosen), px(lane.points[chosen].t), py(lane.points[chosen].v));
      on.say(`Point ${chosen + 1} of ${last + 1}: ${describe(chosen)}`);
      return;
    }
    if (chosen >= 0 && !event.altKey && /^[\d.]$/.test(key)) { handled(); typeValue(key); return; }
    if (chosen < 0 || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace', 'Enter', '+', '=', '-'].includes(key)) return;
    handled();
    if (lane.locked) { on.say('This lane is locked. Unlock it to change it.'); return; }
    const point = lane.points[chosen];
    if (key === 'Delete' || key === 'Backspace') { hideReadout(); return picked.size > 1 ? removePicked() : remove(chosen); }
    if (key === 'Enter') {
      const next = lane.points[Math.min(last, chosen + 1)];
      const before = lane.points[Math.min(last - 1, chosen)];
      const t = snapTime((before.t + next.t) / 2, view.snap ? view.grid : 0, total());
      if (t > before.t && t < next.t) add(t, snapValue(lane.target, valueAt(lane.points, t)));
      else on.say('There is no room for a point on this grid. Turn off snap to place it freely.');
      return;
    }
    if (key === '+' || key === '=' || key === '-') {
      if (chosen === 0) return;
      const { points } = pull(lane.points, chosen, key === '-' ? -0.05 : 0.05);
      send(points, 'Bent the line', true);
      return;
    }
    const steps = valueCount(lane.target);
    const size = steps ? 1 / (steps - 1) : event.shiftKey ? 0.001 : 0.01;
    const grid = view.snap ? view.grid : 0.01;
    if (picked.size > 1) {
      const [dt, dv] = [key === 'ArrowRight' ? grid : key === 'ArrowLeft' ? -grid : 0, key === 'ArrowUp' ? size : key === 'ArrowDown' ? -size : 0];
      send(movePoints(lane.points, picked, { dt, dv }), 'Moved points', true);
      return;
    }
    const to = key === 'ArrowUp' ? { v: snapValue(lane.target, point.v + size) }
      : key === 'ArrowDown' ? { v: snapValue(lane.target, point.v - size) }
        : { t: point.t + (key === 'ArrowRight' ? grid : -grid) };
    send(movePoint(lane.points, chosen, to), 'Moved a point', true);
    showReadout(describe(chosen), px(lane.points[chosen].t), py(lane.points[chosen].v));
  });
  plot.addEventListener('blur', () => { hideReadout(); });

  const observer = new ResizeObserver(resize);
  observer.observe(el);
  observer.observe(plot);
  return { el, update, typeValue, destroy: () => observer.disconnect() };
}

/**
 * Times of the grid lines and bar lines in view, leaving out lines that would be too close together.
 * @param {{from:number, to:number, lengthBeats:number, meter:object, grid:number}} view
 */
export function gridLines(view, width) {
  const { from, to, lengthBeats, meter, grid } = view;
  const perBeat = width / (to - from);
  const bar = barLength(meter);
  const step = [grid, 4 / meter.den, bar].find((x) => x && x * perBeat >= 7) || 0;
  const lineEvery = Math.max(1, 2 ** Math.ceil(Math.log2(5 / (bar * perBeat))));
  const times = (size) => {
    const list = [];
    for (let i = Math.max(0, Math.ceil(from / size - 1e-6)); i * size <= to + 1e-6 && i * size < lengthBeats - 1e-6; i++) list.push(i * size);
    return list;
  };
  return { minor: step && step < bar ? times(step) : [], bars: times(bar * lineEvery) };
}
