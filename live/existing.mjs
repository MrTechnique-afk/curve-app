// Reads the automation that Session clips already have, as Curve's points.
import { bendCoefficients, slice } from '../engine/curve.mjs';
import { LinkError } from './api.mjs';
import { ids, prop } from './read.mjs';

/** @typedef {import('./link.mjs').Target} Target */
/** @typedef {import('../engine/curve.mjs').Point} Point */
/** @typedef {{time:number, value:number, coefficients?:number[]}} Event `coefficients` shape the way to the next event */
/**
 * @typedef {{path:string, id:string, trackPath:string, trackName:string, scene:number, sceneName:string, name:string,
 *   automated:boolean, midi:boolean}} SessionClip
 * @typedef {{target:Target, points:Point[], count:number}} ExistingLane `count`: how many points Live has, before any cut
 */

const SAME_TIME = 1e-6;

// --- Finding clips ---

/**
 * Every Session clip, by track and then by scene.
 * @param {ReturnType<typeof import('./read.mjs').createReader>} read
 * @returns {Promise<SessionClip[]>}
 */
export async function sessionClips(read) {
  const song = await read.song({ tracks: ids('tracks'), scenes: ids('scenes') });
  const tracks = await read.many(song.tracks, { name: prop('name'), foldable: prop('is_foldable'), slots: ids('clip_slots') });
  const slots = tracks.flatMap((track, t) => (track && !(Number(track.foldable) > 0)
    ? track.slots.map((id, scene) => ({ id, scene, trackPath: `t${t}`, trackName: String(track.name) })) : []));
  const inSlots = await read.many(slots.map((slot) => slot.id), { clip: ids('clip') });
  const filled = slots.map((slot, i) => ({ ...slot, clipId: inSlots[i]?.clip[0] })).filter((slot) => slot.clipId);
  const clips = await read.many(filled.map((slot) => slot.clipId), { name: prop('name'), automated: prop('has_envelopes'), midi: prop('is_midi_clip') });
  const scenes = await read.many(song.scenes, { name: prop('name') });
  return filled.flatMap(({ scene, trackPath, trackName, clipId }, i) => (clips[i] ? [{
    path: `${trackPath}/s${scene}`, id: String(clipId), trackPath, trackName, scene,
    sceneName: String(scenes[scene]?.name ?? ''), name: String(clips[i].name ?? ''),
    automated: Number(clips[i].automated) > 0, midi: Number(clips[i].midi) > 0,
  }] : []));
}

// --- Reading one clip ---

/**
 * @param {string} path such as `t1/s0`
 * @param {{run:Function, clip:import('./plan.mjs').SlotClip, targetOf:(id:string) => Promise<Target>}} tools
 *   `clip`: the clip's loop and meter; `targetOf`: finds a parameter by its id in Live
 * @returns {Promise<{lengthBeats:number, meter:{num:number, den:number}, lanes:ExistingLane[], notes:string[]}>}
 *   times count from the start of the clip's loop; `notes` says what was left out and why
 */
export async function clipAutomation(path, { run, clip, targetOf }) {
  const { envelopes, onlyOther } = (await run('ppal-read-clip', { path, include: ['envelopes'] })).result;
  if (onlyOther) {
    throw new LinkError('unreadable', 'This clip has only modulation, clip settings such as Gain, or MIDI controllers. Curve cannot read those.');
  }
  const lanes = [];
  const notes = clip.warped ? [] : ['Warp is off for this audio clip, so Live does not play its automation.'];
  for (const envelope of envelopes) {
    try {
      lanes.push(await readLane(clip, envelope, targetOf));
    } catch (error) {
      // One parameter that cannot be read must not hide the others.
      if (!(error instanceof LinkError) || ['offline', 'curve-offline', 'timeout'].includes(error.code)) throw error;
      notes.push(`${envelope.parameter} was left out. ${error.message}`);
    }
  }
  return { lengthBeats: clip.lengthBeats, meter: clip.meter, lanes, notes };
}

/**
 * The automation of every clip in a scene.
 * @param {(path:string) => ReturnType<typeof clipAutomation>} readClip
 * @returns {Promise<{lengthBeats:number, meter:{num:number, den:number}|null, lanes:ExistingLane[], notes:string[], clips:number}>}
 *   `lengthBeats`: the length of the longest clip. `clips`: how many clips the scene has, with and without automation
 */
