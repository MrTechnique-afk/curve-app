// Three methods built on the code of synthesizer modules: "Glide loop" (Marbles), "Step loop" (the Turing Machine) and
// "Waves" (the Poly LFO of Frames). The modules' own code is in marbles.mjs, turing.mjs and poly-lfo.mjs. Here Curve chooses
// their settings, keeps them in time with the bar, and turns what they give into points.
import { LagProcessor, RandomGenerator, RandomSequence, spreadSample } from './marbles.mjs';
import { CHANNELS, PolyLfo } from './poly-lfo.mjs';
import { TuringShiftRegister } from './turing.mjs';
import { fitLoop } from './fit.mjs';
import { SAME_TIME, clamp01, lean, pickLowest, stepTime, stretchAll } from './pattern.mjs';
import { rng } from './random.mjs';

/** @typedef {import('./pattern.mjs').Point} Point */
/** @typedef {import('./pattern.mjs').Pattern} Pattern */

const LONGEST_LOOP = 16;
const SHORTEST_LOOP = 8;

/** The start of every grid step. */
function stepTimes(r, { length, grid }) {
  const times = [];
  for (let i = 0; i * grid < length - SAME_TIME; i++) {
    const t = stepTime(i, grid, r.swing);
    if (t < length - SAME_TIME) times.push(t);
  }
  return times;
}

/** How many grid steps the loop has: 8 to 16, and always a bar, or half or double that and so on, so that it stays in time. */
export function loopSteps(grid, { num, den }) {
  let steps = (num * 4) / den / grid;
  while (steps > LONGEST_LOOP + 1e-6) steps /= 2;
  while (steps < SHORTEST_LOOP - 1e-6) steps *= 2;
  const whole = Math.round(steps);
  return Math.abs(steps - whole) < 1e-6 ? whole : SHORTEST_LOOP;
}

/** Points that jump to each level at its time and stay there. */
function held(times, levels, length) {
  const points = times.map((t, i) => ({ t, v: levels[i], join: i ? 'hold' : 'line' }));
  return [...points, { t: length, v: levels[levels.length - 1], join: 'hold' }];
}

// --- Glide loop ---

/** Readings of the glide within one move. */
const READINGS = 32;

/** Lanes with the same `movement` share the loop: their values change at the same steps, and each has values and a rhythm of its own. */
export function glideloop(r, pattern) {
  const { length, grid, meter, random, budget } = pattern;
  const shared = rng(r.movement).fork('glideloop');
  const loop = { length: loopSteps(grid, meter), dejaVu: r.repeats / 2, inTime: true };
  const values = new RandomSequence(new RandomGenerator(shared.fork('values').int(0, 0x7fffffff)), loop);
  const rhythm = new RandomSequence(new RandomGenerator(shared.fork('rhythm').int(0, 0x7fffffff)), loop);
  const [valueHash, rhythmHash] = [random.int(1, 0x7fffffff), random.int(1, 0x7fffffff)];
  const steps = stepTimes(r, pattern).map((t, i) => {
    values.nextValue();
    rhythm.nextValue();
    const coin = rhythm.replay(rhythmHash);
    // Every round starts with a move, so that a move from the round before never hides its first value.
    return { t, level: spreadSample(values.replay(valueHash), 0.5 + 0.45 * r.bias), coin: i % loop.length ? coin : 0 };
  });

  const isHeld = pattern.stepped || r.smooth < 0.02;
  const [first, ...rest] = steps;
  const most = Math.floor(budget / (isHeld ? 1 : 3)) - 2;
  const moves = pickLowest(rest.map((s) => s.coin), Math.min(most, rest.filter((s) => s.coin < 0.12 + 0.88 * r.density).length));
  const chosen = rest.length ? [first, ...moves.map((i) => rest[i])] : steps;
  const times = chosen.map((s) => s.t);
  const levels = stretchAll(chosen.map((s) => s.level), random.fork('range'));
  return isHeld ? held(times, levels, length) : glide(times, levels, r.smooth, pattern);
}

/** @returns {Point[]} a line that arrives at each level when the next move starts. The end meets the start. */
function glide(times, levels, smooth, pattern) {
  const { length } = pattern;
  const lag = new LagProcessor();
  const ends = [...times.slice(1), length];
  let before = 0;
  const pass = () => levels.map((level) => {
    lag.resetRamp();
    const heights = [before];
    for (let k = 1; k <= READINGS; k++) heights.push(lag.process(level, Math.fround(smooth), k / READINGS));
    before = heights[READINGS];
    return heights;
  });
  // The first time round only finds the height at which the line comes back to its start.
  pass();
  const heights = pass();
  let i = 0;
  const f = (t) => {
    while (i > 0 && t < times[i]) i--;
    while (i + 1 < times.length && t >= times[i + 1]) i++;
    const x = clamp01((t - times[i]) / (ends[i] - times[i])) * READINGS;
    const k = Math.min(READINGS - 1, Math.floor(x));
    return heights[i][k] + (heights[i][k + 1] - heights[i][k]) * (x - k);
  };
  return fitLoop(f, pattern, times.slice(1));
}

// --- Step loop ---

/** The loop is read through eight of its bits, as on the module, so each value is related to the one before. */
const BITS = 8;
const LEAST_MOVEMENT = 0.6;

