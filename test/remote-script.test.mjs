// How Curve's server finds its control surface in Live. What the control surface does is checked in test-real.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import test from 'node:test';
import { SCRIPT_VERSION } from '../live/api.mjs';
import { createScriptClient } from '../remote-script.mjs';

async function serve(t, answer) {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.url);
    response.setHeader('connection', 'close'); // as the control surface does
    request.resume();
    answer(request, response);
  });
  const close = () => { server.closeAllConnections(); return new Promise((resolve) => { server.close(resolve); }); };
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(close);
  return { port: server.address().port, seen, close };
}
const asScript = (name) => ({ url }, response) => response.end(JSON.stringify(url === '/ping' ? { curve: true } : { result: name }));

test('Curve and its control surface agree about the version', async () => {
  const text = await readFile(new URL('../remote-script/Curve/version.py', import.meta.url), 'utf8');
  assert.equal(Number(/^VERSION = (\d+)$/m.exec(text)[1]), SCRIPT_VERSION);
});

test('the control surface is found by its own answer, and other programs get no request', async (t) => {
  const other = await serve(t, (_, response) => response.end('{"ok":true}'));
  const odd = await serve(t, (_, response) => { response.statusCode = 404; response.end('no'); });
  const script = await serve(t, asScript('first'));
  const second = await serve(t, asScript('second'));
  const { ask } = createScriptClient({ ports: [other, odd, script, second].map(({ port }) => port) });
  assert.deepEqual(await ask('ppal-connect', {}, 1000), { status: 200, body: { result: 'first' } });
  assert.deepEqual(await ask('ppal-connect', {}, 1000), { status: 200, body: { result: 'first' } });
  assert.deepEqual([other.seen, odd.seen], [['/ping'], ['/ping']]);
  assert.deepEqual(script.seen, ['/ping', '/api/tools/ppal-connect?timeoutMs=1000', '/api/tools/ppal-connect?timeoutMs=1000']);

  // Live was closed. The request fails once, and the next one looks again.
  await script.close();
  await assert.rejects(ask('ppal-connect', {}, 1000), { errorCode: 'offline' });
  assert.equal((await ask('ppal-connect', {}, 1000)).body.result, 'second');
});

test('without a usable answer the error says what happened', async (t) => {
  const other = await serve(t, (_, response) => response.end('{}'));
  await assert.rejects(createScriptClient({ ports: [other.port] }).ask('ppal-connect', {}, 1000), { errorCode: 'offline' });
  const broken = await serve(t, ({ url }, response) => (url === '/ping' ? response.end('{"curve":true}') : response.destroy()));
  await assert.rejects(createScriptClient({ ports: [broken.port] }).ask('ppal-update-clip', {}, 1000), { errorCode: 'connection' });
  const garbled = await serve(t, ({ url }, response) => response.end(url === '/ping' ? '{"curve":true}' : '<html>'));
  await assert.rejects(createScriptClient({ ports: [garbled.port] }).ask('ppal-update-clip', {}, 1000), { errorCode: 'server' });
});
