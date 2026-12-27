/**
 * Makes dist/curve-demo.html: the Curve page with the simulated Live, in one file that loads
 * nothing else. Run: node scripts/build-demo.mjs
 * esbuild is needed only here. CURVE_ESBUILD can point to its package folder.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = path.join(ROOT, 'web');
export const ESBUILD = process.env.CURVE_ESBUILD ?? path.join(homedir(), 'vend/node_modules/esbuild');

// Runs before the page's own code. In a sandboxed frame, reading window.localStorage throws,
// so it is replaced with one that lasts until the page is closed.
const PREPARE = `
globalThis.CURVE_DEMO = true;
for (const name of ['localStorage', 'sessionStorage']) {
  try { window[name].getItem('curve'); } catch {
    const items = new Map();
    Object.defineProperty(window, name, { configurable: true, value: {
      getItem: (key) => items.has(String(key)) ? items.get(String(key)) : null,
      setItem: (key, value) => { items.set(String(key), String(value)); },
      removeItem: (key) => { items.delete(String(key)); },
      clear: () => items.clear(),
      key: (index) => [...items.keys()][index] ?? null,
      get length() { return items.size; },
    } });
  }
}`;

// Blocks every request, so the page cannot depend on one.
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

const LOADERS = { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' };

/** @returns {Promise<string>} the whole page */
export async function buildDemo() {
  if (!existsSync(ESBUILD)) throw new Error(`esbuild was not found at ${ESBUILD}. Set CURVE_ESBUILD to its package folder.`);
  const esbuild = createRequire(import.meta.url)(ESBUILD);
  let html = readFileSync(path.join(WEB, 'index.html'), 'utf8');

  const bundle = async (file) => {
    const result = await esbuild.build({
      entryPoints: [file], bundle: true, write: false, minify: true, charset: 'utf8',
      format: 'iife', target: 'es2022', loader: LOADERS, logLevel: 'silent',
    });
    return result.outputFiles[0].text.trim();
  };
  // Server addresses such as /web/app.mjs start at the Curve folder; others start at web/.
  const locate = (address) => {
    const clean = address.replace(/[?#].*$/, '');
    const options = clean.startsWith('/') ? [path.join(ROOT, clean), path.join(WEB, clean)] : [path.join(WEB, clean)];
    const file = options.find(existsSync);
    if (!file) throw new Error(`index.html refers to ${address}, which does not exist`);
    return file;
  };

  const scripts = [];
  for (const [tag, attributes, inline] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const source = attributes.match(/\bsrc="([^"]+)"/)?.[1];
    if (!source && inline.trim()) throw new Error('index.html contains an inline script, which build-demo does not handle');
    if (source) scripts.push(await bundle(locate(source)));
    html = html.replace(tag, '');
  }
  for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
    const source = tag.match(/\bhref="([^"]+)"/)?.[1];
    const style = /rel="stylesheet"/.test(tag) && source
      ? `<style>${(await bundle(locate(source))).replaceAll('</style', '<\\/style')}</style>` : '';
    html = html.replace(tag, () => style);
  }
  const code = [PREPARE, ...scripts].join('\n').replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
  html = html.replace(/<head>/, () => `<head>\n<meta http-equiv="Content-Security-Policy" content="${POLICY}">`);
  html = html.replace(/<\/body>/, () => `<script>${code}</script>\n</body>`);
  if (!html.includes(PREPARE.trim().slice(0, 30))) throw new Error('index.html has no </body>');

  const outside = html.replace(/<script>[\s\S]*<\/script>/, '').match(/(?:src|href)="(?!#|data:)[^"]*"|url\((?!["']?(?:data:|#))[^)]*\)/);
  if (outside) throw new Error(`The page still refers to another file: ${outside[0]}`);
  return html;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = path.join(ROOT, 'dist/curve-demo.html');
  const html = await buildDemo();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, html);
  console.log(`Wrote ${file} (${Math.round(Buffer.byteLength(html) / 1024)} KB)`);
}
