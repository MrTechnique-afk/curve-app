// Presets: named recipes for one lane, or for every lane in a session.
import { defaultRecipe } from './generators.mjs';
import { clamp, isAsGenerated, keepLocked, regenerate, repeatPoints, scaleToRange, setPoints, stepCount } from './lanes.mjs';
import { withoutUnusedLoop } from './loops.mjs';
import { cleanPoints, cleanRecipe, own, readJson, text } from './session.mjs';

/**
 * `cycleBeats`: length of one cycle of a shape. The number of cycles is worked out from the session length.
 * `throwEveryBars`: at the highest value for the last beat of every n bars, at the lowest value otherwise.
 * `points` and `lengthBeats` are only present when the recipe alone does not reproduce the lane.
 * @typedef {{version:1, kind:'lane', id?:string, name:string, description:string, for:'smooth'|'stepped',
 *   recipe:object, cycleBeats?:number, throwEveryBars?:number, points?:object[], lengthBeats?:number}} LanePreset
 * @typedef {{version:1, kind:'session', name:string, description:string,
 *   lanes:{trackName:string, deviceName:string|null, paramName:string, preset:LanePreset}[]}} SessionPreset
 */

const builtIn = (id, name, description, recipe, extra = {}) =>
  ({ version: 1, kind: 'lane', id, name, description, for: 'smooth', recipe, ...extra });

