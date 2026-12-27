// Reads from Live with ppal-live-api: many values in each call, never one at a time.
import { LinkError, MAX_OPERATIONS } from './api.mjs';

/** Properties by the name they get in the record. `ids` asks for the objects inside. */
export const prop = (property) => ({ type: 'get-property', property });
export const ids = (property) => ({ type: 'get-child-ids', property });
export const PATH = { type: 'get-field', property: 'path' };

const PARAM = {
  name: prop('name'), originalName: prop('original_name'), min: prop('min'), max: prop('max'),
  quantized: prop('is_quantized'), enabled: prop('is_enabled'), value: prop('value'),
};
const DEVICE = {
  name: prop('name'), className: prop('class_name'), type: prop('type'), rack: prop('can_have_chains'),
};
const KINDS = {
  InstrumentGroupDevice: 'instrument-rack', DrumGroupDevice: 'drum-rack',
  AudioEffectGroupDevice: 'audio-effect-rack', MidiEffectGroupDevice: 'midi-effect-rack',
};
const TYPES = { 1: 'instrument', 2: 'audio-effect', 4: 'midi-effect' };
/** Lists of value names can be long, so fewer of them go into one answer. */
const VALUE_LISTS_PER_CALL = 100;

/** @param {(tool:string, args:object) => Promise<any>} run */
export function createReader(run) {
  async function operate(operations, path = 'live_set') {
    const answer = await run('ppal-live-api', { path, operations });
    if (!Array.isArray(answer?.results) || answer.failed || answer.results.length !== operations.length) {
      throw new LinkError('unexpected', 'Live gave an incomplete answer. Something may have been moved or deleted meanwhile. Try again.');
    }
    return answer;
  }

  /** Reads fields of the Set itself. */
  async function song(fields) {
    const { results } = await operate(Object.values(fields));
    return record(fields, results);
  }

  /**
   * Reads the same fields of many objects.
   * @param {string[]} objectIds
   * @param {Record<string, object>} fields
   * @param {number} [perCall]
   * @returns {Promise<(any|null)[]>} null for an object that no longer exists
   */
  async function many(objectIds, fields, perCall = Infinity) {
    const operations = Object.values(fields);
    const size = Math.min(perCall, Math.floor(MAX_OPERATIONS / (operations.length + 1)));
    const found = [];
    for (let i = 0; i < objectIds.length; i += size) {
      const part = objectIds.slice(i, i + size);
      const { results } = await operate(part.flatMap((id) => [{ type: 'set-id', value: String(id) }, ...operations]));
      part.forEach((id, k) => {
        const own = results.slice(k * (operations.length + 1), (k + 1) * (operations.length + 1));
        // Live ignores an unknown id and keeps the previous object, so the id is compared.
        found.push(idOf(own[0]) === String(id) ? { id: String(id), ...record(fields, own.slice(1)) } : null);
      });
    }
    return found;
  }

  /** Like `many`, for values that Curve can do without. All null when Live does not have them. */
  async function optional(objectIds, fields) {
    try {
      return await many(objectIds, fields);
    } catch (error) {
      if (error.code === 'unexpected' || error.code === 'refused') return objectIds.map(() => null);
      throw error;
    }
  }

  /** Reads one object, or throws when it has gone. */
  async function one(id, fields) {
    const [found] = id ? await many([id], fields) : [null];
    if (!found) throw new LinkError('missing', 'This is not in the Live Set any more. Read the Live Set again.');
    return found;
  }

  /**
   * @param {string[]} paramIds
   * @param {Record<string, object>} [extra]
   */
  async function params(paramIds, extra = {}) {
    const found = await many(paramIds, { ...PARAM, ...extra });
    return found.map((param) => param && {
      ...param,
      name: paramName(param.name, param.originalName),
      quantized: Number(param.quantized) > 0,
      enabled: Number(param.enabled ?? 1) !== 0,
    });
  }

  async function valueItems(paramIds) {
    const lists = await many(paramIds, { items: { type: 'get', property: 'value_items' } }, VALUE_LISTS_PER_CALL);
    return new Map(lists.filter(Boolean).map(({ id, items }) => [id, (items ?? []).map(String)]));
  }

  /** @param {string[]} deviceIds @param {Record<string, object>} [extra] */
  async function devices(deviceIds, extra = {}) {
    const found = await many(deviceIds, { ...DEVICE, ...extra });
    return found.map((device) => device && {
      ...device,
      name: String(device.name),
      rack: Number(device.rack) > 0,
      plugin: /PluginDevice$/.test(String(device.className)),
      kind: /PluginDevice$/.test(String(device.className))
        ? 'plugin' : KINDS[device.className] ?? TYPES[device.type] ?? 'device',
    });
  }

  return { operate, song, many, optional, one, params, valueItems, devices };
}

function record(fields, results) {
  const entries = Object.entries(fields).map(([name, field], i) => {
    const value = results[i];
    return [name, field.type === 'get-child-ids' ? (value ?? []).map(idOf).filter((id) => id !== '0') : value];
  });
  return Object.fromEntries(entries);
}

/** `id 5`, `5` and 5 are the same id. */
export function idOf(value) {
  return String(value).replace(/^id\s+/, '');
}

/** The name as Live shows it, and for a macro also which macro it is. */
function paramName(name, originalName) {
  const shown = String(name ?? '').trim();
  const original = String(originalName ?? '').trim();
  if (!shown) return original;
  return original && original !== shown ? `${shown} (${original})` : shown;
}

/**
 * Curve's address of an object, such as t0/d1/p5, from Live's own path.
 * @param {unknown} livePath
 * @returns {string|null} null when automation in a clip cannot reach it
 */
export function keyFromLivePath(livePath) {
  const path = String(livePath).replaceAll('"', '').trim();
  const match = /^live_set tracks (\d+)((?: (?:devices|chains) \d+)*)(?: (?:parameters (\d+)|mixer_device (volume|panning|sends (\d+))))?$/.exec(path);
  if (!match) return null;
  const [, track, inside, param, mixer, send] = match;
  const middle = inside.replace(/ (d|c)\w+ (\d+)/g, '/$1$2');
  const end = param !== undefined ? `/p${param}`
    : send !== undefined ? `/send${send}`
      : mixer === 'panning' ? '/pan' : mixer ? `/${mixer}` : '';
  return `t${track}${middle}${end}`;
}
