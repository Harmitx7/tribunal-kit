const {
  isTTY,
  hasColor,
  GLYPHS,
  COLORS,
  SPACING,
  color,
  dim,
  emphasize,
  getColumns,
  visibleWidth,
} = require('./theme');
const { fitLine, wrapLines } = require('./layout');

const INDENT = ' '.repeat(SPACING.indent);
const COMPACT_BELOW = 58;
const MAX_WIDTH = 84;

function renderBanner(version = '9.5.1', quiet = false, options = {}) {
  if (quiet) return;
  if (!isTTY && !hasColor) {
    console.error(`TRIBUNAL-KIT v${version} — Anti-Hallucination Governance Layer`);
    return;
  }

  const cols = getColumns();
  const title = emphasize('brand', ' TRIBUNAL-KIT ');
  const versionTag = dim(`v${version}`);
  const pill = dim(options.rightPill || `[Fortress Mode ${GLYPHS.dot} Rust Core]`);
  const subtitle = options.subtitle || 'Autonomous Anti-Hallucination Governance Layer';

  console.log();
  if (cols < COMPACT_BELOW) {
    console.log(fitLine(`${INDENT}${title} ${versionTag}`));
    console.log(fitLine(`${INDENT}${pill}`));
  } else {
    const left = `${title}${' '.repeat(SPACING.gutter)}${versionTag}`;
    const width = Math.min(MAX_WIDTH, cols - 4);
    const space = Math.max(SPACING.gutter, width - visibleWidth(left) - visibleWidth(pill));
    console.log(fitLine(`${INDENT}${left}${' '.repeat(space)}${pill}`));
  }
  for (const line of wrapLines(subtitle)) {
    console.log(`${INDENT}${color(COLORS.textSecondary, line)}`);
  }
  console.log();
}

function renderSectionHeader(title, subtitle = '') {
  const heading = `${INDENT}${emphasize('title', title)}`;
  const line = subtitle ? `${heading}${' '.repeat(SPACING.gutter)}${dim(subtitle)}` : heading;
  console.log(`\n${fitLine(line)}\n`);
}

module.exports = {
  renderBanner,
  renderSectionHeader,
};
