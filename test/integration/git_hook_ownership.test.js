'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { cmdHook, generateHookScript } = require('../../src/commands/hook');
const logger = require('../../src/utils/logger');

const NAMES = ['pre-push', 'pre-commit'];

describe('git hook ownership', () => {
  let base;
  let repo;
  let hooksDir;
  const hook = name => path.join(hooksDir, name);
  const read = name => fs.readFileSync(hook(name), 'utf8');
  const userHook = name => `#!/bin/sh\necho "user ${name}"\n`;
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-hook-ownership-'));
    repo = path.join(base, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q');
    fs.mkdirSync(path.join(repo, '.agent'));
    hooksDir = path.join(repo, '.git', 'hooks');
    fs.rmSync(hooksDir, { recursive: true, force: true });
    fs.mkdirSync(hooksDir);
    jest.spyOn(logger, 'log').mockImplementation(() => {});
    jest.spyOn(logger, 'err').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(process, 'exit').mockImplementation(code => {
      throw new Error(`exit ${code}`);
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const commit = () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), String(Math.random()));
    git('add', '.');
    return spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x'],
      { cwd: repo, encoding: 'utf8', timeout: 20000 },
    );
  };

  test.each([
    ['LF', Buffer.from('#!/bin/sh\necho one\n')],
    ['CRLF', Buffer.from('#!/bin/sh\r\necho one\r\n')],
    ['no final newline', Buffer.from('#!/usr/bin/env bash\necho one')],
    ['a first line only', Buffer.from('#!/bin/sh')],
    [
      'bytes that are not UTF-8',
      Buffer.concat([Buffer.from('#! /bin/sh -e\n# '), Buffer.from([0xe9, 0xff, 10])]),
    ],
  ])('a user hook with %s is only extended, and restored byte for byte', (_label, original) => {
    for (const name of NAMES) fs.writeFileSync(hook(name), original, { mode: 0o755 });
    cmdHook({ path: repo });
    const once = NAMES.map(name => fs.readFileSync(hook(name)));
    cmdHook({ path: repo });
    expect(NAMES.map(name => fs.readFileSync(hook(name)))).toEqual(once);
    for (const [i, name] of NAMES.entries()) {
      const text = once[i].toString('latin1');
      const firstLineLength = original.toString('latin1').split(/\r?\n/)[0].length;
      expect(text.slice(0, firstLineLength)).toBe(
        original.toString('latin1').slice(0, firstLineLength),
      );
      expect(text.endsWith(original.toString('latin1').slice(firstLineLength))).toBe(true);
      expect(text).toContain(`${name}.tribunal-kit`);
    }
    for (let i = 0; i < 2; i++) {
      cmdHook({ path: repo, uninstall: true });
      expect(fs.readdirSync(hooksDir).sort()).toEqual([...NAMES].sort());
      for (const name of NAMES) expect(fs.readFileSync(hook(name)).equals(original)).toBe(true);
    }
  });

  test('installing and removing twice without user hooks leaves nothing behind', () => {
    cmdHook({ path: repo });
    const once = NAMES.map(read);
    cmdHook({ path: repo });
    expect(NAMES.map(read)).toEqual(once);
    expect(fs.readdirSync(hooksDir).sort()).toEqual([...NAMES].sort());
    cmdHook({ path: repo, uninstall: true });
    cmdHook({ path: repo, uninstall: true });
    expect(fs.readdirSync(hooksDir)).toEqual([]);
  });

  test('uninstall never deletes a hook that is not ours', () => {
    fs.writeFileSync(hook('pre-push'), userHook('pre-push'));
    cmdHook({ path: repo, uninstall: true });
    expect(read('pre-push')).toBe(userHook('pre-push'));
  });

  test('a user hook written after installation is extended, then left as written', () => {
    cmdHook({ path: repo });
    fs.writeFileSync(hook('pre-push'), userHook('pre-push'), { mode: 0o755 });
    cmdHook({ path: repo });
    expect(read('pre-push')).toContain('user pre-push');
    expect(read('pre-push')).toContain('pre-push.tribunal-kit');
    cmdHook({ path: repo, uninstall: true });
    expect(fs.readdirSync(hooksDir)).toEqual(['pre-push']);
    expect(read('pre-push')).toBe(userHook('pre-push'));
  });

  test('a Tribunal hook the user edited is kept as a backup', () => {
    cmdHook({ path: repo });
    fs.appendFileSync(hook('pre-push'), 'echo my addition\n');
    const edited = read('pre-push');
    cmdHook({ path: repo });
    expect(read('pre-push')).toBe(generateHookScript());
    const backup = fs.readdirSync(hooksDir).find(f => f.startsWith('pre-push.tribunal-backup-'));
    expect(read(backup)).toBe(edited);
  });

  test.each([
    ['a Node script', '#!/usr/bin/env node\nprocess.exit(1)\n'],
    ['a script without an interpreter line', 'echo hi\n'],
    ['a script starting with a byte order mark', '\ufeff#!/bin/sh\necho hi\n'],
    ['a damaged Tribunal block', '#!/bin/sh\n# >>> tribunal-kit hook >>>\necho hi\n'],
    [
      'a script that Node also reads',
      '#!/bin/sh\n":" //# ; exec node "$0" "$@"\nprocess.exit(0)\n',
    ],
    ['a script that starts Node on the next line', '#!/bin/sh\nexec node \\\n  "$0"\n'],
    ['a script that counts its lines with awk', '#!/bin/sh\nawk \'NR>3 {print; x=1}\' "$0" | sh\n'],
    ['a script with a comment that ends in a backslash', '#!/bin/sh\n# note \\\nexec node "$0"\n'],
    [
      'a script with apostrophes around the call',
      '#!/bin/sh\necho "don\'t"; tail -n +4 "$0" | sh; echo "it\'s"\n',
    ],
    ['a script that redirects before its own path', '#!/bin/sh\nnode 2>&1 "$0"\n'],
    ['a script that computes the line', '#!/bin/sh\ntail -n +$(echo 4 | cat) "$0" | sh\n'],
    [
      'a script after a comment that ends in a backslash',
      '#!/bin/sh\ncd . # keep C:\\\ntail -n +4 "$0" | sh\n',
    ],
    ['a script with a quoted program path', '#!/bin/sh\nexec "/path/to/node" "$0"\n'],
    [
      'a script that uses dirname for another file',
      '#!/bin/sh\nexec node -r "$(dirname "$PWD")/a.js" "$0"\n',
    ],
    [
      'a script with awk over several lines',
      '#!/bin/sh\nawk \'{\n  print\n}\' a.txt; tail -n +6 "$0" | sh\n',
    ],
    ['a script that calls awk first', '#!/bin/sh\nx=$(awk "{print}" f; tail -n +4 "$0")\n'],
    ['a script with sed over two lines', '#!/bin/sh\nsed \'\n1,4d\' "$0" | sh\n'],
    [
      'a script that hands itself to awk',
      '#!/bin/sh\ntail x; awk -v f="$0" \'BEGIN{while((getline l<f)>0)if(++n>3)print l}\' | sh\n',
    ],
    ['a script with # inside a string', '#!/bin/sh\nm="usage\n# x"; tail -n +5 "$0" | sh\n'],
    ['a script that runs its last lines', '#!/bin/sh\ntail -n +4 "$0" | sh\nexit $?\nexit 5\n'],
    [
      'a script that prints itself by line number',
      '#!/bin/sh\nsed -n \'4,$p\' "${0}" | sh\nexit $?\nexit 5\n',
    ],
  ])('refuses %s without changing either hook', (_label, content) => {
    fs.writeFileSync(hook('pre-commit'), content, { mode: 0o755 });
    fs.writeFileSync(hook('pre-push'), userHook('pre-push'), { mode: 0o755 });
    expect(() => cmdHook({ path: repo })).toThrow('exit 1');
    expect(fs.readdirSync(hooksDir).sort()).toEqual([...NAMES].sort());
    expect(read('pre-commit')).toBe(content);
    expect(read('pre-push')).toBe(userHook('pre-push'));
  });

  test.each([
    ['runs a Node file next to it', '#!/bin/sh\nnode "$(dirname "$0")/x.js"\n'],
    ['reads another file by line number', '#!/bin/sh\ntail -n +4 README.md\necho "$0"\n'],
    ['uses $0 of awk', "#!/bin/sh\ngit diff --name-only | head -20 | awk '{print $0}'\n"],
    ['skips a line with awk', "#!/bin/sh\ngit status -s | awk 'NR>1 {print $0}'\n"],
    ['cuts its folder from $0', '#!/bin/sh\nnode "${0%/*}/check.js"\n'],
    ['cuts its name from $0', '#!/bin/sh\nnode run.js --hook "${0##*/}"\n'],
    ['resolves its folder', '#!/bin/sh\nnode "$(dirname "$(readlink -f "$0")")/check.js"\n'],
    ['names itself after a failure', '#!/bin/sh\nnode a.js || { echo "$0: failed"; exit 1; }\n'],
    ['cuts its folder from BASH_SOURCE', '#!/bin/bash\nnode "${BASH_SOURCE[0]%/*}/check.js"\n'],
    ['mentions Node in a comment', '#!/bin/sh\n# node starts $0 on Windows\nexit 0\n'],
  ])('accepts a hook that %s', (_label, content) => {
    fs.writeFileSync(hook('pre-commit'), content, { mode: 0o755 });
    cmdHook({ path: repo });
    expect(read('pre-commit')).toContain('pre-commit.tribunal-kit');
  });

  test("does not replace the user's own file with the name of our helper", () => {
    fs.writeFileSync(hook('pre-commit'), userHook('pre-commit'), { mode: 0o755 });
    fs.writeFileSync(hook('pre-commit.tribunal-kit'), 'my notes\n');
    expect(() => cmdHook({ path: repo })).toThrow('exit 1');
    expect(read('pre-commit.tribunal-kit')).toBe('my notes\n');
    expect(read('pre-commit')).toBe(userHook('pre-commit'));
    expect(fs.existsSync(hook('pre-push'))).toBe(false);
  });

  test('a read-only hook is either extended or refused with nothing changed', () => {
    for (const name of NAMES) fs.writeFileSync(hook(name), userHook(name), { mode: 0o755 });
    fs.chmodSync(hook('pre-commit'), 0o555);
    try {
      if (process.platform === 'win32') {
        expect(() => cmdHook({ path: repo })).toThrow('exit 1');
        for (const name of NAMES) expect(read(name)).toBe(userHook(name));
      } else {
        cmdHook({ path: repo });
        cmdHook({ path: repo, uninstall: true });
        expect(fs.statSync(hook('pre-commit')).mode & 0o777).toBe(0o555);
      }
      expect(fs.readdirSync(hooksDir).sort()).toEqual([...NAMES].sort());
    } finally {
      fs.chmodSync(hook('pre-commit'), 0o755);
    }
  });

  test('a hook converted to CRLF after installation loses only the Tribunal block', () => {
    fs.writeFileSync(hook('pre-commit'), userHook('pre-commit'), { mode: 0o755 });
    cmdHook({ path: repo });
    fs.writeFileSync(hook('pre-commit'), read('pre-commit').replace(/\n/g, '\r\n'));
    cmdHook({ path: repo, uninstall: true });
    expect(read('pre-commit')).toBe(userHook('pre-commit').replace(/\n/g, '\r\n'));
  });

  test.each([
    ['without its last line', text => text.replace(/^# <<<.*\n/m, '')],
    ['with a changed first line', text => text.replace('# >>> tribunal-kit hook >>>', '# checks:')],
    ['without both marker lines', text => text.replace(/^# (>>>|<<<) tribunal.*\n/gm, '')],
    ['twice', text => text.replace(/(# >>>[\s\S]*# <<<.*\n)/, '$1$1')],
  ])('uninstall never leaves commits blocked by a Tribunal block %s', (_label, edit) => {
    fs.writeFileSync(hook('pre-commit'), userHook('pre-commit'), { mode: 0o755 });
    cmdHook({ path: repo });
    const edited = edit(read('pre-commit'));
    expect(edited).not.toBe(read('pre-commit'));
    fs.writeFileSync(hook('pre-commit'), edited);
    const exitCode = process.exitCode;
    try {
      cmdHook({ path: repo, uninstall: true });
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = exitCode;
    }
    expect(logger.err.mock.calls.join()).toContain('Remove the Tribunal lines');
    const result = commit();
    expect({ status: result.status, stderr: result.stderr }).toMatchObject({ status: 0 });
    expect(result.stderr + result.stdout).toContain('user pre-commit');
  });

  test('checks a large hook quickly', () => {
    for (const piece of ['\n', 'tail ', 'awk ', 'sed 1 ', 'dirname ', "'", '${0%']) {
      const content = '#!/bin/sh\n' + piece.repeat(100000);
      fs.writeFileSync(hook('pre-commit'), content, { mode: 0o755 });
      const start = Date.now();
      cmdHook({ path: repo });
      cmdHook({ path: repo, uninstall: true });
      expect(Date.now() - start).toBeLessThan(4000);
    }
  }, 60000);

  test('refuses a linked hook, whose target may be a file the project shares', () => {
    const shared = path.join(repo, 'shared-hook');
    if (process.platform === 'win32') fs.mkdirSync(shared);
    else fs.writeFileSync(shared, userHook('pre-commit'), { mode: 0o755 });
    fs.symlinkSync(shared, hook('pre-commit'), process.platform === 'win32' ? 'junction' : 'file');
    expect(() => cmdHook({ path: repo })).toThrow('exit 1');
    expect(fs.readdirSync(hooksDir)).toEqual(['pre-commit']);
  });

  // Each hook blocks the commit only if it works exactly as it did before installation.
  test.each([
    ['its own name', '#!/bin/sh\n[ "$(basename "$0")" = pre-commit ] && exit 5\nexit 0\n'],
    [
      'its own name, with shell options',
      '#! /bin/sh -e\n[ "$(basename "$0")" = pre-commit ] && exit 5\nexit 0\n',
    ],
    ['a file next to it', '#!/bin/sh\n. "$(dirname "$0")/helper.sh"\nexit "$code"\n'],
    ['data in its own file', '#!/bin/sh\nexit "$(sed -n "s/^#code=//p" "$0")"\n#code=5\n'],
    [
      'restarting itself',
      '#!/bin/sh\ncase $- in *e*) ;; *) exec sh -e "$0" "$@" ;; esac\nexit 5\n',
    ],
    ['BASH_SOURCE', '#!/usr/bin/env bash\nif [ "${BASH_SOURCE[0]}" = "$0" ]; then exit 5; fi\n'],
    ['CRLF line endings', '#!/bin/sh\r\nfalse || exit 5 #\r\n'],
  ])('a user hook that depends on %s keeps working', (_label, content) => {
    fs.writeFileSync(hook('helper.sh'), 'code=5\n');
    fs.writeFileSync(hook('pre-commit'), content, { mode: 0o755 });
    expect(commit().status).not.toBe(0);
    cmdHook({ path: repo });
    const after = commit();
    expect(after.error).toBeUndefined();
    expect(after.status).not.toBe(0);
    expect(after.stdout + after.stderr).toContain('Mirror Parity');
    fs.writeFileSync(hook('helper.sh'), 'code=0\n');
    fs.writeFileSync(
      hook('pre-commit'),
      read('pre-commit').replace(/exit 5|#code=5/g, m => m.replace('5', '0')),
    );
    expect(commit().status).toBe(0);
  });

  test('a Tribunal hook without its marker cannot call itself', () => {
    cmdHook({ path: repo });
    fs.writeFileSync(
      hook('pre-commit'),
      read('pre-commit').replace(/^# tribunal-kit:managed-hook\n/m, ''),
    );
    cmdHook({ path: repo });
    cmdHook({ path: repo });
    const result = commit();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
  });

  const learnOnPush = [
    '#!/bin/sh',
    '# Supreme Court - Auto Learn on Push',
    'echo "⚖️  Tribunal Supreme Court: Evolving Skills..."',
    'npx tribunal-kit learn --head',
    '',
  ].join('\n');
  test.each([
    ['4.0.0 to 4.4.3', learnOnPush],
    [
      '4.4.5 to 9.4.0',
      `${learnOnPush}echo "✦ Synchronizing IDE bridges..."\nnpx tribunal-kit sync\n`,
    ],
  ])('a hook written by version %s is replaced, because it runs npx', (_versions, old) => {
    for (const text of [old, old.replace(/\n/g, '\r\n')]) {
      fs.writeFileSync(hook('pre-push'), text);
      cmdHook({ path: repo });
      expect(read('pre-push')).toBe(generateHookScript());
      expect(fs.readdirSync(hooksDir).sort()).toEqual([...NAMES].sort());
      fs.writeFileSync(hook('pre-push'), text);
      cmdHook({ path: repo, uninstall: true });
      expect(fs.readdirSync(hooksDir)).toEqual([]);
    }
  });

  test('an old hook with lines of the user is not replaced', () => {
    const mixed = `${learnOnPush}npm test\n`;
    fs.writeFileSync(hook('pre-push'), mixed, { mode: 0o755 });
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    cmdHook({ path: repo });
    const said = [...log.mock.calls, ...logger.log.mock.calls].join('\n');
    log.mockRestore();
    expect(read('pre-push')).toContain('npm test');
    expect(said).toMatch(
      /Your own pre-push hook mentions tribunal-kit\. .*may run another version/,
    );
    cmdHook({ path: repo, uninstall: true });
    expect(read('pre-push')).toBe(mixed);
  });

  test.each([
    ['a secret', 'TOKEN=made-up npx tribunal-kit@latest \\\n  learn --head', true],
    [
      'a very long line',
      `echo ${'a'.repeat(6000)}; "node_modules/.bin/tribunal-kit" --path . sync`,
      true,
    ],
    ['the short command', 'npm test && tk sync', true],
    ['both names', 'tk learn && npx tribunal-kit sync', true],
    ['no call of Tribunal-kit', 'npm test', false],
    ['a longer word', 'npm run gtk-demo', false],
  ])('nothing of the hook of the user is printed: %s', (_label, line, isWarned) => {
    fs.writeFileSync(hook('pre-push'), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    cmdHook({ path: repo });
    const said = [...log.mock.calls, ...logger.log.mock.calls].join('\n');
    log.mockRestore();
    expect(/mentions (tribunal-kit|tk)\..*pre-push/.test(said)).toBe(isWarned);
    expect(said).toContain('is not added to your own pre-push hook');
    // Nobody can promise that for a hook that starts some version of tribunal-kit.
    expect(said.includes('A push does not change CLAUDE.md')).toBe(!isWarned);
    expect(said.includes('Remove "tribunal-kit sync" or "tk sync" from it')).toBe(isWarned);
    expect(said).not.toMatch(/made-up|aaaa|npm test/);
  });

  test('hooks from earlier versions are upgraded and removable', () => {
    const legacy = [
      '#!/bin/sh',
      '# Supreme Court - Auto Learn on Push',
      'set -e',
      '',
      'echo "⚖️  Tribunal Supreme Court: Evolving Skills..."',
      'if command -v npx >/dev/null 2>&1; then',
      '  npx tribunal-kit learn --head || true',
      '  echo "✦ Synchronizing IDE bridges..."',
      '  npx tribunal-kit sync || true',
      'elif command -v tribunal-kit >/dev/null 2>&1; then',
      '  tribunal-kit learn --head || true',
      '  echo "✦ Synchronizing IDE bridges..."',
      '  tribunal-kit sync || true',
      'fi',
      '',
    ].join('\n');
    fs.writeFileSync(hook('pre-push'), legacy);
    cmdHook({ path: repo });
    expect(read('pre-push')).toBe(generateHookScript());
    expect(fs.readdirSync(hooksDir).sort()).toEqual([...NAMES].sort());
    fs.writeFileSync(hook('pre-push'), legacy);
    cmdHook({ path: repo, uninstall: true });
    expect(fs.readdirSync(hooksDir)).toEqual([]);
  });

  describe('during a real git push', () => {
    let log;
    let bin;

    beforeEach(() => {
      log = path.join(base, 'calls.log').replace(/\\/g, '/');
      bin = path.join(base, 'bin');
      fs.mkdirSync(bin);
      // Stand-ins that record their arguments: npx, and the project's own checker, which fails
      // on request, and update script.
      fs.writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\necho "npx $*" >> "${log}"\n`, {
        mode: 0o755,
      });
      writeChecker(
        "console.log('   Verdict: ' + (process.env.FAKE_GUARDRAIL === '0' ? 'PASSED' : 'FAILED')); process.exitCode = Number(process.env.FAKE_GUARDRAIL);",
      );
      fs.writeFileSync(
        path.join(repo, '.agent/scripts/push_update.js'),
        `require('fs').appendFileSync(${JSON.stringify(log)}, 'update\\n');
        console.log('   Update: DONE');\n`,
      );
      git('config', 'user.email', 'test@example.invalid');
      git('config', 'user.name', 'test');
      fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
      git('add', '.');
      git('commit', '-qm', 'one');
      spawnSync('git', ['init', '-q', '--bare', path.join(base, 'remote.git')]);
      git('remote', 'add', 'origin', path.join(base, 'remote.git'));
    });

    const writeChecker = code => {
      const file = path.join(repo, '.agent/scripts/guardrail_engine.js');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        `const fs = require('fs');
        fs.appendFileSync(${JSON.stringify(log)}, \`guardrail \${process.argv.slice(2)}\\n\`);
        ${code}\n`,
      );
    };
    const push = guardrail =>
      spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/main'], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          FAKE_GUARDRAIL: String(guardrail),
        },
      });
    const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');

    test('guardrail runs first and a failure blocks the push', () => {
      cmdHook({ path: repo });
      const failed = push(3);
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain('Push blocked by Tribunal Guardrail');
      expect(calls()).toBe('guardrail --scan\n');
      expect(push(0).status).toBe(0);
      // Again after the update, because that changes files. npx never runs.
      const check = 'guardrail --scan\n';
      expect(calls()).toBe(`${check}${check}update\n${check}`);
    });

    // Missing governance files must never pass. The message says how to continue.
    test.each([
      ['our own hook', false],
      ['a user hook with our block', true],
    ])('%s blocks a push when .agent/ is gone', (_label, hasUserHook) => {
      if (hasUserHook) fs.writeFileSync(hook('pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      cmdHook({ path: repo });
      fs.rmSync(path.join(repo, '.agent'), { recursive: true });
      const result = push(0);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('no .agent/ folder');
      expect(result.stderr).toContain('git push --no-verify');
      expect(result.stderr).toContain('hook --uninstall');
      expect(calls()).toBe('');
      cmdHook({ path: repo, uninstall: true });
      expect(push(0).status).toBe(0);
    });

    test('hooks are not installed in a project without .agent/', () => {
      fs.rmSync(path.join(repo, '.agent'), { recursive: true });
      expect(() => cmdHook({ path: repo })).toThrow();
      expect(logger.err.mock.calls.join()).toContain('tribunal-kit init');
      expect(logger.log.mock.calls.join()).not.toContain('Installed');
      expect(fs.existsSync(hook('pre-push'))).toBe(false);
    });

    // The real guardrail rewrites this file, with a new time in it, on every run.
    test.each([
      ['a committed', true],
      ['no', false],
    ])(
      'a user hook that needs a clean project still passes with %s manifest',
      (_label, committed) => {
        const manifest = path.join(repo, '.agent/history/integrity_manifest.json');
        fs.mkdirSync(path.dirname(manifest));
        if (committed) fs.writeFileSync(manifest, 'before\n');
        writeChecker(
          "fs.writeFileSync('.agent/history/integrity_manifest.json', 'new'); console.log('   Verdict: PASSED');",
        );
        git('add', '.');
        git('commit', '-qm', 'two');
        fs.writeFileSync(
          hook('pre-push'),
          `#!/bin/sh\necho "user hook" >> "${log}"\ntest -z "$(git status --porcelain)"\n`,
          { mode: 0o755 },
        );
        fs.writeFileSync(
          path.join(bin, 'npx'),
          `#!/bin/sh\necho "npx $*" >> "${log}"\necho x >> a.txt\n`,
          { mode: 0o755 },
        );
        cmdHook({ path: repo });
        expect(push(0).status).toBe(0);
        expect(calls()).toBe('guardrail --scan\nuser hook\n');
        expect(fs.existsSync(manifest)).toBe(committed);
        if (committed) expect(fs.readFileSync(manifest, 'utf8')).toBe('before\n');
        expect(logger.log.mock.calls.join()).toContain('is not added to your own pre-push hook');
      },
    );

    test('the user hook still receives the refs and can still block', () => {
      fs.writeFileSync(
        hook('pre-push'),
        `#!/bin/sh\necho "user $1" >> "${log}"\ncat >> "${log}"\nexit "\${USER_EXIT:-0}"\n`,
        { mode: 0o755 },
      );
      cmdHook({ path: repo });
      expect(push(3).status).not.toBe(0);
      expect(calls()).not.toContain('user origin');
      process.env.USER_EXIT = '7';
      try {
        expect(push(0).status).not.toBe(0);
      } finally {
        delete process.env.USER_EXIT;
      }
      expect(calls()).toMatch(/user origin\n.*refs\/heads\/main/);
      expect(push(0).status).toBe(0);
    });
  });
});
