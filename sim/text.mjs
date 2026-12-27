// The text formats Producer Pal reads and writes: bar|beat positions, durations and
// `envelopes` lines. Written from Producer Pal's rules, separately from
// engine/notation.mjs, so that the tests of each one check the other.

/** @typedef {{num:number, den:number}} Meter */

const BAR_BEAT = /^(-?\d+)\|(-?\d+(?:\.\d*)?)(?:([+-])n(\d+\.\d*|\d*)\/(0|[1-9]\d*)([dt]?))?$/;
const DURATION = /^(?:(0|[1-9]\d*)bars?(?:([+-])n(\d+\.\d*|\d*)\/(0|[1-9]\d*)([dt]?))?|n(\d+\.\d*|\d*)\/(0|[1-9]\d*)([dt]?)|n([1-9]\d*)bars?)$/;
const OFFSET_DENOMINATORS = [2, 4, 8, 16, 32, 64, 3, 6, 12, 24, 48, 96, 5, 10, 20, 40];
const DURATION_DENOMINATORS = [4, 8, 16, 32, 64, 128, 256, 3, 6, 12, 24, 48, 96, 5, 10, 20, 7, 14];
const SAME_TIME = 1e-9;

/** Length of a note value such as `n3/8` or `n/8t`, as a fraction of a whole note. */
function noteValue(num, den, modifier, problem) {
  if (Number(den) === 0) throw new Error(problem);
  const factor = modifier === 'd' ? 3 / 2 : modifier === 't' ? 2 / 3 : 1;
  return ((num === '' ? 1 : Number.parseFloat(num)) / Number(den)) * factor;
}

/**
 * Beats (quarter notes) for a bar|beat position.
 * @param {string} text @param {Meter} meter @param {string[]} [warnings]
 */
export function parseBarBeat(text, meter, warnings) {
  const m = BAR_BEAT.exec(text);
  if (!m) {
    throw new Error(`Invalid bar|beat format: "${text}". Expected "{int}|{beat}" like "1|2" or "2|3.5", or a note-value offset like "1|1+n/12" (beat 1 + an eighth triplet) or "2|2-n/24"`);
  }
  if (Number(m[1]) < 1 || /^0\d/.test(m[1])) {
    throw new Error(`bars are 1-indexed: the first bar is bar 1 (e.g. 1|1). Got bar ${m[1]}.`);
  }
  if (/^[0-]/.test(m[2])) {
    throw new Error(`beats are 1-indexed: the downbeat is beat 1 (e.g. 1|1); for a pickup before it, offset from beat 1 (e.g. 1|1-n/4). Got beat ${m[2].replace(/\.$/, '')}.`);
  }
  let beat = Number.parseFloat(m[2]);
  if (m[3]) {
    const offset = noteValue(m[4], m[5], m[6], `Invalid bar|beat format: division by zero in "${text}"`) * meter.den;
    beat += m[3] === '+' ? offset : -offset;
  }
  if (beat > meter.num + 1) {
    warnings?.push(`Beat ${beat} exceeds the bar (beatsPerBar=${meter.num}); it will land in a later bar — did you mean a higher bar number?`);
  }
  return ((Number(m[1]) - 1) * meter.num + beat - 1) * (4 / meter.den);
}

/** @param {string} text @param {Meter} meter @returns {number} beats */
export function parseDuration(text, meter) {
  const m = DURATION.exec(text);
  if (!m) {
    throw new Error(`Invalid duration format: "${text}". Expected "<count>bar" (e.g. "4bar"), "n<fraction>" (e.g. "n/4", "n1/4", or off-grid "n1.9638/4"), or "<count>bar±n<fraction>" (e.g. "1bar+n/4", "1bar-n/16"). Note values require the "n" prefix; a bare number or bare fraction is not a duration.`);
  }
  const problem = `Invalid duration: division by zero in "${text}"`;
  const bars = Number(m[1] ?? m[9] ?? 0);
  let extra = 0;
  if (m[4] != null) extra = noteValue(m[3], m[4], m[5], problem) * 4 * (m[2] === '-' ? -1 : 1);
  else if (m[7] != null) extra = noteValue(m[6], m[7], m[8], problem) * 4;
  return bars * barLength(meter) + extra;
}

