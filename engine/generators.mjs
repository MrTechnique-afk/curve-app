// Makes automation points from a recipe. See CONTRACT.md for the recipe fields and the point format.
//
// Every method works in 0..1 and in one repeat (the "pattern"). The pattern is then copied to fill the lane
// and scaled to lo..hi. Scaling does not alter a bend.
//
// Math.sin, Math.pow and similar may differ in the last digit between browsers, so they are not used here:
// the same recipe must give the same points on every machine.
import { rng, noise2D, weightedIndex } from './random.mjs';
import { valueAt, slice } from './curve.mjs';
import { fitLoop } from './fit.mjs';
import {
  ROUND, SAME_TIME, adjustBend, away, bendTo, clamp01, lean, limit, pickLowest, roundTo, sCurve, stepTime, stretch, stretchAll, tidyPattern,
} from './pattern.mjs';
import { together } from './together.mjs';
import { glideloop, steploop, waves } from './looping.mjs';
import { breathe, build, gate, kicks, motif, roll, throws, wobble } from './phrases.mjs';

/** @typedef {import('./pattern.mjs').Point} Point */
/** @typedef {import('./pattern.mjs').Pattern} Pattern */
/** @typedef {{t:number, on:number}} GridStep `on` is how likely the step is to be picked: bar starts most, then beats */

const MAX_POINTS = 1000;
const MAX_REPEATS = 100;
const RANGE = ['lo', 'hi'];
const STEPPED = ['grid', 'swing', 'weights'];

/**
 * `controls`: recipe fields that affect the method. `steppedControls`: fields that also apply when the
 * parameter is stepped. `defaults`: starting values that suit the method. `fillsLength`: covers the whole lane once,
 * so a longer lane needs a new result and not more of the same. `sharesMovement`: lanes with the same `movement` belong together.
 */
