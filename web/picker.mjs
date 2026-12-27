/** The dialog for choosing parameters from the open Live Set, by track and device. */
import { escapeCloses, h, setText, uid } from './dom.mjs';
import { count, matches, nameOf } from './format.mjs';

const MAX_ROWS = 150;

/**
 * @param {{link:object, taken:(target:object) => boolean, single?:boolean, title?:string}} options taken: tells whether a parameter already has a lane
 * @returns {Promise<object[]>} the chosen targets, empty when cancelled
 */
export function chooseTargets({ link, taken, single = false, title = 'Choose parameters' }) {
  return new Promise((resolve) => {
    const chosen = new Map();
    const opened = new Set();
    /** @type {{track:object, targets:object[]|null, notes:string[], error:string|null}[]} */
    let groups = [];
    let loading = true;
    let failure = null;
    let closed = false;
    let result = [];

    const titleId = uid('picker');
    const searchId = uid('search');
    const search = h('input', { id: searchId, type: 'search', placeholder: 'For example: bass frequency', autocomplete: 'off', spellcheck: 'false', oninput: () => render() });
    const state = h('p', { class: 'picker-state', role: 'status' });
    const list = h('div', { class: 'picker-list' });
    const add = h('button', { type: 'button', class: 'main', onclick: () => finish([...chosen.values()]) });
    const dialog = h('dialog', { class: 'dialog picker', 'aria-labelledby': titleId },
      h('h2', { id: titleId, text: title }),
      h('label', { for: searchId, text: 'Search track, device or parameter' }), search, state, list,
      h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', onclick: () => finish([]) }, 'Cancel'), single ? null : add));
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => { closed = true; dialog.remove(); resolve(result); });

    function finish(targets) { result = targets; dialog.close(); }

    function choose(target, on) {
      if (single) { finish([target]); return; }
      if (on) chosen.set(target.key, target); else chosen.delete(target.key);
      updateButton();
    }

    function updateButton() {
      setText(add, chosen.size ? `Add ${count(chosen.size, 'parameter')}` : 'Add');
      add.disabled = chosen.size === 0;
    }

    function render() {
      const query = search.value.trim();
      const loaded = groups.filter((g) => g.targets || g.error).length;
      setText(state, failure ?? (loading ? `Reading the Live Set${groups.length ? `: ${loaded} of ${count(groups.length, 'track')}` : ''}…`
        : query ? `${count(groups.reduce((n, g) => n + (g.targets ?? []).filter((t) => matches(nameOf(t), query)).length, 0), 'match', 'matches')}`
          : 'Open a track to see its devices, or type to search.'));
      const scroll = list.scrollTop;
      list.replaceChildren(...groups.map((group) => renderTrack(group, query)).filter(Boolean));
      list.scrollTop = scroll;
    }

    function renderTrack({ track, targets, notes, error }, query) {
      if (!targets) {
        if (query) return null;
        return h('p', { class: 'picker-note' }, h('strong', { text: track.name }), ` ${error ?? 'Reading…'}`);
      }
      const found = query ? targets.filter((t) => matches(nameOf(t), query)) : targets;
      if (query && !found.length) return null;
      const open = Boolean(query) || opened.has(track.path);
      const details = h('details', { open },
        h('summary', {}, h('span', { text: track.name }), h('span', { class: 'count', text: String(found.length) })));
      const fill = () => {
        if (details.childElementCount > 1) return;
        const devices = new Map();
        for (const target of found) {
          const key = target.devicePath ?? 'mixer';
          if (!devices.has(key)) devices.set(key, { name: target.deviceName ?? 'Mixer', targets: [] });
          devices.get(key).targets.push(target);
        }
        for (const device of devices.values()) details.append(renderDevice(device));
        if (!query) notes.forEach((note) => details.append(h('p', { class: 'picker-note', text: note })));
      };
      if (open) fill();
      details.addEventListener('toggle', () => {
        if (details.open) { opened.add(track.path); fill(); } else if (!query) opened.delete(track.path);
      });
      return details;
    }

    function renderDevice(device) {
      const rows = device.targets.slice(0, MAX_ROWS).map((target) => {
        const has = taken(target);
        if (single) return h('button', { type: 'button', class: 'picker-row', disabled: has, onclick: () => choose(target, true) }, target.paramName, has ? h('span', { class: 'count', text: 'has a lane' }) : null);
        const box = h('input', { type: 'checkbox', checked: has || chosen.has(target.key), disabled: has, onchange: () => choose(target, box.checked) });
        return h('label', { class: 'picker-row' }, box, h('span', { text: target.paramName }), has ? h('span', { class: 'count', text: 'added' }) : null);
      });
      const hidden = device.targets.length - rows.length;
      return h('div', { class: 'picker-device', role: 'group', 'aria-label': device.name }, h('h3', { text: device.name }), h('div', { class: 'picker-rows' }, rows),
        hidden > 0 ? h('p', { class: 'picker-note', text: `${count(hidden, 'more parameter')}. Type part of the name to find them.` }) : null);
    }

    async function load() {
      try {
        const set = await link.readSet();
        groups = set.tracks.map((track) => ({
          track, targets: null, notes: [],
          error: track.automatable ? null : `cannot be automated by Curve (${reasonFor(track)})`,
        }));
        const wanted = groups.filter((g) => !g.error);
        if (wanted.length === 1) opened.add(wanted[0].track.path);
        render();
        for (const group of wanted) {
          if (closed) return;
          try {
            const targets = await link.targets(group.track.path);
            group.targets = [...targets];
            group.notes = targets.notes ?? [];
          } catch (error) { group.error = error.message; }
          if (!closed) render();
        }
        if (!groups.length) failure = 'This Live Set has no tracks.';
      } catch (error) { failure = error.message; }
      loading = false;
      if (!closed) render();
    }

    updateButton();
    escapeCloses(search, dialog);
    document.body.append(dialog);
    dialog.showModal();
    search.focus();
    render();
    load();
  });
}

function reasonFor(track) {
  if (track.kind === 'return') return 'return tracks have no clips';
  if (track.kind === 'main') return 'the Main track has no clips';
  if (track.kind === 'group') return 'group tracks have no clips of their own';
  return 'the track is frozen';
}
