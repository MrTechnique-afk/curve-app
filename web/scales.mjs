/**
 * What a control shows in Live, such as "1.25 kHz". Live gives the text for one value at a time, so Curve asks for it at
 * evenly spread values once, and works out what lies between them. No DOM.
 */

/** The units that Curve can convert, by what follows the number: [what it measures, how many of its smallest unit]. */
const UNITS = {
  hz: ['hz', 1], khz: ['hz', 1000], k: ['', 1000], ms: ['ms', 1], s: ['ms', 1000], sec: ['ms', 1000], us: ['ms', 0.001], 'µs': ['ms', 0.001],
  semitones: ['st', 1], semi: ['st', 1], deg: ['°', 1], cents: ['ct', 1],
};
const NUMBER = /^([+-]?)(inf|\d+(?:[.,]\d+)?|[.,]\d+)(\s*)(.*)$/i;
const SAME = 1e-9;

/** @returns {{base:number, kind:string, times:number, digits:number, suffix:string, plus:boolean}|null} null for a word, or anything that is not one number */
function readLabel(label) {
  const text = String(label).trim().replaceAll('−', '-');
  if (/^c$/i.test(text)) return { base: 0, kind: 'pan', times: 1, digits: 0, suffix: '', plus: false };
  const [, sign, digits, space, unit] = NUMBER.exec(text) ?? [];
  if (!digits) return null;
  const name = unit.trim().toLowerCase();
  if (/\d/.test(name) && !/^: 1(\.0+)?$/.test(name)) return null;
  const size = /inf/i.test(digits) ? Infinity : Number(digits.replace(',', '.'));
  const number = sign === '-' ? -size : size;
  if ((name === 'l' || name === 'r') && !sign) return { base: name === 'l' ? -size : size, kind: 'pan', times: 1, digits: 0, suffix: '', plus: false };
  const [kind, times] = Object.hasOwn(UNITS, name) ? UNITS[name] : [name, 1];
  return { base: number * times, kind, times, digits: /[.,](\d+)/.exec(digits)?.[1].length ?? 0, suffix: space + unit.trim(), plus: sign === '+' };
}

const withMinus = (text) => String(text).trim().replace(/^-/, '−');

/**
 * @param {string[]} labels what Live shows at evenly spread values, from the lowest to the highest
 * @returns {object|null} null when they say nothing, as with plug-ins that give the same text for every value
 */
export function makeScale(labels) {
  if (labels.length < 2 || labels.every((label) => label === labels[0])) return null;
  return { labels: labels.map(withMinus), read: labels.map(readLabel) };
}

/** True when the values around a gap rise by a factor, as with frequencies, and not by an amount. */
function risesByFactor({ read }, i) {
  let [byFactor, byAmount] = [0, 0];
  for (const k of [i, i + 1]) {
    const [a, b, c] = [read[k - 1], read[k], read[k + 1]].map((x) => x?.base);
    if (![a, b, c].every((x) => Number.isFinite(x) && x * b > 0)) continue;
    byFactor += Math.abs(Math.sign(b) * Math.sqrt(a * c) - b);
    byAmount += Math.abs((a + c) / 2 - b);
  }
  return byFactor < byAmount;
}

/** The two numbers around a gap, or null when there is no number between them. */
function gapOf({ read }, i) {
  const [a, b] = [read[i], read[i + 1]];
  return a && b && a.kind === b.kind && Number.isFinite(a.base) && Number.isFinite(b.base) ? [a, b] : null;
}

/** @returns {string|null} null when Live's own text for this value is not known */
export function textAt(scale, v) {
  const last = scale.labels.length - 1;
  const at = Math.min(1, Math.max(0, v)) * last;
  const near = Math.round(at);
  if (Math.abs(at - near) < 1e-6) return scale.labels[near];
  const i = Math.floor(at);
  if (scale.labels[i] === scale.labels[i + 1]) return scale.labels[i];
  const gap = gapOf(scale, i);
  if (!gap) return null;
  const [a, b] = gap;
  const part = at - i;
  const base = risesByFactor(scale, i) ? a.base * (b.base / a.base) ** part : a.base + (b.base - a.base) * part;
  return numberText(base, a, b);
}

