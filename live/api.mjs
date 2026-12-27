// The only requests Curve sends to its control surface in Live, and how their failures are worded.
// The names that begin with ppal- are from when Producer Pal carried them out.
// server.mjs uses the same list to refuse everything else.

/** VERSION in remote-script/Curve/version.py, which must be the same. */
export const SCRIPT_VERSION = 2;
/** So many values are read in one ppal-live-api call. Live does not draw while it answers one. */
export const MAX_OPERATIONS = 500;
/** The control surface takes no longer time than this. */
export const MAX_TIMEOUT_MS = 55000;

export class LinkError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'LinkError';
    this.code = code;
  }
}

/** What ppal-live-api may be used for: reading these values, never changing anything. */
const LIVE_PATHS = ['live_set', 'live_set view selected_parameter', 'live_set view selected_track', 'live_set view selected_scene'];
const LIVE_READS = {
  get: ['value_items'],
  exists: null,
  'get-field': ['path'],
  'get-child-ids': [
    'tracks', 'return_tracks', 'master_track', 'scenes', 'clip_slots', 'clip', 'arrangement_clips', 'devices',
    'chains', 'parameters', 'mixer_device', 'volume', 'panning', 'sends', 'cue_points',
  ],
  'get-property': [
    'tempo', 'signature_numerator', 'signature_denominator', 'loop_start', 'loop_length', 'loop_end',
    'name', 'original_name', 'has_midi_input', 'has_audio_output', 'is_foldable', 'is_frozen', 'class_name', 'type', 'can_have_chains',
    'visible_macro_count', 'panning_mode', 'min', 'max', 'value', 'is_quantized', 'is_enabled', 'automation_state',
    'playing_slot_index', 'has_clip', 'has_envelopes', 'is_midi_clip', 'start_time', 'end_time', 'warping',
    'is_playing', 'current_song_time', 'playing_position', 'loop', 'looping', 'start_marker', 'warp_markers', 'file_path', 'time',
  ],
};

const isText = (value) => typeof value === 'string';
const isBoolean = (value) => typeof value === 'boolean';
const oneOf = (...values) => (value) => values.includes(value);
const SLOT_PATH = /^t\d+\/s\d+$/;
const CLIP_PATH = /^t\d+(?:\/s\d+|\[\d+\|\d+(?:\.\d+)?\])$/;

/** The arguments allowed for each tool, each with its check. */
const TOOLS = {
  'ppal-connect': { versionCheck: oneOf(true) },
  'ppal-live-api': { path: oneOf(...LIVE_PATHS), operations: areReads },
  'ppal-read-clip': {
    path: (value) => isText(value) && SLOT_PATH.test(value),
    include: (value) => Array.isArray(value) && value.length === 1 && ['envelopes', 'notes'].includes(value[0]),
  },
  'ppal-create-clip': {
    path: (value) => isText(value) && CLIP_PATH.test(value),
    name: oneOf('Curve'), length: isText, timeSignature: isText, looping: isBoolean,
  },
  'ppal-update-clip': {
    id: (value) => /^\d+$/.test(String(value)), envelopes: isText, arrangementSplit: isText,
  },
  'ppal-manage': {
    action: oneOf('undo'),
    steps: (value) => Number.isInteger(value) && value >= 1 && value <= 50,
  },
  'ppal-playback': {
    action: oneOf('play-scene', 'play-arrangement', 'stop'),
    path: (value) => isText(value) && /^s\d+$/.test(value), startTime: isText,
  },
};
/** Without these a call would do something else than intended. */
const REQUIRED = {
  'ppal-connect': ['versionCheck'], 'ppal-live-api': ['path', 'operations'],
  'ppal-read-clip': ['path', 'include'],
  'ppal-create-clip': ['path', 'name', 'length'], 'ppal-update-clip': ['id'],
  'ppal-manage': ['action', 'steps'], 'ppal-playback': ['action'],
};

function areReads(operations) {
  return Array.isArray(operations) && operations.length > 0 && operations.length <= MAX_OPERATIONS
    && operations.every(isRead);
}

