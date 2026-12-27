// Curve's lanes, written by Curve's own script and read back. See README.md.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { validate, valueAt } from '../engine/curve.mjs';
import { METHODS, SHAPES } from '../engine/generators.mjs';
import { makeLane, setPoints } from '../engine/lanes.mjs';
import { addTarget, newSession } from '../engine/session.mjs';
import { rng } from '../engine/random.mjs';
import { createHttpCall, createLink } from '../live/link.mjs';
import { startServer } from '../server.mjs';
import { compareLine, comparePoints, newWorst } from './compare.mjs';
import { startCurveScript, whyNoPython } from './python.mjs';
import { liveSet } from './set.mjs';

const skip = whyNoPython();
if (skip) console.log(skip);
const ROUNDS = Number(process.env.ROUNDS ?? 10);
/** Another number gives other sessions, on another port, so that several can run at the same time. */
const SEED = Number(process.env.SEED ?? 0);
const METERS = [{ num: 4, den: 4 }, { num: 6, den: 8 }, { num: 7, den: 8 }, { num: 3, den: 4 }, { num: 5, den: 16 }];
const GRID = [4, 2, 1, 0.5, 0.25, 4 / 3, 2 / 3, 1 / 3, 1 / 6];
let script;
let curve;
let link;
let targets;
let scene = 0;
let tooLong = 0;
const worst = newWorst();

before(async () => {
  if (skip) return;
  script = await startCurveScript({ port: 3391 + SEED * 10, live: liveSet, tick: 0.001 });
  curve = await startServer({ port: 0, liveUrl: script.url, dataDir: '/nonexistent' });
  link = createLink(createHttpCall({ baseUrl: `${curve.url}live` }));
  targets = Object.fromEntries(await Promise.all(['t0', 't1', 't2'].map(async (path) => [path, await link.targets(path)])));
});
after(async () => {
  if (skip) return;
  console.log('Largest differences (time in beats, the rest as a fraction of the range):', worst, `Sessions not written, because a lane was too long: ${tooLong}`);
  await curve.close();
  script.close();
  setImmediate(() => process.exit());
});

const trackAt = (path) => script.live.state.tracks[Number(path.slice(1))];
const idIn = (target) => String(script.live.paramAt(target.key).id);
const eventsInSlot = (target, at) => trackAt(target.trackPath).slots[at].clip.env[idIn(target)];
const laneInTrack = (target) => trackAt(target.trackPath).lanes[idIn(target)];

function randomRecipe(random, method) {
  const [a, b] = [random.next(), random.next()];
  return {
    method, seed: random.int(0, 999999), lo: Math.min(a, b) * 0.6, hi: Math.max(a, b, 0.7), density: random.next(), smooth: random.next(),
    grid: random.pick(GRID), swing: random.next() < 0.5 ? 0 : random.next(), chance: random.next(), bias: random.next() * 2 - 1,
    repeatBeats: random.pick([0, 0, 4, 8]), shape: random.pick(SHAPES).id, cycles: random.pick([1, 2, 3, 5, 8, 0.5]), phase: random.next(), bendAmount: random.next() * 2 - 1,
    jitter: random.next() < 0.5 ? 0 : random.next(),
  };
}

/** Points nobody would get from a generator: any time, any bend, ramps that end in a jump. */
function randomPoints(random, length, count) {
  const times = [...new Set(Array.from({ length: count }, () => Math.round(random.next() * length * 480) / 480))]
    .filter((t) => t > 0 && t < length).sort((a, b) => a - b);
  const points = [{ t: 0, v: random.next(), join: 'line' }];
  const add = (t) => {
    const join = random.pick(['line', 'hold', 'bend', 'bend']);
    const v = random.pick([0, 1, random.next(), random.next()]);
    points.push(join === 'bend' ? { t, v, join, bend: random.pick([-1, 1, 0.01, random.next() * 1.98 - 0.99 || 0.5]) } : { t, v, join });
    if (join !== 'hold' && random.next() < 0.3) points.push({ t, v: random.next(), join: 'hold' });
  };
  times.forEach(add);
  add(length);
  return points;
}

