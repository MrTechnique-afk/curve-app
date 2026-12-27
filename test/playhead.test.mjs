import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCall, createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { createPlayhead, moveOn } from '../web/playhead.mjs';

const lane = (trackPath) => ({ target: { trackPath } });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
/** Seconds are easy to turn into beats at the 122 BPM of the simulated Set. */
const BEATS_PER_MS = 122 / 60000;

function live() {
  const time = { now: 0 };
  const sim = createSimLive({ clock: () => time.now });
  const calls = [];
  const link = createLink((tool, args) => {
    assert.equal(checkCall(tool, args), null);
    calls.push(tool);
    return sim.call(tool, args);
  });
  return { time, sim, calls, link };
}

test('the position in a Session clip counts from the start of its loop and wraps', async () => {
  const { time, calls, link } = live();
  const session = { destination: { kind: 'session', scene: 0 }, lanes: [lane('t2')] };
  assert.deepEqual(await link.position(session), { playing: false, here: false, tempo: 122, beat: null, loop: null });
  await link.play(session);
  time.now = 1000;
  const first = await link.position(session);
  assert.equal(first.here, true);
  near(first.beat, 1000 * BEATS_PER_MS);
  assert.deepEqual(first.loop, { start: 0, end: 32 });
  calls.length = 0;
  time.now = 20000;
  near((await link.position(session)).beat, 20000 * BEATS_PER_MS - 32);
  assert.equal(calls.length, 2, 'the clip is known, so two calls are enough');
});

test('another scene, or a track without a clip there, has no position', async () => {
  const { link } = live();
  const at = (scene, ...paths) => ({ destination: { kind: 'session', scene }, lanes: paths.map(lane) });
  await link.play(at(1));
  const other = await link.position(at(0, 't2'));
  assert.deepEqual([other.playing, other.here, other.beat], [true, false, null]);
  assert.equal((await link.position(at(1, 't2'))).beat, null);
  assert.equal((await link.position(at(1, 't2', 't1'))).beat, 0);
});

test('with clips of different lengths, the longest one gives the position', async () => {
  const { time, link } = live();
  const session = { destination: { kind: 'session', scene: 0 }, lanes: [lane('t1'), lane('t2')] };
  await link.play(session);
  time.now = 10000;
  const { beat, loop } = await link.position(session);
  near(beat, 10000 * BEATS_PER_MS);
  assert.equal(loop.end, 32);
});

test('an unwarped clip counts in seconds, so it gives no position', async () => {
  const { link } = live();
  const session = { destination: { kind: 'session', scene: 2 }, lanes: [lane('t3')] };
  await link.play(session);
  assert.equal((await link.position(session)).beat, null);
});

test('in the Arrangement the position counts from the bar that lanes are written to', async () => {
  const { time, sim, link } = live();
  const session = { destination: { kind: 'arrangement', startBeat: 16 }, lanes: [lane('t1')] };
  await link.play(session);
  time.now = 1000;
  const { beat, here } = await link.position(session);
  near(beat, 1000 * BEATS_PER_MS);
  assert.equal(here, true);
  await sim.call('ppal-playback', { action: 'stop' });
  time.now = 5000;
  assert.equal((await link.position(session)).playing, false);
});

test('a position moves on with the tempo and goes back at the end of the loop', () => {
  near(moveOn({ beat: 3, tempo: 120, loop: null }, 1000), 5);
  near(moveOn({ beat: 3, tempo: 120, loop: { start: 0, end: 4 } }, 1000), 1);
  near(moveOn({ beat: 5, tempo: 120, loop: { start: 0, end: 4 } }, 1000), 7);
});

function fakeClock() {
  let now = 0;
  let next = null;
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  return {
    now: () => now,
    setTimeout: (run, ms) => { assert.equal(next, null, 'two questions are planned'); next = { run, at: now + ms }; return next; },
    clearTimeout: (timer) => { if (timer === next) next = null; },
    async pass(ms) {
      const end = now + ms;
      await settle();
      while (next && next.at <= end) {
        const { run, at } = next;
        [now, next] = [at, null];
        run();
        await settle();
      }
      now = end;
    },
  };
}