function numberText(base, a, b) {
  if (a.kind === 'pan') {
    const side = Math.round(base);
    return side === 0 ? 'C' : `${Math.abs(side)}${side < 0 ? 'L' : 'R'}`;
  }
  const [small, large] = a.times <= b.times ? [a, b] : [b, a];
  const like = Math.abs(base) >= large.times ? large : small;
  const digits = small.times === large.times ? Math.max(a.digits, b.digits) : like.digits;
  const text = (base / like.times).toFixed(digits);
  const sign = Number(text) === 0 ? '' : base < 0 ? '−' : a.plus || b.plus ? '+' : '';
  return `${sign}${text.replace('-', '')}${like.suffix}`;
}

/**
 * The value for a text that someone typed, such as "500 Hz", "1.2k" or "-6". A number without a unit has the one of the control.
 * @returns {number|null} 0..1, or null when the control does not show such a value
 */
export function valueOf(scale, typed) {
  const last = scale.labels.length - 1;
  const word = withMinus(typed).toLowerCase();
  const same = scale.labels.findIndex((label) => label.toLowerCase() === word);
  if (same >= 0) return same / last;
  const wanted = readLabel(typed);
  if (!wanted) return null;
  const bare = wanted.kind === '';
  const fits = (kind) => kind === wanted.kind || bare;
  // "-inf" is enough for "-inf dB".
  const end = scale.read.findIndex((x) => x && !Number.isFinite(x.base) && x.base === wanted.base && fits(x.kind));
  if (end >= 0) return end / last;
  for (let i = 0; i < last; i += 1) {
    const gap = gapOf(scale, i);
    if (!gap || !fits(gap[0].kind)) continue;
    const [a, b] = gap.map((x) => x.base);
    if (wanted.base < Math.min(a, b) - SAME || wanted.base > Math.max(a, b) + SAME) continue;
    if (Math.abs(b - a) < SAME) return i / last;
    const part = risesByFactor(scale, i) ? Math.log(wanted.base / a) / Math.log(b / a) : (wanted.base - a) / (b - a);
    return Math.min(1, Math.max(0, (i + part) / last));
  }
  return null;
}

/**
 * A value again, now from texts that Live gave for values close to it. Live rounds what it shows, so this finds the middle
 * of the values with the typed text.
 * @param {string[]} labels for evenly spread values from `from` to `to`
 * @param {{from:number, to:number, near?:number}} part near: the value found before. A control can show the same text in two places, such as a width of 10% on both sides
 * @returns {number|null} null when the typed value is not among them
 */
export function finerValue(labels, typed, { from, to, near = (from + to) / 2 }) {
  const wanted = readLabel(typed);
  if (!wanted || !Number.isFinite(wanted.base)) return null;
  const scale = { labels: labels.map(withMinus), read: labels.map(readLabel) };
  const same = scale.read.flatMap((x, i) => (x && (wanted.kind === '' || x.kind === wanted.kind) && Math.abs(x.base - wanted.base) < SAME * Math.max(1, Math.abs(x.base)) ? [i] : []));
  if (!same.length) {
    const at = valueOf(scale, typed);
    return at === null ? null : from + (to - from) * at;
  }
  const middles = [];
  for (let i = 0; i < same.length; i += 1) {
    const first = same[i];
    while (same[i + 1] === same[i] + 1) i += 1;
    middles.push(from + ((to - from) * (first + same[i])) / 2 / (labels.length - 1));
  }
  return middles.reduce((best, v) => (Math.abs(v - near) < Math.abs(best - near) ? v : best));
}

// --- The scales of the controls in the Live Set ---

const scales = new Map();
/** The same parameter has the same id for as long as the Set is open. All tracks have the same volume and sends. */
const keyOf = (target) => String(target.writeTarget ?? target.key);

export const scaleOf = (target) => scales.get(keyOf(target)) ?? null;

/** @param {string[]|null} labels null forgets the scale @returns {boolean} true when something changed */
export function learnScale(target, labels) {
  const key = keyOf(target);
  const old = scales.get(key);
  const next = labels && makeScale(labels);
  if (next ? old?.labels.join('\n') === next.labels.join('\n') : !old) return false;
  if (next) scales.set(key, next); else scales.delete(key);
  return true;
}
