#!/usr/bin/env node

/**
 * Tribunal Kit — Universal CLI Agent Adapter
 *
 * Auto-detects installed CLI agents and configures Tribunal Kit
 * for each one. Supports Claude Code, Aider, Codex, Gemini CLI,
 * OpenCode, Copilot CLI, Cursor, Windsurf, and Cline.
 *
 * Usage:
 *   node bin/adapter-install.js           # Auto-detect and install all
 *   node bin/adapter-install.js claude     # Install for Claude Code only
 *   node bin/adapter-install.js --global   # Install to ~/.tribunal-kit/
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { inspectInvocation } = require('../src/utils/cli_contract');
const { overwriteBridges } = require('../src/utils/bridge_files');
const { printIdentity } = require('../src/utils/helpers');
const { startOperation } = require('../src/utils/operation');
const { sanitizeTerminal } = require('../src/tui/theme');

const ADAPTERS = {
  'claude-code': {
    detect: () => commandExists('claude'),
    rulesFile: '.claude/CLAUDE.md',
    description: 'Claude Code CLI',
    setup: (projectRoot, globalMode) => {
      const kernel = path.join(__dirname, '..', '.agent', 'rules', 'kernel.md');
      const rules = `# Tribunal Kit — Claude Bridge\n# Source: .agent/rules/kernel.md\n\n${fs.readFileSync(kernel, 'utf8')}`;
      writeInstructions(projectRoot, '.claude/CLAUDE.md', rules);
      if (!fs.existsSync(path.join(projectRoot, 'CLAUDE.md'))) {
        writeInstructions(projectRoot, 'CLAUDE.md', rules);
      }
      // Also install MCP server config
      installMcpConfig(projectRoot, 'claude', globalMode);
    },
  },

  aider: {
    detect: () => commandExists('aider'),
    rulesFile: '.aider.conf.yml',
    description: 'Aider CLI',
    setup: projectRoot => {
      const systemPrompt = fs.readFileSync(
        path.join(__dirname, '..', '.agent', 'config', 'system-prompt.md'),
        'utf8',
      );
      writeInstructions(projectRoot, 'CONVENTIONS.md', systemPrompt);
    },
  },

  codex: {
    detect: () => commandExists('codex'),
    rulesFile: 'AGENTS.md',
    description: 'OpenAI Codex CLI',
    setup: projectRoot => {
      const rootAgentsSource = path.join(__dirname, '..', 'AGENTS.md');
      let systemPrompt = '';
      if (fs.existsSync(rootAgentsSource)) {
        systemPrompt = fs.readFileSync(rootAgentsSource, 'utf8');
      } else {
        systemPrompt = fs.readFileSync(
          path.join(__dirname, '..', '.agent', 'config', 'system-prompt.md'),
          'utf8',
        );
      }
      writeInstructions(projectRoot, 'AGENTS.md', systemPrompt);
    },
  },

  'gemini-cli': {
    detect: () => commandExists('gemini'),
    rulesFile: '.gemini/rules/GEMINI.md',
    description: 'Google Gemini CLI',
    setup: (projectRoot, globalMode) => {
      const systemPrompt = fs.readFileSync(
        path.join(__dirname, '..', '.agent', 'config', 'system-prompt.md'),
        'utf8',
      );
      writeInstructions(projectRoot, '.gemini/rules/GEMINI.md', systemPrompt);
      // Also install MCP config
      installMcpConfig(projectRoot, 'gemini', globalMode);
    },
  },

  opencode: {
    detect: () => commandExists('opencode'),
    rulesFile: '.opencode/rules.md',
    description: 'OpenCode CLI',
    setup: projectRoot => {
      const systemPrompt = fs.readFileSync(
        path.join(__dirname, '..', '.agent', 'config', 'system-prompt.md'),
        'utf8',
      );
      writeInstructions(projectRoot, '.opencode/rules.md', systemPrompt);
    },
  },

  'copilot-cli': {
    detect: () => commandExists('gh') && hasGhExtension('copilot'),
    rulesFile: '.github/copilot-instructions.md',
    description: 'GitHub Copilot CLI',
    setup: projectRoot => {
      const systemPrompt = fs.readFileSync(
        path.join(__dirname, '..', '.agent', 'config', 'system-prompt.md'),
        'utf8',
      );
      writeInstructions(projectRoot, '.github/copilot-instructions.md', systemPrompt);
    },
  },
};

// --- Utility Functions ---

/** A path as text: the name of a folder can contain escape sequences. */
const shown = file => sanitizeTerminal(file, { redactSecrets: false, maxLength: Infinity });

/** Write a file the user may have edited. The previous version is saved first. */
function writeInstructions(projectRoot, relPath, content) {
  const [{ backup }] = overwriteBridges(projectRoot, [[relPath, content]]);
  console.log(`  ✓ Wrote ${shown(path.join(projectRoot, relPath))}`);
  if (backup) console.log(`    Previous version saved to ${shown(backup)}`);
}

