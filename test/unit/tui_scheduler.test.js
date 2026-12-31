'use strict';

/** The one animation timer: when it runs, how often, and that it leaves nothing behind. */

const { RenderScheduler, getScheduler, MAX_FPS, DEFAULT_FPS } = require('../../src/tui/scheduler');

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  getScheduler().stop();
  jest.useRealTimers();
});

const client = (options = {}) => {
  const ticks = [];
  return {
    ticks,
    moving: true,
    isAnimated() {
      return this.moving;
    },
    render(tick) {
      ticks.push(tick);
    },
    ...options,
  };
};

describe('running', () => {
  test('there is no timer before there is something to draw', () => {
    const scheduler = new RenderScheduler();
    expect(jest.getTimerCount()).toBe(0);
    expect(scheduler.isRunning).toBe(false);
  });

  test('a moving client is drawn again and again, and each tick is the next one', () => {
    const scheduler = new RenderScheduler({ fps: 10 });
    const kern = client();
    scheduler.add(kern);
    jest.advanceTimersByTime(1000);
    expect(kern.ticks.length).toBeGreaterThanOrEqual(10);
    expect(kern.ticks).toEqual(kern.ticks.map((_, index) => kern.ticks[0] + index));
  });

  test('removing the last client stops the timer', () => {
    const scheduler = new RenderScheduler();
    const kern = client();
    scheduler.add(kern);
    jest.advanceTimersByTime(300);
    const drawn = kern.ticks.length;
    scheduler.remove(kern);
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(1000);
    expect(kern.ticks.length).toBe(drawn);
  });

  test('many clients share one timer', () => {
    const scheduler = new RenderScheduler();
    const clients = [client(), client(), client()];
    clients.forEach(each => scheduler.add(each));
    clients.forEach(each => scheduler.add(each));
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(500);
    expect(jest.getTimerCount()).toBe(1);
    expect(new Set(clients.map(each => each.ticks.length)).size).toBe(1);
  });

  test('the process does not wait for it', () => {
    jest.useRealTimers();
    const scheduler = new RenderScheduler();
    const timers = jest.spyOn(global, 'setTimeout');
    scheduler.add(client());
    const timer = timers.mock.results[0].value;
    timers.mockRestore();
    expect(timer.hasRef()).toBe(false);
    scheduler.dispose();
  });

  test('everybody gets the same scheduler', () => {
    expect(getScheduler()).toBe(getScheduler());
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('frame rate', () => {
  const busiestSecond = times =>
    Math.max(...times.map(start => times.filter(t => t >= start && t < start + 1000).length));

  /** When a client is drawn that asks for a drawing in every millisecond. */
  const drawingsOf = (scheduler, options, milliseconds = 5000) => {
    const times = [];
    scheduler.add(client({ ...options, render: () => times.push(performance.now()) }));
    for (let i = 0; i < milliseconds; i++) {
      scheduler.requestRender();
      jest.advanceTimersByTime(1);
    }
    return times;
  };

  test.each([
    [undefined, 10],
    [1, 1],
    [10, 10],
    [12, 12],
    [30, 30],
    [60, 30],
    [1000, 30],
  ])('with fps %s it is at most %i', (fps, most) => {
    const times = drawingsOf(new RenderScheduler({ fps }));
    expect([MAX_FPS, DEFAULT_FPS]).toEqual([30, 10]);
    expect(busiestSecond(times)).toBeLessThanOrEqual(most);
    expect(times.length).toBeGreaterThan(most * 4);
  });

  test('a client can say how fast it moves, and the limit stays', () => {
    const scheduler = new RenderScheduler();
    let fps = 30;
    const times = drawingsOf(scheduler, { fps: () => fps }, 2000);
    expect(busiestSecond(times)).toBeGreaterThan(20);
    expect(busiestSecond(times)).toBeLessThanOrEqual(30);
    fps = 1000;
    expect(scheduler.interval).toBeGreaterThanOrEqual(1000 / 30);
    fps = 5;
    expect(scheduler.interval).toBe(200);
  });

  test('the fastest client sets the pace, until it leaves', () => {
    const scheduler = new RenderScheduler();
    const fast = client({ fps: () => 25 });
    scheduler.add(client({ fps: () => 2 }));
    scheduler.add(fast);
    expect(scheduler.interval).toBe(40);
    scheduler.remove(fast);
    expect(scheduler.interval).toBe(500);
  });

  describe('when drawing takes long', () => {
    /** Draws for five seconds. `costOf` says how long each drawing takes, in milliseconds. */
    const drawWith = costOf => {
      const scheduler = new RenderScheduler();
      const starts = [];
      let busy = 0;
      const clock = jest.spyOn(performance, 'now').mockImplementation(() => Date.now());
      try {
        scheduler.add(
          client({
            fps: () => 30,
            render() {
              const cost = costOf(starts.length);
              starts.push(Date.now());
              jest.setSystemTime(Date.now() + cost);
              busy += cost;
            },
          }),
        );
        const start = Date.now();
        while (Date.now() - start < 5000) jest.advanceTimersByTime(1);
      } finally {
        clock.mockRestore();
      }
      const gaps = starts.slice(1).map((time, index) => time - starts[index]);
      return { count: starts.length, gaps, load: busy / 5000 };
    };

    test('there are fewer drawings, so that the work goes on', () => {
      const { count, load } = drawWith(() => 50);
      expect(count).toBeGreaterThan(10);
      expect(load).toBeLessThanOrEqual(0.22);
    });

    test('one that took long, such as the first, does not hold up the next ones', () => {
      const { gaps } = drawWith(index => (index % 20 === 0 ? 400 : 2));
      expect(gaps[0]).toBeLessThanOrEqual(440);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(440);
    });

    test('there are always some, or it would look as if nothing happens', () => {
      const { gaps } = drawWith(() => 300);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(501);
    });
  });

  test('every client is told the same time', () => {
    const scheduler = new RenderScheduler({ fps: 10 });
    const seen = [[], []];
    seen.forEach(times => scheduler.add(client({ render: (_tick, now) => times.push(now) })));
    jest.advanceTimersByTime(1000);
    expect(seen[0].length).toBeGreaterThan(5);
    expect(seen[0]).toEqual(seen[1]);
    expect(seen[0]).toEqual([...seen[0]].sort((a, b) => a - b));
  });

  test.each([0, -5, NaN, 'fast'])('cannot be %s', fps => {
    expect(() => new RenderScheduler({ fps })).toThrow(RangeError);
  });

  test('stopping and starting does not get around it', () => {
    const scheduler = new RenderScheduler({ fps: 12 });
    const times = [];
    for (let i = 0; i < 2000; i++) {
      const kern = client({ render: () => times.push(performance.now()) });
      scheduler.add(kern);
      jest.advanceTimersByTime(1);
      scheduler.remove(kern);
    }
    expect(busiestSecond(times)).toBeLessThanOrEqual(12);
  });

  test('many requests become one drawing', () => {
    const scheduler = new RenderScheduler({ fps: 10 });
    const still = client({ moving: false });
    scheduler.add(still);
    jest.advanceTimersByTime(1000);
    const before = still.ticks.length;
    for (let i = 0; i < 1000; i++) scheduler.requestRender();
    expect(still.ticks.length).toBe(before);
    jest.advanceTimersByTime(1000);
    expect(still.ticks.length).toBe(before + 1);
  });
});

describe('nothing to do', () => {
  test('a still client is drawn once, and then there is no timer', () => {
    const scheduler = new RenderScheduler();
    const still = client({ moving: false });
    scheduler.add(still);
    jest.advanceTimersByTime(5000);
    expect(still.ticks.length).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a client that comes to rest stops the timer, and a request wakes it', () => {
    const scheduler = new RenderScheduler();
    const kern = client();
    scheduler.add(kern);
    jest.advanceTimersByTime(500);
    kern.moving = false;
    jest.advanceTimersByTime(500);
    expect(jest.getTimerCount()).toBe(0);
    kern.moving = true;
    scheduler.requestRender();
    jest.advanceTimersByTime(500);
    expect(jest.getTimerCount()).toBe(1);
  });

  test('a request without clients starts nothing', () => {
    new RenderScheduler().requestRender();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('pause and resume', () => {
  test('nothing is drawn in a pause, and it goes on where it was', () => {
    const scheduler = new RenderScheduler();
    const kern = client();
    scheduler.add(kern);
    jest.advanceTimersByTime(500);
    scheduler.pause();
    const drawn = [...kern.ticks];
    expect(jest.getTimerCount()).toBe(0);
    scheduler.requestRender();
    scheduler.add(client());
    jest.advanceTimersByTime(5000);
    expect(kern.ticks).toEqual(drawn);

    scheduler.resume();
    scheduler.resume();
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(500);
    expect(kern.ticks[drawn.length]).toBe(drawn[drawn.length - 1] + 1);
  });
});

describe('problems', () => {
  test('a client that throws is dropped, and the others go on', () => {
    const scheduler = new RenderScheduler();
    const error = new Error('no more terminal');
    const onError = jest.fn();
    const broken = client({
      onError,
      render() {
        throw error;
      },
    });
    const kern = client();
    scheduler.add(broken);
    scheduler.add(kern);
    jest.advanceTimersByTime(1000);
    expect(onError.mock.calls).toEqual([[error]]);
    expect(kern.ticks.length).toBeGreaterThan(5);
  });

  test('a client that cannot say whether it moves is dropped as well', () => {
    const scheduler = new RenderScheduler();
    const onError = jest.fn();
    const broken = client({
      onError,
      isAnimated() {
        throw new Error('no idea');
      },
    });
    const kern = client();
    scheduler.add(broken);
    scheduler.add(kern);
    expect(() => jest.advanceTimersByTime(1000)).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(broken.ticks.length).toBe(1);
    expect(kern.ticks.length).toBeGreaterThanOrEqual(10);
  });

  test('a broken client alone leaves no timer', () => {
    const scheduler = new RenderScheduler();
    scheduler.add(
      client({
        render() {
          throw new Error('broken');
        },
        onError() {
          throw new Error('also broken');
        },
      }),
    );
    expect(() => jest.advanceTimersByTime(1000)).not.toThrow();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a drawing never starts inside another one', () => {
    const scheduler = new RenderScheduler();
    let depth = 0;
    let deepest = 0;
    const kern = client({
      render() {
        depth++;
        deepest = Math.max(deepest, depth);
        scheduler.requestRender();
        scheduler.pause();
        scheduler.resume();
        depth--;
      },
    });
    scheduler.add(kern);
    jest.advanceTimersByTime(1000);
    expect(deepest).toBe(1);
    expect(jest.getTimerCount()).toBe(1);
  });

  test('a client can leave while it is drawn', () => {
    const scheduler = new RenderScheduler();
    const render = jest.fn(() => scheduler.remove(kern));
    const kern = client({ render });
    scheduler.add(kern);
    jest.advanceTimersByTime(1000);
    expect(render).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('stop and dispose', () => {
  test('stop lets go of everything, and the scheduler can be used again', () => {
    const scheduler = new RenderScheduler();
    scheduler.add(client());
    scheduler.stop();
    expect(jest.getTimerCount()).toBe(0);
    const kern = client();
    scheduler.add(kern);
    jest.advanceTimersByTime(500);
    expect(kern.ticks.length).toBeGreaterThan(1);
  });

  test('dispose is for good', () => {
    const scheduler = new RenderScheduler();
    scheduler.add(client());
    scheduler.dispose();
    scheduler.dispose();
    scheduler.add(client());
    scheduler.resume();
    scheduler.requestRender();
    expect(jest.getTimerCount()).toBe(0);
  });
});
