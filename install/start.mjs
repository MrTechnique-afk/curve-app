// Started by Curve.app, by the installer and by the device in Live.
//   --setup    only puts the files in place
//   --no-open  starts Curve without opening its window, as the device in Live does
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  ROOT, backUpSessions, compareVersions, copyVersion, defaultDataDir, isInstalled, placeDevice, placeScript, readCurrent, removeOldVersions, setCurrent, versionFolder, versionOf, withLock,
} from './program.mjs';
import { askVersion, startVersion, waitForVersion } from './updater.mjs';

const { FIRST_PORT, PORTS_TO_TRY, openCurve, windowProblem } = createRequire(import.meta.url)('../device/find-curve.js');
const PORTS = Array.from({ length: PORTS_TO_TRY }, (_, i) => FIRST_PORT + i);
const dataDir = defaultDataDir();
const wants = (option) => process.argv.includes(option);

/**
 * Copies this version into place. The installer always does, so running one repairs Curve or goes back to an
 * older version. The app only does when it brings a newer version than an update has.
 */
async function setup() {
  const mine = versionOf();
  const current = readCurrent(dataDir);
  if (!isInstalled() && (!current || wants('--setup') || compareVersions(mine, current.version) > 0)) {
    if (current?.version !== mine) await backUpSessions(dataDir);
    await copyVersion(dataDir, ROOT);
    await setCurrent(dataDir, mine, { previous: current?.version === mine ? current.previous : current?.version ?? null });
    await removeOldVersions(dataDir);
  } else if (current.node !== process.execPath) {
    // The app was moved, and the device in Live starts Curve with this path.
    await setCurrent(dataDir, current.version, { ...current, node: process.execPath });
  }
  const { version } = readCurrent(dataDir);
  await place(version);
  return version;
}

async function place(version) {
  const from = versionFolder(dataDir, version);
  const placed = [];
  for (const put of [placeDevice, placeScript]) placed.push(await put(from).catch((error) => { console.error(error); return null; }));
  console.log(placed[0] ? `Put into Live: ${placed.filter(Boolean).join(', ')}` : 'No Ableton User Library was found, so nothing was put into Live.');
}

/** The port of a Curve that can be used. An installed one of another version is asked to stop. */
async function findRunning(version) {
  const answers = await Promise.all(PORTS.map((port) => askVersion(port)));
  for (const [i, answer] of answers.entries()) {
    if (!answer) continue;
    if (!answer.installed || answer.version === version) return PORTS[i];
    await fetch(`http://127.0.0.1:${PORTS[i]}/quit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ replacing: true }) }).catch(() => {});
    for (let wait = 0; wait < 50 && await askVersion(PORTS[i]); wait += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function run(version) {
  const running = await findRunning(version);
  if (running) return running;
  const { previous, state } = readCurrent(dataDir);
  // It was started before and stopped again without ever having worked, so it is not tried a second time.
  const failedBefore = state === 'started' && previous !== null;
  if (!failedBefore) {
    if (state === 'new') await setCurrent(dataDir, version, { previous, state: 'started' });
    const port = await tryVersion(version);
    if (port) return port;
    if (!previous) return null;
  }
  console.error(`Curve ${version} does not work here, so ${previous} is used.`);
  await backUpSessions(dataDir);
  const port = await tryVersion(previous);
  if (port) {
    await setCurrent(dataDir, previous, { previous: null, state: 'good' });
    await place(previous);
  }
  return port;
}

async function tryVersion(version) {
  const child = startVersion(dataDir, version, { fromLive: wants('--no-open') });
  const port = await waitForVersion(child, PORTS);
  // One that is only slow must not go on beside the version that is used instead.
  if (!port) child.kill('SIGKILL');
  return port;
}

/** This program has no window, so it has no other way to say that something went wrong. */
function showProblem(text) {
  console.error(text);
  if (process.platform === 'darwin' && !wants('--no-open') && !wants('--setup')) {
    spawn('osascript', ['-e', 'on run argv', '-e', 'display dialog (item 1 of argv) with title "Curve" buttons {"OK"} default button 1', '-e', 'end run', text], { stdio: 'ignore' });
  }
}

try {
  const port = await withLock(dataDir, async () => {
    const version = await setup();
    return wants('--setup') ? null : run(version);
  });
  if (!wants('--setup')) {
    if (port) {
      console.log(`Curve is running at http://127.0.0.1:${port}/`);
      if (!wants('--no-open')) {
        await openCurve(port, versionFolder(dataDir, readCurrent(dataDir).version)).catch((error) => {
          console.error(error);
          showProblem(windowProblem(port));
        });
      }
    } else {
      showProblem(`Curve could not start. The reason is in this file:\n${dataDir}/curve.log`);
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(error);
  showProblem(`Curve could not be put in place: ${error.message}`);
  process.exitCode = 1;
}
