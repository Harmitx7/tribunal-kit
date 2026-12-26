'use strict';

/** TK-005: every form of package import counts, and text that only looks like one does not. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const ts = require('typescript');

const { extractPackageNames } = require('../../.agent/scripts/dependency_analyzer');

const names = source => [...extractPackageNames(source)].sort();

describe('package names found in source text (TK-005)', () => {
  test.each([
    ['multi-line import', "import {\n  a,\n  b as c,\n} from 'pkg';", ['pkg']],
    ['multi-line re-export', "export {\n  a,\n} from 'pkg';", ['pkg']],
    ['side-effect import', "import 'pkg/styles.css';", ['pkg']],
    ['side-effect import without spaces', 'import"pkg"', ['pkg']],
    ['compact import', 'import{a}from"pkg"', ['pkg']],
    ['namespace import', "import * as x from '@scope/pkg/deep';", ['@scope/pkg']],
    ['default and named', "import d, { a } from 'pkg';", ['pkg']],
    ['star re-export', "export * from 'pkg'; export * as n from 'two';", ['pkg', 'two']],
    ['string export name', "import { 'a-b' as c } from 'pkg';", ['pkg']],
    ['import attributes', "import j from 'pkg/x.json' with { type: 'json' };", ['pkg']],
    ['type import', "import type { T } from 'pkg'; export type { U } from 'two';", ['pkg', 'two']],
    ['TypeScript require', "import x = require('pkg');", ['pkg']],
    ['type position import', "let a: import('pkg').T;", ['pkg']],
    ['dynamic import', "await import('pkg')", ['pkg']],
    ['dynamic import with options', "import('pkg', { with: { type: 'json' } })", ['pkg']],
    ['dynamic import with a comment', "import(/* webpackChunkName: 'x' */ 'pkg')", ['pkg']],
    ['multi-line dynamic import', "import(\n  'pkg'\n)", ['pkg']],
    ['plain template', 'import(`pkg`); require(`two`)', ['pkg', 'two']],
    ['comment inside', "import { a /* from 'no' */ } // 'no'\n from 'pkg';", ['pkg']],
    ['require in spread', "[...require('pkg')]", ['pkg']],
    ['require in template expression', "`x ${require('pkg')} y`", ['pkg']],
    ['after a string with slashes', "const u = 'http://x'; const p = require('pkg');", ['pkg']],
    [
      'after a string with a comment opener',
      "const g = 'src/**'; import('pkg'); const h = '*/';",
      ['pkg'],
    ],
    ['after a regular expression', "const r = /['\"`]/; require('pkg');", ['pkg']],
    ['after a regular expression in if', "if (x) /`/.test(y);\nrequire('pkg');", ['pkg']],
    ['after a class with a slash', "x = /[/'`]/g; require('pkg');", ['pkg']],
    ['after division', "const a = b / c; require('pkg'); const d = e / f;", ['pkg']],
    ['after JSX text with an apostrophe', "const a = <p>Don't</p>;\nrequire('pkg');", ['pkg']],
    ['after JSX text with a backtick', "const a = <p>a ` b</p>;\nrequire('pkg');", ['pkg']],
    ['after JSX text on the same line', "const a = <p>don't</p>; require('pkg');", ['pkg']],
    ['inside JSX between apostrophes', "const a = <p>don't {require('pkg')} can't</p>;", ['pkg']],
    ['after x++ and a division', "i++ /2; const s = '/'; require('pkg');", ['pkg']],
    ['after x! and a division', "const a = x! /2; const s = '/'; require('pkg');", ['pkg']],
    ['regular expression after not', "if (! /'/.test(x)) require('pkg');", ['pkg']],
    ['quote right after a keyword', "function f(){return'a'} import a from'pkg';", ['pkg']],
    ['quote right after a type keyword', "type A = keyof'x /'; require('pkg');", ['pkg']],
    ['optional call', "require?.('pkg');", ['pkg']],
    ['first line for Unix', "#!/usr/bin/env node 'x\nrequire('pkg');", ['pkg']],
    ['escaped quote', "const a = 'it\\'s'; require('pkg');", ['pkg']],
    ['Windows line endings', "import {\r\n  a,\r\n} from 'pkg';\r\n", ['pkg']],
    ['byte order mark', "\uFEFFimport 'pkg';", ['pkg']],
    ['node scheme', "import fs from 'node:fs';", ['node:fs']],
  ])('finds: %s', (_label, source, expected) => expect(names(source)).toEqual(expected));

  test.each([
    ['line comment', "// import 'no';\n// require('no')"],
    ['block comment', "/* import 'no'; require('no') */"],
    ['string', 'const s = "require(\'no\')"; const t = \'import "no"\';'],
    ['template text', "const t = `\nimport x from 'no';\nrequire('no')\n`;"],
    ['nested template text', "const t = `${a ? `require('no')` : ''} import 'no'`;"],
    ['regular expression', "const r = /require('no')/;"],
    ['relative paths', "import './a'; require('../b'); import('.')"],
    ['computed name', "require('no' + x); import(`no-${x}`); require(x)"],
    ['method named require', "loader.require('no'); loader?.import('no');"],
    ['property named import', "const o = { import: 'no', export: 'no', from: 'no' };"],
    ['import.meta', "import.meta.url; const from = 'no';"],
    ['local export then string', "export { a };\nconst from = 'no';"],
    ['export of a value', "export const from = 'no'; export default 'no';"],
    [
      'names that cannot be packages',
      "import '#internal'; import '@/alias'; import '~/x'; import '/abs'; import 'https://x.y/z';",
    ],
  ])('ignores: %s', (_label, source) => expect(names(source)).toEqual([]));

  test('agrees with the TypeScript parser on this repository', () => {
    const root = path.resolve(__dirname, '../..');
    const files = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!/^(node_modules|\.git|target|\.tribunal)$/.test(entry.name)) walk(full);
        } else if (/\.(?:[cm]?js|jsx|tsx?)$/.test(entry.name)) files.push(full);
      }
    };
    for (const dir of ['src', 'bin', 'scripts', 'test', '.agent/scripts'])
      walk(path.join(root, dir));
    expect(files.length).toBeGreaterThan(300);

    const differences = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const expected = [...packagesAccordingToTypeScript(file, source)].sort();
      const actual = names(source);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        differences.push({ file: path.relative(root, file), expected, actual });
      }
    }
    expect(differences).toEqual([]);
  }, 120000);

  test('stays fast on hostile input', () => {
    // In a process of its own, so code that is too slow is stopped and fails here by name.
    const { spawnSync } = require('child_process');
    const run = spawnSync(
      process.execPath,
      [
        '-e',
        `const { extractPackageNames } = require(process.argv[1]);
         for (const piece of ['\`', '\`\${', "'", '/', '/*', 'import {', 'import(', '(', '<p>\`']) {
           extractPackageNames(piece.repeat(50000));
           extractPackageNames((piece + '\\n').repeat(50000));
         }
         console.log('finished');`,
        path.resolve(__dirname, '../../.agent/scripts/dependency_analyzer.js'),
      ],
      { encoding: 'utf8', timeout: 20000 },
    );
    expect({ output: run.stdout.trim(), stoppedBecause: run.error?.code }).toEqual({
      output: 'finished',
      stoppedBecause: undefined,
    });
  }, 60000);

  test('the command reports an undeclared package that is only imported across lines', () => {
    const { spawnSync } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk005-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        '{"name":"x","dependencies":{"used":"1","style":"1"}}',
      );
      fs.writeFileSync(
        path.join(dir, 'a.ts'),
        "import {\n  a,\n} from 'ghost-pkg';\nimport 'style';\nimport {\n b } from 'used';\n",
      );
      const run = spawnSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../.agent/scripts/dependency_analyzer.js'),
          dir,
          '--check-unused',
        ],
        { encoding: 'utf8' },
      );
      expect(run.status).toBe(1);
      expect(run.stdout).toContain("'ghost-pkg' is imported but not in package.json");
      expect(run.stdout).not.toMatch(/'(style|used)' is in package.json but never imported/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Independent expectation: package names taken from a real syntax tree. */
function packagesAccordingToTypeScript(file, source) {
  const found = new Set();
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const add = node => {
    if (!node || !ts.isStringLiteralLike(node)) return;
    const match = /^(node:[\w/]+|@[\w~-][\w.~-]*\/[\w.~-]+|[a-z0-9-][\w.~-]*)(?:\/|$)/i.exec(
      node.text,
    );
    if (!match) return;
    found.add(match[1].startsWith('node:') ? match[1].split('/')[0] : match[1]);
  };
  const visit = node => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) add(node.expression);
    else if (ts.isImportTypeNode(node)) add(node.argument.literal);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
      else if (ts.isIdentifier(callee) && callee.text === 'require') add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}
