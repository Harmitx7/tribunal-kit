# Dependency Map

| Entry or consumer | Canonical source and dependency boundary | Verification |
| --- | --- | --- |
| tribunal-kit and tk | bin/wrapper.js selects a verified optional core where supported, otherwise src/cli.js dispatches to src/commands/. | Installed Windows x64 JavaScript shims passed. Native selection retains its own gates. |
| tk-proxy and tk-adapt | bin/tk-proxy.js and bin/adapter-install.js are distinct npm shim targets. | Installed shim presence was verified. |
| JavaScript package exports | src/cli.js serves CommonJS, src/esm/index.mjs serves ESM, and src/index.d.ts declares public types. | Installed CommonJS and ESM export names matched. Update the public contracts together. |
| MCP stdio | bin/mcp-server.js is the stdio entry. src/mcp/server.js and src/mcp/index.js preserve direct filesystem compatibility. | Installed initialization, discovery, forwarding and named reads were verified. |
| Agents and reviewers | Curated specialist metadata and .agent/agents definitions feed src/execution/canonical_registry.js. | Registry activation and physical MCP discovery are distinct contracts. |
| Skills and references | Edit .agent/skills/ and .agent/references/; use the existing generator for repository and host mirrors. | Run node scripts/sync-skills.js, node scripts/sync-skills.js --check and node scripts/validate-references.js. |
| Autopilot | Reviewed content, dispatch and policy inputs generate src/autopilot/capabilities.json. | After an approved input change, run node scripts/capability-manifest.js --write, then run it with --check. |
| Rust and optional ML | crates/core and the native release workflow own compiled artifacts. package.json declares optional scoped cores and inference dependencies. | Existing native and host gates remain required. |
| Release packaging | package.json, npm inclusion rules and protected release workflow define the root tarball. | Prepare an isolated copy, pack with lifecycle scripts disabled, and test the exact archive from a detached installation. |

Package and Cargo dependency declarations remain in package.json and crates/core/Cargo.toml. Graph and skill-intel execution require operation-specific dependency evidence.
