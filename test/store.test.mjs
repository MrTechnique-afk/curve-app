import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../server.mjs';
import { createStore } from '../web/transport.mjs';

/** A real server, and pages that read and save through it as the browser does. */
async function setup(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'curve-store-'));
  const server = await startServer({ port: 0, dataDir });
  const realFetch = globalThis.fetch;
  let puts = 0;
  globalThis.fetch = (url, options) => {
    if (options?.method === 'PUT') puts += 1;
    return realFetch(new URL(url, server.url), options);
  };
  t.after(async () => {
    globalThis.fetch = realFetch;
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const openPage = async () => {
    const response = await fetch('/store');
    const page = createStore({
      initial: await response.json(), remote: true, revision: response.headers.get('etag'), damaged: response.headers.get('x-curve-damaged'),
    });
    const messages = [];
    page.whenSaved((message) => messages.push(message));
    return { page, messages, save: async (changes) => { page.set(changes); await page.flush(); } };
  };
  const file = path.join(dataDir, 'curve.json');
  return { dataDir, file, openPage, onDisk: async () => JSON.parse(await readFile(file, 'utf8')), puts: () => puts };
}

test('a page that was open first does not replace what another page saved', async (t) => {
  const { openPage, onDisk } = await setup(t);
  const [first, second] = [await openPage(), await openPage()];
  await second.save({ sessions: ['new song'] });
  await first.save({ sessions: [] });
  assert.deepEqual(await onDisk(), { sessions: ['new song'] });
  assert.match(first.messages.at(-1), /Another Curve page.*Export file/);
  await second.save({ sessions: ['new song', 'another'] });
  assert.equal(second.messages.at(-1), null);
  assert.equal((await onDisk()).sessions.length, 2);
});

test('two saves of one page at the same moment both count', async (t) => {
  const { openPage, onDisk } = await setup(t);
  const { page, messages } = await openPage();
  page.set({ n: 1 });
  const one = page.flush();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  page.set({ n: 2 });
  await Promise.all([one, page.flush(true)]);
  assert.deepEqual(messages, [null, null]);
  assert.deepEqual(await onDisk(), { n: 2 });
});

test('a save that arrives after a later save of the same page does not replace it', async (t) => {
  const { openPage, onDisk } = await setup(t);
  const { page, messages, save } = await openPage();
  const send = globalThis.fetch;
  let isFirst = true;
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'PUT' && isFirst) {
      isFirst = false;
      await new Promise((resolve) => { setTimeout(resolve, 60); });
    }
    return send(url, options);
  };
  page.set({ n: 1 });
  const one = page.flush();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  page.set({ n: 2 });
  await Promise.all([one, page.flush(true)]);
  assert.deepEqual(await onDisk(), { n: 2 });
  assert.equal(page.isSaved(), true);
  await save({ n: 3 });
  assert.deepEqual(await onDisk(), { n: 3 });
  assert.deepEqual(messages, [null, null, null]);
});

test('a page that changed nothing saves nothing', async (t) => {
  const { openPage, puts } = await setup(t);
  await (await openPage()).save({ n: 1 });
  await (await openPage()).save({ n: 1 });
  assert.equal(puts(), 1);
});

test('many saved sessions still fit', async (t) => {
  const { openPage, onDisk } = await setup(t);
  const { messages, save } = await openPage();
  await save({ sessions: ['x'.repeat(8 * 1024 * 1024)] });
  assert.deepEqual(messages, [null]);
  assert.equal((await onDisk()).sessions[0].length, 8 * 1024 * 1024);
});

test('a damaged file is kept, and the page says so until it is reloaded', async (t) => {
  for (const content of ['{"half":', 'null', '[]']) {
    const { dataDir, file, openPage } = await setup(t);
    await writeFile(file, content);
    const { messages, save } = await openPage();
    await save({ n: 1 });
    const [kept] = (await readdir(dataDir)).filter((name) => name.startsWith('curve-damaged-'));
    assert.equal(await readFile(path.join(dataDir, kept), 'utf8'), content);
    assert.equal(messages.length, 2);
    for (const message of messages) assert.ok(message.includes(kept));
  }
});

test('a file from a newer Curve is not saved over', async (t) => {
  const { file, openPage, onDisk } = await setup(t);
  await writeFile(file, JSON.stringify({ version: 2, sessions: ['made later'] }));
  const { save, messages } = await openPage();
  await save({ version: 1, sessions: [] });
  assert.deepEqual(await onDisk(), { version: 2, sessions: ['made later'] });
  assert.match(messages.at(-1), /newer version/);
});

test('saving goes on after the answer to a save was lost', async (t) => {
  const { openPage, onDisk } = await setup(t);
  const { page, save, messages } = await openPage();
  await save({ n: 1 });
  const through = globalThis.fetch;
  globalThis.fetch = async (...args) => { await through(...args); throw new TypeError('connection lost'); };
  await save({ n: 2 });
  assert.match(messages.at(-1), /tries again/);
  globalThis.fetch = through;
  await page.flush();
  assert.equal(messages.at(-1), null);
  await save({ n: 3 });
  assert.deepEqual([messages.at(-1), await onDisk()], [null, { n: 3 }]);
});

test('the sessions from before the first save by this version are kept as a copy, once', async (t) => {
  const { dataDir, openPage, onDisk } = await setup(t);
  await writeFile(path.join(dataDir, 'curve.json'), '{"version":1,"name":"old"}');
  const page = await openPage();
  for (const n of [1, 2]) await page.save({ sessions: [n] });
  const names = await readdir(path.join(dataDir, 'backups'));
  assert.equal(names.length, 1);
  assert.match(names[0], /^before \d+\.\d+\.\d+\.json$/);
  assert.equal(await readFile(path.join(dataDir, 'backups', names[0]), 'utf8'), '{"version":1,"name":"old"}');
  assert.deepEqual((await onDisk()).sessions, [2]);
});
