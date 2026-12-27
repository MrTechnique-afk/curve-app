/** Pure helpers for the page: value text, snapping, finding what is under the pointer, locked bars. No DOM. */
import { scaleOf, textAt, valueOf } from './scales.mjs';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Beats in one bar. */
export const barLength = (meter) => (meter.num * 4) / meter.den;

/** A position for reading: "3|2.5" is bar 3, beat 2.5. Beats are rounded to hundredths. */
export function positionText(beats, meter) {
  const position = Math.round(beats * (meter.den / 4) * 100) / 100;
  const bar = Math.floor(position / meter.num + 1e-9);
  return `${bar + 1}|${Number((position - bar * meter.num + 1).toFixed(2))}`;
}

/** A stretch of the Arrangement: "Bars 9 to 24" includes bar 24. If it does not fit whole bars, it is given by positions. */
export function rangeText(start, end, meter) {
  const [from, to] = [positionText(start, meter), positionText(end, meter)];
  if (!from.endsWith('|1') || !to.endsWith('|1')) return `From ${from} to ${to}`;
  const [first, last] = [parseInt(from, 10), parseInt(to, 10) - 1];
  return first === last ? `Bar ${first}` : `Bars ${first} to ${last}`;
}

/** @returns {number} how many values a stepped parameter has, or 0 when it is not stepped */
export function valueCount(target) {
  if (!target.quantized) return 0;
  if (target.valueItems?.length) return target.valueItems.length;
  return Math.max(2, Math.round(target.max - target.min) + 1);
}

/** Move a 0..1 value to the nearest step of a stepped parameter. */
export function snapValue(target, v) {
  const count = valueCount(target);
  const value = clamp(v, 0, 1);
  return count > 1 ? Math.round(value * (count - 1)) / (count - 1) : value;
}

const number = (n, digits) => {
  const text = n.toFixed(digits);
  return Number(text) === 0 ? text.replace('-', '') : text.replace('-', '−');
};

/** @returns {'volume'|'send'|'pan'|null} */
export function mixerKind(target) {
  const last = String(target.key || '').split('/').pop();
  if (last === 'volume') return 'volume';
  if (last === 'pan' || last === 'panning') return 'pan';
  if (/^send\d+$/.test(last)) return 'send';
  return null;
}

/**
 * The value as Live shows it where that is known (from Live itself, or steps, volume, sends, pan), otherwise a percentage.
 * Live's faders move 40 dB over the full range above 40%. Below that the scale is different, so a percentage is shown.
 */
export function formatValue(target, v) {
  const value = clamp(v, 0, 1);
  if (target.quantized) {
    const step = Math.round(value * (valueCount(target) - 1));
    const name = target.valueItems?.[step];
    return name !== undefined && name !== null ? String(name) : String(Math.round(target.min + step));
  }
  const scale = scaleOf(target);
  const known = scale && textAt(scale, value);
  if (known) return known;
  const kind = mixerKind(target);
  if (kind === 'pan') {
    const amount = Math.round((value - 0.5) * 100);
    return amount === 0 ? 'C' : `${Math.abs(amount)}${amount < 0 ? 'L' : 'R'}`;
  }
  if (kind === 'volume' || kind === 'send') {
    if (value === 0) return '−inf dB';
    if (value >= 0.4) return `${number(40 * value - (kind === 'send' ? 40 : 34), 1)} dB`;
  }
  const { min, max } = target;
  // Rack macros go from 0 to 127 and pitch controls are in semitones, both as shown in Live.
  if (min === 0 && max === 127) return String(Math.round(value * 127));
  if (min === -max && max >= 12 && /transpose|pitch|semi/i.test(target.paramName)) return `${number(min + value * (max - min), 1).replace(/\.0$/, '')} st`;
  const percent = min === -1 && max === 1 ? value * 200 - 100 : value * 100;
  return `${number(percent, Math.abs(percent) < 10 ? 1 : 0).replace(/\.0$/, '')}%`;
}

/**
 * The value for a text that someone typed. The other way round from `formatValue`.
 * @returns {number|null} 0..1, or null when it is not a value of this control
 */
