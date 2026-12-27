// The lines on the device: what Curve sends, and the script that draws them. Max's drawing functions are a stand-in.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { buildPatcher } from '../device/build-amxd.mjs';
import { newSession } from '../engine/session.mjs';
import { pictureOf } from '../web/device-picture.mjs';
import { placeKey } from '../web/quick.mjs';
import { learnScale } from '../web/scales.mjs';

const code = readFileSync(new URL('../device/curve-picture.js', import.meta.url), 'utf8');

const line = (id, points, target = {}) => ({ id, on: true, points, target: { trackName: 'Bass', deviceName: 'Filter', key: `t/${id}`, min: 0, max: 1, paramName: `Knob ${id}`, ...target } });
const RISE = [{ t: 0, v: 0, bend: 0 }, { t: 16, v: 1, bend: 0 }];
const sessionOf = (lanes) => ({ ...newSession(), lengthBeats: 16, lanes });

function startScript(size = [210, 153]) {
  const seen = { redraws: 0, texts: [], strokes: 0, points: [], out: [] };
  const none = () => {};
  const context = vm.createContext({
    arrayfromargs: (args) => Array.from(args),
    outlet: (...words) => seen.out.push(words),
    mgraphics: {
      size, init: none, set_source_rgba: none, rectangle: none, fill: none, select_font_face: none, set_font_size: none, set_line_width: none,
      redraw: () => { seen.redraws += 1; }, text_measure: (text) => [text.length * 5, 10], show_text: (text) => seen.texts.push(text),
      move_to: (x, y) => seen.points.push([x, y]), line_to: (x, y) => seen.points.push([x, y]), stroke: () => { seen.strokes += 1; },
    },
  });
  vm.runInContext(code, context);
  const send = ({ lanes, bars, beats, more }) => {
    for (const { name, full, isWritten, low, high, axis, values, texts } of lanes) { context.lane(isWritten ? 1 : 0, name, full, low, high, ...axis, ...values); context.texts(...texts); }
    context.draw(bars, more, beats);
    context.paint();
  };
  return { seen, context, send };
}

test('a line keeps its direction, its jumps and its peaks', () => {
  const steps = [{ t: 0, v: 0, bend: 0 }, { t: 8, v: 1, bend: 0, join: 'hold' }, { t: 16, v: 0, bend: 0 }];
  const spike = [{ t: 0, v: 0, bend: 0 }, { t: 5, v: 0, bend: 0 }, { t: 5.01, v: 1, bend: 0 }, { t: 5.02, v: 0, bend: 0 }, { t: 16, v: 0, bend: 0 }];
  const { lanes: [rise, step, peak] } = pictureOf(sessionOf([line('a', RISE), line('b', steps), line('c', spike)]), null);
  assert.deepEqual([rise.values[0], rise.values.at(-1)], [0, 1000]);
  assert.ok(rise.values.every((v, i) => i === 0 || v >= rise.values[i - 1]));
  assert.equal(step.values.filter((v) => v > 0 && v < 1000).length, 254, 'only the way down, half of the columns, has values between');
  assert.equal(Math.max(...peak.values), 1000);
});

test('it shows lanes that are on, which of them are written, and the track where two names are the same', () => {
  const lanes = [line('a', RISE), line('b', RISE, { paramName: 'Volume' }), line('c', RISE, { paramName: 'Volume', trackName: 'Pad' }), { ...line('d', RISE), on: false }];
  const session = sessionOf(lanes);
  const picture = pictureOf(session, { place: placeKey(session), points: new Map([['a', RISE], ['b', null]]) });
  assert.deepEqual(picture.lanes.map((l) => [l.name, l.isWritten]), [['Knob a', true], ['Bass Volume', false], ['Pad Volume', false]]);
  assert.deepEqual([picture.bars, picture.more], [4, 0]);
  assert.ok(pictureOf(session, { place: 'elsewhere', points: new Map([['a', RISE]]) }).lanes.every((l) => !l.isWritten));
});

test('the script draws one row for each lane inside its box, and only when the lanes were sent', () => {
  for (const [count, rows, more] of [[1, 1, 0], [11, 11, 0], [12, 12, 0], [30, 11, 19]]) {
    const { seen, send } = startScript();
    const picture = pictureOf(sessionOf(Array.from({ length: count }, (_, i) => line(String(i), RISE))), null);
    send(picture);
    assert.deepEqual([picture.lanes.length, picture.more, seen.strokes, seen.redraws], [rows, more, rows + 2, 1], 'two strokes are the sign for the larger view');
    assert.equal(seen.texts.some((text) => text === `and ${more} more in Curve`), more > 0);
    assert.ok(seen.points.every(([x, y]) => x >= 0 && x <= 210 && y >= 0 && y <= 153));
  }
  const { seen, context, send } = startScript();
  send({ lanes: [], bars: 0, more: 0 });
  assert.deepEqual(seen.texts, ['Your lines are shown here.']);
  context.onclick();
  assert.deepEqual(seen.out, [[0, 'bang']]);
});

