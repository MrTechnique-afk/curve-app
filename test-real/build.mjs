// Bundles the two programs that Producer Pal ships inside its Max device, from its own source
// and with its own build settings. Nothing is written into the clone.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The chat page is not needed here, and building it would write into the clone. */
const withoutChatPage = {
  name: 'no-chat-page',
  resolveId: (id) => (id === 'virtual:chat-ui-html' ? id : undefined),
  load: (id) => (id === 'virtual:chat-ui-html' ? 'export default "";' : undefined),
};

/**
 * @param {string} clone the Producer Pal repository
 * @param {string} out an empty folder
 * @returns {Promise<{adapter:string, server:string}>} the paths of the bundles
 */
export async function buildProducerPal(clone, out) {
  process.env.BUILD_SHA ??= execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: clone, encoding: 'utf8' }).trim();
  const load = (file) => import(pathToFileURL(path.join(clone, file)).href);
  const { rolldown } = await load('node_modules/rolldown/dist/index.mjs');
  const { default: configs } = await load('config/rolldown.config.mjs');
  const build = async (name) => {
    const config = configs.find((entry) => entry.output.file?.endsWith(name));
    const { output, plugins, ...input } = config;
    const file = path.join(out, name);
    const bundle = await rolldown({
      ...input, logLevel: 'silent', cwd: clone,
      plugins: [withoutChatPage, ...plugins.filter((plugin) => plugin.name !== 'inline-chat-ui')],
    });
    await bundle.write({ ...output, file });
    await bundle.close();
    return file;
  };
  // The server imports `max-api`, which exists only inside Max. live.mjs provides the object.
  const maxApi = path.join(out, 'node_modules', 'max-api');
  mkdirSync(maxApi, { recursive: true });
  writeFileSync(path.join(maxApi, 'package.json'), '{"name":"max-api","type":"module","main":"index.mjs"}');
  writeFileSync(path.join(maxApi, 'index.mjs'), 'export default globalThis.curveTestMax;\n');
  return { adapter: await build('live-api-adapter.js'), server: await build('mcp-server.mjs') };
}
