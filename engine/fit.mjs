// Turns any function of time into the fewest line and bend segments that stay
// within a tolerance.
//
// 1. Sample the function, adding samples until straight lines between them would
//    be well within tolerance, and find jumps.
// 2. Between jumps and breaks, pick places where a segment may end: turning
//    points, inflections, and a few places between them.
// 3. For each pair of places, find which bend amounts (in hundredths) keep every
//    sample tried within tolerance. At a given time the curve only rises as the amount
//    rises, so each sample leaves one unbroken range of amounts.
// 4. Take the route with the fewest segments, then check it on every sample and
//    between the samples. A segment that fails is ruled out and the route
//    is found again.

import { bendShape, valueAt, valueBefore } from './curve.mjs';

/** @typedef {import('./curve.mjs').Point} Point */

/** Bend amounts -1..1 in hundredths, as table columns; STRAIGHT is amount 0. */
const AMOUNTS = 201;
const STRAIGHT = 100;
const COLUMNS = 256;
/** Share of the tolerance used on samples, and in the check between samples. */
const SAMPLE_SHARE = 0.93;
const CHECK_SHARE = 0.95;
/** How close to a break the value on either side is read, in beats. */
const SIDE = 1e-10;
/** Failed candidates in a row before a longer segment is no longer tried. */
const GIVE_UP = 3;
/** How many of the furthest places reached are continued from. */
const FURTHEST = 4;
const PARTS_BETWEEN_FEATURES = 8;
/** Samples per beat before any are added. */
const SAMPLES_PER_BEAT = 16;
/** Where each gap between samples is probed. Uneven, so that a repeating function cannot hide. */
const PROBE_A = 0.29;
const PROBE_B = 0.7;
/** A gap is split until its probes are this share of the tolerance from a straight line. */
const STRAIGHT_SHARE = 1 / 16;
const SMALLEST_GAP = 1e-9;
/** Extra places to check in the first and last gap, where bends are steepest. */
const EDGE_CHECKS = [0.0002, 0.002, 0.01, 0.04, 0.1, 0.18, 0.28, 0.5, 0.62, 0.72, 0.82, 0.9, 0.96, 0.99, 0.998, 0.9998];

/** @type {Float64Array|null} */
let table = null;

/**
 * Heights of every bend amount at fixed times. The times are packed towards both
 * ends (x = u^4 / (u^4 + (1-u)^4)), because strong bends are vertical there.
 */
function heights() {
  if (table) return table;
  table = new Float64Array((COLUMNS + 2) * AMOUNTS);
  for (let c = 0; c <= COLUMNS + 1; c++) {
    const u = Math.min(1, c / COLUMNS);
    const x = u ** 4 / (u ** 4 + (1 - u) ** 4);
    for (let a = 0; a <= STRAIGHT; a++) {
      const height = bendShape((a - STRAIGHT) / 100, x);
      table[c * AMOUNTS + a] = height;
      // The opposite bend is the same curve turned by half a turn.
      if (c <= COLUMNS) table[(COLUMNS - c) * AMOUNTS + AMOUNTS - 1 - a] = 1 - height;
      else table[c * AMOUNTS + AMOUNTS - 1 - a] = 1;
    }
  }
  return table;
}

/**
 * Fit a function with the fewest line and bend points.
 * The result is never further than `tolerance` from f, measured with the bend
 * rounded to 2 decimals. Points lie on the function, so the result never leaves
 * the function's own range. Jumps in f are found and kept as jumps; name them in
 * `breaks` when they are known, since a spike narrower than about 1/16 beat
 * can otherwise be missed. If f differs right at `end`, the result ends with that jump.
 * @param {(t:number)=>number} f values are limited to 0..1
 * @param {{start:number, end:number, tolerance?:number, breaks?:number[], maxPoints?:number}} options
 * @returns {Point[]}
 */
