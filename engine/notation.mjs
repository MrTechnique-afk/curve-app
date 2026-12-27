// Points as Producer Pal's envelope text, and back:
//   1|1 0.2 / 2|1 0.8 ~0.7 3|1 0.3 _ 4|1 1
// `/` is a straight ramp, `_` holds and then jumps, `~N` is a bend.
// Times are bar|beat in the clip's own meter. They are spelled the way Producer
// Pal (MIT, Adam Murray) spells them: `1|2.5`, or with a note-value offset where a
// decimal would be inexact: `1|1+n/12` is beat 1 plus an eighth-note triplet.

/** @typedef {import('./curve.mjs').Point} Point */
/** @typedef {{num:number, den:number}} Meter */

const SAME_TIME = 1e-9;
/** Note-value fractions tried for an offset within a beat, simplest first. */
const DENOMINATORS = [2, 4, 8, 16, 32, 64, 128, 256, 3, 6, 12, 24, 48, 96, 5, 10, 20, 40, 7, 14];

/** Remove trailing zeros after a decimal point. */
const trim = (text) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);

// --- Times ---

/**
 * Write a time in beats (quarter notes) as bar|beat. Exact for note values,
 * otherwise within 0.0001 beat.
 * @param {number} beats 0 or more
 * @param {Meter} meter
 */
export function beatsToBarBeat(beats, meter) {
  const { num, den } = meter;
  if (!Number.isFinite(beats) || beats < 0) throw new Error(`${beats} is not a time in the clip.`);
  const position = beats * (den / 4);
  let bar = Math.floor(position / num);
  let whole = Math.floor(position - bar * num);
  let offset = spellOffset(position - bar * num - whole, den);
  if (offset === 'next') {
    whole += 1;
    offset = '';
  }
  // A time a hair below a bar line belongs to the next bar.
  if (whole >= num) {
    whole -= num;
    bar += 1;
  }
  return `${bar + 1}|${whole + 1}${offset}`;
}

/**
 * The part after the whole beat: '', '.5', '+n/12', '+n0.0321/4', or 'next' when
 * it rounds up to the next beat.
 */
function spellOffset(fraction, den) {
  const thousandths = Math.round(fraction * 1000);
  if (Math.abs(fraction * 1000 - thousandths) < 0.01) {
    if (thousandths === 1000) return 'next';
    return thousandths === 0 ? '' : trim((thousandths / 1000).toFixed(3)).slice(1);
  }
  const ofWholeNote = fraction / den;
  for (const d of DENOMINATORS) {
    const n = Math.round(ofWholeNote * d);
    if (n > 0 && Math.abs(ofWholeNote * d - n) < 1e-6) return `+n${n === 1 ? '' : n}/${d}`;
  }
  const quarters = trim((ofWholeNote * 4).toFixed(4));
  if (Number(quarters) === 0) return '';
  if (Number(quarters) * (den / 4) >= 1) return 'next';
  return `+n${quarters}/4`;
}

/**
 * Read a bar|beat time as beats (quarter notes).
 * @param {string} text such as `2|3`, `1|2.5`, `1|1+n/12` or `2|1-n/8t`
 * @param {Meter} meter
 */
export function barBeatToBeats(text, meter) {
  const match = /^([1-9]\d*)\|([1-9]\d*(?:\.\d*)?)(?:([+-])n(\d+\.\d*|\d*)\/([1-9]\d*)([dt]?))?$/.exec(text.trim());
  if (!match) throw new Error(`"${text}" is not a time. Write the bar and the beat, like 2|3 or 1|2.5.`);
  const [, bar, beat, sign, n, d, kind] = match;
  let position = (Number(bar) - 1) * meter.num + Number(beat) - 1;
  if (sign) {
    const length = ((n === '' ? 1 : Number(n)) / Number(d)) * (kind === 'd' ? 3 / 2 : kind === 't' ? 2 / 3 : 1);
    position += (sign === '-' ? -1 : 1) * length * meter.den;
  }
  return position * (4 / meter.den);
}

// --- Values ---

/** Decimal places that keep a value within about 0.0005% of the range. */
function decimalsFor(range) {
  return Math.min(12, Math.max(0, 5 - Math.floor(Math.log10(range))));
}

/** A raw value in the parameter's own units, never in exponent form and never outside its range. */
function spellValue(v, target) {
  const { min, max } = target;
  const raw = Math.min(max, Math.max(min, min + v * (max - min)));
  if (target.quantized) return String(Math.min(max, Math.max(min, Math.round(raw))) || 0);
  const range = max - min;
  if (!(range > 0)) return plain(min);
  // The ends of the range are written in full, so rounding cannot pass them.
  if (raw === min || raw === max) return plain(raw);
  const decimals = decimalsFor(range);
  const text = trim(raw.toFixed(decimals));
  if (Number(text) > max) return plain(max);
  if (Number(text) < min) return plain(min);
  return text === '-0' ? '0' : text;
}

