import assert from 'node:assert/strict';
import test from 'node:test';
import { lengthText, makePlan, positionText } from '../live/plan.mjs';

const FOUR = { num: 4, den: 4 };
const RAMP = [{ t: 0, v: 0, join: 'line' }, { t: 16, v: 1, join: 'line' }];

const lane = (id = 'a', target = {}, points = RAMP) => ({
  id, on: true, points,
  target: {
    key: 't0/d0/p1', trackPath: 't0', trackName: 'Bass', devicePath: 't0/d0', deviceName: 'Auto Filter', paramName: 'Frequency',
    paramIndex: 1, writeTarget: '472', min: 0, max: 1, quantized: false, valueItems: null, value: 0.5, ...target,
  },
});
const session = (lanes, destination = { kind: 'session', scene: 0 }, more = {}) => ({
  version: 1, name: 'Test', lengthBeats: 16, meter: FOUR, tempo: 120, lanes, destination, ...more,
});
const live = (track = {}, more = {}) => ({
  meter: FOUR, sceneCount: 4,
  tracks: { t0: { path: 't0', name: 'Bass', kind: 'midi', frozen: false, slotClip: null, clips: [], ...track } },
  targets: { a: param('472'), b: param('473') }, ...more,
});
const param = (id, more = {}) => ({ id, min: 0, max: 1, quantized: false, problem: null, ...more });
const slotClip = (more = {}) => ({ id: '9', name: 'Riff', kind: 'midi', startBeat: 0, lengthBeats: 16, meter: FOUR, warped: true, ...more });
const clip = (startBeat, endBeat, more = {}) => ({ id: String(startBeat), name: 'Riff', kind: 'midi', startBeat, endBeat, meter: FOUR, ...more });
const at = (startBeat) => ({ kind: 'arrangement', startBeat });
const actions = (plan) => plan.steps.map((step) => `${step.action} ${step.where}`);

test('positions and lengths are written exactly', () => {
  assert.equal(positionText(0, FOUR), '1|1');
  assert.equal(positionText(58.5, FOUR), '15|3.5');
  assert.equal(positionText(4.5, { num: 6, den: 8 }), '2|4');
  assert.equal(positionText(1 / 3, FOUR, 'up'), '1|1.333334');
  assert.equal(positionText(1 / 3, FOUR), '1|1.333333');
  assert.equal(lengthText(16, FOUR), '4bar');
  assert.equal(lengthText(6, { num: 6, den: 8 }), '2bar');
  assert.equal(lengthText(10.5, FOUR), 'n10.5/4');
  assert.equal(lengthText(1 / 3, FOUR), 'n0.333333/4');
});

test('an empty slot on a MIDI track gets a clip named Curve, then all lanes in one call', () => {
  const plan = makePlan(session([lane('a'), lane('b', { writeTarget: '473' })]), live());
  assert.deepEqual(actions(plan), ['create-clip t0/s0', 'write t0/s0']);
  assert.deepEqual(plan.steps[0].args, { path: 't0/s0', name: 'Curve', length: '4bar', timeSignature: '4/4', looping: true });
  assert.deepEqual(plan.steps[1].laneIds, ['a', 'b']);
  assert.equal(plan.steps[1].args.envelopes, '472: 1|1 0 / 5|1 1\n473: 1|1 0 / 5|1 1');
  assert.deepEqual(plan.blocked, []);
});

test('an existing clip is written to and never created again', () => {
  const plan = makePlan(session([lane()]), live({ slotClip: slotClip() }));
  assert.deepEqual(actions(plan), ['write t0/s0']);
  assert.equal(plan.notes.length, 1);
});

test('a shorter clip gets the matching part of the curve, and a note', () => {
  const plan = makePlan(session([lane()]), live({ slotClip: slotClip({ lengthBeats: 8 }) }));
  assert.equal(plan.steps[0].args.envelopes, '472: 1|1 0 / 3|1 0.5');
  assert.match(plan.notes[0], /2 bars long and the curve is 4 bars\. Only the first 2 bars/);
});

test('a clip whose loop starts later gets the points at the loop', () => {
  const plan = makePlan(session([lane()]), live({ slotClip: slotClip({ startBeat: 4 }) }));
  assert.equal(plan.steps[0].args.envelopes, '472: 2|1 0 / 6|1 1');
});

test('the clip\'s own meter decides the envelope times', () => {
  const plan = makePlan(session([lane()]), live({ slotClip: slotClip({ meter: { num: 3, den: 4 } }) }));
  assert.equal(plan.steps[0].args.envelopes, '472: 1|1 0 / 6|2 1');
});

