// Reads the notes of a Session clip.
import { LinkError } from './api.mjs';

/**
 * @param {string} path such as `t0/s0`
 * @param {{run:Function, clip:import('./plan.mjs').SlotClip}} tools `clip`: the clip's loop and meter
 * @returns {Promise<{lengthBeats:number, notes:import('../engine/follow.mjs').Note[]}>} only notes that play, from the start of the loop
 */
export async function clipNotes(path, { run, clip }) {
  if (clip.kind !== 'midi') throw new LinkError('not-midi', 'This is an audio clip, and only MIDI clips have notes.');
  const { notes } = (await run('ppal-read-clip', { path, include: ['notes'] })).result;
  const inLoop = notes.map(({ time, ...note }) => ({ ...note, t: Math.round((time - clip.startBeat) * 1e6) / 1e6 }))
    .filter((note) => note.t >= 0 && note.t < clip.lengthBeats);
  return { lengthBeats: clip.lengthBeats, notes: inLoop };
}
