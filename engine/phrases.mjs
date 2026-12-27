// Methods that follow bars and phrases: riffs, changing waves, gates, ducking, throws and builds.
// They work like the ones in generators.mjs: 0..1 values, one repeat, no Math.sin or Math.pow.
import {
  ROUND, SAME_TIME, adjustBend, away, bendTo, clamp01, lean, pickLowest, sCurve, stepTime, stretch, stretchAll, tidyPattern,
} from './pattern.mjs';
import { slice } from './curve.mjs';

/** @typedef {import('./pattern.mjs').Point} Point */
/** @typedef {import('./pattern.mjs').Pattern} Pattern */

const SMALL = 1e-6;
const barOf = (meter) => (meter.num * 4) / meter.den;
/** @returns {Point} */
const jumpTo = (t, v) => ({ t, v, join: 'hold' });
/** @returns {Point} */
const lineTo = (t, v) => ({ t, v, join: 'line' });

/** Which idea each of four parts uses: 0 is the main one, 1 an answer, 2 another ending. */
const FORMS = [[0, 0, 0, 1], [0, 1, 0, 2], [0, 0, 1, 2], [0, 1, 0, 1], [0, 0, 0, 2]];

/** Start times of the grid steps in a part of `length` beats. */
function stepsIn(length, grid, swing) {
  const times = [];
  for (let i = 0; i * grid < length - SAME_TIME; i++) {
    const t = stepTime(i, grid, swing);
    if (t < length - SAME_TIME) times.push(t);
  }
  return times;
}

// --- Riff ---

/** How long one idea is: a bar, or more when the grid is too coarse for a rhythm inside a bar. */
function ideaLength({ length, grid, meter, budget }) {
  let unit = barOf(meter) * (grid <= 0.5 ? 1 : grid <= 1 ? 2 : 4);
  while (unit > length / 2 + SMALL && unit / 2 >= 2 * grid) unit /= 2;
  // Room for at least one note in each repeat of the idea.
  while ((length / unit) * 4 > budget && unit < length) unit *= 2;
  return Math.min(unit, length);
}

/**
 * The notes of one idea. `kind`: 'glide' moves to the value and arrives on time, 'hold' jumps and stays,
 * 'fall' jumps and falls back. `falls` is how many of the jumps fall back.
 */
function ideaNotes(r, times, meter, random, mostNotes, falls) {
  const beat = 4 / meter.den;
  const drawn = times.map((t) => {
    const onBeat = Math.abs(t / beat - Math.round(t / beat)) < SMALL;
    const [score, value, kind, bend, fall] = [random.next(), random.next(), random.next(), random.next(), random.next()];
    return { t, bend, value, score: score / (onBeat ? 1.3 : 1), kind: kind < r.smooth ? 'glide' : fall < falls ? 'fall' : 'hold' };
  });
  const [first, ...rest] = drawn;
  const count = Math.min(Math.round((0.1 + 0.85 * r.density) * rest.length), mostNotes - 1);
  const notes = count > 0 ? [first, ...pickLowest(rest.map((n) => n.score), count).map((i) => rest[i])] : [first];
  notes.forEach((note, i) => { if (i) note.value = away(note.value, notes[i - 1].value, 0.2); });
  // Each idea uses most of the range by itself. Otherwise one extreme note elsewhere would flatten it.
  const values = stretchAll(notes.map((n) => n.value), random.fork('spread'));
  return notes.map((note, i) => ({ ...note, value: values[i] }));
}

