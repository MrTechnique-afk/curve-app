// Works out which clips a session is written to. Pure: it reads nothing and changes nothing.
import { slice } from '../engine/curve.mjs';
import { toNotation } from '../engine/notation.mjs';

/**
 * @typedef {{num:number, den:number}} Meter
 * @typedef {{id:string, name:string, kind:'midi'|'audio', startBeat:number, lengthBeats:number,
 *   meter:Meter, warped:boolean}} SlotClip startBeat is where the clip's loop starts, inside the clip
 * @typedef {{id:string, name:string, kind:'midi'|'audio', startBeat:number, endBeat:number,
 *   meter:Meter}} ArrangementClip startBeat and endBeat are song positions
 * @typedef {{id:string, path:string, name:string, kind:'midi'|'audio'|'group'|'return'|'main', frozen:boolean,
 *   slotClip?:SlotClip|null, clips?:ArrangementClip[]}} TrackState
 * @typedef {{id:string, min:number, max:number, quantized:boolean, problem:string|null}} TargetState
 * @typedef {{meter:Meter, sceneCount:number, tracks:Record<string,TrackState>,
 *   targets:Record<string,TargetState>}} LiveState tracks by path, targets by lane id
 *
 * @typedef {{laneId:string, target:object, text:string}} Line one line of the `envelopes` in a request
 * @typedef {{action:'create-clip'|'write'|'split', tool:string, trackPath:string, trackId:string, trackName:string,
 *   where:string, label:string, laneIds:string[], args:object, startBeat:number, endBeat:number,
 *   lines?:Line[], clipKind?:'midi'|'audio', needsSplit?:boolean, cuts?:number[]}} Step
 * @typedef {{steps:Step[], notes:string[], needsConfirm:string[],
 *   blocked:{laneId:string, reason:string}[], noClip:{laneIds:string[], start:number, end:number}[], destination:object, meter:Meter}} Plan
 */

/** Two positions closer than this are the same place. */
export const SAME_BEAT = 0.001;
/** A shorter empty stretch does not get a clip of its own. */
const SMALLEST_GAP = 1 / 16;
/** The text for one write. Live stands still during a write, so many lanes go into several. */
const MAX_CALL_BYTES = 28000;
/** The control surface takes this many for one parameter. */
const MAX_POINTS = 1000;
const MICRO = 1e6;

/**
 * A song position as `bar|beat`, exact to a millionth of a beat.
 * @param {number} beats quarter notes
 * @param {Meter} meter
 * @param {'nearest'|'up'|'down'} [rounding]
 */
export function positionText(beats, meter, rounding = 'nearest') {
  const micro = toMicro((beats * meter.den) / 4, rounding);
  const barMicro = meter.num * MICRO;
  const bar = Math.floor(micro / barMicro);
  return `${bar + 1}|${decimal((micro - bar * barMicro) / MICRO + 1)}`;
}

/**
 * A length as text: `4bar`, or `n6.5/4` for 6.5 quarter notes.
 * @param {number} beats
 * @param {Meter} meter
 */
export function lengthText(beats, meter) {
  const barBeats = (meter.num * 4) / meter.den;
  const bars = Math.round(beats / barBeats);
  if (bars > 0 && Math.abs(bars * barBeats - beats) < 1e-9) return `${bars}bar`;
  return `n${decimal(toMicro(beats, 'down') / MICRO)}/4`;
}

function toMicro(value, rounding) {
  // The small allowance keeps floating-point noise from moving a clean position.
  if (rounding === 'up') return Math.ceil(value * MICRO - 1e-3);
  if (rounding === 'down') return Math.floor(value * MICRO + 1e-3);
  return Math.round(value * MICRO);
}

function decimal(value) {
  return value.toFixed(6).replace(/\.?0+$/, '');
}

/** @param {number} beats @param {Meter} meter @returns {string} `bar 5`, or `bar 5, beat 2.5` */
export function placeText(beats, meter) {
  const [bar, beat] = positionText(beats, meter).split('|');
  return beat === '1' ? `bar ${bar}` : `bar ${bar}, beat ${Number(Number(beat).toFixed(2))}`;
}

function lengthWords(beats, meter) {
  const bars = Number((beats / ((meter.num * 4) / meter.den)).toFixed(2));
  return `${bars} ${bars === 1 ? 'bar' : 'bars'}`;
}

