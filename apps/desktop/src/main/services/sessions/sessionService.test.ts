import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionSummary } from "../../../shared/types";
import type { AdeDb } from "../state/kvDb";
import { openFreshKvDb } from "../../../test/freshKvDb";
import type { createPtyService } from "../pty/ptyService";
import { createSessionService } from "./sessionService";
import { deleteTerminalSessionWithRuntimeCleanup } from "./deleteTerminalSession";
import { writeCarriesTypedInput } from "./agentShellCleanup";

function createLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  } as const;
}

function makeProjectRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(root, ".ade", "artifacts"), { recursive: true });
  return root;
}

function insertProjectGraph(db: AdeDb) {
  const now = "2026-03-17T00:00:00.000Z";
  db.run(
    `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
     values (?, ?, ?, ?, ?, ?)`,
    ["project-1", "/repo/ade", "ADE", "main", now, now],
  );
  db.run(
    `insert into lanes(
      id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path, attached_root_path,
      is_edit_protected, parent_lane_id, color, icon, tags_json, folder, status, created_at, archived_at
    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "lane-1",
      "project-1",
      "Lane 1",
      null,
      "worktree",
      "main",
      "feature/lane-1",
      "/repo/ade/.ade/worktrees/lane-1",
      null,
      0,
      null,
      null,
      null,
      null,
      null,
      "active",
      now,
      null,
    ],
  );
}

const activeDisposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  while (activeDisposers.length > 0) {
    const dispose = activeDisposers.pop();
    if (dispose) await dispose();
  }
});

describe("sessionService resume metadata", () => {
  it("reads terminal scrollback transparently from a compressed log", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-gzip-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const transcriptPath = path.join(projectRoot, "terminal.log");
    fs.writeFileSync(`${transcriptPath}.gz`, gzipSync("old terminal output\nlatest line\n"));

    await expect(service.readTranscriptTail(transcriptPath, 1_024, { raw: true }))
      .resolves.toBe("old terminal output\nlatest line\n");
  });

  it("stores a create-time goal on the terminal session row", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-goal",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Codex chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-goal.log",
      toolType: "codex-chat",
      goal: "Run quality, tests, ship, merge, and release.",
    });

    expect(service.get("session-goal")?.goal).toBe("Run quality, tests, ship, merge, and release.");
  });

  it("derives permission-aware resume commands from stored metadata", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-1",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Claude CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-1.log",
      toolType: "claude",
      resumeMetadata: {
        provider: "claude",
        targetKind: "session",
        targetId: null,
        launch: { permissionMode: "default" },
      },
    });

    const created = service.get("session-1");
    expect(created?.resumeMetadata).toEqual({
      provider: "claude",
      targetKind: "session",
      targetId: null,
      permissionMode: "default",
      launch: { permissionMode: "default" },
    });
    expect(created?.resumeCommand).toBe("claude --permission-mode default --resume");

    service.setResumeCommand("session-1", "claude --resume abc123");
    const resumed = service.get("session-1");
    expect(resumed?.resumeMetadata).toEqual({
      provider: "claude",
      targetKind: "session",
      targetId: "abc123",
      permissionMode: "default",
      launch: { permissionMode: "default" },
    });
    expect(resumed?.resumeCommand).toBe("claude --permission-mode default --resume abc123");

    activeDisposers.push(async () => db.close());
  });

  // Another build that shares the project folder (a newer app, a dev runtime)
  // can store a launch setting this build refuses. Every client and every
  // other machine lists this machine's sessions through here, so that one row
  // must not fail the whole list.
  it("lists every session when one row carries launch settings this build refuses", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const base = { laneId: "lane-1", ptyId: null, tracked: true, transcriptPath: "/tmp/s.log" } as const;
    service.create({
      ...base,
      sessionId: "session-claude",
      title: "Claude CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      toolType: "claude",
      resumeMetadata: { provider: "claude", targetKind: "session", targetId: null, launch: { permissionMode: "default" } },
    });
    service.create({
      ...base,
      sessionId: "session-kimi",
      title: "Kimi CLI",
      startedAt: "2026-03-17T00:11:00.000Z",
      toolType: "kimi",
      resumeMetadata: { provider: "kimi", targetKind: "session", targetId: null, launch: { permissionMode: "default" } },
    });
    db.run(
      "update terminal_sessions set resume_metadata_json = ?, resume_command = ? where id = ?",
      [
        JSON.stringify({ provider: "kimi", targetKind: "session", targetId: "k1", launch: { permissionMode: "config-toml" } }),
        "kimi --auto -r k1",
        "session-kimi",
      ],
    );

    const listed = service.list({ limit: 50 });
    expect(listed.map((session) => session.id).sort()).toEqual(["session-claude", "session-kimi"]);
    expect(listed.find((session) => session.id === "session-kimi")?.resumeCommand).toBe("kimi --auto -r k1");
    expect(service.get("session-kimi")?.resumeMetadata?.launch.permissionMode).toBe("config-toml");
  });

  // A tracked CLI launched with `--instance` / `--preset` / `--credential` is
  // signed in as that account or brain. If the store forgets which one, the
  // resume silently reattaches under the provider's default — the session comes
  // back looking fine while talking to the wrong identity.
  it("keeps the launch identity across a round trip through the store", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-identity",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Claude CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-identity.log",
      toolType: "claude",
      resumeMetadata: {
        provider: "claude",
        targetKind: "session",
        targetId: null,
        launch: { permissionMode: "default", instanceId: "work", presetId: "hp_opus_work" },
        instanceId: "work",
        presetId: "hp_opus_work",
      },
    });

    const created = service.get("session-identity");
    expect(created?.resumeMetadata?.instanceId).toBe("work");
    expect(created?.resumeMetadata?.presetId).toBe("hp_opus_work");
    expect(created?.resumeMetadata?.launch.instanceId).toBe("work");
    expect(created?.resumeMetadata?.launch.presetId).toBe("hp_opus_work");

    activeDisposers.push(async () => db.close());
  });

  // A writer that filled in only the `launch` copy (or only the mirror) still
  // gets both back, so no reader has to know which half a given writer set.
  it("mirrors a launch-only credential id onto the metadata and back", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-credential",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Claude CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-credential.log",
      toolType: "claude",
      resumeMetadata: {
        provider: "claude",
        targetKind: "session",
        targetId: null,
        launch: { permissionMode: "default", credentialId: "openrouter" },
      },
    });

    const created = service.get("session-credential");
    expect(created?.resumeMetadata?.credentialId).toBe("openrouter");
    expect(created?.resumeMetadata?.launch.credentialId).toBe("openrouter");

    // An import from a route home ADE could not name keeps the home's folder
    // name. It becomes a path on resume, so only that exact shape survives.
    const routeHomeSessions = [
      ["session-route-home", "r0123456789abcdef"],
      ["session-route-escape", "../../outside"],
    ] as const;
    for (const [sessionId, routeHomeId] of routeHomeSessions) {
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: "Droid CLI",
        startedAt: "2026-03-17T00:10:00.000Z",
        transcriptPath: `/tmp/${sessionId}.log`,
        toolType: "droid",
        resumeMetadata: {
          provider: "droid",
          targetKind: "session",
          targetId: "1fb9028f-cfac-47b9-b6ec-bfa8fa986c68",
          launch: { routeHomeId },
        },
      });
    }
    expect(service.get("session-route-home")?.resumeMetadata?.launch.routeHomeId).toBe("r0123456789abcdef");
    expect(service.get("session-route-escape")?.resumeMetadata?.launch).not.toHaveProperty("routeHomeId");

    activeDisposers.push(async () => db.close());
  });

  it("projects tracked CLI spawn lineage from resume metadata without assigning a chat owner", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-lineage-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-lineage",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Codex CLI child",
      startedAt: "2026-07-18T04:10:54.789Z",
      transcriptPath: "/tmp/session-lineage.log",
      toolType: "codex",
      resumeMetadata: {
        provider: "codex",
        targetKind: "thread",
        targetId: null,
        launch: { permissionMode: "default" },
        orchestrationParentSessionId: "parent-session-1",
        spawnKind: "subagent",
      },
    });

    expect(service.list({ laneId: "lane-1" })).toEqual([
      expect.objectContaining({
        id: "session-lineage",
        chatSessionId: null,
        orchestrationParentSessionId: "parent-session-1",
        spawnKind: "subagent",
      }),
    ]);

    service.setResumeCommand("session-lineage", "codex resume thread-1");
    expect(service.get("session-lineage")).toEqual(expect.objectContaining({
      chatSessionId: null,
      orchestrationParentSessionId: "parent-session-1",
      spawnKind: "subagent",
      resumeMetadata: expect.objectContaining({
        targetId: "thread-1",
        orchestrationParentSessionId: "parent-session-1",
        spawnKind: "subagent",
      }),
    }));

    // A CLI ADE cannot resume (Devin: no resume metadata) keeps its parent
    // from create on, and across the resume hint its exit prints.
    service.create({
      sessionId: "session-devin-child",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Devin CLI child",
      startedAt: "2026-07-18T04:11:00.000Z",
      transcriptPath: "/tmp/session-devin-child.log",
      toolType: "devin",
      resumeMetadata: {
        provider: "devin",
        targetKind: "session",
        targetId: null,
        launch: {},
        orchestrationParentSessionId: "parent-session-1",
        launchedBySessionId: "parent-session-1",
        spawnKind: "subagent",
      },
    });
    const devinLineage = {
      chatSessionId: null,
      orchestrationParentSessionId: "parent-session-1",
      launchedBySessionId: "parent-session-1",
      spawnKind: "subagent",
    };
    expect(service.get("session-devin-child")).toEqual(expect.objectContaining({ ...devinLineage, resumeMetadata: null }));
    service.setResumeCommand("session-devin-child", "devin --resume 3f2a9c");
    expect(service.get("session-devin-child")).toEqual(expect.objectContaining(devinLineage));
  });

  it("preserves Codex approval and sandbox settings when rebuilding the resume command", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-2",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Codex CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-2.log",
      toolType: "codex",
      resumeMetadata: {
        provider: "codex",
        targetKind: "thread",
        targetId: null,
        launch: {
          permissionMode: "edit",
          model: "gpt-5.4",
          reasoningEffort: "medium",
          fastMode: true,
          codexApprovalPolicy: "untrusted",
          codexSandbox: "workspace-write",
          codexConfigSource: "flags",
        },
      },
    });

    const created = service.get("session-2");
    expect(created?.resumeCommand).toBe(
      "codex --no-alt-screen --model gpt-5.4 -c \"model_reasoning_effort=\\\"medium\\\"\" -c \"service_tier=\\\"fast\\\"\" -c features.fast_mode=true --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume",
    );

    service.setResumeCommand("session-2", "codex resume thread-1");
    const resumed = service.get("session-2");
    expect(resumed?.resumeMetadata).toEqual({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-1",
      permissionMode: "edit",
      launch: {
        permissionMode: "edit",
        model: "gpt-5.4",
        reasoningEffort: "medium",
        fastMode: true,
        codexApprovalPolicy: "untrusted",
        codexSandbox: "workspace-write",
        codexConfigSource: "flags",
      },
    });
    expect(resumed?.resumeCommand).toBe(
      "codex --no-alt-screen --model gpt-5.4 -c \"model_reasoning_effort=\\\"medium\\\"\" -c \"service_tier=\\\"fast\\\"\" -c features.fast_mode=true --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume thread-1",
    );

    activeDisposers.push(async () => db.close());
  });

  it("round-trips Codex full-auto resume commands without dropping the thread id", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-2b",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Codex CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-2b.log",
      toolType: "codex",
      resumeMetadata: {
        provider: "codex",
        targetKind: "thread",
        targetId: "thread-seed",
        launch: {
          permissionMode: "full-auto",
          codexApprovalPolicy: "never",
          codexSandbox: "danger-full-access",
          codexConfigSource: "flags",
        },
      },
    });

    service.setResumeCommand("session-2b", "codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume thread-full-auto");
    const resumed = service.get("session-2b");
    expect(resumed?.resumeMetadata).toEqual({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-full-auto",
      permissionMode: "full-auto",
      launch: {
        permissionMode: "full-auto",
        codexApprovalPolicy: "never",
        codexSandbox: "danger-full-access",
        codexConfigSource: "flags",
      },
    });
    expect(resumed?.resumeCommand).toBe(
      "codex --no-alt-screen --sandbox danger-full-access --ask-for-approval never resume thread-full-auto",
    );

    activeDisposers.push(async () => db.close());
  });

  it("recovers launch permissions from a detected resume command when metadata is missing", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-opencode-legacy",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "OpenCode CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-opencode-legacy.log",
      toolType: "opencode",
    });

    service.setResumeCommand(
      "session-opencode-legacy",
      "OPENCODE_CONFIG_CONTENT='{\"permission\":\"allow\"}' opencode --session ses_legacy",
    );

    const resumed = service.get("session-opencode-legacy");
    expect(resumed?.resumeMetadata).toEqual({
      provider: "opencode",
      targetKind: "session",
      targetId: "ses_legacy",
      permissionMode: "config-toml",
      launch: { permissionMode: "config-toml" },
    });
    expect(resumed?.resumeCommand).toBe(
      "ADE_OPENCODE_LAUNCH=\"{\\\"permissionMode\\\":\\\"config-toml\\\"}\" opencode --session ses_legacy",
    );

    activeDisposers.push(async () => db.close());
  });

  it("hard deletes a stored session row", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-delete",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Disposable chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-delete.log",
      toolType: "opencode-chat",
    });

    expect(service.get("session-delete")?.id).toBe("session-delete");
    service.setStatusNote("session-delete", "working on delete");
    expect(service.getStatusNoteUpdatedAt("session-delete")).toBeTruthy();
    expect(service.getStatusNoteUpdatedAt(" session-delete ")).toBe(
      service.getStatusNoteUpdatedAt("session-delete"),
    );
    expect(service.deleteSession("session-delete")).toBe(true);
    expect(service.get("session-delete")).toBeNull();
    expect(service.getStatusNoteUpdatedAt("session-delete")).toBeNull();
    expect(service.deleteSession("session-delete")).toBe(false);

    activeDisposers.push(async () => db.close());
  });

  it("drops the PR links that pointed at a deleted session", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const now = "2026-03-17T00:10:00.000Z";

    for (const sessionId of ["session-with-links", "session-survivor"]) {
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: "Chat",
        startedAt: now,
        transcriptPath: `/tmp/${sessionId}.log`,
        toolType: "claude-chat",
      });
    }
    db.run(
      `insert into pull_requests(
         id, project_id, lane_id, repo_owner, repo_name, github_pr_number, github_url,
         state, base_branch, head_branch, created_at, updated_at
       ) values ('pr-linked', 'project-1', 'lane-1', 'arul28', 'ADE', 1501,
                 'https://github.com/arul28/ADE/pull/1501', 'merged', 'main', 'fix/update-recovery', ?, ?)`,
      [now, now],
    );
    for (const sessionId of ["session-with-links", "session-survivor"]) {
      db.run(
        `insert into pull_request_chat_sessions(id, project_id, pr_id, lane_id, session_id, created_at, updated_at)
         values (?, 'project-1', 'pr-linked', 'lane-1', ?, ?, ?)`,
        [`edge-${sessionId}`, sessionId, now, now],
      );
    }
    db.run(
      `insert into pull_request_chat_session_dismissals(id, project_id, pr_id, session_id, created_at, updated_at)
       values ('dismissal-1', 'project-1', 'pr-linked', 'session-with-links', ?, ?)`,
      [now, now],
    );

    expect(service.deleteSession("session-with-links")).toBe(true);

    // The dead session's edge and tombstone go; the surviving chat keeps its
    // claim on the PR, and the PR row itself is history that must survive.
    expect(
      db.all<{ session_id: string }>(
        "select session_id from pull_request_chat_sessions where pr_id = 'pr-linked'",
      ).map((row) => row.session_id),
    ).toEqual(["session-survivor"]);
    expect(
      db.all("select id from pull_request_chat_session_dismissals where session_id = 'session-with-links'"),
    ).toEqual([]);
    expect(db.get<{ id: string }>("select id from pull_requests where id = 'pr-linked'")?.id).toBe("pr-linked");

    activeDisposers.push(async () => db.close());
  });

  it("reattaches an existing tracked session to a new PTY without changing its identity", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-3",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Codex CLI",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-3.log",
      toolType: "codex",
      resumeMetadata: {
        provider: "codex",
        targetKind: "thread",
        targetId: "thread-3",
        launch: { permissionMode: "edit" },
      },
    });
    service.end({
      sessionId: "session-3",
      endedAt: "2026-03-17T00:20:00.000Z",
      exitCode: 0,
      status: "completed",
    });

    const reattached = service.reattach({
      sessionId: "session-3",
      ptyId: "pty-3b",
      startedAt: "2026-03-17T00:30:00.000Z",
    });
    expect(reattached).toEqual(expect.objectContaining({
      id: "session-3",
      ptyId: "pty-3b",
      status: "running",
      endedAt: null,
      exitCode: null,
      startedAt: "2026-03-17T00:30:00.000Z",
      title: "Codex CLI",
      summary: null,
    }));

    activeDisposers.push(async () => db.close());
  });

  it("emits a change event when metadata is updated", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const events: string[] = [];

    service.create({
      sessionId: "session-4",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Claude Chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-4.log",
      toolType: "claude-chat",
    });

    const unsubscribe = service.onChanged((event) => {
      events.push(`${event.reason}:${event.sessionId}`);
    });

    service.updateMeta({
      sessionId: "session-4",
      title: "Investigate flaky auth tests",
      manuallyNamed: false,
    });

    unsubscribe();

    expect(events).toEqual(["meta-updated:session-4"]);

    activeDisposers.push(async () => db.close());
  });

  it("preserves droid chat sessions as droid-chat instead of coercing them to other", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-3",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Droid chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: path.join(projectRoot, "session-3.chat.jsonl"),
      toolType: "droid-chat",
      resumeCommand: "chat:droid:session-3",
    });

    const session = service.get("session-3");
    expect(session?.toolType).toBe("droid-chat");
    expect(session?.resumeCommand).toBe("chat:droid:session-3");

    const listed = service.list({ laneId: "lane-1" });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.toolType).toBe("droid-chat");
    expect(listed[0]?.resumeCommand).toBe("chat:droid:session-3");

    activeDisposers.push(async () => db.close());
  });

  it("preserves Copilot chat sessions and finds them through the chat filter", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-copilot",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Copilot chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: path.join(projectRoot, "session-copilot.chat.jsonl"),
      toolType: "copilot-chat",
      resumeCommand: "chat:copilot:session-copilot",
    });

    expect(service.get("session-copilot")).toEqual(expect.objectContaining({
      toolType: "copilot-chat",
      resumeCommand: "chat:copilot:session-copilot",
    }));
    expect(service.list({ laneId: "lane-1", toolTypes: ["copilot-chat"] }).map((row) => row.id))
      .toEqual(["session-copilot"]);

    activeDisposers.push(async () => db.close());
  });

  it("allows internal callers to opt out of the default session list limit", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    for (let i = 0; i < 205; i++) {
      service.create({
        sessionId: `session-${i}`,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: `Session ${i}`,
        startedAt: new Date(Date.UTC(2026, 2, 17, 0, 0, i)).toISOString(),
        transcriptPath: `/tmp/session-${i}.log`,
        toolType: "codex-chat",
      });
    }

    expect(service.list({ laneId: "lane-1" })).toHaveLength(200);
    expect(service.list({ laneId: "lane-1", limit: null })).toHaveLength(205);

    activeDisposers.push(async () => db.close());
  });

  it("applies tool type filters before the session list limit", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "chat-session",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Older chat",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: path.join(projectRoot, "chat-session.chat.jsonl"),
      toolType: "codex-chat",
    });

    for (let i = 0; i < 505; i++) {
      service.create({
        sessionId: `shell-session-${i}`,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: `Shell ${i}`,
        startedAt: new Date(Date.UTC(2026, 2, 17, 0, 10, i)).toISOString(),
        transcriptPath: `/tmp/shell-session-${i}.log`,
        toolType: "shell",
      });
    }

    const listed = service.list({ laneId: "lane-1", limit: 10, toolTypes: ["codex-chat"] });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe("chat-session");

    activeDisposers.push(async () => db.close());
  });

  it("leaves archived rows out before applying the session list limit", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "live-chat",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Live chat",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/live-chat.log",
      toolType: "codex-chat",
    });
    for (let i = 0; i < 3; i++) {
      service.create({
        sessionId: `archived-shell-${i}`,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: `Archived shell ${i}`,
        startedAt: new Date(Date.UTC(2026, 2, 17, 0, 10, i)).toISOString(),
        transcriptPath: `/tmp/archived-shell-${i}.log`,
        toolType: "shell",
      });
    }
    db.run("update terminal_sessions set archived_at = ? where id like 'archived-shell-%'", ["2026-03-17T00:30:00.000Z"]);

    // A plain page is still mostly archived rows: this is the read that filled
    // another machine's Work list with dead shells and pushed live chats out.
    expect(service.list({ laneId: "lane-1", limit: 2 }).map((row) => row.id))
      .toEqual(["archived-shell-2", "archived-shell-1"]);
    // The filter runs in SQL, before `limit`, so the live row is still in the page.
    expect(service.list({ laneId: "lane-1", limit: 2, includeArchived: false }).map((row) => row.id))
      .toEqual(["live-chat"]);

    activeDisposers.push(async () => db.close());
  });

  it.each([
    ["any tool", {}],
    ["chats only", { toolTypes: ["codex-chat" as const] }],
  ])("settledLimit keeps an older working chat ahead of newer settled ones (%s)", async (_label, filter) => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    const chat = (sessionId: string, startedAt: string) => service.create({
      sessionId,
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: sessionId,
      startedAt,
      transcriptPath: `/tmp/${sessionId}.log`,
      toolType: "codex-chat",
    });
    chat("coordinator", "2026-03-17T00:00:00.000Z");
    for (let i = 0; i < 4; i++) chat(`settled-${i}`, new Date(Date.UTC(2026, 2, 17, 1, i)).toISOString());
    chat("newest-live", "2026-03-17T02:00:00.000Z");
    db.run("update terminal_sessions set settled_at = ? where id like 'settled-%'", ["2026-03-17T03:00:00.000Z"]);

    // The plain newest-first page drops the coordinator behind settled chats.
    expect(service.list({ ...filter, limit: 3, includeArchived: false }).map((row) => row.id))
      .toEqual(["newest-live", "settled-3", "settled-2"]);
    // Every unsettled row first, settled ones only in the room left, newest first.
    expect(service.list({ ...filter, limit: 3, settledLimit: 2, includeArchived: false }).map((row) => row.id))
      .toEqual(["newest-live", "settled-3", "coordinator"]);
    // The settled cap holds on its own when the page has room.
    expect(service.list({ ...filter, limit: 10, settledLimit: 2, includeArchived: false }).map((row) => row.id))
      .toEqual(["newest-live", "settled-3", "settled-2", "coordinator"]);

    activeDisposers.push(async () => db.close());
  });

  it("repairs legacy droid chat rows from their resume command", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    db.run(
      `
        insert into terminal_sessions(
          id, lane_id, pty_id, tracked, goal, tool_type, pinned, title, started_at, ended_at,
          exit_code, transcript_path, head_sha_start, head_sha_end, status, last_output_preview,
          last_output_at, summary, resume_command
        ) values (?, ?, null, 1, null, 'other', 0, ?, ?, null, null, ?, null, null, 'running', null, null, null, ?)
      `,
      [
        "session-legacy",
        "lane-1",
        "Droid chat",
        "2026-03-17T00:10:00.000Z",
        path.join(projectRoot, "session-legacy.chat.jsonl"),
        "chat:droid:session-legacy",
      ],
    );

    const session = service.get("session-legacy");
    expect(session?.toolType).toBe("droid-chat");
    expect(session?.resumeCommand).toBe("chat:droid:session-legacy");
    service.create({
      sessionId: "session-shell",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Shell",
      startedAt: "2026-03-17T00:11:00.000Z",
      transcriptPath: path.join(projectRoot, "session-shell.log"),
      toolType: "shell",
    });
    const listed = service.list({ laneId: "lane-1", toolTypes: ["droid-chat"] });
    expect(listed.map((row) => row.id)).toEqual(["session-legacy"]);

    activeDisposers.push(async () => db.close());
  });

  it("reconciles stale running chat sessions when no exclusions are provided", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-chat-stale",
      laneId: "lane-1",
      ptyId: "pty-chat-stale",
      tracked: true,
      title: "Claude chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-chat-stale.log",
      toolType: "claude-chat",
    });

    const reconciled = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
    });

    expect(reconciled).toBe(1);
    expect(service.get("session-chat-stale")).toEqual(expect.objectContaining({
      id: "session-chat-stale",
      ptyId: null,
      status: "detached",
      endedAt: "2026-03-17T00:20:00.000Z",
    }));

    activeDisposers.push(async () => db.close());
  });

  it("persists ownerPid on create and returns it from get", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-owned",
      laneId: "lane-1",
      ptyId: "pty-owned",
      tracked: true,
      title: "Claude Code",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-owned.log",
      toolType: "claude",
      ownerPid: 12_345,
    });

    expect(service.get("session-owned")).toEqual(expect.objectContaining({
      id: "session-owned",
      ownerPid: 12_345,
    }));

    activeDisposers.push(async () => db.close());
  });

  it("reconciles only running sessions without a live owner pid", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const events: string[] = [];
    service.onChanged((event) => events.push(`${event.reason}:${event.sessionId}`));

    service.create({
      sessionId: "session-live-owner",
      laneId: "lane-1",
      ptyId: "pty-live-owner",
      tracked: true,
      title: "Claude Code",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-live-owner.log",
      toolType: "claude",
      ownerPid: 12_345,
    });
    service.create({
      sessionId: "session-dead-owner",
      laneId: "lane-1",
      ptyId: "pty-dead-owner",
      tracked: true,
      title: "Codex CLI",
      startedAt: "2026-03-17T00:11:00.000Z",
      transcriptPath: "/tmp/session-dead-owner.log",
      toolType: "codex",
      ownerPid: 99_999,
    });
    service.create({
      sessionId: "session-legacy-owner",
      laneId: "lane-1",
      ptyId: "pty-legacy-owner",
      tracked: true,
      title: "Legacy CLI",
      startedAt: "2026-03-17T00:12:00.000Z",
      transcriptPath: "/tmp/session-legacy-owner.log",
      toolType: "claude",
    });

    const reconciled = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
      liveOwnerPids: new Set([12_345]),
    });

    expect(reconciled).toBe(2);
    expect(service.get("session-live-owner")).toEqual(expect.objectContaining({
      id: "session-live-owner",
      status: "running",
      ptyId: "pty-live-owner",
      ownerPid: 12_345,
    }));
    expect(service.get("session-dead-owner")).toEqual(expect.objectContaining({
      id: "session-dead-owner",
      status: "detached",
      ptyId: null,
      ownerPid: 99_999,
      endedAt: "2026-03-17T00:20:00.000Z",
    }));
    expect(service.get("session-legacy-owner")).toEqual(expect.objectContaining({
      id: "session-legacy-owner",
      status: "detached",
      ptyId: null,
    }));
    expect(events).toEqual(expect.arrayContaining([
      "meta-updated:session-dead-owner",
      "meta-updated:session-legacy-owner",
    ]));

    activeDisposers.push(async () => db.close());
  });

  it("requires owner process identity to preserve peer-owned running sessions", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-live-identity",
      laneId: "lane-1",
      ptyId: "pty-live-identity",
      tracked: true,
      title: "Live owner",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-live-identity.log",
      toolType: "claude",
      ownerPid: 12_345,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    });
    service.create({
      sessionId: "session-reused-pid",
      laneId: "lane-1",
      ptyId: "pty-reused-pid",
      tracked: true,
      title: "Reused PID",
      startedAt: "2026-03-17T00:11:00.000Z",
      transcriptPath: "/tmp/session-reused-pid.log",
      toolType: "codex",
      ownerPid: 12_345,
      ownerProcessStartedAt: "2026-03-16T23:59:00.000Z",
    });

    const reconciled = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
      liveOwnerPids: new Set([12_345]),
      liveOwnerIdentities: [{ pid: 12_345, startedAt: "2026-03-17T00:00:00.000Z" }],
    });

    expect(reconciled).toBe(1);
    expect(service.get("session-live-identity")).toEqual(expect.objectContaining({
      status: "running",
      ownerPid: 12_345,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    }));
    expect(service.get("session-reused-pid")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
      ownerPid: 12_345,
      ownerProcessStartedAt: "2026-03-16T23:59:00.000Z",
    }));

    activeDisposers.push(async () => db.close());
  });

  it("does not reconcile sessions owned by unknown synced machines when known owners are scoped locally", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-local-stale",
      laneId: "lane-1",
      ptyId: "pty-local-stale",
      tracked: true,
      title: "Local stale",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-local-stale.log",
      toolType: "codex",
      ownerPid: 99_999,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    });
    service.create({
      sessionId: "session-remote-owner",
      laneId: "lane-1",
      ptyId: "pty-remote-owner",
      tracked: true,
      title: "Remote owner",
      startedAt: "2026-03-17T00:11:00.000Z",
      transcriptPath: "/tmp/session-remote-owner.log",
      toolType: "codex",
      ownerPid: 88_888,
      ownerProcessStartedAt: "2026-03-17T00:02:00.000Z",
    });
    service.create({
      sessionId: "session-local-reused-pid",
      laneId: "lane-1",
      ptyId: "pty-local-reused-pid",
      tracked: true,
      title: "Local reused pid",
      startedAt: "2026-03-17T00:11:30.000Z",
      transcriptPath: "/tmp/session-local-reused-pid.log",
      toolType: "codex",
      ownerPid: 12_345,
      ownerProcessStartedAt: "2026-03-17T00:04:00.000Z",
    });
    service.create({
      sessionId: "session-legacy-ownerless",
      laneId: "lane-1",
      ptyId: "pty-legacy-ownerless",
      tracked: true,
      title: "Legacy",
      startedAt: "2026-03-17T00:12:00.000Z",
      transcriptPath: "/tmp/session-legacy-ownerless.log",
      toolType: "claude",
    });

    const reconciled = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
      liveOwnerPids: new Set([12_345]),
      liveOwnerIdentities: [{ pid: 12_345, startedAt: "2026-03-17T00:05:00.000Z" }],
      knownOwnerPids: new Set([12_345, 99_999]),
      knownOwnerIdentities: [
        { pid: 12_345, startedAt: "2026-03-17T00:05:00.000Z" },
        { pid: 12_345, startedAt: "2026-03-17T00:04:00.000Z" },
        { pid: 99_999, startedAt: "2026-03-17T00:00:00.000Z" },
      ],
    });

    expect(reconciled).toBe(3);
    expect(service.get("session-local-stale")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));
    expect(service.get("session-local-reused-pid")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));
    expect(service.get("session-legacy-ownerless")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));
    expect(service.get("session-remote-owner")).toEqual(expect.objectContaining({
      status: "running",
      ptyId: "pty-remote-owner",
      ownerPid: 88_888,
    }));

    activeDisposers.push(async () => db.close());
  });

  it("leaves no row running after a clean stop, and closes rows an earlier clean stop stranded but never a synced machine's", async () => {
    // The next start runs at noon: the restart resume window reaches back to 06:00.
    const NEXT_START_MS = Date.parse("2026-03-17T12:00:00.000Z");
    const { createProcessRegistryService } = await import("../runtime/processRegistryService");
    const logger = createLogger() as any;
    const projectRoot = makeProjectRoot("ade-session-service-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), logger);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const otherMachineRoot = makeProjectRoot("ade-session-service-peer-");
    const otherMachineDb = await openFreshKvDb(path.join(otherMachineRoot, ".ade", "ade.db"), logger);
    activeDisposers.push(async () => otherMachineDb.close());
    insertProjectGraph(otherMachineDb);
    const otherMachine = createSessionService({ db: otherMachineDb });

    // Pids alive on this computer: the new brain and a sibling brain.
    const OLD_BRAIN = 1_111;
    const NEW_BRAIN = 3_333;
    const SIBLING = 4_444;
    const CRASHED_BRAIN = 5_555;
    const livePids = new Set([NEW_BRAIN, SIBLING]);
    const registryFor = (pid: number) => createProcessRegistryService({
      db,
      logger,
      pid,
      role: "ade-serve-daemon",
      pidLivenessCheck: (candidate) => livePids.has(candidate),
    });
    const createChat = (target: typeof service, sessionId: string, owner: { pid: number; startedAt: string | null }) => target.create({
      sessionId,
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: sessionId,
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: `/tmp/${sessionId}.log`,
      toolType: "claude-chat",
      ownerPid: owner.pid,
      ownerProcessStartedAt: owner.startedAt,
    });

    // A brain from before this fix stopped cleanly: its registry row is gone, its chats still read running.
    // One chat went quiet long before the resume window; the other printed at 11:00, inside it.
    const oldBrain = registryFor(OLD_BRAIN);
    oldBrain.start();
    createChat(service, "stranded-old-chat", { pid: OLD_BRAIN, startedAt: oldBrain.startedAt });
    createChat(service, "stranded-recent-chat", { pid: OLD_BRAIN, startedAt: oldBrain.startedAt });
    db.run("update terminal_sessions set last_output_at = ? where id = ?", ["2026-03-17T11:00:00.000Z", "stranded-recent-chat"]);
    // A second row of that owner whose status a peer wrote last: the owner
    // columns are this computer's, the status is not, so this computer does not
    // end it. The clock per column, not the owner alone, decides.
    const oldBrainIdentity = { pid: OLD_BRAIN, startedAt: oldBrain.startedAt };
    oldBrain.stop();
    createChat(service, "stranded-peer-status-chat", oldBrainIdentity);
    db.run(
      `update terminal_sessions__crsql_clock set site_id = 9
        where col_name = 'status'
          and key = (select __crsql_key from terminal_sessions__crsql_pks where id = ?)`,
      ["stranded-peer-status-chat"],
    );
    // Another machine's chat arrives by sync. Its owner pid is not running here, and that proves nothing.
    createChat(otherMachine, "other-machine-chat", { pid: OLD_BRAIN, startedAt: "2026-03-17T00:01:00.000Z" });
    db.sync!.applyChanges(otherMachineDb.sync!.exportChangesSince(0).filter((change) => change.table === "terminal_sessions"));
    const sibling = registryFor(SIBLING);
    sibling.start();
    createChat(service, "sibling-chat", { pid: SIBLING, startedAt: sibling.startedAt });
    // A brain that crashed keeps its registry row. Its chat went quiet long
    // before the resume window, but the crash is what cut it off, so the
    // clean-stop pass leaves it to the rescan (which closes it `detached`).
    const crashedBrain = registryFor(CRASHED_BRAIN);
    crashedBrain.start();
    createChat(service, "crashed-brain-chat", { pid: CRASHED_BRAIN, startedAt: crashedBrain.startedAt });

    const newBrain = registryFor(NEW_BRAIN);
    newBrain.start();
    service.closeStrandedLocalSessions(newBrain, NEXT_START_MS);
    // The crash owner's row is still `running` here, untouched by the clean-stop pass.
    expect(service.get("crashed-brain-chat")?.status).toBe("running");
    service.reconcileStaleRunningSessions({ status: "detached", ...newBrain.staleSessionOwnerScope() });

    // Idle for longer than the window: restart recovery skips it, and its end is its last output.
    expect(service.get("stranded-old-chat")).toEqual(expect.objectContaining({
      status: "completed",
      endedAt: "2026-03-17T00:10:00.000Z",
    }));
    // Inside the window: a turn may have been cut off, so restart recovery still sees it.
    expect(service.get("stranded-recent-chat")).toEqual(expect.objectContaining({
      status: "detached",
      endedAt: "2026-03-17T11:00:00.000Z",
    }));
    expect(service.get("stranded-peer-status-chat")?.status).toBe("running");
    expect(service.get("crashed-brain-chat")?.status).toBe("detached");
    expect(service.get("other-machine-chat")?.status).toBe("running");
    expect(service.get("sibling-chat")?.status).toBe("running");

    // The new brain holds a chat at rest and a chat with a turn in flight, then stops cleanly:
    // its chat service ends the resting one, and the host's last step detaches the rest.
    createChat(service, "new-brain-resting-chat", { pid: NEW_BRAIN, startedAt: newBrain.startedAt });
    createChat(service, "new-brain-chat", { pid: NEW_BRAIN, startedAt: newBrain.startedAt });
    const newBrainIdentity = { pid: newBrain.pid, startedAt: newBrain.startedAt };
    service.endRunningSessionsOwnedBy([newBrainIdentity], { sessionIds: ["new-brain-resting-chat"], isRestingChat: () => true });
    service.endRunningSessionsOwnedBy([newBrainIdentity]);
    newBrain.stop();

    expect(service.get("new-brain-resting-chat")?.status).toBe("completed");

    expect(service.get("new-brain-chat")).toEqual(expect.objectContaining({ status: "detached", ptyId: null }));
    expect(service.get("new-brain-chat")?.endedAt).toEqual(expect.any(String));
    expect(service.get("sibling-chat")?.status).toBe("running");
    expect(service.get("other-machine-chat")?.status).toBe("running");
    sibling.stop();
  });

  it("does not reconcile running sessions with fresh startup or output", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-stale-owner",
      laneId: "lane-1",
      ptyId: "pty-stale-owner",
      tracked: true,
      title: "Stale owner",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-stale-owner.log",
      toolType: "codex",
      ownerPid: 99_999,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    });
    service.create({
      sessionId: "session-fresh-start",
      laneId: "lane-1",
      ptyId: "pty-fresh-start",
      tracked: true,
      title: "Fresh start",
      startedAt: "2026-03-17T00:19:30.000Z",
      transcriptPath: "/tmp/session-fresh-start.log",
      toolType: "codex",
      ownerPid: 99_999,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    });
    service.create({
      sessionId: "session-fresh-output",
      laneId: "lane-1",
      ptyId: "pty-fresh-output",
      tracked: true,
      title: "Fresh output",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-fresh-output.log",
      toolType: "claude",
      ownerPid: 99_999,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    });
    // A brain that crashed: its rows had output seconds ago, but a dead
    // process cannot still be streaming, so they close without the grace.
    // One row has no owner start time and is matched by its pid alone.
    service.create({
      sessionId: "session-dead-owner",
      laneId: "lane-1",
      ptyId: "pty-dead-owner",
      tracked: true,
      title: "Dead owner",
      startedAt: "2026-03-17T00:19:30.000Z",
      transcriptPath: "/tmp/session-dead-owner.log",
      toolType: "claude",
      ownerPid: 77_777,
      ownerProcessStartedAt: "2026-03-17T00:05:00.000Z",
    });
    service.create({
      sessionId: "session-dead-owner-pid-only",
      laneId: "lane-1",
      ptyId: "pty-dead-owner-pid-only",
      tracked: true,
      title: "Dead owner, pid only",
      startedAt: "2026-03-17T00:19:30.000Z",
      transcriptPath: "/tmp/session-dead-owner-pid-only.log",
      toolType: "codex",
      ownerPid: 77_777,
    });
    for (const sessionId of ["session-fresh-output", "session-dead-owner", "session-dead-owner-pid-only"]) {
      db.run(
        "update terminal_sessions set last_output_at = ? where id = ?",
        ["2026-03-17T00:19:50.000Z", sessionId],
      );
    }

    const reconciled = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
      liveOwnerPids: new Set([12_345]),
      liveOwnerIdentities: [{ pid: 12_345, startedAt: "2026-03-17T00:00:00.000Z" }],
      freshActivityGraceMs: 60_000,
      deadOwnerIdentities: [{ pid: 77_777, startedAt: "2026-03-17T00:05:00.000Z" }],
    });

    expect(reconciled).toBe(3);
    expect(service.get("session-dead-owner")).toEqual(expect.objectContaining({ status: "detached", ptyId: null }));
    expect(service.get("session-dead-owner-pid-only")).toEqual(expect.objectContaining({ status: "detached", ptyId: null }));
    expect(service.get("session-stale-owner")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));
    expect(service.get("session-fresh-start")).toEqual(expect.objectContaining({
      status: "running",
      ptyId: "pty-fresh-start",
    }));
    expect(service.get("session-fresh-output")).toEqual(expect.objectContaining({
      status: "running",
      ptyId: "pty-fresh-output",
    }));

    const reconciledAfterGrace = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:21:01.000Z",
      status: "detached",
      liveOwnerPids: new Set([12_345]),
      liveOwnerIdentities: [{ pid: 12_345, startedAt: "2026-03-17T00:00:00.000Z" }],
      freshActivityGraceMs: 60_000,
    });

    expect(reconciledAfterGrace).toBe(2);
    expect(service.get("session-fresh-start")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));
    expect(service.get("session-fresh-output")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));

    activeDisposers.push(async () => db.close());
  });

  it("preserves fresh activity for every terminal-backed CLI tool type", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const freshToolTypes = [
      "claude",
      "codex",
      "cursor-cli",
      "droid",
      "opencode",
      "claude-orchestrated",
      "codex-orchestrated",
      "opencode-orchestrated",
      "shell",
      "aider",
      "continue",
      "other",
    ] as const;

    service.create({
      sessionId: "session-stale-owner-all-tools",
      laneId: "lane-1",
      ptyId: "pty-stale-owner-all-tools",
      tracked: true,
      title: "Stale owner",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-stale-owner-all-tools.log",
      toolType: "codex",
      ownerPid: 99_999,
      ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
    });

    freshToolTypes.forEach((toolType, index) => {
      const sessionId = `session-fresh-${index}`;
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: `pty-fresh-${index}`,
        tracked: true,
        title: `Fresh ${toolType}`,
        startedAt: "2026-03-17T00:10:00.000Z",
        transcriptPath: `/tmp/${sessionId}.log`,
        toolType,
        ownerPid: 99_999,
        ownerProcessStartedAt: "2026-03-17T00:00:00.000Z",
      });
      db.run(
        "update terminal_sessions set last_output_at = ? where id = ?",
        ["2026-03-17T00:19:50.000Z", sessionId],
      );
    });

    const reconciled = service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
      liveOwnerPids: new Set([12_345]),
      liveOwnerIdentities: [{ pid: 12_345, startedAt: "2026-03-17T00:00:00.000Z" }],
      freshActivityGraceMs: 60_000,
    });

    expect(reconciled).toBe(1);
    expect(service.get("session-stale-owner-all-tools")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));
    freshToolTypes.forEach((_, index) => {
      expect(service.get(`session-fresh-${index}`)).toEqual(expect.objectContaining({
        status: "running",
        ptyId: `pty-fresh-${index}`,
      }));
    });

    activeDisposers.push(async () => db.close());
  });

  it("omitted live owner set only reconciles legacy ownerless sessions", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-owned-unknown",
      laneId: "lane-1",
      ptyId: "pty-owned-unknown",
      tracked: true,
      title: "Owned",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-owned-unknown.log",
      toolType: "claude",
      ownerPid: 12_345,
    });
    service.create({
      sessionId: "session-legacy-unknown",
      laneId: "lane-1",
      ptyId: "pty-legacy-unknown",
      tracked: true,
      title: "Legacy",
      startedAt: "2026-03-17T00:11:00.000Z",
      transcriptPath: "/tmp/session-legacy-unknown.log",
      toolType: "claude",
    });

    expect(service.reconcileStaleRunningSessions({
      endedAt: "2026-03-17T00:20:00.000Z",
      status: "detached",
    })).toBe(1);

    expect(service.get("session-owned-unknown")).toEqual(expect.objectContaining({
      status: "running",
      ownerPid: 12_345,
    }));
    expect(service.get("session-legacy-unknown")).toEqual(expect.objectContaining({
      status: "detached",
      ptyId: null,
    }));

    activeDisposers.push(async () => db.close());
  });

  it("updates ownerPid on reattach", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-reattach-owner",
      laneId: "lane-1",
      ptyId: "pty-old",
      tracked: true,
      title: "Claude Code",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-reattach-owner.log",
      toolType: "claude",
      ownerPid: 12_345,
    });

    const reattached = service.reattach({
      sessionId: "session-reattach-owner",
      ptyId: "pty-new",
      startedAt: "2026-03-17T00:30:00.000Z",
      ownerPid: 22_222,
    });

    expect(reattached).toEqual(expect.objectContaining({
      id: "session-reattach-owner",
      ptyId: "pty-new",
      ownerPid: 22_222,
      status: "running",
      endedAt: null,
    }));

    activeDisposers.push(async () => db.close());
  });

  it("mirrors Claude SDK session pointers by lane and owning chat", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "chat-1",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Claude chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/chat-1.log",
      toolType: "claude-chat",
    });

    const created = service.upsertClaudeSessionPointer({
      sessionId: "sdk-1",
      laneId: "lane-1",
      chatSessionId: "chat-1",
      title: "Claude chat",
      tags: ["review", "review", "ade-31"],
      createdAt: "2026-03-17T00:11:00.000Z",
      updatedAt: "2026-03-17T00:12:00.000Z",
    });

    expect(created).toEqual(expect.objectContaining({
      sessionId: "sdk-1",
      laneId: "lane-1",
      laneName: "Lane 1",
      chatSessionId: "chat-1",
      title: "Claude chat",
      tags: ["review", "ade-31"],
      createdAt: "2026-03-17T00:11:00.000Z",
      updatedAt: "2026-03-17T00:12:00.000Z",
    }));
    expect(service.getClaudeSessionPointerByChatSessionId("chat-1")?.sessionId).toBe("sdk-1");
    expect(service.listClaudeSessionPointers({ laneId: "lane-1" }).map((row) => row.sessionId)).toEqual(["sdk-1"]);

    const updated = service.updateClaudeSessionPointerMeta({
      sessionId: "sdk-1",
      title: "Renamed Claude chat",
      tags: ["done"],
      updatedAt: "2026-03-17T00:13:00.000Z",
    });

    expect(updated).toEqual(expect.objectContaining({
      title: "Renamed Claude chat",
      tags: ["done"],
      updatedAt: "2026-03-17T00:13:00.000Z",
    }));

    activeDisposers.push(async () => db.close());
  });

  it("returns every Claude session pointer a caller asks for past the old 500 clamp", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    // External-session import marks already-imported Claude transcripts from
    // this list; a silent clamp made older imports look un-imported.
    for (let index = 0; index < 620; index += 1) {
      service.upsertClaudeSessionPointer({
        sessionId: `sdk-${String(index).padStart(4, "0")}`,
        laneId: "lane-1",
        chatSessionId: null,
        updatedAt: `2026-03-17T00:00:00.${String(index).padStart(3, "0")}Z`,
      });
    }

    expect(service.listClaudeSessionPointers({ limit: 5000 })).toHaveLength(620);
    expect(service.listClaudeSessionPointers({ limit: 10 })).toHaveLength(10);
    expect(service.listClaudeSessionPointers()).toHaveLength(200);

    activeDisposers.push(async () => db.close());
  });

  it("keeps a chat bound to only one Claude SDK session pointer", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "chat-reused",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Claude chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/chat-reused.log",
      toolType: "claude-chat",
    });

    service.upsertClaudeSessionPointer({
      sessionId: "sdk-old",
      laneId: "lane-1",
      chatSessionId: "chat-reused",
      updatedAt: "2026-03-17T00:11:00.000Z",
    });
    service.upsertClaudeSessionPointer({
      sessionId: "sdk-new",
      laneId: "lane-1",
      chatSessionId: "chat-reused",
      updatedAt: "2026-03-17T00:12:00.000Z",
    });

    expect(service.getClaudeSessionPointerByChatSessionId("chat-reused")?.sessionId).toBe("sdk-new");
    expect(service.getClaudeSessionPointer("sdk-old")?.chatSessionId).toBeNull();

    activeDisposers.push(async () => db.close());
  });

  it("touchSessionActivity refreshes only the activity timestamp", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    service.create({
      sessionId: "session-touch",
      laneId: "lane-1",
      ptyId: "pty-touch",
      tracked: true,
      title: "Spinner shell",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: path.join(projectRoot, "session-touch.log"),
      toolType: "shell",
    });
    // No output yet → no recorded activity.
    expect(service.get("session-touch")?.lastActivityAt ?? null).toBeNull();

    service.touchSessionActivity("session-touch", "2026-03-18T08:00:00.000Z");

    const touched = service.get("session-touch");
    // Activity timestamp advances even though the preview text never changed —
    // this is what keeps steady-output sessions from being flagged idle.
    expect(touched?.lastActivityAt).toBe("2026-03-18T08:00:00.000Z");
    expect(touched?.lastOutputPreview).toBeNull();

    activeDisposers.push(async () => db.close());
  });

  it("activity writes undo a stale detach left by a liveness sweep", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });

    const create = (sessionId: string) => {
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: `pty-${sessionId}`,
        tracked: true,
        title: "Live chat",
        startedAt: "2026-03-17T00:10:00.000Z",
        transcriptPath: path.join(projectRoot, `${sessionId}.log`),
        toolType: "claude",
      });
      // What a boot / owner-liveness reconcile leaves behind when it cannot see
      // the owner of a session that is in fact still streaming.
      db.run(
        "update terminal_sessions set status = 'detached', ended_at = ? where id = ?",
        ["2026-03-17T00:20:00.000Z", sessionId],
      );
      expect(service.get(sessionId)?.status).toBe("detached");
    };

    create("session-undetach-preview");
    service.setLastOutputPreview("session-undetach-preview", "still working");
    expect(service.get("session-undetach-preview")).toEqual(expect.objectContaining({
      status: "running",
      endedAt: null,
      lastOutputPreview: "still working",
    }));

    create("session-undetach-touch");
    service.touchSessionActivity("session-undetach-touch", "2026-03-17T00:21:00.000Z");
    expect(service.get("session-undetach-touch")).toEqual(expect.objectContaining({
      status: "running",
      endedAt: null,
      lastActivityAt: "2026-03-17T00:21:00.000Z",
    }));

    // A genuinely ended session is not resurrected: only `detached` is repaired.
    service.create({
      sessionId: "session-really-ended",
      laneId: "lane-1",
      ptyId: "pty-really-ended",
      tracked: true,
      title: "Ended chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: path.join(projectRoot, "session-really-ended.log"),
      toolType: "claude",
    });
    service.end({
      sessionId: "session-really-ended",
      endedAt: "2026-03-17T00:15:00.000Z",
      exitCode: 0,
      status: "completed",
    });
    const endedStatus = service.get("session-really-ended")?.status ?? null;
    service.touchSessionActivity("session-really-ended", "2026-03-17T00:22:00.000Z");
    expect(service.get("session-really-ended")?.status).toBe(endedStatus);

    activeDisposers.push(async () => db.close());
  });

  it("reopen repairs any non-running row exactly once", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-reopen-");
    const dbPath = path.join(projectRoot, ".ade", "ade.db");
    const db = await openFreshKvDb(dbPath, createLogger() as any);
    insertProjectGraph(db);
    const service = createSessionService({ db });
    const events: string[] = [];
    service.onChanged((event) => events.push(`${event.reason}:${event.sessionId}`));

    service.create({
      sessionId: "session-reopen-turn",
      laneId: "lane-1",
      ptyId: "pty-reopen-turn",
      tracked: true,
      title: "Live chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: path.join(projectRoot, "session-reopen-turn.log"),
      toolType: "claude",
    });
    // Wider than the activity repair: a turn repairs `ended` too, not just the
    // stale `detached` an owner-liveness sweep leaves behind.
    service.end({
      sessionId: "session-reopen-turn",
      endedAt: "2026-03-17T00:15:00.000Z",
      exitCode: 0,
      status: "completed",
    });
    events.length = 0;

    service.reopen("session-reopen-turn");
    expect(service.get("session-reopen-turn")).toEqual(expect.objectContaining({
      status: "running",
      endedAt: null,
    }));
    expect(events).toEqual(["meta-updated:session-reopen-turn"]);

    // Idempotent: a second call over a running row changes nothing and must not
    // emit again, so callers can invoke it unconditionally.
    service.reopen("session-reopen-turn");
    expect(events).toEqual(["meta-updated:session-reopen-turn"]);

    activeDisposers.push(async () => db.close());
  });

  it("settles idempotently, records an outcome, clears attention, and unsets", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-settle-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-settle",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Settle me",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-settle.log",
      toolType: "codex-chat",
    });

    service.requestAttention("session-settle", "Need a decision");
    expect(service.get("session-settle")).toEqual(expect.objectContaining({
      attentionMessage: "Need a decision",
      attentionSource: "agent_explicit",
    }));
    await service.settleSession("session-settle", {
      outcome: "  Shipped the fix  ",
      settledAt: "2026-03-17T01:00:00.000Z",
    });
    await service.settleSession("session-settle", {
      outcome: "   ",
      settledAt: "2026-03-17T02:00:00.000Z",
    });

    expect(service.get("session-settle")).toEqual(expect.objectContaining({
      settledAt: "2026-03-17T01:00:00.000Z",
      statusNote: "Shipped the fix",
      settleSource: "user",
      attentionRequestedAt: null,
      attentionMessage: null,
      attentionSource: null,
    }));

    service.unsettleSession("session-settle");
    expect(service.get("session-settle")?.settledAt).toBeNull();
    expect(service.get("session-settle")?.settleSource).toBeNull();
  });

  it("bulk settles only rows that were not already settled", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-settle-many-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    for (const sessionId of ["session-settled", "session-new", "session-other"]) {
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: sessionId,
        startedAt: "2026-03-17T00:10:00.000Z",
        transcriptPath: `/tmp/${sessionId}.log`,
        toolType: "shell",
      });
    }
    await service.settleSession("session-settled", { settledAt: "2026-03-17T01:00:00.000Z" });

    expect(await service.settleSessions([
      "session-settled",
      "session-new",
      "session-new",
      "missing-session",
    ])).toEqual(["session-new"]);
    expect(service.get("session-settled")?.settledAt).toBe("2026-03-17T01:00:00.000Z");
    expect(service.get("session-new")?.settledAt).not.toBeNull();
    expect(service.get("session-other")?.settledAt).toBeNull();

    expect((await service.settleSessionsReportingAborts(
      ["session-settled", "session-other"],
      { outcome: "PR #841 merged", settledAt: "2026-03-17T03:00:00.000Z", source: "pr_merge" },
    )).settled).toEqual(["session-other"]);
    expect(service.get("session-settled")).toEqual(expect.objectContaining({
      settledAt: "2026-03-17T01:00:00.000Z",
      statusNote: null,
    }));
    expect(service.get("session-other")).toEqual(expect.objectContaining({
      settledAt: "2026-03-17T03:00:00.000Z",
      settleSource: "pr_merge",
      statusNote: "PR #841 merged",
    }));
  });

  it("reports a settled chat one time, and not a shell, a subagent that follows its parent, or a second settle", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-chat-settled-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const reported: Array<{ sessionId: string; laneId: string; provider: string | null }> = [];
    const service = createSessionService({
      db,
      listSubagentLinks: async (parentIds) =>
        parentIds.includes("chat") ? [{ sessionId: "subagent", parentSessionId: "chat" }] : [],
      onChatSettled: (chat) => {
        reported.push(chat);
        // A listener that fails must not undo or fail the settle.
        throw new Error("listener failed");
      },
    });
    const toolTypes = { chat: "claude-chat", subagent: "claude-chat", "cursor-chat": "cursor", shell: "shell", "shell-turned-legacy": "shell" } as const;
    for (const [sessionId, toolType] of Object.entries(toolTypes)) {
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: sessionId,
        startedAt: "2026-03-17T00:10:00.000Z",
        transcriptPath: `/tmp/${sessionId}.log`,
        toolType,
      });
    }

    // An old chat row: tool type "other", provider named only by its resume command.
    db.run(
      "update terminal_sessions set tool_type = 'other', resume_command = 'chat:claude:legacy-1' where id = 'shell-turned-legacy'",
    );
    expect(await service.settleSessions(["chat", "cursor-chat", "shell"])).toEqual(["chat", "cursor-chat", "shell", "subagent"]);
    expect(reported).toEqual([
      { sessionId: "chat", laneId: "lane-1", provider: "claude" },
      { sessionId: "cursor-chat", laneId: "lane-1", provider: "cursor" },
    ]);
    expect(await service.settleSessions(["shell-turned-legacy"])).toEqual(["shell-turned-legacy"]);
    expect(reported.at(-1)).toEqual({ sessionId: "shell-turned-legacy", laneId: "lane-1", provider: "claude" });

    // Already settled: nothing new landed, so nothing is reported again.
    expect(await service.settleSessions(["chat"])).toEqual([]);
    expect(reported).toHaveLength(3);
  });

  it("settles a parent's subagents with it, reaches them through an already-settled parent, and brings them back on unsettle", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-subagent-cascade-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    // The lineage the chat service reports: parent → its subagents.
    const children = new Map<string, string[]>([["parent", ["sub-a", "sub-early"]]]);
    const service = createSessionService({
      db,
      listSubagentLinks: async (parentIds) => parentIds.flatMap((parentSessionId) =>
        (children.get(parentSessionId) ?? []).map((sessionId) => ({ sessionId, parentSessionId }))),
    });
    for (const sessionId of ["parent", "sub-a", "sub-early", "sub-late", "unrelated"]) {
      service.create({
        sessionId,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: sessionId,
        startedAt: "2026-03-17T00:10:00.000Z",
        transcriptPath: `/tmp/${sessionId}.log`,
        toolType: "shell",
      });
    }
    // The user filed this subagent away on its own, before its parent.
    await service.settleSession("sub-early", { settledAt: "2026-03-17T00:30:00.000Z" });

    expect(await service.settleSessions(["parent"])).toEqual(["parent", "sub-a"]);
    expect(service.get("sub-a")?.settledAt).not.toBeNull();
    expect(service.get("sub-early")?.settledAt).toBe("2026-03-17T00:30:00.000Z");
    expect(service.get("unrelated")?.settledAt).toBeNull();

    // A subagent that appears (or refused) after the parent settled is reached
    // when the parent is settled again, without re-reporting the parent.
    children.set("parent", ["sub-a", "sub-early", "sub-late"]);
    expect(await service.settleSessions(["parent"])).toEqual(["sub-late"]);
    expect(service.get("sub-late")?.settledAt).not.toBeNull();

    // Unsettling the parent brings back what was settled with it or later; the
    // one settled on its own before the parent stays filed.
    const subagentsBack = new Promise<void>((resolve) => {
      const stop = service.onChanged(() => {
        if (service.get("sub-a")?.settledAt == null && service.get("sub-late")?.settledAt == null) {
          stop();
          resolve();
        }
      });
    });
    expect(service.unsettleSession("parent")).toBe(true);
    await subagentsBack;
    expect(service.get("parent")?.settledAt).toBeNull();
    expect(service.get("sub-early")?.settledAt).toBe("2026-03-17T00:30:00.000Z");
  });

  it("normalizes status and attention text and clears turn-start markers separately from agent activity", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-markers-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-markers",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Marker session",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-markers.log",
      toolType: "claude-chat",
    });

    service.setStatusNote("session-markers", `  ${"n".repeat(210)}  `);
    expect(service.get("session-markers")?.statusNote).toBe(`${"n".repeat(71)}…`);
    expect(db.get<{ statusNote: string }>(
      "select status_note as statusNote from terminal_sessions where id = ?",
      ["session-markers"],
    )?.statusNote).toBe(`${"n".repeat(71)}…`);
    // Nine words survive: six words is the guideline agents are given, but the
    // only enforced bound is the 72-character display budget.
    service.setStatusNote(
      "session-markers",
      "  CI is green and waiting for Codex review now  ",
    );
    expect(service.get("session-markers")?.statusNote)
      .toBe("CI is green and waiting for Codex review now");
    expect(db.get<{ statusNote: string }>(
      "select status_note as statusNote from terminal_sessions where id = ?",
      ["session-markers"],
    )?.statusNote).toBe("CI is green and waiting for Codex review now");
    service.setStatusNote("session-markers", "界".repeat(100));
    expect(service.get("session-markers")?.statusNote).toBe(`${"界".repeat(71)}…`);
    service.setStatusNote("session-markers", "   ");
    expect(service.get("session-markers")?.statusNote).toBeNull();

    const changedEvents: string[] = [];
    service.onChanged((event) => changedEvents.push(`${event.reason}:${event.sessionId}`));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-17T00:30:00.000Z"));
    expect(service.setSessionActivity("session-markers", "testing")).toBe(true);
    const activityReport = service.get("session-markers")?.activityStatus;
    const activityChangedAt = service.get("session-markers")?.activityStatusChangedAt;
    expect(activityReport).toMatchObject({ value: "testing", source: "agent" });
    expect(Date.parse(activityReport?.updatedAt ?? "")).not.toBeNaN();
    expect(activityChangedAt).toBe(activityReport?.updatedAt);
    expect(db.get<{ activityStatusJson: string; activityStatusChangedAt: string }>(
      "select activity_status_json as activityStatusJson, activity_status_changed_at as activityStatusChangedAt from terminal_sessions where id = ?",
      ["session-markers"],
    )).toEqual({
      activityStatusJson: JSON.stringify(activityReport),
      activityStatusChangedAt: activityReport?.updatedAt,
    });
    expect(changedEvents).toEqual(["meta-updated:session-markers"]);
    expect(service.setDetectedSessionActivity(
      "session-markers",
      "reviewing",
      "2026-03-17T00:29:00.000Z",
    )).toBe(true);
    const detectedReport = service.get("session-markers")?.activityStatus;
    expect(detectedReport).toMatchObject({ value: "reviewing", source: "detected" });
    expect(changedEvents).toEqual([
      "meta-updated:session-markers",
      "meta-updated:session-markers",
    ]);

    vi.setSystemTime(new Date("2026-03-17T00:30:01.000Z"));
    expect(service.setDetectedSessionActivity("session-markers", "reviewing", null)).toBe(true);
    expect(service.setDetectedSessionActivity("session-markers", "shipping", null, { onlyIfEmpty: true })).toBe(true);
    expect(service.get("session-markers")?.activityStatus).toEqual(detectedReport);
    expect(changedEvents).toHaveLength(2);

    expect(() => service.setSessionActivity("session-markers", "inventing"))
      .toThrow(/supported activity value or null/i);

    await service.settleSession("session-markers", {
      settledAt: "2026-03-17T01:00:00.000Z",
      outcome: "Completed fixes and waiting for release review now",
    });
    expect(db.get<{ statusNote: string }>(
      "select status_note as statusNote from terminal_sessions where id = ?",
      ["session-markers"],
    )?.statusNote).toBe("Completed fixes and waiting for release review now");
    service.requestAttention("session-markers", `  ${"a".repeat(510)}  `);
    expect(service.get("session-markers")).toEqual(expect.objectContaining({
      settledAt: null,
      attentionMessage: "a".repeat(500),
    }));

    db.run(
      `
        update terminal_sessions
        set settled_at = ?,
            attention_requested_at = ?,
            attention_message = ?,
            last_turn_failed_at = ?
        where id = ?
      `,
      [
        "2026-03-17T01:00:00.000Z",
        "2026-03-17T01:01:00.000Z",
        "Need help",
        "2026-03-17T01:02:00.000Z",
        "session-markers",
      ],
    );
    service.clearTurnStartMarkers("session-markers");
    expect(service.get("session-markers")).toEqual(expect.objectContaining({
      settledAt: null,
      attentionRequestedAt: null,
      attentionMessage: null,
      lastTurnFailedAt: null,
      activityStatus: expect.objectContaining({ value: "reviewing", source: "detected" }),
    }));
    const eventCountBeforeActivityClear = changedEvents.length;
    vi.setSystemTime(new Date("2026-03-17T00:30:02.000Z"));
    service.clearSessionActivity("session-markers");
    expect(service.get("session-markers")?.activityStatus).toBeNull();
    const clearChangedAt = service.get("session-markers")?.activityStatusChangedAt;
    expect(Date.parse(clearChangedAt ?? "")).toBeGreaterThan(Date.parse(activityChangedAt ?? ""));
    expect(db.get<{ activityStatusJson: string | null; activityStatusChangedAt: string }>(
      "select activity_status_json as activityStatusJson, activity_status_changed_at as activityStatusChangedAt from terminal_sessions where id = ?",
      ["session-markers"],
    )).toEqual({ activityStatusJson: null, activityStatusChangedAt: clearChangedAt });
    expect(changedEvents).toHaveLength(eventCountBeforeActivityClear + 1);
    expect(changedEvents.at(-1)).toBe("meta-updated:session-markers");
    vi.useRealTimers();
  });

  it("keeps chat activity on the chat row and attached CLI activity on its terminal row", async () => {
    const projectRoot = makeProjectRoot("ade-session-activity-projection-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "chat-owner",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Chat owner",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/chat-owner.log",
      toolType: "codex-chat",
      chatSessionId: "chat-owner",
    });
    service.create({
      sessionId: "attached-terminal",
      laneId: "lane-1",
      ptyId: "pty-attached",
      tracked: true,
      title: "Attached terminal",
      startedAt: "2026-03-17T00:11:00.000Z",
      transcriptPath: "/tmp/attached-terminal.log",
      toolType: "codex",
      chatSessionId: "chat-owner",
    });

    expect(service.setSessionActivity("chat-owner", "planning")).toBe(true);
    expect(service.setSessionActivity("attached-terminal", "testing")).toBe(true);
    expect(service.get("chat-owner")?.activityStatus?.value).toBe("planning");
    expect(service.get("attached-terminal")?.activityStatus?.value).toBe("testing");
    expect(service.getByChatSessionId("chat-owner")?.id).toBe("chat-owner");
    expect(service.getByChatSessionId("chat-owner")?.activityStatus?.value).toBe("planning");

    service.clearSessionActivity("attached-terminal");
    expect(service.get("attached-terminal")?.activityStatus).toBeNull();
    expect(service.get("chat-owner")?.activityStatus?.value).toBe("planning");
  });

  it("lets PTY callers preserve agent settlement while ordinary output clears it", async () => {
    const projectRoot = makeProjectRoot("ade-session-service-output-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-output",
      laneId: "lane-1",
      ptyId: "pty-output",
      tracked: true,
      title: "Output session",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-output.log",
      toolType: "codex",
    });

    // Chat preview writes (no clearSettled) must PRESERVE a declared settle —
    // an agent's own final assistant text would otherwise undo its
    // `ade chat settle`. Only PTY-layer activity un-settles.
    await service.settleSession("session-output", { settledAt: "2026-03-17T00:30:00.000Z" });
    service.setLastOutputPreview("session-output", "final assistant text");
    expect(service.get("session-output")?.settledAt).toBe("2026-03-17T00:30:00.000Z");

    service.setLastOutputPreview("session-output", "working", { clearSettled: true });
    expect(service.get("session-output")?.settledAt).toBeNull();

    await service.settleSession("session-output", { settledAt: "2026-03-17T02:00:00.000Z" });
    service.touchSessionActivity("session-output", "2026-03-17T02:01:00.000Z");
    expect(service.get("session-output")?.settledAt).toBeNull();

    // A tracked agent CLI may emit its settle command and final answer through
    // the same PTY after declaring completion. That output refreshes activity
    // without reopening the thread; the next user turn clears it explicitly.
    await service.settleSession("session-output", { settledAt: "2026-03-17T02:30:00.000Z" });
    service.touchSessionActivity(
      "session-output",
      "2026-03-17T02:31:00.000Z",
      { clearSettled: false },
    );
    expect(service.get("session-output")?.settledAt).toBe("2026-03-17T02:30:00.000Z");

    // A turn failure un-settles: the declared outcome is in doubt, and keeping
    // the markers mutually exclusive lets every surface agree on precedence.
    await service.settleSession("session-output", { settledAt: "2026-03-17T03:00:00.000Z" });
    service.markLastTurnFailed("session-output", "2026-03-17T03:05:00.000Z");
    expect(service.get("session-output")?.settledAt).toBeNull();
    expect(service.get("session-output")?.lastTurnFailedAt).toBe("2026-03-17T03:05:00.000Z");
  });
});

describe("sessionService attention ownership", () => {
  it("clears inferred attention only when its source and timestamp predate turn start", async () => {
    const projectRoot = makeProjectRoot("ade-session-attention-owner-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-attention-owner",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Chat",
      startedAt: "2026-03-17T00:10:00.000Z",
      transcriptPath: "/tmp/session-attention-owner.log",
      toolType: "claude-chat",
    });
    const sessionId = "session-attention-owner";
    const startedAt = "2026-10-14T12:00:00.000Z";

    db.run(
      "update terminal_sessions set attention_requested_at = ?, attention_source = ? where id = ?",
      ["2026-10-14T11:59:00.000Z", "agent_explicit", sessionId],
    );
    service.clearAttentionRequest(sessionId, "turn_end_question", startedAt);
    expect(service.get(sessionId)?.attentionSource).toBe("agent_explicit");

    db.run(
      "update terminal_sessions set attention_requested_at = ?, attention_source = ? where id = ?",
      ["2026-10-14T11:59:00.000Z", "provider_structured", sessionId],
    );
    service.clearAttentionRequest(sessionId, "turn_end_question", startedAt);
    expect(service.get(sessionId)?.attentionSource).toBe("provider_structured");

    db.run(
      "update terminal_sessions set attention_requested_at = ?, attention_source = ? where id = ?",
      ["2026-10-14T12:01:00.000Z", "turn_end_question", sessionId],
    );
    service.clearAttentionRequest(sessionId, "turn_end_question", startedAt);
    expect(service.get(sessionId)?.attentionRequestedAt).toBe("2026-10-14T12:01:00.000Z");

    db.run(
      "update terminal_sessions set attention_requested_at = ?, attention_source = ? where id = ?",
      ["2026-10-14T11:59:00.000Z", "turn_end_question", sessionId],
    );
    service.clearAttentionRequest(sessionId, "turn_end_question", startedAt);
    expect(service.get(sessionId)?.attentionRequestedAt).toBeNull();
  });
});

describe("sessionService snooze overlay", () => {
  async function makeService(prefix: string) {
    const projectRoot = makeProjectRoot(prefix);
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-snooze",
      laneId: "lane-1",
      ptyId: "pty-snooze",
      tracked: true,
      title: "Snoozed session",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-snooze.log",
      toolType: "claude-chat",
    });
    return { db, service };
  }

  it("persists snoozedUntil/snoozedAt and clears a stale woke marker", async () => {
    const { service } = await makeService("ade-session-service-snooze-");

    expect(service.snoozeSession("session-snooze", "2026-03-17T04:00:00.000Z", {
      snoozedAt: "2026-03-17T01:00:00.000Z",
    })).toBe(true);
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      snoozedUntil: "2026-03-17T04:00:00.000Z",
      snoozedAt: "2026-03-17T01:00:00.000Z",
      wokeAt: null,
      wokeReason: null,
    }));

    // Snooze is an overlay: it must not touch a single lifecycle column.
    expect(service.get("session-snooze")?.settledAt).toBeNull();
    expect(service.get("session-snooze")?.status).toBe("running");

    expect(service.wakeSession("session-snooze")).toBe(true);
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      snoozedUntil: null,
      snoozedAt: null,
      wokeReason: "manual",
    }));
    expect(service.get("session-snooze")?.wokeAt).toBeTruthy();

    // A second wake is a no-op — there is nothing left asleep.
    expect(service.wakeSession("session-snooze")).toBe(false);

    // Re-snoozing clears the previous woke marker so the UI does not show a
    // stale "woke because…" chip on a row that is asleep again.
    service.snoozeSession("session-snooze", "2026-03-17T05:00:00.000Z");
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      wokeAt: null,
      wokeReason: null,
    }));

    expect(service.clearWokeMarker("session-snooze")).toBe(true);
    expect(service.snoozeSession("session-snooze", "not-a-date")).toBe(false);
    expect(service.snoozeSession("missing-session", "2026-03-17T05:00:00.000Z")).toBe(false);
  });

  it("does NOT early-wake on the error the snooze was taken on top of", async () => {
    const { service } = await makeService("ade-session-service-snooze-error-");

    // The load-bearing case: snooze AFTER a failure, then let the same (or an
    // older) failure timestamp be re-stamped. Without the newer-than
    // comparison the row re-wakes instantly and snooze does nothing.
    service.markLastTurnFailed("session-snooze", "2026-03-17T01:00:00.000Z");
    service.snoozeSession("session-snooze", "2026-03-17T06:00:00.000Z", {
      snoozedAt: "2026-03-17T02:00:00.000Z",
    });

    service.markLastTurnFailed("session-snooze", "2026-03-17T01:30:00.000Z");
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      snoozedUntil: "2026-03-17T06:00:00.000Z",
      wokeReason: null,
    }));

    // Exactly at snoozed_at is still the error being snoozed.
    service.markLastTurnFailed("session-snooze", "2026-03-17T02:00:00.000Z");
    expect(service.get("session-snooze")?.snoozedUntil).toBe("2026-03-17T06:00:00.000Z");

    // Strictly newer wakes it, and records why.
    service.markLastTurnFailed("session-snooze", "2026-03-17T02:00:00.001Z");
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      snoozedUntil: null,
      snoozedAt: null,
      wokeReason: "error",
    }));
  });

  it("early-wakes on a pending input request and on turn completion", async () => {
    const { service } = await makeService("ade-session-service-snooze-handraise-");

    service.snoozeSession("session-snooze", "2026-03-17T06:00:00.000Z", {
      snoozedAt: "2026-03-17T02:00:00.000Z",
    });
    service.requestAttention("session-snooze", "Approve this?");
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      snoozedUntil: null,
      wokeReason: "needs_you",
    }));

    service.snoozeSession("session-snooze", "2026-03-17T07:00:00.000Z", {
      snoozedAt: "2026-03-17T03:00:00.000Z",
    });
    // `clearLastTurnFailed` is the "a running turn completed" write site.
    service.clearLastTurnFailed("session-snooze");
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      snoozedUntil: null,
      wokeReason: "turn_complete",
    }));

    // An un-snoozed row never records a wake reason from a hand-raise.
    service.clearWokeMarker("session-snooze");
    service.clearLastTurnFailed("session-snooze");
    expect(service.get("session-snooze")?.wokeReason).toBeNull();
    expect(service.wakeSessionIfSnoozed("session-snooze", "turn_complete")).toBeNull();

    // A turn START clears the failure marker without waking the row: starting
    // work is not the completion a snoozed row is waiting for.
    service.snoozeSession("session-snooze", "2026-03-17T08:00:00.000Z", {
      snoozedAt: "2026-03-17T04:00:00.000Z",
    });
    service.markLastTurnFailed("session-snooze", "2026-03-17T03:30:00.000Z");
    service.clearLastTurnFailed("session-snooze", { wakeSnoozed: false });
    expect(service.get("session-snooze")).toEqual(expect.objectContaining({
      lastTurnFailedAt: null,
      snoozedUntil: "2026-03-17T08:00:00.000Z",
      wokeReason: null,
    }));
  });

  it("supports the bulk snooze/wake variants", async () => {
    const { service } = await makeService("ade-session-service-snooze-bulk-");
    service.create({
      sessionId: "session-snooze-2",
      laneId: "lane-1",
      ptyId: "pty-snooze-2",
      tracked: true,
      title: "Second session",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-snooze-2.log",
      toolType: "codex",
    });

    expect(service.snoozeSessions(
      ["session-snooze", " session-snooze-2 ", "session-snooze", "missing"],
      "2026-03-17T08:00:00.000Z",
    )).toEqual(["session-snooze", "session-snooze-2"]);
    expect(service.get("session-snooze-2")?.snoozedUntil).toBe("2026-03-17T08:00:00.000Z");

    expect(service.wakeSessions(["session-snooze", "session-snooze-2", "missing"]))
      .toEqual(["session-snooze", "session-snooze-2"]);
    expect(service.get("session-snooze")?.snoozedUntil).toBeNull();
    expect(service.get("session-snooze-2")?.wokeReason).toBe("manual");

    expect(service.snoozeSessions([], "2026-03-17T08:00:00.000Z")).toEqual([]);
    expect(service.snoozeSessions(["session-snooze"], "nope")).toEqual([]);
  });

  // Regression: the hand-raise contract ("a snoozed session comes back when it
  // errors") was wired ONLY through chat paths — `markLastTurnFailed`. A tracked
  // CLI session that DIED stayed hidden, with no persisted woke marker, until
  // its deadline, which "Until I'm asked" puts ~100 years out.
  it("early-wakes a snoozed CLI session that ends with a non-zero exit code", async () => {
    const { service } = await makeService("ade-session-service-snooze-exit-");
    service.create({
      sessionId: "session-cli",
      laneId: "lane-1",
      ptyId: "pty-cli",
      tracked: true,
      title: "Tracked CLI",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-cli.log",
      toolType: "claude",
    });

    service.snoozeSession("session-cli", "2026-03-17T06:00:00.000Z", {
      snoozedAt: "2026-03-17T02:00:00.000Z",
    });
    // Other machines' lists hear of an end only through this event: once, wake included.
    const events: string[] = [];
    service.onChanged((event) => events.push(`${event.reason}:${event.sessionId}`));
    service.end({
      sessionId: "session-cli",
      endedAt: "2026-03-17T03:00:00.000Z",
      exitCode: 1,
      status: "failed",
    });
    expect(events).toEqual(["meta-updated:session-cli"]);

    expect(service.get("session-cli")).toEqual(expect.objectContaining({
      snoozedUntil: null,
      snoozedAt: null,
      wokeReason: "error",
      exitCode: 1,
    }));
    expect(service.get("session-cli")?.wokeAt).toBeTruthy();
  });

  it("does NOT wake a snoozed session on a clean exit 0", async () => {
    const { service } = await makeService("ade-session-service-snooze-exit-zero-");
    service.create({
      sessionId: "session-cli-clean",
      laneId: "lane-1",
      ptyId: "pty-cli-clean",
      tracked: true,
      title: "Tracked CLI",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-cli-clean.log",
      toolType: "claude",
    });

    service.snoozeSession("session-cli-clean", "2026-03-17T06:00:00.000Z", {
      snoozedAt: "2026-03-17T02:00:00.000Z",
    });
    const events: string[] = [];
    service.onChanged((event) => events.push(`${event.reason}:${event.sessionId}`));
    service.end({
      sessionId: "session-cli-clean",
      endedAt: "2026-03-17T03:00:00.000Z",
      exitCode: 0,
      status: "completed",
    });
    // A clean end is a change of the row too; an end of no row is none.
    service.end({ sessionId: "session-never-created", endedAt: "2026-03-17T03:00:00.000Z", exitCode: 0, status: "completed" });
    expect(events).toEqual(["meta-updated:session-cli-clean"]);

    expect(service.get("session-cli-clean")).toEqual(expect.objectContaining({
      snoozedUntil: "2026-03-17T06:00:00.000Z",
      snoozedAt: "2026-03-17T02:00:00.000Z",
      wokeAt: null,
      wokeReason: null,
    }));

    // A user/system stop is not a hand-raise either.
    service.end({
      sessionId: "session-cli-clean",
      endedAt: "2026-03-17T03:30:00.000Z",
      exitCode: null,
      status: "disposed",
    });
    expect(service.get("session-cli-clean")?.snoozedUntil).toBe("2026-03-17T06:00:00.000Z");
  });

  it("keeps a session snoozed when it dies on the failure it was snoozed on top of", async () => {
    const { service } = await makeService("ade-session-service-snooze-exit-older-");
    service.create({
      sessionId: "session-cli-old",
      laneId: "lane-1",
      ptyId: "pty-cli-old",
      tracked: true,
      title: "Tracked CLI",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-cli-old.log",
      toolType: "claude",
    });

    service.snoozeSession("session-cli-old", "2026-03-17T06:00:00.000Z", {
      snoozedAt: "2026-03-17T02:00:00.000Z",
    });
    // An end stamped at/older than `snoozed_at` is the death being snoozed.
    service.end({
      sessionId: "session-cli-old",
      endedAt: "2026-03-17T02:00:00.000Z",
      exitCode: 137,
      status: "failed",
    });
    expect(service.get("session-cli-old")).toEqual(expect.objectContaining({
      snoozedUntil: "2026-03-17T06:00:00.000Z",
      wokeReason: null,
    }));
  });
});

describe("sessionService settle override", () => {
  async function makeService(prefix: string) {
    const projectRoot = makeProjectRoot(prefix);
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-override",
      laneId: "lane-1",
      ptyId: "pty-override",
      tracked: true,
      title: "Override session",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-override.log",
      toolType: "codex",
    });
    return { db, service };
  }

  it("round-trips the tri-state and rejects junk values", async () => {
    const { service } = await makeService("ade-session-service-override-");

    expect(service.get("session-override")?.settleOverride).toBeNull();
    expect(service.setSettleOverride("session-override", "active")).toBe(true);
    expect(service.get("session-override")?.settleOverride).toBe("active");
    expect(service.setSettleOverride("session-override", "settled")).toBe(true);
    expect(service.get("session-override")?.settleOverride).toBe("settled");
    expect(service.setSettleOverride("session-override", null)).toBe(true);
    expect(service.get("session-override")?.settleOverride).toBeNull();
    expect(service.setSettleOverride("missing-session", "active")).toBe(false);

    // Unknown persisted values normalize away rather than leaking to the UI.
    service.setSettleOverride("session-override", "bogus" as never);
    expect(service.get("session-override")?.settleOverride).toBeNull();
  });

  it("clears the override on real activity, exactly like settled_at", async () => {
    const { service } = await makeService("ade-session-service-override-activity-");

    service.setSettleOverride("session-override", "active");
    service.setLastOutputPreview("session-override", "final answer");
    // Preview writes that preserve settle must preserve the override too.
    expect(service.get("session-override")?.settleOverride).toBe("active");

    service.setLastOutputPreview("session-override", "working", { clearSettled: true });
    expect(service.get("session-override")?.settleOverride).toBeNull();

    service.setSettleOverride("session-override", "settled");
    service.touchSessionActivity("session-override", "2026-03-17T01:00:00.000Z", { clearSettled: false });
    expect(service.get("session-override")?.settleOverride).toBe("settled");
    service.touchSessionActivity("session-override", "2026-03-17T01:01:00.000Z");
    expect(service.get("session-override")?.settleOverride).toBeNull();

    service.setSettleOverride("session-override", "active");
    service.clearTurnStartMarkers("session-override");
    expect(service.get("session-override")?.settleOverride).toBeNull();

    service.setSettleOverride("session-override", "settled");
    service.markLastTurnFailed("session-override", "2026-03-17T02:00:00.000Z");
    expect(service.get("session-override")?.settleOverride).toBeNull();

    service.setSettleOverride("session-override", "settled");
    service.requestAttention("session-override", "Approve?");
    expect(service.get("session-override")?.settleOverride).toBeNull();
  });

  it("keeps settle and the keep-active pin from contradicting each other", async () => {
    const { service } = await makeService("ade-session-service-override-settle-");

    // An explicit settle drops a stale keep-active pin.
    service.setSettleOverride("session-override", "active");
    await service.settleSession("session-override", { settledAt: "2026-03-17T03:00:00.000Z" });
    expect(service.get("session-override")).toEqual(expect.objectContaining({
      settledAt: "2026-03-17T03:00:00.000Z",
      settleOverride: null,
    }));

    // Unsettle drops a 'settled' override…
    service.setSettleOverride("session-override", "settled");
    service.unsettleSession("session-override");
    expect(service.get("session-override")).toEqual(expect.objectContaining({
      settledAt: null,
      settleOverride: null,
    }));

    // …but must not undo an explicit keep-active decision.
    service.setSettleOverride("session-override", "active");
    service.unsettleSession("session-override");
    expect(service.get("session-override")?.settleOverride).toBe("active");
  });

  it("preserves the declaration source while an active override temporarily hides settle", async () => {
    const { service } = await makeService("ade-session-service-override-source-");

    await service.settleSession("session-override", {
      settledAt: "2026-03-17T03:00:00.000Z",
      source: "agent_explicit",
    });
    service.setSettleOverride("session-override", "active");
    expect(service.get("session-override")?.settleSource).toBe("agent_explicit");

    service.setSettleOverride("session-override", null);
    expect(service.get("session-override")).toEqual(expect.objectContaining({
      settledAt: "2026-03-17T03:00:00.000Z",
      settleOverride: null,
      settleSource: "agent_explicit",
    }));
  });

  it("records the caller provenance for a settled override", async () => {
    const { service } = await makeService("ade-session-service-override-provenance-");

    service.setSettleOverride("session-override", "settled", "operator");

    expect(service.get("session-override")).toEqual(expect.objectContaining({
      settleOverride: "settled",
      settleSource: "operator",
    }));
  });

  it("supports the bulk override variant", async () => {
    const { service } = await makeService("ade-session-service-override-bulk-");
    service.create({
      sessionId: "session-override-2",
      laneId: "lane-1",
      ptyId: "pty-override-2",
      tracked: true,
      title: "Second override session",
      startedAt: "2026-03-17T00:00:00.000Z",
      transcriptPath: "/tmp/session-override-2.log",
      toolType: "codex",
    });

    expect(service.setSettleOverrides(["session-override", "session-override-2", "missing"], "active"))
      .toEqual(["session-override", "session-override-2"]);
    expect(service.get("session-override-2")?.settleOverride).toBe("active");
    await service.settleSession("session-override", { source: "pr_merge" });
    service.setSettleOverrides(["session-override"], "active");
    expect(service.get("session-override")?.settleSource).toBe("pr_merge");
    service.setSettleOverrides(["session-override", "session-override-2"], null);
    expect(service.get("session-override")?.settleOverride).toBeNull();
    expect(service.setSettleOverrides([], "active")).toEqual([]);
  });

  it("bulk settle clears the pin and bulk unsettle preserves it", async () => {
    const { service } = await makeService("ade-session-service-override-bulk-settle-");

    service.setSettleOverride("session-override", "active");
    expect(await service.settleSessions(["session-override"])).toEqual(["session-override"]);
    expect(service.get("session-override")?.settleOverride).toBeNull();

    service.setSettleOverride("session-override", "settled");
    service.unsettleSessions(["session-override"]);
    expect(service.get("session-override")?.settleOverride).toBeNull();

    service.setSettleOverride("session-override", "active");
    service.unsettleSessions(["session-override"]);
    expect(service.get("session-override")?.settleOverride).toBe("active");
  });

  it("bulk settle drops an active pin on an already-settled row without restamping it", async () => {
    const { service } = await makeService("ade-session-service-settled-then-pinned-");

    // Declared settle first, Keep-active pinned after: the row carries BOTH a
    // non-null settled_at and settle_override = 'active', and reads as NOT
    // settled because canonicalSessionState consults the override first.
    await service.settleSession("session-override", { settledAt: "2026-03-17T01:00:00.000Z" });
    service.setSettleOverride("session-override", "active");
    expect(service.get("session-override")?.settledAt).toBe("2026-03-17T01:00:00.000Z");

    // Bulk settle must behave like the single-row path: drop the stale pin,
    // report the row as changed, and preserve the original settle timestamp.
    expect(await service.settleSessions(["session-override"])).toEqual(["session-override"]);
    expect(service.get("session-override")?.settleOverride).toBeNull();
    expect(service.get("session-override")?.settledAt).toBe("2026-03-17T01:00:00.000Z");

    // Fully settled with no pin is still a no-op, so the return value keeps
    // meaning "rows this call actually changed".
    expect(await service.settleSessions(["session-override"])).toEqual([]);
  });
});


describe("sessionService attached shell archiving", () => {
  it("archives exactly the live shells a chat owns, and never a chat-kind row", async () => {
    const projectRoot = makeProjectRoot("ade-attached-shells-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as never);
    try {
      insertProjectGraph(db);
      const now = "2026-03-17T00:00:00.000Z";
      const insert = (id: string, toolType: string, chatSessionId: string | null, archivedAt: string | null) => {
        db.run(
          `insert into terminal_sessions(
             id, lane_id, title, started_at, transcript_path, status, tool_type, chat_session_id, archived_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, "lane-1", id, now, `/tmp/${id}.log`, "completed", toolType, chatSessionId, archivedAt],
        );
      };
      insert("chat-1", "codex-chat", null, null);
      insert("shell-live", "shell", "chat-1", null);
      insert("shell-archived", "shell", "chat-1", now);
      // A tracked CLI child attached to its parent: chat-kind tool type, so the
      // shell rule must leave it alone.
      insert("cli-child", "codex-chat", "chat-1", null);
      insert("other-chat-shell", "shell", "chat-2", null);

      const service = createSessionService({ db });
      expect(service.listAttachedShellIds("chat-1")).toEqual(["shell-live"]);
      expect(service.archiveAttachedShellsForChat("chat-1")).toEqual(["shell-live"]);
      const archived = (id: string) =>
        db.get<{ archivedAt: string | null }>("select archived_at as archivedAt from terminal_sessions where id = ?", [id])?.archivedAt ?? null;
      expect(archived("shell-live")).not.toBeNull();
      expect(archived("cli-child")).toBeNull();
      expect(archived("other-chat-shell")).toBeNull();
      // Idempotent: a second pass has nothing left to archive.
      expect(service.archiveAttachedShellsForChat("chat-1")).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe("sessionService archived lane backfill", () => {
  it("archives the chats of lanes archived earlier once, and leaves a chat the user restored alone", async () => {
    const projectRoot = makeProjectRoot("ade-archived-lane-backfill-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as never);
    try {
      insertProjectGraph(db);
      const laneArchivedAt = "2026-03-18T00:00:00.000Z";
      db.run("update lanes set status = 'archived', archived_at = ? where id = 'lane-1'", [laneArchivedAt]);
      for (const id of ["chat-a", "chat-b"]) {
        db.run(
          `insert into terminal_sessions(id, lane_id, title, started_at, transcript_path, status, tool_type)
           values (?, 'lane-1', ?, '2026-03-17T00:00:00.000Z', ?, 'completed', 'codex-chat')`,
          [id, id, `/tmp/${id}.log`],
        );
      }
      const archived = (id: string) =>
        db.get<{ archivedAt: string | null }>("select archived_at as archivedAt from terminal_sessions where id = ?", [id])?.archivedAt ?? null;

      // First start after the upgrade: the lane's chats go with it.
      expect(createSessionService({ db }).archiveSessionsOfArchivedLanes()).toBe(2);
      expect(archived("chat-a")).toBe(laneArchivedAt);

      // The user brings one chat back from Archive; the lane stays archived.
      db.run("update terminal_sessions set archived_at = null where id = 'chat-a'");

      // Every later start: the restored chat stays restored.
      expect(createSessionService({ db }).archiveSessionsOfArchivedLanes()).toBe(0);
      expect(archived("chat-a")).toBeNull();
      expect(archived("chat-b")).toBe(laneArchivedAt);
    } finally {
      await db.close();
    }
  });
});

/**
 * `agentShellCleanup` deletes a dead shell App Control started, and only then.
 * The rules are the whole contract: a replaced shell goes at once, a clean exit
 * or an ADE stop waits out the grace period, a crash waits for the chat to
 * settle, anything the person typed into is theirs and is never deleted, and a
 * running shell is never touched. Exercised through the real service over a
 * real temp database, so the sweep's join and the ledger trim are real too.
 */

const NOW = "2026-03-17T00:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const MINUTE = 60_000;
const GRACE = 10 * MINUTE;

type Db = AdeDb;

function insertAgentShellProjectGraph(db: Db): void {
  db.run(
    `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
     values (?, ?, ?, ?, ?, ?)`,
    ["project-1", "/repo/ade", "ADE", "main", NOW, NOW],
  );
  db.run(
    `insert into lanes(id, project_id, name, lane_type, base_ref, branch_ref, worktree_path, status, created_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ["lane-1", "project-1", "Lane 1", "worktree", "main", "feature/lane-1", "/repo/ade/.ade/worktrees/lane-1", "active", NOW],
  );
}

function insertSession(db: Db, overrides: Partial<{
  id: string;
  status: string;
  toolType: string;
  exitCode: number | null;
  endedAt: string | null;
  chatSessionId: string | null;
  settledAt: string | null;
  archivedAt: string | null;
}> = {}): string {
  const id = overrides.id ?? "shell-1";
  db.run(
    `insert into terminal_sessions(
       id, lane_id, title, started_at, ended_at, exit_code, transcript_path, status,
       tool_type, chat_session_id, settled_at, archived_at
     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      "lane-1",
      id,
      NOW,
      overrides.endedAt === undefined ? NOW : overrides.endedAt,
      overrides.exitCode === undefined ? 0 : overrides.exitCode,
      `/tmp/${id}.log`,
      overrides.status ?? "completed",
      overrides.toolType ?? "shell",
      overrides.chatSessionId ?? null,
      overrides.settledAt ?? null,
      overrides.archivedAt ?? null,
    ],
  );
  return id;
}

async function createHarness(): Promise<{ db: Db; agentShells: ReturnType<typeof createSessionService>["agentShells"] }> {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-agent-shell-cleanup-"));
  const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as never);
  activeDisposers.push(async () => db.close());
  insertAgentShellProjectGraph(db);
  const service = createSessionService({ db });
  return { db, agentShells: service.agentShells };
}