/** An idea that repeats with small changes, and an answer that starts the same way and ends differently. */
export function motif(r, pattern) {
  const { length, grid, meter, random, budget } = pattern;
  const unit = ideaLength(pattern);
  const parts = Math.ceil(length / unit - SMALL);
  const times = stepsIn(unit, grid, r.swing);
  const mostNotes = Math.max(1, Math.floor(budget / parts / 2) - 1);
  // Most riffs keep to one kind of jump, so that they sound like one idea.
  const falls = random.next() < 0.5 ? 0.1 : 0.9;
  const form = random.pick(FORMS);
  const [main, ...others] = [0, 1, 2].map((i) => ideaNotes(r, times, meter, random.fork(`idea ${i}`), mostNotes, falls));
  const half = unit / 2 - SMALL;
  const ideas = [main, ...others.map((other) => [...main.filter((n) => n.t < half), ...other.filter((n) => n.t >= half)])];

  const used = [0, 0, 0];
  const notes = [];
  for (let part = 0; part < parts; part++) {
    const letter = form[part % 4];
    const time = used[letter]++;
    const changes = random.fork(`change ${letter} ${time}`);
    ideas[letter].forEach((note, i) => {
      const [change, value, drop] = [changes.next(), changes.next(), changes.next()];
      const t = part * unit + note.t;
      if (t >= length - SAME_TIME) return;
      if (time && i && drop < 0.25 * r.jitter) return;
      notes.push({ ...note, t, value: time && change < 0.6 * r.jitter ? value : note.value });
    });
  }
  const levels = stretchAll(notes.map((n) => n.value), random.fork('range')).map((v) => lean(v, r.bias));
  return joinNotes(notes.map((n, i) => ({ ...n, v: levels[i] })), length, r.bendAmount);
}

function joinNotes(notes, length, bendAmount) {
  const points = [lineTo(0, notes[0].v)];
  notes.forEach((note, i) => {
    const last = i === notes.length - 1;
    const next = last ? { ...notes[0], t: length } : notes[i + 1];
    if (next.kind === 'glide') {
      const amount = 0.18 + 0.2 * next.bend;
      if (next.bend < 0.7) points.push(...sCurve(note.t, note.v, next.t, next.v, amount, bendAmount));
      else points.push(bendTo(next.t, next.v, adjustBend(next.v > note.v ? -amount : amount, bendAmount)));
      return;
    }
    if (note.kind === 'fall') points.push(bendTo(next.t, 0.25 * note.v, adjustBend(-0.45, bendAmount)));
    if (!last) points.push(jumpTo(next.t, next.v));
    else if (note.kind !== 'fall') points.push(jumpTo(length, note.v));
  });
  return points;
}

// --- Evolve ---

/** Smoothly read between evenly spaced values. The last one leads back to the first. */
function readLoop(values, x) {
  const at = x * values.length;
  const i = Math.floor(at);
  const part = at - i;
  const a = values[i % values.length];
  const b = values[(i + 1) % values.length];
  return a + (b - a) * part * part * (3 - 2 * part);
}

/** One wave per grid step. Its height and its place in the range follow slow curves of their own. */
export function breathe(r, pattern) {
  const { length, meter, random, budget } = pattern;
  const round = r.smooth >= 0.04;
  let cycle = pattern.grid;
  while (cycle < length && Math.ceil(length / cycle - SMALL) * (round ? 4 : 2) > budget - 2) cycle = Math.min(2 * cycle, length);
  const cycles = Math.max(1, Math.ceil(length / cycle - SMALL));

  const barsPerChange = [8, 4, 2, 1][Math.round(3 * r.density)];
  // An even number, because high and low waves take turns.
  const pairs = Math.max(1, Math.round(length / (2 * barsPerChange * barOf(meter))));
  const tallFirst = random.next() < 0.4;
  const heights = [];
  const places = [];
  for (let i = 0; i < 2 * pairs; i++) {
    const tall = (i % 2 === 0) === tallFirst;
    heights.push(tall ? 0.75 + 0.25 * random.next() : 0.08 + 0.32 * random.next());
    places.push(lean(random.next(), r.bias));
  }
  const edges = (t, top) => {
    const x = (t / (cycles * cycle)) % 1;
    const height = readLoop(heights, x);
    return readLoop(places, x) * (1 - height) + (top ? height : 0);
  };

  const levels = [];
  for (let i = 0; i <= 2 * cycles; i++) levels.push(edges((i * cycle) / 2, i % 2 === 1));
  const even = stretch(Math.min(...levels), Math.max(...levels), random.fork('range'));
  const points = [lineTo(0, even(levels[0]))];
  for (let i = 1; i < levels.length; i++) {
    const from = points[points.length - 1];
    const t = (i * cycle) / 2;
    if (round) points.push(...sCurve(from.t, from.v, t, even(levels[i]), ROUND * r.smooth, 0));
    else points.push(lineTo(t, even(levels[i])));
  }
  const whole = cycles * cycle;
  return whole - length < SAME_TIME ? points : slice(tidyPattern(points, whole), 0, length);
}