function setUp() {
  const clock = fakeClock();
  const state = { answer: { playing: false, here: false, tempo: 120, beat: null, loop: null }, error: null, asked: 0, hold: null, can: true, told: [] };
  const playhead = createPlayhead({
    clock, canAsk: () => state.can, onPlaying: (on) => state.told.push(on),
    async ask() {
      state.asked += 1;
      const { answer, error } = state;
      if (state.hold) await state.hold;
      if (error) throw error;
      return answer;
    },
  });
  const plays = (beat, loop = null) => ({ playing: true, here: true, tempo: 120, beat, loop });
  return { clock, state, playhead, plays };
}

test('between two answers the position moves on by itself', async () => {
  const { clock, state, playhead, plays } = setUp();
  state.answer = plays(4);
  playhead.start();
  await clock.pass(0);
  assert.deepEqual(state.told, [true]);
  await clock.pass(200);
  near(playhead.beat, 4.4);
});

test('a small difference is evened out, a jump is followed at once', async () => {
  const { clock, state, playhead, plays } = setUp();
  state.answer = plays(4);
  playhead.start();
  await clock.pass(0);
  state.answer = plays(4.9);
  await clock.pass(400);
  near(playhead.beat, 4.8 + 0.1 * 0.3);
  state.answer = plays(20);
  await clock.pass(400);
  near(playhead.beat, 20);
});

test('an answer from just before the end of the loop does not move the line back to the end', async () => {
  const { clock, state, playhead, plays } = setUp();
  const loop = { start: 0, end: 16 };
  state.answer = plays(15.3, loop);
  playhead.start();
  await clock.pass(0);
  state.answer = plays(15.98, loop);
  await clock.pass(400);
  assert.ok(playhead.beat >= 0 && playhead.beat < 0.2, String(playhead.beat));
});

test('an answer to a question from before Stop is ignored', async () => {
  const { clock, state, playhead, plays } = setUp();
  let release;
  state.answer = plays(4);
  state.hold = new Promise((resolve) => { release = resolve; });
  playhead.start();
  await clock.pass(0);
  playhead.changed(false);
  state.hold = null;
  state.answer = { ...plays(null), playing: false, here: false };
  release();
  await clock.pass(100);
  assert.equal(playhead.beat, null);
  assert.deepEqual(state.told, []);
  await clock.pass(200);
  assert.equal(state.asked, 2);
});

test('while Live is told to play, nothing is asked until it is done', async () => {
  const { clock, state, playhead } = setUp();
  playhead.start();
  await clock.pass(0);
  playhead.wait();
  state.asked = 0;
  await clock.pass(5000);
  assert.equal(state.asked, 0);
  playhead.changed(true);
  await clock.pass(300);
  assert.equal(state.asked, 1);
});

test('after Play the page waits for the scene to start before it says that nothing plays', async () => {
  const { clock, state, playhead, plays } = setUp();
  playhead.start();
  await clock.pass(0);
  assert.deepEqual(state.told, [false]);
  playhead.changed(true);
  state.answer = { ...plays(null), here: false };
  await clock.pass(5000);
  assert.deepEqual(state.told, [false]);
  await clock.pass(5000);
  assert.deepEqual(state.told, [false, false]);
});

test('when Live does not answer, the position goes away and questions come less often', async () => {
  const { clock, state, playhead, plays } = setUp();
  state.answer = plays(4);
  playhead.start();
  await clock.pass(0);
  state.error = new Error('gone');
  state.asked = 0;
  await clock.pass(60000);
  assert.equal(playhead.beat, null);
  assert.ok(state.asked <= 7, String(state.asked));
  playhead.stop();
  state.asked = 0;
  await clock.pass(60000);
  assert.equal(state.asked, 0);
});

test('nothing is asked while Live should be left alone', async () => {
  const { clock, state, playhead } = setUp();
  state.can = false;
  playhead.start();
  await clock.pass(10000);
  assert.equal(state.asked, 0);
});
