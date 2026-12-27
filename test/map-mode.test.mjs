import assert from 'node:assert/strict';
import test from 'node:test';
import { LinkError, createLink } from '../live/link.mjs';
import { createSimLive } from '../sim/sim-live.mjs';
import { createMapMode } from '../web/map-mode.mjs';

const MINUTE = 60_000;

/** Time that only moves when the test says so. */
function fakeClock() {
  let now = 0;
  let next = null;
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  return {
    now: () => now,
    setTimeout: (run, ms) => { assert.equal(next, null, 'two questions are planned'); next = { run, at: now + ms }; return next; },
    clearTimeout: (timer) => { if (timer === next) next = null; },
    get waiting() { return next !== null; },
    async pass(ms) {
      const end = now + ms;
      await settle();
      while (next && next.at <= end) {
        const { run, at } = next;
        now = at;
        next = null;
        run();
        await settle();
      }
      now = end;
    },
  };
}

function setUp({ selected = '1', onSelected } = {}) {
  const clock = fakeClock();
  const seen = { targets: [], problems: [], changes: [], lookups: 0, asked: 0 };
  const live = { selected, error: null, refuse: {}, hidden: false, busy: false, hold: null };
  const link = {
    async selectedId() {
      seen.asked += 1;
      if (live.hold) await live.hold;
      if (live.error) throw live.error;
      return live.selected;
    },
    async targetById(id) {
      seen.lookups += 1;
      if (live.refuse[id]) throw live.refuse[id];
      return { key: id };
    },
  };
  const mode = createMapMode({
    link, clock, isHidden: () => live.hidden, isBusy: () => live.busy, onSelected,
    onTarget: ({ key }) => seen.targets.push(key), onProblem: (text) => seen.problems.push(text),
    onChange: (on, reason) => seen.changes.push([on, reason]),
  });
  const click = async (id) => { live.selected = id; await clock.pass(400); };
  return { clock, seen, live, mode, click };
}

test('what was selected before is left out, and each new control is handed on once', async () => {
  const { clock, seen, mode, click } = setUp();
  mode.start();
  await clock.pass(1000);
  assert.deepEqual([seen.targets, seen.lookups], [[], 1]);
  await click('2');
  await clock.pass(5000);
  await click(null);
  await click('2');
  assert.deepEqual([seen.targets, seen.lookups], [['2'], 2]);
  await click('1');
  await click('2');
  assert.deepEqual(seen.targets, ['2', '1', '2']);
});

test('the first control counts when nothing was selected before', async () => {
  const { clock, seen, mode, click } = setUp({ selected: null });
  mode.start();
  await clock.pass(500);
  await click('7');
  assert.deepEqual(seen.targets, ['7']);
});

test('a control that cannot be automated is explained once', async () => {
  const { clock, seen, live, mode, click } = setUp();
  live.refuse[3] = new LinkError('not-automatable', 'Not this one.');
  mode.start();
  await clock.pass(500);
  for (const id of ['3', '2', '3']) await click(id);
  assert.deepEqual([seen.problems, seen.targets, mode.on], [['Not this one.'], ['2'], true]);
});

test('questions never overlap, and an answer after stopping is ignored', async () => {
  const { clock, seen, live, mode } = setUp();
  mode.start();
  await clock.pass(500);
  let release;
  live.hold = new Promise((resolve) => { release = resolve; });
  live.selected = '2';
  const before = seen.asked;
  await clock.pass(MINUTE);
  assert.equal(seen.asked, before + 1);
  mode.stop();
  release();
  await clock.pass(MINUTE);
  assert.deepEqual([seen.targets, seen.asked, clock.waiting], [[], before + 1, false]);
  assert.deepEqual(seen.changes, [[true, null], [false, null]]);
});

test('a short break in the connection loses no click, and a long one turns map mode off', async () => {
  const { clock, seen, live, mode } = setUp();
  mode.start();
  await clock.pass(500);
  live.error = new LinkError('timeout', 'Live did not answer in time.');
  live.selected = '2';
  await clock.pass(1500);
  live.error = null;
  await clock.pass(3000);
  assert.deepEqual([seen.targets, mode.on], [['2'], true]);
  live.error = new LinkError('offline', 'Curve is not connected to Live.');
  const before = seen.asked;
  await clock.pass(10_000);
  assert.deepEqual([mode.on, clock.waiting, seen.asked - before], [false, false, 4]);
  assert.match(seen.changes.at(-1)[1], /Live stopped answering\. Curve is not connected to Live/);
});

test('a lookup that broke off is tried again', async () => {
  const { clock, seen, live, mode } = setUp();
  mode.start();
  await clock.pass(500);
  live.refuse[2] = new LinkError('timeout', 'Live did not answer in time.');
  live.selected = '2';
  await clock.pass(500);
  delete live.refuse[2];
  await clock.pass(2000);
  assert.deepEqual([seen.targets, seen.problems], [['2'], []]);
});

test('map mode turns off without new controls, and on a page that stays hidden', async () => {
  const idle = setUp();
  idle.mode.start();
  await idle.clock.pass(4 * MINUTE);
  await idle.click('2');
  await idle.clock.pass(4 * MINUTE);
  assert.equal(idle.mode.on, true);
  await idle.clock.pass(2 * MINUTE);
  assert.match(idle.seen.changes.at(-1)[1], /no new control/);

  const hidden = setUp();
  hidden.mode.start();
  hidden.live.hidden = true;
  for (let i = 0; i < 4; i += 1) { await hidden.clock.pass(MINUTE); await hidden.click(String(i + 2)); }
  assert.deepEqual([hidden.mode.on, hidden.seen.targets.length], [true, 4]);
  await hidden.clock.pass(MINUTE);
  assert.match(hidden.seen.changes.at(-1)[1], /hidden/);
});

test('Live is not asked during a write', async () => {
  const { clock, seen, live, mode } = setUp();
  mode.start();
  await clock.pass(500);
  live.busy = true;
  const before = seen.asked;
  await clock.pass(5000);
  assert.equal(seen.asked, before);
  live.busy = false;
  await clock.pass(400);
  assert.ok(seen.asked > before);
});

test('the control that was selected before is told once, and not handed on', async () => {
  const told = [];
  const { clock, seen, mode } = setUp({ onSelected: ({ key }) => told.push(key) });
  mode.start();
  await clock.pass(1000);
  assert.deepEqual([told, seen.targets], [['1'], []]);
});

test('it works with the simulated Live, one short call for each question', async () => {
  const sim = createSimLive();
  const calls = [];
  const link = createLink((tool, args) => { calls.push([tool, args.operations.length]); return sim.call(tool, args); });
  const clock = fakeClock();
  const targets = [];
  sim.clickParameter('t1/d1/p2');
  const mode = createMapMode({ link, clock, onTarget: (target) => targets.push(target.key), onProblem: assert.fail, onChange() {} });
  mode.start();
  await clock.pass(900);
  assert.ok(calls.every(([tool]) => tool === 'ppal-live-api'));
  assert.deepEqual(calls.slice(-3).map(([, length]) => length), [1, 1, 1]);
  sim.clickParameter('t0/volume');
  await clock.pass(400);
  mode.stop();
  assert.deepEqual(targets, ['t0/volume']);
});