function isRead(operation) {
  if (operation === null || typeof operation !== 'object') return false;
  const { type, property, value, ...rest } = operation;
  // The one function that may be called. It only answers with the text that Live shows for a value.
  if (type === 'call') return isTextQuestion(operation);
  if (Object.keys(rest).length) return false;
  if (type === 'set-id') return property === undefined && /^\d+$/.test(String(value));
  if (value !== undefined || !Object.hasOwn(LIVE_READS, type)) return false;
  const allowed = LIVE_READS[type];
  return allowed === null ? property === undefined : allowed.includes(property);
}

function isTextQuestion({ type, method, args, ...rest }) {
  return type === 'call' && method === 'str_for_value' && Object.keys(rest).length === 0
    && Array.isArray(args) && args.length === 1 && Number.isFinite(args[0]);
}

/**
 * @param {string} tool
 * @param {unknown} args
 * @returns {string|null} why the call is refused, or null when it is allowed
 */
export function checkCall(tool, args) {
  if (!Object.hasOwn(TOOLS, tool)) return `Curve does not use the tool "${tool}".`;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return 'The request must be a JSON object.';
  const allowed = TOOLS[tool];
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(allowed, name)) return `Curve does not use "${name}" with ${tool}.`;
    if (!allowed[name](value)) return `Curve does not send this value for "${name}" with ${tool}.`;
  }
  const missing = REQUIRED[tool].find((name) => args[name] === undefined);
  return missing ? `"${missing}" is missing for ${tool}.` : null;
}

const MESSAGES = {
  offline: 'Curve is not connected to Live. Open Live if it is closed. The first time, Live needs three steps: 1. Quit Live and open it again. 2. In Live, open Settings > Tempo & MIDI. 3. Under Control Surface, choose Curve in a row that says None. Curve notices by itself when it works.',
  connection: 'The connection to Live broke before it answered. Check that Live is open and look there if anything changed, then try again.',
  timeout: 'Live did not answer in time. Look in Live if anything changed, then try again.',
  outdated: 'Live is still using the part of Curve from before the update. Save your Set, then restart Live.',
};

/** @param {string} code @param {string} [message] */
export function linkError(code, message) {
  return new LinkError(code, message ?? MESSAGES[code] ?? 'Something went wrong while talking to Live. Try again.');
}

/**
 * A `call` for createLink that goes through Curve's server.
 * @param {{baseUrl?:string, fetch?:typeof fetch}} [options]
 */
export function createHttpCall({ baseUrl = '/live', fetch: send = (...args) => globalThis.fetch(...args) } = {}) {
  return async (tool, args, { timeoutMs = 30000, repeated = false } = {}) => {
    let response;
    let body;
    try {
      response = await send(`${baseUrl}/${tool}?timeoutMs=${timeoutMs}${repeated ? '&repeated' : ''}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(args),
      });
    } catch {
      throw linkError('curve-offline', 'Curve\'s own server does not answer. Start Curve again. This page reconnects by itself.');
    }
    try {
      body = await response.json();
    } catch {
      throw linkError('server', 'Curve got an answer it could not read. The change may have been made, so check in Live.');
    }
    if (response.ok) return { warnings: [], ...body };
    throw httpError(response.status, body);
  };
}

/**
 * Reads the file of an audio clip through Curve's server. The page names the clip, never the file.
 * @param {{fetch?:typeof fetch}} [options]
 * @returns {(clipId:string) => Promise<ArrayBuffer>}
 */
export function createSoundReader({ fetch: send = (...args) => globalThis.fetch(...args) } = {}) {
  return async (clipId) => {
    let response;
    try {
      response = await send(`/sound?clip=${encodeURIComponent(clipId)}`);
      if (response.ok) return await response.arrayBuffer();
    } catch {
      throw linkError('curve-offline', 'The sound file did not arrive. Check that Curve is still running, then try again.');
    }
    const body = await response.json().catch(() => null);
    throw new LinkError('sound', isText(body?.error) ? body.error : 'The sound file could not be read.');
  };
}

/** @param {number} status @param {any} body the answer of the control surface or of Curve's server */
export function httpError(status, body) {
  if (body?.errorCode === 'offline' || body?.errorCode === 'connection') return linkError(body.errorCode);
  if (status === 504 || body?.errorCode === 'timeout') return linkError('timeout');
  if (status === 404) return linkError('outdated');
  const said = isText(body?.error) ? body.error : `error ${status}`;
  if (status >= 500) return linkError('server', `Live had a problem (${said}). Check in Live if anything changed.`);
  return linkError('bad-request', `The request was refused, and nothing changed: ${said}`);
}