export function fitBends(f, { start, end, tolerance = 0.01, breaks = [], maxPoints = 1000 }) {
  if (!(end > start)) throw new Error('The end of the curve must come after its start.');
  if (!(tolerance > 0)) throw new Error('The accuracy setting must be more than 0.');
  const read = (t) => {
    const v = f(t);
    if (!Number.isFinite(v)) throw new Error(`The curve has no value at beat ${t}.`);
    return v < 0 ? 0 : v > 1 ? 1 : v;
  };

  const stops = [start, ...cleanBreaks(breaks, start, end), end];
  const pieces = [];
  for (let i = 1; i < stops.length; i++) {
    pieces.push(...samplePieces(read, stops[i - 1], stops[i], tolerance, i === stops.length - 1));
  }

  const points = [{ t: start, v: pieces[0].v[0], join: 'line' }];
  pieces.forEach((piece, i) => {
    const next = pieces[i + 1];
    const after = next ? next.v[0] : piece.valueAtEnd;
    const from = points[points.length - 1].v;
    const left = piece.v[piece.v.length - 1];
    const jumps = Math.abs(after - left) > tolerance / 4;
    // Without a jump both pieces share the point, so use the one value for both.
    if (!jumps) piece.v[piece.v.length - 1] = after;
    piece.v[0] = from;
    points.push(...fitPiece(piece, tolerance, jumps));
    if (jumps) points.push({ t: piece.t[piece.t.length - 1], v: after, join: 'hold' });
  });

  if (points.length > maxPoints) {
    const error = new Error(
      `This curve needs ${points.length} points and the most allowed is ${maxPoints}. Use less movement, a shorter length or a lower accuracy.`,
    );
    /** @type {any} */ (error).code = 'TOO_MANY_POINTS';
    throw error;
  }
  return points;
}

/** Fits bends to a function whose end meets its start. Allows more error only if there would be too many points. */
export function fitLoop(f, { length, budget, tolerance }, breaks) {
  let points;
  for (let allowed = tolerance; allowed < 0.5; allowed *= 1.5) {
    points = fitBends(f, { start: 0, end: length, tolerance: allowed, breaks, maxPoints: Infinity });
    if (points.length <= budget) break;
  }
  return points.map((p, i) => (i === points.length - 1 ? { ...p, v: points[0].v } : p));
}

/** Breaks inside the range, in order, without repeats. */
function cleanBreaks(breaks, start, end) {
  const sorted = breaks.filter((b) => b > start + 1e-7 && b < end - 1e-7).sort((a, b) => a - b);
  return sorted.filter((b, i) => i === 0 || b - sorted[i - 1] > 1e-7);
}

// --- Sampling ---

/** Value just after a stop. A stop can land a rounding error before its jump. */
function valueAfter(read, t, tolerance) {
  const at = read(t);
  const next = read(t + SIDE);
  return isJump(read, t, at, next, 1, tolerance) ? next : at;
}

/** Value just before a stop. */
function valueJustBefore(read, t, tolerance) {
  const at = read(t);
  const previous = read(t - SIDE);
  return isJump(read, t, at, previous, -1, tolerance) ? previous : at;
}

/**
 * Whether the value beside t belongs to a jump. A very steep bend also differs
 * a little there, but the difference shrinks closer to t; a jump's does not.
 */
function isJump(read, t, at, beside, side, tolerance) {
  const gap = Math.abs(beside - at);
  if (gap <= tolerance / 4) return false;
  const closer = Math.max(1e-12, Math.abs(t) * 1e-15);
  return Math.abs(read(t + side * closer) - at) > gap * 0.6;
}

/**
 * A stretch without jumps. `p[i]` and `q[i]` are the two probes between samples i and i + 1.
 * @typedef {{t:number[], v:number[], p:number[], q:number[], valueAtEnd:number}} Piece
 */

/**
 * Sample one stretch, split wherever the function jumps.
 * @returns {Piece[]}
 */
