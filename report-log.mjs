// What Curve's server adds to a problem report: versions, and the end of its log without paths and keys.
import { open, readFile } from 'node:fs/promises';
import { homedir, release, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hideKeys, hidePaths } from './live/problem-report.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_LINES = 80;
const MAX_BYTES = 32 * 1024;

/** @param {{dataDir:string, background:boolean, updater:{version:string, installed:boolean}}} options `background`: this server writes to curve.log. Otherwise the file is from another one. */
export async function readReportFacts({ dataDir, background, updater }) {
  const hide = (line) => hideKeys(hidePaths(line, { folders: ownFolders(dataDir), user: userName() }));
  // The log before this one is where a version that stopped says why.
  const parts = background ? await Promise.all([['curve-before.log', 'The start before this one:'], ['curve.log', 'This start:']]
    .map(async ([name, title]) => { const lines = await lastLines(path.join(dataDir, name)); return lines.length ? [title, ...lines.map(hide)] : []; })) : [];
  return { version: `${updater.version}${updater.installed ? '' : ', not from the installer'}`, system: await systemName(), node: process.versions.node, log: parts.flat() };
}

function ownFolders(dataDir) {
  // Errors name a file by its path or by its address, in which a space is %20.
  const both = (folder, label) => [[pathToFileURL(folder).href, label], [folder, label]];
  return [...both(ROOT, '(Curve)'), ...both(dataDir, '(Curve data)')];
}

function userName() {
  try { return userInfo().username; } catch { return path.basename(homedir()); }
}

async function lastLines(file) {
  let handle;
  try {
    handle = await open(file);
    const { size } = await handle.stat();
    const from = Math.max(0, size - MAX_BYTES);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - from), 0, size - from, from);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split(/\r?\n/);
    // The first line may have lost its start, and with it the part that shows that it holds a key or a path.
    return lines.slice(from > 0 ? 1 : 0).filter((line) => line.trim()).slice(-MAX_LINES);
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
}

async function systemName() {
  if (process.platform === 'darwin') {
    const text = await readFile('/System/Library/CoreServices/SystemVersion.plist', 'utf8').catch(() => '');
    const version = /<key>ProductVersion<\/key>\s*<string>([\d.]+)</.exec(text)?.[1];
    if (version) return `macOS ${version}, ${process.arch}`;
  }
  return `${process.platform === 'win32' ? 'Windows' : process.platform} ${release()}, ${process.arch}`;
}
