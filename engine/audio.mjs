// Reads sound: how loud it is, how loud its bass is, how bright it is, and where its hits are.
// It runs in the page and in Node, and uses no library. Times in this file are seconds, and in what `hear` returns beats.

/**
 * @typedef {{rate:number, samples:Float32Array}} Sound one channel; stereo is mixed
 * @typedef {{t:number, s:number}} Knot at beat `t` of the lane, second `s` of the file plays
 * @typedef {{sound:string, knots:Knot[]}} Piece a stretch of the lane, and which part of which sound plays there. At least two knots, `t` and `s` rising
 * @typedef {{t:number, strength:number, low:boolean}} Hit `t` in beats, `strength` above 0 up to 1, `low`: a kick or another low sound
 * @typedef {{lengthBeats:number, step:number, loud:Float32Array, low:Float32Array, bright:Float32Array, hits:Hit[]}} Heard
 *   `loud` and `low` in dB, `bright` in octaves above 20 Hz (NaN where it is silent); one value every `step` beats
 */

/** Seconds between two measurements. */
const HOP = 0.01;
const SILENCE = -100;
/** Measurements needed after a hit to tell it from a sound that is cut off, which also has many frequencies for a moment. */
const AFTER = 4;
/** How much louder the frequencies must get at a hit, on average. */
const CLEAR_RISE = 0.06;
const SOFT_RISE = 0.02;
const LOW_HZ = 150;
/** Values per beat in the result: about 10 ms at 125 bpm. */
const PER_BEAT = 48;
const MOST_VALUES = 100000;

// --- Files ---

/**
 * Reads WAV and AIFF files without compression, which is what Live records.
 * @param {ArrayBuffer} buffer
 * @returns {Sound|null} null for every other kind of file, and for a damaged one
 */
export function readSound(buffer) {
  try {
    const view = new DataView(buffer);
    const id = text(view, 0);
    if ((id === 'RIFF' || id === 'RF64') && text(view, 8) === 'WAVE') return readWav(view);
    if (id === 'FORM' && /^AIF[FC]$/.test(text(view, 8))) return readAiff(view);
    return null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

const text = (view, at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));

/** The parts of the file by name. Odd sizes are followed by an empty byte. */
function chunks(view, littleEndian) {
  const found = {};
  for (let at = 12; at + 8 <= view.byteLength;) {
    const size = view.getUint32(at + 4, littleEndian);
    const start = at + 8;
    // While a file is recorded, or when it is over 4 GB, the size is not filled in.
    const end = Math.min(view.byteLength, start + size);
    found[text(view, at)] ??= { start, end };
    at = start + size + (size % 2);
  }
  return found;
}

function readWav(view) {
  const { 'fmt ': fmt, data } = chunks(view, true);
  if (!fmt || !data) return null;
  let format = view.getUint16(fmt.start, true);
  const channels = view.getUint16(fmt.start + 2, true);
  const rate = view.getUint32(fmt.start + 4, true);
  const bits = view.getUint16(fmt.start + 14, true);
  if (format === 0xfffe) format = view.getUint16(fmt.start + 24, true);
  if (format !== 1 && format !== 3) return null;
  return mixDown(view, { ...data, channels, rate, bits, float: format === 3, littleEndian: true, unsigned: bits === 8 });
}

function readAiff(view) {
  const { COMM: comm, SSND: data } = chunks(view, false);
  if (!comm || !data) return null;
  const channels = view.getUint16(comm.start, false);
  const bits = view.getUint16(comm.start + 6, false);
  // The rate is an 80-bit number: an exponent, then a 64-bit fraction.
  const rate = view.getUint32(comm.start + 10, false) * 2 ** ((view.getUint16(comm.start + 8, false) & 0x7fff) - 16383 - 31);
  const kind = comm.end - comm.start >= 22 ? text(view, comm.start + 18) : 'NONE';
  if (!['NONE', 'twos', 'sowt', 'fl32', 'FL32', 'in24', 'in32'].includes(kind)) return null;
  const start = data.start + 8 + view.getUint32(data.start, false);
  return mixDown(view, { start, end: data.end, channels, rate, bits, float: /^fl32$/i.test(kind), littleEndian: kind === 'sowt', unsigned: false });
}

function mixDown(view, { start, end, channels, rate, bits, float, littleEndian, unsigned }) {
  const bytes = bits / 8;
  const read = reader(view, { bits, float, littleEndian, unsigned });
  if (!read || !(channels > 0) || !(rate >= 1000 && rate <= 1e6)) return null;
  const count = Math.floor((end - start) / (bytes * channels));
  if (count < 1) return null;
  const samples = new Float32Array(count);
  for (let i = 0, at = start; i < count; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++, at += bytes) sum += read(at);
    samples[i] = Number.isFinite(sum) ? sum / channels : 0;
  }
  return { rate, samples };
}

