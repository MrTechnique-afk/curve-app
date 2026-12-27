/** The lanes that the demo opens with. They use the names of the simulated Set in sim/demo-set.mjs. */

const LANES = [
  ['Bass', 'Auto Filter', 'Frequency', { method: 'arcs', seed: 41, density: 0.55, smooth: 1, grid: 1, lo: 0.2, hi: 0.9 }],
  ['Bass', 'Auto Filter', 'Resonance', { method: 'steps', seed: 12, chance: 0.7, grid: 0.5, lo: 0.05, hi: 0.6 }],
  ['Bass', 'Operator', 'Osc-B Level', { method: 'pulses', seed: 9, density: 0.45, grid: 0.5, bendAmount: 0.5, lo: 0.1, hi: 0.85 }],
  ['Pad', 'Example Synth', 'Cutoff', { method: 'drift', seed: 27, density: 0.5, lo: 0.25, hi: 0.95 }],
  ['Pad', 'Example Synth', 'Wavetable Position', { method: 'shape', shape: 'triangle', cycles: 6, jitter: 0.5, seed: 5, lo: 0, hi: 0.8 }],
  ['Pad', 'Auto Filter', 'Filter Type', { method: 'steps', seed: 33, chance: 0.6, grid: 1 }],
  ['Vocal', 'Reverb', 'Dry/Wet', { method: 'wander', seed: 18, density: 0.6, lo: 0.05, hi: 0.7 }],
  ['Vocal', 'Echo throws', 'Macro 1', { method: 'shape', shape: 'ramp-up', cycles: 4, bendAmount: -0.5, seed: 3 }],
];

/** @returns {Promise<{lanes:Array<{target:object, recipe:object}>, destination:object, lengthBeats:number}>} */
export async function exampleTargets(link) {
  const set = await link.readSet();
  const lanes = [];
  for (const [trackName, deviceName, paramName, recipe] of LANES) {
    const device = set.tracks.find((t) => t.name === trackName)?.devices.find((d) => d.name === deviceName);
    const target = device && (await link.targets(device.path)).find((t) => t.paramName === paramName);
    if (target) lanes.push({ target, recipe });
  }
  // Scene 2 has a four-bar clip on the Bass and Vocal tracks, so Write works at once.
  return { lanes, destination: { kind: 'session', scene: 1 }, lengthBeats: 16 };
}
