'use strict';

const EventEmitter = require('events');
const childProcess = require('child_process');
const { runShellAsync } = require('../../src/utils/helpers');

describe('PREREQ-W1-01 — runShellAsync subprocess & timer lifecycle hardening', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function createFakeChild(withKill = true) {
    const emitter = new EventEmitter();
    if (withKill) {
      emitter.kill = jest.fn();
    }
    return emitter;
  }

  test('rejects cleanly without arming timers when spawn throws synchronously', async () => {
    jest.useFakeTimers();
    const spawnSpy = jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
      throw new Error('EACCES sync spawn error');
    });

    await expect(runShellAsync('node', ['-v'], { timeout: 5000 })).rejects.toThrow(
      'EACCES sync spawn error',
    );
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rejects without arming timers when spawn returns undefined or invalid child handle', async () => {
    jest.useFakeTimers();
    jest.spyOn(childProcess, 'spawn').mockReturnValueOnce(undefined).mockReturnValueOnce({});

    await expect(runShellAsync('node', ['-v'], { timeout: 5000 })).rejects.toThrow(
      /invalid child process/i,
    );
    expect(jest.getTimerCount()).toBe(0);

    await expect(runShellAsync('node', ['-v'], { timeout: 5000 })).rejects.toThrow(
      /invalid child process/i,
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  test('resolves on exit 0, rejects on non-zero, and clears timer & child listeners', async () => {
    jest.useFakeTimers();
    const childOk = createFakeChild();
    const childFail = createFakeChild();
    jest.spyOn(childProcess, 'spawn').mockReturnValueOnce(childOk).mockReturnValueOnce(childFail);

    const pOk = runShellAsync('node', ['-v'], { timeout: 5000 });
    expect(jest.getTimerCount()).toBe(1);
    childOk.emit('close', 0);
    await expect(pOk).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
    expect(childOk.listenerCount('close')).toBe(0);
    expect(childOk.listenerCount('error')).toBe(0);

    const pFail = runShellAsync('node', ['-v'], { timeout: 5000 });
    childFail.emit('close', 2);
    await expect(pFail).rejects.toThrow('Command failed with exit code 2');
    expect(jest.getTimerCount()).toBe(0);
    expect(childFail.listenerCount('close')).toBe(0);
    expect(childFail.listenerCount('error')).toBe(0);
  });

  test('clears timer and listeners on async child error event and ignores late close', async () => {
    jest.useFakeTimers();
    const child = createFakeChild();
    jest.spyOn(childProcess, 'spawn').mockReturnValueOnce(child);

    const p = runShellAsync('node', ['-v'], { timeout: 5000 });
    child.emit('error', new Error('ENOENT async'));
    await expect(p).rejects.toThrow('ENOENT async');

    expect(jest.getTimerCount()).toBe(0);
    expect(child.listenerCount('close')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);

    // Late close after rejection must not throw
    expect(() => child.emit('close', 0)).not.toThrow();
  });

  test('timeout kills child, detaches listeners, and surfaces kill errors safely without throwing', async () => {
    jest.useFakeTimers();
    const child = createFakeChild(true);
    child.kill.mockImplementation(() => {
      throw new Error('ESRCH kill failed');
    });
    jest.spyOn(childProcess, 'spawn').mockReturnValueOnce(child);

    const p = runShellAsync('node', ['-v'], { timeout: 100 });
    jest.advanceTimersByTime(100);

    await expect(p).rejects.toThrow(/timed out after 100ms.*failed to terminate child: ESRCH kill failed/i);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(jest.getTimerCount()).toBe(0);

    // Late error after timeout must not throw ERR_UNHANDLED_ERROR; late close tears down guard handlers
    expect(() => child.emit('error', new Error('late error'))).not.toThrow();
    expect(() => child.emit('close', 143)).not.toThrow();
    expect(child.listenerCount('close')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);
  });

  test('supports pre-aborted and in-flight AbortSignal cancellation with listener cleanup', async () => {
    jest.useFakeTimers();
    const spawnSpy = jest.spyOn(childProcess, 'spawn');
    const preAborted = new AbortController();
    preAborted.abort(new Error('already aborted'));

    await expect(
      runShellAsync('node', ['-v'], { signal: preAborted.signal }),
    ).rejects.toThrow('already aborted');
    expect(spawnSpy).not.toHaveBeenCalled();

    const child = createFakeChild(true);
    spawnSpy.mockReturnValueOnce(child);
    const ac = new AbortController();
    const p = runShellAsync('node', ['-v'], { timeout: 5000, signal: ac.signal });
    ac.abort(new Error('cancelled by caller'));

    await expect(p).rejects.toThrow('cancelled by caller');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(jest.getTimerCount()).toBe(0);
    expect(() => child.emit('error', new Error('late abort error'))).not.toThrow();
    child.emit('close', null);
    expect(child.listenerCount('close')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);
  });
});
