import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const files = ['engine', 'live', 'web', 'sim'].flatMap((folder) => readdirSync(new URL(folder, root)).filter((f) => f.endsWith('.mjs')).map((f) => `${folder}/${f}`));
const sources = new Map(files.map((file) => [file, readFileSync(new URL(file, root), 'utf8')]));

test('every function of another module is imported where it is called', () => {
  const exported = new Set([...sources.values()].flatMap((text) => [...text.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1])));
  for (const [file, text] of sources) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
    const missing = [...new Set([...code.matchAll(/(?<![\w.$])(\w+)\(/g)].map((m) => m[1]))].filter((name) => {
      if (!exported.has(name)) return false;
      // Anywhere else than in a call: an import, a definition, a parameter or a method.
      return !new RegExp(`(?<![\\w.$])${name}(?!\\w|\\()|(?:function|async) ${name}\\(|^\\s*(?:async )?${name}\\([^)]*\\) \\{`, 'm').test(code);
    });
    assert.deepEqual(missing, [], `${file} calls something that it does not import`);
  }
});