const REPLACED_IN_CLIP = 'If a parameter already had automation in the clip, all of it is replaced, including any part that the curve does not cover.';
const REPLACED_IN_PLACE = 'If a parameter already had automation in the same place, it is replaced.';
const GENERAL_ARRANGEMENT = [
  'Arrangement automation belongs to the track. If you move a clip later, its automation stays where it was.',
  'If nothing changes in Live after writing, turn off Options > Lock Envelopes in Live and write again.',
];
/** True for a note that is the same for every write, and so says nothing about this one. */
export const isGeneralNote = (text) => [REPLACED_IN_CLIP, REPLACED_IN_PLACE, ...GENERAL_ARRANGEMENT].includes(text);

/**
 * @param {object} session
 * @param {LiveState} live
 * @returns {Plan}
 */
export function makePlan(session, live) {
  const plan = {
    steps: [], notes: [], needsConfirm: [], blocked: [],
    // The clips that have to be cut, as in `needsConfirm`: {clipId, name, at}.
    splits: [],
    // Lanes whose control has automation in Live that a write in the Arrangement may replace, and nothing in Curve can put back.
    mayReplace: [],
    // Bars of the lanes, in beats from their start, where an audio track has no clip that could hold automation.
    noClip: [],
    destination: session.destination, meter: live.meter,
  };
  const block = (lane, reason) => plan.blocked.push({ laneId: lane.id, reason });
  const planTrack = session.destination.kind === 'arrangement' ? planArrangement : planSlot;
  for (const [trackPath, lanes] of lanesByTrack(session.lanes)) {
    const track = live.tracks[trackPath];
    const reason = trackProblem(track, lanes[0].target);
    if (reason) {
      lanes.forEach((lane) => block(lane, reason));
      continue;
    }
    const usable = usableLanes(lanes, track, live, block);
    if (usable.length) planTrack({ plan, session, live, track, lanes: usable, block });
  }
  const isNew = (where) => plan.steps.some((step) => step.action === 'create-clip' && step.where === where);
  if (plan.steps.some((step) => step.action === 'write' && !(session.destination.kind === 'session' && isNew(step.where)))) {
    // In a Session clip Live keeps one envelope per parameter, and a write replaces all of it.
    plan.notes.push(session.destination.kind === 'session'
      ? REPLACED_IN_CLIP : REPLACED_IN_PLACE);
  }
  if (session.destination.kind === 'arrangement') {
    plan.mayReplace = [...new Set(plan.steps.filter((step) => step.action === 'write').flatMap((step) => step.laneIds))].filter((id) => live.targets[id].automated);
  }
  if (plan.steps.length === 0 && plan.blocked.length === 0) {
    plan.notes.push('There is nothing to write. Add a parameter, or turn a lane on.');
  }
  return plan;
}

function lanesByTrack(lanes) {
  const groups = new Map();
  for (const lane of lanes) {
    if (lane.on === false) continue;
    const path = lane.target.trackPath;
    groups.set(path, [...(groups.get(path) ?? []), lane]);
  }
  return groups;
}

function trackProblem(track, target) {
  const name = track?.name ?? target.trackName;
  if (/^rt/.test(target.trackPath) || track?.kind === 'return') {
    return `"${name}" is a return track. Curve writes automation into clips, and return tracks have none. Automate the send on another track instead.`;
  }
  if (target.trackPath === 'mt' || track?.kind === 'main') {
    return 'The Main track and the tempo cannot be automated from here, because the Main track has no clips. Draw this automation in Live.';
  }
  if (!track) return `The track "${name}" is not in this Live Set any more. Pick the parameter again.`;
  if (track.kind === 'group') {
    return `"${name}" is a group track, and group tracks have no clips of their own. Pick a parameter on a track inside the group.`;
  }
  if (track.frozen) return `The track "${name}" is frozen. Unfreeze it in Live, then write again.`;
  return null;
}

