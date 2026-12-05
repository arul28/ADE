import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  checkNoSubAppSelfInstall,
  checkRootInstructions,
  checkWorkArtifacts,
} from "./check-repo-invariants.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ade-repo-inv-"));
}

describe("check-repo-invariants", () => {
  it("flags sub-app self-install dependency pointing to file:../..", () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "apps", "desktop"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "apps", "desktop", "package.json"),
        JSON.stringify({ name: "ade-desktop", dependencies: { ade: "file:../.." } }),
      );
      const errors = checkNoSubAppSelfInstall(dir);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /npm --prefix/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows clean sub-app package.json files", () => {
    const dir = makeTempDir();
    try {
      fs.mkdirSync(path.join(dir, "apps", "desktop"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "apps", "desktop", "package.json"),
        JSON.stringify({ name: "ade-desktop", dependencies: { react: "19.0.0" } }),
      );
      assert.deepEqual(checkNoSubAppSelfInstall(dir), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("flags committed plans and known-gaps docs", () => {
    const errors = checkWorkArtifacts("/unused", [
      "docs/plans/new-feature-plan.md",
      ".cursor/plans/fix.plan.md",
      "docs/features/foo/known-gaps.md",
    ]);
    assert.equal(errors.length, 3);
    assert.ok(errors.some((e) => e.includes("new-feature-plan.md")));
    assert.ok(errors.some((e) => e.includes(".cursor/plans/fix.plan.md")));
    assert.ok(errors.some((e) => e.includes("known-gaps.md")));
  });

  it("requires CLAUDE.md to import @AGENTS.md and enforces byte budget", () => {
    const dir = makeTempDir();
    try {
      fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Rules\n");
      fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Copied rules\n");
      const bad = checkRootInstructions(dir);
      assert.ok(bad.some((e) => e.includes("@AGENTS.md")));

      fs.writeFileSync(path.join(dir, "CLAUDE.md"), "@AGENTS.md\n");
      assert.deepEqual(checkRootInstructions(dir), []);

      fs.writeFileSync(path.join(dir, "AGENTS.md"), "x".repeat(20_000));
      const over = checkRootInstructions(dir);
      assert.ok(over.some((e) => e.includes("exceeding the")));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