function samplePieces(read, a, b, tolerance, isLast) {
  const pieces = [];
  let piece = { t: [a], v: [valueAfter(read, a, tolerance)], p: [], q: [], valueAtEnd: 0 };

  const addGap = (tb, vb) => {
    const ta = piece.t[piece.t.length - 1];
    const va = piece.v[piece.v.length - 1];
    const p = read(ta + (tb - ta) * PROBE_A);
    const q = read(ta + (tb - ta) * PROBE_B);
    const room = tolerance * STRAIGHT_SHARE;
    const isStraight =
      Math.abs(p - (va + (vb - va) * PROBE_A)) <= room && Math.abs(q - (va + (vb - va) * PROBE_B)) <= room;
    if (isStraight || tb - ta < SMALLEST_GAP) {
      piece.t.push(tb);
      piece.v.push(vb);
      piece.p.push(p);
      piece.q.push(q);
      return;
    }
    const jump = findJump(read, ta, va, tb, vb, tolerance);
    if (!jump) {
      const middle = (ta + tb) / 2;
      addGap(middle, read(middle));
      addGap(tb, vb);
      return;
    }
    if (jump.t > ta) addGap(jump.t, jump.before);
    pieces.push({ ...piece, valueAtEnd: jump.after });
    piece = { t: [jump.t], v: [jump.after], p: [], q: [], valueAtEnd: 0 };
    if (jump.t < tb) addGap(tb, vb);
  };

  const count = Math.max(16, Math.ceil((b - a) * SAMPLES_PER_BEAT));
  for (let i = 1; i < count; i++) {
    const t = a + ((b - a) * i) / count;
    addGap(t, read(t));
  }
  addGap(b, valueJustBefore(read, b, tolerance));
  // Later stretches read their own first value; only the last one needs this.
  piece.valueAtEnd = isLast ? read(b) : piece.v[piece.v.length - 1];
  pieces.push(piece);
  return pieces;
}

/** Halve the gap towards the larger change. A jump keeps its size, a slope does not. */
function findJump(read, a, va, b, vb, tolerance) {
  if (Math.abs(vb - va) <= tolerance / 4) return null;
  const [start, stop] = [a, b];
  for (let i = 0; i < 50 && b - a > 2e-12; i++) {
    const m = (a + b) / 2;
    if (m <= a || m >= b) break;
    const vm = read(m);
    if (Math.abs(vm - va) >= Math.abs(vb - vm)) [b, vb] = [m, vm];
    else [a, va] = [m, vm];
    if (Math.abs(vb - va) <= tolerance / 4) return null;
  }
  // Put the jump on the musical grid when it is a rounding error away from it.
  const grid = Math.round(b * 96) / 96;
  let t = Math.abs(grid - b) < SMALLEST_GAP ? grid : b;
  if (stop - t < SMALLEST_GAP) t = stop;
  if (t - start < SMALLEST_GAP) t = start;
  return { t, before: va, after: vb };
}

// --- Choosing segments ---

/** @typedef {{lo:number, hi:number}} Range bend amounts that fit, as table columns */

/**
 * Points for one stretch, without its first one. When a jump follows and the
 * last part is level, that part gets no point: the jump already holds the value.
 * @param {Piece} piece
 * @param {number} tolerance
 * @param {boolean} jumpFollows
 * @returns {Point[]}
 */
function fitPiece(piece, tolerance, jumpFollows) {
  const { t, v } = piece;
  if (t.length < 2) return [];
  const { places, preferred, ends } = findPlaces(piece, tolerance);
  const known = new Map();
  const edgesFrom = (from) => {
    if (!known.has(from)) known.set(from, findEdges(piece, { places, preferred, ends }, from, tolerance));
    return known.get(from);
  };
  const goal = jumpFollows ? levelStart(piece, tolerance * SAMPLE_SHARE) : t.length - 1;

  for (;;) {
    const route = shortestRoute(places, edgesFrom, goal);
    const chosen = route.map((edge) => edge.amount ?? (edge.amount = chooseAmount(piece, edge, tolerance)));
    if (chosen.includes(-1)) {
      for (const edge of route) edge.ruledOut = edge.amount === -1;
      continue;
    }
    return route.map((edge) => {
      const point = { t: t[edge.j], v: v[edge.j] };
      const shape = (edge.amount - STRAIGHT) / 100;
      if (shape === 0) return { ...point, join: 'line' };
      return { ...point, join: 'bend', bend: v[edge.j] > v[edge.i] ? shape : -shape };
    });
  }
}

