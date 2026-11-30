import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AdeDb } from "../state/kvDb";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { symlinksSupported } from "../../../test/symlinks";
import { createComputerUseArtifactBrokerService, resolveTempImportRoots } from "./computerUseArtifactBrokerService";
import { createHash } from "node:crypto";
import { isIsoMediaExtension, readMp4CreationTime, readMp4CreationTimeFromFile } from "./mediaCreationTime";

// The agent-browser probe runs through child_process. Calls pass through to the
// real module unless a test answers them.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: vi.fn(actual.execFile), spawnSync: vi.fn(actual.spawnSync) };
});

function createLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  } as any;
}

describe("computerUseArtifactBrokerService", () => {
  let projectRoot: string;
  let db: AdeDb;

  beforeEach(async () => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-computer-use-broker-"));
    db = await openFreshKvDb(path.join(projectRoot, ".ade.db"), createLogger());
    db.run(
      `
        insert into projects(
          id, root_path, display_name, default_base_ref, created_at, last_opened_at
        ) values (?, ?, ?, ?, ?, ?)
      `,
      [
        "project-1",
        projectRoot,
        "ADE",
        "main",
        "2026-03-12T14:00:00.000Z",
        "2026-03-12T14:00:00.000Z",
      ],
    );
  });

  afterEach(() => {
    db.close();
    fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  it("persists review metadata for ingested artifacts", async () => {
    const events: Array<{ type: string; artifactId: string }> = [];

    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
      onEvent: (payload) => events.push({ type: payload.type, artifactId: payload.artifactId }),
    });

    const ingested = await broker.ingestAsync({
      backend: {
        name: "agent-browser",
      },
      owners: [{ kind: "lane", id: "lane-1" }],
      inputs: [
        {
          kind: "browser_verification",
          title: "Checkout verification",
          text: "{\"result\":\"ok\"}",
          mimeType: "application/json",
        },
      ],
    });

    const artifactId = ingested.artifacts[0]!.id;
    const initial = broker.listArtifacts({ artifactId });
    expect(initial[0]?.reviewState).toBe("accepted");
    expect(initial[0]?.workflowState).toBe("evidence_only");

    expect(initial[0]?.links.map((link) => `${link.ownerKind}:${link.ownerId}`)).toEqual([
      "lane:lane-1",
    ]);

    const reviewed = broker.updateArtifactReview({
      artifactId,
      reviewState: "accepted",
      workflowState: "published",
      reviewNote: "Looks good.",
    });

    expect(reviewed.reviewState).toBe("accepted");
    expect(reviewed.workflowState).toBe("published");
    expect(reviewed.reviewNote).toBe("Looks good.");

    const listed = broker.listArtifacts({ artifactId });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.reviewState).toBe("accepted");
    expect(listed[0]?.workflowState).toBe("published");
    expect(events.map((event) => event.type)).toEqual([
      "artifact-linked",
      "artifact-ingested",
      "artifact-reviewed",
    ]);
  });

  it("scopes listings to their owner, also when one id is asked for, including legacy lane-only rows", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values ('lane-only', 'project-1', 'screenshot', 'manual', 'ade-cli', null, null,
         'Lane only', null, '.daex/artifacts/computer-use/lane-only.png', 'file', 'image/png',
         '{}', 'lane-1', '2026-03-12T14:00:00.000Z')`,
    );

    expect(broker.listArtifacts({ ownerKind: "lane", ownerId: "lane-1" }))
      .toEqual([expect.objectContaining({ id: "lane-only", laneId: "lane-1" })]);
    expect(broker.listArtifacts({ ownerKind: "lane", ownerId: "lane-2" })).toEqual([]);

    // A cited id from another chat or lane comes back as nothing: this is
    // what keeps `ade proof publish` and the PR text repair from uploading
    // proof the caller does not own.
    const linked = await broker.ingestAsync({
      backend: { name: "agent-browser" },
      owners: [{ kind: "chat_session", id: "chat-a" }],
      inputs: [{ kind: "browser_verification", title: "Chat A's check", text: "{}", mimeType: "application/json" }],
    });
    const chatOnly = linked.artifacts[0]!.id;
    expect(broker.listArtifacts({ ownerKind: "lane", ownerId: "lane-2", artifactId: "lane-only" })).toEqual([]);
    expect(broker.listArtifacts({ ownerKind: "lane", ownerId: "lane-1", artifactId: "lane-only" }).map((a) => a.id)).toEqual(["lane-only"]);
    expect(broker.listArtifacts({ ownerKind: "chat_session", ownerId: "chat-b", artifactId: chatOnly })).toEqual([]);
    expect(broker.listArtifacts({ ownerKind: "chat_session", ownerId: "chat-a", artifactId: chatOnly }).map((a) => a.id)).toEqual([chatOnly]);
    expect(broker.findProofForOwners({
      ids: ["lane-only", chatOnly],
      owners: [{ kind: "chat_session", id: "chat-b" }, { kind: "lane", id: "lane-2" }],
    })).toEqual([]);
    expect(broker.findProofForOwners({
      ids: ["lane-only", chatOnly, "missing"],
      owners: [{ kind: "chat_session", id: "chat-a" }, { kind: "lane", id: "lane-1" }],
    }).map((a) => a.id).sort()).toEqual([chatOnly, "lane-only"].sort());
  });

  it("reads image previews only from the project artifact directory", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const artifactDir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
    fs.mkdirSync(artifactDir, { recursive: true });
    const artifactPath = path.join(artifactDir, "preview.png");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    fs.writeFileSync(artifactPath, bytes);

    await expect(broker.readArtifactPreview({
      uri: "ade-artifact://project/.daex/artifacts/computer-use/preview.png",
    })).resolves.toBe(`data:image/png;base64,${bytes.toString("base64")}`);

    const videoPath = path.join(artifactDir, "preview.mp4");
    const videoBytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    fs.writeFileSync(videoPath, videoBytes);
    await expect(broker.readArtifactPreview({
      uri: "ade-artifact://project/.daex/artifacts/computer-use/preview.mp4",
    })).resolves.toBe(`data:video/mp4;base64,${videoBytes.toString("base64")}`);

    const outsidePath = path.join(projectRoot, "outside.png");
    fs.writeFileSync(outsidePath, bytes);
    await expect(broker.readArtifactPreview({ uri: outsidePath })).resolves.toBeNull();
  });

  it("streams a large recording in bounded slices and only from its own artifact store", async () => {
    // The owner's 2026-09-23 report: a 41 MB recording on another machine had
    // no preview, because the only read was a data URL capped at 10 MB.
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const recordingDir = path.join(projectRoot, ".daex", "artifacts", "apple-recordings", "lane-1");
    fs.mkdirSync(recordingDir, { recursive: true });
    const bytes = Buffer.alloc(11 * 1024 * 1024 + 7);
    for (let index = 0; index < bytes.length; index += 4096) bytes[index] = index % 251;
    fs.writeFileSync(path.join(recordingDir, "rec.mov"), bytes);
    const uri = ".daex/artifacts/apple-recordings/lane-1/rec.mov";

    const first = await broker.readArtifactRange({ uri, offset: 0, length: 64 * 1024 * 1024 });
    expect(first.totalSize).toBe(bytes.length);
    // A caller cannot ask past the 2 MiB slice cap.
    expect(Buffer.from(first.data, "base64")).toEqual(bytes.subarray(0, 2 * 1024 * 1024));

    const tail = await broker.readArtifactRange({ uri: `ade-artifact://project/${uri}`, offset: bytes.length - 5, length: 100 });
    expect(Buffer.from(tail.data, "base64")).toEqual(bytes.subarray(bytes.length - 5));
    const past = await broker.readArtifactRange({ uri, offset: bytes.length + 10 });
    expect(past).toMatchObject({ totalSize: bytes.length, data: "" });

    const outside = path.join(projectRoot, "outside.mp4");
    fs.writeFileSync(outside, bytes.subarray(0, 16));
    await expect(broker.readArtifactRange({ uri: outside })).rejects.toThrow(/within \.daex\/artifacts/);
    await expect(broker.readArtifactRange({ uri: ".daex/artifacts/../outside.mp4" }))
      .rejects.toThrow(/within \.daex\/artifacts/);
    // Only preview media types stream, not anything else kept in the store.
    fs.writeFileSync(path.join(recordingDir, "notes.json"), "{}");
    await expect(broker.readArtifactRange({ uri: ".daex/artifacts/apple-recordings/lane-1/notes.json" }))
      .rejects.toThrow(/cannot be streamed/);
    await expect(broker.readArtifactRange({ uri: ".daex/artifacts/apple-recordings/lane-1/gone.mp4" }))
      .rejects.toThrow(/not found/);
  });

  // The streaming case above needs no link; this one does.
  it.skipIf(!symlinksSupported)("refuses a link in the artifact store that points out of it", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const recordingDir = path.join(projectRoot, ".daex", "artifacts", "apple-recordings", "lane-1");
    fs.mkdirSync(recordingDir, { recursive: true });
    const outside = path.join(projectRoot, "outside.mp4");
    fs.writeFileSync(outside, "outside");
    // The name sits inside the store; the file it opens does not.
    fs.symlinkSync(outside, path.join(recordingDir, "escape.mp4"));

    await expect(broker.readArtifactRange({ uri: ".daex/artifacts/apple-recordings/lane-1/escape.mp4" }))
      .rejects.toThrow(/within \.daex\/artifacts/);
  });

  it("rejects local file imports outside allowed artifact roots", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    const blockedPath = path.join(process.cwd(), `.ade-broker-blocked-${Date.now()}.txt`);
    fs.writeFileSync(blockedPath, "secret", "utf8");
    const attempt = () =>
      broker.ingest({
        backend: {
          name: "agent-browser",
        },
        callerRoot: path.dirname(blockedPath),
        inputs: [
          {
            kind: "console_logs",
            title: "Blocked import",
            path: blockedPath,
          },
        ],
      });
    try {
      expect(attempt).toThrow(/outside allowed import roots/);
      // A caller that converts the file first (showMedia's MP4 copy) checks
      // the source the same way, and the secrets folder stays refused even
      // though it sits inside an allowed root.
      expect(() => broker.assertImportableSource(blockedPath)).toThrow(/outside allowed import roots/);
      const secretsDir = path.join(projectRoot, ".daex", "secrets");
      fs.mkdirSync(secretsDir, { recursive: true });
      const secretMovie = path.join(secretsDir, "key.mov");
      fs.writeFileSync(secretMovie, "secret");
      expect(() => broker.assertImportableSource(secretMovie)).toThrow(/not allowed as a proof source/);
      const projectMovie = path.join(projectRoot, "demo.mov");
      fs.writeFileSync(projectMovie, "movie");
      expect(() => broker.assertImportableSource(projectMovie)).not.toThrow();

      // The message has to name the legal roots: an agent that hands us
      // `/tmp/proof.png` on macOS cannot otherwise tell that the OS temp dir
      // is `$TMPDIR` under /var/folders and that /tmp is not a root.
      let message = "";
      try {
        attempt();
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("Allowed roots:");
      expect(message).toContain(projectRoot);
      expect(message).toContain(os.tmpdir());
      expect(message).toContain(path.join(os.homedir(), ".agent-browser"));
      // …and it has to name the roots THIS platform actually has. `/tmp` is a
      // root only off Windows and `$TMPDIR` is not the Windows spelling, so a
      // Windows agent told to copy its file there retries and fails again.
      if (process.platform === "win32") {
        expect(message).toContain("%TEMP%");
        expect(message).not.toContain("$TMPDIR");
        expect(message).not.toContain("/tmp");
      } else {
        expect(message).toContain("$TMPDIR");
        expect(message).toContain("/tmp");
        expect(message).not.toContain("%TEMP%");
      }
    } finally {
      fs.rmSync(blockedPath, { force: true });
    }
  });

  it("allows ADE cache browser observations to be promoted into proof", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const observationDir = path.join(projectRoot, ".daex", "cache", "browser-observations", "profile", "tab-1");
    fs.mkdirSync(observationDir, { recursive: true });
    const observationPath = path.join(observationDir, "obs.png");
    fs.writeFileSync(observationPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const ingested = await broker.ingestAsync({
      backend: {
        name: "ade-browser",
        style: "manual",
      },
      inputs: [
        {
          kind: "screenshot",
          title: "Browser proof",
          path: observationPath,
        },
      ],
    });

    expect(ingested.artifacts[0]).toMatchObject({
      backendName: "ade-browser",
      kind: "screenshot",
      title: "Browser proof",
    });
  });

  it("allows only the configured machine-local personal browser scratch root to be promoted", async () => {
    const personalObservationRoot = fs.mkdtempSync(path.join(process.cwd(), ".browser-personal-proof-"));
    try {
      const broker = createComputerUseArtifactBrokerService({
        db,
        projectId: "project-1",
        projectRoot,
        additionalAllowedImportRoots: [personalObservationRoot],
        logger: createLogger(),
      });
      const observationPath = path.join(personalObservationRoot, "personal", "tab-1", "obs.png");
      fs.mkdirSync(path.dirname(observationPath), { recursive: true });
      fs.writeFileSync(observationPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const ingested = await broker.ingestAsync({
        backend: { name: "ade-browser", style: "manual" },
        inputs: [{ kind: "screenshot", title: "Personal browser proof", path: observationPath }],
      });

      expect(ingested.artifacts[0]).toMatchObject({
        backendName: "ade-browser",
        kind: "screenshot",
        title: "Personal browser proof",
      });
    } finally {
      fs.rmSync(personalObservationRoot, { recursive: true, force: true });
    }
  });

  it("persists the declared backend style for ingested artifacts", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    const ingested = await broker.ingestAsync({
      backend: {
        name: "ade-cli",
        style: "manual",
      },
      inputs: [
        {
          kind: "console_logs",
          title: "Manual note",
          text: "Looks good.",
        },
      ],
    });

    expect(ingested.artifacts[0]?.backendStyle).toBe("manual");
    const row = db.get<{ backend_style: string }>(
      `select backend_style from computer_use_artifacts where id = ?`,
      [ingested.artifacts[0]!.id],
    );
    expect(row?.backend_style).toBe("manual");
  });

  it("resolves a relative capture path against the caller's lane worktree", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    // Agents run inside the lane worktree, so this is where their relative
    // paths point — resolving against projectRoot silently lost every capture.
    const laneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-a");
    fs.mkdirSync(path.join(laneRoot, "shots"), { recursive: true });
    fs.writeFileSync(path.join(laneRoot, "shots", "proof.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const ingested = await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      callerRoot: laneRoot,
      inputs: [{ kind: "screenshot", title: "Lane proof", path: "shots/proof.png" }],
    });

    const stored = ingested.artifacts[0]!;
    // The bytes were copied into the artifact store, not merely referenced.
    expect(stored.uri).toMatch(/^\.daex\/artifacts\/computer-use\//);
    expect(fs.existsSync(path.join(projectRoot, stored.uri))).toBe(true);
    expect(broker.listArtifacts({ artifactId: stored.id })[0]?.availability).toBe("available");
  });

  it("imports proof from a server-authorized attached lane root", async () => {
    const attachedLaneRoot = fs.mkdtempSync(path.join(process.cwd(), ".attached-lane-proof-"));
    try {
      const proofBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const broker = createComputerUseArtifactBrokerService({
        db,
        projectId: "project-1",
        projectRoot,
        logger: createLogger(),
      });
      fs.mkdirSync(path.join(attachedLaneRoot, "shots"), { recursive: true });
      fs.writeFileSync(
        path.join(attachedLaneRoot, "shots", "proof.png"),
        proofBytes,
      );
      db.run(
        `
          insert into lanes(
            id, project_id, name, base_ref, branch_ref, worktree_path, attached_root_path, status, created_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          "attached-lane",
          "project-1",
          "Attached lane",
          "main",
          "feature/attached",
          attachedLaneRoot,
          attachedLaneRoot,
          "active",
          "2026-03-12T14:00:00.000Z",
        ],
      );

      const ingested = await broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual" },
        callerRoot: attachedLaneRoot,
        owners: [{ kind: "lane", id: "attached-lane" }],
        inputs: [{ kind: "screenshot", title: "Attached proof", path: "shots/proof.png" }],
      });

      expect(broker.listArtifacts({ artifactId: ingested.artifacts[0]!.id })[0]?.availability)
        .toBe("available");
      expect(fs.readFileSync(path.join(projectRoot, ingested.artifacts[0]!.uri))).toEqual(proofBytes);
    } finally {
      fs.rmSync(attachedLaneRoot, { recursive: true, force: true });
    }
  });

  it("throws instead of persisting a record when the capture file is not found", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    expect(() =>
      broker.ingest({
        backend: { name: "ade-cli", style: "manual" },
        callerRoot: path.join(projectRoot, ".daex", "worktrees", "lane-a"),
        inputs: [{ kind: "screenshot", title: "Missing proof", path: "shots/gone.png" }],
      }),
    ).toThrow(/Artifact file not found: shots\/gone\.png/);

    // The whole point: no dead row survives a failed capture.
    expect(broker.listArtifacts({ limit: 50 })).toHaveLength(0);
  });

  it("removes every staged file when a later batch input fails validation", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const firstCapture = path.join(projectRoot, "first.png");
    const secondCapture = path.join(projectRoot, "second.png");
    const rejectedCapture = path.join(projectRoot, "rejected.bin");
    fs.writeFileSync(firstCapture, "first", "utf8");
    fs.writeFileSync(secondCapture, "second", "utf8");
    fs.writeFileSync(rejectedCapture, "rejected", "utf8");

    expect(() =>
      broker.ingest({
        backend: { name: "ade-cli", style: "manual" },
        inputs: [
          { kind: "screenshot", title: "First proof", path: firstCapture },
          { kind: "screenshot", title: "Second proof", path: secondCapture },
          { kind: "screenshot", title: "Rejected proof", path: rejectedCapture },
        ],
      }),
    ).toThrow(/not importable as proof/);

    const stagedDir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
    expect(fs.existsSync(stagedDir) ? fs.readdirSync(stagedDir) : []).toEqual([]);
    expect(broker.listArtifacts({ limit: 50 })).toHaveLength(0);
  });

  it("a batch whose second row fails to insert files nothing", () => {
    const events: string[] = [];
    let artifactInserts = 0;
    const failingDb: AdeDb = {
      ...db,
      run: (sql, params) => {
        if (/insert into computer_use_artifacts\(/.test(sql) && ++artifactInserts === 2) {
          throw new Error("disk full");
        }
        db.run(sql, params);
      },
    };
    const broker = createComputerUseArtifactBrokerService({
      db: failingDb,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
      onEvent: (payload) => events.push(payload.type),
    });
    const firstCapture = path.join(projectRoot, "first.png");
    const secondCapture = path.join(projectRoot, "second.png");
    fs.writeFileSync(firstCapture, "first", "utf8");
    fs.writeFileSync(secondCapture, "second", "utf8");

    expect(() =>
      broker.ingest({
        backend: { name: "ade-cli", style: "manual" },
        owners: [{ kind: "lane", id: "lane-1" }],
        inputs: [
          { kind: "screenshot", title: "First proof", path: firstCapture },
          { kind: "screenshot", title: "Second proof", path: secondCapture },
        ],
      }),
    ).toThrow(/disk full/);

    // Row 1 was rolled back with row 2, so a retry files each once.
    expect(broker.listArtifacts({ limit: 50 })).toHaveLength(0);
    expect(db.all("select id from computer_use_artifact_links")).toHaveLength(0);
    expect(events).toEqual([]);
    const stagedDir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
    expect(fs.existsSync(stagedDir) ? fs.readdirSync(stagedDir) : []).toEqual([]);

    // The same connection still takes writes afterwards.
    artifactInserts = 10;
    const retried = broker.ingest({
      backend: { name: "ade-cli", style: "manual" },
      owners: [{ kind: "lane", id: "lane-1" }],
      inputs: [
        { kind: "screenshot", title: "First proof", path: firstCapture },
        { kind: "screenshot", title: "Second proof", path: secondCapture },
      ],
    });
    expect(retried.artifacts).toHaveLength(2);
    expect(broker.listArtifacts({ limit: 50 })).toHaveLength(2);
  });

  it("deletes an artifact's rows and its stored file, and stays idempotent", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    const ingested = await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      owners: [{ kind: "chat_session", id: "chat-1" }],
      inputs: [{ kind: "console_logs", title: "Notes", text: "hello" }],
    });
    const artifactId = ingested.artifacts[0]!.id;
    const filePath = path.join(projectRoot, ingested.artifacts[0]!.uri);
    expect(fs.existsSync(filePath)).toBe(true);

    const result = broker.deleteArtifacts({ artifactId });
    expect(result.deleted[0]).toMatchObject({ artifactId, fileRemoved: true });
    expect(fs.existsSync(filePath)).toBe(false);
    expect(broker.listArtifacts({ artifactId })).toHaveLength(0);
    expect(
      db.all(`select id from computer_use_artifact_links where artifact_id = ?`, [artifactId]),
    ).toHaveLength(0);

    // Deleting again is not an error — the file may already be gone.
    const repeat = broker.deleteArtifacts({ artifactId });
    expect(repeat.missing).toEqual([artifactId]);
    expect(repeat.failed).toEqual([]);
  });

  it("keeps shared stored bytes until the final artifact record is deleted", async () => {
    const canonicalProjectRoot = fs.realpathSync(projectRoot);
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot: canonicalProjectRoot,
      logger: createLogger(),
    });
    const first = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      inputs: [{ kind: "console_logs", title: "Shared notes", text: "hello" }],
    })).artifacts[0]!;
    const filePath = path.join(canonicalProjectRoot, first.uri);
    // An ADE capture, so the duplicate refusal for attaches does not apply.
    const second = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      provenance: { source: "ade-capture" },
      inputs: [{ kind: "console_logs", title: "Shared notes again", path: filePath }],
    })).artifacts[0]!;

    expect(second.uri).toBe(first.uri);
    expect(broker.deleteArtifacts({ artifactId: first.id }).deleted[0]).toMatchObject({
      artifactId: first.id,
      fileRemoved: false,
      freedBytes: 0,
    });
    expect(fs.existsSync(filePath)).toBe(true);
    expect(broker.listArtifacts({ artifactId: second.id })[0]?.availability).toBe("available");

    expect(broker.deleteArtifacts({ artifactId: second.id }).deleted[0]).toMatchObject({
      artifactId: second.id,
      fileRemoved: true,
    });
    expect(fs.existsSync(filePath)).toBe(false);
  });

  /**
   * The reference set is read ONCE per call now, not re-scanned per id, so the
   * one thing that has to keep holding is that a batch which removes the last
   * reference still unlinks the bytes — the earlier deletes in the same call
   * have to be struck off the set as they happen.
   */
  it("unlinks bytes a single batch removes the last reference to", async () => {
    const canonicalProjectRoot = fs.realpathSync(projectRoot);
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot: canonicalProjectRoot,
      logger: createLogger(),
    });
    const first = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      inputs: [{ kind: "console_logs", title: "Batched notes", text: "hello" }],
    })).artifacts[0]!;
    const filePath = path.join(canonicalProjectRoot, first.uri);
    // An ADE capture, so the duplicate refusal for attaches does not apply.
    const second = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      provenance: { source: "ade-capture" },
      inputs: [{ kind: "console_logs", title: "Batched notes again", path: filePath }],
    })).artifacts[0]!;

    const result = broker.deleteArtifacts({ artifactIds: [first.id, second.id] });

    expect(result.deleted.map((row) => row.fileRemoved)).toEqual([false, true]);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("keeps shared stored bytes when surviving records use an equivalent URI spelling", async () => {
    const canonicalProjectRoot = fs.realpathSync(projectRoot);
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot: canonicalProjectRoot,
      logger: createLogger(),
    });
    const first = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      inputs: [{ kind: "console_logs", title: "Shared aliases", text: "hello" }],
    })).artifacts[0]!;
    const filePath = path.join(canonicalProjectRoot, first.uri);
    // An ADE capture, so the duplicate refusal for attaches does not apply.
    const second = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      provenance: { source: "ade-capture" },
      inputs: [{ kind: "console_logs", title: "Shared aliases again", path: filePath }],
    })).artifacts[0]!;
    db.run(
      "update computer_use_artifacts set uri = ? where id = ?",
      [`ade-artifact://project/${first.uri}`, second.id],
    );

    expect(broker.deleteArtifacts({ artifactId: first.id }).deleted[0]).toMatchObject({
      artifactId: first.id,
      fileRemoved: false,
    });
    expect(fs.existsSync(filePath)).toBe(true);
    expect(broker.listArtifacts({ artifactId: second.id })[0]?.availability).toBe("available");
  });

  it("removes rows for records whose file was already deleted", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const ingested = await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      inputs: [{ kind: "console_logs", title: "Notes", text: "hello" }],
    });
    const artifactId = ingested.artifacts[0]!.id;
    fs.rmSync(path.join(projectRoot, ingested.artifacts[0]!.uri), { force: true });

    expect(broker.listArtifacts({ artifactId })[0]?.availability).toBe("missing_file");
    const result = broker.deleteArtifacts({ artifactId });
    expect(result.deleted[0]?.fileRemoved).toBe(false);
    expect(broker.listArtifacts({ artifactId })).toHaveLength(0);
  });

  it("retains the file and database rows when stored-byte deletion fails", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const ingested = await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      owners: [{ kind: "chat_session", id: "chat-1" }],
      inputs: [{ kind: "console_logs", title: "Retryable notes", text: "hello" }],
    });
    const artifactId = ingested.artifacts[0]!.id;
    const filePath = path.join(projectRoot, ingested.artifacts[0]!.uri);
    const canonicalFilePath = fs.realpathSync(filePath);
    const originalRmSync = fs.rmSync;
    const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation(((candidate, options) => {
      if (fs.realpathSync(String(candidate)) === canonicalFilePath) {
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      }
      return originalRmSync(candidate, options);
    }) as typeof fs.rmSync);

    try {
      const result = broker.deleteArtifacts({ artifactId });
      expect(result.deleted).toEqual([]);
      expect(result.failed).toEqual([
        { artifactId, reason: "permission denied" },
      ]);
      expect(fs.existsSync(filePath)).toBe(true);
      expect(broker.listArtifacts({ artifactId })).toHaveLength(1);
      expect(
        db.all(`select id from computer_use_artifact_links where artifact_id = ?`, [artifactId]),
      ).toHaveLength(1);
    } finally {
      rmSpy.mockRestore();
    }
  });

  it("prunes broken records and reports where a recoverable one still lives", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    // A record shaped like the ones the old silent fallback wrote: a raw
    // relative path that never made it into `.daex/artifacts`.
    const laneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-a");
    fs.mkdirSync(laneRoot, { recursive: true });
    fs.writeFileSync(path.join(laneRoot, "survivor.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, ?, null, ?)`,
      [
        "dead-1",
        "project-1",
        "Orphan",
        "survivor.png",
        JSON.stringify({ sourcePath: "survivor.png" }),
        "2026-03-12T14:00:00.000Z",
      ],
    );

    const broken = broker.listBrokenArtifacts();
    expect(broken).toHaveLength(1);
    expect(broken[0]).toMatchObject({ artifactId: "dead-1", reason: "outside_artifact_store" });
    // Compared by suffix: the resolver realpaths, and on macOS the temp dir
    // resolves through the /private symlink.
    expect(broken[0]?.recoverablePath?.endsWith("/.daex/worktrees/lane-a/survivor.png")).toBe(true);

    // Recovery re-imports the surviving bytes rather than dropping the record.
    const recovered = broker.recoverArtifact({ artifactId: "dead-1" });
    expect(recovered.availability).toBe("available");
    expect(broker.listBrokenArtifacts()).toHaveLength(0);
  });

  it("rejects ambiguous legacy recovery when multiple lanes contain the same relative path", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const firstLaneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-a");
    const secondLaneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-b");
    for (const [root, contents] of [[firstLaneRoot, "first"], [secondLaneRoot, "second"]] as const) {
      fs.mkdirSync(path.join(root, "screenshots"), { recursive: true });
      fs.writeFileSync(path.join(root, "screenshots", "result.png"), contents, "utf8");
    }
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, ?, null, ?)`,
      [
        "ambiguous-legacy",
        "project-1",
        "Ambiguous legacy proof",
        "screenshots/result.png",
        JSON.stringify({ sourcePath: "screenshots/result.png" }),
        "2026-03-12T14:00:00.000Z",
      ],
    );

    expect(broker.listBrokenArtifacts()[0]).toMatchObject({
      artifactId: "ambiguous-legacy",
      recoverablePath: null,
    });
    expect(() => broker.recoverArtifact({ artifactId: "ambiguous-legacy" }))
      .toThrow(/matches multiple surviving roots and cannot be recovered safely/);
    expect(broker.listArtifacts({ artifactId: "ambiguous-legacy" })[0]?.uri)
      .toBe("screenshots/result.png");
  });

  it("uses an artifact's lane owner to disambiguate legacy recovery", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const firstLaneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-a");
    const secondLaneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-b");
    for (const [root, contents] of [[firstLaneRoot, "lane-a"], [secondLaneRoot, "lane-b"]] as const) {
      fs.mkdirSync(path.join(root, "screenshots"), { recursive: true });
      fs.writeFileSync(path.join(root, "screenshots", "result.png"), contents, "utf8");
    }
    db.run(
      `
        insert into lanes(
          id, project_id, name, base_ref, branch_ref, worktree_path, status, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        "lane-a",
        "project-1",
        "Lane A",
        "main",
        "feature/lane-a",
        firstLaneRoot,
        "active",
        "2026-03-12T14:00:00.000Z",
      ],
    );
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, ?, null, ?)`,
      [
        "owned-legacy",
        "project-1",
        "Owned legacy proof",
        "screenshots/result.png",
        JSON.stringify({ sourcePath: "screenshots/result.png" }),
        "2026-03-12T14:00:00.000Z",
      ],
    );
    db.run(
      `insert into computer_use_artifact_links(
         id, artifact_id, project_id, owner_kind, owner_id, relation, metadata_json, created_at
       ) values (?, ?, ?, 'lane', ?, 'attached_to', null, ?)`,
      [
        "owned-legacy-link",
        "owned-legacy",
        "project-1",
        "lane-a",
        "2026-03-12T14:00:00.000Z",
      ],
    );

    const recovered = broker.recoverArtifact({ artifactId: "owned-legacy" });
    expect(recovered.availability).toBe("available");
    expect(fs.readFileSync(path.join(projectRoot, recovered.uri), "utf8")).toBe("lane-a");
  });

  it("does not recover from a caller-supplied absolutePath in another lane", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const owningLaneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-a");
    const otherLaneRoot = path.join(projectRoot, ".daex", "worktrees", "lane-b");
    const originalPath = path.join(owningLaneRoot, "shots", "proof.png");
    const substitutePath = path.join(otherLaneRoot, "shots", "substitute.png");
    fs.mkdirSync(path.dirname(originalPath), { recursive: true });
    fs.mkdirSync(path.dirname(substitutePath), { recursive: true });
    fs.writeFileSync(originalPath, "original", "utf8");
    fs.writeFileSync(substitutePath, "substitute", "utf8");
    db.run(
      `
        insert into lanes(
          id, project_id, name, base_ref, branch_ref, worktree_path, status, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        "lane-a",
        "project-1",
        "Lane A",
        "main",
        "feature/lane-a",
        owningLaneRoot,
        "active",
        "2026-03-12T14:00:00.000Z",
      ],
    );

    const ingested = (await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      callerRoot: owningLaneRoot,
      owners: [{ kind: "lane", id: "lane-a" }],
      inputs: [{
        kind: "screenshot",
        title: "Lane-scoped proof",
        path: "shots/proof.png",
        metadata: { absolutePath: substitutePath },
      }],
    })).artifacts[0]!;
    fs.rmSync(path.join(projectRoot, ingested.uri), { force: true });
    fs.rmSync(originalPath, { force: true });

    expect(broker.listBrokenArtifacts()[0]).toMatchObject({
      artifactId: ingested.id,
      recoverablePath: null,
    });
    expect(() => broker.recoverArtifact({ artifactId: ingested.id }))
      .toThrow(/original file.*no longer exists/i);
  });

  it("recovers a local URI capture from its attached lane root", async () => {
    const attachedLaneRoot = fs.mkdtempSync(path.join(process.cwd(), ".attached-uri-recovery-"));
    try {
      const proofBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const originalPath = path.join(attachedLaneRoot, "shots", "proof.png");
      fs.mkdirSync(path.dirname(originalPath), { recursive: true });
      fs.writeFileSync(originalPath, proofBytes);
      db.run(
        `
          insert into lanes(
            id, project_id, name, base_ref, branch_ref, worktree_path, attached_root_path, status, created_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          "attached-uri-lane",
          "project-1",
          "Attached URI lane",
          "main",
          "feature/attached-uri",
          attachedLaneRoot,
          attachedLaneRoot,
          "active",
          "2026-03-12T14:00:00.000Z",
        ],
      );
      const broker = createComputerUseArtifactBrokerService({
        db,
        projectId: "project-1",
        projectRoot,
        logger: createLogger(),
      });
      const ingested = (await broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual" },
        callerRoot: attachedLaneRoot,
        owners: [{ kind: "lane", id: "attached-uri-lane" }],
        inputs: [{
          kind: "screenshot",
          title: "Attached URI proof",
          uri: "shots/proof.png",
        }],
      })).artifacts[0]!;
      fs.rmSync(path.join(projectRoot, ingested.uri), { force: true });

      expect(broker.listBrokenArtifacts()[0]?.recoverablePath)
        .toBe(fs.realpathSync(originalPath));
      const recovered = broker.recoverArtifact({ artifactId: ingested.id });
      expect(recovered.availability).toBe("available");
      expect(fs.readFileSync(path.join(projectRoot, recovered.uri))).toEqual(proofBytes);
    } finally {
      fs.rmSync(attachedLaneRoot, { recursive: true, force: true });
    }
  });

  it("recovers proof from an attached lane root outside the project", () => {
    const attachedLaneRoot = fs.mkdtempSync(path.join(process.cwd(), ".attached-lane-recovery-"));
    try {
      const proofBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const broker = createComputerUseArtifactBrokerService({
        db,
        projectId: "project-1",
        projectRoot,
        logger: createLogger(),
      });
      fs.mkdirSync(path.join(attachedLaneRoot, "shots"), { recursive: true });
      fs.writeFileSync(
        path.join(attachedLaneRoot, "shots", "proof.png"),
        proofBytes,
      );
      db.run(
        `
          insert into lanes(
            id, project_id, name, base_ref, branch_ref, worktree_path, attached_root_path, status, created_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          "attached-lane",
          "project-1",
          "Attached lane",
          "main",
          "feature/attached",
          attachedLaneRoot,
          attachedLaneRoot,
          "active",
          "2026-03-12T14:00:00.000Z",
        ],
      );
      db.run(
        `insert into computer_use_artifacts(
           id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
           original_type, title, description, uri, storage_kind, mime_type, metadata_json,
           lane_id, created_at
         ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, ?, ?, ?)`,
        [
          "attached-broken",
          "project-1",
          "Attached broken proof",
          "shots/proof.png",
          JSON.stringify({ sourcePath: "shots/proof.png", callerRoot: attachedLaneRoot }),
          "attached-lane",
          "2026-03-12T14:00:00.000Z",
        ],
      );

      const recovered = broker.recoverArtifact({ artifactId: "attached-broken" });
      expect(recovered.availability).toBe("available");
      expect(fs.existsSync(path.join(projectRoot, recovered.uri))).toBe(true);
      expect(fs.readFileSync(path.join(projectRoot, recovered.uri))).toEqual(proofBytes);
    } finally {
      fs.rmSync(attachedLaneRoot, { recursive: true, force: true });
    }
  });

  it("prunes broken records that cannot be recovered", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, '{}', null, ?)`,
      ["dead-2", "project-1", "Gone", "nowhere/missing.png", "2026-03-12T14:00:00.000Z"],
    );

    const pruned = broker.pruneBrokenArtifacts();
    expect(pruned.deleted.map((entry) => entry.artifactId)).toEqual(["dead-2"]);
    expect(broker.listArtifacts({ limit: 50 })).toHaveLength(0);
  });

  it("filters for broken artifacts before applying the result limit", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const artifactDir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(path.join(artifactDir, "healthy.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, '{}', null, ?)`,
      [
        "new-healthy",
        "project-1",
        "New healthy proof",
        ".daex/artifacts/computer-use/healthy.png",
        "2026-03-13T14:00:00.000Z",
      ],
    );
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, '{}', null, ?)`,
      ["old-broken", "project-1", "Old broken proof", "nowhere/old-broken.png", "2026-03-12T14:00:00.000Z"],
    );

    expect(broker.listBrokenArtifacts({ limit: 1 }).map((entry) => entry.artifactId)).toEqual(["old-broken"]);
  });

  it("prunes broken artifacts beyond the old 2,000-record scan cap", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const artifactDir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(path.join(artifactDir, "healthy.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const healthyUri = ".daex/artifacts/computer-use/healthy.png";
    db.run(
      `with recursive healthy(index_value) as (
         select 0
         union all
         select index_value + 1 from healthy where index_value < 1999
       )
       insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       )
       select
         'healthy-' || index_value, ?, 'screenshot', 'manual', 'ade-cli', null, null,
         'Healthy ' || index_value, null, ?, 'file', null, '{}', null, ?
       from healthy`,
      ["project-1", healthyUri, "2026-03-13T14:00:00.000Z"],
    );
    db.run(
      `insert into computer_use_artifacts(
         id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
         original_type, title, description, uri, storage_kind, mime_type, metadata_json,
         lane_id, created_at
       ) values (?, ?, 'screenshot', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', null, '{}', null, ?)`,
      ["old-broken", "project-1", "Old broken proof", "nowhere/old-broken.png", "2026-03-12T14:00:00.000Z"],
    );

    expect(broker.pruneBrokenArtifacts().deleted.map((entry) => entry.artifactId)).toEqual(["old-broken"]);
    expect(broker.listArtifacts({ artifactId: "healthy-0" })[0]?.availability).toBe("available");
  });

  it("refuses to promote files from the project secrets directory", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const secretsDir = path.join(projectRoot, ".daex", "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const secretPath = path.join(secretsDir, "api-keys.v1.bin");
    fs.writeFileSync(secretPath, "token", "utf8");

    expect(() =>
      broker.ingest({
        backend: { name: "ade-cli", style: "manual" },
        inputs: [{ kind: "console_logs", title: "Keys", path: secretPath }],
      }),
    ).toThrow(/not allowed as a proof source/);
  });

  // The import roots include the project root and every lane worktree, because
  // agents capture next to the code they are changing. That puts credential
  // files in the same directories as legitimate screenshots, and the artifact
  // store syncs to paired phones — so the file-type gate, not the root list, is
  // what keeps them out.
  it.each([
    [".env.local", "GEMINI_API_KEY=live-key"],
    ["ade.db", "sqlite"],
    ["ade.db-wal", "wal"],
    ["id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----"],
    ["server.pem", "-----BEGIN CERTIFICATE-----"],
  ])("refuses to import %s from an allowed root", (name, contents) => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const sensitivePath = path.join(projectRoot, name);
    fs.writeFileSync(sensitivePath, contents, "utf8");

    expect(() =>
      broker.ingest({
        backend: { name: "ade-cli", style: "manual" },
        inputs: [{ kind: "screenshot", title: "Proof", path: sensitivePath }],
      }),
    ).toThrow(/not importable as proof/);
    expect(broker.listArtifacts({ limit: 50 })).toHaveLength(0);
  });

  it("still imports real proof from the project root", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });
    const shotPath = path.join(projectRoot, "capture.png");
    fs.writeFileSync(shotPath, "png-bytes", "utf8");

    const result = await broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual" },
      inputs: [{ kind: "screenshot", title: "Proof", path: shotPath }],
    });

    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0].uri).toMatch(/^\.daex\/artifacts\/computer-use\//);
  });

  it.skipIf(!symlinksSupported)("rejects symlinked artifact paths that escape the project artifact directory", () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    const outsideDir = fs.mkdtempSync(path.join(process.cwd(), ".ade-computer-use-broker-outside-"));
    const outsideFile = path.join(outsideDir, "secret.txt");
    const artifactDir = path.join(projectRoot, ".daex", "artifacts");
    const symlinkPath = path.join(artifactDir, "linked-secret.txt");

    try {
      fs.mkdirSync(artifactDir, { recursive: true });
      fs.writeFileSync(outsideFile, "secret", "utf8");
      fs.symlinkSync(outsideFile, symlinkPath);

      expect(() =>
        broker.ingest({
          backend: {
            name: "agent-browser",
          },
          inputs: [
            {
              kind: "console_logs",
              title: "Linked artifact",
              path: symlinkPath,
            },
          ],
        }),
      ).toThrow(/outside allowed import roots/);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  describe("temp import roots", () => {
    it("allows both $TMPDIR and the /tmp symlink target on darwin", () => {
      // macOS os.tmpdir() is a per-user /var/folders path while agents write to
      // /tmp, which is a symlink to /private/tmp. Both spellings have to be
      // roots or a real screenshot in a real directory is rejected.
      const roots = resolveTempImportRoots({
        platform: "darwin",
        tmpdir: () => "/var/folders/xy/T",
        realpath: (candidate) => (candidate === "/tmp" ? "/private/tmp" : candidate),
      });

      expect(roots).toEqual(["/var/folders/xy/T", "/tmp", "/private/tmp"]);
    });

    it("keeps the literal /tmp root when it cannot be realpathed", () => {
      const roots = resolveTempImportRoots({
        platform: "linux",
        tmpdir: () => "/tmp",
        realpath: () => {
          throw new Error("ENOENT");
        },
      });

      // /tmp is os.tmpdir() on Linux, so the set collapses to one entry.
      expect(roots).toEqual(["/tmp"]);
    });

    it("adds nothing beyond os.tmpdir() on Windows", async () => {
      // %TEMP%/%TMP% are already os.tmpdir(); there is no /tmp to widen to.
      const roots = resolveTempImportRoots({
        platform: "win32",
        tmpdir: () => "C:\\Users\\dev\\AppData\\Local\\Temp",
        realpath: (candidate) => candidate,
      });

      expect(roots).toEqual([path.resolve("C:\\Users\\dev\\AppData\\Local\\Temp")]);
    });
  });

  // POSIX-only: the assertion is about the conventional `/tmp` staging root,
  // which Windows does not have. `skipIf` rather than a bare `return` so the
  // skip is reported instead of passing green.
  it.skipIf(process.platform === "win32")("imports proof staged in the conventional /tmp directory", async () => {
    const broker = createComputerUseArtifactBrokerService({
      db,
      projectId: "project-1",
      projectRoot,
      logger: createLogger(),
    });

    const stagedPath = path.join("/tmp", `ade-proof-roots-${Date.now()}.png`);
    fs.writeFileSync(stagedPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    try {
      const ingested = await broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual" },
        inputs: [{ kind: "screenshot", title: "Tmp proof", path: stagedPath }],
      });

      expect(ingested.artifacts[0]).toMatchObject({ kind: "screenshot", title: "Tmp proof" });
      expect(ingested.artifacts[0].uri).toMatch(/^\.daex\/artifacts\/computer-use\//);
    } finally {
      fs.rmSync(stagedPath, { force: true });
    }
  });

  /**
   * Some artifacts are filed for an index rather than for the proof drawer — a
   * scene still is a picture the transcript shows inline. The filter has to run
   * in the query, not over its result, or a page of stills pushes every proof
   * row out of a drawer listing.
   */
  describe("filtering by metadata kind", () => {
    async function seed() {
      const broker = createComputerUseArtifactBrokerService({
        db,
        projectId: "project-1",
        projectRoot,
        logger: createLogger(),
      });
      await broker.ingestAsync({
        backend: { name: "cto", style: "manual" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        inputs: [{ kind: "browser_verification", title: "Real proof", text: "{}" }],
      });
      await broker.ingestAsync({
        backend: { name: "scene", style: "manual" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        inputs: [{
          kind: "browser_verification",
          title: "A still",
          text: "{}",
          metadata: { kind: "scene_still", sceneScopeKey: "row-1" },
        }],
      });
      return broker;
    }

    it("excludes a tagged kind and keeps every untagged artifact", async () => {
      const broker = await seed();
      const listed = broker.listArtifacts({
        ownerKind: "chat_session",
        ownerId: "chat-1",
        excludeMetadataKind: "scene_still",
      });
      // `not in` is unknown against a null extract, so an untagged artifact —
      // which is nearly all of them — would vanish if the null were not spelled out.
      expect(listed.map((artifact) => artifact.title)).toEqual(["Real proof"]);
    });

    it("keeps only a tagged kind when asked for one", async () => {
      const broker = await seed();
      const listed = broker.listArtifacts({
        ownerKind: "chat_session",
        ownerId: "chat-1",
        metadataKind: "scene_still",
      });
      expect(listed.map((artifact) => artifact.title)).toEqual(["A still"]);
    });

    /**
     * `json_extract` RAISES on a malformed blob rather than answering null, and
     * this table is CRR-replicated: one bad row from any peer took the whole
     * listing down — and the proof drawer reads through it on every open.
     */
    it("survives a row whose metadata blob is not JSON at all", async () => {
      const broker = await seed();
      db.run("update computer_use_artifacts set metadata_json = '' where title = ?", ["Real proof"]);

      expect(broker.listArtifacts({
        ownerKind: "chat_session",
        ownerId: "chat-1",
        excludeMetadataKind: "scene_still",
      }).map((artifact) => artifact.title)).toEqual(["Real proof"]);
      expect(broker.listArtifacts({
        ownerKind: "chat_session",
        ownerId: "chat-1",
        metadataKind: "scene_still",
      }).map((artifact) => artifact.title)).toEqual(["A still"]);
    });

    it("applies the same filter to a read by id", async () => {
      const broker = await seed();
      const still = broker.listArtifacts({ metadataKind: "scene_still" })[0]!;
      expect(broker.listArtifacts({ artifactId: still.id })).toHaveLength(1);
      expect(broker.listArtifacts({ artifactId: still.id, excludeMetadataKind: "scene_still" }))
        .toHaveLength(0);
    });
  });

  describe("agent-browser probe", () => {
    const TTL_MS = 60_000;
    type ProbeCallback = (error: (Error & { code?: unknown }) | null) => void;
    const exitedWith = (code: number): Error & { code: number } =>
      Object.assign(new Error(`exited ${code}`), { code });
    const timedOut = (): Error =>
      Object.assign(new Error("timed out"), { code: null, killed: true, signal: "SIGTERM" });
    // A probe's answer lands a few promise hops after its callback. setImmediate runs after them.
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    const available = (broker: ReturnType<typeof createComputerUseArtifactBrokerService>) =>
      broker.getBackendStatus().backends.find((backend) => backend.name === "agent-browser")?.available;

    let now: number;
    let previousOffThread: string | undefined;
    let childProcess: typeof import("node:child_process");
    let actualChildProcess: typeof import("node:child_process");
    let createBroker: typeof createComputerUseArtifactBrokerService;
    /** Callbacks of the agent-browser probes started so far, oldest first. */
    let started: ProbeCallback[];
    /** How many agent-browser probes ran synchronously on this thread. */
    let syncProbes: number;

    beforeEach(async () => {
      previousOffThread = process.env.ADE_DISABLE_OFF_THREAD_SPAWN;
      // Probes run through execFile on this thread, where the mock can answer them.
      process.env.ADE_DISABLE_OFF_THREAD_SPAWN = "1";
      now = Date.parse("2026-10-18T12:00:00Z");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      // The probe cache is module state, so each test loads a fresh copy.
      vi.resetModules();
      childProcess = await import("node:child_process");
      actualChildProcess = await vi.importActual<typeof import("node:child_process")>("node:child_process");
      ({ createComputerUseArtifactBrokerService: createBroker } = await import("./computerUseArtifactBrokerService"));
      started = [];
      syncProbes = 0;
      vi.mocked(childProcess.execFile).mockImplementation((((_file: string, args: readonly string[], _options: unknown, callback: ProbeCallback) => {
        if (args.some((arg) => arg.includes("agent-browser"))) started.push(callback);
        else callback(exitedWith(1));
        return undefined;
      }) as any));
      // The synchronous probe answers the same way the async one does: installed.
      vi.mocked(childProcess.spawnSync).mockImplementation((((_file: string, args: readonly string[]) => {
        if (!args.some((arg) => arg.includes("agent-browser"))) return { status: 1 };
        syncProbes += 1;
        return { status: 0 };
      }) as any));
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.mocked(childProcess.execFile).mockImplementation(actualChildProcess.execFile);
      vi.mocked(childProcess.spawnSync).mockImplementation(actualChildProcess.spawnSync);
      if (previousOffThread === undefined) delete process.env.ADE_DISABLE_OFF_THREAD_SPAWN;
      else process.env.ADE_DISABLE_OFF_THREAD_SPAWN = previousOffThread;
    });

    it.each([
      { outcome: "has not answered yet", settle: null },
      { outcome: "timed out", settle: timedOut() },
      { outcome: "could not start", settle: Object.assign(new Error("spawn sh ENOENT"), { code: "ENOENT" }) },
    ])("a read after a first probe that $outcome probes once on this thread and reports that answer", async ({ settle }) => {
      const broker = createBroker({ db, projectId: "project-1", projectRoot, logger: createLogger() });
      expect(started).toHaveLength(1);
      if (settle) {
        // A probe that gives no answer caches nothing, so the read below probes for itself.
        started[0]!(settle);
        await flush();
      }

      expect(available(broker)).toBe(true);
      expect(syncProbes).toBe(1);
      expect(started).toHaveLength(1);

      expect(available(broker)).toBe(true);
      expect(syncProbes).toBe(1);
      expect(started).toHaveLength(1);

      if (!settle) {
        // The first probe started before the read's own probe, so its late answer is older and must not replace it.
        started[0]!(exitedWith(1));
        await flush();
        expect(available(broker)).toBe(true);
      }
    });

    it("a warm read never probes on this thread, and a read past the TTL starts one background refresh that later reads join", async () => {
      const broker = createBroker({ db, projectId: "project-1", projectRoot, logger: createLogger() });
      started[0]!(null);
      await flush();

      expect(available(broker)).toBe(true);
      expect(syncProbes).toBe(0);
      expect(started).toHaveLength(1);

      vi.setSystemTime(now + TTL_MS);
      // The stale answer is returned at once. The refresh runs off this thread, and the second read joins it.
      expect(available(broker)).toBe(true);
      expect(available(broker)).toBe(true);
      expect(syncProbes).toBe(0);
      expect(started).toHaveLength(2);
    });

    it.each([
      { previous: "installed", firstAnswer: null, expected: true },
      { previous: "missing", firstAnswer: exitedWith(1), expected: false },
    ])("a refresh that times out keeps the $previous answer, and the next call retries at once", async ({ firstAnswer, expected }) => {
      const broker = createBroker({ db, projectId: "project-1", projectRoot, logger: createLogger() });
      started[0]!(firstAnswer);
      await flush();
      expect(available(broker)).toBe(expected);

      vi.setSystemTime(now + TTL_MS);
      expect(available(broker)).toBe(expected);
      expect(started).toHaveLength(2);
      started[1]!(timedOut());
      await flush();

      // A timeout says nothing about the tool, so the last answer stands.
      expect(available(broker)).toBe(expected);
      // The next call retries at once, instead of waiting out another TTL.
      expect(started).toHaveLength(3);
      expect(syncProbes).toBe(0);
    });

    it("an answer that changes is seen within one TTL plus one call", async () => {
      const broker = createBroker({ db, projectId: "project-1", projectRoot, logger: createLogger() });
      started[0]!(exitedWith(1));
      await flush();
      expect(available(broker)).toBe(false);

      vi.setSystemTime(now + TTL_MS);
      // The stale answer is returned at once, and the refresh it starts is the one call.
      expect(available(broker)).toBe(false);
      started[1]!(null);
      await flush();
      expect(available(broker)).toBe(true);
    });
  });
});

describe("proof provenance", () => {
  function createLogger() {
    return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as any;
  }

  const MAC_EPOCH_OFFSET = 2_082_844_800;

  function box(type: string, payload: Buffer): Buffer {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + payload.length, 0);
    header.write(type, 4, "latin1");
    return Buffer.concat([header, payload]);
  }

  /** A tiny MP4 whose mvhd says it was made at `createdAt` (null writes 0). */
  function mp4Bytes(createdAt: Date | null, filler = 0): Buffer {
    const mvhd = Buffer.alloc(100);
    mvhd.writeUInt32BE(createdAt ? createdAt.getTime() / 1000 + MAC_EPOCH_OFFSET : 0, 4);
    return Buffer.concat([
      box("ftyp", Buffer.from("isom\0\0\0\0", "latin1")),
      box("mdat", Buffer.alloc(256, filler)),
      box("moov", box("mvhd", mvhd)),
    ]);
  }

  function sha256(bytes: Buffer): string {
    return createHash("sha256").update(bytes).digest("hex");
  }

  describe("computerUseArtifactBroker proof provenance", () => {
    let projectRoot: string;
    let db: AdeDb;
    let turnStartedAt: string | null;

    beforeEach(async () => {
      projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ade-proof-provenance-")));
      db = await openFreshKvDb(path.join(projectRoot, ".ade.db"), createLogger());
      db.run(
        `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
         values (?, ?, ?, ?, ?, ?)`,
        ["project-1", projectRoot, "ADE", "main", "2026-09-23T00:00:00.000Z", "2026-09-23T00:00:00.000Z"],
      );
      turnStartedAt = null;
    });

    afterEach(() => {
      db.close();
      fs.rmSync(projectRoot, { recursive: true, force: true });
    });

    const makeBroker = () => {
      const broker = createComputerUseArtifactBrokerService({
        db,
        projectId: "project-1",
        projectRoot,
        logger: createLogger(),
      });
      broker.setChatTurnStartResolver(() => turnStartedAt);
      return broker;
    };

    const writeCacheFile = (name: string, bytes: Buffer): string => {
      const dir = path.join(projectRoot, ".daex", "cache");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      fs.writeFileSync(file, bytes);
      return file;
    };

    const attach = (broker: ReturnType<typeof makeBroker>, file: string, title: string) => broker.ingestAsync({
      backend: { name: "ade-cli", style: "manual", toolName: "proof attach" },
      owners: [{ kind: "chat_session", id: "chat-1" }],
      inputs: [{ kind: "video_recording", title, path: file }],
    });

    const storedFiles = (): string[] => {
      const dir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    };

    it("stamps an attach with its source, hash, and size", async () => {
      const bytes = mp4Bytes(null, 1);
      const result = await attach(makeBroker(), writeCacheFile("a.mp4", bytes), "First");
      expect(result.artifacts[0]!.metadata).toMatchObject({
        proofSource: "attached",
        contentSha256: sha256(bytes),
        contentBytes: bytes.length,
      });
      expect(result.warnings).toBeUndefined();
    });

    it("refuses a renamed copy of existing proof and names the earlier one", async () => {
      const broker = makeBroker();
      const bytes = mp4Bytes(null, 2);
      const earlier = await attach(broker, writeCacheFile("google-search.mp4", bytes), "Google search");
      const earlierId = earlier.artifacts[0]!.id;
      const before = storedFiles().length;

      const refusal = attach(broker, writeCacheFile("safari-reddit-search.mp4", bytes), "Safari Reddit search");
      await expect(refusal).rejects.toThrow(/^PROOF_DUPLICATE: Same bytes as "Google search"/);
      // The refusal hands back the earlier proof's citation, so a caller can
      // show the shot that is already filed instead of attaching it again.
      await expect(refusal).rejects.toThrow(`cite: ![Google search](ade-proof://${earlierId})`);
      // The staged copy of the refused file is removed, and no row is written.
      expect(storedFiles()).toHaveLength(before);
      expect(broker.listArtifacts({})).toHaveLength(1);
    });

    it("accepts different bytes", async () => {
      const broker = makeBroker();
      await attach(broker, writeCacheFile("one.mp4", mp4Bytes(null, 3)), "One");
      await attach(broker, writeCacheFile("two.mp4", mp4Bytes(null, 4)), "Two");
      expect(broker.listArtifacts({})).toHaveLength(2);
    });

    it("stamps the owning chat's turn id and drops one a caller puts in its metadata", async () => {
      const broker = makeBroker();
      broker.setChatTurnIdResolver((sessionId) => (sessionId === "chat-1" ? "turn-42" : null));
      const result = await broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual", toolName: "proof attach" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        inputs: [{
          kind: "video_recording",
          title: "Clip",
          path: writeCacheFile("tagged.mp4", mp4Bytes(null, 30)),
          metadata: { turnId: "caller-forged" },
        }],
      });
      expect(result.artifacts[0]!.metadata.turnId).toBe("turn-42");
    });

    it("leaves proof untagged when the owning chat has no current turn", async () => {
      const result = await attach(makeBroker(), writeCacheFile("untagged.mp4", mp4Bytes(null, 31)), "Untagged");
      expect(result.artifacts[0]!.metadata.turnId).toBeUndefined();
    });

    it("links proof to a PR once, keeping the first comment URL when posted again", async () => {
      const broker = makeBroker();
      const ingested = await attach(broker, writeCacheFile("pr.mp4", mp4Bytes(null, 32)), "PR proof");
      const artifactId = ingested.artifacts[0]!.id;
      const prUrl = "https://github.com/owner/repo/pull/12";

      broker.linkArtifactsToPullRequest({
        artifactIds: [artifactId],
        prUrl,
        commentUrl: `${prUrl}#issuecomment-1`,
      });
      const again = broker.linkArtifactsToPullRequest({
        artifactIds: [artifactId],
        prUrl,
        commentUrl: `${prUrl}#issuecomment-2`,
      });

      const links = again[0]!.links.filter((link) => link.ownerKind === "github_pr");
      expect(links).toHaveLength(1);
      expect(links[0]!.ownerId).toBe(prUrl);
      expect(links[0]!.metadata).toMatchObject({ commentUrl: `${prUrl}#issuecomment-1` });
    });

    it("refuses the same bytes twice in one call", async () => {
      const bytes = mp4Bytes(null, 5);
      const broker = makeBroker();
      await expect(broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual" },
        inputs: [
          { kind: "video_recording", title: "A", path: writeCacheFile("x.mp4", bytes) },
          { kind: "video_recording", title: "B", path: writeCacheFile("y.mp4", bytes) },
        ],
      })).rejects.toThrow(/PROOF_DUPLICATE: Same bytes as "A"/);
      expect(broker.listArtifacts({})).toHaveLength(0);
    });

    it("does not block ADE's own recorder, and records its start and stop", async () => {
      const broker = makeBroker();
      const bytes = mp4Bytes(null, 6);
      await attach(broker, writeCacheFile("first.mp4", bytes), "First");
      const recorded = await broker.ingestAsync({
        backend: { name: "apple-device", style: "local_fallback", toolName: "apple_record" },
        provenance: {
          source: "ade-recorder",
          recordedFrom: "2026-09-23T10:24:00.000Z",
          recordedTo: "2026-09-23T10:25:10.000Z",
        },
        inputs: [{ kind: "video_recording", title: "Recorder", path: writeCacheFile("rec.mp4", bytes) }],
      });
      expect(recorded.artifacts[0]!.metadata).toMatchObject({
        proofSource: "ade-recorder",
        recordedFrom: "2026-09-23T10:24:00.000Z",
        recordedTo: "2026-09-23T10:25:10.000Z",
        contentSha256: sha256(bytes),
      });
    });

    it("stamps ade-capture and ignores a caller's own provenance claims", async () => {
      const broker = makeBroker();
      const capture = await broker.ingestAsync({
        backend: { name: "apple-device", toolName: "apple_screenshot" },
        provenance: { source: "ade-capture" },
        inputs: [{ kind: "screenshot", title: "Shot", path: writeCacheFile("shot.png", Buffer.from("png-1")) }],
      });
      expect(capture.artifacts[0]!.metadata.proofSource).toBe("ade-capture");
      expect(capture.artifacts[0]!.metadata.recordedFrom).toBeUndefined();

      const spoofed = await broker.ingestAsync({
        backend: { name: "ade-cli" },
        inputs: [{
          kind: "screenshot",
          title: "Spoof",
          path: writeCacheFile("spoof.png", Buffer.from("png-2")),
          metadata: { proofSource: "ade-recorder", recordedBeforeRequest: false, contentSha256: "abc", note: "kept" },
        }],
      });
      expect(spoofed.artifacts[0]!.metadata).toMatchObject({ proofSource: "attached", note: "kept" });
      expect(spoofed.artifacts[0]!.metadata.contentSha256).toBe(sha256(Buffer.from("png-2")));
    });

    it("hashes an older row with no stored hash only when its size matches", async () => {
      const broker = makeBroker();
      const legacyDir = path.join(projectRoot, ".daex", "artifacts", "computer-use");
      fs.mkdirSync(legacyDir, { recursive: true });
      const bytes = mp4Bytes(null, 7);
      fs.writeFileSync(path.join(legacyDir, "legacy-same.mp4"), bytes);
      fs.writeFileSync(path.join(legacyDir, "legacy-other.mp4"), Buffer.concat([bytes, Buffer.from("x")]));
      const insertLegacy = (id: string, file: string, title: string) => db.run(
        `insert into computer_use_artifacts(
           id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
           original_type, title, description, uri, storage_kind, mime_type, metadata_json, lane_id, created_at
         ) values (?, 'project-1', 'video_recording', 'manual', 'ade-cli', null, null, ?, null, ?, 'file', 'video/mp4', '{}', null, ?)`,
        [id, title, `.daex/artifacts/computer-use/${file}`, "2026-09-23T05:19:00.000Z"],
      );
      insertLegacy("legacy-other", "legacy-other.mp4", "Other size");
      insertLegacy("legacy-same", "legacy-same.mp4", "Old recording");

      await expect(attach(broker, writeCacheFile("copy.mp4", bytes), "Copy"))
        .rejects.toThrow(/PROOF_DUPLICATE: Same bytes as "Old recording"/);
      const readMeta = (id: string) => JSON.parse(db.get<{ metadata_json: string }>(
        "select metadata_json from computer_use_artifacts where id = ?",
        [id],
      )!.metadata_json);
      // The matching row was hashed and the hash kept; the other size never was.
      expect(readMeta("legacy-same")).toMatchObject({ contentSha256: sha256(bytes), contentBytes: bytes.length });
      expect(readMeta("legacy-other").contentSha256).toBeUndefined();
    });

    it("refuses a copy of an Apple recording that never reached the drawer", async () => {
      const broker = makeBroker();
      const laneDir = path.join(projectRoot, ".daex", "artifacts", "apple-recordings", "lane-1");
      fs.mkdirSync(laneDir, { recursive: true });
      const bytes = mp4Bytes(null, 8);
      fs.writeFileSync(path.join(laneDir, "rec-1.mp4"), bytes);
      fs.writeFileSync(path.join(laneDir, "rec-1.json"), JSON.stringify({
        id: "rec-1",
        label: "Simulator recording · iPhone · 0:12",
        startedAt: "2026-09-23T05:19:00.000Z",
        proofArtifactId: null,
      }));
      await expect(attach(broker, writeCacheFile("safari.mp4", bytes), "Safari"))
        .rejects.toThrow(/PROOF_DUPLICATE: Same bytes as "Simulator recording · iPhone · 0:12"/);
    });

    it("attaches an Apple recording whose filing failed, in place, without calling it a copy of itself", async () => {
      const broker = makeBroker();
      const laneDir = path.join(projectRoot, ".daex", "artifacts", "apple-recordings", "lane-1");
      fs.mkdirSync(laneDir, { recursive: true });
      const bytes = mp4Bytes(null, 15);
      const recording = path.join(laneDir, "rec-2.mp4");
      fs.writeFileSync(recording, bytes);
      fs.writeFileSync(path.join(laneDir, "rec-2.json"), JSON.stringify({
        id: "rec-2",
        label: "Simulator recording · iPhone · 0:09",
        startedAt: "2026-09-23T05:19:00.000Z",
        proofArtifactId: null,
      }));
      const result = await attach(broker, recording, "Checkout flow");
      expect(result.artifacts[0]!.uri).toBe(".daex/artifacts/apple-recordings/lane-1/rec-2.mp4");
      expect(result.artifacts[0]!.metadata).toMatchObject({ contentSha256: sha256(bytes), contentBytes: bytes.length });
      // A copy of it is still refused.
      await expect(attach(broker, writeCacheFile("copy-of-rec.mp4", bytes), "Copy"))
        .rejects.toThrow(/PROOF_DUPLICATE: Same bytes as "Checkout flow"/);
    });

    it("does not hash ADE's own recording at filing time, but still catches a later copy of it", async () => {
      const broker = makeBroker();
      const laneDir = path.join(projectRoot, ".daex", "artifacts", "apple-recordings", "lane-1");
      fs.mkdirSync(laneDir, { recursive: true });
      const bytes = mp4Bytes(null, 16);
      const recording = path.join(laneDir, "rec-3.mp4");
      fs.writeFileSync(recording, bytes);
      const filed = await broker.ingestAsync({
        backend: { name: "apple-device", style: "local_fallback", toolName: "apple_record" },
        owners: [{ kind: "lane", id: "lane-1" }],
        provenance: { source: "ade-recorder" },
        inputs: [{ kind: "video_recording", title: "Recorder", path: recording }],
      });
      expect(filed.artifacts[0]!.metadata.contentSha256).toBeUndefined();
      expect(filed.artifacts[0]!.metadata.contentBytes).toBe(bytes.length);
      // The streamed attach finds it by size, hashes it once, and refuses the copy.
      await expect(broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual", toolName: "proof attach" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        inputs: [{ kind: "video_recording", title: "Copy", path: writeCacheFile("rec-copy.mp4", bytes) }],
      })).rejects.toThrow(/PROOF_DUPLICATE: Same bytes as "Recorder"/);
      expect(storedFiles()).toHaveLength(0);
    });

    it("streams the hash of an attached file already in the store", async () => {
      const broker = makeBroker();
      const dir = path.join(projectRoot, ".daex", "artifacts", "manual");
      fs.mkdirSync(dir, { recursive: true });
      const bytes = mp4Bytes(null, 17);
      fs.writeFileSync(path.join(dir, "clip.mp4"), bytes);
      const result = await broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual", toolName: "proof attach" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        inputs: [{ kind: "video_recording", title: "Clip", path: path.join(dir, "clip.mp4") }],
      });
      expect(result.artifacts[0]!.metadata).toMatchObject({ contentSha256: sha256(bytes), contentBytes: bytes.length });
    });

    it("files a capture whose bytes changed after ADE hashed them as an attach", async () => {
      const broker = makeBroker();
      const bytes = mp4Bytes(null, 18);
      await attach(broker, writeCacheFile("earlier.mp4", bytes), "Earlier");
      const capture = (file: string, capturedSha256: string[]) => broker.ingestAsync({
        backend: { name: "ade-cli", style: "manual", toolName: "proof attach" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        provenance: { source: "ade-recorder", refuseDuplicates: false, flagOlderMedia: true, capturedSha256 },
        inputs: [{ kind: "video_recording", title: "Capture", path: file }],
      });

      const fresh = mp4Bytes(null, 19);
      const kept = await capture(writeCacheFile("fresh.mp4", fresh), [sha256(fresh)]);
      expect(kept.artifacts[0]!.metadata).toMatchObject({ proofSource: "ade-recorder", contentSha256: sha256(fresh) });
      // Old proof swapped in after the registry hashed the capture: an attach, so the duplicate check runs.
      await expect(capture(writeCacheFile("swapped.mp4", bytes), [sha256(mp4Bytes(null, 20))]))
        .rejects.toThrow(/PROOF_DUPLICATE: Same bytes as "Earlier"/);
      const other = mp4Bytes(null, 21);
      const downgraded = await capture(writeCacheFile("other.mp4", other), [sha256(mp4Bytes(null, 22))]);
      expect(downgraded.artifacts[0]!.metadata.proofSource).toBe("attached");
    });

    it("never hashes a stored file on the calling thread: the sync door sends that attach to ingestAsync", () => {
      const broker = makeBroker();
      const dir = path.join(projectRoot, ".daex", "artifacts", "manual");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "in-place.mp4"), mp4Bytes(null, 23));
      expect(() => broker.ingest({
        backend: { name: "ade-cli", style: "manual", toolName: "proof attach" },
        owners: [{ kind: "chat_session", id: "chat-1" }],
        inputs: [{ kind: "video_recording", title: "Clip", path: path.join(dir, "in-place.mp4") }],
      })).toThrow(/ingestAsync/);
      expect(broker.listArtifacts({})).toHaveLength(0);
    });

    describe("age of an attached video", () => {
      const turn = new Date("2026-09-23T10:00:00.000Z");

      it("flags a video made before the chat's turn started, and warns", async () => {
        turnStartedAt = turn.toISOString();
        const made = new Date(turn.getTime() - 5 * 60 * 60 * 1000);
        const result = await attach(makeBroker(), writeCacheFile("old.mp4", mp4Bytes(made, 9)), "Old");
        expect(result.artifacts[0]!.metadata).toMatchObject({
          mediaCreatedAt: made.toISOString(),
          recordedBeforeRequest: true,
        });
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings![0]).toMatch(
          /^This video was recorded at .+, before this request\. It will be marked as older in the proof drawer\.$/,
        );
      });

      it("does not flag a video made after the turn started, or within the slack", async () => {
        turnStartedAt = turn.toISOString();
        const broker = makeBroker();
        const after = await attach(broker, writeCacheFile("new.mp4", mp4Bytes(new Date(turn.getTime() + 30_000), 10)), "New");
        expect(after.artifacts[0]!.metadata.recordedBeforeRequest).toBeUndefined();
        expect(after.artifacts[0]!.metadata.mediaCreatedAt).toBe(new Date(turn.getTime() + 30_000).toISOString());
        const slack = await attach(broker, writeCacheFile("slack.mp4", mp4Bytes(new Date(turn.getTime() - 30_000), 11)), "Slack");
        expect(slack.artifacts[0]!.metadata.recordedBeforeRequest).toBeUndefined();
        expect(after.warnings).toBeUndefined();
      });

      it("does not flag an unknown creation time or a chat with no turn", async () => {
        turnStartedAt = turn.toISOString();
        const unknown = await attach(makeBroker(), writeCacheFile("zero.mp4", mp4Bytes(null, 12)), "Zero");
        expect(unknown.artifacts[0]!.metadata.mediaCreatedAt).toBeUndefined();
        expect(unknown.artifacts[0]!.metadata.recordedBeforeRequest).toBeUndefined();

        turnStartedAt = null;
        const noTurn = await attach(makeBroker(), writeCacheFile("noturn.mp4", mp4Bytes(new Date("2020-01-01T00:00:00Z"), 13)), "No turn");
        expect(noTurn.artifacts[0]!.metadata.recordedBeforeRequest).toBeUndefined();
      });

      it("never flags ADE's own recorder", async () => {
        turnStartedAt = turn.toISOString();
        const result = await makeBroker().ingestAsync({
          backend: { name: "apple-device", toolName: "apple_record" },
          owners: [{ kind: "chat_session", id: "chat-1" }],
          provenance: { source: "ade-recorder" },
          inputs: [{
            kind: "video_recording",
            title: "Recorder",
            path: writeCacheFile("rec-old.mp4", mp4Bytes(new Date(turn.getTime() - 3_600_000), 14)),
          }],
        });
        expect(result.artifacts[0]!.metadata.recordedBeforeRequest).toBeUndefined();
        expect(result.warnings).toBeUndefined();
      });
    });
  });
});

