// Runs a control surface script in Python, around the stand-in for Live.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createLive } from './live-model.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** @returns {string|false} why the checks cannot run here */
export const whyNoPython = () => (spawnSync('python3', ['--version']).status === 0 ? false : 'SKIPPED: these checks need Python 3.');

/**
 * Curve's own script, as Live would run it.
 * @param {{port:number, live?:object, tick?:number}} options `tick`: seconds between two turns of Live's Python. Live has about 0.1.
 */
/** `sameLive`: the `live` of an earlier one, as after Live was closed and opened again with the same Set. */
export async function startCurveScript({ port, live: liveOptions, tick = 0.1, sameLive }) {
  const live = sameLive ?? createLive(liveOptions);
  const log = [];
  const python = await startPython({ scripts: path.join(HERE, '..', 'remote-script'), script: 'Curve', port, tick, live, log });
  return { live, log, url: `http://127.0.0.1:${port}`, stopScript: () => new Promise((resolve) => { python.once('exit', resolve); python.kill('SIGKILL'); }), close: () => python.kill('SIGKILL') };
}

export function startPython({ scripts, script, port, tick, home = process.env.HOME, live, log }) {
  const version = live.version.split('.').length === 3 ? live.version : `${live.version}.0`;
  const child = spawn('python3', [path.join(HERE, 'fake_live.py'), scripts, String(tick), version, script, ...(port ? [String(port)] : [])], {
    env: { ...process.env, HOME: home, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  createInterface({ input: child.stderr }).on('line', (line) => log.push(`python: ${line}`));
  child.stdin.on('error', () => {});
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`The script stopped (${code}).\n${log.join('\n')}`)));
    createInterface({ input: child.stdout }).on('line', (line) => {
      const request = JSON.parse(line);
      if ('port' in request) {
        resolve(child);
        return;
      }
      let reply;
      try {
        reply = live.python(request);
      } catch (error) {
        reply = { error: error.message };
      }
      child.stdin.write(`${JSON.stringify(reply)}\n`);
    });
  });
}
