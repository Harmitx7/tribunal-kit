'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.C = void 0;
exports.colorize = colorize;
exports.c = c;
exports.bold = bold;
exports.setLogLevels = setLogLevels;
exports.log = log;
exports.ok = ok;
exports.warn = warn;
exports.err = err;
exports.dim = dim;
exports.dbg = dbg;
exports.hasColor = hasColor;

const theme = require('../tui/theme');
const { colorOverride } = require('../tui/capabilities');

// src/utils/logger.ts
exports.C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[91m',
  green: '\x1b[92m',
  yellow: '\x1b[93m',
  blue: '\x1b[94m',
  magenta: '\x1b[95m',
  cyan: '\x1b[96m',
  white: '\x1b[97m',
  gray: '\x1b[90m',
  bgCyan: '\x1b[46m',
};

/** Read on every call, because callers may set NO_COLOR or FORCE_COLOR while running. */
function hasColor() {
  return colorOverride() ?? theme.hasColor;
}

/** Makes a message safe to print. Colours stay when the terminal shows them. */
function clean(msg) {
  return theme.sanitizeTerminal(msg, { keepStyle: hasColor() });
}

function colorize(color, text) {
  if (!hasColor() || !exports.C[color]) return String(text);
  return `${exports.C[color]}${text}${exports.C.reset}`;
}

function c(color, text) {
  return colorize(color, text);
}

function bold(text) {
  if (!hasColor()) return String(text);
  return `${exports.C.bold}${text}${exports.C.reset}`;
}

let quiet = false;
let verbose = false;

function setLogLevels(q, v) {
  quiet = q;
  verbose = v;
}

function log(msg) {
  if (!quiet) console.log(clean(msg));
}

function ok(msg) {
  if (!quiet) {
    const glyph = (theme.GLYPHS && theme.GLYPHS.success) || '✔';
    console.log(`  ${c('green', glyph)} ${clean(msg)}`);
  }
}

function warn(msg, { stderr = false } = {}) {
  if (!quiet) {
    const glyph = (theme.GLYPHS && theme.GLYPHS.warning) || '⚠';
    const message = `  ${c('yellow', glyph)}  ${clean(msg)}`;
    if (stderr) console.error(message);
    else console.log(message);
  }
}

function err(msg) {
  const glyph = (theme.GLYPHS && theme.GLYPHS.failure) || '✖';
  console.error(`  ${c('red', glyph)} ${clean(msg)}`);
}

function dim(msg) {
  if (!quiet) {
    console.log(`  ${c('gray', clean(msg))}`);
  }
}

function dbg(msg) {
  if (verbose) {
    const glyph = (theme.GLYPHS && theme.GLYPHS.bullet) || '⊡';
    console.log(`  ${c('gray', glyph)} ${c('gray', clean(msg))}`);
  }
}
