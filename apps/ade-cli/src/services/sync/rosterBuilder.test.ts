import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import {
  buildRosterSnapshot,
  createForeignChatTranscriptResolver,
  type RosterBootedScope,
  type RosterLiveSession,
  type RosterPtyService,
  type RosterScopeRegistry,
} from "./rosterBuilder";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (p: string) => DatabaseSyncType;
};

const PROJECT_ID = "project_test_roster";

let projectRoot: string;
let worktreeDir: string;

function seedDatabase(): void {
  const adeDir = path.join(projectRoot, ".ade");
  fs.mkdirSync(adeDir, { recursive: true });
  worktreeDir = path.join(projectRoot, "worktree");
  fs.mkdirSync(worktreeDir, { recursive: true });

  const db = new DatabaseSync(path.join(adeDir, "ade.db"));
  db.exec(`
    create table lanes (
      id text primary key,
      name text not null,
      color text,
      icon text,
      lane_type text,
      branch_ref text,
      worktree_path text,
      attached_root_path text,
      status text,
      archived_at text,
      created_at text
    );
      create table terminal_sessions (
        id text primary key,
        lane_id text not null,
        chat_session_id text,
        tool_type text,
        title text,
        status text,
        ended_at text,
        last_output_preview text,
        last_output_at text,
        pinned integer,
        exit_code integer,
        started_at text,
        archived_at text,
        settled_at text,
        status_note text,
        activity_status_json text,
        activity_status_changed_at text,
        attention_requested_at text,
        attention_message text,
        last_turn_failed_at text,
        snoozed_until text,
        snoozed_at text
      );
  `);

  const insertLane = db.prepare(
    `insert into lanes (id, name, color, icon, lane_type, branch_ref, worktree_path, attached_root_path, status, archived_at, created_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Primary lane (worktree == project root) — must sort first.
  insertLane.run("lane-primary", "main", "#fff", "star", "primary", "main", null, null, "active", null, "2026-01-01T00:00:00Z");
  // Worktree lane with an existing worktree dir.
  insertLane.run("lane-work", "feature", null, null, "worktree", "feat", worktreeDir, null, "active", null, "2026-01-02T00:00:00Z");
  // Archived lane — filtered out.
  insertLane.run("lane-arch", "old", null, null, "worktree", "old", worktreeDir, null, "archived", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
  // Worktree lane whose path is gone — filtered out.
  insertLane.run("lane-gone", "ghost", null, null, "worktree", "ghost", path.join(projectRoot, "missing"), null, "active", null, "2026-01-01T00:00:00Z");

  const insertChat = db.prepare(
    `insert into terminal_sessions (id, lane_id, chat_session_id, tool_type, title, status, last_output_preview, last_output_at, pinned, exit_code, started_at, archived_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const longPreview = "x".repeat(130);
  // Chat in primary lane, DB says running but no live runtime → idle.
  insertChat.run("chat-run", "lane-primary", null, "claude-chat", "Running chat", "running", longPreview, "2026-01-02T00:00:00Z", 1, null, "2026-01-02T00:00:00Z", null);
  // Chat awaiting input (from sidecar) — attention.
  insertChat.run("chat-await", "lane-primary", null, "cursor", "Awaiting chat", "running", "needs input", "2026-01-03T00:00:00Z", 0, null, "2026-01-03T00:00:00Z", null);
  // Standalone CLI session without a parent chat — a real hub entry (failed).
  insertChat.run("cli-fail", "lane-work", null, "shell", "Build", "ended", "boom", "2026-01-01T12:00:00Z", 0, 1, "2026-01-01T00:00:00Z", null);
  // CLI session that exited cleanly → ended; owned by chat-run for child shell grouping.
  insertChat.run("cli-end", "lane-work", "chat-run", "shell", "Lint", "ended", "ok", "2026-01-01T06:00:00Z", 0, 0, "2026-01-01T00:00:00Z", null);
  // Standalone tracked CLI session (raw provider tool type, e.g. `codex`) —
  // a real hub entry, not a chat: toolType passes through so the phone routes
  // it to the terminal surface.
  insertChat.run("cli-codex", "lane-work", null, "codex", "Codex CLI", "running", "cli", "2026-01-04T00:00:00Z", 0, null, "2026-01-04T00:00:00Z", null);
  // Archived chat — filtered out.
  insertChat.run("chat-arch", "lane-primary", null, "claude-chat", "Old", "ended", null, "2026-01-01T00:00:00Z", 0, 0, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
  // Chat whose lane was filtered out — orphan, dropped.
  insertChat.run("chat-orphan", "lane-gone", null, "claude-chat", "Orphan", "running", null, "2026-01-05T00:00:00Z", 0, null, "2026-01-05T00:00:00Z", null);

  db.prepare(
    `
      update terminal_sessions
      set settled_at = ?, status_note = ?, activity_status_json = ?, activity_status_changed_at = ?
      where id = ?
    `,
  ).run(
    "2026-01-02T00:01:00Z",
    "Indexing complete and waiting for final review now",
    JSON.stringify({ value: "testing", source: "agent", updatedAt: "2026-01-02T00:02:00Z" }),
    "2026-01-02T00:02:00.000Z",
    "chat-run",
  );
  db.prepare(
    `
      update terminal_sessions
      set attention_requested_at = ?, attention_message = ?
      where id = ?
    `,
  ).run("2026-01-03T00:01:00Z", "Choose a release target", "chat-await");
  db.prepare(
    "update terminal_sessions set last_turn_failed_at = ? where id = ?",
  ).run("2026-01-01T12:01:00Z", "cli-fail");
  db.prepare("update terminal_sessions set ended_at = ? where id = ?")
    .run("2026-01-01T07:00:00Z", "cli-end");

  db.close();

  // Sidecar: marks chat-await as awaiting + carries provider/model.
  const sidecarDir = path.join(adeDir, "cache", "chat-sessions");
  fs.mkdirSync(sidecarDir, { recursive: true });
  fs.writeFileSync(
    path.join(sidecarDir, "chat-await.json"),
    JSON.stringify({ provider: "cursor", model: "gpt-5", awaitingInput: true }),
  );
}

type RosterPtyTurn = ReturnType<NonNullable<RosterPtyService["getTrackedCliTurn"]>>;

const projectRegistry = {
  list: () => [
    {
      projectId: PROJECT_ID,
      rootPath: projectRoot,
      displayName: "Test",
      lastOpenedAt: 1_700_000_000_000,
      catalogVisibility: "recent" as const,
    },
  ],
};

const unbootedScopes: RosterScopeRegistry = { getIfBooted: () => null, isOpenBlocked: () => false };

function bootedScopes(
  liveSessions: RosterLiveSession[],
  livePtySessionIds: string[] = [],
  trackedCliTurn: RosterPtyTurn | null = null,
): RosterScopeRegistry {
  const livePtyIds = new Set(livePtySessionIds);
  const scope: RosterBootedScope = {
    runtime: {
      agentChatService: { listSessions: async () => liveSessions },
      ptyService: {
        hasLivePty: (sessionId) => livePtyIds.has(sessionId),
        getTrackedCliTurn: () => trackedCliTurn,
      },
    },
  };
  return { getIfBooted: (id) => (id === PROJECT_ID ? Promise.resolve(scope) : null), isOpenBlocked: () => false };
}

beforeEach(() => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-roster-"));
  seedDatabase();
});

afterEach(() => {
  fs.rmSync(projectRoot, { recursive: true, force: true });
});

describe("buildRosterSnapshot", () => {
  it("includes the system host but excludes other system projects", async () => {
    const hostProjectId = "project_system_host";
    const registry = {
      list: () => [
        ...projectRegistry.list(),
        {
          projectId: hostProjectId,
          rootPath: projectRoot,
          displayName: "System host",
          lastOpenedAt: 1_800_000_000_000,
          catalogVisibility: "system" as const,
        },
        {
          projectId: "project_system_other",
          rootPath: projectRoot,
          displayName: "Other system project",
          lastOpenedAt: 1_900_000_000_000,
          catalogVisibility: "system" as const,
        },
      ],
    };

    const projects = await buildRosterSnapshot({
      projectRegistry: registry,
      scopeRegistry: unbootedScopes,
      hostProjectId,
    });

    expect(projects.map((project) => project.projectId)).toEqual([
      hostProjectId,
      PROJECT_ID,
    ]);
  });

  it("maps lanes and chats from disk for an un-booted project", async () => {
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    expect(projects).toHaveLength(1);
    const project = projects[0]!;

    expect(project.projectId).toBe(PROJECT_ID);
    expect(project.booted).toBe(false);
    expect(project.lastOpenedAt).toBe(new Date(1_700_000_000_000).toISOString());

    // Archived + worktree-gone lanes are filtered; primary sorts first.
    expect(project.lanes.map((lane) => lane.id)).toEqual(["lane-primary", "lane-work"]);

    // Orphan, archived, and run-owned rows are dropped. Chats, child shells
    // owned by a visible chat, AND standalone CLI sessions (running or ended)
    // are all real entries, freshest-activity first.
    expect(project.chats.map((chat) => chat.id)).toEqual([
      "cli-codex",
      "chat-await",
      "chat-run",
      "cli-fail",
      "cli-end",
    ]);
  });

  it("keeps terminal_sessions.id as the canonical publisher session id", async () => {
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const row = projects[0]!.chats.find((chat) => chat.title === "Codex CLI");

    // Activity publishes this row as agent:<machineKey>:<chat.id>; using the
    // parent chat_session_id here would prevent live/roster collision dedupe.
    expect(row?.id).toBe("cli-codex");
    // A null field is left out of the roster row; both read as "none".
    expect(row?.chatSessionId ?? null).toBeNull();
  });

  it("maps disk status truthfully (running→idle, awaiting, failed) when un-booted", async () => {
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const byId = new Map(projects[0]!.chats.map((chat) => [chat.id, chat]));

    expect(byId.get("chat-run")!.status).toBe("ended"); // declared settled
    expect(byId.get("chat-await")!.status).toBe("awaiting");
    expect(byId.get("chat-await")!.awaitingInput).toBe(true);
    expect(byId.get("cli-end")!.status).toBe("ended");
    expect(byId.get("cli-fail")!.status).toBe("failed"); // ended with exit code 1
    expect(byId.get("cli-codex")!.status).toBe("idle"); // DB running, no live runtime
    expect(byId.get("cli-codex")!.toolType).toBe("codex"); // raw CLI toolType passes through

    expect(projects[0]!.runningCount).toBe(0);
    // Failed standalone CLI rows show their per-row status but never count
    // toward attention (which drives attention-first project sorting).
    expect(projects[0]!.attentionCount).toBe(1); // awaiting chat only
  });

  it("projects settled lifecycle fields and exit codes into the mobile roster", async () => {
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const byId = new Map(projects[0]!.chats.map((chat) => [chat.id, chat]));

    expect(byId.get("chat-run")).toMatchObject({
      settledAt: "2026-01-02T00:01:00Z",
      // Eight words survive: the note only truncates past 72 characters.
      statusNote: "Indexing complete and waiting for final review now",
      activityStatus: { value: "testing", source: "agent", updatedAt: "2026-01-02T00:02:00.000Z" },
      activityStatusChangedAt: "2026-01-02T00:02:00.000Z",
      lifecycleUpdatedAt: "2026-01-02T00:01:00Z",
      lastActivityAt: "2026-01-02T00:02:00.000Z",
    });
    expect(byId.get("chat-run")?.exitCode ?? null).toBeNull();
    expect(byId.get("chat-await")).toMatchObject({
      attentionRequestedAt: "2026-01-03T00:01:00Z",
      attentionMessage: "Choose a release target",
      status: "awaiting",
      awaitingInput: true,
    });
    expect(byId.get("cli-fail")).toMatchObject({
      lastTurnFailedAt: "2026-01-01T12:01:00Z",
      exitCode: 1,
    });
    expect(byId.get("cli-end")).toMatchObject({
      exitCode: 0,
      lifecycleUpdatedAt: "2026-01-01T07:00:00Z",
    });
  });

  it("preserves an explicit activity clear timestamp in the roster", async () => {
    const db = new DatabaseSync(path.join(projectRoot, ".ade", "ade.db"));
    db.prepare(
      `update terminal_sessions
       set activity_status_json = null, activity_status_changed_at = ?
       where id = ?`,
    ).run("2026-01-02T00:03:00Z", "chat-run");
    db.close();

    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const chat = projects[0]!.chats.find((row) => row.id === "chat-run")!;
    expect(chat.activityStatus ?? null).toBeNull();
    expect(chat.activityStatusChangedAt).toBe("2026-01-02T00:03:00Z");
    expect(chat.lifecycleUpdatedAt).toBe("2026-01-02T00:01:00Z");
    expect(chat.lastActivityAt).toBe("2026-01-02T00:03:00Z");
  });

  it("tolerates legacy project databases that omit settled lifecycle columns", async () => {
    const db = new DatabaseSync(path.join(projectRoot, ".ade", "ade.db"));
    for (const column of [
      "settled_at",
      "status_note",
      "activity_status_json",
      "activity_status_changed_at",
      "attention_requested_at",
      "attention_message",
      "last_turn_failed_at",
    ]) {
      db.exec(`alter table terminal_sessions drop column ${column}`);
    }
    db.close();

    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const chat = projects[0]!.chats.find((row) => row.id === "chat-run")!;
    expect(chat.settledAt ?? null).toBeNull();
    expect(chat.statusNote ?? null).toBeNull();
    expect(chat.activityStatus ?? null).toBeNull();
    expect(chat.attentionRequestedAt ?? null).toBeNull();
    expect(chat.attentionMessage ?? null).toBeNull();
    expect(chat.lastTurnFailedAt ?? null).toBeNull();
  });

  it("hard-truncates the preview to ~120 chars and reads sidecar provider/model", async () => {
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const byId = new Map(projects[0]!.chats.map((chat) => [chat.id, chat]));

    const preview = byId.get("chat-run")!.preview!;
    expect(preview.length).toBe(120);
    expect(preview.endsWith("…")).toBe(true);

    expect(byId.get("chat-await")!.provider).toBe("cursor");
    expect(byId.get("chat-await")!.model).toBe("gpt-5");
    expect(byId.get("chat-await")!.toolType).toBe("cursor");
    expect(byId.get("cli-end")!.chatSessionId).toBe("chat-run");
  });

  it("carries chat log freshness: sidecar when unbooted, live counter when booted, none for CLI rows", async () => {
    fs.writeFileSync(
      path.join(projectRoot, ".ade", "cache", "chat-sessions", "chat-run.json"),
      JSON.stringify({ provider: "claude", eventSequence: 42, historyGeneration: 3 }),
    );
    const fromDisk = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const diskById = new Map(fromDisk[0]!.chats.map((chat) => [chat.id, chat]));
    expect(diskById.get("chat-run")).toMatchObject({ maxSequence: 42, historyGeneration: 3 });
    // A sidecar that predates the fields reads as generation 1.
    expect(diskById.get("chat-await")).toMatchObject({ maxSequence: 0, historyGeneration: 1 });
    expect(diskById.get("cli-end")?.maxSequence).toBeUndefined();

    const scope: RosterBootedScope = {
      runtime: {
        agentChatService: {
          listSessions: async () => [{ sessionId: "chat-run", status: "active" }],
          getChatLogState: (sessionId) => (sessionId === "chat-run" ? { maxSequence: 57, historyGeneration: 3 } : null),
        },
        ptyService: { hasLivePty: () => false },
      },
    };
    const live = await buildRosterSnapshot({
      projectRegistry,
      scopeRegistry: { getIfBooted: (id) => (id === PROJECT_ID ? Promise.resolve(scope) : null), isOpenBlocked: () => false },
      hostProjectId: PROJECT_ID,
    });
    expect(live[0]!.chats.find((chat) => chat.id === "chat-run")).toMatchObject({ maxSequence: 57, historyGeneration: 3 });
  });

  it("overlays live running/awaiting fidelity for a booted scope", async () => {
    const scopeRegistry = bootedScopes([
      {
        sessionId: "chat-run",
        status: "active",
        awaitingInput: false,
        provider: "claude",
        model: "opus",
        currentTurnStartedAt: "2026-01-03T10:00:00Z",
        toolUse: [{ tool: "browser", since: "2026-01-03T10:00:05Z", lastUsedAt: "2026-01-03T10:00:05Z", held: false }],
      },
      { sessionId: "chat-await", status: "idle", nextWakeAt: "2026-01-04T00:00:00Z", toolUse: [] },
    ]);
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
    const project = projects[0]!;
    const byId = new Map(project.chats.map((chat) => [chat.id, chat]));

    expect(project.booted).toBe(true);
    expect(byId.get("chat-run")!.status).toBe("running");
    expect(byId.get("chat-run")!.provider).toBe("claude");
    expect(project.runningCount).toBe(1);
    // A parked wake travels so Activity can file the chat under Waiting; a
    // chat without one carries no field at all.
    expect(byId.get("chat-await")!.nextWakeAt).toBe("2026-01-04T00:00:00Z");
    expect(byId.get("chat-run")).not.toHaveProperty("nextWakeAt");
    // The chat's tool marks and turn start travel, so a phone's row follows
    // them between Work refreshes; an empty list travels too (it drops a mark).
    expect(byId.get("chat-run")!.toolUse?.map((use) => use.tool)).toEqual(["browser"]);
    expect(byId.get("chat-run")!.currentTurnStartedAt).toBe("2026-01-03T10:00:00Z");
    expect(byId.get("chat-await")!.toolUse).toEqual([]);
  });

  it("tells each lane why its running chats wait on the lane's open PR", async () => {
    const db = new DatabaseSync(path.join(projectRoot, ".ade", "ade.db"));
    db.exec(`
      create table pull_requests (
        id text primary key, lane_id text not null, state text not null,
        checks_status text, review_status text
      );
    `);
    const insertPr = db.prepare(
      "insert into pull_requests (id, lane_id, state, checks_status, review_status) values (?, ?, ?, ?, ?)",
    );
    // CI in flight on an open PR outranks a requested review on another one.
    insertPr.run("pr-1", "lane-primary", "open", "pending", "none");
    insertPr.run("pr-2", "lane-primary", "draft", "passing", "requested");
    // A merged PR's last check state is history, not a wait.
    insertPr.run("pr-3", "lane-work", "merged", "pending", "requested");
    db.close();

    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const byId = new Map(projects[0]!.lanes.map((lane) => [lane.id, lane]));

    expect(byId.get("lane-primary")!.prWaitingReason).toBe("ci");
    expect(byId.get("lane-work")!.prWaitingReason).toBeNull();
    expect([...byId.keys()]).toEqual(["lane-primary", "lane-work"]);
  });

  it("reports a chat with live background tasks as running, not idle", async () => {
    // agentChatService reports `idle` for the whole life of a background
    // subagent; the sidebar overrides that to Working and the roster must too,
    // or Activity maps the row idle → stale → Done while the agent is working.
    const scopeRegistry = bootedScopes([
      { sessionId: "chat-run", status: "idle", activeBackgroundTaskCount: 2 },
    ]);
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
    const byId = new Map(projects[0]!.chats.map((chat) => [chat.id, chat]));

    expect(byId.get("chat-run")!.status).toBe("running");
    expect(projects[0]!.runningCount).toBe(1);
  });

  it("publishes a chat with a live PR watch as running, unless it is settled or disposed", async () => {
    const scopeRegistry = bootedScopes([{
      sessionId: "chat-run",
      status: "idle",
      activePrWatch: { startedAt: "2026-01-02T00:00:00Z", githubPrNumber: 7, count: 1 },
    }]);
    const publishedStatus = async () => {
      const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
      return projects[0]!.chats.find((chat) => chat.id === "chat-run")!.status;
    };
    const db = new DatabaseSync(path.join(projectRoot, ".ade", "ade.db"));
    try {
      // The seed settles this chat. A settle is the user's call and the watch does not undo it.
      expect(await publishedStatus()).toBe("ended");
      db.prepare("update terminal_sessions set settled_at = null where id = 'chat-run'").run();
      expect(await publishedStatus()).toBe("running");
      const asking = bootedScopes([{
        sessionId: "chat-run",
        status: "idle",
        awaitingInput: true,
        activePrWatch: { startedAt: "2026-01-02T00:00:00Z", githubPrNumber: 7, count: 1 },
      }]);
      const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: asking, hostProjectId: PROJECT_ID });
      expect(projects[0]!.chats.find((chat) => chat.id === "chat-run")!.status).toBe("awaiting");
      db.prepare("update terminal_sessions set status = 'disposed' where id = 'chat-run'").run();
      expect(await publishedStatus()).not.toBe("running");
    } finally {
      db.close();
    }
  });

  it("lets newer output and a live turn supersede a persisted failure marker", async () => {
    const db = new DatabaseSync(path.join(projectRoot, ".ade", "ade.db"));
    const insertChat = db.prepare(
      `insert into terminal_sessions (id, lane_id, chat_session_id, tool_type, title, status, last_output_preview, last_output_at, pinned, exit_code, started_at, archived_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // Both rows carry a failure at 10:00. `chat-recovered` produced output
    // after it, so the chat ran again; `chat-failed` has not, so the marker is
    // still the newest fact.
    insertChat.run("chat-recovered", "lane-work", null, "claude-chat", "Recovered", "running", "still working", "2026-01-06T10:05:00Z", 0, null, "2026-01-06T09:00:00Z", null);
    insertChat.run("chat-failed", "lane-work", null, "claude-chat", "Failed", "running", "boom", "2026-01-06T09:59:00Z", 0, null, "2026-01-06T09:00:00Z", null);
    const markFailed = db.prepare("update terminal_sessions set last_turn_failed_at = ? where id = ?");
    markFailed.run("2026-01-06T10:00:00Z", "chat-recovered");
    markFailed.run("2026-01-06T10:00:00Z", "chat-failed");
    db.close();

    // Disk-only (project not booted): newer output supersedes the marker.
    const fromDisk = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const diskById = new Map(fromDisk[0]!.chats.map((chat) => [chat.id, chat]));
    expect(diskById.get("chat-recovered")!.status).toBe("idle");
    expect(diskById.get("chat-failed")!.status).toBe("failed");

    // Live: a running turn outranks the marker even before new output lands.
    const scopeRegistry = bootedScopes([
      { sessionId: "chat-failed", status: "active", provider: "claude" },
    ]);
    const fromLive = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
    const liveById = new Map(fromLive[0]!.chats.map((chat) => [chat.id, chat]));
    expect(liveById.get("chat-failed")!.status).toBe("running");

    // Background-only work does NOT outrank the marker: an idle chat whose
    // orphaned monitor kept running still reads Failed, as it does on desktop.
    const backgroundRegistry = bootedScopes([
      { sessionId: "chat-failed", status: "idle", activeBackgroundTaskCount: 2 },
    ]);
    const fromBackground = await buildRosterSnapshot({
      projectRegistry,
      scopeRegistry: backgroundRegistry,
      hostProjectId: PROJECT_ID,
    });
    const backgroundById = new Map(fromBackground[0]!.chats.map((chat) => [chat.id, chat]));
    expect(backgroundById.get("chat-failed")!.status).toBe("failed");
  });

  it("leaves a live chat at rest when it has no background tasks", async () => {
    const scopeRegistry = bootedScopes([
      { sessionId: "chat-run", status: "idle", activeBackgroundTaskCount: 0 },
    ]);
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
    const byId = new Map(projects[0]!.chats.map((chat) => [chat.id, chat]));

    // chat-run is declared settled, so the settle projection wins — the point
    // is that a zero background count never manufactures a running row.
    expect(byId.get("chat-run")!.status).toBe("ended");
    expect(projects[0]!.runningCount).toBe(0);
  });

  it("excludes CTO/identity chats from the roster and its counts", async () => {
    // Disk path: the persisted sidecar is the only identity signal available
    // for an un-booted project.
    fs.writeFileSync(
      path.join(projectRoot, ".ade", "cache", "chat-sessions", "chat-run.json"),
      JSON.stringify({ provider: "claude", identityKey: "cto" }),
    );
    const fromDisk = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    const diskRow = fromDisk[0]!.chats.find((chat) => chat.id === "chat-run");
    expect(diskRow).toBeUndefined();
    expect(fromDisk[0]!.chats.find((chat) => chat.id === "cli-end")).toBeUndefined();
    expect(fromDisk[0]!.attentionCount).toBe(1);

    // Booted path: the live summary carries identityKey directly.
    const scopeRegistry = bootedScopes([
      { sessionId: "chat-await", status: "active", identityKey: "cto" },
    ]);
    const fromLive = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
    const liveRow = fromLive[0]!.chats.find((chat) => chat.id === "chat-await");
    expect(liveRow).toBeUndefined();
    expect(fromLive[0]!.attentionCount).toBe(0);
  });

  it("leaves ordinary chats unlabelled", async () => {
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry: unbootedScopes });
    for (const chat of projects[0]!.chats) {
      expect((chat as { identityKey?: string | null }).identityKey).toBeUndefined();
    }
  });

  it.each<[string, RosterPtyTurn | null, string, number]>([
    ["no tracked turn", null, "running", 1],
    ["output-timing turn", { phase: "idle", source: "heuristic" }, "running", 1],
    ["exact turn ended", { phase: "idle", source: "claude-hooks" }, "idle", 0],
    // Background agents outlive the turn; the phone must not read the CLI as done.
    ["exact turn ended, agents still running", { phase: "idle", source: "claude-hooks", backgroundAgentCount: 2 }, "running", 1],
    ["exact turn waiting on the person", { phase: "needs-input", source: "claude-hooks" }, "awaiting", 0],
  ])("reads a live CLI's status from its PTY turn: %s", async (_label, turn, status, runningCount) => {
    const scopeRegistry = bootedScopes([], ["cli-codex"], turn);
    const projects = await buildRosterSnapshot({ projectRegistry, scopeRegistry, hostProjectId: PROJECT_ID });
    const byId = new Map(projects[0]!.chats.map((chat) => [chat.id, chat]));

    expect(byId.get("cli-codex")!.status).toBe(status);
    // A CLI row with no live PTY keeps its disk status.
    expect(byId.get("cli-fail")!.status).toBe("failed");
    expect(projects[0]!.runningCount).toBe(runningCount);
  });

  it("resolves a registered foreign chat transcript path and rejects unsafe input", () => {
    const resolver = createForeignChatTranscriptResolver({ projectRegistry });
    const expectedDir = path.join(projectRoot, ".ade", "transcripts", "chat");

    // Registered project + safe session id → path inside the transcripts dir.
    expect(resolver.resolveTranscriptPath({ projectId: PROJECT_ID, sessionId: "chat-run" }))
      .toBe(path.join(expectedDir, "chat-run.jsonl"));
    // Resolvable by rootPath too.
    expect(resolver.resolveTranscriptPath({ projectRootPath: projectRoot, sessionId: "chat-run" }))
      .toBe(path.join(expectedDir, "chat-run.jsonl"));
    // Supplying both selectors is a hard boundary: a valid project id cannot
    // make the brain serve transcripts from a different requested root.
    expect(resolver.resolveTranscriptPath({
      projectId: PROJECT_ID,
      projectRootPath: path.join(projectRoot, "different-project"),
      sessionId: "chat-run",
    })).toBeNull();

    // Unknown project → null (not registered).
    expect(resolver.resolveTranscriptPath({ projectId: "project_unknown", sessionId: "chat-run" })).toBeNull();
    // No project reference → null.
    expect(resolver.resolveTranscriptPath({ sessionId: "chat-run" })).toBeNull();
    // Path-traversal / unsafe session ids → null (never touches the filesystem).
    expect(resolver.resolveTranscriptPath({ projectId: PROJECT_ID, sessionId: "../../etc/passwd" })).toBeNull();
    expect(resolver.resolveTranscriptPath({ projectId: PROJECT_ID, sessionId: "a/b" })).toBeNull();
    expect(resolver.resolveTranscriptPath({ projectId: PROJECT_ID, sessionId: "" })).toBeNull();
  });

  it("resolves compressed dedicated and legacy foreign transcripts", () => {
    const resolver = createForeignChatTranscriptResolver({ projectRegistry });
    const dedicated = path.join(projectRoot, ".ade", "transcripts", "chat", "gzip-chat.jsonl");
    fs.mkdirSync(path.dirname(dedicated), { recursive: true });
    fs.writeFileSync(`${dedicated}.gz`, gzipSync("dedicated\n"));
    expect(resolver.resolveTranscriptPath({ projectId: PROJECT_ID, sessionId: "gzip-chat" }))
      .toBe(`${dedicated}.gz`);

    fs.unlinkSync(`${dedicated}.gz`);
    const legacy = path.join(projectRoot, ".ade", "transcripts", "gzip-chat.chat.jsonl");
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(`${legacy}.gz`, gzipSync("legacy\n"));
    expect(resolver.resolveTranscriptPath({ projectId: PROJECT_ID, sessionId: "gzip-chat" }))
      .toBe(`${legacy}.gz`);
  });

  it("tolerates a project with no ADE database (empty lanes/chats)", async () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-roster-empty-"));
    try {
      const registry = {
        list: () => [{
          projectId: "project_empty",
          rootPath: emptyRoot,
          displayName: "Empty",
          lastOpenedAt: 0,
          catalogVisibility: "recent" as const,
        }],
      };
      const projects = await buildRosterSnapshot({ projectRegistry: registry, scopeRegistry: unbootedScopes });
      expect(projects).toHaveLength(1);
      expect(projects[0]!.lanes).toEqual([]);
      expect(projects[0]!.chats).toEqual([]);
      expect(projects[0]!.lastOpenedAt).toBeNull();
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  it("emits snooze columns and does not count a snoozed running chat", async () => {
    const db = new DatabaseSync(path.join(projectRoot, ".ade", "ade.db"));
    db.prepare(
      `insert into terminal_sessions (id, lane_id, tool_type, title, status, last_output_at, started_at, snoozed_until, snoozed_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "chat-snoozed",
      "lane-primary",
      "cursor",
      "ADE-121 Prototype",
      "running",
      "2026-07-27T00:00:00Z",
      "2026-07-01T00:00:00Z",
      "2126-07-10T00:00:00.000Z",
      "2026-07-27T00:00:00.000Z",
    );
    db.close();

    const projects = await buildRosterSnapshot({
      projectRegistry,
      scopeRegistry: bootedScopes([
        {
          sessionId: "chat-snoozed",
          status: "active",
          awaitingInput: false,
          provider: "cursor",
        },
      ]),
      hostProjectId: PROJECT_ID,
    });
    const row = projects[0]!.chats.find((chat) => chat.id === "chat-snoozed");
    expect(row).toMatchObject({
      status: "running",
      snoozedUntil: "2126-07-10T00:00:00.000Z",
      snoozedAt: "2026-07-27T00:00:00.000Z",
    });
    expect(projects[0]!.runningCount).toBe(0);
  });
});
