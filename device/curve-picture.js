// Draws the lanes on the Curve device, and wider when a click has made the device wide. Runs in Max's [jsui], which knows only older JavaScript, so there is no
// let, const or arrow function here. curve-server.js sends the lanes when they have changed, and only "draw" draws.
/* global mgraphics, outlet, arrayfromargs */
autowatch = 0;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

/** The room for names beside the lines, where there is none above them. */
var NAME_WIDTH = 62;
var LARGE_NAME_WIDTH = 130;
/** From this height, a row has its name above the line. From the second one, the values of the control stand beside it too. */
var NAME_ABOVE = 30;
var AXIS_FROM = 58;
var TOP = 1000;
var FONT = 'Ableton Sans Medium';
// Live's own displays are dark in each of its themes, so these colours suit them all.
var BACK = [0.11, 0.11, 0.11, 1];
var GRID = [0.24, 0.24, 0.24, 1];
var TEXT = [0.8, 0.8, 0.8, 1];
var DIM = [0.55, 0.55, 0.55, 1];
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
  ask: { title: 'Are you sure?', colour: WAITING, hint: '', isQuestion: true },
  first: { title: 'Not yet. First do this:', colour: WAITING, hint: 'Click here to see the lines again.' }
};
/** The buttons under a question: their left edge, width and answer. */
var BUTTON_HEIGHT = 20;
var said = null;

var coming = [];
var lanes = [];
var bars = 0;
var beats = 4;
var more = 0;
/** What the mouse is over: a place in a row, or null. */
var over = null;

/** lane <1 when Live has it> <name> <whole name> <lowest and highest value of the line> <highest, middle and lowest of the control> <values from 0 to 1000, two for each column> */
function lane() {
  var words = arrayfromargs(arguments);
  coming.push({
    isWritten: Number(words[0]) === 1, name: String(words[1]), full: String(words[2]), low: String(words[3]), high: String(words[4]),
    axis: words.slice(5, 8), values: words.slice(8), texts: []
  });
}

/** texts <the value at evenly spread places>, for the lane before */
function texts() {
  if (coming.length) coming[coming.length - 1].texts = arrayfromargs(arguments);
}

/** draw <number of bars> <number of lanes that have no row> <beats in a bar> */
function draw(barCount, moreCount, beatCount) {
  lanes = coming;
  coming = [];
  bars = Number(barCount);
  more = Number(moreCount);
  beats = Number(beatCount) || 4;
  over = null;
  mgraphics.redraw();
}

/** outcome <one of OUTCOMES, or none> <words> */
function outcome() {
  var words = arrayfromargs(arguments);
  var kind = OUTCOMES[words[0]];
  said = kind ? { title: kind.title, colour: kind.colour, hint: kind.hint, isQuestion: kind.isQuestion, text: words.slice(1).join(' ') } : null;
  mgraphics.redraw();
}

function answerButtons() {
  var width = mgraphics.size[0];
  var each = Math.min(120, (width - 30) / 2);
  return [{ text: 'Cancel', answer: 'no', left: 12, width: each }, { text: 'Write', answer: 'yes', left: 18 + each, width: each }];
}

/** A click on the lines makes the device wide or narrow. */
function onclick(x, y) {
  if (said && said.isQuestion) {
    var buttons = answerButtons();
    for (var i = 0; i < buttons.length; i += 1) {
      if (y >= mgraphics.size[1] - BUTTON_HEIGHT - 8 && x >= buttons[i].left && x < buttons[i].left + buttons[i].width) outlet(0, 'answer', buttons[i].answer);
    }
    return;
  }
  if (said && said.hint) { said = null; mgraphics.redraw(); } else outlet(0, 'bang');
}

function onidle(x, y) {
  var plan = layout();
  var row = Math.floor((y - plan.top) / plan.row);
  var part = (x - plan.left) / plan.width;
  var isOver = !said && row >= 0 && row < lanes.length && part >= 0 && part < 1 && lanes[row].texts.length > 0;
  var next = isOver ? { row: row, column: Math.floor(part * lanes[row].texts.length) } : null;
  if (next === over || (next && over && next.row === over.row && next.column === over.column)) return;
  over = next;
  mgraphics.redraw();
}

