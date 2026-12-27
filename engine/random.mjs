// Seeded random numbers. The same seed gives the same numbers on every machine.
import { xoroshiro128plus, uniformFloat64, uniformInt } from '../vendor/pure-rand.mjs';
import { createNoise2D } from '../vendor/simplex-noise.mjs';

/**
 * @typedef {object} Rng
 * @property {() => number} next a number from 0 up to, but not including, 1
 * @property {(min:number, max:number) => number} int a whole number from min to max, both included
 * @property {<T>(arr:T[]) => T} pick one item of a list
 * @property {(weights:number[]) => number} weighted an index; larger weights are picked more often
 * @property {(label:string|number) => Rng} fork an independent generator that depends only on this seed and the label
 */

/** Mixes the bits of a 32-bit integer, so that neighbouring seeds give unrelated numbers. */
function mix(n) {
  let h = n | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) | 0;
}

/** Combines a seed and a label into a new seed. */
function hashLabel(seed, label) {
  let h = mix(seed ^ 0x9e3779b9);
  for (const ch of String(label)) h = mix(Math.imul(h ^ ch.codePointAt(0), 0x01000193) + 1);
  return h;
}

/**
 * Index of the weight that covers the fraction u (0..1) of the total.
 * Weights that are negative or not numbers count as 0. If all are 0, every index is equally likely.
 * @param {number[]} weights
 * @param {number} u
 * @returns {number}
 */
export function weightedIndex(weights, u) {
  if (!weights.length) return -1;
  let w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  let total = w.reduce((a, b) => a + b, 0);
  if (!(total > 0) || !Number.isFinite(total)) {
    w = w.map(() => 1);
    total = w.length;
  }
  let left = u * total;
  let last = 0;
  for (let i = 0; i < w.length; i++) {
    if (w[i] === 0) continue;
    last = i;
    if (left < w[i]) return i;
    left -= w[i];
  }
  return last;
}

/**
 * @param {number} seed
 * @returns {Rng}
 */
export function rng(seed) {
  const base = Math.trunc(Number(seed) || 0) | 0;
  const gen = xoroshiro128plus(mix(base + 0x3c6ef372));
  // The first few outputs of this generator still resemble the seed.
  for (let i = 0; i < 16; i++) gen.next();
  const next = () => uniformFloat64(gen);
  return {
    next,
    int: (min, max) => uniformInt(gen, min, max),
    pick: (arr) => arr[uniformInt(gen, 0, arr.length - 1)],
    weighted: (weights) => weightedIndex(weights, next()),
    fork: (label) => rng(hashLabel(base, label)),
  };
}

/**
 * Smooth 2D noise, about -1..1.
 * @param {Rng} random
 * @returns {(x:number, y:number) => number}
 */
export function noise2D(random) {
  return createNoise2D(random.next);
}