export async function sceneAutomation(read, scene, readClip) {
  const clips = (await sessionClips(read)).filter((clip) => clip.scene === scene);
  const lanes = [];
  const notes = [];
  let [lengthBeats, meter] = [0, null];
  for (const clip of clips.filter((one) => one.automated)) {
    try {
      const found = await readClip(clip.path);
      if (found.lengthBeats > lengthBeats) ({ lengthBeats, meter } = found);
      lanes.push(...found.lanes);
      notes.push(...found.notes.map((note) => `${clip.trackName}: ${note}`));
    } catch (error) {
      // One track that cannot be read must not hide the others.
      if (!(error instanceof LinkError) || ['offline', 'curve-offline', 'timeout'].includes(error.code)) throw error;
      notes.push(`${clip.trackName} was left out. ${error.message}`);
    }
  }
  return { lengthBeats, meter, lanes, notes, clips: clips.length };
}

async function readLane(clip, envelope, targetOf) {
  const target = await targetOf(envelope.id).catch((error) => {
    if (error.code !== 'not-automatable') throw error;
    throw new LinkError('not-automatable', 'Curve cannot automate this parameter.');
  });
  const points = eventsToPoints(envelope.events, target);
  if (!points.length) throw new LinkError('unreadable', 'Live gave no points for it.');
  return { target, points: loopOf(points, clip), count: envelope.eventCount };
}

// --- Points ---

const COEFFICIENTS = [true, false].map((rising) =>
  Array.from({ length: 201 }, (_, i) => ({ bend: (i - 100) / 100, shape: bendCoefficients((i - 100) / 100, rising) })));

/**
 * The bend that is nearest to Live's four curve numbers. Every curve drawn in Live's editor has an exact one.
 * @param {number[]|undefined} coefficients @param {boolean} rising
 */
export function bendFrom(coefficients, rising) {
  if (!coefficients) return 0;
  const missOf = ({ shape }) => shape.reduce((sum, n, i) => sum + (n - coefficients[i]) ** 2, 0);
  let best = { bend: 0, miss: Infinity };
  for (const option of COEFFICIENTS[rising ? 0 : 1]) {
    const miss = missOf(option);
    if (miss < best.miss) best = { bend: option.bend, miss };
  }
  return best.bend;
}

/**
 * Live's events as points. Two events at one time are a jump.
 * @param {Event[]} events @param {{min:number, max:number}} target
 * @returns {Point[]}
 */
export function eventsToPoints(events, { min, max }) {
  const heightOf = (event) => Math.min(1, Math.max(0, (event.value - min) / (max - min)));
  const sameTime = (a, b) => Boolean(a && b) && Math.abs(a.time - b.time) < SAME_TIME;
  /** @type {Point[]} */
  const points = [];
  events.forEach((event, i) => {
    const [previous, next] = [events[i - 1], events[i + 1]];
    const v = heightOf(event);
    if (sameTime(previous, event)) {
      const last = points.at(-1);
      if (last.join !== 'hold' || last.v !== v) points.push({ t: last.t, v, join: 'hold' });
      return;
    }
    // An event that repeats the value right before a jump makes it a held value, so both become one point.
    if (sameTime(event, next) && previous && previous.value === event.value) {
      points.push({ t: event.time, v: heightOf(next), join: 'hold' });
      return;
    }
    const bend = previous && previous.value !== event.value ? bendFrom(previous.coefficients, event.value > previous.value) : 0;
    points.push({ t: event.time, v, ...(bend ? { join: 'bend', bend } : { join: 'line' }) });
  });
  return points;
}

/** The part of a clip that plays, starting at 0. Live holds the first and last value outside the points. */
function loopOf(points, { startBeat, lengthBeats }) {
  const end = startBeat + lengthBeats;
  const [first, last] = [points[0], points.at(-1)];
  const covered = [
    ...(first.t > startBeat ? [{ t: startBeat, v: first.v, join: 'line' }] : []),
    ...points,
    ...(last.t < end ? [{ t: end, v: last.v, join: 'line' }] : []),
  ];
  return slice(covered, startBeat, end);
}
