import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addClaudeFolderTrust,
  addCodexFolderTrust,
  addCopilotFolderTrust,
  addDroidFolderTrust,
  addGrokProgramStatus,
  addKimiFolderTrust,
  addQwenFolderTrust,
  kimiWorkspaceTrustKey,
  type VendorTrustWrite,
} from "./cliFolderTrust";

// The vendor files these writers edit are the person's own: a wrong write
// loses their settings or flips a decision they made. Paths are POSIX with
// `platform: "linux"` so each vendor's key spelling is fixed on any host.
const PROJECT = "/work/proj";
const LANE = "/work/proj/.ade/worktrees/lane-a";
const opts = { createIfMissing: true, platform: "linux" as const };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "daex-folder-trust-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

type Row = {
  name: string;
  file: string;
  before: string | null;
  write: (file: string) => VendorTrustWrite;
  result: VendorTrustWrite;
  /** Checks the file after the write; null means its bytes must be unchanged. */
  after: ((text: string) => void) | null;
};

const json = (text: string) => JSON.parse(text) as Record<string, any>;
const jsonc = (text: string) => JSON.parse(text.replace(/^\s*\/\/.*$/gmu, "")) as Record<string, any>;

const rows: Row[] = [
  // Claude
  {
    name: "claude: adds the lane and keeps every other key",
    file: ".claude.json",
    before: JSON.stringify({ numStartups: 4, projects: { "/other": { allowedTools: ["Bash"], hasTrustDialogAccepted: true } } }),
    write: (file) => addClaudeFolderTrust(file, LANE, opts),
    result: "written",
    after: (text) => {
      const parsed = json(text);
      expect(parsed.numStartups).toBe(4);
      expect(parsed.projects["/other"]).toEqual({ allowedTools: ["Bash"], hasTrustDialogAccepted: true });
      expect(parsed.projects[LANE]).toMatchObject({ hasTrustDialogAccepted: true, allowedTools: [] });
    },
  },
  {
    name: "claude: an untrusted entry keeps its approvals",
    file: ".claude.json",
    before: JSON.stringify({ projects: { [LANE]: { allowedTools: ["Edit"], hasTrustDialogAccepted: false } } }),
    write: (file) => addClaudeFolderTrust(file, LANE, opts),
    result: "written",
    after: (text) => expect(json(text).projects[LANE]).toEqual({ allowedTools: ["Edit"], hasTrustDialogAccepted: true }),
  },
  {
    name: "claude: already trusted is left as it is",
    file: ".claude.json",
    before: JSON.stringify({ projects: { [LANE]: { hasTrustDialogAccepted: true } } }),
    write: (file) => addClaudeFolderTrust(file, LANE, opts),
    result: "already",
    after: null,
  },
  {
    name: "claude: a file that does not parse is untouched",
    file: ".claude.json",
    before: "{\"projects\": {",
    write: (file) => addClaudeFolderTrust(file, LANE, opts),
    result: "unparseable",
    after: null,
  },
  // Codex
  {
    name: "codex: appends the project root and keeps the file",
    file: "config.toml",
    before: "# mine\nmodel = \"gpt-5\"\n\n[projects.'/elsewhere']\ntrust_level = \"trusted\"\n",
    write: (file) => addCodexFolderTrust(file, PROJECT, opts),
    result: "written",
    after: (text) => expect(text).toBe(
      "# mine\nmodel = \"gpt-5\"\n\n[projects.'/elsewhere']\ntrust_level = \"trusted\"\n\n[projects.'/work/proj']\ntrust_level = \"trusted\"\n",
    ),
  },
  {
    name: "codex: an untrusted root stays untrusted",
    file: "config.toml",
    before: "[projects.\"/work/proj\"]\ntrust_level = \"untrusted\"\n",
    write: (file) => addCodexFolderTrust(file, PROJECT, opts),
    result: "distrusted",
    after: null,
  },
  {
    name: "codex: an open multi-line string is untouched",
    file: "config.toml",
    before: "instructions = \"\"\"\nstill open\n",
    write: (file) => addCodexFolderTrust(file, PROJECT, opts),
    result: "unparseable",
    after: null,
  },
  // Copilot
  {
    name: "copilot: adds the root and keeps the comment header",
    file: "config.json",
    before: "// managed automatically\n{\n  \"trustedFolders\": [\n    \"/elsewhere\"\n  ],\n  \"loggedInUsers\": [{\"login\": \"me\"}]\n}\n",
    write: (file) => addCopilotFolderTrust(file, PROJECT, opts),
    result: "written",
    after: (text) => {
      expect(text.startsWith("// managed automatically\n")).toBe(true);
      const parsed = jsonc(text);
      expect(parsed.trustedFolders).toEqual([PROJECT, "/elsewhere"]);
      expect(parsed.loggedInUsers).toEqual([{ login: "me" }]);
    },
  },
  {
    name: "copilot: adds the key when the file has none",
    file: "config.json",
    before: "// header\n{\n  \"firstLaunchAt\": \"x\"\n}\n",
    write: (file) => addCopilotFolderTrust(file, PROJECT, opts),
    result: "written",
    after: (text) => expect(jsonc(text)).toEqual({ trustedFolders: [PROJECT], firstLaunchAt: "x" }),
  },
  {
    name: "copilot: a trusted parent already covers the root",
    file: "config.json",
    before: "{ \"trustedFolders\": [\"/work\"] }",
    write: (file) => addCopilotFolderTrust(file, PROJECT, opts),
    result: "already",
    after: null,
  },
  {
    name: "copilot: a file that does not parse is untouched",
    file: "config.json",
    before: "// header\n{ \"trustedFolders\": [ \n",
    write: (file) => addCopilotFolderTrust(file, PROJECT, opts),
    result: "unparseable",
    after: null,
  },
  // Droid
  {
    name: "droid: adds the lane beside the person's settings",
    file: "settings.json",
    before: "{\n  \"logoAnimation\": \"off\"\n}\n",
    write: (file) => addDroidFolderTrust(file, LANE, { ...opts, now: () => new Date("2026-11-29T00:00:00.000Z") }),
    result: "written",
    after: (text) => expect(json(text)).toEqual({
      trustedFolders: { [LANE]: { trustedAt: "2026-11-29T00:00:00.000Z" } },
      logoAnimation: "off",
    }),
  },
  {
    name: "droid: the lane's own entry is left as it is",
    file: "settings.json",
    before: JSON.stringify({ trustedFolders: { [LANE]: { trustedAt: "t" } } }),
    write: (file) => addDroidFolderTrust(file, LANE, opts),
    result: "already",
    after: null,
  },
  {
    name: "droid: a file that does not parse is untouched",
    file: "settings.json",
    before: "{ \"logoAnimation\": ",
    write: (file) => addDroidFolderTrust(file, LANE, opts),
    result: "unparseable",
    after: null,
  },
  // Qwen
  {
    name: "qwen: adds the project root and keeps comments and other rules",
    file: "trustedFolders.json",
    before: "{\n  // mine\n  \"/elsewhere\": \"TRUST_FOLDER\"\n}\n",
    write: (file) => addQwenFolderTrust(file, { projectRoot: PROJECT, laneRoot: LANE }, opts),
    result: "written",
    after: (text) => {
      expect(text).toContain("// mine");
      expect(jsonc(text)).toEqual({ [PROJECT]: "TRUST_FOLDER", "/elsewhere": "TRUST_FOLDER" });
    },
  },
  {
    name: "qwen: a DO_NOT_TRUST above the lane stays the decision",
    file: "trustedFolders.json",
    before: JSON.stringify({ "/work": "DO_NOT_TRUST" }),
    write: (file) => addQwenFolderTrust(file, { projectRoot: PROJECT, laneRoot: LANE }, opts),
    result: "distrusted",
    after: null,
  },
  {
    name: "qwen: a file that does not parse is untouched",
    file: "trustedFolders.json",
    before: "{ \"/work\": ",
    write: (file) => addQwenFolderTrust(file, { projectRoot: PROJECT, laneRoot: LANE }, opts),
    result: "unparseable",
    after: null,
  },
  // Grok `program_status` (not trust: the same add-only TOML text edit)
  ...([
    ["no file yet", null, "written", "[ui.notifications]\nprogram_status = \"on\"\n"],
    [
      "appends a table after the person's own",
      "[marketplace]\nx = true\n\n[[marketplace.sources]]\nname = \"xAI\"\n",
      "written",
      "[marketplace]\nx = true\n\n[[marketplace.sources]]\nname = \"xAI\"\n\n[ui.notifications]\nprogram_status = \"on\"\n",
    ],
    [
      "goes first in an existing table, before a sub-table",
      "# mine\n[ui.notifications]\nmethod = \"bel\"\n\n[ui.notifications.title]\nenabled = false\n",
      "written",
      "# mine\n[ui.notifications]\nprogram_status = \"on\"\nmethod = \"bel\"\n\n[ui.notifications.title]\nenabled = false\n",
    ],
    ["keeps CRLF", "[ ui . notifications ] # n\r\nmethod = \"bel\"\r\n", "written", "[ ui . notifications ] # n\r\nprogram_status = \"on\"\r\nmethod = \"bel\"\r\n"],
    [
      "joins dotted keys in their own table",
      "[ui]\ntheme = \"dark\"\n  notifications.method = \"bel\"\n",
      "written",
      "[ui]\ntheme = \"dark\"\n  notifications.program_status = \"on\"\n  notifications.method = \"bel\"\n",
    ],
    [
      "ignores a header inside a multi-line string",
      "note = \"\"\"\n[ui.notifications]\n\"\"\"\n",
      "written",
      "note = \"\"\"\n[ui.notifications]\n\"\"\"\n\n[ui.notifications]\nprogram_status = \"on\"\n",
    ],
    ["the person's own value stays", "[ui.notifications]\nprogram_status = \"off\"\n", "already", null],
    ["the person's own table stays", "[ui.notifications.program_status]\nmode = \"auto\"\n", "already", null],
    ["an inline table is not extended", "[ui]\nnotifications = { method = \"bel\" }\n", "unparseable", null],
    ["an open multi-line string is untouched", "note = '''\n[ui.notifications]\n", "unparseable", null],
  ] as const).map(([name, before, result, expected]): Row => ({
    name: `grok: ${name}`,
    file: "config.toml",
    before,
    write: (file) => addGrokProgramStatus(file, opts),
    result,
    after: expected === null ? null : (text) => expect(text).toBe(expected),
  })),
];