export function parseValue(target, typed) {
  const text = String(typed).trim().replaceAll('−', '-');
  const { min, max } = target;
  if (target.quantized) {
    const names = target.valueItems?.map((name) => String(name).toLowerCase()) ?? [];
    const step = names.length ? names.indexOf(text.toLowerCase()) : /^-?\d+$/.test(text) ? Number(text) - min : -1;
    return step >= 0 && step < valueCount(target) ? step / (valueCount(target) - 1) : null;
  }
  const scale = scaleOf(target);
  const known = scale && valueOf(scale, text);
  if (typeof known === 'number') return known;
  const [, amount, unit] = /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))\s*(%|db|st|l|r)?$/i.exec(text) ?? [];
  const n = amount === undefined ? NaN : Number(amount.replace(',', '.'));
  const inside = (v) => (v >= -1e-9 && v <= 1 + 1e-9 ? clamp(v, 0, 1) : null);
  const isPercent = unit === '%';
  // A percentage of the whole range can always be typed, unless Live itself shows one.
  if (scale) return isPercent && !scale.labels.at(-1).includes('%') ? inside(n / 100) : null;
  const kind = mixerKind(target);
  if (kind === 'pan' && !isPercent) {
    if (/^c$/i.test(text)) return 0.5;
    return inside(0.5 + (/l/i.test(unit) ? -n : n) / 100);
  }
  if ((kind === 'volume' || kind === 'send') && !isPercent) {
    if (/^-inf(\s*db)?$/i.test(text)) return 0;
    const v = inside((n + (kind === 'send' ? 40 : 34)) / 40);
    return v !== null && v >= 0.4 ? v : null;
  }
  if (unit && !isPercent && unit.toLowerCase() !== 'st') return null;
  if (!isPercent && ((min === 0 && max === 127) || formatValue(target, 0).endsWith('st'))) return inside((n - min) / (max - min));
  return inside(min === -1 && max === 1 ? (n + 100) / 200 : n / 100);
}

/** Nearest grid line, inside the lane. The end of the lane also counts as a line. */
export function snapTime(t, grid, lengthBeats) {
  if (!grid) return clamp(t, 0, lengthBeats);
  const snapped = Math.round(t / grid) * grid;
  const time = clamp(snapped, 0, lengthBeats);
  return Math.abs(lengthBeats - t) < Math.abs(time - t) ? lengthBeats : time;
}

/**
 * What is under the pointer, in graph pixels.
 * Points come first, then the line, then the range limits, so a line resting on its limit can still be bent.
 * @returns {{kind:'point',index:number}|{kind:'segment',index:number}|{kind:'limit',which:'lo'|'hi'}|null}
 *   for a segment, `index` is the point it arrives at
 */
export function hitTest(points, x, y, { width, height, lengthBeats, lo, hi, reach, valueAt }) {
  const px = (t) => (t / lengthBeats) * width;
  const py = (v) => (1 - v) * height;
  let best = null;
  let bestDistance = reach;
  points.forEach((point, index) => {
    const distance = Math.hypot(px(point.t) - x, py(point.v) - y);
    if (distance <= bestDistance) { best = { kind: 'point', index }; bestDistance = distance; }
  });
  if (best) return best;
  if (x < 0 || x > width) return null;
  const t = clamp((x / width) * lengthBeats, 0, lengthBeats);
  const index = segmentAt(points, t);
  if (index > 0) {
    // Compare against the line a few pixels either side as well, so steep segments are easy to hit.
    for (const dx of [0, -reach / 2, reach / 2]) {
      const near = clamp(((x + dx) / width) * lengthBeats, points[index - 1].t, points[index].t - 1e-6);
      if (Math.abs(py(valueAt(points, near)) - y) <= reach) return { kind: 'segment', index };
    }
  }
  const toHi = Math.abs(py(hi) - y);
  const toLo = Math.abs(py(lo) - y);
  if (Math.min(toHi, toLo) > reach) return null;
  return { kind: 'limit', which: toHi < toLo || (toHi === toLo && y < py(hi)) ? 'hi' : 'lo' };
}

/** Index of the point that ends the segment covering time t, or -1. */
export function segmentAt(points, t) {
  for (let i = 1; i < points.length; i++) {
    if (points[i].t > t && points[i - 1].t <= t) return i;
  }
  return points.length > 1 && t === points.at(-1).t ? points.length - 1 : -1;
}

