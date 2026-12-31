'use strict';

/** The movement of the terminal interface. All of it is a function of time. */

const {
  EASE,
  Spring,
  cubicBezier,
  keyframes,
  mixColor,
  progressAt,
  springAt,
} = require('../../src/tui/motion');
const { MOTION } = require('../../src/tui/tokens');

const steps = (count, value) => Array.from({ length: count + 1 }, (_, i) => value(i / count));

describe('cubicBezier', () => {
  test('is the curve that browsers draw', () => {
    // Values of CSS ease-in-out, cubic-bezier(0.42, 0, 0.58, 1).
    const curve = cubicBezier(0.42, 0, 0.58, 1);
    expect(curve(0.25)).toBeCloseTo(0.1292, 3);
    expect(curve(0.5)).toBeCloseTo(0.5, 4);
    expect(curve(0.75)).toBeCloseTo(0.8708, 3);
  });

  test('a straight line stays one', () => {
    const line = cubicBezier(1 / 3, 1 / 3, 2 / 3, 2 / 3);
    steps(20, x => expect(line(x)).toBeCloseTo(x, 3));
  });

  test.each(Object.keys(EASE))('%s starts at 0, ends at 1, and never goes back', name => {
    const values = steps(200, EASE[name]);
    expect([values[0], values[200]]).toEqual([0, 1]);
    values.slice(1).forEach((value, i) => expect(value).toBeGreaterThanOrEqual(values[i] - 1e-4));
  });

  test('stays at its ends outside of them', () => {
    expect([EASE.enter(-1), EASE.enter(2), EASE.move(-Infinity), EASE.move(Infinity)]).toEqual([
      0, 1, 0, 1,
    ]);
  });

  test('can overshoot, but not go back in time', () => {
    expect(Math.max(...steps(100, cubicBezier(0.3, 1.6, 0.6, 1)))).toBeGreaterThan(1);
    expect(() => cubicBezier(-0.1, 0, 1, 1)).toThrow(RangeError);
    expect(() => cubicBezier(0, 0, 1.1, 1)).toThrow(RangeError);
  });
});

describe('springs', () => {
  const start = { from: 0, to: 1, velocity: 0 };

  test('start where they are, and end at their target', () => {
    for (const config of Object.values(MOTION.springs)) {
      expect(springAt(start, config, 0).value).toBeCloseTo(0, 6);
      expect(springAt(start, config, 5000).value).toBeCloseTo(1, 6);
    }
  });

  test('agree with a simulation in very small steps', () => {
    for (const config of [...Object.values(MOTION.springs), { stiffness: 120, damping: 6 }]) {
      let value = 0;
      let velocity = 3;
      const step = 1e-5;
      for (let t = 0; t < 0.2; t += step) {
        velocity += (config.stiffness * (1 - value) - config.damping * velocity) * step;
        value += velocity * step;
      }
      const exact = springAt({ ...start, velocity: 3 }, config, 200);
      expect(exact.value).toBeCloseTo(value, 2);
      expect(exact.velocity).toBeCloseTo(velocity, 1);
    }
  });

  test('the one of the progress never shows more than there is', () => {
    const spring = new Spring(MOTION.springs.progress);
    let shown = 0;
    for (let now = 0; now <= 2000; now += 7) {
      const isDone = now / 700;
      spring.moveTo(Math.min(1, isDone), now);
      const value = spring.at(now);
      expect(value).toBeLessThanOrEqual(spring.target + 1e-9);
      expect(value).toBeGreaterThanOrEqual(shown - 1e-9);
      shown = value;
    }
    expect(shown).toBe(1);
  });

  test('a new target keeps place and speed', () => {
    const spring = new Spring(MOTION.springs.meter);
    spring.moveTo(10, 0);
    const before = [spring.at(80), spring.at(81)];
    spring.moveTo(20, 81);
    expect(spring.at(81)).toBeCloseTo(before[1], 6);
    expect(spring.at(82) - spring.at(81)).toBeCloseTo(before[1] - before[0], 1);
  });

  test('come to rest, exactly at the target', () => {
    const spring = new Spring(MOTION.springs.progress);
    spring.moveTo(0.7, 100);
    expect(spring.isResting(120)).toBe(false);
    expect(spring.isResting(2000)).toBe(true);
    expect(spring.at(2000)).toBe(0.7);
  });

  test('the frame rate does not matter', () => {
    const ends = [16, 33, 100].map(interval => {
      const spring = new Spring(MOTION.springs.progress);
      spring.moveTo(1, 0);
      for (let now = 0; now < 200; now += interval) spring.at(now);
      return spring.at(200);
    });
    expect(new Set(ends).size).toBe(1);
  });
});

test('progressAt waits for its delay, and has an end', () => {
  const options = { delay: 100, ease: x => x };
  expect([0, 100, 150, 200, 900, Infinity].map(at => progressAt(at, 100, options))).toEqual([
    0, 0, 0.5, 1, 1, 1,
  ]);
});

test('keyframes go through every value', () => {
  const ease = x => x;
  const frames = [
    { at: 0, value: 0 },
    { at: 0.5, value: 10, ease },
    { at: 1, value: 4, ease },
  ];
  expect([-1, 0, 0.25, 0.5, 0.75, 1, 2].map(at => keyframes(frames, at))).toEqual([
    0, 0, 5, 10, 7, 4, 4,
  ]);
});

test('mixColor has both colours at its ends', () => {
  const [from, to] = [
    [0, 100, 255],
    [255, 0, 255],
  ];
  expect([-1, 0, 0.5, 1, 9].map(amount => mixColor(from, to, amount))).toEqual([
    from,
    from,
    [128, 50, 255],
    to,
    to,
  ]);
});
