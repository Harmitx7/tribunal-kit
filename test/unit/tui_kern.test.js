'use strict';

/** KERN: its drawing, and how it follows the events of an operation. */

const { EVENT_TYPES } = require('../../src/activity/types');
const { inTerminal, TRUECOLOR } = require('../helpers/terminal');
const { visibleWidth, stripAnsi } = require('../../src/tui/text');

const kern = () => require('../../src/tui/kern');
const { KERN_STATES, KernStateMachine } = kern();

const STATES = ['idle', 'scanning', 'thinking', 'working', 'success', 'warning', 'error'];
const MOVING = ['scanning', 'thinking', 'working'];
const SIZES = ['full', 'compact'];

/** The rows of the full drawing that belong to the face, and to the legs. */
const PARTS = { true: { face: [2, 3], legs: [5, 6] }, false: { face: [3], legs: [5, 6] } };

/** Every frame of a state, by drawing far more ticks than an animation has. */
const framesOf = (state, options = {}) => {
  const seen = new Map();
  for (let tick = 0; tick < 100; tick++) {
    const lines = kern().renderKern({ state, tick, ...options });
    seen.set(lines.join('\n'), lines);
  }
  return [...seen.values()];
};

test('has the seven states', () => {
  expect(Object.values(KERN_STATES).sort()).toEqual([...STATES].sort());
});

