// The same requests to Curve's own script and to Producer Pal's real code must leave the same Set. See README.md.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { toNotation } from '../engine/notation.mjs';
import { rng } from '../engine/random.mjs';
import { positionText } from '../live/plan.mjs';
import { startCurveScript } from './python.mjs';
import { startProducerPal, whyNot } from './real.mjs';
import { liveSet } from './set.mjs';

const skip = whyNot() ?? false;
if (skip) console.log(skip);
const ROUNDS = Number(process.env.ROUNDS ?? 25);
const METERS = [{ num: 4, den: 4 }, { num: 6, den: 8 }, { num: 7, den: 8 }];
let sides;

before(async () => {
  if (skip) return;
  const [ppal, own] = [await startProducerPal({ port: 3390, live: liveSet, tick: 0.005 }), await startCurveScript({ port: 3394, live: liveSet, tick: 0.005 })];
  sides = [ppal, own];
});
after(() => {
  sides?.forEach((side) => side.close());
  setImmediate(() => process.exit());
});

async function ask(side, tool, args) {
  const ends = side.live.stepEnds;
  const reply = await fetch(`${side.url}/api/tools/${tool}?format=json&timeoutMs=20000`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-producer-pal-live-api': 'true' }, body: JSON.stringify(args),
  });
  const { result, isError } = await reply.json();
  // Producer Pal ends the undo step a moment after it has answered, also after `set-id`. The next request must wait for that.
  if (/create|update/.test(tool) || (side === sides[0] && args.operations?.some(({ type }) => type === 'set-id'))) {
    for (let wait = 0; wait < 500 && side.live.stepEnds === ends; wait += 1) await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.ok(side.live.stepEnds > ends, `${tool} did not end its undo step`);
  }
  assert.ok(reply.ok && !isError, `${tool}: ${JSON.stringify(result)}`);
  return typeof result === 'string' ? JSON.parse(result) : result;
}

/** The number that each side has for a clip or parameter. `steps` such as [['tracks', 0], ['arrangement_clips', 1]] */
async function idOf(side, steps) {
  let id = null;
  for (const [list, index] of steps) {
    const operations = [...(id ? [{ type: 'set-id', value: id }] : []), { type: 'get-child-ids', property: list }];
    const { results } = await ask(side, 'ppal-live-api', { path: 'live_set', operations });
    id = results.at(-1)[index].replace('id ', '');
  }
  return id;
}

/** Everything that a request can change on a track, without ids. Live gives new clips ids in another order. */
function picture(side, t) {
  const { live } = side;
  const track = live.state.tracks[t];
  const paramNames = new Map();
  const collect = (devices, path) => devices.forEach((device, d) => {
    device.parameters.forEach((p, i) => paramNames.set(String(p.id), `${path}/d${d}/p${i}`));
    (device.chains ?? []).forEach((chain, c) => collect(chain.devices, `${path}/d${d}/c${c}`));
  });
  collect(track.devices, '');
  paramNames.set(String(track.mixer.volume.id), 'volume');
  const events = (stored) => Object.fromEntries(Object.entries(stored).map(([id, list]) => [paramNames.get(id) ?? id, list.map((e) => [e.time, e.value, ...e.c].map((n) => Number(n.toFixed(6))))]).sort());
  const clip = ({ id, env, ...rest }) => ({ ...rest, env: events(env) });
  return JSON.parse(JSON.stringify({ lanes: events(track.lanes), clips: track.clips.map(clip), slots: track.slots.map((slot) => slot.clip && clip(slot.clip)), scenes: live.state.scenes.length }));
}

function randomPoints(random, length) {
  const count = random.int(2, 25);
  return Array.from({ length: count }, (_, i) => ({
    t: (length * i) / (count - 1), v: random.next(), ...random.pick(i ? [{ join: 'line' }, { join: 'hold' }, { join: 'bend', bend: random.pick([-0.8, -0.13, 0.4, 1]) }] : [{ join: 'line' }]),
  }));
}

/** Clips on track `t`, the same in both Sets. */
function setClips(t, spans, meter) {
  for (const { live } of sides) {
    live.setUp((state) => {
      Object.assign(state, meter);
      const track = state.tracks[t];
      track.lanes = {};
      track.clips = spans.map(([start, end], i) => live.newClip(track.midi, { name: `Part ${i}`, tag: `content ${i}`, start, end, loopEnd: end - start, endMarker: end - start }));
      track.slots.forEach((slot) => { slot.clip = null; });
    });
  }
}

async function both(request) {
  const answers = [];
  for (const side of sides) answers.push(await request(side));
  return answers;
}

test('writing into Arrangement clips, splitting, new clips and undo leave the same Set', { skip }, async () => {
  const random = rng(42);
  for (let round = 0; round < ROUNDS; round += 1) {
    const meter = random.pick(METERS);
    const t = random.pick([0, 2]);
    const spans = [[0, 8], [8, 13.5], [16, 16 + random.pick([4, 7.25, 12])]];
    setClips(t, spans, meter);
    const same = (what) => assert.deepEqual(picture(sides[1], t), picture(sides[0], t), `round ${round}: ${what}`);

    const cut = random.pick([[2], [3, 5], [1.5, 2.25, 6]]);
    const split = await both(async (side) => ask(side, 'ppal-update-clip', { id: await idOf(side, [['tracks', t], ['arrangement_clips', 0]]), arrangementSplit: cut.map((at) => positionText(at, meter)).join(', ') }));
    assert.equal(split[1].length, split[0].length);
    same('split');

    const clips = sides[0].live.state.tracks[t].clips;
    const n = random.int(0, clips.length - 1);
    const length = clips[n].end - clips[n].start;
    const targets = [[1, { min: 0, max: 1 }], [t === 0 ? 5 : 1, t === 0 ? { min: -127, max: 127 } : { min: -1, max: 1 }]].slice(t === 0 ? 0 : 1);
    const texts = targets.map(([p, range]) => [p, toNotation(randomPoints(random, length), range, meter)]);
    const answers = await both(async (side) => {
      const lines = await Promise.all(texts.map(async ([p, text]) => `${await idOf(side, [['tracks', t], ['devices', 0], ['parameters', p]])}: ${text}`));
      return ask(side, 'ppal-update-clip', { id: await idOf(side, [['tracks', t], ['arrangement_clips', n]]), envelopes: [`volume: ${texts[0][1].replace(/-\d/g, '0')}`, ...lines].slice(t === 0 ? 0 : 1).join('\n') });
    });
    assert.deepEqual(answers.map((answer) => answer.envelopes), [answers[0].envelopes, answers[0].envelopes]);
    assert.ok(answers[0].envelopes > 0, JSON.stringify(answers[0]));
    same('automation');

    if (t === 0) {
      for (const path of [`t0/s${random.int(0, 7)}`, `t0[${positionText(40, meter)}]`]) {
        await both((side) => ask(side, 'ppal-create-clip', { path, name: 'Curve', length: '2bar', timeSignature: `${meter.num}/${meter.den}`, looping: true }));
        same(`new clip at ${path}`);
      }
    }
    for (let steps = t === 0 ? 4 : 2; steps > 0; steps -= 1) {
      await both((side) => ask(side, 'ppal-manage', { action: 'undo', steps: 1 }));
      same(`undo, ${steps} steps left`);
    }
  }
});