function onidleout() {
  if (over) { over = null; mgraphics.redraw(); }
}

function colour(c) { mgraphics.set_source_rgba(c[0], c[1], c[2], c[3]); }

/** Shortens a text until it fits. */
function fit(text, width) {
  if (mgraphics.text_measure(text)[0] <= width) return text;
  var short = text;
  while (short.length > 1 && mgraphics.text_measure(short + '…')[0] > width) short = short.slice(0, -1);
  return short + '…';
}

function widthOf(text) { return mgraphics.text_measure(text)[0]; }

function write(text, x, y, width, tone) {
  colour(tone || TEXT);
  mgraphics.move_to(x, y);
  mgraphics.show_text(fit(text, width));
}

/** Where everything is, for the present size and number of lanes. */
function layout() {
  var width = mgraphics.size[0];
  var height = mgraphics.size[1];
  var isLarge = width > 400;
  var size = isLarge ? 11 : 9.5;
  var top = 0;
  var bottom = isLarge ? 14 : 12;
  var row = (height - top - bottom) / Math.max(1, lanes.length + (more > 0 ? 1 : 0));
  var isAbove = row >= NAME_ABOVE;
  var left = isAbove ? 5 : (isLarge ? LARGE_NAME_WIDTH : NAME_WIDTH) + 6;
  if (row >= AXIS_FROM) left = isLarge ? 62 : 48;
  return {
    isLarge: isLarge, size: size, top: top, bottom: bottom, row: row, isAbove: isAbove, hasAxis: row >= AXIS_FROM,
    left: left, width: width - left - 5, head: isAbove ? size + (row >= AXIS_FROM ? 9 : 4) : 2
  };
}

/** "3.2  1.4 kHz": bar 3, beat 2, and the value there. */
function textUnderMouse() {
  var texts = lanes[over.row].texts;
  var beat = Math.floor((over.column / texts.length) * bars * beats + 0.001);
  return (Math.floor(beat / beats) + 1) + '.' + (beat % beats + 1) + '  ' + texts[over.column];
}

function paint() {
  var width = mgraphics.size[0];
  var height = mgraphics.size[1];
  var plan = layout();
  colour(BACK);
  mgraphics.rectangle(0, 0, width, height);
  mgraphics.fill();
  mgraphics.select_font_face(FONT);
  mgraphics.set_font_size(plan.size);
  if (said) { drawOutcome(width, height); return; }
  if (!lanes.length) {
    write('Your lines are shown here.', 6, height / 2 + 3, width - 12);
    return;
  }
  drawBars(plan, height);
  for (var i = 0; i < lanes.length; i += 1) drawRow(lanes[i], i, plan, width);
  if (more > 0) write('and ' + more + ' more in Curve', 5, height - plan.bottom - plan.row / 2 + 3, width - 10);
  drawExpand(width, plan.isLarge);
}

function drawRow(item, i, plan, width) {
  var top = plan.top + plan.row * i;
  var isOver = over && over.row === i;
  if (i > 0) { colour(GRID); mgraphics.rectangle(0, Math.round(top), width, 1); mgraphics.fill(); }
  if (plan.isAbove) {
    colour(BACK);
    mgraphics.rectangle(0, Math.round(top) + 1, width, plan.size + 4);
    mgraphics.fill();
    // The first row on the device has the sign for the larger view at its right end.
    var end = width - 6 - (i === 0 ? 14 : 0);
    var right = fit(isOver ? textUnderMouse() : item.low === item.high ? item.low : item.low + ' to ' + item.high, (end - 5) * 0.6);
    var room = end - widthOf(right) - 13;
    write(right, end - widthOf(right), top + plan.size + 2, width, isOver ? TEXT : DIM);
    write(widthOf(item.full) <= room ? item.full : item.name, 5, top + plan.size + 2, room);
  } else {
    var isWide = widthOf(item.full) <= plan.left - 10;
    write(isOver ? textUnderMouse() : isWide ? item.full : item.name, 5, top + plan.row / 2 + plan.size / 3, plan.left - 9);
  }
  var lineTop = top + plan.head + 2;
  var lineHeight = plan.row - plan.head - 5;
  if (plan.hasAxis) {
    for (var k = 0; k < 3; k += 1) {
      write(String(item.axis[k]), 5, lineTop + (lineHeight * k) / 2 + plan.size / 3 + (k === 0 ? 2 : k === 2 ? -2 : 0), plan.left - 9, DIM);
      colour(GRID);
      mgraphics.rectangle(plan.left, Math.round(lineTop + (lineHeight * k) / 2), plan.width, 1);
      mgraphics.fill();
    }
  }
  drawLine(item, plan.left, lineTop, plan.width, lineHeight);
  if (!isOver) return;
  colour(TEXT);
  mgraphics.rectangle(Math.round(plan.left + (over.column / item.texts.length) * plan.width), lineTop, 1, lineHeight);
  mgraphics.fill();
}

