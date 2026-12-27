// Draws the lanes on the Curve device. Runs in Max's [jsui], which knows only older JavaScript, so there is no
// let, const or arrow function here. curve-server.js sends the lanes when they have changed, and only "draw" draws.
/* global mgraphics, outlet, arrayfromargs */
autowatch = 0;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var NAME_WIDTH = 62;
var TOP = 1000;
var FONT = 'Ableton Sans Medium';
// Live's own displays are dark in each of its themes, so these colours suit them all.
var BACK = [0.11, 0.11, 0.11, 1];
var GRID = [0.24, 0.24, 0.24, 1];
var TEXT = [0.8, 0.8, 0.8, 1];
var WAITING = [1, 0.68, 0.34, 1];
var WRITTEN = [0.55, 0.72, 0.78, 1];

var GREEN = [0.48, 0.8, 0.4, 1];
var RED = [1, 0.5, 0.45, 1];
/** What a press of Write did, over the lines. */
var OUTCOMES = {
  running: { title: 'Writing…', colour: TEXT, hint: '' },
  written: { title: 'Written into Live', colour: GREEN, hint: '' },
  failed: { title: 'Not written', colour: RED, hint: 'Click here to see the lines again.' },
  partly: { title: 'Only partly written', colour: RED, hint: 'Click here to see the lines again.' },
  unsure: { title: 'Look in Live', colour: WAITING, hint: 'Click here to see the lines again.' },
  first: { title: 'Not yet. First do this:', colour: WAITING, hint: 'Click here to see the lines again.' }
};
var said = null;

var coming = [];
var lanes = [];
var bars = 0;
var more = 0;

/** lane <1 when Live has it> <name> <values from 0 to 1000, two for each column> */
function lane() {
  var words = arrayfromargs(arguments);
  coming.push({ isWritten: Number(words[0]) === 1, name: String(words[1]), values: words.slice(2) });
}

/** draw <number of bars> <number of lanes that have no row> */
function draw(barCount, moreCount) {
  lanes = coming;
  coming = [];
  bars = Number(barCount);
  more = Number(moreCount);
  mgraphics.redraw();
}

/** outcome <one of OUTCOMES, or none> <words> */
function outcome() {
  var words = arrayfromargs(arguments);
  var kind = OUTCOMES[words[0]];
  said = kind ? { title: kind.title, colour: kind.colour, hint: kind.hint, text: words.slice(1).join(' ') } : null;
  mgraphics.redraw();
}

function onclick() {
  if (said && said.hint) { said = null; mgraphics.redraw(); } else outlet(0, 'bang');
}

function colour(c) { mgraphics.set_source_rgba(c[0], c[1], c[2], c[3]); }

/** Shortens a text until it fits. */
function fit(text, width) {
  if (mgraphics.text_measure(text)[0] <= width) return text;
  var short = text;
  while (short.length > 1 && mgraphics.text_measure(short + '…')[0] > width) short = short.slice(0, -1);
  return short + '…';
}

function write(text, x, y, width) {
  colour(TEXT);
  mgraphics.move_to(x, y);
  mgraphics.show_text(fit(text, width));
}

function paint() {
  var width = mgraphics.size[0];
  var height = mgraphics.size[1];
  colour(BACK);
  mgraphics.rectangle(0, 0, width, height);
  mgraphics.fill();
  mgraphics.select_font_face(FONT);
  mgraphics.set_font_size(9.5);
  if (said) { drawOutcome(width, height); return; }
  if (!lanes.length) {
    write('Your lines are shown here.', 6, height / 2 + 3, width - 12);
    return;
  }
  var row = height / (lanes.length + (more > 0 ? 1 : 0));
  var left = NAME_WIDTH + 6;
  var plot = width - left - 4;
  drawBars(left, plot, row * lanes.length);
  for (var i = 0; i < lanes.length; i += 1) {
    if (i > 0) { colour(GRID); mgraphics.rectangle(0, Math.round(row * i), width, 1); mgraphics.fill(); }
    write(lanes[i].name, 5, row * i + row / 2 + 3, NAME_WIDTH - 3);
    drawLine(lanes[i], left, row * i + 2, plot, row - 4);
  }
  if (more > 0) write('and ' + more + ' more in Curve', 5, height - row / 2 + 3, width - 10);
}

/** Breaks a text into lines that fit. */
function linesOf(text, width) {
  var words = text.split(' ');
  var lines = [];
  var line = '';
  for (var i = 0; i < words.length; i += 1) {
    var longer = line ? line + ' ' + words[i] : words[i];
    if (line && mgraphics.text_measure(longer)[0] > width) { lines.push(line); line = words[i]; } else line = longer;
  }
  lines.push(line);
  return lines;
}

function drawOutcome(width, height) {
  colour(said.colour);
  mgraphics.rectangle(0, 0, 4, height);
  mgraphics.fill();
  mgraphics.set_font_size(13);
  mgraphics.move_to(12, 19);
  mgraphics.show_text(said.title);
  mgraphics.set_font_size(9.5);
  var lines = linesOf(said.text, width - 20);
  var most = Math.floor((height - 42) / 12);
  // The status text beside the picture has all of it.
  if (lines.length > most) { lines = lines.slice(0, most); lines[most - 1] += '…'; }
  for (var i = 0; i < lines.length; i += 1) write(lines[i], 12, 36 + i * 12, width - 14);
  if (said.hint) { colour(WRITTEN); mgraphics.move_to(12, height - 6); mgraphics.show_text(said.hint); }
}

function drawBars(left, width, height) {
  var step = bars > 8 ? 4 : 1;
  colour(GRID);
  for (var bar = 0; bar <= bars; bar += step) {
    mgraphics.rectangle(Math.round(left + (bar / bars) * width), 0, 1, height);
    mgraphics.fill();
  }
}

function drawLine(item, left, top, width, height) {
  var values = item.values;
  colour(item.isWritten ? WRITTEN : WAITING);
  mgraphics.set_line_width(1);
  for (var i = 0; i < values.length; i += 1) {
    var x = left + ((i + 0.5) / values.length) * width;
    var y = top + (1 - values[i] / TOP) * height;
    if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y);
  }
  mgraphics.stroke();
}