/** Built-in recipes list only the settings they change. They do not set a seed, so a lane keeps its own. */
export const BUILT_IN_PRESETS = [
  builtIn('slow-filter-drift', 'Slow filter drift', 'Slow, smooth movement in the middle of the range. For filter cutoff on pads and basses.',
    { method: 'drift', density: 0.15, smooth: 1, lo: 0.25, hi: 0.7 }),
  builtIn('restless-movement', 'Restless movement', 'Small, fast, irregular changes. For wavetable position, detune or grain size.',
    { method: 'wander', density: 0.6, smooth: 0.8, lo: 0.35, hi: 0.65 }),
  builtIn('rises-and-falls', 'Rises and falls', 'Curved rises and falls of different heights, starting on the bar. For filters and reverb sends.',
    { method: 'arcs', density: 0.35, smooth: 1, grid: 4, lo: 0.1, hi: 0.85 }),
  builtIn('build-up', 'Build-up', 'One rise over the whole length that gets steeper towards the end. For filter cutoff or noise level before a drop.',
    { method: 'shape', shape: 'ramp-up', cycles: 1, phase: 0, bendAmount: -0.5, jitter: 0, lo: 0.1, hi: 1 }),
  builtIn('breakdown-fall', 'Breakdown fall', 'One fall over the whole length, quick at first and then slower. For closing a filter into a breakdown.',
    { method: 'shape', shape: 'ramp-down', cycles: 1, phase: 0, bendAmount: -0.4, jitter: 0, lo: 0.1, hi: 1 }),
  builtIn('eight-bar-swell', 'Eight-bar swell', 'Rises and falls once every 32 beats. For reverb size, pad volume or filter cutoff.',
    { method: 'shape', shape: 'swell', phase: 0, jitter: 0.15, lo: 0.2, hi: 0.8 }, { cycleBeats: 32 }),
  builtIn('sidechain-duck', 'Sidechain-style duck', 'Drops on every beat and comes back up. For volume, without a compressor or a kick to trigger it.',
    { method: 'shape', shape: 'duck', phase: 0, jitter: 0, lo: 0.1, hi: 0.85 }, { cycleBeats: 1 }),
  builtIn('slow-pan', 'Slow pan side to side', 'Starts in the centre and moves right and left once every 8 beats. For pan.',
    { method: 'shape', shape: 'sine', phase: 0.25, bendAmount: 0, jitter: 0, lo: 0.2, hi: 0.8 }, { cycleBeats: 8 }),
  builtIn('dub-delay-throws', 'Dub delay throws', 'Off most of the time, with occasional jumps up that fade out over a beat. For the send to a delay or reverb.',
    { method: 'pulses', density: 0.5, smooth: 0, grid: 1, chance: 0.25, bendAmount: 0.6, lo: 0, hi: 0.8 }),
  builtIn('throw-every-four-bars', 'Throw every 4 bars', 'Off, then fully up for the last beat of every 4 bars. For the send to a delay or reverb.',
    { method: 'drawn', lo: 0, hi: 0.8 }, { throwEveryBars: 4 }),
  builtIn('gated-volume', 'Gated volume', 'Loud for a sixteenth note, silent for the next, all the way through. For volume on pads and vocals.',
    { method: 'shape', shape: 'square', phase: 0, jitter: 0, lo: 0, hi: 0.85 }, { cycleBeats: 0.5 }),
  builtIn('plucked-pulses', 'Plucked pulses', 'Quick jumps up that fall straight back, in a rhythm that repeats every 4 beats. For filter cutoff on a held chord.',
    { method: 'pulses', density: 0.35, smooth: 0, grid: 0.25, chance: 1, repeatBeats: 4, lo: 0.2, hi: 0.8 }),
  builtIn('random-eighth-steps', 'Random eighth-note steps', 'A new value on most eighth notes, held until the next. For filter cutoff or pitch-like controls.',
    { method: 'steps', density: 0.8, smooth: 0, grid: 0.5, chance: 0.8, lo: 0.2, hi: 0.8 }),
  builtIn('build-in-waves', 'Build in waves', 'Rises over the whole length. It falls back a little at the end of each section, and each section goes higher. For filter cutoff, noise level or reverb.',
    { method: 'build', density: 0.5, smooth: 0.3, grid: 4, lo: 0.1, hi: 1 }),
  builtIn('build-and-cut', 'Build and cut', 'One rise over the whole length that drops to the lowest value just before the end: the last beat of 4 bars, or the last bar of 16. For the gap before a drop.',
    { method: 'shape', shape: 'rise-cut', cycles: 1, phase: 0, bendAmount: 0, jitter: 0, lo: 0.1, hi: 1 }),
  builtIn('speed-up-to-the-drop', 'Speed up to the drop', 'Pulses that start on quarter notes and get faster and higher until the end. For volume or filter cutoff in the last bars before a drop.',
    { method: 'roll', density: 0.6, smooth: 0.15, grid: 1, lo: 0, hi: 0.85 }),
  builtIn('settle-after-the-drop', 'Settle after the drop', 'Shoots up and swings around its final value, less each time, over 16 beats. For filter cutoff, resonance or width.',
    { method: 'shape', shape: 'settle', phase: 0, bendAmount: 0, jitter: 0.15, lo: 0.2, hi: 0.8 }, { cycleBeats: 16 }),
  builtIn('kick-duck', 'Duck to the kick', 'Drops on every beat and comes back up, with small differences between beats and extra kicks at the end of each phrase. For volume on basses and pads.',
    { method: 'kicks', density: 0.5, smooth: 0.45, grid: 0.25, jitter: 0.3, lo: 0.1, hi: 0.85 }),
  builtIn('broken-beat-duck', 'Broken beat duck', 'Drops on an uneven kick pattern that repeats every bar, with extra kicks at the end of each phrase. For volume over breakbeats and half-time drums.',
    { method: 'kicks', density: 0.2, smooth: 0.35, grid: 0.5, jitter: 0.5, lo: 0.1, hi: 0.85 }),
  builtIn('trance-gate', 'Trance gate', 'Opens and closes in a sixteenth-note rhythm that changes every fourth bar. For volume on held chords and vocals.',
    { method: 'gate', density: 0.5, smooth: 0, grid: 0.25, jitter: 0.35, chance: 1, lo: 0, hi: 0.85 }),
  builtIn('soft-gate', 'Soft gate', 'An uneven rhythm of notes that fade in and out. For filter cutoff or volume on pads.',
    { method: 'gate', density: 0.65, smooth: 0.6, grid: 0.5, jitter: 0.5, chance: 1, lo: 0.2, hi: 0.8 }),
  builtIn('phrase-end-throws', 'Throws at the ends of phrases', 'Off most of the time. Rises, jumps and fades mark the ends of bars, most often every fourth. For the send to a delay or reverb.',
    { method: 'throws', density: 0.45, smooth: 0.6, grid: 1, lo: 0, hi: 0.8 }),
  builtIn('reverse-swells', 'Reverse swells', 'Rises into bar lines and stops dead. For the send to a long reverb, or for volume on reversed sounds.',
    { method: 'throws', density: 0.5, smooth: 1, grid: 2, bendAmount: -0.2, lo: 0, hi: 0.8 }),
  builtIn('wobble-bass', 'Wobble bass', 'A smooth wave that changes speed every half bar and repeats every two bars. For filter cutoff on a bass.',
    { method: 'wobble', density: 0.5, chance: 0.8, smooth: 1, grid: 2, jitter: 0.3, lo: 0.1, hi: 0.85 }),
  builtIn('stutter-bursts', 'Stutter bursts', 'Quick repeated hits that change speed on the beat. For volume, filter cutoff or a crusher.',
    { method: 'wobble', density: 0.5, chance: 0.9, smooth: 0, grid: 1, jitter: 0.6, lo: 0.1, hi: 0.85 }),
  builtIn('filter-riff', 'Filter riff', 'A one-bar idea in eighth notes that repeats, changes and gets an answer. For filter cutoff on a held note or a simple loop.',
    { method: 'motif', density: 0.45, smooth: 0.3, grid: 0.5, jitter: 0.35, lo: 0.2, hi: 0.8 }),
  builtIn('stepping-loop', 'Loop that keeps changing', 'A loop of steps, about a bar long, where a value changes now and then. For filter cutoff, wavetable position or pitch-like controls.',
    { method: 'glideloop', repeats: 0.75, density: 0.7, smooth: 0, grid: 0.5, lo: 0.2, hi: 0.8 }),
  builtIn('slow-gliding-loop', 'Slow gliding loop', 'Long rounded moves in a loop of two bars or more, changing a little each time. For filter cutoff on pads, or reverb size.',
    { method: 'glideloop', repeats: 0.7, density: 0.7, smooth: 1, grid: 1, lo: 0.25, hi: 0.75 }),
  builtIn('evolving-tremolo', 'Evolving tremolo', 'A wave on every quarter note that grows and shrinks over several bars. For volume, pan or filter cutoff.',
    { method: 'breathe', density: 0.6, smooth: 1, grid: 1, lo: 0.25, hi: 0.7 }),
  builtIn('stairs-to-the-top', 'Stairs to the top', 'Four equal steps up over 16 beats, then back to the start. For cutoff, drive or pitch-like controls.',
    { method: 'shape', shape: 'stairs', phase: 0, bendAmount: 0, jitter: 0, lo: 0.1, hi: 0.85 }, { cycleBeats: 16 }),
  builtIn('change-every-few-bars', 'Change every few bars', 'Moves to another setting on some bar lines. For filter type, oscillator shape or on/off switches.',
    { method: 'steps', density: 0.5, smooth: 0, grid: 4, chance: 0.4, lo: 0, hi: 1 }, { for: 'stepped' }),
  builtIn('repeating-two-bar-pattern', 'Repeating two-bar pattern', 'Eighth-note changes in a pattern that repeats every 8 beats. For beat-repeat grid, octave or mode controls.',
    { method: 'steps', density: 0.6, smooth: 0, grid: 0.5, chance: 0.5, repeatBeats: 8, lo: 0, hi: 1 }, { for: 'stepped' }),
  builtIn('stepped-riff', 'Stepped riff', 'A one-bar pattern of settings that repeats, changes and gets an answer. For octave, waveform or mode controls.',
    { method: 'motif', density: 0.4, smooth: 0, grid: 0.5, jitter: 0.35, lo: 0, hi: 1 }, { for: 'stepped' }),
];