/** The lanes that can be written, each with the parameter's range as Live has it now. */
function usableLanes(lanes, track, live, block) {
  const taken = new Set();
  const usable = [];
  for (const lane of lanes) {
    const state = live.targets[lane.id];
    const { paramName } = lane.target;
    if (track.name !== lane.target.trackName || (lane.target.trackId && track.id !== lane.target.trackId)) {
      block(lane, `The track "${lane.target.trackName}" was moved or renamed in Live, or another Set is open. Find the parameters in Live again, or pick "${paramName}" again.`);
    } else if (!state || state.problem) {
      block(lane, state?.problem ?? `Curve could not find "${paramName}" in Live. Pick the parameter again.`);
    } else if (!lane.points?.length) {
      block(lane, `The lane for "${paramName}" is empty. Reroll it or draw something first.`);
    } else if (taken.has(state.id)) {
      block(lane, `"${paramName}" is in the list twice. Turn one of the two lanes off.`);
    } else {
      taken.add(state.id);
      const { min, max, quantized } = state;
      usable.push({ ...lane, target: { ...lane.target, min, max, quantized } });
    }
  }
  return usable;
}

// --- Session clips ---

function planSlot({ plan, session, live, track, lanes, block }) {
  const { scene } = session.destination;
  const where = `${track.path}/s${scene}`;
  const label = `${track.name}, scene ${scene + 1}`;
  const clip = track.slotClip;
  const reason = slotProblem(track, clip, scene, live.sceneCount);
  if (reason) {
    lanes.forEach((lane) => block(lane, reason));
    return;
  }
  const span = clip
    ? { startBeat: clip.startBeat, endBeat: clip.startBeat + clip.lengthBeats }
    : { startBeat: 0, endBeat: session.lengthBeats };
  const place = { track, where, label, ...span, clipKind: clip?.kind ?? 'midi', clipId: clip?.id, clipMeter: clip?.meter };
  const length = span.endBeat - span.startBeat;
  const cut = length < session.lengthBeats - SAME_BEAT;
  const pointsFor = (lane) => (cut ? slice(lane.points, 0, length) : lane.points)
    .map((p) => ({ ...p, t: p.t + span.startBeat }));
  const writes = writeSteps({ block, lanes, place, pointsFor, meter: clip?.meter ?? session.meter });
  if (!writes.length) return;
  if (!clip) {
    plan.steps.push(createStep(place, writes, { path: where, lengthBeats: session.lengthBeats, meter: session.meter }));
    if (scene >= live.sceneCount) {
      plan.notes.push(`Scene ${scene + 1} does not exist yet. It will be added.`);
      plan.addsScene = true;
    }
  }
  if (Math.abs(length - session.lengthBeats) > SAME_BEAT) {
    const name = clip.name ? `the clip "${clip.name}"` : 'the clip';
    const sizes = `${label}: ${name} is ${lengthWords(length, clip.meter)} long and the curve is ${lengthWords(session.lengthBeats, session.meter)}.`;
    plan.notes.push(cut
      ? `${sizes} Only the first ${lengthWords(length, clip.meter)} of the curve are used.`
      : `${sizes} After the curve ends, the last value stays until the clip loops.`);
  }
  plan.steps.push(...writes);
}

function slotProblem(track, clip, scene, sceneCount) {
  if (scene > sceneCount) {
    return `This Set has ${sceneCount} ${sceneCount === 1 ? 'scene' : 'scenes'}, so there is no scene ${scene + 1}. Pick another scene.`;
  }
  if (!clip) {
    return track.kind === 'audio'
      ? `"${track.name}" is an audio track with no clip in scene ${scene + 1}. Put an audio clip there in Live, then write again.`
      : null;
  }
  if (clip.kind === 'audio' && !clip.warped) {
    return `Warp is off for the audio clip on "${track.name}", and Live does not play automation in an unwarped clip. Turn Warp on for that clip, then write again.`;
  }
  if (clip.startBeat < 0) {
    return `The clip on "${track.name}" starts before its position 1.1.1, where automation cannot be written. Move its start to 1.1.1 or later.`;
  }
  return null;
}

// --- Arrangement clips ---

const MIXER_CONTROL = /^(?:volume|pan|send\d+)$/;

/**
 * A MIDI track without an instrument has no sound, and so no mixer controls in Live. Live's API still has them,
 * but there their automation belongs to the clips: it goes when the clip that brought it is removed, as every write does.
 */
function withoutSilentMixer(lanes, track, block) {
  if (track.kind !== 'midi' || !track.silent) return lanes;
  const isMixer = ({ target }) => MIXER_CONTROL.test(target.key.split('/').slice(1).join('/'));
  lanes.filter(isMixer).forEach((lane) => {
    block(lane, `"${track.name}" has no instrument, so Live has no ${lane.target.paramName} to automate there. Add an instrument to the track, then write again.`);
  });
  return lanes.filter((lane) => !isMixer(lane));
}