function rowExists(db: Db, id: string): boolean {
  return Boolean(db.get<{ present: number }>("select 1 as present from terminal_sessions where id = ?", [id]));
}

function ledgerCount(db: Db, id: string): number {
  return Number(db.get<{ count: number }>("select count(*) as count from agent_shell_cleanup where session_id = ?", [id])?.count ?? 0);
}

/** An agent-launched shell under a chat, tracked in the ledger. */
function seedAgentShell(
  db: Db,
  agentShells: ReturnType<typeof createSessionService>["agentShells"],
  overrides: Parameters<typeof insertSession>[1] = {},
): string {
  const id = insertSession(db, overrides);
  agentShells.markAgentLaunched(id);
  return id;
}

describe("writeCarriesTypedInput", () => {
  it("separates what a person typed from what a terminal emits on its own", () => {
    expect(writeCarriesTypedInput("git status\n")).toBe(true);
    // Focus in / cursor position / device attributes are the emulator talking,
    // not a person: they must never count as the user claiming a shell.
    expect(writeCarriesTypedInput("\x1b[I")).toBe(false);
    expect(writeCarriesTypedInput("\x1b[?1;2c")).toBe(false);
    expect(writeCarriesTypedInput("")).toBe(false);
  });
});

describe("agent shell cleanup sweep", () => {
  it("deletes a relaunched shell at once, even after an unclean exit", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "relaunched", chatSessionId: "chat-1", status: "failed", exitCode: 1 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });
    db.run("update agent_shell_cleanup set retired_reason = 'relaunch' where session_id = ?", [id]);

    expect(agentShells.sweep(NOW_MS)).toEqual([id]);
    expect(rowExists(db, id)).toBe(false);
  });

  it("deletes a clean exit only after the grace period", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "clean", chatSessionId: "chat-1", status: "completed", exitCode: 0 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });

    expect(agentShells.sweep(NOW_MS + MINUTE)).toEqual([]);
    expect(rowExists(db, id)).toBe(true);
    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([id]);
    expect(rowExists(db, id)).toBe(false);
  });

  it("deletes a crashed shell whose chat was deleted, instead of waiting for it forever", async () => {
    // Deleting a chat does NOT clear the shell's `chat_session_id` (the column
    // has no foreign key), so the shell keeps an id whose row is gone. The
    // unclean end is the case `parentQuiet` decides: before this rule that
    // shell could never be swept, because the parent it was waiting to settle
    // no longer existed.
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "orphan-crashed", chatSessionId: "deleted-chat", status: "failed", exitCode: 1 });

    expect(agentShells.sweep(NOW_MS + MINUTE)).toEqual([id]);
    expect(rowExists(db, id)).toBe(false);
  });

  it("never deletes a shell somebody typed into, chat or no chat", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "orphan-typed", chatSessionId: "deleted-chat", status: "failed", exitCode: 1 });
    agentShells.markUserInput(id);

    expect(agentShells.sweep(NOW_MS + GRACE * 4)).toEqual([]);
    expect(rowExists(db, id)).toBe(true);
  });

  it("treats an ADE stop as a clean end, waiting out the same grace period", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "stopped", chatSessionId: "chat-1", status: "failed", exitCode: 1 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });
    db.run("update agent_shell_cleanup set retired_reason = 'stop' where session_id = ?", [id]);

    expect(agentShells.sweep(NOW_MS + MINUTE)).toEqual([]);
    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([id]);
    expect(rowExists(db, id)).toBe(false);
  });

  it("holds a crashed shell until its chat settles, and keeps a chatless crash", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "crashed", chatSessionId: "chat-1", status: "failed", exitCode: 1 });
    const chatless = seedAgentShell(db, agentShells, { id: "chatless-crashed", status: "failed", exitCode: 1 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });

    expect(agentShells.sweep(NOW_MS + 10 * MINUTE)).toEqual([]);
    db.run("update terminal_sessions set settled_at = ? where id = 'chat-1'", [NOW]);
    expect(agentShells.sweep(NOW_MS + 10 * MINUTE)).toEqual([id]);
    // A chatless failure has no chat to settle: it stays in view until a
    // relaunch reuses the shell rather than being deleted out from under it.
    expect(rowExists(db, chatless)).toBe(true);
    expect(agentShells.sweep(NOW_MS + GRACE * 4)).toEqual([]);
    expect(rowExists(db, chatless)).toBe(true);
  });

  it("keeps a dead shell a relaunch holds, then deletes it once released", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "held", chatSessionId: "chat-1", status: "completed", exitCode: 0 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });

    const release = agentShells.hold(id);
    // Due on its own, but a relaunch is between claiming the shell and running
    // its new process in it: deleting the row there would strand the launch.
    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([]);
    expect(rowExists(db, id)).toBe(true);
    release();
    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([id]);
    expect(rowExists(db, id)).toBe(false);
  });

  it("never deletes a shell the person typed into, and drops its ledger row", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "typed", chatSessionId: "chat-1", status: "completed", exitCode: 0 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });
    db.run("update agent_shell_cleanup set retired_reason = 'relaunch' where session_id = ?", [id]);
    agentShells.markUserInput(id);

    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([]);
    expect(rowExists(db, id)).toBe(true);
    // The ledger only needs rows that may still be deleted; a claimed shell is done.
    expect(ledgerCount(db, id)).toBe(0);
  });

  it("leaves running and detached shells alone", async () => {
    const { db, agentShells } = await createHarness();
    const running = seedAgentShell(db, agentShells, { id: "running", chatSessionId: "chat-1", status: "running", endedAt: null });
    const detached = seedAgentShell(db, agentShells, { id: "detached", chatSessionId: "chat-1", status: "detached", endedAt: null });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });
    db.run("update agent_shell_cleanup set retired_reason = 'relaunch' where session_id in ('running','detached')");

    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([]);
    expect(rowExists(db, running)).toBe(true);
    expect(rowExists(db, detached)).toBe(true);
    expect(ledgerCount(db, running)).toBe(1);
  });

  it("trims the ledger once the shell it tracked is deleted", async () => {
    const { db, agentShells } = await createHarness();
    const id = seedAgentShell(db, agentShells, { id: "gone", chatSessionId: "chat-1", status: "completed", exitCode: 0 });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });

    expect(agentShells.sweep(NOW_MS + GRACE)).toEqual([id]);
    expect(rowExists(db, id)).toBe(false);
    expect(ledgerCount(db, id)).toBe(0);
  });
});

