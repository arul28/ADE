// The DAEX Cloud Mac's update at each start (drive/update.sh): which build a
// drive ends up running. It runs the real env.sh and update.sh in a made-up
// home, with a stand-in `ade` binary and file:// feeds.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const drive = path.join(path.dirname(fileURLToPath(import.meta.url)), "drive");
const target = ["arm64", "aarch64"].includes(execFileSync("uname", ["-m"], { encoding: "utf8" }).trim()) ? "darwin-arm64" : "darwin-x64";

// `ade --version` reads its version file; `ade brain update --version X` records
// the call, walks the update states FAKE_STEPS names ("staged:2 applying:3": a
// state and how long it holds it), then installs X into ADE_HOME as
// `brain update` does. The time bounds in the cases leave the stand-in seconds
// to start before any bound can fall.
const FAKE_ADE = `#!/bin/bash
here=$(cd "$(dirname "$0")" && pwd)
case "$1" in
  --version) echo "ade $(cat "$here/version")" ;;
  brain)
    echo "$4" >> "$FAKE_CALLS"
    mkdir -p "$ADE_HOME/runtime"
    for step in \${FAKE_STEPS:-}; do
      [ "\${step%%:*}" = staging ] && mkdir -p "$ADE_HOME/runtime/updates/update-1"
      echo "{\\"state\\":\\"\${step%%:*}\\"}" > "$ADE_HOME/runtime/update-status.json"
      sleep "\${step#*:}"
    done
    mkdir -p "$ADE_HOME/bin" "$ADE_HOME/runtime/${target}/node_modules"
    cp "$0" "$ADE_HOME/bin/ade"
    echo "$4" > "$ADE_HOME/bin/version" ;;
esac
`;

function setUp({ template, home }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "daex-mac-update-"));
  const daex = path.join(root, "drive", ".daex");
  mkdirSync(path.join(daex, "ade", "bin"), { recursive: true });
  mkdirSync(path.join(daex, "ade", "runtime", target, "node_modules"), { recursive: true });
  for (const name of ["env.sh", "update.sh"]) copyFileSync(path.join(drive, name), path.join(daex, name));
  const ade = path.join(daex, "ade", "bin", "ade");
  writeFileSync(ade, FAKE_ADE);
  chmodSync(ade, 0o755);
  writeFileSync(path.join(daex, "ade", "bin", "version"), `${template}\n`);
  if (home) {
    const adeHome = path.join(root, ".ade");
    mkdirSync(path.join(adeHome, "bin"), { recursive: true });
    mkdirSync(path.join(adeHome, "runtime", target, "node_modules"), { recursive: true });
    copyFileSync(ade, path.join(adeHome, "bin", "ade"));
    writeFileSync(path.join(adeHome, "bin", "version"), `${home}\n`);
  }
  return root;
}

function feed(root, name, tag) {
  const file = path.join(root, name);
  if (tag) writeFileSync(file, JSON.stringify({ schema: 1, version: tag.replace(/^v/, ""), tag, syncProtocol: { version: 1 } }, null, 2));
  return `file://${file}`;
}