/** @param {Meter} meter @returns {number} beats in one bar */
export const barLength = (meter) => (meter.num * 4) / meter.den;

const fraction = (num, den) => (num === 1 ? `/${den}` : `${num}/${den}`);
const decimal = (n, places) => (Number.isInteger(n) ? String(n) : n.toFixed(places).replace(/\.?0+$/, ''));

function cleanFraction(whole, denominators) {
  for (const den of denominators) {
    const num = whole * den;
    if (Math.abs(num - Math.round(num)) < 1e-6 && Math.round(num) > 0) return [Math.round(num), den];
  }
  return null;
}

function dottedOrTriplet(whole) {
  for (const n of [1, 2, 4, 8, 16, 32, 64]) {
    if (Math.abs(whole - 3 / (2 * n)) < 1e-9) return `/${n}d`;
    if (Math.abs(whole - 2 / (3 * n)) < 1e-9) return `/${n}t`;
  }
  return null;
}

/** @param {number} beats @param {Meter} meter @returns {string} such as `3|2.5` or `1|1+n/12` */
export function formatBarBeat(beats, meter) {
  const musical = (beats * meter.den) / 4;
  let bar = Math.max(1, Math.floor(musical / meter.num) + 1);
  let beat = musical - (bar - 1) * meter.num + 1;
  if (Math.abs(beat - Math.round(beat)) < 1e-5) beat = Math.round(beat);
  if (beat === meter.num + 1) [bar, beat] = [bar + 1, 1];
  return `${bar}|${formatBeat(beat, meter.den)}`;
}

function formatBeat(beat, den) {
  if (Number.isInteger(beat) && beat >= 1) return String(beat);
  const base = beat < 1 ? 1 : Math.floor(beat);
  if (beat >= 1 && Math.abs(beat * 1000 - Math.round(beat * 1000)) < 0.01) return decimal(beat, 3);
  const offset = Math.abs(beat - base) / den;
  const clean = cleanFraction(offset, OFFSET_DENOMINATORS);
  return `${base}${beat < 1 ? '-' : '+'}n${clean ? fraction(...clean) : `${decimal(offset * 4, 4)}/4`}`;
}

/** @param {number} beats @param {Meter} meter @returns {string} such as `4bar` or `1bar+n/8` */
export function formatDuration(beats, meter) {
  const bars = Math.floor(beats / barLength(meter) + 1e-9);
  const rest = beats - bars * barLength(meter);
  if (Math.abs(rest) < 1e-9) return `${bars}bar`;
  const prefix = bars > 0 ? `${bars}bar+n` : 'n';
  const special = dottedOrTriplet(rest / 4);
  if (special) return prefix + special;
  const clean = cleanFraction(rest / 4, DURATION_DENOMINATORS);
  return clean ? prefix + fraction(...clean) : `n${decimal(beats, 4)}/4`;
}

// ---------------------------------------------------------------- envelope lines

/** @typedef {{time:number, value:number, jump:boolean, curve?:number, text:string}} NotationPoint */
/** @typedef {{target:string, notation:string}} EnvelopeLine */

const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d*)?|\.\d+)`;
const VALUE = new RegExp(`^${NUMBER}(?:[eE][-+]?\\d+)?$`);
const CURVE = new RegExp(`^~(${NUMBER})$`);
const CONNECTOR = /^(?:\/|_|~.*)$/;
const TARGET = /^(?:\d+|volume|pan|send\d+|(?:rt|t)\d+(?:\/[^/\s:]+)+\/(?:volume|pan|send\d+)|(?:rt|t)\d+(?:\/(?:d|c|rc)\d+)+\/h\d+)$/;
const NOT_A_PARAMETER = /mod|bend|pressure|aftertouch|sustain|pedal|midi|\bcc/i;

/**
 * Split the `envelopes` text into lines. Any mistake here refuses the whole call.
 * @param {string} text @returns {EnvelopeLine[]}
 */
export function parseEnvelopeLines(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean).map(parseLine);
  if (lines.length === 0) {
    throw new Error('envelopes is blank: write one "<target>: <notation>" line per parameter, or leave it out');
  }
  const seen = new Set();
  for (const { target } of lines) {
    if (seen.has(target)) {
      throw new Error(`envelopes names "${target}" twice: one line per parameter, since each replaces that parameter's whole envelope`);
    }
    seen.add(target);
  }
  return lines;
}