describe("relaunch eligibility", () => {
  it.each([
    ["the same chat", {}, { laneId: "lane-1", chatSessionId: "chat-1" }, true],
    ["both chatless", { chatSessionId: null }, { laneId: "lane-1", chatSessionId: null }, true],
    ["typed into", { typed: true }, { laneId: "lane-1", chatSessionId: "chat-1" }, false],
    ["archived", { archivedAt: NOW }, { laneId: "lane-1", chatSessionId: "chat-1" }, false],
    ["another chat's", {}, { laneId: "lane-1", chatSessionId: "chat-2" }, false],
    ["a chatless shell for a chat's launch", { chatSessionId: null }, { laneId: "lane-1", chatSessionId: "chat-1" }, false],
    ["in another lane", {}, { laneId: "lane-2", chatSessionId: "chat-1" }, false],
    ["still running", { status: "running", endedAt: null }, { laneId: "lane-1", chatSessionId: "chat-1" }, false],
  ])("answers a relaunch for a shell that is %s", async (
    _label: string,
    overrides: NonNullable<Parameters<typeof insertSession>[1]> & { typed?: boolean },
    scope: { laneId: string; chatSessionId: string | null },
    expected: boolean,
  ) => {
    const { db, agentShells } = await createHarness();
    const { typed, ...sessionOverrides } = overrides;
    const id = seedAgentShell(db, agentShells, {
      id: "candidate",
      chatSessionId: "chat-1",
      status: "completed",
      exitCode: 0,
      ...sessionOverrides,
    });
    insertSession(db, { id: "chat-1", toolType: "codex-chat" });
    if (typed) agentShells.markUserInput(id);

    expect(agentShells.canRelaunchIn(id, scope)).toBe(expected);
  });
});

