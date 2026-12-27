// Finds which part of which sound file plays at each beat of an audio clip, or of an audio track in the Arrangement.
import { LinkError } from './api.mjs';
import { ids, prop } from './read.mjs';

/** @typedef {import('../engine/audio.mjs').Piece} Piece */
/** @typedef {import('../engine/audio.mjs').Knot} Knot */

/** In an unwarped clip, the loop and the start are in seconds. In a warped one they are in beats. */
const SOUND = {
  name: prop('name'), warping: prop('warping'), looping: prop('looping'), loopStart: prop('loop_start'), loopEnd: prop('loop_end'), start: prop('start_marker'),
};
const SMALL = 1e-6;
const MOST_PIECES = 2000;

/**
 * The part of a Session clip that loops, from its start.
 * @param {ReturnType<typeof import('./read.mjs').createReader>} read
 * @param {{id:string, kind:string}} clip
 * @returns {Promise<{lengthBeats:number, pieces:Piece[]}>}
 */
export async function clipSound(read, { id, kind }) {
  if (kind !== 'audio') throw new LinkError('not-audio', 'This is a MIDI clip, and only audio clips have a sound file. Use “Follow notes…” for it.');
  const { tempo } = await read.song({ tempo: prop('tempo') });
  const clip = await readClip(read, id, tempo);
  const lengthBeats = (clip.loopEnd - clip.loopStart) / clip.perBeat;
  if (!(lengthBeats > SMALL)) throw new LinkError('unexpected', 'Live gave no length for this clip.');
  return { lengthBeats, pieces: [pieceOf(clip, 0, clip.loopStart, lengthBeats)] };
}

/** `perBeat`: how much of the clip's own time passes in one beat of the song. `secondAt`: the second of the file for that time. */
async function readClip(read, id, tempo) {
  const clip = await read.one(id, SOUND);
  if (Number(clip.warping) === 0) return { ...clip, perBeat: 60 / tempo, secondAt: (x) => x, bends: [] };
  const { markers: raw } = await read.one(id, { markers: prop('warp_markers') });
  const markers = readMarkers(raw);
  if (markers.length < 2) throw new LinkError('unexpected', 'Live did not say how this clip is warped, so Curve cannot follow it.');
  const secondAt = (beat) => {
    // Before the first marker and after the last, the clip goes on at the same speed.
    let i = 1;
    while (i < markers.length - 1 && markers[i].beat < beat) i++;
    const [a, b] = [markers[i - 1], markers[i]];
    return a.second + ((beat - a.beat) * (b.second - a.second)) / (b.beat - a.beat);
  };
  return { ...clip, perBeat: 1, secondAt, bends: markers.map((m) => m.beat) };
}

/** Live's own list, as text or as an object, in order and without markers on one spot. */
export function readMarkers(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return []; }
  }
  const list = Array.isArray(value) ? value : value?.warp_markers;
  if (!Array.isArray(list)) return [];
  const markers = list.map((m) => ({ beat: Number(m?.beat_time), second: Number(m?.sample_time) }))
    .filter((m) => Number.isFinite(m.beat) && Number.isFinite(m.second)).sort((a, b) => a.beat - b.beat);
  return markers.filter((m, i) => i === 0 || (m.beat - markers[i - 1].beat > SMALL && m.second - markers[i - 1].second > SMALL));
}

/** `beats` of the clip from its own time `from`, placed at beat `at` of the lane. */
function pieceOf(clip, at, from, beats) {
  const to = from + beats * clip.perBeat;
  const times = [from, ...clip.bends.filter((x) => x > from + SMALL && x < to - SMALL), to];
  return { sound: clip.id, knots: times.map((x) => ({ t: at + (x - from) / clip.perBeat, s: clip.secondAt(x) })) };
}

/**
 * The audio tracks that have a clip in this part of the Arrangement.
 * @param {{startBeat:number, lengthBeats:number}} range
 * @returns {Promise<{path:string, name:string, clips:number}[]>}
 */
export async function audioTracks(read, { startBeat, lengthBeats }) {
  const song = await read.song({ tracks: ids('tracks') });
  const tracks = await read.many(song.tracks, { name: prop('name'), midi: prop('has_midi_input'), foldable: prop('is_foldable') });
  const found = [];
  for (const [i, track] of tracks.entries()) {
    if (!track || Number(track.midi) > 0 || Number(track.foldable) > 0) continue;
    const clips = await clipsBetween(read, track.id, startBeat, startBeat + lengthBeats);
    if (clips.length) found.push({ path: `t${i}`, name: String(track.name), clips: clips.length });
  }
  return found;
}

async function clipsBetween(read, trackId, from, to) {
  const { clips } = await read.one(trackId, { clips: ids('arrangement_clips') });
  const spans = await read.many(clips, { start: prop('start_time'), end: prop('end_time'), midi: prop('is_midi_clip') });
  return spans.filter((clip) => clip && Number(clip.midi) === 0 && clip.end > from + SMALL && clip.start < to - SMALL)
    .map(({ id, start, end }) => ({ id, start, end })).sort((a, b) => a.start - b.start);
}

/**
 * Everything an audio track plays in a part of the Arrangement. Beat 0 is the start of that part.
 * @param {string} trackPath such as `t3`
 * @param {{startBeat:number, lengthBeats:number}} range
 * @returns {Promise<{lengthBeats:number, pieces:Piece[]}>}
 */
export async function arrangedSound(read, trackPath, { startBeat, lengthBeats }) {
  const song = await read.song({ tempo: prop('tempo'), tracks: ids('tracks') });
  const trackId = song.tracks[Number(trackPath.slice(1))];
  if (!trackId) throw new LinkError('missing', 'This track is not in Live any more. Open the list again.');
  const spans = await clipsBetween(read, trackId, startBeat, startBeat + lengthBeats);
  const pieces = [];
  for (const span of spans) {
    const clip = await readClip(read, span.id, song.tempo);
    const from = Math.max(span.start, startBeat);
    const to = Math.min(span.end, startBeat + lengthBeats);
    pieces.push(...played(clip, span.start, from, to).map(({ at, time, beats }) => pieceOf(clip, at - startBeat, time, beats)));
    if (pieces.length > MOST_PIECES) throw new LinkError('too-long', 'The clips here loop too many times to follow. Choose a shorter part.');
  }
  return { lengthBeats, pieces };
}

/** The stretches of a clip between two song positions. A clip that loops goes back to the start of its loop each time. */
function played(clip, clipStart, from, to) {
  const { perBeat, start, loopStart, loopEnd } = clip;
  const loops = Number(clip.looping) > 0 && loopEnd > loopStart;
  const parts = [];
  let at = clipStart;
  let time = Number(start);
  while (at < to - SMALL) {
    const until = loops && time < loopEnd ? at + (loopEnd - time) / perBeat : Infinity;
    const [first, last] = [Math.max(at, from), Math.min(until, to)];
    if (last - first > SMALL) parts.push({ at: first, time: time + (first - at) * perBeat, beats: last - first });
    at = until;
    time = loopStart;
    if (parts.length > MOST_PIECES) break;
  }
  return parts;
}
