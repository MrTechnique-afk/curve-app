// The text of a problem report, and what is taken out of it. Curve sends it nowhere: the user reads it, then copies or saves it.
// The page and the server both use this file.

const HIDDEN_KEY = '(key removed)';
const HIDDEN_PATH = '(path removed)';
const LANES_LINE = '--- Lanes, for Session > Import file in Curve ---';
const MOST_EVENTS = 60;
const MAX_EVENT_LENGTH = 2500;
const MAX_KEPT_LENGTH = 5000;
/** One letter or only digits, such as a track named 1. It says nothing, and hiding it would also change other numbers in the report. */
const TOO_SHORT = /^(?:.|\d+)$/su;

/**
 * Takes out access keys. Any run of 32 or more letters, digits, _ and - counts as one, because Curve also accepts keys without GitHub's prefix.
 * @param {string} text
 */
export function hideKeys(text) {
  return text
    .replace(/\b(?:gh[a-z]_|github_pat_)\w*/gi, HIDDEN_KEY)
    .replace(/\b(bearer|token|basic)(\s+|\s*[:=]\s*)["']?[\w.~+/=-]{12,}/gi, `$1 ${HIDDEN_KEY}`)
    .replace(/(\/\/)[^\s/@]+@/g, `$1${HIDDEN_KEY}@`)
    .replace(/[\w-]{32,}/g, (run) => (/^[-_]+$/.test(run) ? run : HIDDEN_KEY));
}

/**
 * Takes out file paths and the name of the user's account. Paths inside Curve's own folders keep the part that says which file of Curve it is.
 * @param {string} text
 * @param {{folders?:[string, string][], user?:string}} [known] `folders`: a folder and what to write instead, the longest first
 */
export function hidePaths(text, { folders = [], user = '' } = {}) {
  let result = text;
  for (const [folder, label] of folders) result = result.replaceAll(folder, label);
  result = result
    // A path in quotes can have spaces, and ends at the quote. Without quotes nothing says where it ends, so the rest of the line goes too.
    .replace(/(["'`])(?:file:\/\/|~?\/|~?\\|[a-z]:[\\/])[^\n]*?\1/gi, `$1${HIDDEN_PATH}$1`)
    .replace(/(?:file:\/\/)?\/(?:Users|Volumes|home|root|private|tmp|var|opt|mnt|Applications|Library)\/[^\n]*/g, HIDDEN_PATH)
    .replace(/(?:file:\/\/\/)?\b[a-z]:(?:\\|\/(?!\/))[^\n]*/gi, HIDDEN_PATH);
  return user.length > 1 ? result.replace(wholeWord(user), '(user)') : result;
}

const wholeWord = (word, flags = 'giu') => new RegExp(`(?<![\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, flags);

/**
 * Gives each name from the Set a neutral one, the same everywhere in the report, so that two tracks can still be told apart.
 * @param {{kind:string, name:unknown}[]} names
 * @returns {{one:(kind:string, name:string) => string, text:(text:string) => string}}
 */
export function createNameHider(names) {
  const given = new Map();
  /** The choices of a stepped control, such as Off and On, are ordinary words, so they are only replaced in the lanes. */
  const choices = new Set();
  const counts = new Map();
  const add = (kind, name) => {
    if (typeof name !== 'string' || !name.trim()) return name;
    if (!given.has(name)) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      given.set(name, `${kind} ${counts.get(kind)}`);
      if (kind === 'Choice') choices.add(name);
    }
    if (kind !== 'Choice') choices.delete(name);
    return given.get(name);
  };
  names.forEach(({ kind, name }) => add(kind, name));
  return {
    one: add,
    text(text) {
      const words = [...given.keys()].filter((name) => !TOO_SHORT.test(name) && !choices.has(name)).sort((a, b) => b.length - a.length);
      // All in one pass, so that a name is not looked for inside a name that was just given.
      const known = words.length
        ? text.replace(new RegExp(words.map((name) => wholeWord(name).source).join('|'), 'gu'), (name) => `“${given.get(name)}”`) : text;
      // Names that Curve did not know about, such as those of clips, stand in quotes in its messages.
      return known.replace(/"([^"\n]*)"|“+([^”\n]*)”+/g, (whole, a, b) => {
        const inside = (a ?? b).replace(/[“”]/g, '');
        return [...given.values()].includes(inside) ? `“${inside}”` : /^\d*$/.test(inside) ? whole : '“(name removed)”';
      });
    },
  };
}

/** Every name in a session. @returns {{kind:string, name:unknown}[]} */
export function namesIn(session) {
  return [
    { kind: 'Session', name: session.name },
    ...session.lanes.flatMap(({ target, loaded }) => [
      { kind: 'Clip', name: loaded?.clipName },
      { kind: 'Track', name: target.trackName }, { kind: 'Device', name: target.deviceName }, { kind: 'Control', name: target.paramName },
      ...(target.valueItems ?? []).map((name) => ({ kind: 'Choice', name })),
    ]),
    ...(session.song?.parts ?? []).map(({ name }) => ({ kind: 'Part', name })),
  ];
}

/** A copy of the session with other names. Everything that decides how the lines look stays. */
export function renameSession(session, { one }) {
  const { song } = session;
  return {
    ...session,
    name: one('Session', session.name),
    lanes: session.lanes.map((lane) => ({
      ...lane,
      ...(lane.loaded && { loaded: { ...lane.loaded, clipName: one('Clip', lane.loaded.clipName) } }),
      target: {
        ...lane.target,
        trackName: one('Track', lane.target.trackName),
        deviceName: one('Device', lane.target.deviceName),
        paramName: one('Control', lane.target.paramName),
        valueItems: lane.target.valueItems?.map((name) => one('Choice', name)) ?? null,
      },
    })),
    ...(song?.parts && { song: { ...song, parts: song.parts.map((part) => (part.name ? { ...part, name: one('Part', part.name) } : part)) } }),
  };
}

/**
 * Remembers the last things that happened. The same thing several times in a row is kept once, with a count.
 * @param {{now?:() => Date}} [options]
 */
export function createEventList({ now = () => new Date() } = {}) {
  let events = [];
  return {
    add(kind, text) {
      const short = String(text ?? '').trim().slice(0, MAX_KEPT_LENGTH);
      if (!short) return;
      const last = events.at(-1);
      if (last?.kind === kind && last.text === short) events[events.length - 1] = { ...last, times: last.times + 1 };
      else events = [...events, { at: now(), kind, text: short, times: 1 }].slice(-MOST_EVENTS);
    },
    all: () => events,
  };
}

/** Notes every request to Live that failed. @param {Function} call @param {(kind:string, text:string) => void} note */
export function noteFailures(call, note) {
  return async (tool, args, options) => {
    const from = Date.now();
    const failed = (why) => note('Live', `${tool} failed after ${((Date.now() - from) / 1000).toFixed(1)} s: ${why}`);
    try {
      const answer = await call(tool, args, options);
      if (answer?.isError || answer?.errorCode) failed(typeof answer.result === 'string' ? answer.result : answer.error ?? 'no reason given');
      return answer;
    } catch (error) {
      failed([error?.code, error?.message].filter(Boolean).join(', '));
      throw error;
    }
  };
}

const two = (number) => String(number).padStart(2, '0');
const clock = (at) => [at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join(':');
export const dayAndTime = (at) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;

/**
 * @param {{at:Date, description:string, facts:[string, unknown][], events:object[], steps:string[], log:string[], session:object|null, names:{kind:string, name:unknown}[]}} what
 *   `names`: names from the Set that are not in the session, such as those of its other tracks
 * @param {{withNames:boolean, withLanes:boolean}} choices
 * @returns {string}
 */
export function buildReport({ at, description, facts, events, steps, log, session, names }, { withNames, withLanes }) {
  const hider = createNameHider([...(session ? namesIn(session) : []), ...names]);
  const plain = withNames ? (text) => text : hider.text;
  // Cut after names, paths and keys are out, because half of one would not be recognised.
  const short = (line) => { const clean = hideKeys(hidePaths(plain(line))); return clean.length > MAX_EVENT_LENGTH ? `${clean.slice(0, MAX_EVENT_LENGTH)}…` : clean; };
  const list = (lines, none) => (lines.length ? lines.map((line) => `- ${short(line)}`) : [none]);
  const text = [
    'Curve problem report', `Made on ${dayAndTime(at)}`,
    '', 'WHAT HAPPENED', description.trim() || '(nothing was written here)',
    '', 'VERSIONS AND SETTINGS', ...facts.filter(([, value]) => value !== null && value !== undefined && value !== '').map(([name, value]) => `${name}: ${plain(String(value))}`),
    '', 'MESSAGES AND ERRORS, NEWEST LAST', ...list(events.map((e) => `${clock(e.at)} ${e.kind}: ${e.text}${e.times > 1 ? ` (${e.times} times)` : ''}`), 'None.'),
    '', 'LAST CHANGES IN CURVE, NEWEST FIRST', ...list(steps, 'None.'),
    '', 'LOG OF CURVE', ...(log.length ? log.map(plain) : ['Empty.']),
  ].join('\n');
  const lanes = session && withLanes ? `\n\n${LANES_LINE}\n${JSON.stringify(withNames ? session : renameSession(session, hider))}` : '';
  // Last, so that a key is taken out wherever it is, also from what the user typed. The lanes have no paths, and must stay readable for Curve.
  return `${hideKeys(hidePaths(text) + lanes)}\n`;
}

/** The session in a report, or the text itself when it is not a report. @param {string} text */
export function sessionInReport(text) {
  const start = text.lastIndexOf(LANES_LINE);
  return start < 0 ? text : text.slice(start + LANES_LINE.length).trim();
}