/** First sample from which the function stays level up to the end of the stretch. */
function levelStart({ v, p, q }, tolerance) {
  let low = v[v.length - 1];
  let high = low;
  let start = v.length - 1;
  for (let i = v.length - 2; i >= 0; i--) {
    low = Math.min(low, v[i], p[i], q[i]);
    high = Math.max(high, v[i], p[i], q[i]);
    if (high - low > tolerance) break;
    start = i;
  }
  return start;
}

/**
 * Samples where a segment may end, and which of those make natural points.
 * `preferred` runs from 0 (best) to 1. `ends` are positions in `places` of the turning
 * points and the end of the stretch.
 * @returns {{places:number[], preferred:Map<number, number>, ends:number[]}}
 */
function findPlaces(piece, tolerance) {
  const end = piece.t.length - 1;
  const preferred = new Map();
  for (const i of corners(piece, tolerance)) preferred.set(i, 0);
  for (const i of inflections(piece, tolerance)) if (!preferred.has(i)) preferred.set(i, 0.3);
  const turns = new Set([...turningPoints(piece.v, tolerance / 2), end]);
  for (const i of turns) preferred.set(i, 0);
  preferred.set(0, 0);

  const features = [...preferred.keys()].sort((a, b) => a - b);
  const places = [0];
  for (let k = 1; k < features.length; k++) {
    const from = features[k - 1];
    const size = features[k] - from;
    const parts = Math.min(size, PARTS_BETWEEN_FEATURES);
    for (let p = 1; p <= parts; p++) addPlace(piece, places, from + Math.round((size * p) / parts), tolerance);
  }
  const ends = places.flatMap((i, at) => (turns.has(i) ? [at] : []));
  return { places, preferred, ends };
}

/** Add a place, with more before it if one segment cannot reach it. */
function addPlace(piece, places, j, tolerance) {
  const i = places[places.length - 1];
  if (j - i > 1) {
    const range = fittingAmounts(piece, i, j, tolerance * SAMPLE_SHARE);
    if (!range || chooseAmount(piece, { i, j, ...range }, tolerance) === -1) {
      const middle = (i + j) >> 1;
      addPlace(piece, places, middle, tolerance);
      addPlace(piece, places, j, tolerance);
      return;
    }
  }
  places.push(j);
}

/** Highs and lows that stand out by at least `size`. */
function turningPoints(v, size) {
  const found = [];
  let high = 0;
  let low = 0;
  let direction = 0;
  for (let i = 1; i < v.length; i++) {
    if (v[i] > v[high]) high = i;
    if (v[i] < v[low]) low = i;
    if (direction >= 0 && v[high] - v[i] > size) {
      if (high > 0) found.push(high);
      direction = -1;
      low = i;
      high = i;
    } else if (direction <= 0 && v[i] - v[low] > size) {
      if (low > 0) found.push(low);
      direction = 1;
      low = i;
      high = i;
    }
  }
  return found;
}

function slopes({ t, v }) {
  const out = new Array(t.length - 1);
  for (let i = 0; i < out.length; i++) out[i] = (v[i + 1] - v[i]) / (t[i + 1] - t[i]);
  return out;
}

/** Places where the curve changes from bending one way to bending the other. */
function inflections(piece, tolerance) {
  const { t, v } = piece;
  const slope = slopes(piece);
  const found = [];
  let start = 0;
  let latest = 0;
  let sign = 0;
  for (let i = 1; i < slope.length; i++) {
    const change = slope[i] - slope[i - 1];
    if (Math.abs(change) < 1e-7) continue;
    const now = Math.sign(change);
    if (sign !== 0 && now !== sign) {
      const middle = (latest + i) >> 1;
      // Bending too slight to matter does not count.
      if (sagitta(t, v, start, middle) > tolerance / 4) found.push(middle);
      start = middle;
    }
    sign = now;
    latest = i;
  }
  return found;
}

