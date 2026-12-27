// The method "Together": several lanes rise and fall at the same time, and each has a pattern of its own.
// The movement depends only on `recipe.movement`, the length and the meter, so lanes with the same number share it.
// The pattern comes from one of the other methods, chosen by the lane's own seed. The movement sets how high it can go.
import { rng } from './random.mjs';
import { valueAt, valueBefore } from './curve.mjs';
import { combineLines } from './fit.mjs';
import { away, bendTo, clamp01, lean, stretchAll, tidyPattern } from './pattern.mjs';

/** @typedef {import('./pattern.mjs').Point} Point */
/** @typedef {import('./pattern.mjs').Pattern} Pattern */

/** A long lane gets longer moves, not more of them. */
const MOST_MOVES = 64;
/** Which methods a lane's own pattern can come from. */
const PATTERNS = ['arcs', 'motif', 'gate', 'wobble', 'steps', 'pulses'];
const SMALL = 1e-6;

/**
 * The movement that lanes share, from 0 to 1. The end meets the start.
 * @param {number} movement a seed
 * @param {{length:number, meter:{num:number, den:number}}} place
 * @returns {Point[]}
 */
export function sharedMovement(movement, { length, meter }) {
  const random = rng(movement).fork('movement');
  const bar = (meter.num * 4) / meter.den;
  let unit = random.pick([1, 2, 2, 4]) * bar;
  while (unit > length / 2 + SMALL) unit /= 2;
  while (length / unit > MOST_MOVES) unit *= 2;
  const moves = Array.from({ length: Math.ceil(length / unit - SMALL) }, () => ({ level: random.next(), kind: random.next(), bend: random.next() }));
  moves.forEach((move, i) => { if (i) move.level = away(move.level, moves[i - 1].level, 0.35); });
  const levels = stretchAll(moves.map((move) => move.level), random.fork('range'));

  /** @type {Point[]} */
  const points = [{ t: 0, v: levels[0], join: 'line' }];
  moves.forEach(({ kind, bend }, i) => {
    const start = i * unit;
    const end = Math.min(length, start + unit);
    const [from, to] = [levels[i], levels[(i + 1) % levels.length]];
    if (kind < 0.2) points.push({ t: end, v: from, join: 'line' }, { t: end, v: to, join: 'hold' });
    else {
      // Some moves start halfway, so that a level can also stay for a while.
      if (kind > 0.7) points.push({ t: (start + end) / 2, v: from, join: 'line' });
      points.push(bendTo(end, to, (bend < 0.5 ? -1 : 1) * (0.1 + 0.8 * Math.abs(bend - 0.5))));
    }
  });
  return tidyPattern(points, length);
}

/**
 * @param {object} r a complete recipe. `jitter` is how much of the line is the lane's own pattern.
 * @param {Pattern} pattern
 * @param {Record<string, (r:object, pattern:Pattern) => Point[]>} methods
 */
export function together(r, pattern, methods) {
  const { random, budget, grid } = pattern;
  const movement = sharedMovement(r.movement, pattern);
  if (r.jitter === 0 && r.bias === 0) return movement;
  const own = ownPattern(r, { ...pattern, grid, random: random.fork('own'), budget: Math.max(3, Math.floor(budget / 3)) }, methods);
  const mix = (a, b) => lean(clamp01(a * (1 - r.jitter + r.jitter * b)), r.bias);
  // The two lines may never be high at the same moment. The result still has to use the lane's range.
  const levels = [...movement, ...own].flatMap(({ t }) => [mix(valueAt(movement, t), valueAt(own, t)), mix(valueBefore(movement, t), valueBefore(own, t))]);
  const top = Math.max(...levels);
  const scale = top > SMALL ? Math.max(...movement.map((p) => p.v)) / top : 1;
  return combineLines(movement, own, (a, b) => clamp01(scale * mix(a, b)), pattern);
}

function ownPattern(r, pattern, methods) {
  const { random, length } = pattern;
  const method = random.pick(PATTERNS);
  let grid = r.grid * random.pick([0.5, 1, 1, 2]);
  while (grid > length / 2 + SMALL) grid /= 2;
  const recipe = { ...r, method, grid, chance: 0.85, jitter: 0.4, bias: 0, density: clamp01(r.density + 0.3 * (random.next() - 0.5)) };
  return tidyPattern(methods[method](recipe, { ...pattern, grid, random: random.fork(method) }), length);
}
