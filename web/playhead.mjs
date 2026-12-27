/**
 * Shows where Live is playing. Live does not report its position to Curve, so Curve asks for it again and again,
 * and works out the position in between from the tempo.
 */

const WHILE_PLAYING_MS = 400;
/** While nothing plays, this is only there to notice that Live was started or stopped in Live itself. */
const WHILE_STOPPED_MS = 1500;
/** Waits after a failed question, up to the last one, which is then kept. */
const RETRY_MS = [2000, 5000, 15000];
/** Live needs a moment after Play or Stop before its answer is up to date. */
const AFTER_CHANGE_MS = 250;
/** An answer that differs less than this from what is shown is a delay in the answer, and is evened out. */
const SMALL_BEATS = 0.25;
const SMALL_SHARE = 0.3;
/** With no answer for this long the position is no longer known. */
const STALE_MS = 3000;
/** Live starts a scene at the next bar or later, so after Play it may take this long before the scene plays. */
const LAUNCH_MS = 8000;

const realClock = {
  now: () => performance.now(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (timer) => globalThis.clearTimeout(timer),
};

/** Moves a position on by `ms`, and back to the start of the loop when it passes the end. */
export function moveOn({ beat, tempo, loop }, ms) {
  const next = beat + (ms * tempo) / 60000;
  if (!loop || loop.end <= loop.start || beat >= loop.end || next < loop.end) return next;
  return loop.start + ((next - loop.start) % (loop.end - loop.start));
}

/** How far an answer is from the shown position. Around the end of the loop the short way counts. */
function difference({ beat, loop }, shown) {
  const off = beat - shown;
  const length = loop ? loop.end - loop.start : 0;
  if (length > 0 && Math.abs(Math.abs(off) - length) < SMALL_BEATS) return off - Math.sign(off) * length;
  return off;
}

/**
 * @param {{ask:() => Promise<import('../live/position.mjs').Position>, onPlaying:(playing:boolean) => void,
 *   onAnswer?:(answer:import('../live/position.mjs').Position) => void, canAsk?:() => boolean, clock?:typeof realClock}} options
 *   onPlaying: told when the place of the lanes starts or stops playing; onAnswer: told after every answer; canAsk: false while the answer is not needed or Live should be left alone
 */
export function createPlayhead({ ask, onPlaying, onAnswer = () => {}, canAsk = () => true, clock = realClock }) {
  let timer = null;
  let on = false;
  /** Counts Play, Stop and changes of place. An answer to a question from before such a change is ignored. */
  let turn = 0;
  let failures = 0;
  let playing = null;
  let launchedAt = -Infinity;
  /** The last known position and when it was true. */
  let known = null;

  function plan(ms) {
    clock.clearTimeout(timer);
    const mine = turn;
    timer = on ? clock.setTimeout(() => question(mine), ms) : null;
  }

  /** The next question is only planned when the last one is finished, so two never overlap. */
  async function question(mine) {
    let wait = WHILE_STOPPED_MS;
    if (canAsk()) {
      try {
        const answer = await ask();
        if (mine !== turn) return;
        failures = 0;
        take(answer);
        onAnswer(answer);
        if (answer.playing) wait = WHILE_PLAYING_MS;
      } catch {
        if (mine !== turn) return;
        wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
        failures += 1;
      }
    }
    if (mine === turn) plan(wait);
  }

  function take(answer) {
    const now = clock.now();
    if (!answer.playing || answer.beat === null) known = null;
    else {
      const shown = beatAt(now);
      const off = shown === null ? Infinity : difference(answer, shown);
      const beat = Math.abs(off) < SMALL_BEATS ? Math.max(answer.loop?.start ?? -Infinity, shown + off * SMALL_SHARE) : answer.beat;
      known = { beat, tempo: answer.tempo, loop: answer.loop, at: now, heard: now };
    }
    if (answer.here) launchedAt = -Infinity;
    const next = answer.here || (answer.playing && now - launchedAt < LAUNCH_MS);
    if (next !== playing) {
      playing = next;
      onPlaying(playing);
    }
  }

  function beatAt(now) {
    if (!known || now - known.heard > STALE_MS) return null;
    return moveOn(known, now - known.at);
  }

  return {
    start() { if (!on) { on = true; plan(0); } },
    stop() { on = false; turn += 1; known = null; playing = null; clock.clearTimeout(timer); },
    /** While Live is told to play or stop: ask nothing, and ignore an answer that is on its way. `changed` ends this. */
    wait() { turn += 1; clock.clearTimeout(timer); },
    /** After Play, Stop or a change of the place to write to: forget the old position and ask again soon. Null when it is not known whether the place plays. */
    changed(nowPlaying = playing) {
      turn += 1;
      known = null;
      playing = nowPlaying;
      launchedAt = nowPlaying ? clock.now() : -Infinity;
      if (on) plan(AFTER_CHANGE_MS);
    },
    /** Beats from the start of the lanes, or null when nothing plays there. */
    get beat() { return beatAt(clock.now()); },
  };
}

/**
 * Draws the line, once for each frame while there is a position.
 * @param {{line:HTMLElement, text:HTMLElement, beat:() => number|null, x:(beat:number) => number|null, label:(beat:number|null) => string}} options
 *   x: where a beat is on the page, in pixels from the left of the line's area, or null when it is out of sight
 */
export function createPlayheadLine({ line, text, beat, x, label }) {
  let frame = null;
  function draw() {
    frame = null;
    const now = beat();
    const left = now === null ? null : x(now);
    line.hidden = left === null;
    if (left !== null) line.style.transform = `translateX(${left.toFixed(1)}px)`;
    const words = label(now);
    if (text.textContent !== words) text.textContent = words;
    if (now !== null) frame = requestAnimationFrame(draw);
  }
  /** Starts drawing when there is a position. Called after every answer that may have brought one. */
  return { wake() { if (frame === null) draw(); } };
}