/** The distance between the highest and lowest value, in the round of the loop that has the least. */
function leastMovement(levels, steps) {
  let least = 1;
  for (let i = 0; i < levels.length; i += steps) {
    const round = levels.slice(i, i + steps);
    // A round that the end cuts short counts only when it is the only one.
    if (round.length === steps || i === 0) least = Math.min(least, Math.max(...round) - Math.min(...round));
  }
  return least;
}

export function steploop(r, pattern) {
  const { length, grid, meter, random, budget } = pattern;
  const times = stepTimes(r, pattern);
  const steps = loopSteps(grid, meter);
  const attempt = (n) => {
    const bits = random.fork(`bits ${n}`);
    const register = new TuringShiftRegister((below) => bits.int(0, below - 1), { length: steps });
    for (let i = 0; i < 64; i++) register.clock();
    register.probability = Math.round(127.5 * (1 - r.repeats) * (1 - r.repeats));
    return times.map(() => (register.clock() & (2 ** BITS - 1)) / (2 ** BITS - 1));
  };
  // With nearly all bits alike the loop hardly moves. The first try that moves enough in every round is used.
  let levels = [];
  let best = -1;
  for (let n = 0; n < 12 && best < LEAST_MOVEMENT; n++) {
    const tried = attempt(n);
    const least = leastMovement(tried, steps);
    if (least > best) [levels, best] = [tried, least];
  }
  // A very long lane changes on every second step, or every fourth.
  let every = 1;
  while (times.length / every > budget - 2) every *= 2;
  const kept = (_, i) => i % every === 0;
  return held(times.filter(kept), stretchAll(levels.filter(kept), random.fork('range')).map((v) => lean(v, r.bias)), length);
}

// --- Waves ---

/** Bars in one wave, for density 0 to 1. */
const WAVE_BARS = [8, 4, 2, 1, 0.5];
/** The module's last waveform is noise, which sounds like a fault in a knob that moves. */
const LAST_SHAPE = 15 * 4096;
const TURN = 2 ** 32;
const POINTS_PER_WAVE = 8;
/** Two readings further apart than this are the edge of a square or saw wave. */
const JUMP = 0.15;

/** The module's edges have one reading halfway. In a lane that would be two jumps, so the reading goes to where the edge ends. */
function sharpen(values) {
  return values.map((v, i) => {
    const next = values[(i + 1) % values.length];
    const [first, second] = [v - values.at(i - 1), next - v];
    return first * second > 0 && Math.abs(first + second) > 2 * JUMP && Math.min(Math.abs(first), Math.abs(second)) > 0.02 ? next : v;
  });
}

/**
 * Lanes with the same `movement` share the speeds, the distance between the waves and how much they push each other.
 * `part` is the lane's place among them, and its own seed chooses the form of its wave.
 */
export function waves(r, pattern) {
  const { length, meter, random, budget } = pattern;
  const shared = rng(r.movement).fork(`waves ${Math.floor(r.part / CHANNELS)}`);
  const channel = r.part % CHANNELS;
  const between = (low, high) => shared.int(low, high);
  // Either each wave is twice as fast as the one before it, or all have one speed and start one after another.
  const isFaster = shared.next() < 0.4;
  const apart = isFaster ? 0 : between(0.06 * TURN, 0.25 * TURN);
  const rates = [1, 2, 4, 8].map((rate) => (isFaster ? rate : 1));
  const lfo = new PolyLfo({ shape: random.int(0, LAST_SHAPE), coupling: between(16000, 49535) });

  // One round holds a whole number of every wave, so the line repeats exactly.
  let round = (WAVE_BARS[Math.round(4 * r.density)] * (isFaster ? 2 : 1) * meter.num * 4) / meter.den;
  while (round > length + SAME_TIME) round /= 2;
  while (((length / round) * rates[channel] * POINTS_PER_WAVE) > budget && round * 2 <= length + SAME_TIME) round *= 2;
  const rounds = Math.max(1, Math.round(length / round));
  round = length / rounds;

  const count = 256 * rates[channel];
  const readRound = () => Array.from({ length: count }, (_, i) => {
    const phases = rates.map((rate, k) => Math.floor(((((i / count) * rate) % 1) * TURN + k * apart) % TURN));
    return lfo.render(phases)[channel] / 65535;
  });
  // The waves push each other with a delay of one reading, so the first round only starts them.
  readRound();
  const read = sharpen(readRound());
  const jumpsAt = (all, i) => Math.abs(all.at(i) - all.at(i - 1)) > JUMP;
  // The others push the edge of a square or saw wave a little off the start of the bar. It goes back there.
  const near = Array.from({ length: 33 }, (_, i) => i - 16).filter((i) => jumpsAt(read, i)).sort((a, b) => Math.abs(a) - Math.abs(b));
  const edge = near.length ? (near[0] + count) % count : 0;
  const heights = stretchAll([...read.slice(edge), ...read.slice(0, edge)], random.fork('range')).map((v) => lean(v, r.bias));
  const f = (t) => {
    const x = (t / round) * count;
    const i = Math.floor(x);
    const [a, b] = [heights[i % count], heights[(i + 1) % count]];
    // The edge of a square wave is a jump, not a steep line.
    return Math.abs(b - a) > JUMP ? a : a + (b - a) * (x - i);
  };
  const jumps = heights.flatMap((_, i) => (i && jumpsAt(heights, i) ? [(i / count) * round] : []));
  const once = fitLoop(f, { ...pattern, length: round, budget: Math.floor(budget / rounds) }, jumps);
  return Array.from({ length: rounds }, (_, k) => once.slice(k ? 1 : 0).map((p) => ({ ...p, t: k * round + p.t }))).flat();
}
