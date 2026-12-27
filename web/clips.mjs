/** A list of Session clips to choose from, by track. */
import { h } from './dom.mjs';

export const clipName = (clip) => clip.name || 'Clip without a name';

const sceneText = ({ scene, sceneName }) => (sceneName ? `scene ${scene + 1}, ${sceneName}` : `scene ${scene + 1}`);

/** @param {object[]} clips @param {(clip:object) => void} choose @returns {HTMLElement[]} one group for each track */
export function clipList(clips, choose) {
  const groups = new Map();
  for (const clip of clips) groups.set(clip.trackPath, [...(groups.get(clip.trackPath) ?? []), clip]);
  return [...groups.values()].map((group) => h('div', { class: 'picker-device', role: 'group', 'aria-label': group[0].trackName },
    h('h3', { text: group[0].trackName }),
    group.map((clip) => h('button', { type: 'button', class: 'picker-row', onclick: () => choose(clip) },
      clipName(clip), h('span', { class: 'count', text: sceneText(clip) })))));
}