function planArrangement({ plan, session, live, track, lanes: wanted, block }) {
  const lanes = withoutSilentMixer(wanted, track, block);
  if (!lanes.length) return;
  const from = session.destination.startBeat;
  const to = from + session.lengthBeats;
  const { meter } = live;
  const { pieces, gaps } = cover(track.clips ?? [], from, to);
  const placeFor = ({ startBeat, endBeat }) => ({
    track, startBeat, endBeat,
    where: `${track.path}[${positionText(startBeat, meter)}]`,
    label: `${track.name}, ${placeText(startBeat, meter)} to ${placeText(endBeat, meter)}`,
  });

  if (track.kind === 'audio') {
    const laneIds = lanes.map((lane) => lane.id);
    plan.noClip.push(...gaps.map((gap) => ({ laneIds, start: gap.startBeat - from, end: gap.endBeat - from })));
  }
  if (track.kind === 'audio' && pieces.length === 0) {
    const reason = `"${track.name}" has no audio clip between ${placeText(from, meter)} and ${placeText(to, meter)}. Put an audio clip there in Live, then write again.`;
    lanes.forEach((lane) => block(lane, reason));
    return;
  }

  const places = pieces.map((piece) => ({ ...piece, clipKind: piece.clip.kind, clipMeter: piece.clip.meter }));
  for (const gap of gaps) {
    if (track.kind === 'audio') {
      plan.notes.push(`${placeFor(gap).label}: there is no audio clip here, so no automation is written to this part.`);
      continue;
    }
    places.push({ ...gap, clipKind: 'midi', clipMeter: session.meter, cuts: [], created: insideGap(gap, meter) });
  }

  places.sort((a, b) => a.startBeat - b.startBeat);
  const before = [];
  const writes = [];
  for (const piece of places) {
    const needsSplit = piece.cuts.length > 0;
    const place = {
      ...placeFor(piece), clipKind: piece.clipKind, clipMeter: piece.clipMeter, needsSplit,
      // A split gives its pieces new ids.
      clipId: needsSplit ? undefined : piece.clip?.id,
    };
    if (piece.created) place.where = `${track.path}[${piece.created.text}]`;
    const whole = piece.startBeat === from && piece.endBeat === to;
    const pointsFor = (lane) => (whole ? lane.points : slice(lane.points, piece.startBeat - from, piece.endBeat - from));
    const steps = writeSteps({ block, lanes, place, pointsFor, meter: piece.clipMeter });
    // A clip is only split or made when something can be written into it.
    if (!steps.length) continue;
    if (piece.cuts.length) before.push(splitStep({ plan, track, writes: steps, clip: piece.clip, cuts: piece.cuts, meter }));
    if (piece.created) {
      before.push(createStep(place, steps, { path: place.where, lengthBeats: piece.created.lengthBeats, meter: session.meter }));
    }
    writes.push(...steps);
  }
  plan.steps.push(...before, ...writes);
  GENERAL_ARRANGEMENT.forEach((text) => addOnce(plan.notes, text));
}

function addOnce(list, text) {
  if (!list.includes(text)) list.push(text);
}

/** Which clips lie in the range, where they must be cut, and what is empty between them. */
function cover(clips, from, to) {
  const pieces = [];
  const gaps = [];
  let end = from;
  const addGap = (startBeat, endBeat) => {
    if (endBeat - startBeat >= SMALLEST_GAP) gaps.push({ startBeat, endBeat });
  };
  for (const clip of [...clips].sort((a, b) => a.startBeat - b.startBeat)) {
    const startBeat = Math.abs(clip.startBeat - from) < SAME_BEAT ? from : Math.max(clip.startBeat, from);
    const endBeat = Math.abs(clip.endBeat - to) < SAME_BEAT ? to : Math.min(clip.endBeat, to);
    if (endBeat - startBeat < SAME_BEAT) continue;
    const cuts = [];
    if (clip.startBeat < from - SAME_BEAT) cuts.push(from);
    if (clip.endBeat > to + SAME_BEAT) cuts.push(to);
    addGap(end, startBeat);
    pieces.push({ clip, startBeat, endBeat, cuts });
    end = endBeat;
  }
  addGap(end, to);
  return { pieces, gaps };
}

