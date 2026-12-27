/**
 * Puts the version in package.json into updates/, from where every installed Curve takes it as soon as it is merged into
 * the main branch. Run: node scripts/make-update.mjs
 *
 * Only a Mac can build Curve's window (scripts/build-window.sh). Without one in dist/window, the window of the update
 * before is used, as long as its source has not changed.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip } from '../install/unzip.mjs';
import { makePackage } from './package.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const at = (...parts) => path.join(ROOT, ...parts);
const hash = (...parts) => createHash('sha256').update(readFileSync(at(...parts))).digest('hex');
const WINDOW_SOURCES = ['install/mac/window.m', 'scripts/build-window.sh'];

const { version } = JSON.parse(readFileSync(at('package.json'), 'utf8'));
const notes = new RegExp(`^## ${version.replaceAll('.', '\\.')}\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(readFileSync(at('CHANGELOG.md'), 'utf8'))?.[1].trim();
if (!notes) throw new Error(`CHANGELOG.md says nothing about ${version}`);
const before = existsSync(at('updates/latest.json')) ? JSON.parse(readFileSync(at('updates/latest.json'), 'utf8')) : null;
const windowSource = WINDOW_SOURCES.map((file) => hash(file)).join(' ');

if (!existsSync(at('dist/window'))) {
  if (before?.windowSource !== windowSource) throw new Error('The window has to be built on a Mac first: scripts/build-window.sh dist/window');
  for (const { name, data, executable } of readZip(readFileSync(at('updates/Curve.zip')))) {
    if (!name.startsWith('Curve/window/')) continue;
    const file = at('dist', name.slice('Curve/'.length));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data, { mode: executable ? 0o755 : 0o644 });
  }
}

const { file } = await makePackage();
mkdirSync(at('updates'), { recursive: true });
copyFileSync(file, at('updates/Curve.zip'));
writeFileSync(at('updates/latest.json'), `${JSON.stringify({ version, sha256: hash('updates/Curve.zip'), windowSource, notes }, null, 2)}\n`);
console.log(`updates/ has Curve ${version}. Installed copies offer it once it is on the main branch.`);
