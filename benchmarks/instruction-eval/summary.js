'use strict';
// node summary.js results.jsonl [...]: pass rate and cost per scenario and arm.
const fs = require('fs');
const rows = process.argv.slice(2).flatMap(file =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line)),
);
const mean = (list, key) => list.reduce((sum, row) => sum + (row[key] || 0), 0) / list.length;
const groups = new Map();
for (const row of rows) {
  const key = `${row.scenario} | ${row.arm} | ${row.model}`;
  groups.set(key, [...(groups.get(key) || []), row]);
}
for (const [key, all] of [...groups].sort()) {
  const ok = all.filter(row => !row.error);
  if (ok.length === 0) {
    console.log(`${key} | only errors (${all.length})`);
    continue;
  }
  const notes = [...new Set(ok.filter(row => !row.pass).map(row => row.notes.slice(0, 110)))].join(
    ' / ',
  );
  console.log(
    `${key} | ${ok.filter(row => row.pass).length}/${ok.length} | in ${Math.round(mean(ok, 'tokensIn'))} out ${Math.round(mean(ok, 'tokensOut'))} turns ${mean(ok, 'turns').toFixed(1)} | announced ${ok.filter(row => /\*\*Activated\*\*/.test(row.text + row.said)).length}${all.length > ok.length ? ` | errors ${all.length - ok.length}` : ''}${notes ? ` | ${notes}` : ''}`,
  );
}