function reader(view, { bits, float, littleEndian, unsigned }) {
  if (float) return { 32: (at) => view.getFloat32(at, littleEndian), 64: (at) => view.getFloat64(at, littleEndian) }[bits];
  if (unsigned) return (at) => (view.getUint8(at) - 128) / 128;
  return {
    8: (at) => view.getInt8(at) / 128,
    16: (at) => view.getInt16(at, littleEndian) / 32768,
    24: (at) => (littleEndian ? (view.getInt8(at + 2) << 16) | view.getUint16(at, true) : (view.getInt8(at) << 16) | view.getUint16(at + 1, false)) / 8388608,
    32: (at) => view.getInt32(at, littleEndian) / 2147483648,
  }[bits];
}

/** One channel from the channels that the browser decoded, for files such as MP3 and FLAC. */
export function soundFrom({ sampleRate, channels }) {
  const samples = new Float32Array(channels[0].length);
  for (const channel of channels) for (let i = 0; i < samples.length; i++) samples[i] += channel[i] / channels.length;
  return { rate: sampleRate, samples };
}

// --- Measuring ---

/**
 * @param {Sound} sound
 * @param {number} from seconds
 * @param {number} to
 * @returns {{start:number, loud:Float32Array, low:Float32Array, bright:Float32Array, hits:{s:number, strength:number, low:boolean}[]}}
 */
export function measure({ rate, samples }, from, to) {
  // About 23 ms, whatever the rate.
  const size = 2 ** Math.round(Math.log2(rate * 0.0232));
  const spectrum = createSpectrum(size);
  const start = Math.max(0, Math.floor(from / HOP)) * HOP;
  const count = Math.max(1, Math.ceil((Math.min(to, samples.length / rate) - start) / HOP) + 1 + AFTER);
  const [loud, low, bright, rise] = Array.from({ length: 4 }, () => new Float32Array(count));
  const hertz = rate / size;
  const lowBins = Math.max(2, Math.round(LOW_HZ / hertz));
  const gain = 250 / (loudestSample(samples, from * rate, to * rate) || 1);
  const topBin = Math.min(size / 2, Math.floor(16000 / hertz));
  let recent = [];
  // Two measurements early, so that a hit at the very start is noticed.
  for (let i = -2; i < count; i++) {
    const middle = Math.round((start + i * HOP) * rate);
    const { power, energy } = spectrum(samples, middle - size / 2);
    let [lowPower, all, weighted, change] = [0, 0, 0, 0];
    const levels = new Float32Array(topBin);
    const before = recent[0];
    for (let k = 1; k < topBin; k++) {
      if (k <= lowBins) lowPower += power[k];
      const size1 = Math.sqrt(power[k]);
      all += size1;
      weighted += size1 * k;
      levels[k] = Math.log1p(gain * size1);
      // Compared with the neighbours too, so that a voice that slides up is not taken for a hit.
      if (before) change += Math.max(0, levels[k] - Math.max(before[k - 1], before[k], before[k + 1] ?? 0));
    }
    recent = [...recent, levels].slice(-2);
    if (i < 0) continue;
    loud[i] = decibels(energy);
    low[i] = decibels(lowPower);
    bright[i] = loud[i] > -70 && all > 0 ? Math.log2(Math.max(20, (weighted / all) * hertz) / 20) : NaN;
    rise[i] = change / topBin;
  }
  return { start, loud, low, bright, hits: findHits({ start, loud, low, rise }, samples, rate) };
}