test('lanes that cannot be written are blocked with a reason', () => {
  const reason = (state, target, destination) => {
    const plan = makePlan(session([lane('a', target)], destination), state);
    assert.deepEqual(plan.steps, []);
    return plan.blocked[0].reason;
  };
  assert.match(reason(live({ kind: 'audio' })), /audio track with no clip in scene 1/);
  assert.match(reason(live({ kind: 'audio' }), {}, at(0)), /no audio clip between bar 1 and bar 5/);
  assert.match(reason(live({ kind: 'audio', slotClip: slotClip({ kind: 'audio', warped: false }) })), /Turn Warp on/);
  assert.match(reason(live({ kind: 'group' })), /group track/);
  assert.match(reason(live({ frozen: true })), /frozen/);
  assert.match(reason(live(), { trackPath: 'rt0' }), /return track/);
  assert.match(reason(live(), { trackPath: 'mt' }), /Main track/);
  assert.match(reason(live(), { trackPath: 't7' }), /not in this Live Set/);
  assert.match(reason(live({}, { targets: {} })), /could not find "Frequency"/);
  assert.match(reason(live({}, { targets: { a: param('472', { problem: 'It moved.' }) } })), /It moved/);
  assert.match(reason(live({ slotClip: slotClip({ startBeat: -1 }) })), /starts before/);
});

test('one parameter in two lanes is written once', () => {
  const plan = makePlan(session([lane('a'), lane('b')]), live({}, { targets: { a: param('472'), b: param('472') } }));
  assert.deepEqual(plan.steps.at(-1).laneIds, ['a']);
  assert.match(plan.blocked[0].reason, /twice/);
});

test('lanes that are off are left out', () => {
  const plan = makePlan(session([{ ...lane(), on: false }]), live());
  assert.deepEqual([plan.steps, plan.blocked], [[], []]);
  assert.match(plan.notes[0], /nothing to write/);
});

test('arrangement: clips inside the range and the gaps between them', () => {
  const plan = makePlan(session([lane()], at(16)), live({ clips: [clip(0, 16), clip(20, 24), clip(40, 48)] }));
  assert.deepEqual(actions(plan), [
    'create-clip t0[5|1]', 'create-clip t0[7|1]', 'write t0[5|1]', 'write t0[6|1]', 'write t0[7|1]',
  ]);
  assert.deepEqual(plan.steps.filter((s) => s.action === 'write').map((s) => s.args.envelopes), [
    '472: 1|1 0 / 2|1 0.25', '472: 1|1 0.25 / 2|1 0.5', '472: 1|1 0.5 / 3|1 1',
  ]);
  assert.deepEqual(plan.needsConfirm, []);
});

test('arrangement: a clip across the edge needs a split and a confirmation', () => {
  const plan = makePlan(session([lane()], at(16)), live({ clips: [clip(8, 40)] }));
  assert.deepEqual(actions(plan), ['split t0[3|1]', 'write t0[5|1]']);
  assert.equal(plan.steps[0].args.arrangementSplit, '5|1, 9|1');
  assert.equal(plan.steps[1].needsSplit, true);
  assert.equal(plan.needsConfirm.length, 1);
  assert.match(plan.needsConfirm[0], /"Riff" \(bar 3 to bar 11\).*bar 5 and at bar 9.*3 clips.*The notes and the sound stay/);
});

test('arrangement: a new clip never reaches into its neighbours', () => {
  const edge = 16 + 1 / 3;
  const plan = makePlan(session([lane()], at(16)), live({ clips: [clip(0, edge), clip(30 + 1 / 3, 32)] }));
  const { path, length } = plan.steps.find((s) => s.action === 'create-clip').args;
  const start = 16 + Number(/\|([\d.]+)/.exec(path)[1]) - 1;
  assert.ok(start >= edge && start < edge + 1e-5);
  assert.ok(start + Number(/n([\d.]+)/.exec(length)[1]) <= 30 + 1 / 3);
});

test('arrangement: gaps on audio tracks are noted, not filled', () => {
  const plan = makePlan(session([lane()], at(0)), live({ kind: 'audio', clips: [clip(4, 16, { kind: 'audio' })] }));
  assert.deepEqual(actions(plan), ['write t0[2|1]']);
  assert.match(plan.notes[0], /no audio clip here/);
  assert.deepEqual(plan.noClip, [{ laneIds: ['a'], start: 0, end: 4 }]);
  const none = makePlan(session([lane()], at(8)), live({ kind: 'audio', clips: [] }));
  assert.deepEqual(none.noClip, [{ laneIds: ['a'], start: 0, end: 16 }]);
});