function makeSession(overrides: Partial<TerminalSessionSummary> = {}): TerminalSessionSummary {
  return {
    id: "session-1",
    laneId: "lane-1",
    laneName: "Primary",
    ptyId: null,
    tracked: true,
    pinned: false,
    goal: null,
    toolType: "shell",
    title: "Shell",
    status: "completed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:01:00.000Z",
    exitCode: 0,
    transcriptPath: "/tmp/transcript",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: null,
    summary: null,
    runtimeState: "exited",
    resumeCommand: null,
    ...overrides,
  };
}

function makeServices(session: TerminalSessionSummary | null) {
  const deleteSession = vi.fn().mockReturnValue(true);
  const sessionService = {
    get: vi.fn().mockReturnValue(session),
    deleteSession,
  } as unknown as ReturnType<typeof createSessionService>;
  const ptyService = {
    enrichSessions: vi.fn((sessions: TerminalSessionSummary[]) => sessions),
    isSessionOwnedByLivePeerRuntime: vi.fn().mockReturnValue(false),
    dispose: vi.fn(),
  } as unknown as ReturnType<typeof createPtyService>;
  return { deleteSession, ptyService, sessionService };
}

describe("deleteTerminalSessionWithRuntimeCleanup", () => {
  it("deletes a session this runtime owns", () => {
    const { deleteSession, ptyService, sessionService } = makeServices(makeSession());

    expect(deleteTerminalSessionWithRuntimeCleanup({
      sessionId: "session-1",
      sessionService,
      ptyService,
    })).toBe(true);
    expect(deleteSession).toHaveBeenCalledWith("session-1");
  });

  it("treats a session this runtime does not have as already deleted", () => {
    // Delete is idempotent: the goal state is "not here", and it already holds.
    // Throwing surfaced a red "Delete failed" banner over a list that was
    // correct — the renderer routinely asks a runtime to delete a row that
    // never persisted there, or that another window already removed.
    const { deleteSession, ptyService, sessionService } = makeServices(null);

    expect(deleteTerminalSessionWithRuntimeCleanup({
      sessionId: "missing-session",
      sessionService,
      ptyService,
    })).toBe(false);
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it("still rejects an empty session id", () => {
    const { ptyService, sessionService } = makeServices(makeSession());

    expect(() => deleteTerminalSessionWithRuntimeCleanup({
      sessionId: "   ",
      sessionService,
      ptyService,
    })).toThrow("Session id is required.");
  });

  it("still refuses a chat session", () => {
    const { ptyService, sessionService } = makeServices(makeSession({ toolType: "codex-chat" }));

    expect(() => deleteTerminalSessionWithRuntimeCleanup({
      sessionId: "session-1",
      sessionService,
      ptyService,
    })).toThrow("Use the chat delete flow instead.");
  });
});
