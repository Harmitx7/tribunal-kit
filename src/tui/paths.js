'use strict';

/**
 * Paths that are too long for their place. A path is known by the name at its end and the folders
 * just before it, so those stay, and a name is not cut while it fits.
 */

const { ELLIPSIS, splitWord, takeColumns, takeEnd, truncateText, visibleWidth } = require('./text');

/** A drive, the home folder, a relative start, the root, or a server. */
const ROOT = /^(?:[a-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|[\\/]{1,2}(?=[^\\/]))/i;
const LINK = /[a-z]:\/\//i;
/** ".js" or ".test.js", and the line and column that may follow. */
const EXTENSION = /((?:\.[\w-]{1,10})?)(\.[\w-]{1,10}(?::\d+){0,2})$/;
/** Quotes and punctuation around a path in a sentence. */
const WRAPPED = /^(["'`(<[]*)(.*?)(["'`)>\],.;:]*)$/s;

/** A separator before a name, so not the ones at the end of a path. */
const BEFORE_NAME = /[\\/](?=[^\\/])/g;

/** Whether the whole text is one path. Only a path with a root may have spaces in it. */
function isPath(text) {
  if (!/[\\/]/.test(text) || LINK.test(text)) return false;
  if (!/\s/.test(text)) return true;
  if (!ROOT.test(text)) return false;
  // In a sentence, words stand beside the separators of a path or a second root follows.
  return text
    .replace(ROOT, '')
    .split(/[\\/]+/)
    .every(name => name === name.trim() && !name.replace(/(?::\d+){1,2}$/, '').includes(':'));
}

/** Stricter than isPath, because a long word can have a slash without being a path. */
const isPathInText = word =>
  !LINK.test(word) && (ROOT.test(word) || (/[\\/]/.test(word) && EXTENSION.test(word)));

/** Takes out the middle of a name. More of its end stays, where similar names differ. */
function truncateName(name, max) {
  const [all = '', , last = ''] = name.match(EXTENSION) || [];
  for (const extension of [all, last]) {
    const stem = name.slice(0, name.length - extension.length);
    const room = max - visibleWidth(ELLIPSIS + extension);
    if (room < 1 || !stem) continue;
    const end = takeEnd(stem, Math.floor((room * 2) / 3));
    const start = takeColumns(stem, room - visibleWidth(end)).taken;
    if (start) return start + ELLIPSIS + end + extension;
  }
  return truncateText(name, max);
}

/**
 * C:\projects\shop\src\Checkout.tsx in 25 columns: ...\src\Checkout.tsx
 *
 * As many folders as fit stay before the name. When not even one fits, the name stands alone.
 *
 * @param {string} path Plain text
 * @param {number} max Columns
 */
function truncatePath(path, max) {
  if (visibleWidth(path) <= max) return path;

  const starts = Array.from(path.matchAll(BEFORE_NAME), match => match.index);
  let room = max - visibleWidth(ELLIPSIS);
  let kept = path.length;
  while (starts.length) {
    const start = starts[starts.length - 1];
    room -= visibleWidth(path.slice(start, kept));
    if (room < 0) break;
    kept = start;
    starts.pop();
  }
  if (kept < path.length) return ELLIPSIS + path.slice(kept);

  const name = starts.length ? path.slice(starts[starts.length - 1] + 1) : path;
  return visibleWidth(name) <= max ? name : truncateName(name, max);
}

/** Splits a path into lines that end with a folder. Nothing gets lost. */
function breakPath(path, width) {
  const lines = [];
  let line = '';
  const names = path.match(/[\\/]*[^\\/]*[\\/]*/g) || [];
  for (const part of names.flatMap(name => splitWord(name, width))) {
    if (line && visibleWidth(line) + visibleWidth(part) > width) {
      lines.push(line);
      line = '';
    }
    line += part;
  }
  if (line) lines.push(line);
  return lines;
}

/** For wrapText: a word that is too long, which can be a path between quotes or brackets. */
function wordSplitter(fitPath) {
  return (word, width) => {
    if (visibleWidth(word) <= width) return word ? [word] : [];
    const [, before, path, after] = /** @type {string[]} */ (word.match(WRAPPED));
    const room = width - visibleWidth(before + after);
    if (room < 1 || !isPathInText(path)) return splitWord(word, width);
    const lines = fitPath(path, room);
    lines[0] = before + lines[0];
    lines[lines.length - 1] += after;
    return lines;
  };
}

const shortenPathInText = wordSplitter((path, width) => [truncatePath(path, width)]);
const breakPathInText = wordSplitter(breakPath);

module.exports = { isPath, truncatePath, breakPath, shortenPathInText, breakPathInText };
