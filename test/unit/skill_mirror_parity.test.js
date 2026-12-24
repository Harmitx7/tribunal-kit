'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { verifyDirParity } = require('../../scripts/sync-skills');

it('detects mirror additions, missing files and changed files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-parity-'));
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  try {
    fs.writeFileSync(path.join(source, 'common'), 'one');
    fs.writeFileSync(path.join(target, 'common'), 'two');
    fs.writeFileSync(path.join(source, 'missing'), 'one');
    fs.writeFileSync(path.join(target, 'extra'), 'one');
    expect(verifyDirParity(source, target)).toEqual(
      expect.arrayContaining(['common', 'missing', 'extra']),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
