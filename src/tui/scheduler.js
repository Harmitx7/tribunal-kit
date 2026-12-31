'use strict';

/**
 * The only animation timer in the process. Everything that moves shares it, so drawings do not
 * overlap and the frame rate has one limit. There is no timer while nothing moves.
 *
 * Each client says how fast it moves at the moment, and the fastest one sets the pace. Drawing
 * never takes more than a part of the time: on a slow terminal there are fewer pictures, and the
 * work goes on. Because movements depend on the time and not on the pictures, they take as long.
 */

const MAX_FPS = 30;
const DEFAULT_FPS = 10;
/** The share of the time that drawing may take. */
const MAX_LOAD = 0.2;
/** However long it takes, a movement with longer breaks would look as if nothing happens. */
const MAX_BREAK = 500;

/**
 * @typedef {object} RenderClient
 * @property {(tick: number, now: number) => void} render Draws. The tick goes up by one with every
 *   drawing, and `now` is performance.now()
 * @property {() => boolean} isAnimated Whether it needs the next tick as well
 * @property {() => number} [fps] What it needs now, at most MAX_FPS. By default that of the scheduler
 * @property {(error: unknown) => void} [onError] Called once when render throws
 */

class RenderScheduler {
  /** @param {{ fps?: number }} [options] Frames per second, never more than MAX_FPS */
  constructor({ fps = DEFAULT_FPS } = {}) {
    if (!(fps > 0)) throw new RangeError(`fps must be a positive number, received ${fps}`);
    this._fps = fps;
    /** @type {Set<RenderClient>} */
    this._clients = new Set();
    /** @type {NodeJS.Timeout | null} */
    this._timer = null;
    this._tick = 0;
    this._lastRenderAt = -Infinity;
    /** How long the last two drawings took. */
    this._costs = [0, 0];
    this._isRequested = false;
    this._isPaused = false;
    this._isDisposed = false;
  }

  get isRunning() {
    return this._timer !== null;
  }

  /** Milliseconds between two drawings. */
  get interval() {
    let fps = 0;
    for (const client of this._clients) fps = Math.max(fps, client.fps ? client.fps() : this._fps);
    const wanted = Math.ceil(1000 / Math.min(MAX_FPS, fps || this._fps));
    // The shorter one: a single drawing that took long, such as the first, which loads the
    // components, says nothing about the next.
    const needed = Math.min(MAX_BREAK, Math.min(...this._costs) / MAX_LOAD);
    return Math.max(wanted, Math.ceil(needed));
  }

  /** @param {RenderClient} client */
  add(client) {
    if (this._isDisposed) return;
    this._clients.add(client);
    this.requestRender();
  }

  /** @param {RenderClient} client */
  remove(client) {
    this._clients.delete(client);
    if (this._clients.size === 0) this._cancel();
  }

  /** Asks for a drawing. Requests that come faster than the frame rate become one. */
  requestRender() {
    this._isRequested = true;
    this._schedule();
  }

  pause() {
    this._isPaused = true;
    this._cancel();
  }

  resume() {
    this._isPaused = false;
    this._schedule();
  }

  /** Lets go of every client. The scheduler can be used again. */
  stop() {
    this._clients.clear();
    this._cancel();
  }

  /** Stops for good. */
  dispose() {
    this._isDisposed = true;
    this.stop();
  }

  _cancel() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
  }

  _schedule() {
    if (this._timer || this._isPaused || this._clients.size === 0) return;
    if (!this._isRequested && ![...this._clients].some(client => this._isAnimated(client))) return;
    const wait = Math.max(0, this._lastRenderAt + this.interval - performance.now());
    this._timer = setTimeout(() => this._render(), wait);
    this._timer.unref();
  }

  /** Only the timer calls this, so one drawing cannot start inside another. */
  _render() {
    this._timer = null;
    // A timer can fire a fraction of a millisecond early.
    if (performance.now() - this._lastRenderAt < this.interval) return this._schedule();

    this._lastRenderAt = performance.now();
    this._isRequested = false;
    this._tick++;
    for (const client of [...this._clients]) this._draw(client, this._lastRenderAt);
    this._costs = [this._costs[1], performance.now() - this._lastRenderAt];
    this._schedule();
  }

  _isAnimated(client) {
    try {
      return client.isAnimated();
    } catch (error) {
      this._drop(client, error);
      return false;
    }
  }

  _draw(client, now) {
    try {
      client.render(this._tick, now);
    } catch (error) {
      this._drop(client, error);
    }
  }

  /** A picture must not break the work that it shows, so a client that throws only loses it. */
  _drop(client, error) {
    this._clients.delete(client);
    try {
      if (client.onError) client.onError(error);
    } catch {
      // The client is gone already, and there is nobody left to tell.
    }
  }
}

/** @type {RenderScheduler | null} */
let shared = null;

/** The scheduler that all components use. */
function getScheduler() {
  if (!shared) shared = new RenderScheduler();
  return shared;
}

module.exports = { RenderScheduler, getScheduler, MAX_FPS, DEFAULT_FPS };
