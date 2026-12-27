/**
 * Makes dist/Curve-<version>.zip with the files a user needs, then unpacks it into a
 * temporary folder and starts the server from there. Run: node scripts/package.mjs
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAmxd, buildPatcher } from '../device/build-amxd.mjs';
import { makeZip } from './zip.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FOLDER = 'Curve';
const WINDOW = 'window/Curve Window.app';
const DIRECTORIES = ['engine', 'live', 'remote-script', 'sim', 'vendor', 'web'];
const FILES = [
  'server.mjs', 'device-control.mjs', 'preview-control.mjs', 'remote-script.mjs', 'report-log.mjs', 'sound-file.mjs', 'package.json', 'Start Curve.command', 'Start Curve.bat',
  'device/curve-server.js', 'device/curve-picture.js', 'device/curve-preview.js', 'device/find-curve.js', 'device/launch.mjs', 'device/package.json', 'device/preview-listener.js',
  'install/key-store.mjs', 'install/program.mjs', 'install/start.mjs', 'install/unzip.mjs', 'install/updater.mjs',
  'scripts/check-preview.mjs',
];
// Packed as .txt, because a Mac or PC without a Markdown app cannot open .md with a double-click.
const DOCUMENTS = ['INSTALL', 'README', 'LICENSES'];

function walk(relative) {
  return readdirSync(path.join(ROOT, relative), { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.') && entry.name !== '__pycache__')
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const child = `${relative}/${entry.name}`;
      return entry.isDirectory() ? walk(child) : [child];
    });
}

/** @returns {{name:string, data:Buffer, executable:boolean}[]} */
export function collect() {
  const read = (file) => readFileSync(path.join(ROOT, file));
  const entry = (file, data) => ({ name: `${FOLDER}/${file}`, data, executable: /\.command$|\/MacOS\/CurveWindow$/.test(file) });
  return [
    ...DOCUMENTS.map((name) =>
      entry(`${name}.txt`, Buffer.from(read(`${name}.md`).toString('utf8').replace(/\b(INSTALL|README|LICENSES)\.md\b/g, '$1.txt')))),
    entry('device/Curve.amxd', buildAmxd(buildPatcher())),
    ...[...FILES, ...DIRECTORIES.flatMap(walk)].map((file) => entry(file, read(file))),
    // Only a Mac can build the window, see scripts/build-pkg.sh. Without it, Curve opens in the web browser.
    ...(existsSync(path.join(ROOT, 'dist', WINDOW)) ? walk(`dist/${WINDOW}`).map((file) => entry(file.slice('dist/'.length), read(file))) : []),
  ];
}

/** Unpacks the zip and checks that Curve starts from it. */
export async function verify(zipFile) {
  const folder = mkdtempSync(path.join(tmpdir(), 'curve-package-'));
  try {
    const unzip = spawnSync('unzip', ['-q', zipFile, '-d', folder], { encoding: 'utf8' });
    if (unzip.error || unzip.status !== 0) throw new Error(`Could not unpack the zip: ${unzip.error ?? unzip.stderr}`);
    const root = path.join(folder, FOLDER);
    if (!(statSync(path.join(root, 'Start Curve.command')).mode & 0o100)) {
      throw new Error('Start Curve.command lost its executable bit');
    }
    // A separate process, with no access to this folder's files, is the closest to a user's machine.
    const script = `
      const { startServer } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'server.mjs')).href)});
      const { readFileSync } = await import('node:fs');
      const server = await startServer({ port: 0, open: false });
      const base = 'http://127.0.0.1:' + server.port;
      const seen = new Set();
      const failed = [];
      async function check(url) {
        if (seen.has(url)) return;
        seen.add(url);
        const response = await fetch(url);
        const text = await response.text();
        if (!response.ok) { failed.push(response.status + ' ' + url); return; }
        const links = url.endsWith('.mjs') || url.endsWith('.js')
          ? [...text.matchAll(/\\b(?:from|import)\\s*\\(?\\s*['"](\\.{1,2}\\/[\\w./-]+\\.m?js)['"]/g)]
          : url.endsWith('/') ? [...text.matchAll(/(?:src|href)="([^"#:]+)"/g)] : [];
        for (const link of links) await check(new URL(link[1], response.url).href);
      }
      await check(base + '/');
      if (failed.length) throw new Error('Missing: ' + failed.join(', '));
      console.log(seen.size + ' files served');
      await server.close();
      process.exit(0);`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: folder, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: folder, APPDATA: folder, XDG_DATA_HOME: folder, XDG_CONFIG_HOME: folder },
    });
    if (run.status !== 0) throw new Error(`Curve did not start from the zip:\n${run.stdout}${run.stderr}`);
    return run.stdout.trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export async function makePackage(outFolder = path.join(ROOT, 'dist')) {
  const missing = [...FILES, ...DIRECTORIES, ...DOCUMENTS.map((d) => `${d}.md`)].filter((f) => !existsSync(path.join(ROOT, f)));
  if (missing.length) throw new Error(`Cannot make the package, missing: ${missing.join(', ')}`);
  const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  mkdirSync(outFolder, { recursive: true });
  const file = path.join(outFolder, `Curve-${version}.zip`);
  const files = collect();
  writeFileSync(file, makeZip(files));
  return { file, count: files.length, result: await verify(file) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { file, count, result } = await makePackage();
  console.log(`Wrote ${file} (${count} files). Started from an unpacked copy: ${result}.`);
}
