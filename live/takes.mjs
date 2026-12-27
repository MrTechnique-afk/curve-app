// Writes several takes of a session, a scene each, as one job with one undo.

/**
 * @typedef {import('../engine/variations.mjs').Take} Take
 * @typedef {{take:Take, plan:import('./plan.mjs').Plan}} PlannedTake
 * @typedef {{take:Take, plan:import('./plan.mjs').Plan, report:object|null, problem:string|null}} TakeResult
 *   `problem`: why nothing was tried or why it broke off
 */

/** Reads Live once for each take. Nothing is written. @returns {Promise<PlannedTake[]>} */
export async function planTakes(link, takes) {
  const planned = [];
  let scenesToCome = 0;
  for (const take of takes) {
    const plan = await link.plan(take.session, { scenesToCome });
    if (plan.addsScene) scenesToCome += 1;
    planned.push({ take, plan });
  }
  return planned;
}

/**
 * Takes that cannot be written are left out. After an answer that stays away, nothing more is sent.
 * @param {object} link
 * @param {PlannedTake[]} planned
 * @param {(take:Take) => void} [onStart]
 * @returns {Promise<{results:TakeResult[], undoSteps:number, clipIds:string[], madeIds:string[], changedClips:object[], places:object[], unsure:boolean, warnings:string[]}>} what link.undo() needs for all takes together
 */
export async function writeTakes(link, planned, onStart = () => {}) {
  /** @type {TakeResult[]} */
  const results = [];
  let stopped = false;
  for (const { take, plan } of planned) {
    const result = { take, plan, report: null, problem: null };
    results.push(result);
    if (!plan.steps.some((step) => step.action === 'write')) continue;
    if (stopped) {
      result.problem = 'Not written, because Curve stopped after a problem in an earlier scene.';
      continue;
    }
    onStart(take);
    try {
      result.report = await link.write(plan);
      // Without the scene that this take had to add, later clips would end up in the wrong place. Its first new clip adds it.
      stopped = Boolean(result.report.stopped || (plan.addsScene && !result.report.added?.length));
    } catch (error) {
      result.problem = error.message;
      stopped = true;
    }
  }
  const reports = results.flatMap(({ report }) => (report ? [report] : []));
  return {
    results,
    undoSteps: reports.reduce((sum, report) => sum + report.undoSteps, 0),
    ...Object.fromEntries(['clipIds', 'madeIds', 'changedClips', 'places'].map((list) => [list, reports.flatMap((report) => report[list] ?? [])])),
    unsure: reports.some((report) => report.unsure),
    warnings: [...new Set(reports.flatMap((report) => report.warnings))],
  };
}