/** Largest distance between the samples and a straight line from i to j. */
function sagitta(t, v, i, j) {
  const slope = (v[j] - v[i]) / (t[j] - t[i]);
  let most = 0;
  for (let k = i + 1; k < j; k++) most = Math.max(most, Math.abs(v[k] - v[i] - slope * (t[k] - t[i])));
  return most;
}

/** Sharp changes of direction, where one sample turns far more than its neighbours. */
function corners(piece, tolerance) {
  const slope = slopes(piece);
  const turn = slope.map((s, i) => (i === 0 ? 0 : Math.abs(s - slope[i - 1])));
  const found = [];
  for (let i = 1; i < turn.length; i++) {
    const sharp = turn[i] > tolerance * SAMPLES_PER_BEAT;
    if (sharp && turn[i] > 3 * ((turn[i - 1] ?? 0) + (turn[i + 1] ?? 0))) found.push(i);
  }
  return found;
}

/** @typedef {{i:number, j:number, from:number, to:number, lo:number, hi:number, cost:number, ruledOut:boolean, amount?:number}} Edge */

/** Segments that fit and start at one place. */
function findEdges(piece, { places, preferred, ends }, from, tolerance) {
  /** @type {Edge[]} */
  const edges = [];
  const i = places[from];
  const tryTo = (to) => {
    const j = places[to];
    let range = fittingAmounts(piece, i, j, tolerance * SAMPLE_SHARE);
    // Neighbouring samples are always joinable: the sampling made sure of it.
    if (!range && j - i === 1) range = { lo: STRAIGHT, hi: STRAIGHT };
    if (!range) return false;
    // Of routes with equally few segments, prefer natural points and a loose fit.
    const cost = (preferred.get(j) ?? 1) + 2 / (range.hi - range.lo + 1);
    edges.push({ i, j, from, to, ...range, cost, ruledOut: false });
    return true;
  };

  let failed = 0;
  let to = from + 1;
  // Far away, places are tried further apart: only very flat stretches get there.
  for (; to < places.length && failed < GIVE_UP; to += 1 + ((to - from) >> 5)) failed = tryTo(to) ? 0 : failed + 1;
  // Part of a strong bend can need several segments where the whole needs one, so
  // the next two turning points are always tried.
  for (const end of ends.slice(firstAtLeast(ends, to), firstAtLeast(ends, to) + 2)) tryTo(end);
  return edges;
}

/** Index of the first number in a sorted list that is at least n. */
function firstAtLeast(sorted, n) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < n) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Fewest segments from the first place to one at or after sample `goalSample`.
 * Works one segment at a time: all places reachable with 1, then with 2, and so on.
 * @param {number[]} places
 * @param {(from:number)=>Edge[]} edgesFrom
 * @param {number} goalSample
 * @returns {Edge[]}
 */
function shortestRoute(places, edgesFrom, goalSample) {
  /** @type {Map<number, {cost:number, edge:Edge|null}>} */
  const reached = new Map([[0, { cost: 0, edge: null }]]);
  let starts = [0];
  let goal = places[0] >= goalSample ? 0 : -1;
  while (goal < 0) {
    const fresh = new Map();
    for (const from of starts) {
      const soFar = reached.get(from).cost;
      for (const edge of edgesFrom(from)) {
        if (edge.ruledOut || reached.has(edge.to)) continue;
        const cost = soFar + edge.cost;
        if (!(fresh.get(edge.to)?.cost <= cost)) fresh.set(edge.to, { cost, edge });
      }
    }
    for (const [place, how] of fresh) {
      reached.set(place, how);
      if (places[place] >= goalSample && (goal < 0 || how.cost < reached.get(goal).cost)) goal = place;
    }
    // The furthest places lead on to the fewest segments.
    starts = [...fresh.keys()].sort((x, y) => y - x).slice(0, FURTHEST);
  }
  const route = [];
  for (let edge = reached.get(goal).edge; edge; edge = reached.get(edge.from).edge) route.push(edge);
  return route.reverse();
}

