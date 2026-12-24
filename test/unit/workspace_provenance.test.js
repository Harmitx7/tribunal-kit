'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { fingerprintWorkspace } = require('../../src/execution/workspace_provenance');

it('binds tracked, deleted and untracked file contents to a workspace snapshot', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-provenance-'));
  try {
    execFileSync('git', ['init', '-q', root]);
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'before');
    execFileSync('git', ['add', 'tracked.txt'], { cwd: root });
    const before = fingerprintWorkspace(root);
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'after');
    const changed = fingerprintWorkspace(root);
    expect(changed).not.toBe(before);
    fs.writeFileSync(path.join(root, 'new.txt'), 'new');
    expect(fingerprintWorkspace(root)).not.toBe(changed);
    fs.unlinkSync(path.join(root, 'tracked.txt'));
    expect(fingerprintWorkspace(root)).not.toBe(changed);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
