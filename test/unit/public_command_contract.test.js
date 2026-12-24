'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ts = require('typescript');

it('exposes the same commands in CommonJS, ESM, and TypeScript declarations', () => {
  const root = path.resolve(__dirname, '../..');
  const script = `import * as esm from './src/esm/index.mjs'; import { createRequire } from 'node:module'; const cjs=createRequire(import.meta.url)('./src/cli.js'); const names=o=>Object.keys(o).filter(k=>/^cmd[A-Z]/.test(k)).sort(); console.log(JSON.stringify({cjs:names(cjs),esm:names(esm)}));`;
  const runtime = JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
    }),
  );
  const source = ts.createSourceFile(
    'index.d.ts',
    fs.readFileSync(path.join(root, 'src/index.d.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const declared = source.statements
    .filter(
      node =>
        ts.isFunctionDeclaration(node) &&
        node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword),
    )
    .map(node => node.name?.text)
    .filter(name => /^cmd[A-Z]/.test(name))
    .sort();
  expect(runtime.esm).toEqual(runtime.cjs);
  expect(declared).toEqual(runtime.cjs);
});
