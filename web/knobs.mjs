/** Lanes for controls that were clicked in Live, and for those that a clip already automates. Used with and without the page. No DOM. */
import { loadLanes } from '../engine/load.mjs';
import { startingTop } from '../engine/presets.mjs';
import { addTarget, resize, sameParameter } from '../engine/session.mjs';
import { barLength } from '../engine/lanes.mjs';
import { count } from './format.mjs';

export function startingRecipe(target) {
  if (target.quantized) return { method: 'steps', grid: 4 };
  return { hi: startingTop(target) };
}

/**
 * The clip that the first lanes are most likely meant for: the one that plays on their track, or else the one that is
 * selected in Live, or else the one in the scene that Write goes to.
 * With `exact`, the user chose the scene, so only the clips in it count.
 * @returns {Promise<{scene:number, name:string, lengthBeats:number}|null>}
 */
export async function clipToFit(link, trackPaths, { kind, scene }, { exact = false } = {}) {
  if (kind !== 'session') return null;
  const clips = [];
  try {
    const selected = exact ? null : await link.selectedClip().catch(() => null);
    for (const path of new Set(trackPaths)) clips.push(await link.clipFor(path, selected?.trackPath === path ? selected.scene : scene, { exact }));
  } catch { return null; }
  const [first] = clips.filter(Boolean);
  return first ? clips.reduce((longest, next) => (next?.scene === first.scene && next.lengthBeats > longest.lengthBeats ? next : longest), first) : null;
}

const inScene = (session, scene) => (scene === undefined ? session : { ...session, destination: { kind: 'session', scene } });

/** Adds lanes to a saved session. The first ones take the length and the scene of their clip. */
export async function addKnob(link, session, target, seed) {
  if (session.lanes.some((l) => sameParameter(l.target, target))) return { session: null, text: `${target.paramName} already has a lane.` };
  const clip = session.lanes.length ? null : await clipToFit(link, [target.trackPath], session.destination);
  const fitted = clip ? inScene(resize(session, clip.lengthBeats), clip.scene) : session;
  const next = addTarget(fitted, target, { ...startingRecipe(target), seed });
  return { session: next, label: `Add: ${target.paramName}`, text: `Added ${target.paramName}. ${count(next.lanes.length, 'lane')}.` };
}

/**
 * The automation of the clip that is selected in Live, for controls that have no lane yet.
 * @returns {Promise<{clip:object, lengthBeats:number, lanes:object[]}|null>} null when there is nothing to show
 */
export async function selectedAutomation(link, session) {
  const clip = await link.selectedClip();
  if (!clip?.automated || !clip.warped) return null;
  const { lengthBeats, lanes } = await link.clipAutomation(clip.path);
  const fresh = lanes.filter(({ target }) => !session.lanes.some((l) => sameParameter(l.target, target)));
  return fresh.length ? { clip, lengthBeats, lanes: fresh } : null;
}

/** Puts that automation into an empty saved session. */
export function loadFirst(session, { clip, lengthBeats, lanes }) {
  const { session: next, laneIds } = loadLanes(session, { lengthBeats, lanes }, { clean: true, clipName: clip.name });
  if (!laneIds.length) return null;
  const bars = count(Number((next.lengthBeats / barLength(next.meter)).toFixed(2)), 'bar');
  return {
    session: inScene(next, clip.scene), label: `Load ${count(laneIds.length, 'lane')} from ${clip.name ? `“${clip.name}”` : 'a clip'}`,
    text: `Loaded ${count(laneIds.length, 'control')} that the selected clip automates already. ${bars}, scene ${clip.scene + 1}.`,
  };
}