/**
 * Where a new clip goes in an empty stretch. Rounded inwards, because Live shortens
 * a clip that a new one overlaps, even by a millionth of a beat.
 */
function insideGap({ startBeat, endBeat }, meter) {
  const start = (toMicro((startBeat * meter.den) / 4, 'up') / MICRO) * (4 / meter.den);
  return {
    text: positionText(startBeat, meter, 'up'),
    lengthBeats: toMicro(endBeat - start, 'down') / MICRO,
  };
}

function splitStep({ plan, track, writes, clip, cuts, meter }) {
  const name = clip.name ? `the clip "${clip.name}"` : 'a clip';
  const span = `${placeText(clip.startBeat, meter)} to ${placeText(clip.endBeat, meter)}`;
  const at = cuts.map((cut) => placeText(cut, meter)).join(' and at ');
  plan.splits.push({ clipId: clip.id, name: clip.name ?? '', at });
  plan.needsConfirm.push(`${track.name}: ${name} (${span}) is partly outside the range. Curve has to split it at ${at}, which makes ${cuts.length + 1} clips from it. The notes and the sound stay. Automation that these controls have there is replaced.`);
  const where = `${track.path}[${positionText(clip.startBeat, meter)}]`;
  return {
    action: 'split', tool: 'ppal-update-clip',
    trackPath: track.path, trackId: track.id, trackName: track.name, where, label: `${track.name}, ${span}`,
    laneIds: writes.flatMap((step) => step.laneIds),
    startBeat: clip.startBeat, endBeat: clip.endBeat, clipKind: clip.kind, clipId: clip.id, cuts,
    args: { path: where, arrangementSplit: cuts.map((cut) => positionText(cut, meter)).join(', ') },
  };
}

// --- Steps ---

function createStep(place, writes, { path, lengthBeats, meter }) {
  const { track, where, label, startBeat, endBeat } = place;
  return {
    action: 'create-clip', tool: 'ppal-create-clip',
    trackPath: track.path, trackId: track.id, trackName: track.name, where, label,
    laneIds: writes.flatMap((step) => step.laneIds), startBeat, endBeat, clipKind: 'midi',
    args: {
      path, name: 'Curve', length: lengthText(lengthBeats, meter),
      timeSignature: `${meter.num}/${meter.den}`, looping: true,
    },
  };
}

/** The calls that write the lanes into one clip. Empty when no lane fits. */
function writeSteps({ block, lanes, place, pointsFor, meter }) {
  const lines = [];
  for (const lane of lanes) {
    const points = steppedPoints(pointsFor(lane), lane.target.quantized);
    if (points.length > MAX_POINTS) {
      block(lane, `${place.label}: the curve for "${lane.target.paramName}" has ${points.length} points, and ${MAX_POINTS} fit in one clip. Lower Density, or write to shorter clips.`);
      continue;
    }
    const text = `${lane.target.writeTarget}: ${toNotation(points, lane.target, meter)}`;
    lines.push({ laneId: lane.id, target: lane.target, text });
  }
  const { track, where, label, startBeat, endBeat, clipKind, clipId, clipMeter, needsSplit = false } = place;
  return groupBySize(lines).map((group) => ({
    action: 'write', tool: 'ppal-update-clip',
    trackPath: track.path, trackId: track.id, trackName: track.name, where, label,
    laneIds: group.map((line) => line.laneId), startBeat, endBeat, clipKind, clipId, clipMeter, needsSplit, lines: group,
    args: { path: where, envelopes: envelopesText(group) },
  }));
}

/** @param {Line[]} lines @returns {string} */
export function envelopesText(lines) {
  return lines.map((line) => line.text).join('\n');
}

function steppedPoints(points, quantized) {
  if (!quantized) return points;
  return points.map((p, i) => (i === 0 ? { t: p.t, v: p.v, join: 'line' } : { t: p.t, v: p.v, join: 'hold' }));
}

function groupBySize(lines) {
  const groups = [];
  let size = Infinity;
  for (const line of lines) {
    if (size + line.text.length > MAX_CALL_BYTES) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1).push(line);
    size += line.text.length + 2;
  }
  return groups;
}