test('stepped parameters are written as steps with whole values', () => {
  const points = [{ t: 0, v: 0, join: 'line' }, { t: 8, v: 0.5, join: 'hold' }, { t: 16, v: 0.5, join: 'hold' }];
  const plan = makePlan(session([lane('a', {}, points)]), live({ slotClip: slotClip() }, { targets: { a: param('472', { max: 4, quantized: true }) } }));
  assert.equal(plan.steps[0].args.envelopes, '472: 1|1 0 _ 3|1 2 _ 5|1 2');
});

test('a curve with too many points is blocked, and many lanes are shared over calls', () => {
  const bends = Array.from({ length: 1001 }, (_, i) => ({ t: (i * 16) / 1000, v: 0.3 + (i % 2) / 3, ...(i ? { join: 'bend', bend: 0.37 } : { join: 'line' }) }));
  const plan = makePlan(session([lane('a', {}, bends)]), live({ slotClip: slotClip() }));
  assert.match(plan.blocked[0].reason, /has 1001 points, and 1000 fit in one clip\. Lower Density/);

  const ids = Array.from({ length: 12 }, (_, i) => `l${i}`);
  const lanes = ids.map((id, i) => lane(id, { writeTarget: String(500 + i) }, bends.slice(0, 201)));
  const many = makePlan(session(lanes), live({ slotClip: slotClip() }, { targets: Object.fromEntries(ids.map((id, i) => [id, param(String(500 + i))])) }));
  assert.ok(many.steps.length > 1);
  assert.deepEqual(many.steps.flatMap((s) => s.laneIds), ids);
  assert.ok(many.steps.every((s) => JSON.stringify(s.args).length < 32000));
});

test('no clip is made or split when nothing fits into it', () => {
  const bends = Array.from({ length: 1001 }, (_, i) => ({ t: (i * 16) / 1000, v: 0.3 + (i % 2) / 3, ...(i ? { join: 'bend', bend: 0.37 } : { join: 'line' }) }));
  const inSlot = makePlan(session([lane('a', {}, bends)]), live());
  assert.deepEqual([inSlot.steps, inSlot.blocked.length], [[], 1]);
  const across = makePlan(session([lane('a', {}, bends)], at(16)), live({ clips: [clip(8, 40)] }));
  assert.deepEqual([across.steps, across.needsConfirm, across.blocked.length], [[], [], 1]);
  // A lane that does fit still gets its clip, and only that lane is named.
  const both = makePlan(session([lane('a', {}, bends), lane('b', { writeTarget: '473' })]), live());
  assert.deepEqual(both.steps.map((s) => [s.action, s.laneIds]), [['create-clip', ['b']], ['write', ['b']]]);
});

test('the plan says what is lost in an existing Session clip', () => {
  const existing = makePlan(session([lane()]), live({ slotClip: slotClip({ lengthBeats: 64 }) }));
  assert.ok(existing.notes.some((note) => /all of it is replaced, including any part that the curve does not cover/.test(note)));
  assert.ok(!makePlan(session([lane()]), live()).notes.some((note) => /replaced/.test(note)), 'a new clip has nothing to replace');
});

test('one new scene can be added, but not a long row of empty ones', () => {
  const next = makePlan(session([lane()], { kind: 'session', scene: 4 }), live());
  assert.match(next.notes[0], /Scene 5 does not exist yet/);
  const far = makePlan(session([lane()], { kind: 'session', scene: 199 }), live());
  assert.deepEqual(far.steps, []);
  assert.match(far.blocked[0].reason, /This Set has 4 scenes, so there is no scene 200/);
});

test('inputs are not changed', () => {
  const given = session([lane()], at(16));
  const state = live({ clips: [clip(8, 40)] });
  const before = JSON.stringify([given, state]);
  makePlan(given, state);
  assert.equal(JSON.stringify([given, state]), before);
});

test('the mixer of a MIDI track without an instrument is not written in the Arrangement, and its devices are', () => {
  const lanes = [lane('a', { key: 't0/volume', devicePath: null, deviceName: null, paramName: 'Volume', writeTarget: 'volume' }), lane('b', { writeTarget: '473' })];
  const plan = makePlan(session(lanes, at(0)), live({ silent: true }));
  assert.deepEqual(plan.blocked.map(({ laneId }) => laneId), ['a']);
  assert.match(plan.blocked[0].reason, /"Bass" has no instrument, so Live has no Volume/);
  assert.deepEqual(plan.steps.filter((step) => step.action === 'write').map((step) => step.laneIds), [['b']]);
  const alone = makePlan(session(lanes.slice(0, 1), at(0)), live({ silent: true }));
  assert.deepEqual(alone.steps, [], 'no clip is made for nothing');
  assert.deepEqual(makePlan(session(lanes, at(0)), live()).blocked, []);
});