// --- Wobble ---

const SPEEDS = [1, 2, 3, 4, 6, 8];
/** The shortest wave, in beats: a 1/64 note triplet would be too fast to hear as movement. */
const SHORTEST_WAVE = 1 / 12;

/** Waves per grid step and their height, for a bar's worth of steps. */
function wobbleSteps(r, count, random, speeds) {
  const wanted = r.density * (SPEEDS.length - 1);
  const weights = speeds.map((_, i) => 1 / (1 + 0.6 * (i - wanted) * (i - wanted)));
  let speed = speeds[random.weighted(weights)];
  return Array.from({ length: count }, (_, i) => {
    const [change, level] = [random.next(), random.next()];
    // A change goes to a speed that is clearly different.
    const next = random.weighted(weights.map((w, k) => (Math.max(speeds[k] / speed, speed / speeds[k]) < 1.45 ? 0 : w)));
    if (i && change < r.chance) speed = speeds[next];
    return { speed, level: 1 - 0.75 * r.jitter * level };
  });
}

/** One wave from t0 to t1. */
function wave(t0, t1, level, r) {
  const peak = t0 + 0.5 * r.smooth * (t1 - t0);
  const points = [];
  const rounded = r.smooth > 0.6 && t1 - t0 > 0.45;
  if (peak - t0 < SAME_TIME) points.push(jumpTo(t0, level));
  else if (rounded) points.push(...sCurve(t0, 0, peak, level, ROUND, r.bendAmount));
  else points.push(bendTo(peak, level, adjustBend(0.2 * r.smooth, r.bendAmount)));
  if (rounded) points.push(...sCurve(peak, level, t1, 0, ROUND, r.bendAmount));
  else points.push(bendTo(t1, 0, adjustBend(-0.45 + 0.65 * r.smooth, r.bendAmount)));
  return points;
}

/** The speed changes on the grid. A two-bar pattern repeats, and every second time its end is different. */
export function wobble(r, pattern) {
  const { length, meter, random, budget } = pattern;
  let step = pattern.grid;
  while ((length / step) * 4 > budget) step *= 2;
  const perBar = Math.max(2, Math.round(barOf(meter) / step));
  const steps = Math.ceil(length / step - SMALL);
  let speeds = SPEEDS.filter((s) => s === 1 || step / s >= SHORTEST_WAVE - SMALL);

  for (;;) {
    const bars = [0, 1, 2].map((i) => wobbleSteps(r, perBar, random.fork(`bar ${i}`), speeds));
    const order = Array.from({ length: steps }, (_, i) => {
      const bar = Math.floor(i / perBar) % 4;
      const ending = bar === 3 && i % perBar >= perBar / 2;
      return bars[ending ? 2 : bar % 2][i % perBar];
    });
    const top = Math.max(...order.map((s) => s.level));
    const points = [lineTo(0, 0)];
    order.forEach(({ speed, level }, i) => {
      const wide = step / speed;
      for (let k = 0; k < speed; k++) {
        const start = i * step + k * wide;
        const left = length - start;
        if (left < SAME_TIME * 4) return;
        points.push(...wave(start, Math.min(start + wide, length), clamp01(lean(level / top, 0.6 * r.bias)), r));
      }
    });
    if (points.length <= budget || speeds.length === 1) return points;
    speeds = speeds.slice(0, -1);
  }
}

// --- Gate ---

