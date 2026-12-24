import { a } from './cycle_a.js';
import { c } from './cycle_c.js';
export const b = 1;
export function cycleB() {
  return [a, c];
}