export const METHODS = [
  {
    id: 'drift', label: 'Drift', description: 'Slow, smooth random movement.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'bias', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.4, smooth: 0.9 },
  },
  {
    id: 'arcs', label: 'Arcs', description: 'Random high and low points on the grid, joined by curves.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'swing', 'bias', 'bendAmount', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.5, smooth: 0.5, grid: 1 },
  },
  {
    id: 'steps', label: 'Steps', description: 'Jumps to random values on the grid. Smooth turns the jumps into glides.',
    controls: ['seed', ...RANGE, 'chance', 'smooth', 'grid', 'swing', 'bias', 'weights', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { chance: 0.5, smooth: 0, grid: 1 },
  },
  {
    id: 'wander', label: 'Wander', description: 'Moves up or down a little at a time, each move starting from the last value.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'swing', 'bias', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.5, smooth: 1, grid: 1 },
  },
  {
    id: 'pulses', label: 'Pulses', description: 'Evenly spread hits that rise to a random level and fall back.',
    controls: ['seed', ...RANGE, 'density', 'chance', 'smooth', 'grid', 'swing', 'bias', 'bendAmount', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.3, chance: 1, smooth: 0, grid: 0.5 },
  },
  {
    id: 'shape', label: 'Shape', description: 'A repeating shape such as a sine or a ramp. Randomness makes each cycle different.',
    controls: ['seed', ...RANGE, 'shape', 'cycles', 'phase', 'bendAmount', 'jitter', 'repeatBeats'], steppedControls: STEPPED,
    defaults: {}, fillsLength: true,
  },
  {
    id: 'motif', label: 'Riff', description: 'A short idea that repeats, changes a little and gets an answer, in four-part phrases.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'swing', 'bias', 'bendAmount', 'jitter', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.45, smooth: 0.3, grid: 0.5, jitter: 0.35 },
  },
  {
    id: 'breathe', label: 'Evolve', description: 'A wave in time with the grid. Its height and position change over several bars.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'bias', 'repeatBeats'], steppedControls: ['weights'],
    defaults: { density: 0.6, smooth: 1, grid: 2 },
  },
  {
    id: 'wobble', label: 'Wobble', description: 'A wave that changes speed from one grid step to the next. Smooth at 0% turns it into stutters.',
    controls: ['seed', ...RANGE, 'density', 'chance', 'smooth', 'grid', 'bias', 'bendAmount', 'jitter', 'repeatBeats'], steppedControls: ['weights'],
    defaults: { density: 0.45, chance: 0.75, smooth: 1, grid: 2, jitter: 0.4 },
  },
  {
    id: 'gate', label: 'Gate', description: 'Opens and closes in an uneven rhythm of short and long notes, with a change every fourth bar.',
    controls: ['seed', ...RANGE, 'density', 'chance', 'smooth', 'grid', 'swing', 'bias', 'bendAmount', 'jitter', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.5, chance: 1, smooth: 0, grid: 0.25, jitter: 0.4 },
  },
  {
    id: 'kicks', label: 'Kick duck', description: 'Drops on each kick and comes back up. Density 50% is a kick on every beat. Lower gives broken rhythms, higher adds kicks between beats.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'swing', 'bendAmount', 'jitter', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.5, smooth: 0.5, grid: 0.25, jitter: 0.3 },
  },
  {
    id: 'throws', label: 'Throws', description: 'Stays at the lowest value and goes up at the ends of phrases.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'bias', 'bendAmount', 'repeatBeats'], steppedControls: ['grid', 'weights'],
    defaults: { density: 0.5, smooth: 0.6, grid: 1 },
  },
  {
    id: 'build', label: 'Build', description: 'Rises over the whole length in waves. Each wave goes higher than the one before.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'bendAmount', 'repeatBeats'], steppedControls: ['grid', 'weights'],
    defaults: { density: 0.5, smooth: 0.3, grid: 1 }, fillsLength: true,
  },
  {
    id: 'roll', label: 'Speed-up', description: 'Pulses that get faster and higher towards the end.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'bendAmount', 'repeatBeats'], steppedControls: ['grid', 'weights'],
    defaults: { density: 0.6, smooth: 0.3, grid: 1 }, fillsLength: true,
  },
  {
    id: 'together', label: 'Together', description: 'All these lanes rise and fall at the same time, and each has a pattern of its own. Randomness is how much of the line is its own.',
    controls: ['seed', ...RANGE, 'density', 'smooth', 'grid', 'swing', 'bias', 'bendAmount', 'jitter', 'movement', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.5, smooth: 0.4, grid: 0.5, jitter: 0.6 }, sharesMovement: true,
  },
  {
    id: 'glideloop', label: 'Glide loop', description: 'A short random loop that glides, and changes a little each time round. At 0% Smooth it jumps. Lanes made at once change at the same moments.',
    controls: ['seed', ...RANGE, 'repeats', 'density', 'smooth', 'grid', 'swing', 'bias', 'movement', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { repeats: 0.7, density: 0.6, smooth: 0.8, grid: 0.5 }, sharesMovement: true,
  },
  {
    id: 'steploop', label: 'Step loop', description: 'A short random loop of steps, where each step follows from the last one. It changes a little each time round.',
    controls: ['seed', ...RANGE, 'repeats', 'grid', 'swing', 'bias', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { repeats: 0.7, smooth: 0, grid: 0.5 },
  },
  {
    id: 'waves', label: 'Waves', description: 'Smooth and sharp waves that belong together: lanes made at once follow and push each other. Every wave repeats in time with the bar.',
    controls: ['seed', ...RANGE, 'density', 'bias', 'movement', 'part', 'repeatBeats'], steppedControls: STEPPED,
    defaults: { density: 0.5, grid: 0.5 }, sharesMovement: true,
  },
  { id: 'drawn', label: 'Drawn', description: 'Points you drew or edited by hand.', controls: ['repeatBeats'], steppedControls: [], defaults: {} },
];

export const SHAPES = [
  { id: 'sine', label: 'Sine' },
  { id: 'triangle', label: 'Triangle' },
  { id: 'ramp-up', label: 'Ramp up' },
  { id: 'ramp-down', label: 'Ramp down' },
  { id: 'swell', label: 'Swell' },
  { id: 'duck', label: 'Duck' },
  { id: 's-curve', label: 'S-curve' },
  { id: 'square', label: 'Square' },
  { id: 'plateau', label: 'Plateau' },
  { id: 'rise-cut', label: 'Rise + cut' },
  { id: 'stairs', label: 'Stairs' },
  { id: 'bounce', label: 'Bounce' },
  { id: 'settle', label: 'Settle' },
];

export const GRIDS = [
  { beats: 4, label: '1/1' },
  { beats: 2, label: '1/2' },
  { beats: 4 / 3, label: '1/2 triplet' },
  { beats: 1, label: '1/4' },
  { beats: 2 / 3, label: '1/4 triplet' },
  { beats: 0.5, label: '1/8' },
  { beats: 1 / 3, label: '1/8 triplet' },
  { beats: 0.25, label: '1/16' },
  { beats: 1 / 6, label: '1/16 triplet' },
];

const BASE_RECIPE = {
  method: 'drift', seed: 1, lo: 0, hi: 1, density: 0.5, smooth: 0.5, grid: 1, swing: 0, chance: 0.5, bias: 0,
  repeatBeats: 0, weights: null, shape: 'sine', cycles: 4, phase: 0, bendAmount: 0, jitter: 0, movement: 1, repeats: 0.7, part: 0,
};

/**
 * A complete recipe. Fields that are not given get the values that suit the method.
 * @param {object} [overrides]
 */
export function defaultRecipe(overrides = {}) {
  const given = Object.fromEntries(Object.entries(overrides ?? {}).filter(([, value]) => value !== undefined));
  const method = METHODS.find((m) => m.id === (given.method ?? BASE_RECIPE.method));
  return { ...BASE_RECIPE, ...method?.defaults, ...given };
}

/**
 * @param {object} recipe
 * @param {{lengthBeats:number, meter?:{num:number, den:number}, quantized?:boolean, valueCount?:number, tolerance?:number}} options
 * @returns {Point[]|null} null for 'drawn', whose points come from the user
 */
export function generate(recipe, { lengthBeats, meter, quantized = false, valueCount = 0, tolerance = 0.01 }) {
  const r = tidyRecipe(recipe);
  if (r.method === 'drawn') return null;
  if (!(lengthBeats > 0) || !Number.isFinite(lengthBeats)) throw new Error('The length must be more than 0 beats.');

  const context = {
    ...repeatOf(r, patternLength(r.repeatBeats, lengthBeats), lengthBeats),
    meter: meter?.num > 0 && meter?.den > 0 ? meter : { num: 4, den: 4 },
    tolerance: limit(tolerance, 0.0005, 0.2, 0.01),
  };

  const values = quantized && valueCount > 0 ? allowedValues(r, valueCount) : null;
  for (;;) {
    const { length } = context;
    const pattern = { ...context, random: rng(r.seed).fork(r.method) };
    let points;
    if (quantized) points = steppedPattern(r, pattern, values);
    else points = tidyPattern(METHOD_FUNCTIONS[r.method](r, pattern), length);
    const lane = finish(points, r, length, lengthBeats, values);
    if (lane.length <= MAX_POINTS) return lane;
    if (context.budget > 2) context.budget = Math.floor(context.budget * 0.7);
    // Even the simplest result is too long to repeat this often, so repeat it half as often.
    else if (length < lengthBeats) Object.assign(context, repeatOf(r, Math.min(2 * length, lengthBeats), lengthBeats));
    else return lane;
  }
}

/** Settings that depend on how long one repeat is. */
function repeatOf(r, length, lengthBeats) {
  return {
    length,
    grid: usableGrid(r.grid, length),
    budget: Math.floor((MAX_POINTS - 10) / Math.ceil(lengthBeats / length - 1e-9)),
  };
}

// --- Recipe and pattern set-up ---

function tidyRecipe(recipe) {
  const full = defaultRecipe(recipe);
  const base = defaultRecipe({ method: full.method });
  if (!METHODS.some((m) => m.id === full.method)) throw new Error(`Curve has no method called "${full.method}".`);
  if (!SHAPES.some((s) => s.id === full.shape)) throw new Error(`Curve has no shape called "${full.shape}".`);
  const a = limit(full.lo, 0, 1, 0);
  const b = limit(full.hi, 0, 1, 1);
  const unit = (key) => limit(full[key], 0, 1, base[key]);
  const signed = (key) => limit(full[key], -1, 1, 0);
  return {
    ...full,
    lo: Math.min(a, b), hi: Math.max(a, b),
    density: unit('density'), smooth: unit('smooth'), swing: unit('swing'), chance: unit('chance'), jitter: unit('jitter'), repeats: unit('repeats'),
    part: Math.round(limit(full.part, 0, 9999, 0)),
    phase: unit('phase'), bias: signed('bias'), bendAmount: signed('bendAmount'),
    grid: full.grid > 0 ? limit(full.grid, 1 / 32, 1e6, base.grid) : base.grid,
    cycles: full.cycles > 0 ? limit(full.cycles, 1 / 64, 1e6, 1) : 1,
    repeatBeats: full.repeatBeats > 0 ? limit(full.repeatBeats, 1 / 32, Infinity, 0) : 0,
    weights: Array.isArray(full.weights) ? full.weights : null,
  };
}

/** Beats in one repeat. Doubled when the lane would need more repeats than 1000 points allow. */
function patternLength(repeatBeats, lengthBeats) {
  if (!(repeatBeats > 0) || repeatBeats >= lengthBeats) return lengthBeats;
  let length = repeatBeats;
  while (lengthBeats / length > MAX_REPEATS) length *= 2;
  return Math.min(length, lengthBeats);
}

/** Halves the grid until at least two steps fit, so that a long grid does not give a flat lane. */
function usableGrid(grid, length) {
  let g = grid;
  while (g > length / 2 + 1e-9) g /= 2;
  return g;
}

/** @returns {GridStep[]} */
function gridSteps(r, pattern) {
  const { length, grid, meter } = pattern;
  const beat = 4 / meter.den;
  const bar = meter.num * beat;
  const startsOn = (t, unit) => Math.abs(t / unit - Math.round(t / unit)) < 1e-6;
  const steps = [];
  for (let i = 0; i * grid < length - SAME_TIME; i++) {
    const plain = i * grid;
    const t = stepTime(i, grid, r.swing);
    if (t >= length - SAME_TIME) break;
    steps.push({ t, on: startsOn(plain, bar) ? 2.5 : startsOn(plain, beat) ? 1.33 : 1 });
  }
  return steps;
}

/** Indexes whose random number (0..1) is below `chance`: at least one, at most `max`. */
function pickByChance(numbers, chance, max) {
  return pickLowest(numbers, Math.min(max, numbers.filter((n) => n < chance).length));
}

/**
 * Grid steps (after the first) where a method turns. Raising density adds steps and keeps the earlier ones.
 * The random numbers of a step do not depend on which steps are picked.
 */
function turningSteps(r, pattern, pointsPerTurn) {
  const steps = gridSteps(r, pattern).map((s) => ({ ...s, a: pattern.random.next(), b: pattern.random.next(), c: pattern.random.next(), d: pattern.random.next() }));
  const [first, ...rest] = steps;
  // Squaring gives finer control where there are few turns.
  const share = 0.3 * r.density + 0.7 * r.density * r.density;
  const count = Math.min(Math.round(share * rest.length), Math.floor(pattern.budget / pointsPerTurn) - 1);
  const picked = pickLowest(rest.map((s) => s.d / s.on), count);
  return [first, ...picked.map((i) => rest[i])];
}

// --- Drift ---

/** Sine and cosine of a fraction of a full turn. */
function sinTurn(x) {
  let p = x - Math.floor(x);
  if (p > 0.75) p -= 1;
  else if (p > 0.25) p = 0.5 - p;
  const a = p * 2 * Math.PI;
  const s = a * a;
  return a * (1 - (s / 6) * (1 - (s / 20) * (1 - (s / 42) * (1 - (s / 72) * (1 - (s / 110) * (1 - s / 156))))));
}
const cosTurn = (x) => sinTurn(x + 0.25);

/** Noise read along a circle, so that the end of the pattern joins its start. */
function driftFunction(r, pattern) {
  const { length, random, budget } = pattern;
  const noise = noise2D(random.fork('noise'));
  const wanted = 0.9 + (0.015 + 0.4 * r.density * r.density) * length;
  const distance = Math.min(wanted, Math.max(0.9, budget / 4));
  const rough = 1 - r.smooth;
  const layers = [[1, 1], [2.7, 0.5 * rough], [6.1, 0.22 * rough * rough]]
    .filter(([, size]) => size > 0)
    .map(([rate, size]) => ({ size, radius: (rate * distance) / (2 * Math.PI), x: random.next() * 256, y: random.next() * 256 }));
  const raw = (t) => {
    const c = cosTurn(t / length);
    const s = sinTurn(t / length);
    return layers.reduce((sum, l) => sum + l.size * noise(l.x + l.radius * c, l.y + l.radius * s), 0);
  };

  let min = Infinity;
  let max = -Infinity;
  const count = Math.ceil(Math.max(200, distance * 24));
  for (let i = 0; i < count; i++) {
    const v = raw((i / count) * length);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  const span = max - min || 1;
  const cover = stretch(0, 0.8, random);
  // Noise spends most of its time near the middle. The cubic spreads it towards both ends.
  return (t) => {
    const v = clamp01((raw(t) - min) / span);
    return lean(cover(0.8 * (0.4 * v + 0.6 * v * v * (3 - 2 * v))), r.bias);
  };
}

function drift(r, pattern) {
  return fitLoop(driftFunction(r, pattern), pattern, []);
}

// --- Arcs ---

function arcs(r, pattern) {
  const { length, random } = pattern;
  const turns = turningSteps(r, pattern, 2);
  const values = [];
  turns.forEach((turn, i) => {
    let v = i ? away(turn.a, values[i - 1], 0.25) : turn.a;
    if (i && i === turns.length - 1) v = away(v, values[0], 0.25);
    values.push(v);
  });
  const levels = stretchAll(values, random.fork('range')).map((v) => lean(v, r.bias));

  const points = [{ t: 0, v: levels[0], join: 'line' }];
  turns.forEach((turn, i) => {
    const t1 = i + 1 < turns.length ? turns[i + 1].t : length;
    const v1 = levels[(i + 1) % levels.length];
    if (turn.b < r.smooth) {
      points.push(...sCurve(turn.t, levels[i], t1, v1, 0.25 + 0.3 * turn.c, r.bendAmount));
    } else {
      const own = (turn.c < 0.5 ? -1 : 1) * (0.2 + 1.4 * Math.abs(turn.c - 0.5));
      points.push(bendTo(t1, v1, adjustBend(own, r.bendAmount)));
    }
  });
  return points;
}

// --- Steps ---

/** Grid steps that change. The first step always sets a value. */
function changingSteps(r, pattern, pointsPerChange) {
  const { random, budget } = pattern;
  const steps = gridSteps(r, pattern).map((s) => ({ t: s.t, a: random.next(), b: random.next() }));
  const [first, ...rest] = steps;
  if (r.chance === 0) return [first];
  const picked = pickByChance(rest.map((s) => s.b), r.chance, Math.floor(budget / pointsPerChange) - 1);
  return [first, ...picked.map((i) => rest[i])];
}

function steps(r, pattern) {
  const { length, random } = pattern;
  const glide = r.smooth < 0.02 ? 0 : r.smooth;
  const changes = changingSteps(r, pattern, glide ? 2 : 1);
  const values = [];
  changes.forEach((change, i) => values.push(i ? away(change.a, values[i - 1], 0.15) : change.a));
  const levels = stretchAll(values, random.fork('range')).map((v) => lean(v, r.bias));
  const last = levels[levels.length - 1];

  if (!glide) {
    const points = changes.map((c, i) => ({ t: c.t, v: levels[i], join: i ? 'hold' : 'line' }));
    return [...points, { t: length, v: last, join: 'hold' }];
  }
  // The first glide starts from the last value, so that a looping clip has no jump.
  const points = [{ t: 0, v: last, join: 'line' }];
  changes.forEach((change, i) => {
    const next = i + 1 < changes.length ? changes[i + 1].t : length;
    const from = points[points.length - 1].v;
    const arrive = change.t + glide * (next - change.t);
    points.push(bendTo(arrive, levels[i], levels[i] >= from ? 0.3 : -0.3));
    if (arrive < next - SAME_TIME) points.push({ t: next, v: levels[i], join: 'line' });
  });
  return points;
}

// --- Wander ---

/** Folds any number into 0..1, as if it turned round at each end. */
function fold(x) {
  const m = x - 2 * Math.floor(x / 2);
  return m > 1 ? 2 - m : m;
}

function wander(r, pattern) {
  const { length, random } = pattern;
  const turns = turningSteps(r, pattern, r.smooth === 0 ? 1 : 2);
  const walk = [turns[0].a];
  turns.forEach((turn) => {
    walk.push(walk[walk.length - 1] + (turn.b < 0.5 ? -1 : 1) * (0.1 + 0.25 * turn.c));
  });
  // Spread the difference between end and start over the whole walk, so that it finishes where it began.
  const excess = walk[turns.length] - walk[0];
  const folded = turns.map((_, i) => fold(walk[i] - (excess * i) / turns.length));
  const levels = stretchAll(folded, random.fork('range')).map((v) => lean(v, r.bias));
  const knots = [...turns.map((turn, i) => ({ t: turn.t, v: levels[i] })), { t: length, v: levels[0] }];
  if (r.smooth === 0) return knots.map((k) => ({ ...k, join: 'line' }));
  const breaks = r.smooth < 1 ? knots.slice(1, -1).map((k) => k.t) : [];
  return fitLoop(smoothThrough(knots, r.smooth), pattern, breaks);
}

/**
 * A function through the knots: straight between them at smooth 0, rounded at 1. It never goes past a knot's
 * value (Fritsch-Carlson slopes). The last knot must have the value of the first.
 */
function smoothThrough(knots, smooth) {
  const n = knots.length - 1;
  const slopes = [];
  for (let i = 0; i < n; i++) slopes.push((knots[i + 1].v - knots[i].v) / (knots[i + 1].t - knots[i].t));
  const tangents = slopes.map((after, i) => {
    const before = slopes[(i + n - 1) % n];
    return before * after > 0 ? (2 * before * after) / (before + after) : 0;
  });
  return (t) => {
    let low = 0;
    let high = n - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (knots[mid].t <= t) low = mid;
      else high = mid - 1;
    }
    const a = knots[low];
    const b = knots[low + 1];
    const width = b.t - a.t;
    const x = clamp01((t - a.t) / width);
    const line = a.v + (b.v - a.v) * x;
    const ease = x * x * (3 - 2 * x);
    const curve = a.v + (b.v - a.v) * ease
      + width * (tangents[low] * x * (1 - x) * (1 - x) - tangents[(low + 1) % n] * x * x * (1 - x));
    return clamp01(line + (curve - line) * smooth);
  };
}

// --- Pulses ---

/** Which of n steps have a hit when k hits are spread as evenly as possible (a Euclidean rhythm). */
export function euclid(k, n, rotate = 0) {
  return Array.from({ length: n }, (_, i) => (((i + rotate) * k) % n) < k);
}

/** @returns {{t:number, level:number}[]} */
function pulseHits(r, pattern) {
  const { grid, meter, random, budget } = pattern;
  let perCycle = Math.max(1, Math.round((meter.num * 4) / meter.den / grid));
  while (perCycle < 4) perCycle *= 2;
  const grids = gridSteps(r, pattern);
  // A pattern shorter than a bar must still contain the whole rhythm.
  perCycle = Math.min(perCycle, grids.length);
  const count = Math.max(1, Math.round(r.density * perCycle));
  const rhythm = euclid(count, perCycle, random.int(0, perCycle - 1));
  const all = grids.map((s) => ({ t: s.t, level: 0.45 + 0.55 * random.next(), skip: random.next() }))
    .filter((_, i) => rhythm[i % perCycle]);
  if (r.chance === 0 || !all.length) return [];
  const kept = pickByChance(all.map((h) => h.skip), r.chance, Math.floor(budget / 3)).map((i) => all[i]);
  const top = Math.max(...kept.map((h) => h.level));
  return kept.map((h) => ({ t: h.t, level: lean(h.level / top, 0.6 * r.bias) }));
}

function pulses(r, pattern) {
  const { length, grid } = pattern;
  const hits = pulseHits(r, pattern);
  if (!hits.length) return [{ t: 0, v: 0, join: 'line' }, { t: length, v: 0, join: 'line' }];
  const rise = r.smooth < 0.02 ? 0 : 0.5 * r.smooth * grid;
  const startsWithHit = hits[0].t === 0;
  const points = [{ t: 0, v: startsWithHit ? hits[0].level : 0, join: 'line' }];
  const riseTo = (t, level) => {
    if (!rise) return [{ t, v: level, join: 'hold' }];
    const from = Math.max(points[points.length - 1].t, t - rise);
    return [{ t: from, v: 0, join: 'line' }, bendTo(t, level, -0.3)];
  };
  hits.forEach((hit, i) => {
    if (hit.t > 0) points.push(...riseTo(hit.t, hit.level));
    const more = i + 1 < hits.length;
    const next = more ? hits[i + 1].t : length;
    const latest = next - (more || startsWithHit ? rise : 0);
    const shortest = Math.min(grid * 0.95, latest - hit.t);
    points.push(bendTo(hit.t + shortest + (latest - hit.t - shortest) * r.smooth, 0, adjustBend(-0.5, r.bendAmount)));
  });
  if (rise && startsWithHit) points.push(...riseTo(length, hits[0].level));
  else points.push({ t: length, v: 0, join: 'line' });
  return points;
}

// --- Shape ---

/**
 * One cycle of a shape, x and y in 0..1. `turn` is where the middle point falls; b is bendAmount.
 * @returns {Point[]} t holds x
 */
function shapeCycle(id, turn, b) {
  const at = (t, v, join = 'line') => ({ t, v, join });
  const late = turn + 0.25;
  // One bar in sixteen, or a beat in four bars.
  const cut = 15 / 16 + (turn - 0.5) / 5;
  switch (id) {
    case 'sine': return [at(0, 0), ...sCurve(0, 0, turn, 1, ROUND, b), ...sCurve(turn, 1, 1, 0, ROUND, b)];
    case 'triangle': return [at(0, 0), bendTo(turn, 1, b), bendTo(1, 0, b)];
    case 'ramp-up': return [at(0, 0), bendTo(1, 1, b)];
    case 'ramp-down': return [at(0, 1), bendTo(1, 0, b)];
    case 'swell': return [at(0, 0), bendTo(late, 1, adjustBend(-0.5, b)), bendTo(1, 0, adjustBend(-0.3, b))];
    case 'duck': return [at(0, 0), bendTo(late, 1, adjustBend(0.3, b)), at(1, 1)];
    case 's-curve': return [at(0, 0), ...sCurve(0, 0, 1, 1, ROUND, b)];
    case 'plateau': return [at(0, 0), ...sCurve(0, 0, turn - 0.25, 1, ROUND, b), at(late, 1), ...sCurve(late, 1, 1, 0, ROUND, b)];
    case 'rise-cut': return [at(0, 0), bendTo(cut, 1, adjustBend(-0.35, b)), at(cut, 0, 'hold'), at(1, 0, 'hold')];
    case 'stairs': return [at(0, 0), ...[1, 2, 3].map((i) => at(i / 4, lean(i / 3, b), 'hold')), at(1, 1, 'hold')];
    case 'bounce': return bounceCycle(b);
    case 'settle': return settleCycle(b);
    default: return [at(0, 1), at(turn, 0, 'hold'), at(1, 0, 'hold')];
  }
}

/** Falls from the top and bounces three times, lower each time. */
function bounceCycle(b) {
  const points = [{ t: 0, v: 1, join: 'line' }, bendTo(0.28, 0, adjustBend(ROUND, b))];
  let t = 0.28;
  for (const [width, height] of [[0.34, 0.55], [0.23, 0.27], [0.15, 0.11]]) {
    points.push(bendTo(t + width / 2, height, adjustBend(ROUND, b)), bendTo(t + width, 0, adjustBend(ROUND, b)));
    t += width;
  }
  return points;
}

/** Shoots up past its final value and swings around it, less each time. */
function settleCycle(b) {
  const points = [{ t: 0, v: 0, join: 'line' }];
  for (const [t, v] of [[0.12, 1], [0.27, 0.3], [0.43, 0.78], [0.6, 0.48], [0.79, 0.65], [1, 0.6]]) {
    const from = points[points.length - 1];
    points.push(...sCurve(from.t, from.v, t, v, ROUND, b));
  }
  return points;
}

function shape(r, pattern) {
  const { length, random, budget } = pattern;
  const pointsPerCycle = shapeCycle(r.shape, 0.5, 0.5).length;
  const most = Math.max(1, Math.floor(budget / pointsPerCycle) - 1);
  const cycles = Math.min(r.cycles, most);
  const phase = r.phase % 1;
  const whole = Number.isInteger(cycles);
  const drawn = Math.ceil(phase + cycles - 1e-9);
  // With whole cycles the random changes repeat too, so that the end meets the start.
  const kinds = whole ? cycles : drawn + 1;
  const changes = Array.from({ length: kinds }, () => ({
    low: 0.45 * r.jitter * random.next(),
    high: 1 - 0.45 * r.jitter * random.next(),
    turn: 0.5 + 0.3 * r.jitter * (random.next() - 0.5),
  }));
  const cycleBeats = length / cycles;

  const points = [];
  for (let i = 0; i < drawn; i++) {
    const now = changes[i % kinds];
    const next = changes[(i + 1) % kinds];
    shapeCycle(r.shape, now.turn, r.bendAmount).forEach((p, k) => {
      const low = p.t < 0.5 ? now.low : next.low;
      const v = low + p.v * (now.high - low);
      const before = points[points.length - 1];
      if (k === 0 && before && Math.abs(before.v - v) < 1e-9) return;
      points.push({ ...p, t: (i + p.t) * cycleBeats, v, join: k === 0 && before ? 'hold' : p.join });
    });
  }
  if (phase === 0 && whole) return points;
  return slice(tidyPattern(points, drawn * cycleBeats), phase * cycleBeats, phase * cycleBeats + length);
}

const METHOD_FUNCTIONS = { drift, arcs, steps, wander, pulses, shape, motif, breathe, wobble, gate, kicks, throws, build, roll, glideloop, steploop, waves,
  together: (r, pattern) => together(r, pattern, METHOD_FUNCTIONS) };

/** Methods whose changes fall between grid steps: how often, in beats, a stepped parameter has to read them. */
const READ_EVERY = {
  wobble: (grid) => grid / 4, breathe: (grid) => grid / 4, roll: (grid) => grid / 8, throws: (grid) => grid / 2, kicks: (grid) => Math.min(grid, 0.25),
};
/** Methods with a jump at the start of a step, which is where a stepped parameter should read them. */
const READ_AT_START = ['pulses', 'kicks', 'throws', 'gate', 'motif', 'glideloop', 'steploop'];

// --- Stepped parameters ---

/** The positions (0..1) of a stepped parameter's values that lie in lo..hi, with their weights. */
function allowedValues(r, valueCount) {
  const all = Array.from({ length: valueCount }, (_, i) => ({
    v: valueCount > 1 ? i / (valueCount - 1) : 0,
    weight: r.weights ? r.weights[i] ?? 0 : 1,
  }));
  const inside = all.filter(({ v }) => v >= r.lo - 1e-6 && v <= r.hi + 1e-6);
  // No value in the range: stay in the middle of it. Rounding then gives the nearest value.
  return inside.length ? inside : [{ v: (r.lo + r.hi) / 2, weight: 1 }];
}

/** Index of the value for a 0..1 level. Heavier values take up more of 0..1. Without `values`, the level itself. */
function valueForLevel(level, values) {
  return values ? weightedIndex(values.map((x) => x.weight), Math.min(level, 1 - 1e-9)) : level;
}

/** A pattern with only holds. `v` holds an index into `values`, or a 0..1 level when the value count is unknown. */
function steppedPattern(r, pattern, values) {
  const chosen = r.method === 'steps' ? steppedChanges(r, pattern, values) : steppedSamples(r, pattern, values);
  const points = [];
  for (const { t, v } of chosen) {
    if (!points.length || points[points.length - 1].v !== v) points.push({ t, v, join: points.length ? 'hold' : 'line' });
  }
  return [...points, { t: pattern.length, v: points[points.length - 1].v, join: 'hold' }];
}

function steppedChanges(r, pattern, values) {
  let before = -1;
  return changingSteps(r, pattern, 1).map(({ t, a }) => {
    const level = lean(a, r.bias);
    // Without weights a change always goes to a different value. Weights are followed exactly instead.
    if (values && !r.weights && values.length > 1 && before >= 0) {
      const other = Math.min(values.length - 2, Math.floor(level * (values.length - 1)));
      before = other >= before ? other + 1 : other;
    } else {
      before = valueForLevel(level, values);
    }
    return { t, v: before };
  });
}

/** Reads the curve that the method would make once per grid step. */
function steppedSamples(r, pattern, values) {
  const curve = tidyPattern(METHOD_FUNCTIONS[r.method](r, { ...pattern, stepped: true }), pattern.length);
  const { controls, steppedControls } = METHODS.find((m) => m.id === r.method);
  const timing = controls.includes('swing') || steppedControls.includes('swing') ? r : { ...r, swing: 0 };
  // Hits are at the start of a step. Other curves are read in the middle of it.
  const finest = READ_EVERY[r.method]?.(pattern.grid) ?? pattern.grid;
  const offset = READ_AT_START.includes(r.method) ? 0 : finest / 2;
  for (let grid = finest; ; grid *= 2) {
    const samples = gridSteps(timing, { ...pattern, grid }).map(({ t }) => ({
      t, v: valueForLevel(valueAt(curve, Math.min(pattern.length - SAME_TIME, t + offset)), values),
    }));
    const changes = samples.filter((s, i) => i === 0 || s.v !== samples[i - 1].v).length;
    if (changes < pattern.budget || samples.length < 3) return samples;
  }
}

// --- From pattern to lane ---

/** Copies the pattern along the lane, cuts it at the end and scales it to lo..hi (or to the allowed values). */
function finish(pattern, r, length, lengthBeats, values) {
  const toRange = values
    ? (v) => Math.min(r.hi, Math.max(r.lo, values[v].v))
    : (v) => Math.min(r.hi, Math.max(r.lo, r.lo + v * (r.hi - r.lo)));
  const scaled = pattern.map((p) => ({ ...p, v: toRange(p.v) }));
  const lane = [];
  for (let k = 0; k * length < lengthBeats - SAME_TIME; k++) {
    const start = k * length;
    const left = lengthBeats - start;
    append(lane, left < length - SAME_TIME ? cutAt(scaled, left) : scaled, start);
  }
  lane[lane.length - 1] = { ...lane[lane.length - 1], t: lengthBeats };
  return dropUnneeded(lane);
}

function append(lane, points, start) {
  const [first, ...rest] = points;
  const before = lane[lane.length - 1];
  if (!before) lane.push(first);
  else if (Math.abs(before.v - first.v) > 1e-6) lane.push({ ...first, t: before.t, join: 'hold' });
  for (const p of rest) lane.push({ ...p, t: roundTo(start + p.t, 1e6) });
}

/** The start of a pattern, up to `end`. */
function cutAt(points, end) {
  const next = points.findIndex((p) => p.t >= end - SAME_TIME);
  const p = points[next];
  if (p.t - end < SAME_TIME) return [...points.slice(0, next), { ...p, t: end }];
  if (p.join === 'hold') return [...points.slice(0, next), { t: end, v: points[next - 1].v, join: 'hold' }];
  return dropClose(slice(points, 0, end));
}

/** Points closer than this (beats) cannot be told apart in Live's text format. */
const TOO_CLOSE = 0.0005;

/** Cutting a very steep bend can leave points almost on top of each other. Leaves one of each such pair out. */
function dropClose(points) {
  const out = [];
  points.forEach((p, i) => {
    const before = out[out.length - 1];
    const pair = out[out.length - 2];
    const next = points[i + 1];
    const beforeJumps = pair && pair.t === before.t;
    if (!before || p.t - before.t >= TOO_CLOSE) out.push(p);
    else if (p.join === 'hold' && p.t <= before.t) {
      // Two jumps at one time are one jump, and a jump at the very start only sets the first value.
      if (beforeJumps || !pair) out[out.length - 1] = { ...before, v: p.v };
      else out.push({ ...p, t: before.t });
    } else if (next && next.t !== p.t) {
      // Left out: the next point is far enough away to take over.
    } else if (out.length > 1) {
      // The end of the lane and a point that jumps have to stay, so there the earlier point gives way.
      const t = Math.max(before.t, p.t);
      if (beforeJumps && out.length > 2) out[out.length - 2] = { ...pair, t };
      out[out.length - 1] = { ...before, t, v: p.v };
    } else if (!next) out.push(p);
  });
  return out;
}

/** Removes points in the middle of a flat stretch and turns bends between equal values into lines. */
function dropUnneeded(points) {
  const flat = points.map((p, i) => {
    if (p.join !== 'bend' || Math.abs(p.v - points[i - 1].v) > 1e-9) return p;
    return { t: p.t, v: p.v, join: 'line' };
  });
  const out = [];
  flat.forEach((p, i) => {
    const before = out[out.length - 1];
    const next = flat[i + 1];
    const middle = before && next && Math.abs(before.v - p.v) < 1e-9 && p.t > before.t
      && (next.join === 'hold' || (next.join === 'line' && Math.abs(next.v - p.v) < 1e-9));
    if (!middle) out.push(p);
  });
  return out;
}