/** Splits `count` steps into notes of 1 to 4 steps, mostly 2 and 3. */
function noteLengths(count, random) {
  const lengths = [];
  for (let left = count; left > 0; left -= lengths[lengths.length - 1]) {
    lengths.push(Math.min(left, 1 + random.weighted([1, 3, 3.5, 1.5])));
  }
  return lengths;
}

function gateNotes(count, random) {
  let start = 0;
  return noteLengths(count, random).map((steps) => {
    const note = { start, steps, level: random.next(), open: random.next(), skip: random.next() };
    start += steps;
    return note;
  });
}

export function gate(r, pattern) {
  const { length, meter, random, budget } = pattern;
  let { grid } = pattern;
  while ((length / grid) * 2 > budget) grid *= 2;
  const perBar = Math.max(8, Math.round(barOf(meter) / grid));
  const main = gateNotes(perBar, random.fork('main'));
  const other = gateNotes(perBar, random.fork('other'));
  // The changed bar keeps the first notes and then follows the other rhythm.
  const turn = main.find((n) => n.start >= perBar / 2)?.start ?? perBar;
  const changed = [...main.filter((n) => n.start < turn), ...gateNotes(perBar - turn, random.fork('ending')).map((n) => ({ ...n, start: n.start + turn }))];
  const answers = random.next() < 0.5;
  const barFor = (bar) => {
    if (r.jitter === 0) return main;
    if (bar % 4 === 3) return changed;
    return answers && bar % 2 === 1 && r.jitter > 0.5 ? other : main;
  };

  const notes = [];
  for (let bar = 0; bar * perBar * grid < length - SAME_TIME; bar++) {
    for (const note of barFor(bar)) {
      const first = bar * perBar + note.start;
      const t = stepTime(first, grid, r.swing);
      const end = Math.min(stepTime(first + note.steps, grid, r.swing), length);
      if (end - t < SAME_TIME * 4 || (note.start && note.skip >= r.chance)) continue;
      const wanted = Math.round(note.steps * (0.15 + 0.8 * r.density) + 0.7 * (note.open - 0.5));
      const steps = note.steps === 1 ? 0.5 : Math.min(note.steps - 1, Math.max(1, wanted));
      const level = lean(note.start ? 1 - 0.8 * r.jitter * note.level : 1, 0.6 * r.bias);
      notes.push({ t, level, close: t + ((end - t) * steps) / note.steps });
    }
  }
  return gatePoints(notes, length, r);
}

function gatePoints(notes, length, r) {
  const points = [lineTo(0, notes[0].t === 0 && r.smooth < 0.02 ? notes[0].level : 0)];
  notes.forEach(({ t, level, close }, i) => {
    const next = notes[i + 1]?.t ?? length;
    if (r.smooth < 0.02) {
      if (t > 0) points.push(jumpTo(t, level));
      points.push(jumpTo(close, 0));
      return;
    }
    if (t > points[points.length - 1].t) points.push(lineTo(t, 0));
    const rise = 0.6 * r.smooth * (close - t);
    points.push(bendTo(t + rise, level, adjustBend(0.2, r.bendAmount)));
    if (close - t - rise > SAME_TIME) points.push(lineTo(close, level));
    points.push(bendTo(close + (next - close) * (0.2 + 0.8 * r.smooth), 0, adjustBend(-0.35, r.bendAmount)));
  });
  const last = points[points.length - 1];
  if (last.t < length - SAME_TIME) points.push(r.smooth < 0.02 ? jumpTo(length, 0) : lineTo(length, 0));
  return points;
}

// --- Kick duck ---

/** How much density a step needs before it has a kick. On every beat, that is always less than 0.5. */
function kickNeeds(t, bar, a) {
  const on = (unit) => Math.abs(t / unit - Math.round(t / unit)) < SMALL;
  if (t < SMALL) return 0;
  if (on(1)) return (Math.abs(t - bar / 2) < SMALL ? 0.05 : 0.15) + 0.34 * a;
  return on(0.5) ? 0.51 + 0.45 * a : 0.56 + 0.5 * a;
}

