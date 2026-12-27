/**
 * What the Curve device needs to let the knobs follow the lines while Live plays, without writing anything.
 * `device/curve-preview.js` moves the knobs, and `preview-control.mjs` decides when.
 */
import { valueAt, valueBefore } from '../engine/curve.mjs';
import { SAME_BEAT } from './plan.mjs';
import { idOf, ids, prop } from './read.mjs';

/** The device has a knob mover for each of these. Tested against device/preview-patcher.mjs. */
export const MOST_LANES = 32;
/** Straight pieces stay this close to a bend. */
const CLOSE = 0.002;
const MOST_HALVINGS = 8;
/** A place that differs less than this from the last answer is a delay in the answer. */
const SMALL_BEATS = 0.03;

const SONG = { playing: prop('is_playing'), time: prop('current_song_time') };
const CLIP = {
  playing: prop('is_playing'), time: prop('playing_position'), start: prop('loop_start'), end: prop('loop_end'),
  looping: prop('looping'),
};

/**
 * A line as straight pieces: [time, value, time, value, ...]. At a jump the same time comes twice.
 * @param {import('../engine/curve.mjs').Point[]} points
 * @param {{quantized:boolean, min:number, max:number}} target the values of a control with steps are its steps
 * @returns {number[]}
 */
export function piecesOf(points, { quantized, min, max }) {
  const steps = max - min;
  const value = quantized && steps > 0 ? (v) => Math.round(v * steps) / steps : (v) => v;
  const pieces = [];
  const add = (t, v) => pieces.push(Number(t.toFixed(5)), Number(value(v).toFixed(5)));
  points.forEach((point, i) => {
    const last = points[i - 1];
    if (last && point.join === 'bend') addBend(points, last, point, add);
    if (last && point.join === 'hold' && point.t > last.t) add(point.t, last.v);
    add(point.t, point.v);
  });
  return pieces;
}

function addBend(points, from, to, add) {
  const halve = (a, b, left) => {
    const middle = (a.t + b.t) / 2;
    const v = valueAt(points, middle);
    // A quarter of the way too, because a line through the middle can still leave the bend on both sides of it.
    const quarter = valueAt(points, (a.t + middle) / 2);
    if (left === 0 || (Math.abs(v - (a.v + b.v) / 2) < CLOSE && Math.abs(quarter - (3 * a.v + b.v) / 4) < CLOSE)) return;
    const point = { t: middle, v };
    halve(a, point, left - 1);
    add(point.t, point.v);
    halve(point, b, left - 1);
  };
  halve(from, { t: to.t, v: valueBefore(points, to.t) }, MOST_HALVINGS);
}

/**
 * @typedef {{offset:number, loop:number}} Place where a track plays the clip that the lanes are written to.
 *   offset: what has to be added to Live's own position to get beats from the start of the clip's loop
 *   loop: the length of that loop, or 0 when the clip does not repeat
 */

/** Asks Live which clips of the scene play. Remembers the clips, so that most questions need four short calls. */
export function createPlaceReader() {
  let known = { key: '', trackIds: [], clips: new Map() };

  /** @returns {Promise<{playing:boolean, places:Map<string, Place>}>} by the path of the track */
  return async function places(read, { destination, lanes }) {
    const song = await read.song(SONG);
    const found = { playing: Number(song.playing) !== 0, places: new Map() };
    if (!found.playing || destination.kind !== 'session') return found;
    const paths = [...new Set(lanes.filter((lane) => lane.on).map((lane) => lane.target.trackPath))].filter((path) => /^t\d+$/.test(path));
    const { tracks } = await read.song({ tracks: ids('tracks') });
    const trackIds = paths.map((path) => tracks[Number(path.slice(1))]);
    const key = JSON.stringify([destination.scene, trackIds]);
    if (known.key !== key) known = { key, clips: new Map() };
    const there = trackIds.filter(Boolean);
    const slots = new Map((await read.many(there, { slot: prop('playing_slot_index') })).map((track, i) => [there[i], Number(track?.slot)]));
    const playing = there.filter((id) => slots.get(id) === destination.scene);
    if (!playing.length) return found;
    await findClips(read, playing.filter((id) => !known.clips.has(id)), destination.scene, known.clips);
    const asked = playing.filter((id) => known.clips.get(id));
    const { time, clips } = await readTogether(read, asked.map((id) => known.clips.get(id)));
    asked.forEach((id, i) => {
      const clip = clips[i];
      if (!clip) known.clips.delete(id);
      if (!clip || Number(clip.playing) === 0) return;
      found.places.set(paths[trackIds.indexOf(id)], {
        offset: Number(clip.time) - Number(clip.start) - Number(time),
        loop: Number(clip.looping) !== 0 ? Number(clip.end) - Number(clip.start) : 0,
      });
    });
    return found;
  };
}

