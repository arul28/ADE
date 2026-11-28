// Preload for a measurement brain: makes chosen git subcommands slow, as a slow network makes a fetch slow.
//   ADE_PERF_EXTRA_REQUIRE=<abs path>/slow-git.cjs ADE_PERF_SLOW_GIT=fetch:75000 node scripts/perf/net/measure-brain.mjs start ...
// ADE_PERF_SLOW_GIT is "<subcommand>[|<subcommand>]:<ms>" (default fetch:75000). A matching git is started
// as a small Node process that waits that long, then runs the real git with the same arguments, working
// directory, environment and stdio, and exits with its code. Every other spawn is untouched, and the git
// timeouts and kills of the brain apply to the stand-in as they would to git. Used by
// `phone-sync.bench.mts slow-command` to give a write command a known duration past the sync host's
// 60 s message budget. Measurement brains only; never the installed app. Any OS.
"use strict";
const childProcess = require("node:child_process");

const spec = process.env.ADE_PERF_SLOW_GIT || "fetch:75000";
const colon = spec.lastIndexOf(":");
const subcommands = new Set(spec.slice(0, colon).split("|").map((value) => value.trim()).filter(Boolean));
const delayMs = Math.max(0, Number(spec.slice(colon + 1)) || 0);

/** The git subcommand: the first argument that is not an option or an option's value (`-c k=v`, `-C dir`). */
function subcommandOf(args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    if (arg === "-c" || arg === "-C" || arg === "--git-dir" || arg === "--work-tree") { index += 1; continue; }
    if (arg.startsWith("-")) continue;
    return arg;
  }
  return null;
}

function isGit(file) {
  const name = String(file ?? "").split(/[\\/]/).pop().toLowerCase();
  return name === "git" || name === "git.exe";
}

const STAND_IN = [
  "const { spawnSync } = require('node:child_process');",
  "const [git, delay, ...args] = process.argv.slice(1);",
  "setTimeout(() => {",
  "  const result = spawnSync(git, args, { stdio: 'inherit', windowsHide: true });",
  "  process.exit(result.status ?? 1);",
  "}, Number(delay));",
].join("\n");

const originalSpawn = childProcess.spawn;
childProcess.spawn = function spawn(file, args, options) {
  if (delayMs > 0 && isGit(file) && Array.isArray(args) && subcommands.has(subcommandOf(args))) {
    if (process.env.ADE_PERF_SLOW_GIT_LOG === "1") process.stderr.write(`[slow-git] ${subcommandOf(args)} +${delayMs} ms\n`);
    return originalSpawn.call(this, process.execPath, ["-e", STAND_IN, String(file), String(delayMs), ...args.map(String)], options);
  }
  return originalSpawn.apply(this, arguments);
};
