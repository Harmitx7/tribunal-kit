'use strict';

const fs = require('fs');
const path = require('path');

const WORKFLOW = path.join(__dirname, '../../.github/workflows/build-binaries.yml');

describe('build-binaries native probe', () => {
  const source = fs.readFileSync(WORKFLOW, 'utf8');

  test('the status probe runs inside the temporary workspace it targets', () => {
    // Native `status` rejects explicit targets outside the working directory's workspace.
    const [statusCall] = source.match(/spawnSync\(stagedBinary, \['status', probeWs[^;]*\);/) || [];
    expect(statusCall).toMatch(/cwd: probeWs\b/);
  });

  test('the temporary workspace is resolved to its real path', () => {
    expect(source).toMatch(/const probeWs = fs\.realpathSync\.native\(fs\.mkdtempSync\(/);
  });
});
