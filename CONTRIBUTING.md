# Contributing to Tribunal Kit

Thank you for your interest in contributing to Tribunal Kit! This guide will help you get started.

## Quick Start

```bash
# Clone the repository
git clone https://github.com/Harmitx7/tribunal-kit.git
cd tribunal-kit

# Install dependencies
npm install

# Run tests
npm run test:unit

# Run the CLI locally
node bin/wrapper.js --help
```

## Development Setup

### Prerequisites

- **Node.js** >= 18.0.0 (LTS recommended)
- **npm** >= 9
- **Rust** (optional) — Only needed if modifying the Rust core engine in `crates/`

The published package has two production runtime dependencies: `zod` for schema validation and `ws` for the local WebSocket proxy. Development dependencies are installed with `npm install` and are listed separately in `package.json`.

### Project Structure

```
tribunal-kit/
├── bin/                    # CLI entry points
│   ├── wrapper.js          # Primary CLI router (Rust binary dispatch + JS fallback)
│   ├── adapter-install.js  # Universal CLI agent adapter installer (tk-adapt)
│   ├── mcp-server.js       # Native Model Context Protocol stdio server
│   ├── tk-proxy.js         # Interception proxy for agent workflows
│   └── tribunal-kit.js     # Direct JavaScript CLI entrypoint
├── src/                   # Modular CLI (lazy-loaded commands)
│   ├── cli.js              # CLI core with command routing (67 routes)
│   ├── commands/           # 39 individual command modules
│   ├── utils/              # Logger, helpers, version checker, hasher
│   └── index.d.ts          # TypeScript declarations
├── crates/core/            # Rust core engine (Tokio, Clap, Serde, OXC)
├── .agent/                 # The intelligence payload (agents, skills, workflows)
│   ├── agents/             # 64 specialist and reviewer agent definitions
│   ├── skills/             # 398 schema-validated engineering skills
│   ├── workflows/          # 52 workflow definitions
│   └── scripts/            # 107 automation scripts
├── test/
│   ├── unit/               # Unit tests (Jest)
│   └── integration/        # Integration tests
└── scripts/                # Build & release scripts
```

### Running Tests

```bash
# Unit tests with coverage
npm run test:unit

# All tests
npm test

# Run a specific test file
npx jest test/unit/memory.test.js
```

### Building the Rust Core (Optional)

```bash
# Build in release mode
cargo build --release

# Run benchmarks comparing Rust vs JS
npm run benchmark:rust
```

## How to Contribute

### Reporting Bugs

1. Check [existing issues](https://github.com/Harmitx7/tribunal-kit/issues) first
2. Use the bug report template
3. Include: Node.js version, OS, steps to reproduce, expected vs actual behavior

### Suggesting Features

1. Open a [GitHub Discussion](https://github.com/Harmitx7/tribunal-kit/discussions) first
2. Describe the use case, not just the solution
3. Be specific about which command or workflow this affects

### Submitting Pull Requests

1. **Fork** the repository and create a branch from `main`
2. **Write tests** for any new functionality
3. **Run the test suite** — all tests must pass: `npm run test:unit`
4. **Follow existing code style** — the project uses ESLint
5. **Write clear commit messages** following [Conventional Commits](https://www.conventionalcommits.org/):
   ```
   feat: add --json flag to status command
   fix: handle symlinks in init --force
   docs: update CLI reference for memory command
   test: add coverage for marathon harness
   ```
6. **Open a PR** with a clear description of what changed and why

### Contributing Agents or Skills

Tribunal Kit's value comes from its agent and skill library. To contribute:

1. **Agents** go in `.agent/agents/` as markdown files
2. **Skills** go in `.agent/skills/<skill-name>/SKILL.md`
3. Follow the existing format — check any existing agent/skill for the structure
4. Include the YAML frontmatter (`name`, `description`)
5. Add practical, non-obvious guidance — not generic advice

### Code Style

- **JavaScript**: CommonJS (`require`/`module.exports`), no transpilation needed
- **Naming**: `camelCase` for functions/variables, `UPPER_SNAKE` for constants
- **Error handling**: Always handle errors in async functions
- **Comments**: Explain _why_, not _what_
- **No new dependencies**: Minimal production runtime dependencies (strictly `zod` and `ws`) is a feature, not a limitation

## Review Process

1. All PRs are reviewed by a maintainer
2. CI must pass (tests + lint)
3. Changes to `.agent/` content are reviewed for accuracy and usefulness
4. Breaking changes require a discussion before implementation

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
