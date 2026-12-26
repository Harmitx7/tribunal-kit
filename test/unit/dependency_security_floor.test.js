'use strict';

const lock = require('../../package-lock.json');

// Minimum patched versions for the advisories that failed the release audit gate.
const PATCHED_FLOORS = [
  { name: 'ws', floor: [8, 23, 0], advisories: 'GHSA-37g9-w4hg-h9qr' },
  {
    name: 'cross-spawn',
    floor: [7, 1, 1],
    advisories: 'GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f',
  },
];

function isAtLeast(version, floor) {
  const parts = version.split('-')[0].split('.').map(Number);
  for (let i = 0; i < floor.length; i++) {
    if (parts[i] !== floor[i]) return parts[i] > floor[i];
  }
  return !version.includes('-');
}

describe('lockfile security floors', () => {
  test.each(PATCHED_FLOORS)('every locked $name is patched ($advisories)', ({ name, floor }) => {
    const locked = Object.entries(lock.packages).filter(
      ([location]) => location === `node_modules/${name}` || location.endsWith(`/node_modules/${name}`)
    );
    expect(locked.length).toBeGreaterThan(0);
    const vulnerable = locked.filter(([, entry]) => !isAtLeast(entry.version, floor));
    expect(vulnerable.map(([location, entry]) => `${location}@${entry.version}`)).toEqual([]);
  });
});
