/** Small line icons for buttons in a lane, and pictures of generated lines for the Generate buttons. */
import { defaultRecipe, generate } from '../engine/generators.mjs';
import { toPath } from '../engine/curve.mjs';
import { s } from './dom.mjs';

const PATHS = {
  lock: ['M4 7.5V5.2a3 3 0 0 1 6 0v2.3', 'M3 7.5h8v5H3z'],
  unlock: ['M4 7.5V4.7a3 3 0 0 1 5.8-1', 'M3 7.5h8v5H3z'],
  reroll: ['M11.6 7a4.6 4.6 0 1 1-1.4-3.3', 'M11.8 1.6v2.6H9.2'],
  enlarge: ['M2 5.2V2h3.2', 'M8.8 2H12v3.2', 'M12 8.8V12H8.8', 'M5.2 12H2V8.8'],
  shrink: ['M5.2 2v3.2H2', 'M12 5.2H8.8V2', 'M8.8 12V8.8H12', 'M2 8.8h3.2V12'],
  more: ['M3 7h.01', 'M7 7h.01', 'M11 7h.01'],
  points: ['M2 11l4-6 3 3 3-5', 'M6 5h.01', 'M9 8h.01'],
  draw: ['M2 12l.7-2.8L9.6 2.3l2.1 2.1-6.9 6.9z'],
  steps: ['M1.5 10H5V4h3.5v4H12.5'],
  follow: ['M2 2v5.5h9', 'M8.5 5l2.5 2.5L8.5 10'],
  opposite: ['M4 12V2.5', 'M1.5 5L4 2.5 6.5 5', 'M10 2v9.5', 'M7.5 9l2.5 2.5L12.5 9'],
};

/** @param {keyof PATHS} name */
export const icon = (name) => s('svg', { class: `icon icon-${name}`, viewBox: '0 0 14 14', 'aria-hidden': 'true' }, PATHS[name].map((d) => s('path', { d })));

const WIDTH = 40;
const HEIGHT = 14;

/** A picture of what a method makes, drawn by the method itself. */
export function recipePicture(recipe) {
  let points = null;
  try {
    points = generate(defaultRecipe({ seed: 7, ...recipe }), { lengthBeats: 16, meter: { num: 4, den: 4 } });
  } catch { /* A button without a picture still works. */ }
  return linePicture(points, { width: WIDTH, height: HEIGHT, lengthBeats: 16 });
}

/** A small picture of a line. Without points it is empty. */
export function linePicture(points, { width, height, lengthBeats }) {
  const d = points ? toPath(points, { width, height, lengthBeats }) : '';
  return s('svg', { class: 'picture', viewBox: `-1 -1.5 ${width + 2} ${height + 3}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, s('path', { d }));
}
