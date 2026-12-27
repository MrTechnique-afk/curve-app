// Finds the sound file of an audio clip on this computer.
import { open } from 'node:fs/promises';
import path from 'node:path';
import { createReader, prop } from './live/read.mjs';

const KINDS = ['.wav', '.wave', '.aif', '.aiff', '.aifc', '.mp3', '.m4a', '.mp4', '.aac', '.flac', '.ogg', '.caf'];
const MOST_BYTES = 800 * 1024 * 1024;
const CHOOSE = 'Press “Choose a file…” and pick it there instead.';

export class SoundError extends Error {}

/**
 * @param {unknown} clipId Live's id of the clip
 * @param {(tool:string, args:object) => Promise<{result:any}>} call
 * @returns {Promise<{file:import('node:fs/promises').FileHandle, size:number}>} the open file. Whoever gets it has to read or close it
 */
export async function findSound(clipId, call) {
  if (!/^\d+$/.test(String(clipId))) throw new SoundError('Curve cannot tell which clip this is. Open the list again.');
  const read = createReader(async (tool, args) => (await call(tool, args)).result);
  const [clip] = await read.many([String(clipId)], { path: prop('file_path') });
  if (!clip) throw new SoundError('This clip is not in Live any more. Open the list again.');
  const file = localPath(clip.path);
  if (!file) throw new SoundError('Live does not say which file this clip plays. If the clip is new, save the Live Set first.');
  const name = path.basename(file);
  if (!KINDS.includes(path.extname(file).toLowerCase())) throw new SoundError(`Curve cannot read this kind of sound file (${name}).`);
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await stats(handle);
    if (size > MOST_BYTES) throw new SoundError(`${name} is too large to follow. Consolidate the part that you need in Live, then follow that clip.`);
    return { file: handle, size };
  } catch (error) {
    await handle?.close();
    throw error instanceof SoundError ? error : new SoundError(reason(error, name));
  }
}

async function stats(handle) {
  const found = await handle.stat();
  if (!found.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' });
  return found;
}

/** Max writes paths on a Mac as `Macintosh HD:/Users/…`, and Live as `/Users/…`. */
function localPath(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const plain = process.platform === 'win32' ? text : text.replace(/^[^/:]+:(?=\/)/, '');
  return path.isAbsolute(plain) ? plain : null;
}

function reason({ code }, name) {
  if (code === 'ENOENT' || code === 'ENOTDIR') return `${name} is not where Live expects it. If Live shows the clip as offline, find the file in Live first.`;
  if (code === 'EPERM' || code === 'EACCES') return `Your computer did not let Curve read ${name}. ${CHOOSE}`;
  return `${name} could not be read. ${CHOOSE}`;
}