/**
 * The highest value, 0..1, that random lines and presets use unless the user sets a higher one. For a level in dB
 * this is 0 dB, or the present value if that is higher. For anything else it is the top of the range.
 */
export function startingTop({ key, paramName, min, max, value, quantized }) {
  const isMixerVolume = /\/volume$/.test(key);
  if (quantized || !(isMixerVolume || (/gain|volume/i.test(paramName) && min < 0 && max > 0))) return 1;
  const zero = isMixerVolume ? 0.85 : -min / (max - min);
  return clamp(Math.max(zero, (value - min) / (max - min) || 0), 0, 1);
}

/** True when the lane has a range that is neither the starting one nor one that a built-in preset sets. */
function hasOwnRange({ recipe, target }) {
  const top = startingTop(target);
  const same = (lo, hi) => Math.abs(recipe.lo - Math.min(lo, top)) < 1e-6 && Math.abs(recipe.hi - Math.min(hi, top)) < 1e-6;
  return !same(0, 1) && !BUILT_IN_PRESETS.some((p) => same(p.recipe.lo, p.recipe.hi));
}

/** Built-in presets leave a range that the user set. No preset raises a level past `startingTop` or the lane's own range. */
function rangeFor(preset, lane) {
  const { lo, hi } = lane.recipe;
  if (preset.id && hasOwnRange(lane)) return { lo, hi };
  const top = Math.max(startingTop(lane.target), hi);
  return { lo: Math.min(preset.recipe.lo, top), hi: Math.min(preset.recipe.hi, top) };
}

