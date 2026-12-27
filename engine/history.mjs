// History: undo and redo, plus a list of past results that also keeps results left behind after an undo.

export const MAX_ENTRIES = 100;

/**
 * @typedef {{id:number, label:string, seed:number|null, session:object}} Entry
 *
 * The history object changes in place; the sessions inside it never do.
 * `push`, `undo`, `redo` and `restore` return the session that is now current.
 * @param {object} session
 * @param {{label?:string, seed?:number|null}} [first]
 */
export function createHistory(session, { label = 'Start', seed = null } = {}) {
  let nextId = 1;
  const entry = (s, l, n) => ({ id: nextId++, label: l, seed: n, session: s });
  /** Steps for undo and redo. */
  let steps = [entry(session, label, seed)];
  let position = 0;
  /** Whether the last step was a choice from `entries`. */
  let jumped = false;
  /** Everything that was ever pushed, oldest first. */
  let results = [...steps];

  const history = {
    /** Adds a result. Pushing the session that is already current does nothing. */
    push(next, { label: name = 'Change', seed: number = null } = {}) {
      if (next === history.current) return next;
      const added = entry(next, name, number);
      jumped = false;
      steps = [...steps.slice(0, position + 1), added].slice(-MAX_ENTRIES);
      position = steps.length - 1;
      results = [...results, added].slice(-MAX_ENTRIES);
      return next;
    },
    undo() {
      if (position > 0) position--;
      jumped = false;
      return history.current;
    },
    redo() {
      if (position < steps.length - 1) position++;
      jumped = false;
      return history.current;
    },
    /** Goes back to a result from `entries`. This is a new step, so it can be undone. */
    restore(id) {
      const found = results.find((e) => e.id === id);
      if (!found || found.session === history.current) return history.current;
      // Looking through several results is one step, and coming back to where it began is none.
      const earlier = steps.slice(0, jumped ? position : position + 1);
      steps = (earlier.at(-1) === found ? earlier : [...earlier, found]).slice(-MAX_ENTRIES);
      position = steps.length - 1;
      jumped = earlier.at(-1) !== found;
      return found.session;
    },
    get canUndo() {
      return position > 0;
    },
    get canRedo() {
      return position < steps.length - 1;
    },
    /** The current session. */
    get current() {
      return steps[position].session;
    },
    /** Id of the entry that is current. */
    get currentId() {
      return steps[position].id;
    },
    /** @returns {Entry[]} past results, newest first */
    get entries() {
      return [...results].reverse();
    },
  };
  return history;
}