/** Below 50% density, some of the beats that are left out move half a beat instead, which gives broken rhythms. */
function movedKicks(steps, grid, share) {
  const half = Math.round(0.5 / grid);
  if (Math.abs(half * grid - 0.5) > SMALL) return new Set();
  return new Set(steps
    .filter(({ i, needs, depth }) => i && Math.abs(i * grid - Math.round(i * grid)) < SMALL && needs > share && needs < share + 0.3 && depth > 0.4)
    .map(({ i, depth }) => i + (depth > 0.7 ? half : -half)));
}

export function kicks(r, pattern) {
  const { length, meter, random, budget } = pattern;
  let grid = Math.min(pattern.grid, 1);
  const bar = barOf(meter);
  const count = Math.round(bar / grid);
  const draw = (label) => {
    const part = random.fork(label);
    return Array.from({ length: Math.max(1, count) }, (_, i) => ({ i, needs: kickNeeds(i * grid, bar, part.next()), depth: part.next() }));
  };
  const main = draw('main');
  const ending = draw('ending');
  let sShaped = random.next() >= 0.5;
  const amount = -0.3 + 0.8 * random.next();

  let share = r.density;
  let extras = r.density > 0;
  let hits;
  for (;;) {
    hits = [];
    const moved = r.density < 0.5 && r.density > 0 ? movedKicks(main, grid, share) : new Set();
    for (let b = 0; b * bar < length - SAME_TIME; b++) {
      const last = b % 4 === 3 || (b + 1) * bar >= length - SAME_TIME;
      for (const { i, needs, depth } of main) {
        const t = b * bar + stepTime(i, grid, r.swing);
        if (t >= Math.min((b + 1) * bar, length) - SAME_TIME * 4) continue;
        // Extra kicks lead into the next phrase.
        const extra = last && i * grid >= bar - 2 && ending[i].needs < share + 0.5 * r.jitter && extras;
        const crowded = hits.length > 0 && t - hits[hits.length - 1].t < 0.45;
        if (needs <= share || moved.has(i) || (extra && !crowded)) hits.push({ t, low: i ? 0.55 * r.jitter * (last ? ending[i].depth : depth) : 0 });
      }
    }
    const room = Math.floor((budget - 2) / (sShaped ? 3 : 2));
    if (hits.length <= room) break;
    // Too many points: first simpler curves, then fewer kicks between the beats. Beats go last.
    if (sShaped) sShaped = false;
    else if (extras) extras = false;
    else if (share > 0.5) share = Math.max(0.5, share - 0.1);
    else {
      const skip = Math.ceil(hits.length / Math.max(1, room));
      hits = hits.filter((_, i) => i % skip === 0);
      break;
    }
  }

  const points = [lineTo(0, 0)];
  hits.forEach(({ t, low }, i) => {
    const next = hits[i + 1]?.t ?? length;
    if (t > 0) points.push(jumpTo(t, low));
    const back = Math.min(t + 0.3 + 1.1 * r.smooth, next);
    if (!sShaped) points.push(bendTo(back, 1, adjustBend(amount, r.bendAmount)));
    else points.push(...sCurve(t, low, back, 1, 0.15 + 0.3 * Math.abs(amount), r.bendAmount));
  });
  if (points[points.length - 1].t < length - SAME_TIME) points.push(lineTo(length, 1));
  return points;
}

// --- Throws ---

/** How much density a throw at the end of a bar needs. The end of the lane and of every four bars come first. */
function throwNeeds(bar, bars, a) {
  const n = bar + 1;
  if (n === bars || n % 8 === 0) return 0;
  if (n % 4 === 0) return 0.25 * a;
  return n % 2 === 0 ? 0.3 + 0.35 * a : 0.45 + 0.6 * a;
}

