/**
 * Map mode: while it is on, each control that is clicked in Live is handed to the page, which makes a lane for it.
 * Live does not report clicks to Curve, so Curve asks again and again which control is selected.
 */

/** Short enough to catch controls that are clicked one after another at a normal speed. */
const ASK_EVERY_MS = 300;
/** Waits after a failed question. After the last one, map mode turns off. */
const RETRY_MS = [1000, 2000, 4000];
/** Browsers slow a hidden page down to one question a minute after 5 minutes, and clicks would be missed. */
const HIDDEN_LIMIT_MS = 5 * 60 * 1000;
const IDLE_LIMIT_MS = 5 * 60 * 1000;
/** Failures that say something about one control, not about the connection. */
const ABOUT_THE_CONTROL = new Set(['not-automatable', 'no-parameters', 'missing', 'refused']);

const realClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (timer) => globalThis.clearTimeout(timer),
};

/**
 * @param {{link:{selectedId:() => Promise<string|null>, targetById:(id:string) => Promise<object>},
 *   onTarget:(target:object) => void, onProblem:(message:string) => void, onChange:(on:boolean, reason:string|null) => void,
 *   isBusy?:() => boolean, isHidden?:() => boolean, onSelected?:(target:object) => void, clock?:typeof realClock}} options
 *   onProblem: a control that cannot have a lane, told once for each control;
 *   onChange: `reason` says why map mode turned itself off; isBusy: true while Live should not be asked, such as during a write;
 *   onSelected: gets the control that was selected already when map mode was turned on. Clicking it again is
 *   not noticed, because Live only tells which control is selected
 */
export function createMapMode({ link, onTarget, onProblem, onChange, isBusy = () => false, isHidden = () => false, onSelected = () => {}, clock = realClock }) {
  /** The run that is going on, or null. An answer that arrives after its run ended is ignored. */
  let run = null;
  let timer = null;

  function start() {
    if (run) return;
    run = { selected: undefined, refused: new Set(), failures: 0, lastClick: clock.now(), hiddenSince: null };
    onChange(true, null);
    ask(run);
  }

  function stop(reason = null) {
    if (!run) return;
    run = null;
    clock.clearTimeout(timer);
    onChange(false, reason);
  }

  /** The next question is only planned when the last one is finished, so two never overlap. */
  async function ask(mine) {
    let wait = ASK_EVERY_MS;
    try {
      if (!isBusy()) await look(mine);
      mine.failures = 0;
    } catch (error) {
      if (mine !== run) return;
      if (mine.failures === RETRY_MS.length) {
        stop(`Adding knobs has stopped, because Live stopped answering. ${error.message}`);
        return;
      }
      wait = RETRY_MS[mine.failures];
      mine.failures += 1;
    }
    if (mine !== run) return;
    const reason = whyStop(mine);
    if (reason) stop(reason);
    else timer = clock.setTimeout(() => ask(mine), wait);
  }

  async function look(mine) {
    const id = await link.selectedId();
    if (mine !== run) return;
    if (mine.selected === undefined) {
      mine.selected = id;
      const target = id === null ? null : await link.targetById(id).catch((error) => {
        if (!ABOUT_THE_CONTROL.has(error.code)) throw error;
        return null;
      });
      if (mine === run && target) onSelected(target);
      return;
    }
    if (id === null || id === mine.selected) return;
    let target = null;
    let problem = null;
    try {
      target = await link.targetById(id);
    } catch (error) {
      if (!ABOUT_THE_CONTROL.has(error.code)) throw error;
      problem = error;
    }
    if (mine !== run) return;
    mine.selected = id;
    mine.lastClick = clock.now();
    if (target) onTarget(target);
    else if (!mine.refused.has(id)) {
      mine.refused.add(id);
      onProblem(problem.message);
    }
  }

  function whyStop(mine) {
    const now = clock.now();
    mine.hiddenSince = isHidden() ? mine.hiddenSince ?? now : null;
    if (mine.hiddenSince !== null && now - mine.hiddenSince >= HIDDEN_LIMIT_MS) return 'Adding knobs has stopped, because Curve was hidden for 5 minutes.';
    if (now - mine.lastClick >= IDLE_LIMIT_MS) return 'Adding knobs has stopped, because no new control was clicked for 5 minutes.';
    return null;
  }

  return { start, stop, get on() { return run !== null; } };
}

/**
 * Map mode with its button, its note and the Escape key.
 * @param {{button:HTMLElement, note:HTMLElement, say:(message:string) => void}
 *   & Omit<Parameters<typeof createMapMode>[0], 'onChange'|'onProblem'>} options
 *   `stopDevice` stops Add Knobs on the device, which hands its controls to this page too
 */
export function connectMapMode({ button, note, say, whyNot = async () => null, stopDevice = () => {}, ...options }) {
  let isOnDevice = false;
  function show() {
    button.setAttribute('aria-pressed', String(mode.on || isOnDevice));
    note.hidden = !mode.on && !isOnDevice;
  }
  function stop() {
    if (isOnDevice) stopDevice();
    mode.stop();
  }
  const mode = createMapMode({
    ...options,
    isHidden: () => document.hidden,
    onProblem: say,
    onChange(_, reason) {
      show();
      if (reason) say(reason);
    },
  });
  button.addEventListener('click', async () => {
    if (mode.on || isOnDevice) { stop(); return; }
    const reason = await whyNot();
    if (reason) say(reason);
    else mode.start();
  });
  document.addEventListener('keydown', (event) => {
    // An open menu or dialog closes first.
    if (!(mode.on || isOnDevice) || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    // Escape has other uses on the page, which wait for the next press.
    event.preventDefault();
    stop();
  });
  return {
    stop,
    /** Add Knobs was turned on or off on the device. */
    setDevice(on) {
      if (on === isOnDevice) return;
      isOnDevice = on;
      if (on) mode.stop();
      show();
      if (on) say('Add Knobs was turned on from the device. Each knob that you click in Live gets a lane.');
    },
  };
}