/** Live's position and the clips in one request, because Live plays on between two requests. */
async function readTogether(read, clipIds) {
  const names = Object.keys(CLIP);
  const { results: [time, ...rest] } = await read.operate([SONG.time, ...clipIds.flatMap((id) => [{ type: 'set-id', value: id }, ...Object.values(CLIP)])]);
  const size = names.length + 1;
  const clips = clipIds.map((id, i) => {
    const [found, ...values] = rest.slice(i * size, (i + 1) * size);
    // Live ignores the id of a clip that is gone and keeps the object before it.
    return idOf(found) === String(id) ? Object.fromEntries(names.map((name, k) => [name, values[k]])) : null;
  });
  return { time, clips };
}

/** The clip in the scene for each track. An unwarped audio clip counts in seconds and plays no automation, so it is left out. */
async function findClips(read, trackIds, scene, clips) {
  const tracks = await read.many(trackIds, { slots: ids('clip_slots') });
  for (const [i, track] of tracks.entries()) {
    if (!track?.slots[scene]) continue;
    const { clip: [clipId] } = await read.one(track.slots[scene], { clip: ids('clip') });
    if (!clipId) continue;
    const { midi } = await read.one(clipId, { midi: prop('is_midi_clip') });
    const plays = Number(midi) > 0 || Number((await read.one(clipId, { warping: prop('warping') })).warping) !== 0;
    clips.set(trackIds[i], plays ? clipId : null);
  }
}

const around = (value, length) => ((value % length) + length) % length;
/** The same place as before, unless it has really changed, so that the line does not tremble. */
export function steadyPlaces(places, before) {
  return new Map([...places].map(([path, place]) => {
    const last = before.get(path);
    if (!last || last.loop !== place.loop) return [path, place];
    const off = place.loop > 0 ? around(place.offset - last.offset + place.loop / 2, place.loop) - place.loop / 2 : place.offset - last.offset;
    return [path, Math.abs(off) < SMALL_BEATS ? last : place];
  }));
}

/**
 * The lanes that the device has to play.
 * @param {object} session
 * @param {{controls:Record<string, {id:string, path:string, problem?:string|null}>, places:Map<string, Place>, isWritten:(lane:object) => boolean}} live
 *   isWritten: whether Live has the line already, where the lanes are written to
 * @returns {{lanes:object[], more:number}} `more`: lanes that do not fit in the device.
 *   For each lane, `start` and `end` are the part of the Arrangement where the knob follows it, or null.
 */
export function previewLanes(session, { controls, places, isWritten }) {
  const { destination, lengthBeats } = session;
  const isArrangement = destination.kind === 'arrangement';
  const played = session.lanes.filter((lane) => lane.on && lane.points?.length && controls[lane.id]?.path && !controls[lane.id].problem)
    // What is in the clip that plays is heard from there.
    .filter((lane) => !(isWritten(lane) && (isArrangement || places.has(lane.target.trackPath))));
  const lanes = played.slice(0, MOST_LANES).map((lane) => {
    const { id, path } = controls[lane.id];
    const place = places.get(lane.target.trackPath);
    const loop = isArrangement ? 0 : place ? place.loop : lengthBeats;
    return {
      id, path, isStepped: lane.target.quantized === true, beats: lengthBeats, loop,
      offset: isArrangement ? -destination.startBeat : loop > SAME_BEAT ? around(place?.offset ?? 0, loop) : place?.offset ?? 0,
      start: isArrangement ? destination.startBeat : null, end: isArrangement ? destination.startBeat + lengthBeats : null,
      line: piecesOf(lane.points, lane.target),
    };
  });
  return { lanes, more: played.length - lanes.length };
}
