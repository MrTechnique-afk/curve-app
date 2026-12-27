// Stands in for GitHub's API: one private repository with releases, read with a key.
// Run on its own: node scripts/fake-github.mjs <port> <Curve-x.y.z.zip>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const KEY = 'github_pat_0123456789ABCDEFGHIJ';

export async function startFakeGithub({ port = 0 } = {}) {
  const state = { release: null, update: null, isPrivate: true, expires: '2027-12-01 09:00:00 UTC', seen: [], change: (zip) => zip };
  // GitHub sends downloads on to another host, which must not see the key.
  const files = http.createServer((request, response) => {
    state.seen.push({ host: 'files', authorization: request.headers.authorization });
    response.end(state.change(state.zip));
  });
  await new Promise((resolve) => { files.listen(0, '127.0.0.1', resolve); });
  const server = http.createServer((request, response) => {
    const { authorization } = request.headers;
    state.seen.push({ host: 'api', url: request.url, authorization });
    const say = (status, body, headers = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...headers }); response.end(JSON.stringify(body)); };
    if (authorization && authorization !== `Bearer ${KEY}`) return say(401, { message: 'Bad credentials' });
    const expiry = authorization ? { 'github-authentication-token-expiration': state.expires } : {};
    const file = /\/contents\/updates\/(latest\.json|Curve\.zip)\?ref=main$/.exec(request.url)?.[1];
    if ((state.isPrivate && !authorization) || !(file ? state.update : state.release)) return say(404, { message: 'Not Found' });
    if (file) {
      if (request.headers.accept !== 'application/vnd.github.raw+json') return say(200, { name: file });
      if (file === 'latest.json') return say(200, state.update.about, expiry);
      return response.end(state.change(state.update.zip));
    }
    if (request.url.endsWith('/releases/latest')) return say(200, state.release, expiry);
    if (request.headers.accept !== 'application/octet-stream') return say(200, {});
    response.writeHead(302, { location: `http://127.0.0.1:${files.address().port}/file` });
    return response.end();
  });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  state.publish = (version, zip, more = {}) => {
    state.zip = zip;
    state.release = {
      tag_name: `v${version}`, body: '- Something new', html_url: `https://github.com/x/y/releases/tag/v${version}`,
      assets: zip ? [{ name: `Curve-${version}.zip`, url: `${url}/assets/1`, digest: `sha256:${createHash('sha256').update(zip).digest('hex')}` }] : [], ...more,
    };
  };
  /** An update that was merged into the main branch, see scripts/make-update.mjs. */
  state.merge = (version, zip) => {
    state.update = { zip, about: { version, sha256: createHash('sha256').update(zip).digest('hex'), notes: '- Something new' } };
  };
  const close = () => Promise.all([server, files].map((each) => new Promise((resolve) => { each.close(resolve); each.closeAllConnections(); })));
  return Object.assign(state, { url, close });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [port, file] = process.argv.slice(2);
  const github = await startFakeGithub({ port: Number(port) });
  github.publish(/Curve-(.+)\.zip$/.exec(path.basename(file))[1], readFileSync(file));
  console.log(github.url);
}