function loudestSample(samples, from, to) {
  let top = 0;
  for (let i = Math.max(0, Math.floor(from)); i < Math.min(samples.length, to); i++) top = Math.max(top, Math.abs(samples[i]));
  return top;
}

const decibels = (power) => (power > 1e-10 ? 10 * Math.log10(power) : SILENCE);

/** Reads the spectrum of `size` samples, faded in and out. `power` adds up to about `energy`, the mean square. */
function createSpectrum(size) {
  const fade = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size));
  const cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float32Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const digits = Math.log2(size);
  const order = Uint32Array.from({ length: size }, (_, i) => {
    let r = 0;
    for (let b = 0; b < digits; b++) r |= ((i >> b) & 1) << (digits - 1 - b);
    return r;
  });
  const [re, im, power] = [new Float32Array(size), new Float32Array(size), new Float32Array(size / 2)];
  const scale = 16 / 3 / (size * size);
  return (samples, first) => {
    let energy = 0;
    for (let i = 0; i < size; i++) {
      const v = samples[first + order[i]] ?? 0;
      energy += v * v * fade[order[i]];
      re[i] = v * fade[order[i]];
      im[i] = 0;
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (2 * half);
      for (let block = 0; block < size; block += 2 * half) {
        for (let k = 0; k < half; k++) {
          const [a, b] = [block + k, block + k + half];
          const [c, s] = [cos[k * stride], sin[k * stride]];
          const x = re[b] * c + im[b] * s;
          const y = im[b] * c - re[b] * s;
          re[b] = re[a] - x; im[b] = im[a] - y;
          re[a] += x; im[a] += y;
        }
      }
    }
    for (let k = 0; k < size / 2; k++) power[k] = (re[k] * re[k] + im[k] * im[k]) * scale;
    return { power, energy: (2 * energy) / size };
  };
}

const highest = (list) => list.reduce((a, b) => Math.max(a, b), -Infinity);
const mean = (list) => list.reduce((a, b) => a + b, 0) / (list.length || 1);
function percentile(list, share) {
  const sorted = Float32Array.from(list).sort();
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] : 0;
}

/** Moments where many frequencies get louder at once. */
function findHits({ start, loud, low, rise }, samples, rate) {
  const loudest = highest(loud);
  if (loudest < -60) return [];
  const lowest = highest(low);
  // The strongest changes in the sound set the scale.
  const strong = percentile(rise, 0.99);
  const found = [];
  for (let i = 0; i < rise.length; i++) {
    const near = rise.subarray(Math.max(0, i - 3), i + 4);
    if (rise[i] < highest(near) || rise[i] < 0.12 * strong) continue;
    if (rise[i] < 1.5 * mean(rise.subarray(Math.max(0, i - 10), i + 11))) continue;
    const after = highest(loud.subarray(i, i + 5));
    const before = Math.min(loudest, ...loud.subarray(Math.max(0, i - 4), i));
    // Held sounds such as pads also move a little. A soft start only counts after near silence.
    if (Math.min(...loud.subarray(i + 1, i + 1 + AFTER)) < before - 12) continue;
    if (after < loudest - 45 || rise[i] < (after - before > 15 ? SOFT_RISE : CLEAR_RISE)) continue;
    const s = exactStart(samples, rate, start + i * HOP);
    if (found.length && s - found.at(-1).s < 0.04) continue;
    const lowRise = highest(low.subarray(i, i + 5)) - (i ? Math.min(...low.subarray(Math.max(0, i - 4), i)) : SILENCE);
    found.push({ s, level: after, sudden: after - before, low: lowRise > 6 && highest(low.subarray(i, i + 5)) > lowest - 15 });
  }
  // A hit 30 dB below the loudest one counts a tenth.
  return found.map(({ s, level, low: isLow }) => ({ s, low: isLow, strength: Math.max(0.1, Math.min(1, 1 + (0.9 * (level - loudest)) / 30)) }));
}

