// What no-agents.cjs runs instead of a provider's program: says so on stderr and exits 1, so the launch fails loudly.
"use strict";
process.stderr.write(`[no-agents] blocked provider launch in a rig process: ${process.argv.slice(2).join(" ")}\n`);
process.exit(1);