/** A number in full, without an exponent. */
function plain(n) {
  const text = String(n || 0);
  return text.includes('e') ? trim(n.toFixed(20)) : text;
}

// --- Points to text ---

/**
 * Write points as Producer Pal's envelope text, with raw values.
 * @param {Point[]} points
 * @param {{min:number, max:number, quantized?:boolean}} target
 * @param {Meter} meter
 * @returns {string}
 */
export function toNotation(points, target, meter) {
  const spelled = [];
  for (const p of points) {
    if (!Number.isFinite(p.v)) throw new Error('A point has a value that is not a number.');
    const time = beatsToBarBeat(p.t, meter);
    const at = barBeatToBeats(time, meter);
    const value = spellValue(p.v, target);
    const previous = spelled[spelled.length - 1];
    if (previous && at <= previous.at + SAME_TIME) addAtSameTime(spelled, value);
    else spelled.push({ time, at, value, link: previous ? connector(p, previous.value, value) : '' });
  }
  return spelled.map(({ link, time, value }) => `${link ? `${link} ` : ''}${time} ${value}`).join(' ');
}

/** Points that print at one time become "arrive here, then jump": never more than two. */
function addAtSameTime(spelled, value) {
  const last = spelled[spelled.length - 1];
  const before = spelled[spelled.length - 2];
  // Nothing comes before the first point, so a jump there is just its later value.
  if (!before) last.value = value;
  else if (before.at >= last.at - SAME_TIME) last.value = value;
  else if (last.value !== value) spelled.push({ time: last.time, at: last.at, value, link: '_' });
}

function connector(point, from, to) {
  if (point.join === 'hold') return '_';
  if (point.join !== 'bend' || from === to) return '/';
  const bend = Math.round(Math.min(1, Math.max(-1, point.bend ?? 0)) * 100) / 100;
  return bend ? `~${bend}` : '/';
}

// --- Text to points ---

/**
 * Read envelope text, including what Producer Pal reads back from a clip, with
 * Live's own wording in brackets: `1|1 0.25 (112 Hz) / 2|1 1`.
 * @param {string} text
 * @param {{min:number, max:number}} target
 * @param {Meter} meter
 * @returns {Point[]}
 */
export function parseNotation(text, target, meter) {
  if (text.trim() === '') return [];
  const bare = text.replace(/\([^()]*\)/g, ' ');
  if (/[()]/.test(bare)) throw new Error('The automation text has a bracket without a partner.');
  const words = bare.trim().split(/\s+/);
  const range = target.max - target.min;
  /** @type {Point[]} */
  const points = [];
  for (let i = 0; i < words.length; ) {
    const link = points.length ? readConnector(words[i++]) : { join: 'line' };
    const [time, value] = [words[i++], words[i++]];
    if (time === undefined || value === undefined) {
      throw new Error('The automation text stops in the middle of a point. Each point needs a time and a value, like 1|1 0.5.');
    }
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) {
      throw new Error(`"${value}" is not a value. Write a number, like 0.5.`);
    }
    const v = range > 0 ? Math.min(1, Math.max(0, (Number(value) - target.min) / range)) : 0;
    addParsed(points, { t: barBeatToBeats(time, meter), v, ...link }, time);
  }
  return points;
}

function addParsed(points, point, time) {
  const previous = points[points.length - 1];
  if (previous && point.t < previous.t - SAME_TIME) {
    throw new Error(`The point at ${time} comes before the point written ahead of it.`);
  }
  if (previous && point.t <= previous.t + SAME_TIME) {
    if (points.length > 1 && points[points.length - 2].t === previous.t) {
      throw new Error(`There are three points at ${time}. Only two can share a time.`);
    }
    points.push({ t: previous.t, v: point.v, join: 'hold' });
  } else {
    points.push(point);
  }
}

/** @returns {{join:'line'|'hold'|'bend', bend?:number}} */
function readConnector(word) {
  if (word === '/') return { join: 'line' };
  if (word === '_') return { join: 'hold' };
  const amount = /^~([-+]?(?:\d+\.?\d*|\.\d+))$/.exec(word)?.[1];
  if (amount === undefined) {
    throw new Error(`"${word}" cannot join two points. Use / for a straight line, _ for a jump or ~0.5 for a bend.`);
  }
  const bend = Number(amount);
  if (Math.abs(bend) > 1) throw new Error(`The bend ${word} is too large. It must be from -1 to 1.`);
  return bend === 0 ? { join: 'line' } : { join: 'bend', bend };
}
