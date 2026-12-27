// Where Live is playing, in beats from the start of the lanes.
import { ids, prop } from './read.mjs';

const SONG = {
  playing: prop('is_playing'), time: prop('current_song_time'), tempo: prop('tempo'),
  loop: prop('loop'), loopStart: prop('loop_start'), loopLength: prop('loop_length'),
};
const CLIP = {
  playing: prop('is_playing'), time: prop('playing_position'), start: prop('loop_start'), end: prop('loop_end'), looping: prop('looping'),
};

/**
 * @typedef {{playing:boolean, here:boolean, tempo:number, beat:number|null, loop:{start:number, end:number}|null}} Position
 *   here: whether what plays is the place that the lanes are written to. The Arrangement counts as one place.
 *   beat: null while the place that the lanes are written to is not playing. It can lie before or after the lanes.
 *   loop: the part that Live repeats, in the same beats as `beat`
 */

/** @returns {(read:object, session:{destination:object, lanes:object[]}) => Promise<Position>} */
export function createPositionReader() {
  /** The clip that played at the last question, so that most questions need two short calls. */
  let known = null;

  return async function position(read, { destination, lanes }) {
    const song = await read.song(SONG);
    const answer = { playing: Number(song.playing) !== 0, here: false, tempo: Number(song.tempo), beat: null, loop: null };
    if (!answer.playing) return answer;
    if (destination.kind === 'arrangement') {
      const start = Number(song.loopStart) - destination.startBeat;
      return {
        ...answer, here: true, beat: Number(song.time) - destination.startBeat,
        loop: Number(song.loop) !== 0 ? { start, end: start + Number(song.loopLength) } : null,
      };
    }
    const trackPaths = [...new Set(lanes.map((lane) => lane.target.trackPath))];
    if (!trackPaths.length) return { ...answer, here: true };
    const place = JSON.stringify([destination.scene, trackPaths]);
    let clip = known?.place === place ? await playingClip(read, known.clipId) : null;
    if (!clip) {
      const clipId = await findClip(read, destination.scene, trackPaths);
      known = clipId && { place, clipId };
      clip = clipId && await playingClip(read, clipId);
    }
    if (!clip) return answer;
    const length = Number(clip.end) - Number(clip.start);
    return {
      ...answer, here: true, beat: Number(clip.time) - Number(clip.start),
      loop: Number(clip.looping) !== 0 && length > 0 ? { start: 0, end: length } : null,
    };
  };
}

async function playingClip(read, id) {
  const [clip] = await read.many([id], CLIP);
  return clip && Number(clip.playing) !== 0 ? clip : null;
}

/** The longest clip that plays in the scene, on the tracks of the lanes. An unwarped clip counts in seconds, so it is left out. */
async function findClip(read, scene, trackPaths) {
  const { tracks } = await read.song({ tracks: ids('tracks') });
  const trackIds = trackPaths.map((path) => tracks[Number(/^t(\d+)$/.exec(path)?.[1])]).filter(Boolean);
  const found = await read.many(trackIds, { playing: prop('playing_slot_index') });
  const playing = trackIds.filter((_, i) => found[i] && Number(found[i].playing) === scene);
  if (!playing.length) return null;
  // Lists of slots are long in a large Set, so they are only read for tracks that play the scene.
  const slots = (await read.many(playing, { slots: ids('clip_slots') })).map((track) => track?.slots[scene]).filter(Boolean);
  const clipIds = (await read.many(slots, { clip: ids('clip') })).map((slot) => slot?.clip[0]).filter(Boolean);
  const clips = (await read.many(clipIds, { midi: prop('is_midi_clip'), playing: prop('is_playing'), start: prop('loop_start'), end: prop('loop_end') }))
    .filter((clip) => clip && Number(clip.playing) !== 0)
    .sort((a, b) => (b.end - b.start) - (a.end - a.start));
  for (const { id, midi } of clips) {
    if (Number(midi) > 0 || Number((await read.one(id, { warping: prop('warping') })).warping) !== 0) return id;
  }
  return null;
}