/**
 * Measurements cover 23 ms. This finds the moment inside that where the sound starts to grow.
 * It looks at the sound and at its changes from sample to sample, because a hi-hat hardly shows in the level of a mix with bass.
 */
function exactStart(samples, rate, around) {
  const block = Math.max(1, Math.round(rate * 0.002));
  const first = Math.round((around - 0.024) * rate);
  const at = (i) => samples[i] ?? 0;
  const level = (i, valueAt) => {
    let sum = 0;
    for (let k = first + i * block; k < first + (i + 1) * block; k++) sum += valueAt(k) ** 2;
    return Math.sqrt(sum / block);
  };
  const rises = [at, (k) => at(k) - at(k - 1)].map((valueAt) => {
    const levels = Array.from({ length: 22 }, (_, i) => level(i, valueAt));
    const top = highest(levels) || 1;
    return levels.map((x, i) => (i ? (x - highest(levels.slice(Math.max(0, i - 3), i))) / top : 0));
  });
  const [plain, sharp] = rises.map(highest);
  const clearest = rises[sharp > plain ? 1 : 0];
  const biggest = Math.max(plain, sharp);
  if (biggest <= 0) return Math.max(0, around);
  return Math.max(0, first + clearest.findIndex((x) => x >= 0.4 * biggest) * block) / rate;
}

// --- From seconds to beats ---

/** Reads a line through knots. Before the first and after the last it goes on in the same direction. */
function through(knots, from, to) {
  return (x) => {
    let i = 1;
    while (i < knots.length - 1 && knots[i][from] < x) i++;
    const [a, b] = [knots[i - 1], knots[i]];
    return a[to] + ((x - a[from]) * (b[to] - a[to])) / (b[from] - a[from]);
  };
}

/**
 * Measures the sounds that play along a lane.
 * @param {Piece[]} pieces in order. What lies between them is silent.
 * @param {(name:string) => Sound} soundOf
 * @param {number} lengthBeats
 * @returns {Heard}
 */
export function hear(pieces, soundOf, lengthBeats) {
  const step = Math.max(1 / PER_BEAT, lengthBeats / MOST_VALUES);
  const count = Math.ceil(lengthBeats / step) + 1;
  const loud = new Float32Array(count).fill(SILENCE);
  const low = new Float32Array(count).fill(SILENCE);
  const bright = new Float32Array(count).fill(NaN);
  const hits = [];
  const measured = new Map();
  for (const { sound, knots } of pieces) {
    const [first, last] = [knots[0], knots.at(-1)];
    // A clip that loops plays the same part again and again.
    const key = [sound, first.s, last.s].join();
    if (!measured.has(key)) measured.set(key, measure(soundOf(sound), first.s, last.s));
    const found = measured.get(key);
    const secondAt = through(knots, 't', 's');
    for (let i = Math.ceil(first.t / step - 1e-6); i < count && i * step < last.t - 1e-6; i++) {
      const at = Math.round((secondAt(i * step) - found.start) / HOP);
      if (at < 0 || at >= found.loud.length) continue;
      loud[i] = found.loud[at];
      low[i] = found.low[at];
      bright[i] = found.bright[at];
    }
    const beatAt = through(knots, 's', 't');
    for (const hit of found.hits) {
      const t = beatAt(hit.s);
      // A start is often a few milliseconds late or early.
      if (t > first.t - 0.03 && t < last.t - 0.03) hits.push({ t: Math.max(first.t, t), strength: hit.strength, low: hit.low });
    }
  }
  loud[count - 1] = loud[count - 2];
  low[count - 1] = low[count - 2];
  bright[count - 1] = bright[count - 2];
  return { lengthBeats, step, loud, low, bright, hits: hits.sort((a, b) => a.t - b.t) };
}
