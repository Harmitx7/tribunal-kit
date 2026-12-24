# Directory Structure

| Path | Role | Developer action |
| --- | --- | --- |
| bin/, src/ | CLI adapters, canonical MCP stdio server, direct JavaScript implementation and declarations | Edit the owning runtime module. Preserve public entry points and compatibility forwarders. |
| .agent/agents/, .agent/skills/, .agent/references/, .agent/workflows/, .agent/templates/ | Canonical resources | Edit the owning definition or template. |
| .agent/config/, .agent/rules/, .agent/scripts/ | Curated inputs, selected projections and packaged tooling | Use the owning source or generator. Preserve distinct host and runtime consumers. |
| skills/, .agents/skills/, references/, .agents/references/ | Compatibility mirrors at current host paths | Generate in staging with node scripts/sync-skills.js, then run node scripts/sync-skills.js --check. These roots are outside the root npm archive. |
| src/autopilot/capabilities.json | Generated capability resource | Change reviewed inputs, run the existing generator, and verify with --check. |
| crates/core/, npm/core-template/ | Rust source and scoped native package template | Compile through the existing explicit native build workflow. |
| target/, npm/packages/, node_modules/, coverage/ | Native output, platform staging, installed dependencies and test outputs | Isolate generated output. Native staging remains protected. |
| scripts/, .github/workflows/ | Development tooling and protected release preparation | Use existing verification and packaging procedures. |
| plugins/, hooks/ | External integrations | Verify the host contract before changing paths or outputs. |
| test/, tests/, docs/, benchmarks/artifacts/ | Tests, documentation and historical analysis | Keep historical evidence and fixtures outside package runtime paths. Preserve separately consumed benchmark resources. |
| Project .agent/ and IDE configuration | User workspace projection with mixed ownership | Keep package-owned files, managed project resources and user-authored files distinct. |

The root npm package directly distributes JavaScript and selected .agent resources. Native cores are separate optional platform packages. Verify inclusion and runtime resolution with the staged package inventory and an isolated installation.

Historical counts and discovery notes remain in [FILE_INVENTORY.md](FILE_INVENTORY.md).
