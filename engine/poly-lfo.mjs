// Copyright 2013 Emilie Gillet.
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

// The Poly LFO of Frames, ported to JavaScript from https://github.com/pichenettes/eurorack
// (frames/poly_lfo.cc, commit f4cfa76): four waves, each pushed by the one beside it.
// Curve sets the phases from the beat. The module lets them run at a frequency.

import { WAVES } from './poly-lfo-tables.mjs';

export const CHANNELS = 4;
const SINE = 17;
const int16 = (x) => (x << 16) >> 16;

/** One waveform at a phase of 0 to 2^32. */
function wave(table, phase) {
  const i = table * 257 + (phase >>> 24);
  return int16((WAVES[i] << 8) + (Math.imul(WAVES[i + 1] - WAVES[i], phase & 0xffffff) >> 16) - 32768);
}

export class PolyLfo {
  /** Settings are 0 to 65535, as on the module. @param {{shape:number, coupling:number}} settings coupling: 32768 is none */
  constructor({ shape, coupling }) {
    this.shape = shape;
    const x = coupling - 32768;
    const square = Math.imul(x, x) >> 15;
    this.coupling = (((x + 3 * (x > 0 ? square : -square)) >> 2) >> 4) * 10;
    this.value = [0, 0, 0, 0];
  }

  /**
   * One control step. @param {number[]} phases of the four waves, 0 to 2^32 @returns {number[]} 0 to 65535
   */
  render(phases) {
    const table = this.shape >> 12;
    return phases.map((own, i) => {
      const push = this.coupling > 0 ? Math.imul(this.value[(i + 1) % CHANNELS], this.coupling) : Math.imul(this.value[(i + CHANNELS - 1) % CHANNELS], -this.coupling);
      const phase = (own + push) >>> 0;
      const a = wave(table, phase);
      this.value[i] = wave(SINE, phase);
      return int16(a + (Math.imul(wave(table + 1, phase) - a, (this.shape << 4) & 0xffff) >> 16)) + 32768;
    });
  }
}