// --- Bend amounts ---

/**
 * Bend amounts that keep the samples between i and j within tolerance.
 * @returns {Range|null}
 */
function fittingAmounts({ t, v, p, q }, i, j, tolerance) {
  const span = t[j] - t[i];
  const change = v[j] - v[i];
  if (Math.abs(change) < 1e-9) {
    for (let k = i; k < j; k++) {
      if (Math.max(Math.abs(v[k] - v[i]), Math.abs(p[k] - v[i]), Math.abs(q[k] - v[i])) > tolerance) return null;
    }
    return { lo: STRAIGHT, hi: STRAIGHT };
  }
  const grid = heights();
  const room = tolerance / Math.abs(change);
  let lo = 0;
  let hi = AMOUNTS - 1;

  const narrow = (time, value) => {
    const y = (value - v[i]) / change;
    if (y < -room || y > 1 + room) return false;
    const x = (time - t[i]) / span;
    const r = Math.sqrt(Math.sqrt(x / (1 - x)));
    const place = (r / (1 + r)) * COLUMNS;
    const column = place | 0;
    const part = place - column;
    const at = column * AMOUNTS;
    const height = (a) => grid[at + a] * (1 - part) + grid[at + AMOUNTS + a] * part;
    if (height(lo) < y - room) {
      if (height(hi) < y - room) return false;
      let below = lo;
      let ok = hi;
      while (ok - below > 1) {
        const mid = (below + ok) >> 1;
        if (height(mid) < y - room) below = mid;
        else ok = mid;
      }
      lo = ok;
    }
    if (height(hi) > y + room) {
      if (height(lo) > y + room) return false;
      let ok = lo;
      let above = hi;
      while (above - ok > 1) {
        const mid = (ok + above) >> 1;
        if (height(mid) > y + room) above = mid;
        else ok = mid;
      }
      hi = ok;
    }
    return true;
  };

  // About 16 samples are enough to choose a route; the chosen segments are then
  // checked on every sample. The middle comes first, as it rules out most.
  const size = j - i;
  const middle = i + (size >> 1);
  if (size > 1 && !narrow(t[middle], v[middle])) return null;
  const step = Math.max(1, size >> 4);
  for (let k = i + step; k < j; k += step) if (!narrow(t[k], v[k])) return null;
  if (size < 4) {
    for (let k = i; k < j; k++) {
      const gap = t[k + 1] - t[k];
      if (!narrow(t[k] + gap * PROBE_A, p[k]) || !narrow(t[k] + gap * PROBE_B, q[k])) return null;
    }
  }
  return { lo, hi };
}

/**
 * The amount with the smallest error, or straight when that is about as good.
 * @returns {number} table column, or -1 when none passes the check between samples
 */
function chooseAmount(piece, { i, j, lo, hi }, tolerance) {
  let [a, b] = [lo, hi];
  const known = new Map();
  const error = (amount) => {
    if (!known.has(amount)) known.set(amount, sampleError(piece, i, j, amount));
    return known.get(amount);
  };
  while (b - a > 2) {
    const mid = (a + b) >> 1;
    if (error(mid) <= error(mid + 1)) b = mid;
    else a = mid + 1;
  }
  let best = a;
  for (let k = a + 1; k <= b; k++) if (error(k) < error(best)) best = k;
  const straightFits = lo <= STRAIGHT && hi >= STRAIGHT;
  if (straightFits && error(STRAIGHT) <= error(best) + tolerance * 0.05) best = STRAIGHT;
  if (segmentError(piece, i, j, best) <= tolerance * CHECK_SHARE) return best;
  // Neighbouring samples can always be joined by a straight line.
  return j - i === 1 ? STRAIGHT : -1;
}

