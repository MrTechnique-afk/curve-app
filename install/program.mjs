// Where an installed Curve keeps its files, and how a version is put in place.
//
//   <data folder>/program/current.json          which version runs, and which one ran before it
//   <data folder>/program/versions/0.2.0/...    one folder for each version
//
// Saved sessions stay in the data folder itself, so installing or updating never touches them.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { copyFile, cp, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The Curve folder that this file belongs to. */
export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const DEVICE_FILES = ['Curve.amxd', 'curve-picture.js', 'curve-preview.js', 'curve-server.js', 'find-curve.js', 'package.json', 'preview-listener.js'];
const VERSION = /^\d+\.\d+\.\d+$/;

export function defaultDataDir() {
  if (process.env.CURVE_DATA_DIR) return process.env.CURVE_DATA_DIR;
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Application Support', 'Curve');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), 'Curve');
  return path.join(process.env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share'), 'curve');
}

export const isVersion = (text) => typeof text === 'string' && VERSION.test(text);

/** Below 0 when `a` is older than `b`, 0 when they are the same. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map((text) => text.split('.').map(Number));
  return left.map((part, i) => part - right[i]).find((difference) => difference !== 0) ?? 0;
}

/** @returns {string} the version of the Curve in this folder */
export function versionOf(root = ROOT) {
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (!isVersion(version)) throw new Error(`The Curve in ${root} has no valid version number.`);
  return version;
}

export const versionFolder = (dataDir, version) => path.join(dataDir, 'program', 'versions', version);

/** Whether this Curve was put in place by the installer. Only then can it replace itself. */
export function isInstalled(root = ROOT, dataDir = defaultDataDir()) {
  // Node gives the real place of a module, so a home folder that is a link must be followed too.
  const real = (folder) => { try { return realpathSync(folder); } catch { return path.resolve(folder); } };
  return path.dirname(real(root)) === real(path.join(dataDir, 'program', 'versions'));
}

/**
 * `state` tells whether the version has proved itself: 'new' was never started, 'started' was started but has not
 * yet been seen working, and 'good' has worked.
 * @returns {{version:string, previous:string|null, node:string|null, state:'new'|'started'|'good'}|null}
 */
export function readCurrent(dataDir = defaultDataDir()) {
  try {
    const { version, previous, node, state } = JSON.parse(readFileSync(path.join(dataDir, 'program', 'current.json'), 'utf8'));
    if (isVersion(version) && isComplete(dataDir, version)) {
      return { version, previous: isVersion(previous) && isComplete(dataDir, previous) ? previous : null, node: String(node), state: state ?? 'good' };
    }
  } catch { /* never written, or damaged */ }
  const [newest, older] = listVersions(dataDir);
  return newest ? { version: newest, previous: older ?? null, node: null, state: 'new' } : null;
}

const isComplete = (dataDir, version) => existsSync(path.join(versionFolder(dataDir, version), 'server.mjs'));

/** The complete versions on the disk, newest first. */
function listVersions(dataDir) {
  try {
    return readdirSync(path.join(dataDir, 'program', 'versions')).filter((name) => isVersion(name) && isComplete(dataDir, name)).sort((a, b) => compareVersions(b, a));
  } catch {
    return [];
  }
}

/** Makes `version` the one that runs. The one before it stays, in case the new one does not work. */
export async function setCurrent(dataDir, version, { previous = readCurrent(dataDir)?.version ?? null, node = process.execPath, state = 'new' } = {}) {
  if (!isComplete(dataDir, version)) throw new Error(`Curve ${version} is not complete.`);
  const file = path.join(dataDir, 'program', 'current.json');
  const draft = `${file}.${process.pid}.tmp`;
  await writeSafely(draft, JSON.stringify({ version, previous: previous === version ? null : previous, node, state }));
  await rename(draft, file);
}

/** Called by a version when it has worked, so that it is not replaced by the one before. */
export function confirmVersion(dataDir, version) {
  const now = readCurrent(dataDir);
  if (now?.version === version && now.state === 'good') return Promise.resolve();
  return withLock(dataDir, async () => {
    const current = readCurrent(dataDir);
    if (current?.version === version && current.state !== 'good') await setCurrent(dataDir, version, { ...current, node: current.node ?? undefined, state: 'good' });
  });
}

/** On the disk before it gets its final name, so that a power cut does not leave an empty file. */
export async function writeSafely(file, data) {
  const handle = await open(file, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const BACKUPS_KEPT = 10;

/** Another version may not understand everything in the saved sessions, so they are copied before it can save. */
export async function backUpSessions(dataDir) {
  const folder = path.join(dataDir, 'backups');
  try {
    await mkdir(folder, { recursive: true });
    const from = readCurrent(dataDir)?.version ?? 'first';
    await copyFile(path.join(dataDir, 'curve.json'), path.join(folder, `${new Date().toISOString().replace(/[:.]/g, '-')} from ${from}.json`));
    const old = readdirSync(folder).filter((name) => /^\d{4}-.* from .*\.json$/.test(name)).sort().slice(0, -BACKUPS_KEPT);
    for (const name of old) await rm(path.join(folder, name), { force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(error);
  }
}

const LOCK_IS_OLD_MS = 5 * 60 * 1000;

/**
 * Lets one process at a time start or replace Curve. The app, the installer and a device in Live can all
 * start it in the same second, and a device must not start the old version while an update is being made.
 */
export async function withLock(dataDir, action) {
  const lock = path.join(dataDir, 'program', 'lock');
  const mine = JSON.stringify({ pid: process.pid, token: randomUUID() });
  await mkdir(path.dirname(lock), { recursive: true });
  for (;;) {
    try {
      await writeFile(lock, mine, { flag: 'wx' });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!await removeLeftLock(lock)) await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 100));
    }
  }
  try {
    return await action();
  } finally {
    if (await readFile(lock, 'utf8').catch(() => null) === mine) await rm(lock, { force: true });
  }
}

/** A process that was stopped in the middle leaves its lock behind. */
async function removeLeftLock(lock) {
  try {
    const [text, { mtimeMs }] = await Promise.all([readFile(lock, 'utf8'), stat(lock)]);
    const isOld = Math.abs(Date.now() - mtimeMs) > LOCK_IS_OLD_MS;
    if (!isOld && (text === '' || isRunning(JSON.parse(text).pid))) return false;
    // Of several that wait, one gets the file. If another has already made a new lock, that one is put back.
    const taken = `${lock}.${randomUUID()}`;
    await rename(lock, taken);
    if (await readFile(taken, 'utf8') !== text) await rename(taken, lock);
    else await rm(taken, { force: true });
    return true;
  } catch {
    return false;
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Puts a folder in the place of a version. `fill` writes the files into the folder it is given. */
export async function addVersion(dataDir, version, fill) {
  const target = versionFolder(dataDir, version);
  const draft = `${target}.${process.pid}.new`;
  await rm(draft, { recursive: true, force: true });
  await mkdir(draft, { recursive: true });
  try {
    await fill(draft);
    if (versionOf(draft) !== version) throw new Error(`This is not Curve ${version}.`);
    await rm(target, { recursive: true, force: true });
    await rename(draft, target);
  } catch (error) {
    await rm(draft, { recursive: true, force: true });
    throw error;
  }
  return target;
}

export const copyVersion = (dataDir, from) => addVersion(dataDir, versionOf(from), (folder) => cp(from, folder, { recursive: true }));

/** Removes versions that are neither running nor the one before. */
export async function removeOldVersions(dataDir) {
  const current = readCurrent(dataDir);
  if (!current) return;
  const folder = path.join(dataDir, 'program', 'versions');
  for (const name of readdirSync(folder)) {
    if (name !== current.version && name !== current.previous) await rm(path.join(folder, name), { recursive: true, force: true });
  }
}

// --- The device in Live's browser ---

/** Live 12 writes the place of the User Library into Library.cfg, one file for each Live version. */
export async function findUserLibrary(home = homedir()) {
  const usual = process.platform === 'win32'
    ? path.join(home, 'Documents', 'Ableton', 'User Library') : path.join(home, 'Music', 'Ableton', 'User Library');
  const preferences = process.platform === 'win32'
    ? path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Ableton') : path.join(home, 'Library', 'Preferences', 'Ableton');
  let names = [];
  try {
    names = readdirSync(preferences).filter((name) => /^Live \d/.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  } catch { /* Live was never opened */ }
  for (const name of names) {
    const text = await readFile(path.join(preferences, name, 'Library.cfg'), 'utf8')
      .catch(() => readFile(path.join(preferences, name, 'Preferences', 'Library.cfg'), 'utf8')).catch(() => '');
    const folder = readLibraryConfig(text);
    if (folder && existsSync(folder)) return folder;
  }
  return existsSync(usual) ? usual : null;
}

/** @param {string} text the content of Library.cfg @returns {string|null} */
export function readLibraryConfig(text) {
  const section = /<UserLibrary>([\s\S]*?)<\/UserLibrary>/.exec(text)?.[1];
  const value = (name) => {
    const found = new RegExp(`<${name} Value="([^"]*)"`).exec(section ?? '')?.[1];
    return found?.replace(/&(lt|gt|quot|apos|amp);/g, (_, code) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[code]);
  };
  const [parent, name] = [value('ProjectPath'), value('ProjectName')];
  return parent && name && path.isAbsolute(parent) ? path.join(parent, name) : null;
}

/**
 * Puts the device where Live's browser shows it, under User Library > Audio Effects > Max Audio Effect.
 * Sets keep a link to this file, so its place must stay the same in later versions.
 * @returns {Promise<string|null>} the folder, or null when there is no User Library
 */
export async function placeDevice(root = ROOT, library) {
  const target = library ?? await findUserLibrary();
  if (!target) return null;
  return copyChanged(path.join(root, 'device'), DEVICE_FILES, path.join(target, 'Presets', 'Audio Effects', 'Max Audio Effect', 'Curve'));
}

/**
 * Puts the control surface where Live looks for it when it starts. The name of the folder is the name in Live's settings.
 * @returns {Promise<string|null>} the folder, or null when there is no User Library, or in a Curve from before 0.7.0
 */
export async function placeScript(root = ROOT, library) {
  const from = path.join(root, 'remote-script', 'Curve');
  const target = library ?? await findUserLibrary();
  if (!target || !existsSync(from)) return null;
  const names = readdirSync(from).filter((name) => /\.(?:py|wav|txt)$/.test(name));
  return copyChanged(from, names, path.join(target, 'Remote Scripts', 'Curve'));
}

/** Copies the files that are not the same yet. */
async function copyChanged(from, names, folder) {
  await mkdir(folder, { recursive: true });
  for (const name of names) {
    const content = await readFile(path.join(from, name));
    const file = path.join(folder, name);
    if (await readFile(file).then((old) => old.equals(content), () => false)) continue;
    // Two Curves can start at the same time.
    const draft = `${file}.${process.pid}.tmp`;
    await writeFile(draft, content);
    await rename(draft, file);
  }
  return folder;
}
