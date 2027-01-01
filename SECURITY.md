# Security Policy

## Supported Versions

| Version | Supported              |
| ------- | ---------------------- |
| 9.x     | ✅ Active support      |
| 8.x     | ⚠️ Critical fixes only |
| < 8.0   | ❌ End of life         |

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Instead, please report vulnerabilities privately using one of these methods:

1. **GitHub Security Advisory** (preferred): Use [GitHub's private vulnerability reporting](https://github.com/Harmitx7/tribunal-kit/security/advisories/new) to submit a confidential report.

2. **Email**: Send confidential vulnerability details directly to the primary maintainer at `harmitkalal7@gmail.com`.

### What to include

- Description of the vulnerability
- Steps to reproduce
- Affected versions
- Potential impact
- Suggested fix (if any)

### Response timeline

| Action                 | Timeline               |
| ---------------------- | ---------------------- |
| Acknowledgment         | Within 48 hours        |
| Initial assessment     | Within 5 business days |
| Fix release (critical) | Within 7 days          |
| Fix release (moderate) | Within 30 days         |

## Security Design

Tribunal Kit follows these security principles:

- **Few network requests, and no telemetry** — `init` and `update` ask the npm registry for a newer version, unless you pass `--skip-update-check`. The MCP write gate and `tk optimize-skill` send code or instructions to an AI provider if you have configured one. Web commands open the addresses that you give them. [Network use](docs/CONFIGURATION.md#network-use) has the full list.
- **No code execution from user input** — CLI arguments are parsed without `eval()` or shell interpolation. All subprocess spawning uses array-based arguments (never string concatenation).
- **No secrets stored** — Tribunal Kit does not save API keys, tokens, or credentials. It reads a provider key from the environment and sends it only to that provider.
- **Minimal production dependencies** — Exactly 2 production runtime dependencies (`zod: "^4.6.7"` for deterministic schema validation and `ws: "^8.21.3"` for the local WebSocket proxy). Zero extraneous or unvetted packages. Prebuilt native binaries are distributed as optional platform packages (`@tribunal-kit/core-*`) once published by the gated release pipeline (`release.yml`), with full pure JavaScript fallback whenever optional binaries are omitted or unavailable.
- **Platform binaries are optional** — The Rust core binary is distributed as optional dependencies. The CLI falls back to pure JavaScript if binaries are unavailable.
- **Not a sandbox** — A process that can write to your project can go around the write gate. Use a container or a virtual machine for untrusted code. See the [security model](docs/SECURITY_MODEL.md).

## Supply Chain

- The release workflow publishes from GitHub Actions
- Platform binaries are built in GitHub-hosted runners with pinned action versions
- The release workflow publishes with npm provenance. Version 9.4.0 on npm has no attestation yet. `npm audit signatures` shows what your installed version has

## Acknowledgments

We would like to thank the following security researchers for responsibly disclosing vulnerabilities:

- **Michel** — For identifying and responsibly disclosing a command injection vulnerability (fixed in v9.2.4).
