import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { startServer } from '../server.mjs';

let live;
let server;
let dataDir;
let seen = [];
let reply = { status: 200, body: { result: 1, isError: false } };

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'curve-test-'));
  live = http.createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    seen.push({ url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(parts)) });
    response.writeHead(reply.status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(reply.body));
  });
  await new Promise((resolve) => { live.listen(0, '127.0.0.1', resolve); });
  server = await startServer({ port: 0, dataDir, liveUrl: `http://127.0.0.1:${live.address().port}` });
});

after(async () => {
  await server.close();
  live.closeAllConnections();
  await new Promise((resolve) => { live.close(resolve); });
  await rm(dataDir, { recursive: true, force: true });
});

/** Sends the path as it is, which fetch does not. */
function send(method, url, { headers = {}, body, port = server.port } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers } }, (response) => {
      const parts = [];
      response.on('data', (part) => parts.push(part));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(parts).toString() }));
    });
    request.on('error', reject);
    request.end(body);
  });
}
const post = (tool, args, more = {}) => send('POST', `/live/${tool}`, { body: JSON.stringify(args), ...more });

test('serves the module folders and refuses everything else', async () => {
  const file = await send('GET', '/live/plan.mjs');
  assert.equal(file.status, 200);
  assert.match(file.headers['content-type'], /javascript/);
  assert.match(file.headers['content-security-policy'], /default-src 'self'/);
  for (const url of [
    '/../package.json', '/live/../package.json', '/live/%2e%2e/package.json', '/live/..%2fpackage.json', '/live/..%5cpackage.json',
    '/package.json', '/server.mjs', '/test/server.test.mjs', '/live/', '/live', '//etc/passwd', '/live/plan.mjs%00', '/.git/config', '/device/launch.mjs',
  ]) assert.equal((await send('GET', url)).status, 404, url);
  assert.equal((await send('GET', '/%zz')).status, 400);
  assert.equal((await send('DELETE', '/live/plan.mjs')).status, 405);
});

test('only this computer\'s own page is answered', async () => {
  const own = `http://127.0.0.1:${server.port}`;
  const status = async (headers) => (await post('ppal-connect', { versionCheck: true }, { headers })).status;
  assert.equal(await status({}), 200);
  assert.equal(await status({ origin: own }), 200);
  assert.equal(await status({ host: `localhost:${server.port}`, origin: `http://localhost:${server.port}` }), 200);
  seen = [];
  for (const headers of [
    { host: 'evil.example' }, { host: `evil.example:${server.port}` }, { host: '127.0.0.1:1' }, { origin: 'https://evil.example' }, { origin: 'null' },
    { origin: 'http://127.0.0.1:3000' }, { origin: `${own}.evil.example` }, { 'sec-fetch-site': 'cross-site' },
  ]) assert.equal(await status(headers), 403, JSON.stringify(headers));
  assert.equal((await send('GET', '/store', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal(seen.length, 0);
});

test('passes allowed calls to Live, without the headers that a web page has', async () => {
  seen = [];
  reply = { status: 200, body: { result: { undone: 1 }, isError: false, warnings: ['w'] } };
  const answer = await post('ppal-manage?timeoutMs=99999', { action: 'undo', steps: 1 });
  assert.deepEqual(JSON.parse(answer.text), reply.body);
  assert.equal(seen[0].url, '/api/tools/ppal-manage?timeoutMs=55000');
  for (const name of ['origin', 'sec-fetch-site']) assert.equal(seen[0].headers[name], undefined);
  assert.deepEqual(seen[0].body, { action: 'undo', steps: 1 });
});

test('refuses other tools, other arguments and wrong bodies', async () => {
  seen = [];
  assert.equal((await post('ppal-delete', { id: '1' })).status, 403);
  assert.equal((await post('ppal-live-api', { path: 'live_set', operations: [{ type: 'call', method: 'undo' }] })).status, 403);
  assert.equal((await post('ppal-connect', {}, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await send('POST', '/live/ppal-connect', { body: '{' })).status, 400);
  assert.equal(seen.length, 0);
});

test('passes on error answers, and says when Live is not there', async () => {
  reply = { status: 504, body: { error: 'x', errorCode: 'timeout' } };
  const timeout = await post('ppal-connect', { versionCheck: true });
  assert.deepEqual([timeout.status, JSON.parse(timeout.text).errorCode], [504, 'timeout']);
  reply = { status: 200, body: { result: 1, isError: false } };

  const nobody = http.createServer();
  await new Promise((resolve) => { nobody.listen(0, '127.0.0.1', resolve); });
  const { port } = nobody.address();
  await new Promise((resolve) => { nobody.close(resolve); });
  const alone = await startServer({ port: 0, dataDir, liveUrl: `http://127.0.0.1:${port}` });
  after(() => alone.close());
  const offline = await post('ppal-connect', { versionCheck: true }, { port: alone.port });
  assert.equal(offline.status, 502);
  assert.equal(JSON.parse(offline.text).errorCode, 'offline');
});

test('the store keeps what was saved', async () => {
  assert.deepEqual(JSON.parse((await send('GET', '/store')).text), {});
  const saves = [1, 2, 3].map((n) => send('PUT', '/store', { body: JSON.stringify({ sessions: [n] }) }));
  assert.ok((await Promise.all(saves)).every((answer) => answer.status === 200));
  assert.equal(JSON.parse((await send('GET', '/store')).text).sessions.length, 1);
  assert.deepEqual(await readdir(dataDir), ['curve.json']);
  assert.equal((await send('PUT', '/store', { body: '[]' })).status, 400);
  assert.equal((await send('POST', '/store', { body: '{}' })).status, 405);
});

test('a request that is too large is refused', async () => {
  const body = JSON.stringify({ text: 'x'.repeat(64 * 1024 * 1024) });
  const answer = await send('PUT', '/store', { body }).catch((error) => error);
  assert.ok(answer.status === 413 || ['ECONNRESET', 'EPIPE'].includes(answer.code));
  assert.ok((await readFile(path.join(dataDir, 'curve.json'))).length < 1000);
});

test('a damaged store is kept under another name', async () => {
  await writeFile(path.join(dataDir, 'curve.json'), '{"half":');
  assert.deepEqual(JSON.parse((await send('GET', '/store')).text), {});
  const names = await readdir(dataDir);
  assert.equal(names.length, 1);
  assert.match(names[0], /^curve-damaged-/);
});

test('uses the next port when one is taken', async () => {
  const first = await startServer({ dataDir });
  const second = await startServer({ dataDir });
  assert.ok(first.port >= 3360 && second.port > first.port && second.port < 3370);
  assert.equal(first.url, `http://127.0.0.1:${first.port}/`);
  await Promise.all([first.close(), second.close()]);
  await assert.rejects(startServer({ port: server.port, dataDir }), /in use/);
});