test('a line has its name, how far it goes and the scale of its knob, in the units that Live shows, and bar numbers', () => {
  const half = [{ t: 0, v: 0.5, bend: 0 }, { t: 16, v: 1, bend: 0 }];
  const session = sessionOf([line('a', half, { writeTarget: 'hz' })]);
  learnScale(session.lanes[0].target, ['0 Hz', '100 Hz', '200 Hz']);
  const { lanes: [lane], beats } = pictureOf(session, null);
  assert.deepEqual([lane.full, lane.low, lane.high, lane.axis, beats], ['Bass › Filter › Knob a', '100 Hz', '200 Hz', ['200 Hz', '100 Hz', '0 Hz'], 4]);
  const { seen, send } = startScript();
  send(pictureOf(session, null));
  for (const text of ['100 Hz to 200 Hz', '0 Hz', '1', '2', '3', '4']) assert.ok(seen.texts.includes(text), text);
  assert.ok(!seen.texts.some((text) => text.includes('Write puts')), 'on the device this stands above Write');
});

test('the mouse over a line reads the bar, the beat and the value there', () => {
  const { seen, context, send } = startScript();
  send(pictureOf(sessionOf([line('a', RISE), line('b', RISE)]), null));
  const at = (x, y) => { seen.texts.length = 0; context.onidle(x, y); context.paint(); return seen.texts.filter((text) => /^\d+\.\d  /.test(text)); };
  const { left, width } = context.layout();
  assert.deepEqual(at(left + width / 2, 20), ['3.1  50%']);
  assert.deepEqual(at(left + width / 2, 100), ['3.1  50%'], 'the second line');
  const { redraws } = seen;
  at(left + width / 2 + 0.1, 100);
  assert.equal(seen.redraws, redraws, 'the same place is not drawn again');
  assert.deepEqual(at(left + width / 2, 150), [], 'under the lines');
  context.onidleout();
  assert.deepEqual(at(0, 20), []);
});

test('the wide device shows whole names, and stays inside its box', () => {
  for (const count of [0, 1, 3, 12, 30]) {
    const { seen, send } = startScript([520, 153]);
    send(pictureOf(sessionOf(Array.from({ length: count }, (_, i) => line(String(i), RISE))), null));
    assert.equal(seen.texts.includes('Bass › Filter › Knob 0'), count > 0);
    assert.ok(seen.points.every(([x, y]) => x >= 0 && x <= 520 && y >= 0 && y <= 153));
  }
});

test('a question has two buttons, and only a click on one of them answers it', () => {
  for (const size of [[210, 153], [520, 153]]) {
    const { seen, context, send } = startScript(size);
    send(pictureOf(sessionOf([line('a', RISE)]), null));
    seen.texts.length = 0;
    context.outcome('ask', ...'This replaces any automation that Cutoff already has in bars 1 to 8.'.split(' '));
    context.paint();
    assert.equal(seen.texts[0], 'Are you sure?');
    assert.deepEqual(seen.texts.slice(-2), ['Cancel', 'Write']);
    context.onclick(20, 40);
    assert.deepEqual(seen.out, [], 'a click on the text does nothing');
    const [no, yes] = context.answerButtons();
    context.onclick(no.left + 5, 135);
    context.onclick(yes.left + 5, 135);
    assert.deepEqual(seen.out, [[0, 'answer', 'no'], [0, 'answer', 'yes']]);
    assert.ok(yes.left + yes.width <= size[0]);
  }
});

test('what a press of Write did is shown over the lines, inside the box, until a click or the next message', () => {
  const { seen, context, send } = startScript();
  send(pictureOf(sessionOf([line('a', RISE)]), null));
  const show = (...words) => { seen.texts.length = 0; seen.points.length = 0; context.outcome(...words); context.paint(); return seen.texts.join('|'); };
  assert.match(show('running', 'Your', 'lines'), /^Writing…\|Your lines$/);
  assert.match(show('written', '3', 'lanes'), /^Written into Live\|3 lanes$/);
  assert.match(show('failed', ...'word '.repeat(300).trim().split(' ')), /^Not written\|.*…\|Click here to see the lines again\.$/);
  assert.ok(seen.points.every(([, y]) => y < 153));
  assert.match(show('first', 'Open', 'Live.'), /First do this:\|Open Live\./);
  context.onclick();
  assert.deepEqual(seen.out, [], 'the first click brings the lines back');
  seen.texts.length = 0;
  context.paint();
  assert.ok(seen.texts.includes('Bass › Filter › Knob a'));
  context.onclick();
  assert.equal(seen.out.length, 1);
  show('written', 'x');
  assert.match(show('none'), /Knob a/);
});

test('the script is in the device, and has no words that jsui does not know', () => {
  assert.doesNotMatch(code.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ''), /=>|`|\b(let|const|class|of)\b/);
  const { boxes, dependency_cache: files } = buildPatcher().patcher;
  assert.ok(boxes.some(({ box }) => box.maxclass === 'jsui' && box.filename === 'curve-picture.js'));
  assert.ok(files.some(({ name }) => name === 'curve-picture.js'));
});