/** Largest distance on the samples and probes only, read from the table. */
function sampleError({ t, v, p, q }, i, j, amount) {
  const grid = heights();
  const span = t[j] - t[i];
  const change = v[j] - v[i];
  let most = 0;
  const check = (time, value) => {
    const x = (time - t[i]) / span;
    const r = Math.sqrt(Math.sqrt(x / (1 - x)));
    const place = (r / (1 + r)) * COLUMNS;
    const at = (place | 0) * AMOUNTS + amount;
    const height = grid[at] + (grid[at + AMOUNTS] - grid[at]) * (place - (place | 0));
    const miss = Math.abs(v[i] + change * height - value);
    if (miss > most) most = miss;
  };
  for (let k = i; k < j; k++) {
    if (k > i) check(t[k], v[k]);
    if (j - i < 8) {
      check(t[k] + (t[k + 1] - t[k]) * PROBE_A, p[k]);
      check(t[k] + (t[k + 1] - t[k]) * PROBE_B, q[k]);
    }
  }
  return most;
}

/** Largest distance from the function, on the samples and between them. */
function segmentError({ t, v, p, q }, i, j, amount) {
  const span = t[j] - t[i];
  const change = v[j] - v[i];
  const shape = (amount - STRAIGHT) / 100;
  let most = 0;
  const check = (time, value) => {
    const miss = Math.abs(v[i] + change * bendShape(shape, (time - t[i]) / span) - value);
    if (miss > most) most = miss;
  };
  for (let k = i; k < j; k++) {
    if (k > i) check(t[k], v[k]);
    const gap = t[k + 1] - t[k];
    check(t[k] + gap * PROBE_A, p[k]);
    check(t[k] + gap * PROBE_B, q[k]);
  }
  for (const k of j - i === 1 ? [i] : [i, j - 1]) {
    for (const part of EDGE_CHECKS) check(t[k] + (t[k + 1] - t[k]) * part, insideGap(v[k], p[k], q[k], v[k + 1], part));
  }
  return most;
}

/** The function inside a gap: straight lines through its two ends and its probes. */
function insideGap(a, p, q, b, part) {
  if (part <= PROBE_A) return a + ((p - a) * part) / PROBE_A;
  if (part <= PROBE_B) return p + ((q - p) * (part - PROBE_A)) / (PROBE_B - PROBE_A);
  return q + ((b - q) * (part - PROBE_B)) / (1 - PROBE_B);
}

// --- Two lines in one ---

/** Points of the two lines that are closer than this (beats) count as one. */
const CLOSE = 0.002;

/**
 * One line made from two, with as few points as the tolerance and the budget allow. Jumps of either line stay jumps.
 * @param {Point[]} a from 0 to `length`
 * @param {Point[]} b from 0 to `length`
 * @param {(a:number, b:number) => number} mix the value for a value of each
 * @param {{length:number, budget?:number, tolerance?:number}} options
 * @returns {Point[]}
 */
export const combineLines = (a, b, mix, options) => combineAll([a, b], mix, options);

/** The same for any number of lines. `mix` gets a value of each. */
export function combineAll(lines, mix, { length, budget = 1000, tolerance = 0.01 }) {
  const times = [...new Set(lines.flat().map((p) => p.t))].sort((x, y) => x - y)
    .filter((t, i, all) => i === 0 || t === length || (t - all[i - 1] >= CLOSE && length - t >= CLOSE));
  const before = (t) => mix(...lines.map((line) => valueBefore(line, t)));
  const after = (t) => mix(...lines.map((line) => valueAt(line, t)));
  for (let allowed = tolerance; ; allowed *= 1.5) {
    const points = [{ t: 0, v: after(0), join: 'line' }];
    for (let i = 1, from = 0; i < times.length; i++) {
      const t = times[i];
      const jumps = t < length && Math.abs(after(t) - before(t)) > 1e-6;
      if (!jumps && t < length) continue;
      const breaks = times.filter((x) => x > from && x < t);
      points.push(...fitBends((x) => (x >= t ? before(t) : after(x)), { start: from, end: t, tolerance: allowed, breaks, maxPoints: Infinity }).slice(1));
      if (jumps) points.push({ t, v: after(t), join: 'hold' });
      from = t;
    }
    if (points.length <= budget || allowed > 0.3) return points;
  }
}