/** @returns {object[]} points at `hi` for the last beat of every `bars` bars, and at `lo` otherwise */
function throwPoints(bars, { lengthBeats, meter }, { lo, hi }) {
  const beat = 4 / meter.den;
  const every = Math.min(bars * meter.num * beat, lengthBeats);
  const long = Math.min(beat, every / 2);
  const points = [{ t: 0, v: lo, join: 'line' }];
  for (let end = every; end <= lengthBeats + 1e-6 && points.length < 990; end += every) {
    points.push({ t: end - long, v: hi, join: 'hold' }, { t: Math.min(end, lengthBeats), v: lo, join: 'hold' });
  }
  if (points.at(-1).t < lengthBeats) points.push({ t: lengthBeats, v: lo, join: 'hold' });
  return points;
}

/**
 * Saves a lane's recipe (and its points, if they were drawn, varied or partly locked), or every lane of a session.
 * @param {object} subject a lane or a session
 * @param {string} name
 * @param {{description?:string, session?:object}} [options] session: pass it with a lane, so that points are only
 *   stored when the recipe does not reproduce them
 * @returns {LanePreset|SessionPreset}
 */
export function makePreset(subject, name, { description = '', session = null } = {}) {
  if (!Array.isArray(subject.lanes)) return lanePreset(subject, name, description, session);
  return {
    version: 1,
    kind: 'session',
    name,
    description,
    lanes: subject.lanes.map((lane) => ({
      trackName: lane.target.trackName,
      deviceName: lane.target.deviceName,
      paramName: lane.target.paramName,
      preset: lanePreset(lane, lane.target.paramName, '', subject),
    })),
  };
}

function lanePreset(lane, name, description, session) {
  const weights = lane.recipe.weights ? [...lane.recipe.weights] : null;
  const preset = {
    version: 1,
    kind: 'lane',
    name,
    description,
    for: lane.target.quantized ? 'stepped' : 'smooth',
    recipe: { ...lane.recipe, weights },
  };
  if (session && isAsGenerated(lane, session)) return preset;
  return { ...preset, points: lane.points.map((p) => ({ ...p })), lengthBeats: lane.points.at(-1).t };
}

/**
 * Applies a preset. Locked lanes and locked bars stay as they are.
 * - lane preset, lane, session -> lane
 * - lane preset, session -> session, with the preset on every lane that is on
 * - session preset, session -> session, matching lanes by track, device and parameter name
 * @param {LanePreset|SessionPreset} preset
 * @param {object} subject a lane or a session
 * @param {object} [session] needed when `subject` is a lane
 */
export function applyPreset(preset, subject, session = subject) {
  if (!Array.isArray(subject.lanes)) return applyToLane(preset, subject, session);
  const lanes = subject.lanes.map((lane) => {
    if (preset.kind === 'lane') return lane.on ? applyToLane(preset, lane, subject) : lane;
    const saved = preset.lanes.find((s) => s.trackName === lane.target.trackName
      && s.deviceName === lane.target.deviceName && s.paramName === lane.target.paramName);
    return saved ? applyToLane(saved.preset, lane, subject) : lane;
  });
  return { ...subject, lanes };
}