function parseLine(line) {
  const colon = line.indexOf(':');
  if (colon < 0) {
    throw new Error(`Invalid envelopes line "${line}": expected "<target>: <notation>", like "472: 1|1 0 / 3|1 1"`);
  }
  const target = line.slice(0, colon).trim();
  const notation = line.slice(colon + 1).trim();
  if (!TARGET.test(target)) {
    const hint = NOT_A_PARAMETER.test(target)
      ? '. For mod wheel, pitch bend, pressure or a MIDI CC, add a CC Control device (ppal-create-device) and use its param ids' : '';
    throw new Error(`Invalid envelopes target "${target}" in "${line}": expected a parameter id, or volume, pan, send0.. (a rack chain's as t0/d0/c1/volume), or a hosted plug-in's param like t0/d0/h56${hint}`);
  }
  try {
    for (const { text, connector } of segments(notation)) {
      readConnector(connector);
      readPoint(text, { num: 4, den: 4 });
    }
  } catch (error) {
    throw new Error(`Invalid envelopes line "${line}": ${error.message}`);
  }
  return { target, notation };
}

/** Split notation into points, each with the connector before it (null for the first). */
function segments(notation) {
  const tokens = notation.match(/\([^()]*\)?|[^\s()]+|\)/g) ?? [];
  if (tokens.length === 0) return [];
  const found = [];
  let connector = null;
  let words = [];
  const push = () => {
    if (words.length === 0) {
      throw new Error('Invalid envelope notation: a connector ("/", "_" or "~N") needs a point on each side, like "1|1 0 / 2|1 1"');
    }
    found.push({ connector, text: words.join(' ') });
    words = [];
  };
  for (const token of tokens) {
    if (CONNECTOR.test(token)) {
      push();
      connector = token;
    } else words.push(token);
  }
  push();
  return found;
}

function readConnector(token) {
  if (token == null || token === '/') return {};
  if (token === '_') return { jump: true };
  const m = CURVE.exec(token);
  const example = 'like "~0.5" in "1|1 0 ~0.5 2|1 1"';
  if (!m) throw new Error(`Invalid envelope curve "${token}": write the amount right after the "~", from -1 to 1, ${example}`);
  if (Math.abs(Number(m[1])) > 1) throw new Error(`Invalid envelope curve "${token}": the amount must be from -1 to 1, ${example}`);
  return Number(m[1]) === 0 ? {} : { curve: Number(m[1]) };
}

function readPoint(text, meter, warnings) {
  const m = /^(\S+)\s+([^\s()]+)(?:\s*\(([^()]*)\))?$/.exec(text);
  if (!m) throw new Error(`Invalid envelope point: "${text}". Expected "bar|beat value", like "1|1 0.5"`);
  const wrong = `Invalid envelope value: "${m[2]}" in "${text}". Expected a`;
  if (!VALUE.test(m[2])) throw new Error(`${wrong} number, like 0.5 or -1`);
  if (!Number.isFinite(Number(m[2]))) throw new Error(`${wrong} finite number`);
  return { time: parseBarBeat(m[1], meter, warnings), value: Number(m[2]) };
}

/**
 * Read one line's notation. A mistake found only here fails that line, not the call.
 * @param {string} notation @param {Meter} meter @param {string[]} [warnings]
 * @returns {NotationPoint[]}
 */
export function parseNotation(notation, meter, warnings) {
  /** @type {NotationPoint[]} */
  const points = [];
  for (const { text, connector } of segments(notation)) {
    const join = readConnector(connector);
    const point = readPoint(text, meter, warnings);
    const previous = points.at(-1);
    const same = previous != null && Math.abs(previous.time - point.time) < SAME_TIME;
    if (previous && !same && point.time < previous.time) {
      throw new Error(`Envelope points must run forwards in time, but "${text}" comes before the point before it`);
    }
    if (same && points.length > 1 && Math.abs(points.at(-2).time - point.time) < SAME_TIME) {
      throw new Error(`Only two envelope points can share a time (a jump), but "${text}" is a third`);
    }
    const jump = Boolean(join.jump || same);
    points.push({ ...point, jump, text, ...(join.curve != null && !jump && { curve: join.curve }) });
  }
  return points;
}