/** Two corners that point outwards, or inwards when the device is wide. */
function drawExpand(width, isLarge) {
  var x = width - 13;
  var y = 3;
  colour(BACK);
  mgraphics.rectangle(x - 2, 0, 15, 13);
  mgraphics.fill();
  colour(TEXT);
  mgraphics.set_line_width(1);
  if (isLarge) {
    mgraphics.move_to(x + 5, y); mgraphics.line_to(x + 5, y + 4); mgraphics.line_to(x + 9, y + 4);
    mgraphics.stroke();
    mgraphics.move_to(x, y + 6); mgraphics.line_to(x + 4, y + 6); mgraphics.line_to(x + 4, y + 10);
    mgraphics.stroke();
    return;
  }
  mgraphics.move_to(x + 4, y + 0.5); mgraphics.line_to(x + 8.5, y + 0.5); mgraphics.line_to(x + 8.5, y + 5);
  mgraphics.stroke();
  mgraphics.move_to(x + 0.5, y + 4); mgraphics.line_to(x + 0.5, y + 8.5); mgraphics.line_to(x + 5, y + 8.5);
  mgraphics.stroke();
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
  if (!said.isQuestion) return;
  var buttons = answerButtons();
  for (var k = 0; k < buttons.length; k += 1) {
    var top = height - BUTTON_HEIGHT - 6;
    colour(k === 1 ? WAITING : GRID);
    mgraphics.rectangle(buttons[k].left, top, buttons[k].width, BUTTON_HEIGHT);
    mgraphics.fill();
    var room = (buttons[k].width - widthOf(buttons[k].text)) / 2;
    write(buttons[k].text, buttons[k].left + room, top + BUTTON_HEIGHT / 2 + 3, buttons[k].width, k === 1 ? BACK : TEXT);
  }
}

/** A line at each bar, or at each 2nd, 4th or later one where numbers would touch. The numbers are under the lines. */
function drawBars(plan, height) {
  var least = plan.isLarge ? 26 : 16;
  var step = 1;
  while ((step / bars) * plan.width < least && step < bars) step *= 2;
  var end = height - plan.bottom;
  for (var bar = 0; bar < bars; bar += step) {
    var x = Math.round(plan.left + (bar / bars) * plan.width);
    colour(GRID);
    mgraphics.rectangle(x, plan.top, 1, end - plan.top);
    mgraphics.fill();
    write(String(bar + 1), x + 1, height - (plan.isLarge ? 4 : 3), least, DIM);
  }
}

function drawLine(item, left, top, width, height) {
  var values = item.values;
  colour(item.isWritten ? WRITTEN : WAITING);
  mgraphics.set_line_width(mgraphics.size[0] > 400 ? 1.5 : 1);
  for (var i = 0; i < values.length; i += 1) {
    // The first value of a column stands at its start and the second at its end, so that there are no stairs in a slope.
    var x = left + ((i % 2 ? i + 1 : i) / values.length) * width;
    var y = top + (1 - values[i] / TOP) * height;
    if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y);
  }
  mgraphics.stroke();
}