function buildSession(random, { length, meter, destination, pick, method }) {
  let session = newSession({ lengthBeats: length, meter, destination });
  for (const target of pick) {
    session = addTarget(session, target, randomRecipe(random, method));
  }
  if (method === 'drawn') {
    session = { ...session, lanes: session.lanes.map((lane) => (lane.target.quantized ? lane : setPoints(lane, randomPoints(random, length, random.int(1, 60))))) };
  }
  session.lanes.forEach((lane) => assert.deepEqual(validate(lane.points, length), [], `${method} made a lane that is not valid`));
  return session;
}

const explain = (report) => JSON.stringify(report.writes.filter((entry) => !entry.ok).slice(0, 3)) + JSON.stringify(report.warnings);

for (const { id: method } of METHODS) {
  test(`session clips: ${method}`, { skip }, async () => {
    const random = rng(SEED * 10000 + 1000 + method.length * 7 + method.charCodeAt(0));
    for (let round = 0; round < ROUNDS; round += 1) {
      scene += 1;
      const meter = random.pick(METERS);
      const bar = (meter.num * 4) / meter.den;
      const length = bar * random.pick([1, 2, 4, 8, 16]);
      const path = random.pick(['t0', 't1']);
      const pick = targets[path].filter(() => random.next() < 0.4).slice(0, 8);
      if (!pick.length) pick.push(targets[path][0]);
      const session = buildSession(random, { length, meter, destination: { kind: 'session', scene }, pick, method });
      const plan = await link.plan(session);
      if (plan.blocked.length) {
        // Long, busy lanes may be too large for one clip. Curve says so before it writes.
        plan.blocked.forEach(({ reason }) => assert.match(reason, /fit in one clip/));
        tooLong += 1;
        // The next round uses this scene: Curve adds one new scene at a time.
        scene -= 1;
        continue;
      }
      const report = await link.write(plan);
      assert.ok(report.ok, `round ${round}: ${explain(report)}`);
      const clip = trackAt(path).slots[scene].clip;
      assert.deepEqual([clip.name, clip.loopStart, clip.loopEnd, clip.endMarker, clip.num, clip.den, clip.looping], ['Curve', 0, length, length, meter.num, meter.den, 1]);
      for (const lane of session.lanes) {
        const events = eventsInSlot(lane.target, scene);
        assert.deepEqual(comparePoints(lane, events, 0, worst), [], `round ${round}, ${lane.target.paramName}`);
        const { off, place } = compareLine(lane, events, { from: 0, to: length, at: 0 }, worst);
        assert.ok(off < 0.006, `round ${round}, ${lane.target.paramName}: the line is off by ${off} at ${place}`);
      }
    }
  });
}

test('every target of every track is accepted at its lowest and highest value', { skip }, async () => {
  scene += 1;
  for (const path of ['t0', 't1']) {
    let session = newSession({ lengthBeats: 4, destination: { kind: 'session', scene } });
    for (const target of targets[path]) session = addTarget(session, target);
    const ends = [{ t: 0, v: 0, join: 'line' }, { t: 2, v: 1, join: 'line' }, { t: 4, v: 0, join: 'line' }];
    session = { ...session, lanes: session.lanes.map((lane) => ({ ...lane, points: lane.target.quantized ? ends.map((p, i) => (i ? { ...p, join: 'hold' } : p)) : ends })) };
    const report = await link.write(await link.plan(session));
    assert.ok(report.ok, explain(report));
    session.lanes.forEach(({ target }) => {
      const values = eventsInSlot(target, scene).map((e) => e.value);
      assert.equal(Math.min(...values), target.min, target.paramName);
      assert.equal(Math.max(...values), target.max, target.paramName);
    });
    scene += 1;
  }
});