export function throws(r, pattern) {
  const { length, grid, meter, random, budget } = pattern;
  let bar = barOf(meter);
  while (bar > length + SMALL) bar /= 2;
  while ((length / bar) * 8 > budget) bar *= 2;
  const bars = Math.max(1, Math.floor(length / bar + SMALL));
  const share = r.density;

  const thrown = [];
  for (let b = 0; b < bars; b++) {
    const [ends, inside, long, kind, level, place, bend] = Array.from({ length: 7 }, () => random.next());
    const last = b === bars - 1;
    const end = last ? length : (b + 1) * bar;
    const size = Math.min(grid * (long < 0.3 ? 2 : long < 0.8 ? 1 : 0.5), bar / 2);
    const extra = { level, bend: 0.4 * (bend - 0.5), kind: kind / Math.max(SMALL, r.smooth) };
    // A busy setting also throws single notes in the middle of a bar.
    if (inside < share * share * 0.8) {
      const short = Math.min(size, grid);
      const steps = Math.floor((bar / 2 - short) / short + SMALL);
      const at = b * bar + short * (1 + Math.floor(place * Math.max(1, steps)));
      if (at + short < end - size - SMALL) thrown.push({ ...extra, start: at, end: at + short, level: 0.7 * level });
    }
    if (throwNeeds(b, bars, ends) <= share) thrown.push({ ...extra, start: end - size, end, level: (b + 1) % 4 === 0 || last ? 1 : level });
  }

  // The smoother, the more throws rise into the bar line. At 1 all of them do.
  const rises = 0.3 + 0.7 * r.smooth;
  const points = [lineTo(0, 0)];
  thrown.forEach((one, i) => {
    const before = points[points.length - 1].t;
    const next = thrown[i + 1]?.start ?? length;
    const level = one.level === 1 ? 1 : lean(0.45 + 0.5 * one.level, r.bias);
    // A parameter that only jumps cannot rise, so it is up for the whole throw.
    if (one.kind < rises && !pattern.stepped) {
      // Rises into the bar line and is cut there.
      const start = Math.max(before, one.end - 2 * (one.end - one.start));
      if (start > before) points.push(lineTo(start, 0));
      points.push(bendTo(one.end, level, adjustBend(-0.45 + one.bend, r.bendAmount)));
      if (one.end < length) points.push(jumpTo(one.end, 0));
    } else if (one.kind >= rises && one.kind < 1) {
      // Jumps up and fades into the next bar.
      const fade = Math.min(next, one.end + (one.end - one.start));
      points.push(jumpTo(one.start, level), bendTo(fade, 0, adjustBend(-0.25 + one.bend, r.bendAmount)));
    } else {
      points.push(jumpTo(one.start, level), jumpTo(one.end, 0));
    }
  });
  if (points[points.length - 1].t < length) points.push(jumpTo(length, 0));
  return points;
}

// --- Build ---

/** Splits the length into sections that end on the grid. Each is half as long as the one before, or all are equal. */
function sections(length, count, grid, halving) {
  const ends = [];
  for (let k = 1; k < count; k++) {
    let share = k / count;
    if (halving) {
      share = 1;
      for (let i = 0; i < k; i++) share /= 2;
      share = 1 - share;
    }
    const end = Math.round((length * share) / grid) * grid;
    if (end - (ends[ends.length - 1] ?? 0) >= grid - SMALL && length - end >= grid - SMALL) ends.push(end);
  }
  return [...ends, length];
}

export function build(r, pattern) {
  const { length, grid, random, budget } = pattern;
  const halving = random.next() < 0.5;
  const steep = 0.1 + 0.9 * random.next();
  const start = 0.12 * random.next();
  const deepest = random.next();
  // About one wave more or less than density asks for, but always a single rise at 0.
  const wanted = 1 + 6 * r.density + (r.density > 0 ? 1.6 * (random.next() - 0.5) : 0);
  const ends = sections(length, Math.max(1, Math.min(Math.round(wanted), Math.floor((budget - 1) / 3))), grid, halving);
  const height = (x) => start + (1 - start) * (x * (1 - steep) + x * x * steep);

  const points = [lineTo(0, start)];
  let low = start;
  ends.forEach((end, i) => {
    const [pull, amount] = [random.next(), random.next()];
    const last = i === ends.length - 1;
    const peak = last ? 1 : Math.max(height(end / length), low + 0.08 * (1 - low));
    points.push(bendTo(end, peak, adjustBend(-0.1 - 0.55 * amount, r.bendAmount)));
    if (last) return;
    // Falls back part of the way, and in some builds nearly to the start of the wave before.
    const next = low + (peak - low) * (0.7 - 0.7 * (0.6 * deepest + 0.4 * pull));
    const fall = 0.5 * r.smooth * (ends[i + 1] - end);
    if (fall < 0.02) points.push(jumpTo(end, next));
    else points.push(...sCurve(end, peak, end + fall, next, ROUND, 0));
    low = next;
  });
  return points;
}

