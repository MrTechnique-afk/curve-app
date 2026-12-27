// Looks for a newer Curve on GitHub, in the folder `updates` on the main branch and among the releases, and puts it in
// place when the user asks.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, renameSync } from 'node:fs';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT, addVersion, backUpSessions, compareVersions, isInstalled, isVersion, placeDevice, readCurrent, removeOldVersions, setCurrent, versionFolder, versionOf, withLock, writeSafely,
} from './program.mjs';
import { createKeyStore } from './key-store.mjs';
import { readZip } from './unzip.mjs';

/** The public repository that updates come from. For a private one, Curve asks the user for an access key. */
export const REPOSITORY = 'MrTechnique-afk/curve-app';
export const GITHUB = 'https://api.github.com';
/** What is merged into this branch is offered as an update, see scripts/make-update.mjs. */
const BRANCH = 'main';
/** GitHub's form for a new key, filled in except for the choice of the repository. */
export const KEY_PAGE = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Curve updates', description: 'Lets Curve download its own updates', target_name: REPOSITORY.split('/')[0], expires_in: '366', contents: 'read',
})}`;
/** Asks for a file's content instead of a description of it. */
const RAW = 'application/vnd.github.raw+json';
const KEEP_ANSWER_MS = 60 * 60 * 1000;
/** Without internet the answer is a problem, and Curve asks again sooner. */
const KEEP_PROBLEM_MS = 5 * 60 * 1000;
const MAX_ZIP_BYTES = 20 * 1024 * 1024;
const START_WAIT_MS = 30000;

/** An error whose message can be shown to the user. `needsKey`: a new access key would solve it. */
export class UpdateError extends Error {
  constructor(message, { needsKey = false, status = null } = {}) {
    super(message);
    this.needsKey = needsKey;
    this.status = status;
  }
}

/**
 * @param {{dataDir:string, root?:string, github?:string, keys?:{read:()=>Promise<string|null>, write:(key:string|null)=>Promise<void>}}} options
 */
export function createUpdater({ dataDir, root = ROOT, github = process.env.CURVE_GITHUB ?? GITHUB, keys = createKeyStore(dataDir) }) {
  const version = versionOf(root);
  const installed = isInstalled(root, dataDir);
  let known = null;
  let looking = false;
  const isOld = () => !known || Date.now() - known.at > (known.problem ? KEEP_PROBLEM_MS : KEEP_ANSWER_MS);

  const readKey = () => keys.read().catch((error) => {
    console.error(error);
    throw new UpdateError('Curve could not read the access key from your Keychain. Unlock the Keychain, then try again.');
  });

  const fileUrl = (name) => `${github}/repos/${REPOSITORY}/contents/updates/${name}?ref=${BRANCH}`;

  async function askGithub(key) {
    const expiryOf = (response) => readExpiry(response.headers.get('github-authentication-token-expiration'));
    const file = await request(fileUrl('latest.json'), key, RAW, 10000).catch((error) => { if (error.status === 404) return null; throw error; });
    const update = file && readUpdate(await file.json(), fileUrl);
    let release = null;
    let response = null;
    try {
      response = await request(`${github}/repos/${REPOSITORY}/releases/latest`, key, 'application/vnd.github+json', 10000);
      release = readRelease(await response.json(), github);
    } catch (error) {
      // There need not be a release when the branch has an update. Without either, this says what is wrong with the key.
      if (!update) throw error;
    }
    const newest = !update || (release && compareVersions(release.version, update.version) > 0) ? release : update;
    return { at: Date.now(), release: newest, keyExpires: expiryOf(file ?? response) };
  }

  /**
   * @returns {Promise<{version:string, installed:boolean, latest:string|null, available:boolean, notes:string, page:string|null,
   *   needsInstaller:boolean, hasKey:boolean, needsKey:boolean, keyPage:string, keyExpires:string|null, problem?:string}>}
   */
  async function check({ fresh = false } = {}) {
    let key = null;
    // A Curve that cannot update itself has no reason to use the internet.
    if (!installed) known = { at: Date.now(), release: null, keyExpires: null };
    else if (fresh || isOld()) {
      known = await readKey().then((found) => { key = found; return askGithub(found); }).catch((error) => {
        if (!(error instanceof UpdateError)) console.error(error);
        return {
          at: Date.now(), release: null, keyExpires: null, needsKey: error.needsKey ?? false,
          problem: error instanceof UpdateError ? error.message : 'GitHub sent an answer that Curve does not understand. Try again later.',
        };
      });
    }
    else key = await readKey().catch(() => null);
    const { release, problem, keyExpires, needsKey = false } = known;
    return {
      version, installed, latest: release?.version ?? null,
      available: release !== null && compareVersions(release.version, version) > 0,
      notes: release?.notes ?? '', page: release?.page ?? null, needsInstaller: release !== null && !release.zip,
      hasKey: key !== null, needsKey, keyPage: KEY_PAGE, keyExpires, ...(problem && { problem }),
    };
  }

  /**
   * The newer version that is known now, or null. It never waits: when the last answer is old, GitHub is asked meanwhile.
   * The device in Live asks this every few seconds.
   */
  function newer() {
    if (installed && !looking && isOld()) {
      looking = true;
      check().catch((error) => console.error(error)).finally(() => { looking = false; });
    }
    const latest = known?.release?.version;
    return latest && compareVersions(latest, version) > 0 ? latest : null;
  }

  /** Keeps a key only after GitHub has accepted it. */
  async function setKey(text) {
    const key = String(text).trim();
    if (!/^[A-Za-z0-9_]{20,300}$/.test(key)) throw new UpdateError('This does not look like a GitHub access key. It starts with github_pat_.', { needsKey: true });
    const answer = await askGithub(key);
    await keys.write(key).catch((error) => {
      console.error(error);
      throw new UpdateError('Your Keychain did not keep the access key. Unlock the Keychain, then try again.');
    });
    known = answer;
  }

  async function removeKey() {
    await keys.write(null);
    known = null;
  }

  const triedFile = path.join(dataDir, 'program', 'tried.json');
  /** Whether this version was already put in place once. If it then did not start, it is not installed by itself again. */
  const wasTried = (wanted) => readFile(triedFile, 'utf8').then((text) => JSON.parse(text).version === wanted, () => false);

  /** Downloads the newest version and puts it beside this one. It does not start it. @returns {Promise<string>} its version */
  async function fetchLatest() {
    if (!installed) throw new UpdateError('This Curve was not put in place by the installer, so it cannot update itself. Run the Curve installer once.');
    const { available, needsInstaller, needsKey, problem } = await check({ fresh: true });
    if (problem) throw new UpdateError(problem, { needsKey });
    if (!available) throw new UpdateError(`Curve ${version} is already the newest version.`);
    if (needsInstaller) throw new UpdateError('This update needs the installer. Download it from the release page.');
    const { release } = known;
    const zip = await readBody(await request(release.zip, await readKey(), release.accept ?? 'application/octet-stream', 120000));
    if (createHash('sha256').update(zip).digest('hex') !== release.sha256) {
      throw new UpdateError('The download is not complete or was changed on the way, so it was not used. Try again.');
    }
    const files = readZip(zip);
    if (!canRun(files)) throw new UpdateError(`Curve ${release.version} needs its installer. Download Curve-${release.version}.pkg from the releases of the curve-app repository on GitHub, and open it.`);
    await addVersion(dataDir, release.version, (folder) => unpack(files, folder));
    await writeSafely(triedFile, JSON.stringify({ version: release.version }));
    return release.version;
  }

  return { version, installed, check, newer, wasTried, fetchLatest, setKey, removeKey };
}

/** "2027-12-01 09:00:00 UTC", or with "-0500" at the end. @returns {string|null} */
export function readExpiry(text) {
  const time = Date.parse((text ?? '').replace(/^(\S+) (\S+) UTC$/, '$1T$2Z').replace(/^(\S+) (\S+) ([+-]\d\d):?(\d\d)$/, '$1T$2$3:$4'));
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** An update keeps the app's copy of Node. A version that needs a newer one says so in its package.json. */
function canRun(files) {
  const { engines } = JSON.parse(files.find(({ name }) => name === 'Curve/package.json')?.data.toString('utf8') ?? '{}');
  const [major, minor = 0] = /(\d+)(?:\.(\d+))?/.exec(engines?.node ?? '0').slice(1).map((part) => Number(part ?? 0));
  const [ownMajor, ownMinor] = process.versions.node.split('.').map(Number);
  return ownMajor > major || (ownMajor === major && ownMinor >= minor);
}

async function readBody(response) {
  const parts = [];
  let size = 0;
  try {
    for await (const part of response.body) {
      size += part.length;
      if (size > MAX_ZIP_BYTES) throw new UpdateError('The download is larger than expected, so it was not used.');
      parts.push(part);
    }
  } catch (error) {
    throw error instanceof UpdateError ? error : new UpdateError('The download stopped before it was complete. Try again.');
  }
  return Buffer.concat(parts);
}

/** The zip holds one folder named Curve. Its content becomes the version folder. */
async function unpack(files, folder) {
  for (const { name, data, executable } of files) {
    if (!name.startsWith('Curve/')) throw new Error('The downloaded file is not a Curve version.');
    const file = path.join(folder, name.slice('Curve/'.length));
    await mkdir(path.dirname(file), { recursive: true });
    await writeSafely(file, data);
    if (executable) await chmod(file, 0o755);
  }
}

/** For a file, GitHub sends the download on to another host. `fetch` does not pass the key to that host. */
async function request(url, key, accept, timeoutMs) {
  let response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept, 'user-agent': 'Curve', 'x-github-api-version': '2022-11-28', ...(key && { authorization: `Bearer ${key}` }) },
    });
  } catch {
    throw new UpdateError('Curve could not reach GitHub. Check the internet connection, then try again.');
  }
  if (response.ok) return response;
  // GitHub also answers 404 when a private repository exists but the key does not cover it.
  if (response.status === 404 && !key) throw new UpdateError('Curve needs a GitHub access key to look for updates.', { needsKey: true, status: 404 });
  if (response.status === 404) throw new UpdateError('GitHub found no Curve release for this access key. The key must cover the curve-app repository, with Contents set to Read-only.', { needsKey: true, status: 404 });
  if (response.status === 401) throw new UpdateError('GitHub no longer accepts the access key. It may have expired. Make a new one.', { needsKey: true });
  if (response.status === 403 || response.status === 429) {
    throw new UpdateError(response.headers.get('x-ratelimit-remaining') === '0' || response.status === 429
      ? 'GitHub has had too many questions from this connection. Try again in an hour.'
      : 'GitHub refused the access key. It must have Contents set to Read-only for the curve-app repository.', { needsKey: response.headers.get('x-ratelimit-remaining') !== '0' && response.status === 403 });
  }
  throw new UpdateError(`GitHub answered with an error (${response.status}). Try again later.`);
}

/** Checks what GitHub says about a release, because it decides which code will run. */
export function readRelease(value, github = GITHUB) {
  const version = /^v?(\d+\.\d+\.\d+)$/.exec(value?.tag_name)?.[1];
  if (!version) throw new UpdateError('The newest release on GitHub has no version number that Curve understands.');
  const asset = (value.assets ?? []).find(({ name }) => name === `Curve-${version}.zip`);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest)?.[1];
  // A release without a zip is one that only the installer can put in place, for example for a new Node.
  if (asset && (!sha256 || !String(asset.url).startsWith(`${github}/`))) throw new UpdateError('The newest release on GitHub is not complete. Try again later.');
  return {
    version, zip: asset?.url ?? null, sha256: sha256 ?? null, notes: String(value.body ?? '').slice(0, 4000),
    page: /^https:\/\/github\.com\//.test(value.html_url) ? value.html_url : null,
  };
}

/** Checks updates/latest.json, for the same reason. */
export function readUpdate(value, fileUrl) {
  if (!isVersion(value?.version) || !/^[0-9a-f]{64}$/.test(value.sha256)) throw new UpdateError('The newest update on GitHub is not complete. Try again later.');
  return { version: value.version, zip: fileUrl('Curve.zip'), accept: RAW, sha256: value.sha256, notes: String(value.notes ?? '').slice(0, 4000), page: null };
}

// --- Starting a version ---

/** Starts the server of an installed version, separate from this process. */
export function startVersion(dataDir, version, { node = process.execPath, port, fromLive = false } = {}) {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'curve.log');
  // The log before is where a version that stopped says why.
  try { renameSync(file, path.join(dataDir, 'curve-before.log')); } catch { /* the first start */ }
  const log = openSync(file, 'w');
  const child = spawn(node, [path.join(versionFolder(dataDir, version), 'server.mjs'), '--background', ...(fromLive ? ['--from-live'] : []), ...(port ? ['--port', String(port)] : [])], {
    cwd: dataDir, detached: true, stdio: ['ignore', log, log],
  });
  closeSync(log);
  child.on('error', () => {});
  child.unref();
  return child;
}

/** Waits until this very process answers, so an older Curve is not taken for the new one. @returns {Promise<number|null>} its port */
export async function waitForVersion(child, ports, timeoutMs = START_WAIT_MS) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && child.exitCode === null && child.pid !== undefined) {
    const answers = await Promise.all(ports.map((port) => askVersion(port)));
    const found = answers.findIndex((answer) => answer?.pid === child.pid);
    if (found >= 0) return ports[found];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

/** @returns {Promise<{version:string, installed:boolean, pid:number}|null>} */
export async function askVersion(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(1000) });
    const answer = await response.json();
    return response.ok && isVersion(answer.version) ? answer : null;
  } catch {
    return null;
  }
}

/**
 * Replaces the running version. `release` frees the port and `takeBack` listens on it again.
 * If the new version does not start, the old one goes on.
 * @returns {Promise<boolean>} whether the new version runs
 */
export function switchTo(dataDir, version, { port, release, takeBack }) {
  return withLock(dataDir, async () => {
    const before = readCurrent(dataDir);
    await release();
    await backUpSessions(dataDir);
    const child = startVersion(dataDir, version, { port });
    if (await waitForVersion(child, [port])) {
      await setCurrent(dataDir, version, { previous: before?.version ?? null, state: 'started' });
      await placeDevice(versionFolder(dataDir, version)).catch((error) => console.error(error));
      await removeOldVersions(dataDir).catch(() => {});
      return true;
    }
    child.kill('SIGKILL');
    await takeBack();
    return false;
  });
}