/** The lane in the arrangement over the range, and nothing changed outside it. */
function checkArrangement(session, before, spans) {
  const { startBeat } = session.destination;
  for (const lane of session.lanes) {
    const events = laneInTrack(lane.target);
    assert.ok(events, `${lane.target.paramName} has no lane`);
    for (const [from, to] of spans) {
      const { off, place } = compareLine(lane, events, { from: from - startBeat, to: to - startBeat, at: from }, worst);
      assert.ok(off < 0.008, `${lane.target.paramName} from ${from} to ${to}: the line is off by ${off} at ${place}, where Curve has ${near(lane.points, place, 't')} and Live has ${near(events, place + startBeat, 'time')}`);
    }
    const old = before(lane.target);
    const covered = (t) => spans.some(([from, to]) => t >= from - 1e-6 && t <= to + 1e-6);
    for (let t = 0; t < 200; t += 0.37) if (!covered(t)) assert.ok(Math.abs(readLane(events, t) - old(t)) < 1e-6 * (lane.target.max - lane.target.min), `${lane.target.paramName} changed at ${t}`);
  }
}
const near = (list, at, key) => JSON.stringify(list.filter((p) => Math.abs(p[key] - at) < 0.1).slice(0, 6));
const readLane = (events, t) => valueAt(asPoints(events), t);
const asPoints = (events) => events.map((e, i) => ({ t: e.time, v: e.value, join: i && events[i - 1].time === e.time ? 'hold' : 'line' }));

/** Puts clips on a track, each with a mark that shows if its content survives. */
function setClips(path, spans, { meter, clipMeter = meter } = {}) {
  script.live.setUp((state) => {
    if (meter) Object.assign(state, meter);
    const track = trackAt(path);
    track.lanes = {};
    track.clips = spans.map(([start, end], i) => script.live.newClip(track.midi, {
      name: `Part ${i}`, tag: `content ${i}`, start, end, loopEnd: end - start, endMarker: end - start, warping: i % 2, ...(clipMeter ?? {}),
    }));
  });
}

test('arrangement: whole clips, gaps, clips that must be split, two passes over the same place', { skip }, async () => {
  const random = rng(SEED * 10000 + 77);
  for (let round = 0; round < ROUNDS; round += 1) {
    const meter = random.pick(METERS);
    const bar = (meter.num * 4) / meter.den;
    const path = random.pick(['t0', 't1', 't2']);
    const audio = path === 't2';
    // Clips with or without gaps, from an odd position, some of them on triplets.
    const spans = [];
    let at = random.pick([0, bar, bar / 3, 2.7183]);
    while (at < 40) {
      const end = at + random.pick([bar, 2 * bar, 4 / 3, 5.5, 7.1234567]);
      if (random.next() < 0.75) spans.push([at, end]);
      at = end;
    }
    if (!spans.length) spans.push([0, 8]);
    setClips(path, spans, { meter, clipMeter: random.next() < 0.3 ? random.pick(METERS) : meter });
    const startBeat = random.pick([spans[0][0], bar, 2 * bar, 0]);
    const length = bar * random.pick([2, 4, 6]);
    const pick = targets[path].filter(() => random.next() < 0.3).slice(0, 4);
    if (!pick.length) pick.push(targets[path][0]);
    const method = random.pick(METHODS).id;
    let old = (target) => () => script.live.python({ object: idIn(target), kind: 'DeviceParameter', name: 'value' }).value;
    for (let pass = 0; pass < 2; pass += 1) {
      const session = buildSession(random, { length, meter, destination: { kind: 'arrangement', startBeat }, pick, method });
      const plan = await link.plan(session);
      if (plan.blocked.length) {
        assert.ok(audio, JSON.stringify(plan.blocked));
        break;
      }
      const report = await link.write(plan, { confirm: true });
      assert.ok(report.ok, `round ${round}: ${explain(report)}`);
      const to = startBeat + length;
      const covered = audio ? spans.map(([a, b]) => [Math.max(a, startBeat), Math.min(b, to)]).filter(([a, b]) => b - a > 0.01)
        : [[startBeat, to]];
      try {
        checkArrangement(session, old, covered);
      } catch (error) {
        error.stack += `\nround ${round}, pass ${pass}, ${path}, ${JSON.stringify({ meter, startBeat, length, spans, clips: trackAt(path).clips.map((c) => [c.name, c.start, c.end, c.num, c.den]), steps: plan.steps.map((s) => [s.label, s.args.path, s.args.length ?? s.args.arrangementSplit ?? s.args.envelopes.slice(0, 200)]) })}`;
        throw error;
      }
      const kept = structuredClone(Object.fromEntries(pick.map((target) => [target.key, asPoints(laneInTrack(target))])));
      old = (target) => (t) => valueAt(kept[target.key], t);
      // The user's own clips are all there, with their content, and cover what they covered.
      for (const [i, [start, end]] of spans.entries()) {
        const parts = trackAt(path).clips.filter((clip) => clip.tag === `content ${i}`);
        assert.ok(Math.abs(Math.min(...parts.map((clip) => clip.start)) - start) < 1e-6);
        assert.ok(Math.abs(Math.max(...parts.map((clip) => clip.end)) - end) < 1e-6);
        assert.ok(Math.abs(parts.reduce((sum, clip) => sum + clip.end - clip.start, 0) - (end - start)) < 1e-6, 'a part of a clip is missing');
      }
      assert.ok(trackAt(path).clips.every((clip) => clip.end <= Math.max(to, ...spans.map((span) => span[1])) + 1e-6), 'a parked copy was left behind');
      assert.ok(trackAt(path).slots.every((slot, n) => !slot.clip || slot.clip.name === 'Curve' || n < 0), 'a scratch clip was left behind');
    }
  }
});

