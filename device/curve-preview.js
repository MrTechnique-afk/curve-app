// Preview: moves the knobs along the lines while Live plays. Runs in Max's js object, which knows only older JavaScript.
// It puts each line into a buffer~, and Max reads the buffer at Live's position and sends it to live.remote~.
// live.remote~ makes no undo steps and leaves the value in the Set as it is, so a knob is back as soon as it lets go.
//
// In:  lane <slot> <name of the parameter for Curve> <stepped 0/1> <beats> <loop> <offset> <start> <end> <Live's path...>
//      line <slot> <time> <value> <time> <value> ...   as often as needed, then: show <slot>
//      clear <slot>, off, hold <number>, alive
//      running <0/1>, position <beats>                 from Live's transport
// Out: left:   <slot> <message for that slot>, see device/preview-patcher.mjs
//      middle: held <number>, state <playing> <inside>, lost <slot>   for curve-server.js
//      right:  1 while the slots have to work, 0 when Max can rest them

autowatch = 0;
inlets = 1;
outlets = 3;

var PREFIX = jsarguments.length > 1 ? jsarguments[1] : 'curve-preview-';
var MOST_PER_BEAT = 240;
// The same as in device/preview-patcher.mjs.
var FRAMES = 30720;
var NO_REPEAT = 1000000000;
var SILENCE_MS = 6000;
var CHUNK = 1024;

var slots = {};
var isOn = false;
var isPlaying = false;
var isInside = false;
var beat = 0;
var watch = new Task(nobodyThere, this);

// Max rests the slots until Preview is on.
function loadbang() { outlet(2, 0); }

function lane(slot, key, isStepped, beats, loop, offset, start, end) {
  var path = arrayfromargs(arguments).slice(8).join(' ');
  var known = slots[slot];
  var id = known && known.key === key && known.path === path ? known.id : findId(path);
  slots[slot] = {
    key: key, path: path, id: id, isMapped: known ? known.isMapped : false, mappedId: known ? known.mappedId : '0',
    isStepped: isStepped, beats: beats, loop: loop, offset: offset, start: start, end: end, line: []
  };
  if (id === '0') outlet(1, 'lost', slot);
}

function findId(path) {
  var found = new LiveAPI(null, path);
  return String(found.id);
}

function line(slot) {
  var entry = slots[slot];
  if (entry) entry.line = entry.line.concat(arrayfromargs(arguments).slice(1));
}

function show(slot) {
  var entry = slots[slot];
  if (!entry) return;
  heard();
  var rate = Math.min(MOST_PER_BEAT, Math.floor(FRAMES / entry.beats));
  var frames = Math.max(1, Math.min(FRAMES, Math.round(entry.beats * rate)));
  if (entry.line.length) fill(slot, valuesOf(entry.line, frames, rate));
  outlet(0, slot, 'smoothing', entry.isStepped ? 0 : 3);
  outlet(0, slot, 'last', frames - 1);
  outlet(0, slot, 'rate', rate);
  outlet(0, slot, 'loop', entry.loop > 0 ? entry.loop : NO_REPEAT);
  outlet(0, slot, 'offset', entry.offset);
  isOn = true;
  outlet(2, 1);
  updateAll();
}

/** The value in the middle of each frame, from straight pieces. */
function valuesOf(pieces, frames, rate) {
  var values = new Array(frames);
  var next = 0;
  for (var i = 0; i < frames; i++) {
    var t = (i + 0.5) / rate;
    while (next < pieces.length && pieces[next] <= t) next += 2;
    if (next === 0) values[i] = pieces[1];
    else if (next >= pieces.length) values[i] = pieces[pieces.length - 1];
    else {
      var from = pieces[next - 2];
      var part = (t - from) / (pieces[next] - from);
      values[i] = pieces[next - 1] + part * (pieces[next + 1] - pieces[next - 1]);
    }
  }
  return values;
}

function fill(slot, values) {
  var buffer = new Buffer(PREFIX + slot);
  for (var i = 0; i < values.length; i += CHUNK) buffer.poke(1, i, values.slice(i, i + CHUNK));
}

function clear(slot) {
  if (!slots[slot]) return;
  letGo(slot);
  delete slots[slot];
}

function off() {
  watch.cancel();
  for (var slot in slots) letGo(slot);
  slots = {};
  isOn = false;
  said = '';
  outlet(2, 0);
}

/** Lets go of every knob, until the lanes come again. */
function hold(number) {
  off();
  outlet(1, 'held', number);
}

function alive() { if (isOn) heard(); }

/** Without a word from Curve for some seconds, Curve has ended or hangs, so the knobs go back. */
function heard() {
  watch.cancel();
  watch.schedule(SILENCE_MS);
}
function nobodyThere() { off(); }

function running(plays) {
  isPlaying = Number(plays) !== 0;
  updateAll();
}

function position(now) {
  beat = now;
  if (isOn) updateAll();
}

function updateAll() {
  if (!isOn) return;
  var anyInside = false;
  for (var slot in slots) {
    var entry = slots[slot];
    var here = entry.end <= entry.start || (beat >= entry.start && beat < entry.end);
    if (here) anyInside = true;
    if (isPlaying && here && entry.id !== '0') take(slot);
    else letGo(slot);
  }
  tellState(isPlaying, anyInside);
}

function take(slot) {
  var entry = slots[slot];
  if (entry.isMapped && entry.mappedId === entry.id) return;
  entry.isMapped = true;
  entry.mappedId = entry.id;
  outlet(0, Number(slot), 'id', Number(entry.id));
}

function letGo(slot) {
  var entry = slots[slot];
  if (!entry.isMapped) return;
  entry.isMapped = false;
  entry.mappedId = '0';
  outlet(0, Number(slot), 'id', 0);
}

var said = '';
function tellState(plays, inside) {
  var words = (plays ? 1 : 0) + ' ' + (inside ? 1 : 0);
  if (words === said) return;
  said = words;
  outlet(1, 'state', plays ? 1 : 0, inside ? 1 : 0);
}

function notifydeleted() { watch.cancel(); }