/** Add (locked true) or remove a stretch of beats from a list of locked ranges. Returns a sorted, merged list. */
export function setLock(ranges, start, end, locked) {
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  const rest = [];
  for (const range of ranges) {
    if (range.end <= from || range.start >= to) { rest.push({ ...range }); continue; }
    if (range.start < from) rest.push({ start: range.start, end: from });
    if (range.end > to) rest.push({ start: to, end: range.end });
  }
  if (locked && to > from) rest.push({ start: from, end: to });
  rest.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of rest) {
    const last = merged.at(-1);
    if (last && range.start - last.end < 1e-6) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

/** True when the whole stretch is locked. */
export const isLocked = (ranges, start, end) => ranges.some((r) => r.start <= start + 1e-6 && r.end >= end - 1e-6);

/**
 * Bars typed by the user, such as "9-12", "9 to 12" or "1, 5-8", as stretches of beats.
 * @returns {Array<{start:number,end:number}>|null} null when it is not a list of bars inside the lane
 */
export function readBars(text, meter, lengthBeats) {
  const bar = barLength(meter);
  const ranges = [];
  for (const part of text.trim().split(/\s*,\s*/)) {
    const match = /^(\d+)(?:\s*(?:-|–|to)\s*(\d+))?$/i.exec(part);
    if (!match) return null;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    const start = (first - 1) * bar;
    if (first < 1 || last < first || start >= lengthBeats || (last - 1) * bar >= lengthBeats) return null;
    ranges.push({ start, end: Math.min(lengthBeats, last * bar) });
  }
  return ranges;
}

/** Locked bars in words: "Bars 3 to 4, 9". */
export function lockText(ranges, meter) {
  if (!ranges.length) return '';
  const bar = barLength(meter);
  const parts = ranges.map(({ start, end }) => {
    const first = Math.floor(start / bar + 1e-6) + 1;
    const last = Math.max(first, Math.ceil(end / bar - 1e-6));
    return first === last ? `${first}` : `${first} to ${last}`;
  });
  return `${parts.length > 1 || /to/.test(parts[0]) ? 'Bars' : 'Bar'} ${parts.join(', ')} locked`;
}

/** How many bars apart the bar numbers are, so they never touch. */
export function labelEvery(barWidth) {
  for (const every of [1, 2, 4, 8, 16, 32, 64]) if (barWidth * every >= 26) return every;
  return 128;
}

/** "3 lanes", "1 lane". */
export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Where a parameter lives: "Bass › Auto Filter". */
export const placeOf = (target) => [target.trackName, target.deviceName || 'Mixer'].join(' › ');

/** Full name for messages. */
export const nameOf = (target) => `${placeOf(target)} › ${target.paramName}`;

/** True when every word typed appears somewhere in the text. */
export function matches(text, query) {
  const haystack = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * Sort a write into lanes that were written and lanes that were not, with a reason for each.
 * A lane counts as written only when every clip it needed was written.
 */
export function readReport(session, plan, report) {
  const written = [];
  const failed = [];
  const skipped = [];
  for (const lane of session.lanes) {
    if (!lane.on) { skipped.push({ lane, text: 'Turned off' }); continue; }
    const results = (report?.writes || []).filter((w) => w.laneIds.includes(lane.id));
    const blocked = (plan?.blocked || []).filter((b) => b.laneId === lane.id).map((b) => b.reason);
    const bad = results.filter((w) => !w.ok);
    const good = results.filter((w) => w.ok);
    if (good.length && !bad.length && !blocked.length) written.push({ lane, text: good.map((w) => w.where).join('; ') });
    else {
      const reasons = [...blocked, ...bad.map((w) => (w.where ? `${w.where}: ${w.message}` : w.message))];
      if (good.length) reasons.unshift(`Partly written (${good.map((w) => w.where).join('; ')})`);
      failed.push({ lane, partly: good.length > 0, text: [...new Set(reasons)].join('. ') || 'Live did not report a result for this lane. Check the clip in Live' });
    }
  }
  return { written, failed, skipped };
}
