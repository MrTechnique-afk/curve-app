// Copyright 2015 Emilie Gillet.
//
// Author: Emilie Gillet (emilie.o.gillet@gmail.com)
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.

// The parts of Marbles that Curve uses, ported to JavaScript from https://github.com/pichenettes/eurorack
// (marbles/random, commit f4cfa76): the loop of random values, the way values are spread, and the glide.
// Names follow the original, so that the two can be read side by side. The original computes in 32-bit floats,
// so every operation here is rounded with Math.fround. test/loop-methods.test.mjs compares it with output of the original.
// Curve's own addition is `inTime`.

import { PITCH_HIGH, PITCH_LOW, RAISED_COSINE, SPREAD_75 } from './marbles-tables.mjs';

const f = Math.fround;
const LOOP_SIZE = 16;
const HISTORY_SIZE = 16;
const MAX_UINT32 = 4294967296;
const next32 = (word) => (Math.imul(word, 1664525) + 1013904223) >>> 0;
const clamp = (x, min, max) => (x < min ? min : x > max ? max : x);

/** random_generator.h and random_stream.h */
export class RandomGenerator {
  constructor(seed) { this.state = seed >>> 0; }
  getFloat() {
    this.state = next32(this.state);
    return f(f(this.state) / MAX_UINT32);
  }
}

/**
 * random_sequence.h: a loop of up to 16 random values. With deja vu at 0 every value is new, and at 0.5 the loop repeats exactly.
 * The original can also play the loop in random order above 0.5. Curve does not use that, so it is left out.
 */
export class RandomSequence {
  /**
   * @param {RandomGenerator} stream
   * @param {{length:number, dejaVu:number, inTime?:boolean}} options `inTime`: a new value takes the place of the one whose
   *   turn it is. In the original it goes to the end of the loop, which then starts again, so the loop moves against the bar.
   */
  constructor(stream, { length, dejaVu, inTime = false }) {
    this.stream = stream;
    this.length = length;
    this.dejaVu = f(dejaVu);
    this.inTime = inTime;
    this.loop = Float32Array.from({ length: LOOP_SIZE }, () => stream.getFloat());
    this.history = new Float32Array(HISTORY_SIZE);
    this.writeHead = 0;
    this.step = 0;
    this.recordHead = 0;
  }

  nextValue() {
    const root = f(f(2 * this.dejaVu) - 1);
    const mutate = this.stream.getFloat() < f(root * root);
    if (mutate && !this.inTime) {
      this.loop[this.writeHead] = this.stream.getFloat();
      this.writeHead = (this.writeHead + 1) % LOOP_SIZE;
      this.step = this.length - 1;
    } else {
      this.step = (this.step + 1) % this.length;
      if (mutate) this.loop[this.place()] = this.stream.getFloat();
    }
    const value = this.loop[this.place()];
    const result = value >= 1 ? f(value - 1) : value;
    this.history[this.recordHead] = result;
    this.recordHead = (this.recordHead + 1) % HISTORY_SIZE;
    return result;
  }

  place() { return (this.writeHead + LOOP_SIZE - this.length + this.step) % LOOP_SIZE; }

  /**
   * The last value as another output of the module sees it: a different number that repeats and changes at the same steps.
   * @param {number} hash not 0. The original has one for X2 and one for X3; Curve has one for each lane.
   */
  replay(hash) {
    const last = this.history[(this.recordHead + HISTORY_SIZE - 1) % HISTORY_SIZE];
    return f(f(next32((Math.trunc(f(last * MAX_UINT32)) ^ hash) >>> 0)) / MAX_UINT32);
  }
}

function interpolate(table, offset, position) {
  const i = Math.trunc(position);
  const a = table[offset + i];
  const b = table[offset + i + 1] ?? 0;
  return f(a + f(f(b - a) * f(position - i)));
}
const crossfade = (a, b, fade) => f(a + f(f(b - a) * fade));

const LOW_END = f(0.05);
const HIGH_END = f(0.95);
/**
 * distributions.h, BetaDistributionSample with Spread at 75%: values fall over the whole range, most of them near `bias`.
 * @param {number} uniform @param {number} bias 0..1
 */
export function spreadSample(uniform, bias) {
  const flip = bias > 0.5;
  let u = flip ? f(1 - uniform) : uniform;
  const place = f((flip ? f(1 - bias) : bias) * 8);
  const row = Math.trunc(place);
  let part = 0;
  if (u <= LOW_END) { part = 129; u = f(u * 20); } else if (u >= HIGH_END) { part = 258; u = f(f(u - HIGH_END) * 20); }
  // The original repeats its last row, so that a bias of exactly one half can be read too.
  const read = (n) => interpolate(SPREAD_75, Math.min(n, 4) * 387 + part, f(u * 128));
  const a = read(row);
  const value = f(a + f(f(read(row + 1) - a) * f(place - row)));
  return flip ? f(1 - value) : value;
}

/** stmlib/dsp/units.h */
function semitonesToRatio(semitones) {
  const pitch = f(semitones + 128);
  const whole = Math.trunc(pitch);
  return f(PITCH_HIGH[whole] * PITCH_LOW[Math.trunc(f(f(pitch - whole) * 256))]);
}

const NEAR_ZERO = f(0.05);
const BLEND_FROM = f(0.6);
/** lag_processor.cc: the glide. Low smoothness jumps and settles, 80% is a straight line, 100% is a rounded move. */
export class LagProcessor {
  constructor() { this.rampStart = this.rampValue = this.lowPass = this.previousPhase = 0; }
  resetRamp() { this.rampStart = this.rampValue; }
  /** @param {number} value where it goes @param {number} smoothness 0..1 @param {number} phase how far it is through this step */
  process(value, smoothness, phase) {
    let frequency = f(phase - this.previousPhase);
    if (frequency < 0) frequency = f(frequency + 1);
    this.previousPhase = phase;
    frequency = Math.min(1, f(f(frequency * 0.25) * semitonesToRatio(f(84 * f(1 - smoothness)))));
    if (smoothness <= NEAR_ZERO) frequency = f(frequency + f(f(20 * f(NEAR_ZERO - smoothness)) * f(1 - frequency)));
    this.lowPass = f(this.lowPass + f(frequency * f(value - this.lowPass)));
    const rampShare = clamp(f(f(smoothness - BLEND_FROM) * 5), 0, 1);
    const straight = clamp(f(f(1 - smoothness) * 5), 0, 1);
    this.rampValue = crossfade(this.rampStart, value, crossfade(interpolate(RAISED_COSINE, 0, f(phase * 256)), phase, straight));
    return crossfade(this.lowPass, this.rampValue, rampShare);
  }
}