test('long lanes: as many points as Curve allows for each parameter', { skip }, async () => {
  const random = rng(5);
  const line = (points, target) => ({ ...makeLane(target, newSession({ lengthBeats: 256 })), points });
  for (const [count, kind] of [[1000, 'line'], [1000, 'hold'], [330, 'bend'], [280, 'bend'], [260, 'bend'], [240, 'bend'], [600, 'odd'], [500, 'odd'], [450, 'odd']]) {
    for (const target of [targets.t0.find((t) => t.paramName === 'Wide Range'), targets.t0.find((t) => t.paramName === 'Odd Range'), targets.t0[0]]) {
      const points = Array.from({ length: count }, (_, i) => {
        const t = (256 * i) / (count - 1);
        const v = random.next();
        if (i === 0) return { t: 0, v, join: 'line' };
        return kind === 'bend' ? { t, v, join: 'bend', bend: random.next() * 0.9 + 0.05 } : { t, v, join: kind === 'hold' ? 'hold' : 'line' };
      });
      const session = { ...newSession({ lengthBeats: 256, destination: { kind: 'session', scene } }), lanes: [line(points, target)] };
      const plan = await link.plan(session);
      if (plan.blocked.length) {
        assert.match(plan.blocked[0].reason, /about \d+ fit/);
        continue;
      }
      const report = await link.write(plan);
      assert.ok(report.ok, `${count} ${kind} ${target.paramName}: ${explain(report)}`);
      assert.deepEqual(comparePoints(session.lanes[0], eventsInSlot(target, scene), 0, worst), []);
      scene += 1;
    }
  }
});

test('a clip whose loop does not start at 1.1.1, and one shorter than the curve', { skip }, async () => {
  const random = rng(9);
  const meter = { num: 4, den: 4 };
  for (const [loopStart, loopEnd] of [[4, 20], [2.5, 10.5], [0, 8], [0, 32]]) {
    script.live.setUp(() => {
      while (trackAt('t0').slots.length <= scene) new script.live.LiveAPI('live_set').call('create_scene', trackAt('t0').slots.length);
      trackAt('t0').slots[scene].clip = script.live.newClip(1, { loopStart, loopEnd, startMarker: loopStart, endMarker: loopEnd, num: 6, den: 8 });
    });
    const session = buildSession(random, { length: 16, meter, destination: { kind: 'session', scene }, pick: targets.t0.slice(0, 3), method: 'drift' });
    const report = await link.write(await link.plan(session));
    assert.ok(report.ok, explain(report));
    session.lanes.forEach((lane) => {
      const { off, place } = compareLine(lane, eventsInSlot(lane.target, scene), { from: 0, to: Math.min(16, loopEnd - loopStart), at: loopStart }, worst);
      assert.ok(off < 0.008, `${lane.target.paramName}: ${off} at ${place}`);
    });
    scene += 1;
  }
});

test('nothing was asked of the stand-in for Live that it does not know', { skip }, () => {
  assert.deepEqual([...script.live.unknown], []);
  assert.equal(script.live.crashes, 0, 'a clip was copied in a way that crashes the real Live');
});