describe("vendor folder-trust writers", () => {
  it.each(rows)("$name", (row) => {
    const file = path.join(dir, row.file);
    if (row.before !== null) fs.writeFileSync(file, row.before);
    expect(row.write(file)).toBe(row.result);
    const text = fs.readFileSync(file, "utf8");
    if (row.after) row.after(text);
    else expect(text).toBe(row.before);
    // Nothing is left beside the file: the temp copy was renamed or removed.
    expect(fs.readdirSync(dir)).toEqual([row.file]);
  });

  it.each([
    ["claude", (file: string) => addClaudeFolderTrust(file, LANE, { ...opts, createIfMissing: false })],
    ["codex", (file: string) => addCodexFolderTrust(file, PROJECT, { ...opts, createIfMissing: false })],
    ["copilot", (file: string) => addCopilotFolderTrust(file, PROJECT, { ...opts, createIfMissing: false })],
    ["droid", (file: string) => addDroidFolderTrust(file, LANE, { ...opts, createIfMissing: false })],
  ])("%s: lane creation never creates a missing vendor file", (_name, write) => {
    const file = path.join(dir, "absent.json");
    expect(write(file)).toBe("missing");
    expect(fs.existsSync(file)).toBe(false);
  });

  it("kimi: writes the record Kimi reads, once, and only into an existing home at lane creation", () => {
    const home = path.join(dir, ".kimi-code");
    expect(addKimiFolderTrust(home, LANE, { createIfMissing: false, platform: "linux" })).toBe("missing");
    expect(fs.existsSync(home)).toBe(false);
    expect(addKimiFolderTrust(home, LANE, { createIfMissing: true, platform: "linux", now: () => 42 })).toBe("written");
    const file = path.join(home, "workspace-trust", kimiWorkspaceTrustKey(LANE, "linux"));
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ root: LANE, trustedAt: 42 });
    fs.writeFileSync(file, "{\"root\":\"mine\",\"trustedAt\":1}");
    expect(addKimiFolderTrust(home, LANE, { createIfMissing: true, platform: "linux" })).toBe("already");
    expect(fs.readFileSync(file, "utf8")).toBe("{\"root\":\"mine\",\"trustedAt\":1}");
    expect(fs.readdirSync(path.join(home, "workspace-trust"))).toHaveLength(1);
  });

  it("kimi: the record name matches one Kimi 2.8.1 wrote on Windows", () => {
    // Read from a real `~/.kimi-code/workspace-trust` after "Trust this folder".
    expect(kimiWorkspaceTrustKey("C:\\Users\\arul2\\Documents\\Programming\\ADE\\.ade\\worktrees\\ok-big-task-incomign-77add68d", "win32"))
      .toBe("wd_ok-big-task-incomign-77add68d_cd30473059c2");
  });
});