function runUpdate(root, { beta, stable, env = {} }) {
  const calls = path.join(root, "calls");
  const output = execFileSync("/bin/bash", ["-c", '. "$HOME/drive/.daex/env.sh"; . "$HOME/drive/.daex/update.sh"; daex_update_at_start "$HOME/update.log"; rc=$?; daex_pick; echo "$rc $daex_running_version"'], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: root,
      FAKE_CALLS: calls,
      DAEX_BETA_FEED_URL: feed(root, "beta.json", beta),
      DAEX_STABLE_FEED_URL: feed(root, "stable.json", stable),
      ...env,
    },
  }).trim();
  const [rc, running] = output.split(" ");
  return { rc: Number(rc), running, installs: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

const cases = [
  { name: "a beta drive moves to the Beta feed's newest", template: "1.2.138-beta.7", beta: "v1.2.138-beta.21", stable: "v1.2.137", want: { rc: 0, running: "1.2.138-beta.21", installs: ["1.2.138-beta.21"] } },
  { name: "a stable drive follows the stable feed, never the beta one", template: "1.2.137", beta: "v1.2.139-beta.3", stable: "v1.2.138", want: { rc: 0, running: "1.2.138", installs: ["1.2.138"] } },
  { name: "a beta drive moves to the stable release of its version", template: "1.2.138-beta.21", beta: "v1.2.138", stable: "v1.2.138", want: { rc: 0, running: "1.2.138", installs: ["1.2.138"] } },
  { name: "the channel's newest already runs: nothing is installed", template: "1.2.138-beta.21", beta: "v1.2.138-beta.21", want: { rc: 0, running: "1.2.138-beta.21", installs: [] } },
  { name: "a feed that names an older build never moves the drive back", template: "1.2.138-beta.7", home: "1.2.138-beta.21", beta: "v1.2.138-beta.9", env: { ADE_MIN_VERSION: "1.2.138-beta.20" }, want: { rc: 0, running: "1.2.138-beta.21", installs: [] } },
  { name: "an unreadable feed falls back to the server's floor", template: "1.2.138-beta.7", env: { ADE_MIN_VERSION: "1.2.138-beta.20" }, want: { rc: 1, running: "1.2.138-beta.20", installs: ["1.2.138-beta.20"] } },
  { name: "the server's floor above the feed's build is installed", template: "1.2.150", stable: "v1.2.150", env: { ADE_MIN_VERSION: "1.2.151" }, want: { rc: 0, running: "1.2.151", installs: ["1.2.151"] } },
  { name: "a feed update below the server's floor goes straight to the floor", template: "1.2.149", stable: "v1.2.150", env: { ADE_MIN_VERSION: "1.2.151" }, want: { rc: 0, running: "1.2.151", installs: ["1.2.151"] } },
  { name: "an update that is swapping files in is never stopped", template: "1.2.138-beta.7", beta: "v1.2.138-beta.21", env: { FAKE_STEPS: "staged:0 applying:5", DAEX_UPDATE_SECONDS: "3", DAEX_UPDATE_APPLY_SECONDS: "1" }, want: { rc: 0, running: "1.2.138-beta.21", installs: ["1.2.138-beta.21"] } },
  { name: "a staged release gets the apply time from the moment it is staged", template: "1.2.138-beta.7", beta: "v1.2.138-beta.21", env: { FAKE_STEPS: "staged:4", DAEX_UPDATE_SECONDS: "5", DAEX_UPDATE_APPLY_SECONDS: "1" }, want: { rc: 1, running: "1.2.138-beta.7", installs: ["1.2.138-beta.21"] } },
  { name: "an unreadable feed and a floor below the drive install nothing", template: "1.2.138-beta.21", env: { ADE_MIN_VERSION: "1.2.138-beta.7" }, want: { rc: 1, running: "1.2.138-beta.21", installs: [] } },
];

for (const { name, template, home, beta, stable, env, want } of cases) {
  test(name, () => {
    const root = setUp({ template, home });
    try {
      assert.deepEqual(runUpdate(root, { beta, stable, env }), want);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("an update past its bound is stopped and leaves no status or partial download", () => {
  const root = setUp({ template: "1.2.138-beta.7" });
  try {
    const result = runUpdate(root, { beta: "v1.2.138-beta.21", env: { FAKE_STEPS: "staging:30", DAEX_UPDATE_SECONDS: "3", DAEX_UPDATE_APPLY_SECONDS: "1" } });
    assert.deepEqual(result, { rc: 1, running: "1.2.138-beta.7", installs: ["1.2.138-beta.21"] });
    assert.equal(existsSync(path.join(root, ".ade", "runtime", "update-status.json")), false);
    assert.equal(existsSync(path.join(root, ".ade", "runtime", "updates")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
