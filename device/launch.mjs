// Used by "Start Curve.command" and "Start Curve.bat".
import { createRequire } from 'node:module';
import { defaultDataDir, placeScript, readCurrent, versionFolder } from '../install/program.mjs';

const require = createRequire(import.meta.url);
const { FIRST_PORT, PORTS_TO_TRY, findCurve, openCurve, windowProblem } = require('./find-curve.js');
const { version } = require('../package.json');

const installed = readCurrent();
/** Opens Curve's window if Curve is also installed on this computer, and otherwise the browser. */
const openPage = (port) => openCurve(port, installed && versionFolder(defaultDataDir(), installed.version)).catch((error) => {
  console.error(error.message);
  console.log(windowProblem(port));
});

/** The port of a running Curve with the same version as this folder, or null. */
async function findSame() {
  const ports = Array.from({ length: PORTS_TO_TRY }, (_, i) => FIRST_PORT + i);
  const found = await Promise.all(ports.map((port) => fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(1000) })
    .then((response) => response.json()).then((answer) => answer.version === version).catch(() => false)));
  return found.includes(true) ? ports[found.indexOf(true)] : null;
}

const running = await findSame();
if (running) {
  console.log(`Curve is already running at http://127.0.0.1:${running}/`);
  console.log('You can close this window.');
  await openPage(running);
} else {
  try {
    if (await findCurve()) console.log('Another version of Curve is running too. Close it, so that only one of them saves your sessions.');
    const { startServer } = await import('../server.mjs');
    const placed = await placeScript().catch((error) => { console.error(error); return null; });
    const { port, url } = await startServer();
    console.log(`Curve ${version} is running at ${url}`);
    if (!placed) console.log('Curve could not find Ableton\'s User Library. Open Live once, then start Curve again.');
    console.log('Keep this window open while you use Curve. Close it to stop Curve.');
    await openPage(port);
  } catch (error) {
    console.error(error.code === 'ERR_MODULE_NOT_FOUND' ? 'Some Curve files are missing. Keep the whole Curve folder together.' : error.message);
    process.exitCode = 1;
  }
}