function applyToLane(preset, lane, session) {
  if (preset.kind !== 'lane' || lane.locked) return lane;
  const steps = stepCount(lane.target);
  const recipe = defaultRecipe({ seed: lane.recipe.seed, ...preset.recipe });
  if (preset.cycleBeats) recipe.cycles = clamp(session.lengthBeats / preset.cycleBeats, 0.01, 16384);
  // Weights belong to one particular list of values.
  if (recipe.weights && recipe.weights.length !== steps + 1) recipe.weights = null;
  const range = rangeFor({ ...preset, recipe }, lane);
  if (!preset.points && !preset.throwEveryBars) return regenerate({ ...lane, recipe: { ...recipe, ...range } }, session);

  const wanted = preset.throwEveryBars ? throwPoints(preset.throwEveryBars, session, range)
    : repeatPoints(preset.points, session.lengthBeats, steps);
  let { points } = setPoints(lane, wanted);
  if (!preset.throwEveryBars && (range.lo !== recipe.lo || range.hi !== recipe.hi)) {
    ({ points } = scaleToRange({ ...lane, recipe, points, lockedRanges: [] }, range.lo, range.hi));
  }
  Object.assign(recipe, range);
  return withoutUnusedLoop({ ...lane, recipe, points: keepLocked({ ...lane, recipe }, points, session) }, session);
}

/**
 * Reads a saved preset that may come from anyone. Only known fields are copied.
 * @param {string|object} input
 * @returns {{preset:LanePreset|SessionPreset|null, problems:string[]}}
 */
export function parsePreset(input) {
  const { value, problem } = readJson(input);
  if (problem) return { preset: null, problems: [problem] };
  if (own(value, 'kind') !== 'session') {
    const preset = cleanLanePreset(value);
    return preset ? { preset, problems: [] } : { preset: null, problems: ['This preset is damaged or is not a Curve preset.'] };
  }
  const saved = own(value, 'lanes');
  if (own(value, 'version') !== 1 || !Array.isArray(saved)) {
    return { preset: null, problems: ['This preset is damaged or is not a Curve preset.'] };
  }
  const problems = [];
  const lanes = [];
  saved.slice(0, 500).forEach((raw, i) => {
    const preset = cleanLanePreset(own(raw, 'preset'));
    const deviceName = own(raw, 'deviceName');
    if (!preset) problems.push(`Lane ${i + 1} of the preset was left out because it is damaged.`);
    else {
      lanes.push({
        trackName: text(own(raw, 'trackName')),
        deviceName: typeof deviceName === 'string' ? text(deviceName) : null,
        paramName: text(own(raw, 'paramName')),
        preset,
      });
    }
  });
  const { name, description } = labels(value);
  return { preset: { version: 1, kind: 'session', name, description, lanes }, problems };
}

const labels = (raw) => ({ name: text(own(raw, 'name')) || 'Untitled', description: text(own(raw, 'description'), 500) });

function cleanLanePreset(raw) {
  if (own(raw, 'version') !== 1 || own(raw, 'kind') !== 'lane') return null;
  const weights = own(own(raw, 'recipe'), 'weights');
  const recipe = cleanRecipe(own(raw, 'recipe'), Array.isArray(weights) ? weights.length - 1 : 0);
  if (!recipe) return null;
  const preset = { version: 1, kind: 'lane', ...labels(raw), for: own(raw, 'for') === 'stepped' ? 'stepped' : 'smooth', recipe };
  const cycleBeats = own(raw, 'cycleBeats');
  if (Number.isFinite(cycleBeats) && cycleBeats > 0) preset.cycleBeats = clamp(cycleBeats, 0.01, 16384);
  if (own(raw, 'points') === undefined) return recipe.method === 'drawn' ? null : preset;
  const lengthBeats = own(raw, 'lengthBeats');
  const points = Number.isFinite(lengthBeats) && lengthBeats > 0 ? cleanPoints(own(raw, 'points'), lengthBeats) : null;
  return points ? { ...preset, points, lengthBeats } : null;
}
