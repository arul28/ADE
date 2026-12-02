import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildOpenCodeSlashCommands,
  discoverOpenCodeSlashCommandsAsync,
  openCodeListedSkillId,
  resolveOpenCodeSlashCommandInvocation,
} from "./opencodeSlashCommandDiscovery";

let root: string;
let home: string;
let repo: string;

function write(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function skill(name: string, description: string, body = "Do it."): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-slash-"));
  home = path.join(root, "home");
  repo = path.join(home, "code", "repo");
  fs.mkdirSync(path.join(repo, "pkg"), { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("discoverOpenCodeSlashCommandsAsync", () => {
  it("reads every root OpenCode loads, with each row's kind and origin, the nearest root winning a name", async () => {
    const xdg = path.join(root, "xdg");
    const custom = path.join(root, "custom-config");
    // User roots: the XDG config dir, ~/.opencode, OPENCODE_CONFIG_DIR.
    write(path.join(xdg, "opencode", "skills", "lint", "SKILL.md"), skill("lint", "User lint"));
    write(path.join(xdg, "opencode", "command", "standup.md"), "---\ndescription: Daily standup\n---\n\nStandup.\n");
    write(path.join(home, ".opencode", "skill", "notes", "SKILL.md"), skill("notes", "Home notes"));
    write(path.join(custom, "commands", "release.md"), "---\ndescription: Cut a release\n---\n\nRelease.\n");
    // Project roots: an ancestor and the folder itself, both singular and plural dirs.
    write(path.join(repo, ".opencode", "skills", "lint", "SKILL.md"), skill("lint", "Project lint"));
    write(path.join(repo, ".opencode", "commands", "triage.md"), "---\ndescription: Triage\n---\n\nTriage.\n");
    write(path.join(repo, "pkg", ".opencode", "command", "build.md"), "Build the package.\n");
    // Nested command files are left to the live list (OpenCode names them `dir/name`).
    write(path.join(repo, ".opencode", "command", "nested", "deep.md"), "Deep.\n");

    const found = await discoverOpenCodeSlashCommandsAsync(path.join(repo, "pkg"), {
      home,
      env: { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: custom },
    });
    const rows = found.map(({ name, description, kind, origin }) => ({ name, description, kind, origin }));

    expect(rows).toEqual([
      { name: "/build", description: "Build the package.", kind: "command", origin: "project" },
      { name: "/lint", description: "Project lint", kind: "skill", origin: "project" },
      { name: "/notes", description: "Home notes", kind: "skill", origin: "user" },
      { name: "/release", description: "Cut a release", kind: "command", origin: "user" },
      { name: "/standup", description: "Daily standup", kind: "command", origin: "user" },
      { name: "/triage", description: "Triage", kind: "command", origin: "project" },
    ]);
  });

  it("falls back to ~/.config/opencode without XDG_CONFIG_HOME", async () => {
    write(path.join(home, ".config", "opencode", "skills", "review", "SKILL.md"), skill("review", "Review"));

    const found = await discoverOpenCodeSlashCommandsAsync(repo, { home, env: {} });

    expect(found.map(({ name, origin }) => ({ name, origin }))).toEqual([{ name: "/review", origin: "user" }]);
  });
});

describe("buildOpenCodeSlashCommands", () => {
  it("merges the live lists over the files: a listed command keeps its file's metadata, skills are classified by where they live", () => {
    const rows = buildOpenCodeSlashCommands({
      laneWorktreePath: repo,
      files: [
        { name: "/triage", description: "Triage", argumentHint: "<issue>", kind: "command", origin: "project", filePath: path.join(repo, ".opencode", "command", "triage.md") },
        { name: "/lint", description: "Lint from file", kind: "skill", origin: "project", filePath: path.join(repo, ".opencode", "skills", "lint", "SKILL.md") },
      ],
      live: {
        commands: [
          { name: "triage" },
          { name: "goal", description: "Set a goal" },
          { name: "/github:open-pr" },
        ],
        skills: [
          { id: "lint", name: "lint", description: "Lint", path: path.join(repo, ".opencode", "skills", "lint", "SKILL.md") },
          { id: "mcp_docs", name: "docs" },
          { id: "plug", name: "plug", path: path.join(home, ".config", "opencode", "plugins", "x", "skills", "plug", "SKILL.md") },
          { id: "mine", name: "mine", path: path.join(home, ".config", "opencode", "skills", "mine", "SKILL.md") },
        ],
      },
    });

    expect(rows.map(({ name, kind, origin, argumentHint }) => ({ name, kind, origin, argumentHint }))).toEqual([
      { name: "/docs", kind: "skill", origin: "provider", argumentHint: undefined },
      // A `server:prompt` name stays unclassified so the menu files it as MCP.
      { name: "/github:open-pr", kind: undefined, origin: undefined, argumentHint: undefined },
      { name: "/goal", kind: "command", origin: "provider", argumentHint: undefined },
      { name: "/lint", kind: "skill", origin: "project", argumentHint: undefined },
      { name: "/mine", kind: "skill", origin: "user", argumentHint: undefined },
      { name: "/plug", kind: "skill", origin: "plugin", argumentHint: undefined },
      { name: "/triage", kind: "command", origin: "project", argumentHint: "<issue>" },
    ]);
  });
});

describe("OpenCode command and skill of one name", () => {
  // OpenCode routes `/review` to `session.command` when it lists a command of
  // that name, so the menu and the send's skill lookup agree with it.
  it("files the row as the command and attaches no skill", () => {
    const live = {
      commands: [{ name: "review", description: "Review command" }],
      skills: [{ id: "skill_review", name: "review", description: "Review skill" }],
    };

    const rows = buildOpenCodeSlashCommands({ laneWorktreePath: repo, files: [], live });

    expect(rows.map(({ name, kind, description }) => ({ name, kind, description }))).toEqual([
      { name: "/review", kind: "command", description: "Review command" },
    ]);
    expect(openCodeListedSkillId(live, "/review")).toBeNull();
    expect(openCodeListedSkillId({ commands: [], skills: live.skills }, "/review")).toBe("skill_review");
  });
});

describe("resolveOpenCodeSlashCommandInvocation", () => {
  it("expands the nearest OpenCode command or skill file and leaves other names alone", () => {
    write(path.join(home, ".config", "opencode", "skills", "review", "SKILL.md"), skill("review", "User review", "User review body"));
    write(path.join(repo, ".opencode", "skills", "review", "SKILL.md"), skill("review", "Project review", "Review $ARGUMENTS carefully."));
    write(path.join(repo, ".opencode", "command", "triage.md"), "Triage the inbox.\n");

    expect(resolveOpenCodeSlashCommandInvocation(repo, "/review the diff", { home, env: {} })?.promptText)
      .toBe("Review the diff carefully.");
    expect(resolveOpenCodeSlashCommandInvocation(repo, "/triage", { home, env: {} })?.promptText)
      .toBe("Triage the inbox.");
    expect(resolveOpenCodeSlashCommandInvocation(repo, "/unknown", { home, env: {} })).toBeNull();
  });
});
