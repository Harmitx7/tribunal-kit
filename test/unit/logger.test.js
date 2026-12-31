'use strict';

const logger = require('../../src/utils/logger');

describe('src/utils/logger', () => {
  let logSpy;
  let errSpy;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    logger.setLogLevels(false, false);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    logger.setLogLevels(false, false);
  });

  test('colors and formatting functions return correct ANSI-wrapped strings', () => {
    // Asks for colour, because a test run is not a terminal. See logger_color.test.js.
    const { NO_COLOR, FORCE_COLOR } = process.env;
    delete process.env.NO_COLOR;
    process.env.FORCE_COLOR = '1';
    try {
      expect(logger.colorize('red', 'hello')).toBe(`${logger.C.red}hello${logger.C.reset}`);
      expect(logger.c('green', 'world')).toBe(`${logger.C.green}world${logger.C.reset}`);
      expect(logger.bold('bold text')).toBe(`${logger.C.bold}bold text${logger.C.reset}`);
      expect(logger.C.reset).toBe('\x1b[0m');
    } finally {
      if (NO_COLOR !== undefined) process.env.NO_COLOR = NO_COLOR;
      if (FORCE_COLOR === undefined) delete process.env.FORCE_COLOR;
      else process.env.FORCE_COLOR = FORCE_COLOR;
    }
  });

  test('log, ok, warn, dim log to console.log when not quiet', () => {
    logger.log('standard message');
    expect(logSpy).toHaveBeenCalledWith('standard message');

    logger.ok('success message');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('success message'));

    logger.warn('warning message');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('warning message'));

    logger.dim('dim message');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('dim message'));
  });

  test('log, ok, warn, dim suppress output when quiet is true', () => {
    logger.setLogLevels(true, false);

    logger.log('should be suppressed');
    logger.ok('should be suppressed');
    logger.warn('should be suppressed');
    logger.dim('should be suppressed');

    expect(logSpy).not.toHaveBeenCalled();
  });

  test('err always logs to console.error regardless of quiet setting', () => {
    logger.setLogLevels(true, false);
    logger.err('fatal error');
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('fatal error'));
  });

  test('dbg only logs when verbose is true', () => {
    logger.setLogLevels(false, false);
    logger.dbg('debug info');
    expect(logSpy).not.toHaveBeenCalled();

    logger.setLogLevels(false, true);
    logger.dbg('debug info');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('debug info'));
  });
});
