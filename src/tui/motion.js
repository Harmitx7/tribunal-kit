'use strict';

/**
 * How values move: easing curves, springs, keyframes and colours between two others.
 *
 * Everything here is a function of time. Nothing counts frames, so a slow terminal shows fewer
 * pictures of the same movement, and a test gets the same picture for the same moment.
 */

const { MOTION } = require('./tokens');

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/** Enough for a hundredth of a character on the widest screen. */
const PRECISION = 1e-5;

/**
 * The curve of CSS cubic-bezier(), from 0 to 1.
 *
 * @param {number} x1 Between 0 and 1, as x2
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {(progress: number) => number}
 */
function cubicBezier(x1, y1, x2, y2) {
  if (!(x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1)) {
    throw new RangeError(`The x values of a curve are between 0 and 1, not ${x1} and ${x2}`);
  }
  const at = (a, b, t) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;

  return progress => {
    const x = clamp(progress);
    if (x === 0 || x === 1) return x;
    // x grows with t, so halving always finds it. Newton would be faster, and can miss it.
    let low = 0;
    let high = 1;
    let t = x;
    for (let distance = at(x1, x2, t) - x; Math.abs(distance) > PRECISION;) {
      if (distance > 0) high = t;
      else low = t;
      t = (low + high) / 2;
      if (high - low < PRECISION) break;
      distance = at(x1, x2, t) - x;
    }
    return at(y1, y2, t);
  };
}

/** @param {readonly number[]} points */
const curveOf = points => cubicBezier(points[0], points[1], points[2], points[3]);
const EASE = Object.freeze({
  enter: curveOf(MOTION.curves.enter),
  move: curveOf(MOTION.curves.move),
});

/**
 * How far a movement is, from 0 to 1.
 *
 * @param {number} elapsed Milliseconds since it was asked for. Infinity is its end
 * @param {number} duration
 * @param {{ delay?: number, ease?: (progress: number) => number }} [options]
 */
function progressAt(elapsed, duration, { delay = 0, ease = EASE.enter } = {}) {
  if (elapsed === Infinity) return 1;
  return ease(clamp((elapsed - delay) / duration));
}

/**
 * A value that goes through several others.
 *
 * @param {ReadonlyArray<{ at: number, value: number, ease?: (progress: number) => number }>} frames
 *   In the order of `at`, which is between 0 and 1. `ease` is for the way to this frame
 * @param {number} progress
 */
function keyframes(frames, progress) {
  const next = frames.findIndex(frame => frame.at >= progress);
  if (next < 0) return frames[frames.length - 1].value;
  if (next === 0) return frames[0].value;
  const from = frames[next - 1];
  const to = frames[next];
  const part = (progress - from.at) / (to.at - from.at);
  return from.value + (to.value - from.value) * (to.ease || EASE.move)(part);
}

/**
 * Where a spring is that was let go at `from`, and how fast it moves. The exact solution, not a
 * simulation in steps, so it does not depend on the frame rate.
 *
 * @param {{ from: number, to: number, velocity: number }} start Velocity per second
 * @param {{ stiffness: number, damping: number }} spring With a mass of 1
 * @param {number} elapsed Milliseconds
 */
function springAt({ from, to, velocity }, { stiffness, damping }, elapsed) {
  const t = elapsed / 1000;
  const frequency = Math.sqrt(stiffness);
  const decay = damping / 2;
  const offset = from - to;

  if (decay >= frequency) {
    // Critical damping. A stronger one would only be slower, so it counts as critical.
    const slope = velocity + frequency * offset;
    const fade = Math.exp(-frequency * t);
    return {
      value: to + (offset + slope * t) * fade,
      velocity: (slope - frequency * (offset + slope * t)) * fade,
    };
  }
  const swing = Math.sqrt(stiffness - decay * decay);
  const slope = (velocity + decay * offset) / swing;
  const fade = Math.exp(-decay * t);
  const cos = Math.cos(swing * t);
  const sin = Math.sin(swing * t);
  return {
    value: to + fade * (offset * cos + slope * sin),
    velocity:
      fade * ((slope * swing - decay * offset) * cos - (offset * swing + decay * slope) * sin),
  };
}

/** A value that follows its target. A new target keeps the speed, so nothing jumps. */
class Spring {
  /**
   * @param {{ stiffness: number, damping: number }} config See MOTION.springs
   * @param {number} [value]
   */
  constructor(config, value = 0) {
    this._config = config;
    this._start = { from: value, to: value, velocity: 0 };
    this._startedAt = 0;
  }

  get target() {
    return this._start.to;
  }

  /** @param {number} target @param {number} now Milliseconds, from the same clock as in at() */
  moveTo(target, now) {
    if (target === this._start.to) return;
    const { value, velocity } = this._at(now);
    this._start = { from: value, to: target, velocity };
    this._startedAt = now;
  }

  /** @param {number} now */
  at(now) {
    return this.isResting(now) ? this._start.to : this._at(now).value;
  }

  /** @param {number} now @param {number} [tolerance] In the unit of the value */
  isResting(now, tolerance = 0.002) {
    const { value, velocity } = this._at(now);
    return Math.abs(value - this._start.to) < tolerance && Math.abs(velocity) < tolerance * 10;
  }

  _at(now) {
    return springAt(this._start, this._config, Math.max(0, now - this._startedAt));
  }
}

/**
 * The colour between two others.
 * @param {readonly number[]} from
 * @param {readonly number[]} to
 * @param {number} amount 0 is `from`, and 1 is `to`
 * @returns {number[]}
 */
function mixColor(from, to, amount) {
  const share = clamp(amount);
  return to.map((channel, index) => Math.round(from[index] + (channel - from[index]) * share));
}

module.exports = { EASE, Spring, clamp, cubicBezier, keyframes, mixColor, progressAt, springAt };
