// Compares a lane of Curve with the events that ended up in Live.
import { bendCoefficients, valueAt, valueBefore } from '../engine/curve.mjs';
import { valueOf } from './live-model.mjs';

/** Times are rounded by less than this many beats, so nothing is compared this close to a jump. */
export const TIME_ROUNDING = 0.0005;

/** 0.05 milliseconds at 120 BPM. */
const TIME_SHIFT = 0.0001;
// A clip that Curve makes in a gap may be up to a millionth of a beat shorter than the gap on each side.
const EDGE = 3e-6;

export const newWorst = () => ({ lanes: 0, points: 0, time: 0, value: 0, bend: 0, line: 0, lineAtSameTime: 0 });

const more = (worst, key, amount) => { worst[key] = Math.max(worst[key], amount); };

/**
 * The line, read at many times. `value` differences are fractions of the parameter's range.
 * @param {{points:object[], target:object}} lane
 * @param {object[]} events in Live
 * @param {{from:number, to:number, at:number}} part `from`..`to` of the lane sits at time `at` in Live
 */
export function compareLine({ points, target: { min, max, quantized } }, events, { from, to, at }, worst, readings = 1500) {
  const range = max - min;
  const jumps = points.filter((p) => p.join === 'hold').map((p) => p.t);
  const nearJump = (t) => jumps.some((jump) => Math.abs(jump - t) <= TIME_ROUNDING);
  const inLive = (raw) => (raw - min) / range;
  const wanted = (v) => (quantized ? Math.round(v * range) / range : v);
  let largest = 0;
  let place = 0;
  const check = (t, v, side) => {
    const live = inLive(valueOf(events, t - from + at, side));
    const difference = Math.abs(wanted(v) - live);
    more(worst, 'lineAtSameTime', difference);
    // Where a curve is almost upright, a tiny shift in time is a large one in value. So a reading
    // also counts as right if the lane has this value within the time rounding.
    const times = side === 'after' ? [t - TIME_SHIFT, t + TIME_SHIFT] : [t - TIME_SHIFT];
    // The highest or lowest value within that time can be at a point.
    const between = points.filter((p) => p.join !== 'hold' && Math.abs(p.t - t) < TIME_SHIFT).map((p) => p.v);
    const near = [...times.map((n) => valueAt(points, n)), ...between].map(wanted);
    const [low, high] = [Math.min(wanted(v), ...near), Math.max(wanted(v), ...near)];
    const offBy = (n) => Math.max(low - n, n - high, 0);
    // Two clips that touch may leave a slit far narrower than a sample, where the old value shows.
    const off = offBy(live) < 0.001 ? offBy(live) : Math.min(...[t - EDGE, t, t + EDGE].map((n) => offBy(inLive(valueOf(events, n - from + at, side)))));
    if (off > largest) [largest, place] = [off, t];
  };
  for (let i = 0; i <= readings; i += 1) {
    const t = from + ((to - from) * i) / readings;
    // Song positions carry noise in the last digits, so the edges are read just inside.
    if (i === 0) check(t + EDGE, valueAt(points, t), 'after');
    else if (i === readings) { if (!nearJump(t)) check(t - EDGE, valueBefore(points, t), 'before'); }
    else if (!nearJump(t)) check(t, valueAt(points, t), 'after');
  }
  more(worst, 'line', largest);
  return { off: largest, place };
}

/** Every point of the lane must be one event, with its time, raw value, jump and curve. @returns {string[]} */
export function comparePoints({ points, target: { min, max, quantized } }, events, at, worst) {
  const wrong = [];
  const range = max - min;
  const raw = (v) => (quantized ? Math.round(min + v * range) : min + v * range);
  let place = -1;
  points.forEach((p, i) => {
    const next = points[i + 1];
    // Of two events at one time, the first is the value before the jump.
    const second = p.join === 'hold' && raw(p.v) !== raw(points[i - 1].v);
    const near = (e) => e && Math.abs(e.time - at - p.t) <= TIME_ROUNDING;
    let found = events.findIndex((e, n) => n > place && near(e));
    if (second && found >= 0 && Math.abs(events[found].value - raw(points[i - 1].v)) < range * 1e-4 && near(events[found + 1])) found += 1;
    if (found < 0) {
      // Live drops an event that repeats the one before it.
      if (!(p.join === 'hold' && !second)) wrong.push(`point ${i + 1} at ${p.t} is not in Live`);
      return;
    }
    place = found;
    const event = events[found];
    more(worst, 'time', Math.abs(event.time - at - p.t));
    more(worst, 'value', Math.abs(event.value - raw(p.v)) / range);
    // Values that become the same text when they are written leave nothing to bend.
    const bent = next?.join === 'bend' && Math.abs(raw(next.v) - raw(p.v)) > range * 1e-5;
    const bend = bent ? Math.round(next.bend * 100) / 100 : 0;
    const wanted = bent && bend ? bendCoefficients(bend, next.v > p.v) : [0.5, 0.5, 0.5, 0.5];
    const difference = Math.max(...wanted.map((n, k) => Math.abs(n - event.c[k])));
    more(worst, 'bend', difference);
    if (difference > 1e-5) wrong.push(`the curve after point ${i + 1} at ${p.t} is ${event.c}, not ${wanted}`);
  });
  worst.points += points.length;
  worst.lanes += 1;
  return wrong.slice(0, 3);
}
