// Reads the control surface's answer to a ppal-update-clip call with `envelopes`.
// The answer has a count of written lines and one `detail` text that mixes notes and failures.
// The texts are in remote-script/Curve/envelopes.py and arrangement.py.

/** What is said about a line that was written. */
const NOTES = [/^re-enabled its automation/];
/** The clip itself was changed, not only its automation. */
const CLIP_DAMAGE = /couldn't put the clip back|left a copy of the clip parked/;
/** The write failed after the old automation was removed, or half-way. Not used for the Arrangement, where only a scratch clip is affected. */
const ENVELOPE_DAMAGE = /old automation was lost|may be partly written/;

const PLAIN = [
  [ENVELOPE_DAMAGE, 'Live stopped in the middle of this write, and the automation this parameter had in the clip may be lost. Use Undo now to get it back.'],
  [/Lock Envelopes/, 'Live did not keep this automation. In Live\'s Options menu, check that Lock Envelopes has no tick, then write again. If it has none, press Report a problem in Curve.'],
  [/did not answer in time|may (?:still )?have landed|may or may not be/, 'Live did not answer in time. The automation may be there or not. Look at the clip in Live before you write again.'],
  [/out of time|ran out/i, 'There was not enough time to write this. Write again with fewer lanes.'],
  [/disabled or controlled by a macro/, 'This parameter is turned off, or a rack macro controls it. Automate the macro instead.'],
  [/12\.4/, 'This needs Ableton Live 12.4 or later. Update Live, then write again.'],
  [/too many to send|too many points/, 'The curve has too many points. Lower Density, then write again.'],
  [/unwarped|warping/, 'Warp is off for this audio clip. Turn Warp on, then write again.'],
  [/no Live object with id/, 'The parameter is not in Live any more. Pick it again.'],
  [/not on the clip's track/, 'The parameter is now on another track. Pick it again.'],
  [/did not start this/, 'Live was busy, so nothing was changed. If Live shows a question or a warning, answer it. Then try again.'],
];

/** @param {unknown} reason text from the control surface @returns {string} */
export function plainReason(reason) {
  const text = String(reason ?? '').trim();
  const known = PLAIN.find(([pattern]) => pattern.test(text));
  if (known) return known[1];
  return text ? `Live answered: ${text}` : 'Live gave no reason.';
}

/**
 * @param {unknown} answer the `result` of the call
 * @param {string[]} targets what stands before the colon in each line, in order
 * @returns {{lines:{ok:boolean, reason:string|null}[], written:number, stalled:boolean, damaged:boolean, warnings:string[]}}
 *   damaged: something in the Set may have changed even if nothing was written
 */
export function readEnvelopeAnswer(answer, targets) {
  const { detail } = (Array.isArray(answer) ? answer[0] : answer) ?? {};
  const damaged = CLIP_DAMAGE.test(detail) || (ENVELOPE_DAMAGE.test(detail) && !/lane are unchanged/.test(detail));
  return { ...readLines(answer, targets), damaged };
}

function readLines(answer, targets) {
  const entry = Array.isArray(answer) ? answer[0] : answer;
  const detail = typeof entry?.detail === 'string' ? entry.detail : '';
  const all = (reason) => targets.map(() => ({ ok: false, reason }));
  const stalled = /did not answer in time|may (?:still )?have landed|may or may not be/.test(detail);
  const count = entry?.envelopes;
  const warnings = [];

  if (CLIP_DAMAGE.test(detail)) {
    warnings.push(`The clip needs attention in Live. Use Undo now, or repair it by hand. Live answered: ${detail}`);
  }
  if (entry?.ok === false || typeof count !== 'number') {
    const reason = typeof count === 'string' ? count : detail;
    return { lines: all(plainReason(reason)), written: 0, stalled, warnings };
  }
  if (/couldn't put the clip back/.test(detail)) {
    return { lines: all('The automation was written, but the clip could not be put back in its place.'), written: count, stalled, warnings };
  }

  const said = targets.map((target) => lineDetail(detail, target));
  const failure = (text) => (text && !NOTES.some((note) => note.test(text)) ? text : null);
  if (count === 0) {
    const lines = said.map((text) => ({ ok: false, reason: plainReason(failure(text) ?? detail) }));
    return { lines, written: 0, stalled, warnings };
  }
  if (count === targets.length) {
    said.filter(Boolean).forEach((note) => warnings.push(plainNote(note)));
    const rest = withoutLines(detail);
    if (rest && !warnings.some((text) => text.includes(rest))) warnings.push(`Live answered: ${rest}`);
    return { lines: targets.map(() => ({ ok: true, reason: null })), written: count, stalled, warnings };
  }

  const left = /envelopes not written[^:]*?(?:re-run for |: )(.*)$/.exec(detail)?.[1] ?? '';
  const lines = targets.map((target, i) => {
    if (left.includes(`"${target}"`)) return { ok: false, reason: 'Not written, because Live stopped answering before this lane.' };
    const reason = failure(said[i]);
    return reason ? { ok: false, reason: plainReason(reason) } : { ok: true, reason: null };
  });
  if (lines.filter((line) => line.ok).length === count) return { lines, written: count, stalled, warnings };
  // The text does not say which lines failed, so none may be reported as written.
  return {
    lines: all(`Only ${count} of ${targets.length} lanes were written, and it is not clear which. Look at the clip in Live. ${plainReason(detail)}`),
    written: count, stalled, warnings,
  };
}

/** What the detail says about one line: `envelope "472": text`, up to the next line's part. */
function lineDetail(detail, target) {
  const marker = `envelope "${target}": `;
  const start = detail.indexOf(marker);
  if (start < 0) return null;
  const rest = detail.slice(start + marker.length);
  const end = rest.search(/; (?:envelope "|envelopes not written)/);
  return end < 0 ? rest : rest.slice(0, end);
}

function withoutLines(detail) {
  const start = detail.search(/envelope "/);
  return (start < 0 ? detail : detail.slice(0, start)).replace(/;\s*$/, '').trim();
}

function plainNote(note) {
  if (/^re-enabled/.test(note)) return 'The parameter had been moved by hand, which turns its automation off. Its automation is on again.';
  return `Live answered: ${note}`;
}