describe.each(SIZES)('the %s drawing', size => {
  const [height, width] = size === 'full' ? [7, 13] : [1, 5];

  describe.each([true, false])('with Unicode %s', unicode => {
    test('has the same proportions in every frame', () => {
      const wrong = STATES.flatMap(state => framesOf(state, { size, unicode })).filter(
        lines => lines.length !== height || lines.some(line => visibleWidth(line) !== width),
      );
      expect(wrong).toEqual([]);
    });

    test('changes only the face and the legs', () => {
      const parts = PARTS[unicode];
      const hoods = STATES.flatMap(state => framesOf(state, { size, unicode })).map(lines =>
        lines
          .map(stripAnsi)
          .map((line, row) => {
            if (size === 'full' && parts.legs.includes(row)) return '';
            const isFace = size === 'compact' || parts.face.includes(row);
            return isFace ? line.slice(0, 1) + line.slice(-1) : line;
          })
          .join('\n'),
      );
      expect(new Set(hoods).size).toBe(1);
    });

    test('takes steps only while it works', () => {
      if (size === 'compact') return;
      const legsOf = state =>
        new Set(
          framesOf(state, { size, unicode }).map(lines => stripAnsi(lines.slice(5).join('\n'))),
        );
      const standing = [...legsOf('success')];
      for (const state of STATES) {
        if (state === 'working') expect(legsOf(state).size).toBeGreaterThan(1);
        else expect([state, ...legsOf(state)]).toEqual([state, ...standing]);
      }
    });

    test('moves only while something is going on', () => {
      const moving = STATES.filter(state => framesOf(state, { size, unicode }).length > 1);
      expect(moving).toEqual(MOVING);
    });

    test('tells the states apart without colour', () => {
      const still = STATES.map(state =>
        stripAnsi(kern().renderKern({ state, size, unicode }).join('\n')),
      );
      expect(new Set(still).size).toBe(STATES.length);
    });
  });

  test('is ASCII without Unicode', () => {
    const text = STATES.flatMap(state => framesOf(state, { size, unicode: false })).join('');
    expect(stripAnsi(text)).toMatch(/^[\x20-\x7e,]+$/);
  });

  test('is crimson with white eyes, and has no background', () => {
    const text = inTerminal({ env: TRUECOLOR }, () => framesOf('working', { size }).join(''));
    expect(text).toContain('\x1b[38;2;237;37;78m');
    expect(text).toContain('\x1b[38;2;255;255;255m');
    expect(text).not.toMatch(/\x1b\[(?:[\d;]*;)?48;/);
  });

  test.each([{ NO_COLOR: '1' }, { FORCE_COLOR: '0' }])('has no escape codes with %j', env => {
    const text = inTerminal({ env: { ...TRUECOLOR, ...env } }, () =>
      STATES.flatMap(state => framesOf(state, { size })).join(''),
    );
    expect(text).not.toContain('\x1b');
  });
});

test('follows the terminal when nobody says whether it has Unicode', () => {
  const draw = terminal =>
    inTerminal(terminal, () => stripAnsi(kern().renderKern({ state: 'idle' }).join('')));
  expect(draw({ env: TRUECOLOR })).toMatch(/[▀-▟]/);
  expect(draw({ env: {}, platform: 'win32' })).toMatch(/^[\x20-\x7e]+$/);
});

test('a frame is drawn once and then reused', () => {
  const draw = () => kern().renderKern({ state: 'working', tick: 3 });
  expect(draw()).toBe(draw());
});

test('an unknown state or size is a programming error', () => {
  expect(() => kern().renderKern({ state: 'sleeping' })).toThrow(TypeError);
  expect(() => kern().renderKern({ state: 'toString' })).toThrow(TypeError);
  expect(() => kern().renderKern({ state: 'idle', size: 'huge' })).toThrow(TypeError);
});

describe('events', () => {
  const event = (eventType, fields = {}) => ({ eventType, operationId: 'op-1', ...fields });
  const started = () => {
    const machine = new KernStateMachine();
    machine.handle(event('operation_started'));
    return machine;
  };
  const after = (...types) => {
    const machine = started();
    types.forEach(type => machine.handle(event(type)));
    return machine;
  };

  test('nothing is going on at first', () => {
    expect(new KernStateMachine()).toMatchObject({ state: 'idle', isFinal: false });
  });

  test.each([
    ['operation_started', 'working'],
    ['evidence_collecting', 'scanning'],
    ['analysis_started', 'thinking'],
    ['analysis_in_progress', 'thinking'],
    ['tool_execution_started', 'working'],
    ['tool_executing', 'working'],
    ['tests_running', 'working'],
    ['progress_updated', 'working'],
    ['progress_batch', 'working'],
    ['retry_started', 'working'],
    ['retry_in_progress', 'working'],
    ['approval_required', 'warning'],
    ['human_approval_required', 'warning'],
    ['operation_blocked', 'warning'],
    ['stall_suspected', 'warning'],
    ['validation_failed', 'error'],
  ])('%s shows %s, and the operation goes on', (type, state) => {
    // From another state, so that a mapping that does nothing cannot pass.
    const machine = after(state === 'thinking' ? 'tool_executing' : 'analysis_in_progress');
    expect(machine.handle(event(type))).toBe(true);
    expect(machine).toMatchObject({ state, isFinal: false });
  });

  test.each([
    'agent_activated',
    'skill_activated',
    'evidence_collected',
    'validation_passed',
    'warning_detected',
  ])('%s leaves the state alone', type => {
    const machine = after('analysis_in_progress');
    expect(machine.handle(event(type))).toBe(false);
    expect(machine.state).toBe('thinking');
  });

  test('every event type of the activity layer has a decision', () => {
    const { EVENT_STATES } = kern();
    expect(Object.keys(EVENT_STATES).sort()).toEqual(Object.values(EVENT_TYPES).sort());
  });

  test('an operation can finish without the states in between', () => {
    expect(after('operation_completed')).toMatchObject({ state: 'success', isFinal: true });
  });

  test('completed with a warning is a warning', () => {
    const machine = after('warning_detected', 'tool_executing', 'operation_completed');
    expect(machine).toMatchObject({ state: 'warning', isFinal: true, warnings: 1 });
  });

  test('a warning is shown when no work is going on', () => {
    const machine = new KernStateMachine();
    machine.handle(event('warning_detected'));
    expect(machine).toMatchObject({ state: 'warning', isFinal: false });
  });

  test('cancelled is neither success nor failure', () => {
    expect(after('operation_cancelled')).toMatchObject({ state: 'idle', isFinal: true });
  });

  test('a failed check is final only when the operation failed', () => {
    const running = started();
    running.handle(event('validation_failed'), 'running');
    expect(running).toMatchObject({ state: 'error', isFinal: false });
    running.handle(event('tool_executing'), 'running');
    expect(running.state).toBe('working');

    running.handle(event('validation_failed'), 'failed');
    expect(running).toMatchObject({ state: 'error', isFinal: true });
  });

  describe('after the end', () => {
    const ended = {
      success: () => after('operation_completed'),
      warning: () => after('warning_detected', 'operation_completed'),
      cancelled: () => after('operation_cancelled'),
      error: () => {
        const machine = started();
        machine.handle(event('validation_failed'), 'failed');
        return machine;
      },
    };

    test.each(Object.keys(ended))('%s ignores every event of the same operation', name => {
      const retries = ['retry_started', 'retry_in_progress'];
      for (const type of Object.values(EVENT_TYPES)) {
        if (name === 'error' && retries.includes(type)) continue;
        const machine = ended[name]();
        const { state } = machine;
        expect([type, machine.handle(event(type)), machine.state, machine.isFinal]).toEqual([
          type,
          false,
          state,
          true,
        ]);
      }
    });

    test('a retry reopens a failed operation', () => {
      const machine = ended.error();
      expect(machine.handle(event('retry_in_progress'), 'retrying')).toBe(true);
      expect(machine).toMatchObject({ state: 'working', isFinal: false });
    });

    test('another operation begins again, without the old warnings', () => {
      const machine = ended.warning();
      machine.handle(event('operation_started', { operationId: 'op-2' }));
      machine.handle(event('operation_completed', { operationId: 'op-2' }));
      expect(machine).toMatchObject({ state: 'success', isFinal: true, warnings: 0 });
    });

    test('another operation does not, when KERN is told which one to follow', () => {
      const machine = new KernStateMachine({ operationId: 'op-1' });
      machine.handle(event('operation_started'));
      machine.handle(event('operation_completed'));
      expect(machine.handle(event('operation_started', { operationId: 'op-2' }))).toBe(false);
      expect(machine.state).toBe('success');
    });
  });

  describe('of a child operation', () => {
    const child = type => event(type, { operationId: 'child' });

    test.each(['operation_completed', 'operation_cancelled', 'validation_failed'])(
      '%s does not end the operation',
      type => {
        const machine = started();
        expect(machine.handle(child(type), 'failed')).toBe(false);
        expect(machine).toMatchObject({ state: 'working', isFinal: false });
      },
    );

    test('show what is going on', () => {
      const machine = started();
      machine.handle(child('analysis_in_progress'));
      expect(machine.state).toBe('thinking');
      machine.handle(child('operation_blocked'));
      expect(machine.state).toBe('warning');
    });
  });

  test('an event without an operation belongs to the current one', () => {
    const machine = started();
    machine.handle({ eventType: 'analysis_in_progress' });
    expect(machine.state).toBe('thinking');
    machine.handle({ eventType: 'operation_completed' });
    expect(machine).toMatchObject({ state: 'success', isFinal: true });
  });

  test('an operation does not need an identifier', () => {
    const machine = new KernStateMachine();
    machine.handle({ eventType: 'operation_started' });
    machine.handle({ eventType: 'operation_completed' });
    expect(machine).toMatchObject({ state: 'success', isFinal: true });
  });

  test('a repeated event changes nothing', () => {
    const machine = after('tool_executing');
    expect(machine.handle(event('tool_executing'))).toBe(false);
  });

  test.each([undefined, null, {}, 'text', { eventType: 'unheard_of' }, { eventType: 'toString' }])(
    '%j is ignored',
    value => {
      const machine = started();
      expect(machine.handle(value)).toBe(false);
      expect(machine.state).toBe('working');
    },
  );
});

test('requiring it starts no timer and prints nothing', () => {
  const spies = [
    jest.spyOn(global, 'setTimeout'),
    jest.spyOn(global, 'setInterval'),
    jest.spyOn(process, 'on'),
    jest.spyOn(process.stdout, 'write').mockReturnValue(true),
    jest.spyOn(process.stderr, 'write').mockReturnValue(true),
  ];
  jest.isolateModules(() => require('../../src/tui/kern'));
  const calls = spies.map(spy => spy.mock.calls.length);
  spies.forEach(spy => spy.mockRestore());
  expect(calls).toEqual([0, 0, 0, 0, 0]);
});
