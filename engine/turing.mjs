// Copyright (c) 2016 Patrick Dowling
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.


// The shift register of the Turing Machine in Ornament and Crime, ported to JavaScript from
// https://github.com/mxmxmx/O_C (software/o_c_REV/util/util_turing.h). The Turing Machine itself is a design by Tom Whitwell.

/** A loop of 3 to 31 bits. Each step, the last bit goes back to the start, and sometimes it is flipped on the way. */
export class TuringShiftRegister {
  /** @param {(n:number) => number} random a whole number from 0 to n - 1 @param {{length:number}} options */
  constructor(random, { length }) {
    this.random = random;
    this.length = length;
    /** How often a bit is flipped, 0 to 255. */
    this.probability = 128;
    this.register = 0xffffffff;
  }

  clock() {
    let s = this.register;
    if (this.probability === 255 || this.random(255) < this.probability) s = (s ^ 1) >>> 0;
    const first = (1 << (this.length - 1)) >>> 0;
    s = (s & 1 ? (s >>> 1) | first : (s >>> 1) & ~first) >>> 0;
    // Without any bit set nothing would ever change again.
    if (!s) s = (this.random(2) << (this.length - 1)) >>> 0;
    this.register = s;
    return (s & ~(0xffffffff << this.length)) >>> 0;
  }
}
