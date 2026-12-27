/**
 * The bar numbers above all lanes, and the scroll bar below them. Dragging along the numbers chooses
 * a stretch of bars; the page then limits Generate and Edit to it.
 */
import { attr, h, s } from './dom.mjs';
import { GRIP, PAD } from './graph.mjs';
import { panView } from './edits.mjs';
import { barLength, labelEvery, positionText, rangeText } from './format.mjs';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * @param {{range:(range:{start:number,end:number}|null) => void, view:(view:{from:number,to:number}) => void}} on
 */
export function createRuler(on) {
  const svg = s('svg', { class: 'ruler', tabindex: 0, role: 'group' });
  const chosen = s('rect', { class: 'ruler-range', y: 0, height: '100%', visibility: 'hidden' });
  const marks = s('g', { class: 'ruler-marks' });
  svg.append(s('title', { text: 'Drag along the bar numbers to choose bars. Generate and Edit then change only those bars.' }), chosen, marks);
  const thumb = h('div', { class: 'scroll-thumb' });
  const scroll = h('div', { class: 'scroll-bar', title: 'Drag to move along the bars' }, thumb);

  let shown = null;
  let width = 0;
  let height = 22;
  let drag = null;

  const inner = () => Math.max(20, width - PAD * 2 - GRIP);
  const span = () => shown.to - shown.from;
  const px = (t) => ((t - shown.from) / span()) * inner() + PAD;

  /** @param {{from:number, to:number, lengthBeats:number, meter:object, range:object|null}} next */
  function update(next) {
    shown = next;
    draw();
  }

  function draw() {
    if (!width || !shown) return;
    const { from, to, lengthBeats, meter, range } = shown;
    const bar = barLength(meter);
    const every = labelEvery((inner() / span()) * bar);
    const nodes = [];
    const first = Math.max(0, Math.floor(from / bar / every) * every);
    for (let i = first; i * bar < Math.min(to, lengthBeats) - 1e-6; i += every) {
      const x = px(i * bar);
      if (x < PAD - 1) continue;
      nodes.push(s('path', { d: `M${x.toFixed(2)} ${height - 8}V${height}` }), s('text', { x: x + 4, y: height / 2 + 4, text: i + 1 }));
    }
    // Zoomed in to less than two bars, the beats get numbers too.
    const beat = 4 / meter.den;
    if (span() <= bar * 2) {
      for (let i = Math.ceil(from / beat); i * beat < Math.min(to, lengthBeats) - 1e-6; i++) {
        if (i % meter.num) nodes.push(s('text', { class: 'ruler-beat', x: px(i * beat) + 4, y: height / 2 + 4, text: positionText(i * beat, meter).replace('|', '.') }));
      }
    }
    marks.replaceChildren(...nodes);
    attr(chosen, 'visibility', range ? 'visible' : 'hidden');
    if (range) {
      const left = clamp(px(range.start), 0, width);
      attr(chosen, 'x', left);
      attr(chosen, 'width', Math.max(0, clamp(px(range.end), 0, width) - left));
    }
    attr(svg, 'aria-label', `Bars. ${range ? `${rangeText(range.start, range.end, meter)} chosen` : 'None chosen'}. Left and right choose a bar, Shift with left and right chooses more, Escape clears.`);
    const all = span() >= lengthBeats - 1e-6;
    scroll.hidden = all;
    thumb.style.left = `${(from / lengthBeats) * 100}%`;
    thumb.style.width = `${(span() / lengthBeats) * 100}%`;
  }

  const barAt = (event) => {
    const x = event.clientX - svg.getBoundingClientRect().left - PAD;
    const { lengthBeats, meter } = shown;
    const bar = barLength(meter);
    return clamp(Math.floor((shown.from + (x / inner()) * span()) / bar), 0, Math.ceil(lengthBeats / bar - 1e-6) - 1);
  };
  const bars = (a, b) => {
    const bar = barLength(shown.meter);
    return { start: Math.min(a, b) * bar, end: Math.min(shown.lengthBeats, (Math.max(a, b) + 1) * bar) };
  };

  svg.addEventListener('mousedown', (event) => event.preventDefault());
  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !shown) return;
    const first = barAt(event);
    const { start, end } = bars(first, first);
    // A second click on the only chosen bar clears it.
    const again = shown.range && Math.abs(shown.range.start - start) < 1e-6 && Math.abs(shown.range.end - end) < 1e-6;
    drag = { first: event.shiftKey && shown.range ? Math.round(shown.range.start / barLength(shown.meter)) : first, again, moved: false };
    svg.setPointerCapture(event.pointerId);
    on.range(bars(drag.first, first));
  });
  svg.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const last = barAt(event);
    if (last !== drag.first) drag.moved = true;
    on.range(bars(drag.first, last));
  });
  svg.addEventListener('pointerup', () => {
    if (drag?.again && !drag.moved) on.range(null);
    drag = null;
  });
  svg.addEventListener('pointercancel', () => { drag = null; });
  // Choosing bars can move the page. Without this, the click that follows a touch would press whatever is there then.
  svg.addEventListener('touchend', (event) => { if (event.cancelable) event.preventDefault(); });
  svg.addEventListener('keydown', (event) => {
    if (!shown || event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const bar = barLength(shown.meter);
    const last = Math.ceil(shown.lengthBeats / bar - 1e-6) - 1;
    if (!shown.range) { on.range(bars(0, 0)); return; }
    const from = Math.round(shown.range.start / bar);
    const to = Math.ceil(shown.range.end / bar - 1e-6) - 1;
    if (event.shiftKey) on.range(bars(from, clamp(to + step, from, last)));
    else { const next = clamp((step > 0 ? to : from) + step, 0, last); on.range(bars(next, next)); }
  });

  let grab = null;
  scroll.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !shown) return;
    const box = scroll.getBoundingClientRect();
    const time = ((event.clientX - box.left) / box.width) * shown.lengthBeats;
    // Pressing beside the handle brings that place to the middle first.
    const view = event.target === thumb ? shown : panView(shown, time - (shown.from + shown.to) / 2, shown.lengthBeats);
    grab = { x: event.clientX, view: { from: view.from, to: view.to }, scale: shown.lengthBeats / box.width };
    scroll.setPointerCapture(event.pointerId);
    on.view(grab.view);
  });
  scroll.addEventListener('pointermove', (event) => {
    if (grab) on.view(panView(grab.view, (event.clientX - grab.x) * grab.scale, shown.lengthBeats));
  });
  for (const type of ['pointerup', 'pointercancel']) scroll.addEventListener(type, () => { grab = null; });

  new ResizeObserver(() => {
    if (!svg.clientWidth || (svg.clientWidth === width && svg.clientHeight === height)) return;
    width = svg.clientWidth;
    height = svg.clientHeight;
    draw();
  }).observe(svg);

  /** The time under a pointer, used for zooming around it. */
  const timeAt = (clientX) => shown.from + clamp((clientX - svg.getBoundingClientRect().left - PAD) / inner(), 0, 1) * span();
  /** Where a beat is, in pixels from the left edge, or null when it is not in sight. */
  const xOf = (beat) => (!shown || !width || beat < Math.max(0, shown.from) || beat > Math.min(shown.to, shown.lengthBeats) ? null : px(beat) + svg.clientLeft);
  return { el: svg, scroll, update, timeAt, xOf, beatsPerPixel: () => span() / inner() };
}
