'use strict';

/**
 * Zero-dependency interactive terminal multi-select wizard.
 * Handles keyboard navigation, space-to-toggle, and non-TTY fallback.
 * Upgraded for Pro-Max design.
 */

const readline = require('readline');
const { isTTY, RGB, COLORS, GLYPHS, color, bold, inverse, padText } = require('./theme');
const { fitLine } = require('./layout');

class WizardPrompt {
  displaySummary(question, options) {
    const g = GLYPHS;
    const prefix = color(RGB.AMBER, '?');
    const boldQ = bold(color(RGB.WHITE, question));
    console.log();
    console.log(fitLine(`  ${prefix} ${boldQ}`));
    console.log();

    for (const opt of options) {
      const check = opt.selected ? color(RGB.EMERALD, g.check) : color(RGB.ZINC_600, g.uncheck);

      const labelColored = opt.selected
        ? color(RGB.PURE_WHITE, opt.label)
        : color(RGB.ZINC_500, opt.label);

      const detailColored = color(RGB.ZINC_600, opt.detail || '');

      console.log(fitLine(`    ${check} ${labelColored} ${detailColored}`));
    }

    const hint = `[Space] Toggle ${g.dot} [Enter] Confirm ${g.dot} [A] Select All`;
    console.log(`\n${fitLine(`  ${color(RGB.ZINC_600, hint)}`)}\n`);
  }

  async selectMultiple(question, initialOptions) {
    if (!isTTY || !process.stdin.isTTY) {
      this.displaySummary(question, initialOptions);
      return initialOptions;
    }

    const options = initialOptions.map(opt => ({ ...opt }));
    let cursor = 0;
    const g = GLYPHS;

    return new Promise(resolve => {
      readline.emitKeypressEvents(process.stdin);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
      }
      process.stdin.resume();

      // Hide cursor
      process.stdout.write('\x1b[?25l');

      let prevLineCount = 0;
      let renderedOnce = false;

      const cleanup = () => {
        process.stdin.removeListener('keypress', onKeypress);
        process.removeListener('SIGINT', sigintHandler);
        if (process.stdin.isTTY) {
          process.stdin.setRawMode(false);
        }
        process.stdin.pause();
        process.stdout.write('\x1b[?25h'); // restore cursor
      };

      const sigintHandler = () => {
        cleanup();
        process.exit(130);
      };
      process.once('SIGINT', sigintHandler);

      const render = (isFinal = false) => {
        let out = '';
        let lineCount = 0;
        const prefix = color(RGB.AMBER, '?');
        out += `\n${fitLine(`  ${prefix} ${bold(color(RGB.WHITE, question))}`)}\n\n`;
        lineCount += 3;

        const maxVisible = Math.max(4, Math.min(12, (process.stdout.rows || 24) - 8));
        const total = options.length;
        let start = 0;
        let end = total;

        if (total > maxVisible) {
          const half = Math.floor(maxVisible / 2);
          start = Math.max(0, Math.min(cursor - half, total - maxVisible));
          end = Math.min(total, start + maxVisible);
        }

        if (start > 0) {
          const more = `${g.arrowUp} ... (${start} more above)`;
          out += `${fitLine(`    ${color(RGB.ZINC_600, more)}`)}\n`;
          lineCount++;
        }

        for (let idx = start; idx < end; idx++) {
          const opt = options[idx];
          const isCursor = idx === cursor;
          const pointer = isCursor ? color(COLORS.accent, padText(g.pointer, 2)) : '  ';
          const check = opt.selected ? color(RGB.EMERALD, g.check) : color(RGB.ZINC_600, g.uncheck);

          let labelColored = opt.label;
          if (isCursor) {
            labelColored = inverse(bold(` ${labelColored} `));
          } else if (opt.selected) {
            labelColored = color(RGB.PURE_WHITE, ` ${labelColored} `);
          } else {
            labelColored = color(RGB.ZINC_500, ` ${labelColored} `);
          }

          const detailColored = color(RGB.ZINC_600, opt.detail || '');
          out += `${fitLine(`  ${pointer} ${check} ${labelColored} ${detailColored}`)}\n`;
          lineCount++;
        }

        if (end < total) {
          const more = `${g.arrowDown} ... (${total - end} more below)`;
          out += `${fitLine(`    ${color(RGB.ZINC_600, more)}`)}\n`;
          lineCount++;
        }

        if (isFinal) {
          const done = color(COLORS.success, `${g.success} Configuration locked.`);
          out += `\n${fitLine(`  ${done}`)}\n`;
          lineCount += 2;
        } else {
          const keys = ['[Space] Toggle', '[Enter] Confirm', '[A] All'];
          const hint = [...keys, `[${g.arrowUp}/${g.arrowDown}] Move`].join(` ${g.dot} `);
          out += `\n${fitLine(`  ${color(RGB.ZINC_600, hint)}`)}\n`;
          lineCount += 2;
        }

        return { out, lineCount };
      };

      const draw = (isFinal = false) => {
        const { out, lineCount } = render(isFinal);
        if (renderedOnce && prevLineCount > 0) {
          process.stdout.write(`\x1b[${prevLineCount}A\r`);
        }
        process.stdout.write(out);
        prevLineCount = lineCount;
        renderedOnce = true;
      };

      draw();

      const onKeypress = (str, key) => {
        if (!key) return;

        if (key.ctrl && key.name === 'c') {
          cleanup();
          process.exit(130);
        }

        if (key.name === 'up' || key.name === 'k') {
          cursor = (cursor - 1 + options.length) % options.length;
          draw();
        } else if (key.name === 'down' || key.name === 'j') {
          cursor = (cursor + 1) % options.length;
          draw();
        } else if (key.name === 'space') {
          options[cursor].selected = !options[cursor].selected;
          draw();
        } else if (str === 'a' || str === 'A') {
          const allSelected = options.every(o => o.selected);
          options.forEach(o => (o.selected = !allSelected));
          draw();
        } else if (key.name === 'return' || key.name === 'enter') {
          cleanup();
          draw(true);
          resolve(options);
        }
      };

      process.stdin.on('keypress', onKeypress);
    });
  }
}

module.exports = {
  WizardPrompt,
};