describe("mp4 creation time", () => {
  const MAC_EPOCH_OFFSET = 2_082_844_800;
  const CREATED = new Date("2026-09-23T05:19:00.000Z");
  const CREATED_MAC_SECONDS = CREATED.getTime() / 1000 + MAC_EPOCH_OFFSET;

  function box(type: string, payload: Buffer): Buffer {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + payload.length, 0);
    header.write(type, 4, "latin1");
    return Buffer.concat([header, payload]);
  }

  function largeBox(type: string, payload: Buffer): Buffer {
    const header = Buffer.alloc(16);
    header.writeUInt32BE(1, 0);
    header.write(type, 4, "latin1");
    header.writeBigUInt64BE(BigInt(16 + payload.length), 8);
    return Buffer.concat([header, payload]);
  }

  function mvhdV0(seconds: number): Buffer {
    const payload = Buffer.alloc(100);
    payload.writeUInt8(0, 0);
    payload.writeUInt32BE(seconds, 4);
    payload.writeUInt32BE(seconds, 8);
    return box("mvhd", payload);
  }

  function mvhdV1(seconds: bigint): Buffer {
    const payload = Buffer.alloc(112);
    payload.writeUInt8(1, 0);
    payload.writeBigUInt64BE(seconds, 4);
    payload.writeBigUInt64BE(seconds, 12);
    return box("mvhd", payload);
  }

  const ftyp = box("ftyp", Buffer.from("isom\0\0\0\0isomiso2", "latin1"));

  function readerFor(bytes: Buffer) {
    const reads: Array<{ position: number; length: number }> = [];
    const read = (position: number, length: number) => {
      reads.push({ position, length });
      return bytes.subarray(position, Math.min(bytes.length, position + length));
    };
    return { read, reads };
  }

  describe("readMp4CreationTime", () => {
    it("reads a version 0 mvhd (32-bit seconds since 1904)", () => {
      const file = Buffer.concat([ftyp, box("moov", mvhdV0(CREATED_MAC_SECONDS))]);
      const { read } = readerFor(file);
      expect(readMp4CreationTime(read, file.length)?.toISOString()).toBe(CREATED.toISOString());
    });

    it("reads a version 1 mvhd (64-bit seconds)", () => {
      const file = Buffer.concat([ftyp, box("moov", mvhdV1(BigInt(CREATED_MAC_SECONDS)))]);
      const { read } = readerFor(file);
      expect(readMp4CreationTime(read, file.length)?.toISOString()).toBe(CREATED.toISOString());
    });

    it("finds moov after a large mdat by seeking, without reading the media", () => {
      const mdat = box("mdat", Buffer.alloc(2_000_000, 7));
      const file = Buffer.concat([ftyp, mdat, box("moov", Buffer.concat([box("udta", Buffer.alloc(4)), mvhdV0(CREATED_MAC_SECONDS)]))]);
      const { read, reads } = readerFor(file);
      expect(readMp4CreationTime(read, file.length)?.toISOString()).toBe(CREATED.toISOString());
      const bytesRead = reads.reduce((sum, entry) => sum + entry.length, 0);
      expect(bytesRead).toBeLessThan(200);
    });

    it("walks past a box with a 64-bit largesize", () => {
      const mdat = largeBox("mdat", Buffer.alloc(64, 1));
      const file = Buffer.concat([ftyp, mdat, box("moov", mvhdV0(CREATED_MAC_SECONDS))]);
      const { read } = readerFor(file);
      expect(readMp4CreationTime(read, file.length)?.toISOString()).toBe(CREATED.toISOString());
    });

    it("accepts a moov that uses size 0 to run to the end of the file", () => {
      const moov = box("moov", mvhdV0(CREATED_MAC_SECONDS));
      moov.writeUInt32BE(0, 0);
      const file = Buffer.concat([ftyp, moov]);
      const { read } = readerFor(file);
      expect(readMp4CreationTime(read, file.length)?.toISOString()).toBe(CREATED.toISOString());
    });

    it("treats a zero creation time as unknown", () => {
      const file = Buffer.concat([ftyp, box("moov", mvhdV0(0))]);
      const { read } = readerFor(file);
      expect(readMp4CreationTime(read, file.length)).toBeNull();
    });

    it("returns null when there is no moov or no mvhd", () => {
      const noMoov = Buffer.concat([ftyp, box("mdat", Buffer.alloc(32))]);
      expect(readMp4CreationTime(readerFor(noMoov).read, noMoov.length)).toBeNull();
      const noMvhd = Buffer.concat([ftyp, box("moov", box("trak", Buffer.alloc(16)))]);
      expect(readMp4CreationTime(readerFor(noMvhd).read, noMvhd.length)).toBeNull();
    });

    it("returns null for a truncated file instead of throwing", () => {
      const whole = Buffer.concat([ftyp, box("moov", mvhdV0(CREATED_MAC_SECONDS))]);
      const cutInsideMvhd = whole.subarray(0, ftyp.length + 8 + 8 + 4);
      expect(readMp4CreationTime(readerFor(cutInsideMvhd).read, cutInsideMvhd.length)).toBeNull();
      const cutInsideHeader = whole.subarray(0, 5);
      expect(readMp4CreationTime(readerFor(cutInsideHeader).read, cutInsideHeader.length)).toBeNull();
    });

    it("stops on a corrupt box size instead of looping", () => {
      const corrupt = Buffer.concat([ftyp, box("free", Buffer.alloc(4))]);
      corrupt.writeUInt32BE(3, ftyp.length);
      expect(readMp4CreationTime(readerFor(corrupt).read, corrupt.length)).toBeNull();
    });
  });

  describe("readMp4CreationTimeFromFile", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it("reads the creation time from disk and is null for a missing file", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-mvhd-"));
      dirs.push(dir);
      const file = path.join(dir, "clip.mp4");
      fs.writeFileSync(file, Buffer.concat([ftyp, box("mdat", Buffer.alloc(4096)), box("moov", mvhdV1(BigInt(CREATED_MAC_SECONDS)))]));
      expect(readMp4CreationTimeFromFile(file)?.toISOString()).toBe(CREATED.toISOString());
      expect(readMp4CreationTimeFromFile(path.join(dir, "missing.mp4"))).toBeNull();
    });

    it("knows which extensions are ISO media", () => {
      expect(isIsoMediaExtension("mp4")).toBe(true);
      expect(isIsoMediaExtension(".MOV")).toBe(true);
      expect(isIsoMediaExtension("webm")).toBe(false);
    });
  });
});
