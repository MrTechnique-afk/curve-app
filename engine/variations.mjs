// Several versions of one session, to be written into a scene each and compared by ear.
import { updateFollowers } from './links.mjs';
import { rng } from './random.mjs';
import { rerollAll, varyAll } from './session.mjs';

export const FEWEST = 2;
export const MOST = 8;

/** @typedef {{name:string, scene:number, session:object}} Take one version, and the scene it goes into */

/**
 * The first take is the session as it is. Lanes that are off or locked, and locked bars, are the same in every take.
 * @param {object} session
 * @param {{count:number, firstScene:number, seed:number, amount:number, fresh?:boolean}} options
 *   `amount`: how much each line changes; `fresh`: reroll the lanes instead, drawn ones stay as they are
 * @returns {Take[]}
 */
export function makeTakes(session, { count, firstScene, seed, amount, fresh = false }) {
  const source = rng(seed);
  return Array.from({ length: Math.min(MOST, Math.max(FEWEST, count)) }, (_, i) => {
    const own = source.fork(`take ${i}`).int(0, 999999);
    const changed = i === 0 ? session : changeSources(session, (s) => (fresh ? rerollAll(s, own) : varyAll(s, { amount, seed: own })));
    const scene = firstScene + i;
    return { name: i === 0 ? 'Original' : `Variation ${i}`, scene, session: { ...changed, destination: { kind: 'session', scene } } };
  });
}

/** Changes the lanes, except that a lane that follows another one gets its line from that one again. */
function changeSources(session, change) {
  const changed = change(session);
  const lanes = changed.lanes.map((lane, i) => (lane.follow ? session.lanes[i] : lane));
  return updateFollowers({ ...changed, lanes }, session).session;
}

/** Lanes that are on but have the same line in every take. */
export function unchangedLanes(takes) {
  const [{ session }, ...others] = takes;
  const lineOf = (lane) => JSON.stringify(lane.points);
  return session.lanes.filter((lane, i) => lane.on && others.every((take) => lineOf(take.session.lanes[i]) === lineOf(lane)));
}

/** The tracks that a session writes to, in the order of its lanes. */
export function tracksOf(session) {
  const tracks = new Map(session.lanes.filter((lane) => lane.on).map(({ target }) => [target.trackPath, target.trackName]));
  return [...tracks].map(([path, name]) => ({ path, name }));
}

/** What each track has in a scene. `clip` is null for an empty slot. */
export function clipsInScene(clips, tracks, scene) {
  return tracks.map((track) => ({ track, clip: clips.find((clip) => clip.path === `${track.path}/s${scene}`) ?? null }));
}

/**
 * The first of `count` scenes in a row where the most tracks have a clip, and then where the fewest clips have
 * automation already. A clip matters more, because an empty one plays no notes.
 * @param {{path:string, automated:boolean}[]} clips
 * @param {{tracks:{path:string}[], sceneCount:number, count:number}} options
 */
export function suggestScene(clips, { tracks, sceneCount, count }) {
  const scores = Array.from({ length: Math.max(1, sceneCount - count + 1) }, (_, first) => {
    const found = Array.from({ length: count }, (_unused, i) => clipsInScene(clips, tracks, first + i)).flat();
    return found.reduce((sum, { clip }) => sum + (clip ? Number(clip.automated) : 1000), 0);
  });
  return scores.indexOf(Math.min(...scores));
}