// --- Speed-up ---

/** The shortest pulse, in beats: a 1/32 note. */
const SHORTEST_PULSE = 0.125;

/** Ends of the sections of a speed-up. In a long lane the fast ones stay short and the first one takes up the rest. */
function rollSections(length, count, grid, halving, bar) {
  if (count < 2) return [length];
  let share = length / count;
  if (halving) {
    share = length;
    for (let i = 1; i < count; i++) share /= 2;
  }
  let size = Math.max(grid, Math.round(Math.min(share, bar) / grid) * grid);
  const ends = [length];
  for (let k = count - 1; k > 0; k--) {
    const start = ends[0] - size;
    if (start < grid - SMALL) break;
    ends.unshift(start);
    // The last two are equally long, and each one before is twice as long.
    if (halving && k < count - 1) size *= 2;
  }
  return ends;
}

/** Start times of pulses that get faster by section. */
function rollTimes(ends, grid, stages) {
  const times = [];
  let t = 0;
  ends.forEach((end, i) => {
    const speed = stages[Math.min(i, stages.length - 1)];
    const step = grid / speed;
    for (let k = 0; ; k++) {
      const at = t + k * step;
      // What is left over is too short for a pulse of its own.
      if (at > 0 && at > end - 0.3 * step) break;
      times.push(at);
    }
    t = end;
  });
  return times;
}

export function roll(r, pattern) {
  const { length, random, budget } = pattern;
  const [half, triplet, floorEnd, shift] = [random.next(), random.next(), random.next(), random.next()];
  const pointsEach = 3;
  let { grid } = pattern;
  let times;
  for (let most = 2 + Math.round(3 * r.density); ; most = Math.max(1, most - (grid > length / 2 ? 1 : 0))) {
    let stages = [1, 2, 4, 8, 16].slice(0, most);
    // A triplet stage between two even ones.
    if (triplet < 0.4 && stages.length > 2) stages.splice(stages.length - 1, 0, stages[stages.length - 2] * 1.5);
    stages = stages.filter((s) => s === 1 || grid / s >= SHORTEST_PULSE - SMALL);
    const ends = rollSections(length, stages.length, Math.min(grid, length / 4), half < 0.65, barOf(pattern.meter));
    times = rollTimes(ends, grid, stages);
    if (times.length * pointsEach < budget - 2 || times.length < 2) break;
    if (grid <= length / 2) grid *= 2;
  }

  // The lowest part of each pulse also rises, so the end is nearly held open.
  const lift = floorEnd * (0.25 + 0.5 * r.smooth);
  const begin = 0.12 + 0.45 * shift;
  const level = (t) => { const x = t / length; return begin + (1 - begin) * x * (0.4 + 0.6 * x); };
  const low = (t) => { const x = t / length; return lift * x * x; };
  const top = level(times[times.length - 1]);
  const points = [lineTo(0, r.smooth < 0.02 ? level(0) / top : 0)];
  times.forEach((t, i) => {
    const end = times[i + 1] ?? length;
    const peak = t + 0.5 * r.smooth * (end - t);
    const high = clamp01(level(t) / top);
    if (peak - t >= SAME_TIME * 2) points.push(bendTo(peak, high, adjustBend(0.2, r.bendAmount)));
    else if (t > 0) points.push(jumpTo(t, high));
    points.push(bendTo(end, low(end), adjustBend(-0.4 + 0.5 * r.smooth, r.bendAmount)));
  });
  return points;
}