function commandExists(cmd) {
  try {
    const isWin = os.platform() === 'win32';
    const check = isWin ? 'where' : 'which';
    execFileSync(check, [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function hasGhExtension(ext) {
  try {
    const output = execFileSync('gh', ['extension', 'list'], { encoding: 'utf8' });
    return output.includes(ext);
  } catch {
    return false;
  }
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function installMcpConfig(projectRoot, target, globalMode) {
  let configRel = 'mcp_config.json';
  if (target === 'claude') configRel = '.claude/mcp.json';
  else if (target === 'gemini') configRel = '.gemini/settings.json';
  const configPath = path.join(projectRoot, configRel);

  let existing = {};
  if (fs.existsSync(configPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      existing = {};
    }
  }

  if (!existing || typeof existing !== 'object') {
    existing = {};
  }
  if (!existing.mcpServers || typeof existing.mcpServers !== 'object') {
    existing.mcpServers = {};
  }

  existing.mcpServers['tribunal-kit'] = {
    command: 'node',
    args: [path.join(__dirname, '..', 'bin', 'mcp-server.js')],
    env: {
      ...existing.mcpServers['tribunal-kit']?.env,
      NODE_ENV: 'production',
      ...(!globalMode && { TRIBUNAL_AUTOPILOT_ROOT: projectRoot }),
    },
  };

  writeInstructions(projectRoot, configRel, JSON.stringify(existing, null, 2));
  console.log(`  ✓ MCP server registered at ${shown(configPath)}`);
}

/** @returns {boolean} Whether the result was shown */
function endOperation(operation, { installed, failed, targetAgent, facts }) {
  if (failed > 0) {
    return operation.fail(`${failed} of ${installed + failed} agents could not be configured.`);
  }
  if (installed > 0) {
    const agents = installed === 1 ? '1 agent is' : `${installed} agents are`;
    return operation.complete(`${agents} configured.`, facts);
  }
  operation.warn(
    targetAgent
      ? `No agent has the name "${targetAgent}".`
      : 'No CLI agents detected on this machine.',
  );
  return operation.complete('Nothing was configured.', facts);
}

// --- Main ---

function main() {
  const args = process.argv.slice(2);
  const invocation = inspectInvocation(args, 'tk-adapt');
  if (invocation.action === 'help') {
    console.log(invocation.text);
    return;
  }
  if (invocation.action === 'version') {
    console.log(require('../package.json').version);
    return;
  }
  if (invocation.action === 'reject') {
    console.error(`${invocation.message} Nothing was changed. Run: tk-adapt --help`);
    process.exitCode = 1;
    return;
  }
  const globalMode = args.includes('--global');
  const targetAgent = args.find(a => !a.startsWith('-'));
  const projectRoot = globalMode ? path.join(os.homedir(), '.tribunal-kit') : process.cwd();

  const operation = startOperation('Configure CLI agents', { printsSteps: false });
  if (operation.isShown) {
    printIdentity('Universal Agent Adapter');
  } else {
    console.log('');
    console.log('┌─────────────────────────────────────────────┐');
    console.log('│  🔱 Tribunal Kit — Universal Agent Adapter  │');
    console.log('│  v9.5.1 · 64 specialists · 398 skills       │');
    console.log('└─────────────────────────────────────────────┘');
    console.log('');
  }

  if (globalMode) {
    ensureDir(projectRoot);
    console.log(`📁 Global mode: Installing to ${shown(projectRoot)}`);
  } else {
    console.log(`📁 Project mode: Installing to ${shown(projectRoot)}`);
  }
  console.log('');

  let installed = 0;
  let detected = 0;

  operation.check('Looking for CLI agents');
  const agents = [];
  for (const [name, adapter] of Object.entries(ADAPTERS)) {
    const matchesTarget =
      !targetAgent ||
      name === targetAgent ||
      name.startsWith(targetAgent) ||
      targetAgent === name.replace('-code', '').replace('-cli', '');
    if (!matchesTarget) continue;

    const isDetected = adapter.detect();
    if (isDetected) detected++;
    if (targetAgent || isDetected) agents.push({ adapter, isDetected });
  }

  for (const { adapter, isDetected } of agents) {
    operation.step(adapter.description);
    console.log(`⚡ ${adapter.description} ${isDetected ? '(detected)' : '(manual)'}`);
    try {
      adapter.setup(projectRoot, globalMode);
      installed++;
      operation.completeStep();
      console.log(`  ✅ Tribunal Kit configured for ${adapter.description}`);
    } catch (err) {
      operation.failStep(err);
      console.error(`  ❌ Failed: ${err.message}`);
      process.exitCode = 1;
    }
    console.log('');
  }

  const isShown = endOperation(operation, {
    installed,
    failed: agents.length - installed,
    targetAgent,
    facts: {
      Target: projectRoot,
      Mode: globalMode ? 'Global' : 'Project',
      Configured: installed,
      Detected: detected,
    },
  });

  if (isShown && installed === 0 && agents.length > 0) {
    // All of them failed, and the panel says why.
  } else if (installed === 0 && (isShown || !targetAgent)) {
    if (!isShown) console.log('⚠️  No CLI agents detected on this machine.');
    console.log('');
    console.log('   Supported agents:');
    for (const [name, adapter] of Object.entries(ADAPTERS)) {
      console.log(`     • ${name.padEnd(15)} → ${adapter.description}`);
    }
    console.log('');
    console.log('   Install one, then run this command again.');
    console.log('   Or specify manually: node bin/adapter-install.js claude-code');
  } else {
    if (!isShown) {
      console.log('─────────────────────────────────────────────');
      console.log(`✅ Configured ${installed} agent(s) (${detected} auto-detected)`);
    }
    console.log('');
    console.log('   Next steps:');
    console.log('   1. Open your CLI agent normally');
    console.log('   2. The Tribunal rules are now enforced automatically');
    console.log('   3. Use /tribunal, /summon, /audit, /debug commands');
  }

  console.log('');
}

main();
