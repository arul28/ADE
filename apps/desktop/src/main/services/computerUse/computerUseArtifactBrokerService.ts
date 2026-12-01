import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ComputerUseArtifactAvailability,
  ComputerUseArtifactBrokenRecord,
  ComputerUseArtifactDeleteArgs,
  ComputerUseArtifactDeleteOutcome,
  ComputerUseArtifactDeleteResult,
  ComputerUseArtifactIngestionRequest,
  ComputerUseArtifactIngestionResult,
  ComputerUseArtifactInput,
  ComputerUseArtifactKind,
  ComputerUseArtifactLink,
  ComputerUseArtifactListArgs,
  ComputerUseArtifactMetadataKind,
  ComputerUseArtifactOwner,
  ComputerUseArtifactRecord,
  ComputerUseArtifactReviewArgs,
  ComputerUseArtifactReviewState,
  ComputerUseArtifactView,
  ComputerUseBackendStyle,
  ComputerUseBackendStatus,
  ComputerUseExternalBackendStatus,
  ComputerUseArtifactWorkflowState,
  ComputerUseEventPayload,
} from "../../../shared/types";
import { createArtifactDisplayCopies, type ArtifactDisplayCopies } from "./artifactDisplayCopy";
import { PROOF_LISTING_ARTIFACT_FILTER, SCENE_STILL_METADATA_KIND } from "../../../shared/types/computerUseArtifacts";
import { resolveAdeLayout } from "../../../shared/adeLayout";
import { pathsEqual } from "../shared/pathCompare";
import { normalizeComputerUseArtifactKind } from "../../../shared/proofArtifacts";
import {
  PROOF_PROVENANCE_METADATA_KEYS,
  hasDrawerOwner,
  type ComputerUseProofSource,
} from "../../../shared/proofProvenance";
import type { Logger } from "../logging/logger";
import type { AdeDb } from "../state/kvDb";
import type { SqlValue } from "../state/kvDb";
import {
  fileExists,
  isEnoentError,
  isRecord,
  nowIso,
  resolvePathWithinRoot,
  safeJsonParse,
  toOptionalString,
  writeTextAtomic,
} from "../shared/utils";
import { commandExistsCached, prewarmCommandExists } from "../ai/utils";
import { readArtifactByteRange } from "./artifactByteRange";
import { AdeExpectedError, expectedErrorKind } from "../../../shared/expectedError";
import { createComputerUseArtifactPath, getLocalComputerUseCapabilities, toProjectArtifactUri } from "./localComputerUse";
import { isStreamableArtifactFile, knownArtifactMimeType } from "./artifactStreamProtocol";
import {
  createProofFingerprintJudge,
  hashFile,
  type AttachPolicy,
  type ContentFingerprint,
} from "./proofFingerprint";
import { BRAND } from "../../../shared/brand";
import { markFeatureFound } from "../onboarding/featureFound";

type StoredArtifactRow = {
  id: string;
  artifact_kind: string;
  backend_style: string;
  backend_name: string;
  source_tool_name: string | null;
  original_type: string | null;
  title: string;
  description: string | null;
  uri: string;
  storage_kind: string;
  mime_type: string | null;
  metadata_json: string;
  lane_id: string | null;
  created_at: string;
};

const ARTIFACT_SELECT_COLUMNS = `
  id, artifact_kind, backend_style, backend_name, source_tool_name,
  original_type, title, description, uri, storage_kind, mime_type,
  metadata_json, lane_id, created_at
`;

const DEFAULT_REVIEW_STATE: ComputerUseArtifactReviewState = "accepted";
const DEFAULT_WORKFLOW_STATE: ComputerUseArtifactWorkflowState = "evidence_only";
const ARTIFACT_PREVIEW_SIZE_CAP = 10 * 1024 * 1024;
type ComputerUseArtifactRecordInsert = Omit<ComputerUseArtifactRecord, "id" | "createdAt" | "backendStyle"> & {
  backendStyle?: ComputerUseBackendStyle | null;
};

type ResolvedStoredArtifact = {
  uri: string;
  storageKind: "file" | "url";
  mimeType: string | null;
  stagedFilePath: string | null;
  /** Where the stored bytes live on disk, when they live in the store. */
  storedFilePath: string | null;
  /** True when the bytes came from a file the caller named, not inline text. */
  fromCallerFile: boolean;
  /** Filled while copying, so an imported file is read once. */
  fingerprint: ContentFingerprint | null;
};

/** An input's own metadata, minus the keys only the broker may stamp. */
function callerMetadata(metadata: unknown): Record<string, unknown> {
  if (!isRecord(metadata)) return {};
  const next: Record<string, unknown> = { ...metadata };
  for (const key of PROOF_PROVENANCE_METADATA_KEYS) delete next[key];
  return next;
}

function validIsoOrNull(value: unknown): string | null {
  const text = toOptionalString(value);
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

type RecoverableSourceResolution =
  | { status: "found"; path: string }
  | { status: "missing" }
  | { status: "ambiguous"; paths: string[] };

type StoredLinkRow = {
  id: string;
  artifact_id: string;
  owner_kind: string;
  owner_id: string;
  relation: string;
  metadata_json: string | null;
  created_at: string;
};

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isAllowedExternalArtifactSource(
  absolutePath: string,
  roots: string[],
): boolean {
  return roots.some((root) => {
    try {
      resolvePathWithinRoot(root, absolutePath);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Agents hit this rejection with a plausible-looking path, so the message has
 * to name the legal roots — an agent that only sees "outside allowed import
 * roots" re-runs the same command with the same path. The temp conventions are
 * roots now, so the remaining common cause is a file written somewhere else
 * entirely, e.g. `~/Desktop`.
 *
 * The temp hint is platform-specific because the roots are: `resolveTempImportRoots`
 * adds `/tmp` only off Windows, and `$TMPDIR` is not the Windows spelling. A
 * Windows agent told to copy its file into `/tmp` retries and fails again.
 */
function outsideImportRootsError(absolutePath: string, roots: string[]): Error {
  const unique = Array.from(new Set(roots.map((root) => root.trim()).filter(Boolean)));
  const tempHint = process.platform === "win32"
    ? "the OS temp dir %TEMP% qualifies"
    : "the OS temp dir $TMPDIR and /tmp both qualify";
  // The caller's path (ADE-BRAIN-8S): the answer says where to copy it.
  return new AdeExpectedError(
    `Artifact path is outside allowed import roots: ${absolutePath}. `
    + `Allowed roots: ${unique.join(", ")}. `
    + `Copy the file into one of them (${tempHint}) and retry.`,
    "user",
  );
}

/**
 * Paths an agent may read but must never be able to copy into the artifact
 * store — artifacts are previewed in the renderer and synced to paired phones,
 * so promoting a secrets blob into one is an exfiltration path.
 */
/**
 * Realpaths both sides before comparing. A lexical check is bypassable with one
 * `ln -s`: a directory symlink inside an allowed root that points at the secrets
 * dir would fail this test and then pass the allow-list, which realpaths. The
 * deny-list is the exfiltration barrier, so it has to be at least as strict as
 * the check it guards.
 */
function isDeniedArtifactSource(absolutePath: string, deniedRoots: string[]): boolean {
  const normalized = realpathOrSelf(path.resolve(absolutePath));
  return deniedRoots.some((root) => {
    const normalizedRoot = realpathOrSelf(path.resolve(root));
    return normalized === normalizedRoot || normalized.startsWith(normalizedRoot + path.sep);
  });
}

/** Realpath when the path exists; the resolved input otherwise. */
function realpathOrSelf(candidate: string): string {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function resolveRendererArtifactPath(rawPath: string, projectRoot: string): string {
  let inputPath = rawPath;
  if (/^ade-artifact:\/\/project(?:\/|$)/i.test(inputPath)) {
    const parsed = new URL(inputPath);
    inputPath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  }
  if (/^file:\/\//i.test(inputPath)) {
    try {
      inputPath = fileURLToPath(inputPath);
    } catch {
      inputPath = decodeURIComponent(inputPath.replace(/^file:\/\//i, ""));
    }
  }
  return path.resolve(path.isAbsolute(inputPath) ? inputPath : path.join(projectRoot, inputPath));
}

async function readArtifactPreviewDataUrl(args: {
  uri?: string;
  projectRoot: string;
  artifactsDir: string;
}): Promise<string | null> {
  const uri = typeof args.uri === "string" ? args.uri.trim() : "";
  if (!uri) return null;
  const filePath = resolveRendererArtifactPath(uri, args.projectRoot);
  const canonical = path.normalize(path.resolve(filePath));
  try {
    resolvePathWithinRoot(args.artifactsDir, canonical);
  } catch {
    return null;
  }

  try {
    const stat = await fs.promises.stat(canonical);
    if (!stat.isFile() || stat.size > ARTIFACT_PREVIEW_SIZE_CAP) return null;
    const mime = knownArtifactMimeType(canonical);
    if (!mime) return null;
    const buf = await fs.promises.readFile(canonical);
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * One bounded slice of a stored proof, for a paired desktop that streams it
 * into a `<video>` instead of taking the whole file as a data URL.
 *
 * The jail is the preview read's: the uri must resolve inside this project's
 * `.ade/artifacts` after symlinks, and only preview media types are served.
 * Nothing about the caller widens it; a length above the cap is cut down.
 */
async function readArtifactRangeChunk(args: {
  uri?: string;
  offset?: number;
  length?: number;
  variant?: unknown;
  projectRoot: string;
  artifactsDir: string;
  displayCopies: ArtifactDisplayCopies;
}): Promise<{ totalSize: number; offset: number; data: string; variant?: "display" }> {
  const uri = typeof args.uri === "string" ? args.uri.trim() : "";
  if (!uri) throw new Error("Artifact uri is required.");
  let resolved: string;
  try {
    // `allowMissing` so the jail decides only where the path points: a
    // missing file used to fail here and read as a path escape. The jail is
    // unchanged; a missing file is answered below.
    resolved = resolvePathWithinRoot(
      args.artifactsDir,
      path.normalize(resolveRendererArtifactPath(uri, args.projectRoot)),
      { allowMissing: true },
    );
  } catch {
    // Names the project's own data folder: `.daex`, or `.ade` until it moves.
    throw new Error(`Artifact path must resolve within ${path.basename(path.dirname(args.artifactsDir))}/artifacts.`);
  }
  if (!isStreamableArtifactFile(resolved)) throw new Error("This artifact type cannot be streamed.");
  // A paired desktop asks for the display copy of a picture to show it in a
  // transcript. Without one (not a PNG or JPEG, or no smaller copy helps)
  // the answer is the original, with no `variant`.
  if (args.variant === "display" && /\.(png|jpe?g)$/i.test(resolved)) {
    const displayPath = await args.displayCopies.pathFor(resolved);
    if (displayPath) {
      const range = await readArtifactByteRange(displayPath, args.offset, args.length);
      return { totalSize: range.totalSize, offset: range.rangeStart, data: range.base64, variant: "display" };
    }
  }
  // Read through one opened handle (no separate stat first). A proof deleted,
  // or never copied to this computer, is an answer, not a defect.
  const range = await readArtifactByteRange(resolved, args.offset, args.length).catch((error: unknown) => {
    if (expectedErrorKind(error) === "user") throw new AdeExpectedError(`Artifact file not found: ${uri}`, "user");
    throw error;
  });
  return { totalSize: range.totalSize, offset: range.rangeStart, data: range.base64 };
}

function secureCopyFromDescriptor(sourcePath: string, targetPath: string): ContentFingerprint {
  const sourceFlags = fs.constants.O_RDONLY | (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0);
  const sourceFd = fs.openSync(sourcePath, sourceFlags);
  const tempPath = `${targetPath}.tmp-${randomUUID()}`;
  let tempCreated = false;

  try {
    const sourceStat = fs.fstatSync(sourceFd);
    if (!sourceStat.isFile()) {
      throw new Error("Artifact source must be a regular file.");
    }

    const targetFd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, sourceStat.mode & 0o777);
    tempCreated = true;
    // Hashed on the way through, so the duplicate check costs no second read.
    const hash = createHash("sha256");
    let copiedBytes = 0;
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let position = 0;
      for (;;) {
        const bytesRead = fs.readSync(sourceFd, buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));

        let offset = 0;
        while (offset < bytesRead) {
          offset += fs.writeSync(targetFd, buffer, offset, bytesRead - offset);
        }
        position += bytesRead;
      }
      copiedBytes = position;
      fs.fsyncSync(targetFd);
    } finally {
      fs.closeSync(targetFd);
    }

    fs.renameSync(tempPath, targetPath);
    tempCreated = false;
    return { sha256: hash.digest("hex"), bytes: copiedBytes };
  } finally {
    if (tempCreated) {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        // Best-effort cleanup only.
      }
    }
    fs.closeSync(sourceFd);
  }
}

function dedupeOwners(owners: ComputerUseArtifactOwner[]): ComputerUseArtifactOwner[] {
  const seen = new Set<string>();
  const result: ComputerUseArtifactOwner[] = [];
  for (const owner of owners) {
    const id = owner.id.trim();
    if (!id) continue;
    const key = `${owner.kind}:${id}:${owner.relation ?? "attached_to"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...owner, id });
  }
  return result;
}

/**
 * Extensions an on-disk file may be imported with.
 *
 * Proof is renderable evidence — images, video, browser traces, logs. The
 * import roots are deliberately wide (a lane worktree and the project root,
 * because agents capture next to the code they are changing), which puts
 * `.env.local`, `.ade/*.db` and any key material exactly one `ade proof attach`
 * away from an artifact store that syncs to paired phones and gets linked from
 * PRs. Denying roots alone cannot cover that: the sensitive files live in the
 * same directories as the legitimate ones. So the allow-list is on the artifact
 * itself, and anything that is not plausibly proof is refused outright.
 *
 * Inline text/JSON does not pass through here — {@link materializeInlineContent}
 * writes its own file inside the artifacts dir and never reads a user path.
 */
const IMPORTABLE_ARTIFACT_EXTENSIONS: ReadonlySet<string> = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif", "heic",
  "mp4", "webm", "mov", "avi", "mkv",
  "heif", "tif", "tiff",
  "m4v", "ogv",
  "zip", "har",
  "log", "txt", "md",
]);

/**
 * Temp directories a caller may legitimately stage proof in.
 *
 * `os.tmpdir()` is the only temp dir the platform advertises, but on macOS it
 * is a per-user `/var/folders/...` path while every agent, shell script, and
 * habit reaches for `/tmp`. Rejecting `/tmp` there produced silent-looking
 * failures — the agent wrote a real screenshot to a real directory and got
 * "outside allowed import roots" back — so the conventional temp dir is a root
 * too. It is no weaker a trust boundary than `os.tmpdir()`: both are
 * world-writable scratch space, and the extension allow-list plus the
 * `.ade/secrets` deny-list still decide what may actually be copied in.
 *
 * `/tmp` is a symlink to `/private/tmp` on macOS, so its realpath is added as
 * well: the allow check realpaths the candidate file, and a root that is itself
 * a symlink would never match once both sides are resolved.
 *
 * Windows has no `/tmp`; `%TEMP%`/`%TMP%` *are* `os.tmpdir()`, so there is
 * nothing to add and nothing to widen.
 */
export function resolveTempImportRoots(
  deps: {
    platform?: NodeJS.Platform;
    tmpdir?: () => string;
    realpath?: (candidate: string) => string;
  } = {},
): string[] {
  const platform = deps.platform ?? process.platform;
  const tmpdir = deps.tmpdir ?? (() => os.tmpdir());
  const realpath = deps.realpath ?? ((candidate: string) => fs.realpathSync(candidate));
  const roots = [path.resolve(tmpdir())];
  if (platform !== "win32") {
    const conventional = "/tmp";
    roots.push(conventional);
    try {
      roots.push(path.resolve(realpath(conventional)));
    } catch {
      // No /tmp on this host (or it is not resolvable) — the literal root stays
      // listed so the error message still names what an agent will have typed.
    }
  }
  return Array.from(new Set(roots.filter(Boolean)));
}

/** Extension of an import candidate, lowercased and without the dot. */
function importExtension(absolutePath: string): string {
  return path.extname(absolutePath).replace(/^\./, "").trim().toLowerCase();
}

function isImportableArtifactFile(absolutePath: string): boolean {
  return IMPORTABLE_ARTIFACT_EXTENSIONS.has(importExtension(absolutePath));
}

function inferArtifactExtension(input: ComputerUseArtifactInput, kind: ComputerUseArtifactKind): string {
  const fromPath = toOptionalString(input.path) ?? toOptionalString(input.uri);
  if (fromPath) {
    const ext = path.extname(fromPath).replace(/^\./, "").trim();
    if (ext.length > 0) return ext;
  }
  if (kind === "screenshot") return "png";
  if (kind === "video_recording") return "mp4";
  if (kind === "browser_trace") return "zip";
  if (kind === "console_logs") return "log";
  return "txt";
}

function defaultTitleForKind(kind: ComputerUseArtifactKind): string {
  return kind.replace(/_/g, " ");
}

function normalizeBackendStyle(style: unknown): ComputerUseBackendStyle {
  return style === "manual" || style === "local_fallback" ? style : "external_cli";
}

function normalizeInputKind(input: ComputerUseArtifactInput): ComputerUseArtifactKind {
  const normalized = normalizeComputerUseArtifactKind(input.kind ?? input.rawType ?? input.title ?? null);
  if (normalized) return normalized;
  if (input.text) return "console_logs";
  return "browser_verification";
}

/**
 * The `metadata.kind` half of a list query, as SQL.
 *
 * `json_extract` rather than a column: the tag lives in the metadata blob every
 * artifact already carries, and a tag that only the filer and the filters read
 * does not earn a migration. Two things the expression has to survive:
 *
 *  - A row whose `metadata_json` is not valid JSON. `json_extract` does not
 *    return null for one, it RAISES — and this table is CRR-replicated, so a
 *    single malformed blob from any peer emptied the whole listing, which is
 *    the proof drawer's hot path. `json_valid` first; an unreadable blob is an
 *    artifact with no tag.
 *  - A null tag on the exclude side, spelled out, because `!=` is unknown
 *    against null and would silently drop every untagged row — nearly all of
 *    them.
 */
/**
 * The include/exclude tag a list query filters on.
 *
 * Read through one function so the SQL filter and the in-memory one below
 * cannot drift: they answer the same question about the same args, and a guard
 * spelled differently on each side is how an absent exclude starts matching
 * every untagged row.
 */
function resolveMetadataKindFilters(args: ComputerUseArtifactListArgs): {
  included: ComputerUseArtifactMetadataKind | null;
  excluded: ComputerUseArtifactMetadataKind | null;
} {
  return {
    included: args.metadataKind ?? null,
    excluded: args.excludeMetadataKind ?? null,
  };
}

function buildMetadataKindFilter(args: ComputerUseArtifactListArgs): {
  sql: (prefix: string) => string;
  params: string[];
} {
  const { included, excluded } = resolveMetadataKindFilters(args);
  const params: string[] = [
    ...(included ? [included] : []),
    ...(excluded ? [excluded] : []),
  ];
  return {
    sql: (prefix: string) => {
      const blob = `${prefix}metadata_json`;
      const tag = `(case when json_valid(${blob}) then json_extract(${blob}, '$.kind') end)`;
      const clauses: string[] = [];
      if (included) clauses.push(`and ${tag} = ?`);
      if (excluded) clauses.push(`and (${tag} is null or ${tag} != ?)`);
      return clauses.join("\n              ");
    },
    params,
  };
}

/** The same filter in memory, for the single-record read that skips the query. */
function matchesMetadataKindFilter(
  record: ComputerUseArtifactRecord,
  args: ComputerUseArtifactListArgs,
): boolean {
  const tag = isRecord(record.metadata) && typeof record.metadata.kind === "string"
    ? record.metadata.kind
    : null;
  const { included, excluded } = resolveMetadataKindFilters(args);
  if (included && tag !== included) return false;
  // Guarded on the ARGUMENT, the same shape as the include above: an absent
  // exclude must not start matching every untagged row.
  if (excluded && tag === excluded) return false;
  return true;
}

export function createComputerUseArtifactBrokerService(args: {
  db: AdeDb;
  projectId: string;
  projectRoot: string;
  additionalAllowedImportRoots?: readonly string[];
  logger?: Logger | null;
  onEvent?: (payload: ComputerUseEventPayload) => void;
}) {
  const { db, projectId, projectRoot, onEvent } = args;
  const layout = resolveAdeLayout(projectRoot);
  const displayCopies = createArtifactDisplayCopies(layout.cacheDir);
  const allowedImportRoots = Array.from(new Set([
    layout.artifactsDir,
    layout.cacheDir,
    layout.tmpDir,
    // Agents run inside lane worktrees and capture next to the code they are
    // changing, so a lane worktree is as legitimate a capture source as the
    // project root itself. `worktreesDir` is listed explicitly because a lane
    // worktree can be relocated outside `projectRoot`.
    layout.worktreesDir,
    projectRoot,
    ...resolveTempImportRoots(),
    path.join(os.homedir(), ".agent-browser"),
    ...(args.additionalAllowedImportRoots ?? [])
      .map((root) => root.trim())
      .filter(Boolean)
      .map((root) => path.resolve(root)),
  ]));
  const deniedImportRoots = [layout.secretsDir];

  // The probes `getBackendStatus` reads, which every chat turn asks for. They are
  // prewarmed now, in the background, so a turn's read finds an answer. The local
  // list mirrors `getLocalComputerUseCapabilities`.
  const backendProbeCommands = process.platform === "darwin"
    ? ["agent-browser", "screencapture", "open", "swift", "osascript"]
    : ["agent-browser"];
  prewarmCommandExists(backendProbeCommands);

  const emit = (payload: ComputerUseEventPayload): void => {
    try {
      onEvent?.(payload);
    } catch {
      // Best-effort broadcast only.
    }
  };

  const materializeInlineContent = (
    input: ComputerUseArtifactInput,
    kind: ComputerUseArtifactKind,
    title: string,
  ): { uri: string; stagedFilePath: string } => {
    const extension = inferArtifactExtension(input, kind);
    const artifactPath = createComputerUseArtifactPath(projectRoot, title, extension);
    if (input.json != null) {
      writeTextAtomic(artifactPath, `${JSON.stringify(input.json, null, 2)}\n`);
    } else {
      writeTextAtomic(artifactPath, input.text ?? "");
    }
    return {
      uri: toProjectArtifactUri(projectRoot, artifactPath),
      stagedFilePath: artifactPath,
    };
  };

  /**
   * Roots a caller-supplied *relative* path is tried against, in order.
   *
   * Agents run inside lane worktrees, so a relative path they hand us is
   * relative to the worktree, not to `projectRoot`. Resolving only against
   * `projectRoot` is what silently discarded every capture taken outside
   * `.ade/artifacts`.
   */
  const relativeResolutionRoots = (callerRoot: string | null): string[] => {
    return [path.resolve(callerRoot ?? projectRoot)];
  };

  const resolveStoredUri = (
    input: ComputerUseArtifactInput,
    kind: ComputerUseArtifactKind,
    title: string,
    callerRoot: string | null,
    requestImportRoots: string[],
  ): ResolvedStoredArtifact => {
    const directUri = toOptionalString(input.uri);
    if (directUri && isHttpUrl(directUri)) {
      return {
        uri: directUri,
        storageKind: "url",
        mimeType: toOptionalString(input.mimeType),
        stagedFilePath: null,
        storedFilePath: null,
        fromCallerFile: false,
        fingerprint: null,
      };
    }

    const pathLike = toOptionalString(input.path) ?? (directUri && !isHttpUrl(directUri) ? directUri : null);
    if (pathLike) {
      const attempted: string[] = [];
      let absolutePath: string | null = null;
      if (path.isAbsolute(pathLike)) {
        attempted.push(pathLike);
        if (fileExists(pathLike)) absolutePath = pathLike;
      } else {
        for (const root of relativeResolutionRoots(callerRoot)) {
          let candidate: string;
          try {
            candidate = resolvePathWithinRoot(root, pathLike, { allowMissing: true });
          } catch {
            attempted.push(path.join(root, pathLike));
            continue;
          }
          attempted.push(candidate);
          if (fileExists(candidate)) {
            absolutePath = candidate;
            break;
          }
        }
      }

      if (!absolutePath) {
        // Never persist a record for bytes we could not find. A row whose file
        // was never imported renders as a permanently broken tile and cannot be
        // recovered later, so failing loudly at capture time is the only honest
        // outcome.
        throw new Error(
          `Artifact file not found: ${pathLike}. Tried ${attempted.join(", ") || pathLike}. `
          + `Pass an absolute path, or a path relative to ${callerRoot ?? projectRoot}.`,
        );
      }

      if (isDeniedArtifactSource(absolutePath, deniedImportRoots)) {
        throw new Error(`Artifact path is not allowed as a proof source: ${absolutePath}`);
      }

      if (!isImportableArtifactFile(absolutePath)) {
        throw new AdeExpectedError(
          `Artifact file type is not importable as proof: ${absolutePath}. `
          + `Proof must be an image, video, browser trace, or log `
          + `(${[...IMPORTABLE_ARTIFACT_EXTENSIONS].join(", ")}).`,
          "user",
        );
      }

      try {
        const existingArtifactPath = resolvePathWithinRoot(layout.artifactsDir, absolutePath);
        return {
          uri: toProjectArtifactUri(projectRoot, existingArtifactPath),
          storageKind: "file",
          mimeType: toOptionalString(input.mimeType),
          stagedFilePath: null,
          storedFilePath: existingArtifactPath,
          fromCallerFile: true,
          fingerprint: null,
        };
      } catch {
        // Fall through to external import handling.
      }
      const importRoots = [...allowedImportRoots, ...requestImportRoots];
      if (!isAllowedExternalArtifactSource(absolutePath, importRoots)) {
        throw outsideImportRootsError(absolutePath, importRoots);
      }
      const extension = inferArtifactExtension({ ...input, path: absolutePath }, kind);
      const targetPath = createComputerUseArtifactPath(projectRoot, title, extension);
      const fingerprint = secureCopyFromDescriptor(absolutePath, targetPath);
      return {
        uri: toProjectArtifactUri(projectRoot, targetPath),
        storageKind: "file",
        mimeType: toOptionalString(input.mimeType),
        stagedFilePath: targetPath,
        storedFilePath: targetPath,
        fromCallerFile: true,
        fingerprint,
      };
    }

    const materialized = materializeInlineContent(input, kind, title);
    return {
      uri: materialized.uri,
      storageKind: "file",
      mimeType: toOptionalString(input.mimeType),
      stagedFilePath: materialized.stagedFilePath,
      storedFilePath: materialized.stagedFilePath,
      fromCallerFile: false,
      fingerprint: null,
    };
  };

  /**
   * Lane an artifact belongs to, so deleting the lane deletes its captures.
   * Chat sessions are `terminal_sessions` rows and carry the lane binding; an
   * explicit `lane` owner wins when one was supplied.
   */
  const resolveLaneIdForOwners = (owners: ComputerUseArtifactOwner[]): string | null => {
    const explicitLane = owners.find((owner) => owner.kind === "lane")?.id;
    if (explicitLane) return explicitLane;
    for (const owner of owners) {
      if (owner.kind !== "chat_session") continue;
      try {
        const row = db.get<{ lane_id: string | null }>(
          "select lane_id from terminal_sessions where id = ? limit 1",
          [owner.id],
        );
        if (row?.lane_id) return row.lane_id;
      } catch {
        // The lane binding is a convenience for cleanup, never a hard
        // requirement for keeping the capture.
      }
    }
    return null;
  };

  const insertArtifactRecord = (record: ComputerUseArtifactRecordInsert): ComputerUseArtifactRecord => {
    const { backendStyle: rawBackendStyle, ...artifactRecord } = record;
    const backendStyle = normalizeBackendStyle(rawBackendStyle);
    const next: ComputerUseArtifactRecord = {
      id: randomUUID(),
      backendStyle,
      ...artifactRecord,
      createdAt: nowIso(),
    };
    db.run(
      `
        insert into computer_use_artifacts(
          id, project_id, artifact_kind, backend_style, backend_name, source_tool_name,
          original_type, title, description, uri, storage_kind, mime_type, metadata_json,
          lane_id, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        next.id,
        projectId,
        next.kind,
        backendStyle,
        next.backendName,
        next.sourceToolName,
        next.originalType,
        next.title,
        next.description,
        next.uri,
        next.storageKind,
        next.mimeType,
        JSON.stringify(next.metadata ?? {}),
        next.laneId ?? null,
        next.createdAt,
      ],
    );
    return next;
  };

  const insertLink = (artifactId: string, owner: ComputerUseArtifactOwner): ComputerUseArtifactLink => {
    const next: ComputerUseArtifactLink = {
      id: randomUUID(),
      artifactId,
      ownerKind: owner.kind,
      ownerId: owner.id.trim(),
      relation: owner.relation ?? "attached_to",
      metadata: isRecord(owner.metadata) ? owner.metadata : null,
      createdAt: nowIso(),
    };
    db.run(
      `
        insert into computer_use_artifact_links(
          id, artifact_id, project_id, owner_kind, owner_id, relation, metadata_json, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        next.id,
        next.artifactId,
        projectId,
        next.ownerKind,
        next.ownerId,
        next.relation,
        next.metadata ? JSON.stringify(next.metadata) : null,
        next.createdAt,
      ],
    );
    return next;
  };

  const readArtifactById = (artifactId: string): ComputerUseArtifactRecord | null =>
    readArtifactRows(
      `
        select ${ARTIFACT_SELECT_COLUMNS}
        from computer_use_artifacts
        where project_id = ?
          and id = ?
        limit 1
      `,
      [projectId, artifactId],
    )[0] ?? null;

  /**
   * Absolute on-disk location an artifact's bytes should live at, or null when
   * the record does not point inside the project artifact store. The read jail
   * is the same one `readArtifactPreview` and the `ade-artifact://` protocol
   * handler enforce — delete must never be able to unlink outside it.
   */
  const resolveArtifactFilePath = (
    record: Pick<ComputerUseArtifactRecord, "storageKind" | "uri">,
  ): string | null => {
    if (record.storageKind !== "file") return null;
    const uri = record.uri?.trim();
    if (!uri || isHttpUrl(uri)) return null;
    const candidate = resolveRendererArtifactPath(uri, projectRoot);
    try {
      return resolvePathWithinRoot(layout.artifactsDir, candidate, { allowMissing: true });
    } catch {
      return null;
    }
  };

  /**
   * The owning chat's current turn id, from the chat service (built after the
   * broker). Proof is stamped with it so it belongs to a turn, not a time.
   */
  let resolveChatTurnId: ((sessionId: string) => string | null | undefined) | null = null;
  const readOwnerTurnId = (owners: ComputerUseArtifactOwner[]): string | null => {
    if (!resolveChatTurnId) return null;
    for (const owner of owners) {
      if (owner.kind !== "chat_session") continue;
      try {
        const turnId = resolveChatTurnId(owner.id)?.trim();
        if (turnId) return turnId;
      } catch {
        // No turn id means the proof is placed by time, never a failed ingest.
      }
    }
    return null;
  };

  const proofJudge = createProofFingerprintJudge({
    db,
    projectId,
    resolveStoredFilePath: ({ uri }) => resolveArtifactFilePath({ storageKind: "file", uri }),
    projectRoot,
    logger: args.logger,
  });

  /**
   * Where a broken record's original bytes might still be. Ingest records the
   * validated path/URI and caller root in broker-stamped metadata, so a capture
   * can be re-imported as long as its authorized lane worktree still exists.
   */
  const resolveLaneRoots = (laneIds: Set<string>): string[] => {
    if (!laneIds.size) return [];

    const placeholders = [...laneIds].map(() => "?").join(", ");
    const rows = db.all<{ worktree_path: string; attached_root_path: string | null }>(
      `
        select worktree_path, attached_root_path
        from lanes
        where project_id = ?
          and id in (${placeholders})
      `,
      [projectId, ...[...laneIds].sort()],
    );
    return Array.from(new Set(
      rows
        .flatMap((row) => [row.attached_root_path, row.worktree_path])
        .filter((root): root is string => Boolean(root))
        .map((root) => path.resolve(root)),
    )).sort();
  };

  const resolveArtifactLaneRoots = (record: ComputerUseArtifactRecord): string[] => {
    const laneIds = new Set<string>();
    if (record.laneId) laneIds.add(record.laneId);
    for (const link of readLinkRows([record.id])) {
      if (link.ownerKind === "lane") {
        laneIds.add(link.ownerId);
        continue;
      }
      if (link.ownerKind !== "chat_session") continue;
      const session = db.get<{ lane_id: string | null }>(
        "select lane_id from terminal_sessions where id = ? limit 1",
        [link.ownerId],
      );
      if (session?.lane_id) laneIds.add(session.lane_id);
    }
    return resolveLaneRoots(laneIds);
  };

  const resolveCandidateAcrossRoots = (
    candidate: string,
    roots: string[],
  ): RecoverableSourceResolution => {
    const matches = new Set<string>();
    for (const root of roots) {
      let resolved: string;
      try {
        resolved = resolvePathWithinRoot(root, candidate, { allowMissing: true });
      } catch {
        continue;
      }
      if (fileExists(resolved)) matches.add(realpathOrSelf(path.resolve(resolved)));
    }
    const paths = [...matches].sort();
    if (paths.length === 1) return { status: "found", path: paths[0]! };
    if (paths.length > 1) return { status: "ambiguous", paths };
    return { status: "missing" };
  };

  const resolveRecoverableSource = (record: ComputerUseArtifactRecord): RecoverableSourceResolution => {
    const candidates: string[] = [];
    const push = (value: string | null | undefined): void => {
      if (!value) return;
      const trimmed = value.trim();
      if (!trimmed || isHttpUrl(trimmed)) return;
      if (!candidates.includes(trimmed)) candidates.push(trimmed);
    };
    push(toOptionalString(record.metadata?.sourcePath));
    push(toOptionalString(record.metadata?.sourceUri));
    push(record.uri);

    const metadataCallerRoot = toOptionalString(record.metadata?.callerRoot);
    const laneRoots = resolveArtifactLaneRoots(record);
    const authoritativeRoots = metadataCallerRoot
      ? [path.resolve(metadataCallerRoot)]
      : laneRoots.length
        ? laneRoots
        : null;
    const fallbackRoots = [projectRoot, ...listLaneWorktreeRoots()];

    for (const candidate of candidates) {
      if (path.isAbsolute(candidate)) {
        if (fileExists(candidate)) return { status: "found", path: realpathOrSelf(path.resolve(candidate)) };
        continue;
      }
      const resolution = resolveCandidateAcrossRoots(
        candidate,
        authoritativeRoots ?? fallbackRoots,
      );
      if (resolution.status !== "missing") {
        return resolution;
      }
    }
    return { status: "missing" };
  };

  const listLaneWorktreeRoots = (): string[] => {
    try {
      return fs.readdirSync(layout.worktreesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(layout.worktreesDir, entry.name))
        .sort();
    } catch {
      return [];
    }
  };

  const findRecoverableSourcePath = (record: ComputerUseArtifactRecord): string | null => {
    const resolution = resolveRecoverableSource(record);
    return resolution.status === "found" ? resolution.path : null;
  };

  const resolveAvailability = (record: ComputerUseArtifactRecord): ComputerUseArtifactAvailability => {
    if (record.storageKind === "url" || isHttpUrl(record.uri ?? "")) return "available";
    const filePath = resolveArtifactFilePath(record);
    // A file-kind record whose URI does not land inside `.ade/artifacts` was
    // never imported — this is the shape the pre-fix silent fallback persisted.
    if (!filePath) return "unimported";
    return fileExists(filePath) ? "available" : "missing_file";
  };

  const toArtifactView = (record: ComputerUseArtifactRecord, links: ComputerUseArtifactLink[]): ComputerUseArtifactView => {
    const reviewState = toOptionalString(record.metadata.reviewState) as ComputerUseArtifactReviewState | null;
    const workflowState = toOptionalString(record.metadata.workflowState) as ComputerUseArtifactWorkflowState | null;
    return {
      ...record,
      links,
      reviewState: reviewState ?? DEFAULT_REVIEW_STATE,
      workflowState: workflowState ?? DEFAULT_WORKFLOW_STATE,
      reviewNote: toOptionalString(record.metadata.reviewNote),
      availability: resolveAvailability(record),
    };
  };

  const updateArtifactMetadata = (artifactId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>): ComputerUseArtifactView => {
    const current = readArtifactById(artifactId);
    if (!current) {
      throw new Error(`Computer-use artifact not found: ${artifactId}`);
    }
    const nextMetadata = updater(current.metadata ?? {});
    db.run(
      `
        update computer_use_artifacts
        set metadata_json = ?
        where id = ?
          and project_id = ?
      `,
      [JSON.stringify(nextMetadata), artifactId, projectId],
    );
    const refreshed = readArtifactById(artifactId);
    if (!refreshed) {
      throw new Error(`Failed to refresh computer-use artifact: ${artifactId}`);
    }
    return toArtifactView(refreshed, readLinkRows([artifactId]));
  };

  const readArtifactRows = (query: string, params: SqlValue[]): ComputerUseArtifactRecord[] =>
    db.all<StoredArtifactRow>(query, params).map((row) => ({
      id: row.id,
      kind: row.artifact_kind as ComputerUseArtifactKind,
      backendStyle: normalizeBackendStyle(row.backend_style),
      backendName: row.backend_name,
      sourceToolName: row.source_tool_name,
      originalType: row.original_type,
      title: row.title,
      description: row.description,
      uri: row.uri,
      storageKind: row.storage_kind as ComputerUseArtifactRecord["storageKind"],
      mimeType: row.mime_type,
      metadata: safeJsonParse(row.metadata_json, {}),
      laneId: row.lane_id ?? null,
      createdAt: row.created_at,
    }));

  const readLinkRows = (artifactIds: string[]): ComputerUseArtifactLink[] => {
    if (artifactIds.length === 0) return [];
    const placeholders = artifactIds.map(() => "?").join(", ");
    return db.all<StoredLinkRow>(
      `
        select id, artifact_id, owner_kind, owner_id, relation, metadata_json, created_at
        from computer_use_artifact_links
        where artifact_id in (${placeholders})
        order by created_at asc
      `,
      artifactIds,
    ).map((row) => ({
      id: row.id,
      artifactId: row.artifact_id,
      ownerKind: row.owner_kind as ComputerUseArtifactLink["ownerKind"],
      ownerId: row.owner_id,
      relation: row.relation as ComputerUseArtifactLink["relation"],
      metadata: row.metadata_json ? safeJsonParse(row.metadata_json, {}) : null,
      createdAt: row.created_at,
    }));
  };

  const getBackendStatus = (): ComputerUseBackendStatus => {
    const local = getLocalComputerUseCapabilities();
    const localKinds: ComputerUseArtifactKind[] = [];
    if (local.proofRequirements.screenshot.available) localKinds.push("screenshot");
    if (local.proofRequirements.video_recording.available) localKinds.push("video_recording");
    if (local.proofRequirements.browser_trace.available) localKinds.push("browser_trace");
    if (local.proofRequirements.browser_verification.available) localKinds.push("browser_verification");
    if (local.proofRequirements.console_logs.available) localKinds.push("console_logs");

    // Only backends ADE can actually ingest from are listed. A permanently
    // `available: false` entry is decoration, not status.
    const backends: ComputerUseExternalBackendStatus[] = [];
    const agentBrowserInstalled = commandExistsCached("agent-browser");
    backends.push({
      name: "agent-browser",
      available: agentBrowserInstalled,
      state: agentBrowserInstalled ? "installed" : "missing",
      detail: agentBrowserInstalled
        ? `agent-browser CLI is installed and can produce artifacts for ${BRAND.NAME} ingestion.`
        : "agent-browser CLI is not installed on this machine.",
      supportedKinds: [
        "screenshot",
        "video_recording",
        "browser_trace",
        "browser_verification",
        "console_logs",
      ],
    });

    return {
      backends,
      localFallback: {
        available: local.overallState === "present",
        state: local.overallState,
        detail: local.overallState === "present"
          ? `${BRAND.NAME} local computer-use tools are available as a fallback.`
          : `${BRAND.NAME} local computer-use tools are fallback-only and currently ${local.overallState}.`,
        supportedKinds: localKinds,
      },
    };
  };

  /**
   * Remove artifacts: rows (artifact + every link) and the stored file.
   *
   * Idempotent — an id with no row lands in `missing`, and a row whose file
   * is already gone still has its rows removed. File removal is jailed to
   * `.ade/artifacts`, so a record that points elsewhere (an http URL, or one
   * of the never-imported records the old silent fallback wrote) only ever
   * loses its rows.
   */
  const deleteArtifacts = (args: ComputerUseArtifactDeleteArgs): ComputerUseArtifactDeleteResult => {
    const ids = Array.from(new Set([
      ...(toOptionalString(args?.artifactId) ? [toOptionalString(args.artifactId)!] : []),
      ...((args?.artifactIds ?? []).map((id) => toOptionalString(id)).filter((id): id is string => Boolean(id))),
    ]));
    if (!ids.length) throw new Error("artifactId or artifactIds is required.");

    const deleted: ComputerUseArtifactDeleteOutcome[] = [];
    const missing: string[] = [];
    const failed: Array<{ artifactId: string; reason: string }> = [];

    /**
     * How many records point at each stored file, counted ONCE for the call.
     *
     * Two records can point at one file (an ingest of a path that is already
     * in the store), and unlinking the bytes out from under the survivor would
     * leave the drawer showing a row whose picture is gone. Answering that per
     * id meant a full scan of every file-backed row per id, so pruning a
     * session's stills — which deletes in batches — scanned the table dozens
     * of times for one bound. Each delete below decrements its own path, so
     * the last reference in a batch still unlinks the bytes.
     */
    const referencesByFilePath = new Map<string, number>();
    // One column, not a whole record: the only question is how many rows point
    // at each path, and hydrating every file-backed artifact in the project —
    // metadata blob included — to count them was the expensive part.
    for (const candidate of db.all<{ uri: string | null }>(
      `
        select uri
        from computer_use_artifacts
        where project_id = ?
          and storage_kind = 'file'
      `,
      [projectId],
    )) {
      const candidatePath = resolveArtifactFilePath({
        // The query already filters `storage_kind = 'file'`, so the literal is
        // the value every row has; reading the column back only to cast it
        // invited a default that could disagree with the where clause.
        storageKind: "file",
        uri: candidate.uri ?? "",
      });
      if (!candidatePath) continue;
      referencesByFilePath.set(candidatePath, (referencesByFilePath.get(candidatePath) ?? 0) + 1);
    }

    for (const artifactId of ids) {
      const record = readArtifactById(artifactId);
      if (!record) {
        missing.push(artifactId);
        continue;
      }
      // Read the owners before the rows go, so the delete can be announced to
      // the same surfaces `artifact-linked` reached. An `owner: null` event is
      // silently dropped by every listener, which is why deletes made outside
      // the drawer used to leave it showing a row that no longer existed.
      const owners = readLinkRows([artifactId]).map((link) => ({
        kind: link.ownerKind,
        id: link.ownerId,
        relation: link.relation,
      }));
      try {
        const filePath = resolveArtifactFilePath(record);
        let fileRemoved = false;
        let freedBytes = 0;
        const references = filePath ? referencesByFilePath.get(filePath) ?? 0 : 0;
        const sharedReference = references > 1;
        if (filePath && !sharedReference) {
          try {
            const stat = fs.statSync(filePath);
            if (!stat.isFile()) {
              throw new Error(`Artifact storage path is not a regular file: ${filePath}`);
            }
            freedBytes = stat.size;
            fs.rmSync(filePath, { force: true });
            fileRemoved = true;
          } catch (error) {
            // Absence is idempotent. Permission, lock, I/O, and other failures
            // must retain both rows so the deletion can be retried rather than
            // orphaning bytes that ADE can no longer manage.
            if (!isEnoentError(error)) throw error;
          }
        }
        db.run("delete from computer_use_artifact_links where artifact_id = ?", [artifactId]);
        db.run("delete from computer_use_artifacts where id = ? and project_id = ?", [artifactId, projectId]);
        // This row no longer holds the file, so a later id in the same batch
        // pointing at it is the last reference and may unlink the bytes.
        if (filePath) referencesByFilePath.set(filePath, Math.max(0, references - 1));
        deleted.push({
          artifactId,
          title: record.title,
          fileRemoved,
          path: filePath,
          freedBytes,
        });
        const deletedAt = nowIso();
        if (owners.length) {
          for (const owner of owners) {
            emit({ type: "artifact-deleted", artifactId, at: deletedAt, owner });
          }
        } else {
          emit({ type: "artifact-deleted", artifactId, at: deletedAt, owner: null });
        }
      } catch (error) {
        failed.push({
          artifactId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return {
      deleted,
      missing,
      failed,
      freedBytes: deleted.reduce((sum, entry) => sum + entry.freedBytes, 0),
    };
  };

  /**
   * Fill `ownerCount` for a whole page in ONE query.
   *
   * Asking per artifact would be an N+1 read on a path that already walks
   * every file-backed row, and there is a test guarding the read count.
   */
  const withOwnerCounts = (
    broken: ComputerUseArtifactBrokenRecord[],
  ): ComputerUseArtifactBrokenRecord[] => {
    if (!broken.length) return broken;
    const counts = new Map<string, number>();
    for (const link of readLinkRows(broken.map((entry) => entry.artifactId))) {
      counts.set(link.artifactId, (counts.get(link.artifactId) ?? 0) + 1);
    }
    return broken.map((entry) => ({ ...entry, ownerCount: counts.get(entry.artifactId) ?? 0 }));
  };

  /**
   * Every record whose bytes cannot be served, with enough detail for the UI
   * to say what happened and offer recovery when the original file survives.
   */
  const collectBrokenArtifacts = (limit: number | null): ComputerUseArtifactBrokenRecord[] => {
    const pageSize = 500;
    const broken: ComputerUseArtifactBrokenRecord[] = [];
    let offset = 0;

    for (;;) {
      const records = readArtifactRows(
        `
          select ${ARTIFACT_SELECT_COLUMNS}
          from computer_use_artifacts
          where project_id = ?
            and storage_kind = 'file'
          order by created_at desc, id desc
          limit ? offset ?
        `,
        [projectId, pageSize, offset],
      );
      for (const record of records) {
        const availability = resolveAvailability(record);
        if (availability === "available") continue;
        broken.push({
          artifactId: record.id,
          title: record.title,
          kind: record.kind,
          uri: record.uri,
          createdAt: record.createdAt,
          reason: availability === "unimported" ? "outside_artifact_store" : "missing_file",
          laneId: record.laneId ?? null,
          recoverablePath: findRecoverableSourcePath(record),
          // Filled in one batch below; the per-record value is a placeholder.
          ownerCount: 0,
        });
        if (limit != null && broken.length >= limit) return withOwnerCounts(broken);
      }
      if (records.length < pageSize) return withOwnerCounts(broken);
      offset += records.length;
    }
  };

  const listBrokenArtifacts = (args: { limit?: number } = {}): ComputerUseArtifactBrokenRecord[] => {
    const limit = Math.max(1, Math.min(2000, Math.floor(args.limit ?? 1000)));
    return collectBrokenArtifacts(limit);
  };

  type PreparedIngest = {
    request: ComputerUseArtifactIngestionRequest;
    owners: ComputerUseArtifactOwner[];
    callerRoot: string | null;
    laneId: string | null;
    proofSource: ComputerUseProofSource;
    policy: AttachPolicy;
    /** An attach, or a capture whose hash is re-checked, is hashed while filing; other captures later, if ever. */
    hashAtFiling: boolean;
    /** The hash each input had when ADE captured it, or null when there is nothing to re-check. */
    capturedSha256: string[] | null;
    entries: Array<{
      input: ComputerUseArtifactInput;
      kind: ComputerUseArtifactKind;
      title: string;
      stored: ResolvedStoredArtifact;
    }>;
    /** Removes files this call copied into the store, when it is refused. */
    discard: () => void;
  };

  /**
   * Resolves every input before anything is persisted. `resolveStoredUri`
   * throws (missing file, non-importable type, denied source), and a
   * half-committed batch would leave the agent's retry inserting the
   * already-stored inputs a second time.
   */
  const prepareIngest = (request: ComputerUseArtifactIngestionRequest): PreparedIngest => {
    const owners = dedupeOwners(request.owners ?? []);
    const callerRoot = toOptionalString(request.callerRoot);
    const laneId = resolveLaneIdForOwners(owners);
    if (!hasDrawerOwner(owners)) {
      // Not refused: a CTO scene still legitimately files with no owner when
      // no call is on a chat. But it IS worth a line, because a record with
      // no owner is invisible in every drawer, and a run whose proof went
      // nowhere left no trace of that anywhere until now.
      args.logger?.warn("computer_use.artifact_ingest_without_owner", {
        backend: request.backend?.name ?? null,
        toolName: request.backend?.toolName ?? null,
        callerRoot,
        ownerKinds: owners.map((owner) => owner.kind),
      });
    }
    // The broker accepts extra roots only from its own lane table. The RPC
    // supplies `callerRoot` after authenticating it, but callers cannot turn
    // an arbitrary path into an import root merely by placing it in metadata.
    const requestImportRoots = laneId ? resolveLaneRoots(new Set([laneId])) : [];
    // No provenance means an agent or a person attached a file that already
    // existed. That is the case to check. ADE's recorders and captures say
    // so, and they always write new bytes.
    const proofSource: ComputerUseProofSource = request.provenance?.source ?? "attached";
    const refuseDuplicates = request.provenance?.refuseDuplicates ?? proofSource === "attached";
    const flagOlderMedia = request.provenance?.flagOlderMedia ?? proofSource === "attached";
    const capturedSha256 = proofSource === "attached" ? null : request.provenance?.capturedSha256 ?? null;
    const stagedFilePaths: string[] = [];
    const discard = () => {
      for (const stagedFilePath of stagedFilePaths) {
        try {
          fs.rmSync(stagedFilePath, { force: true });
        } catch {
          // Preserve the refusal; cleanup is best-effort.
        }
      }
    };
    const entries: PreparedIngest["entries"] = [];
    try {
      for (const input of request.inputs) {
        const kind = normalizeInputKind(input);
        const title = toOptionalString(input.title) ?? defaultTitleForKind(kind);
        const stored = resolveStoredUri(input, kind, title, callerRoot, requestImportRoots);
        if (stored.stagedFilePath) stagedFilePaths.push(stored.stagedFilePath);
        entries.push({ input, kind, title, stored });
      }
    } catch (error) {
      discard();
      throw error;
    }
    return {
      request,
      owners,
      callerRoot,
      laneId,
      proofSource,
      policy: proofJudge.policyFor(owners, {
        refuseDuplicates,
        flagOlderMedia,
        toolName: request.backend?.toolName ?? null,
      }),
      hashAtFiling: refuseDuplicates || proofSource === "attached" || capturedSha256 !== null,
      capturedSha256,
      entries,
      discard,
    };
  };

  /** The file each entry still needs hashed, or null when it has a hash or needs none. */
  const pathToHash = (prepared: PreparedIngest, entry: PreparedIngest["entries"][number]): string | null =>
    !entry.stored.fingerprint && prepared.hashAtFiling ? entry.stored.storedFilePath : null;

  /** Judges each entry against existing proof, then writes the rows. */
  const commitIngest = (
    prepared: PreparedIngest,
    fingerprints: Array<ContentFingerprint | null>,
  ): ComputerUseArtifactIngestionResult => {
    const { request, owners, callerRoot, laneId, proofSource, policy } = prepared;
    const recordedFrom = proofSource === "ade-recorder" ? validIsoOrNull(request.provenance?.recordedFrom) : null;
    const recordedTo = proofSource === "ade-recorder" ? validIsoOrNull(request.provenance?.recordedTo) : null;
    const warnings: string[] = [];
    const turnId = readOwnerTurnId(owners);
    const judged: Array<PreparedIngest["entries"][number] & {
      fingerprint: ContentFingerprint | null;
      /** Size only, for a file not hashed at filing; it keeps the duplicate check's size filter cheap. */
      unhashedBytes: number | null;
      mediaCreatedAt: string | null;
      recordedBeforeRequest: boolean;
    }> = [];
    try {
      prepared.entries.forEach((entry, index) => {
        const fingerprint = fingerprints[index] ?? null;
        const judgement = proofJudge.judgeInput({
          storedFilePath: entry.stored.storedFilePath,
          fromCallerFile: entry.stored.fromCallerFile,
          fingerprint,
          earlier: judged,
          policy,
        });
        if (judgement.warning) warnings.push(judgement.warning);
        let unhashedBytes: number | null = null;
        if (!fingerprint && entry.stored.storedFilePath) {
          try {
            unhashedBytes = fs.statSync(entry.stored.storedFilePath).size;
          } catch {
            unhashedBytes = null;
          }
        }
        judged.push({ ...entry, fingerprint, unhashedBytes, ...judgement });
      });
    } catch (error) {
      prepared.discard();
      throw error;
    }
    const writeRows = () => judged.map(({ input, kind, title, stored, fingerprint, unhashedBytes, mediaCreatedAt, recordedBeforeRequest }) => {
      const { uri, storageKind, mimeType } = stored;
      const metadata = {
        ...callerMetadata(input.metadata),
        sourcePath: toOptionalString(input.path),
        sourceUri: toOptionalString(input.uri),
        rawType: toOptionalString(input.rawType),
        ...(callerRoot ? { callerRoot } : {}),
        proofSource,
        ...(recordedFrom ? { recordedFrom } : {}),
        ...(recordedTo ? { recordedTo } : {}),
        ...(fingerprint ? { contentSha256: fingerprint.sha256, contentBytes: fingerprint.bytes } : {}),
        ...(!fingerprint && unhashedBytes !== null ? { contentBytes: unhashedBytes } : {}),
        ...(mediaCreatedAt ? { mediaCreatedAt } : {}),
        ...(recordedBeforeRequest ? { recordedBeforeRequest: true } : {}),
        ...(turnId ? { turnId } : {}),
      };
      const record = insertArtifactRecord({
        kind,
        backendStyle: normalizeBackendStyle(request.backend.style),
        backendName: request.backend.name,
        sourceToolName: toOptionalString(request.backend.toolName) ?? toOptionalString(request.backend.command),
        originalType: toOptionalString(input.rawType) ?? toOptionalString(input.kind),
        title,
        description: toOptionalString(input.description),
        uri,
        storageKind,
        mimeType,
        metadata,
        laneId,
      });
      for (const owner of owners) insertLink(record.id, owner);
      return record;
    });
    let artifacts: ComputerUseArtifactRecord[];
    // One transaction, so a failed insert files nothing and a retry does not
    // file the first rows again. A savepoint, so it also nests safely.
    db.run("savepoint computer_use_ingest");
    try {
      artifacts = writeRows();
      db.run("release computer_use_ingest");
    } catch (error) {
      try {
        db.run("rollback to computer_use_ingest");
        db.run("release computer_use_ingest");
      } catch {
        // Keep the insert error.
      }
      prepared.discard();
      throw error;
    }
    // After the commit, so no listener reads a row that was rolled back.
    for (const record of artifacts) {
      for (const owner of owners) {
        emit({ type: "artifact-linked", artifactId: record.id, at: nowIso(), owner });
      }
      emit({ type: "artifact-ingested", artifactId: record.id, at: nowIso(), owner: owners[0] ?? null });
    }
    // A proof was filed; a scene still shares this table but is only an index.
    if (artifacts.some((artifact) => !(isRecord(artifact.metadata) && artifact.metadata.kind === SCENE_STILL_METADATA_KIND))) {
      markFeatureFound("proof");
    }
    return {
      artifacts,
      links: readLinkRows(artifacts.map((artifact) => artifact.id)),
      ...(warnings.length ? { warnings } : {}),
    };
  };

  const listArtifacts = (args: ComputerUseArtifactListArgs = {}): ComputerUseArtifactView[] => {
    // Public callers cap ordinary list responses at 200. Internal proof
    // maintenance may request up to the broken-record audit ceiling so it
    // can authorize a bounded batch without one lookup per artifact.
    const limit = Math.max(1, Math.min(2000, Math.floor(args.limit ?? 50)));
    // The metadata-kind filters run IN THE QUERY, not over its result: they
    // interact with `limit`, and filtering afterwards would let 50 scene
    // stills push every proof row out of a drawer listing that then showed
    // nothing.
    const metadataFilter = buildMetadataKindFilter(args);
    let artifacts: ComputerUseArtifactRecord[] = [];
    const artifactId = toOptionalString(args.artifactId);
    const ownerKind = args.owner?.kind ?? args.ownerKind ?? null;
    const ownerId = args.owner?.id ?? toOptionalString(args.ownerId);
    if (artifactId) {
      const record = readArtifactById(artifactId);
      // A named owner scopes a lookup by id too: callers pass the owner so
      // that a cited id from another chat or lane comes back as nothing.
      const owned = !record || !ownerKind || !ownerId
        || (ownerKind === "lane" && record.laneId === ownerId)
        || readLinkRows([record.id]).some((link) => link.ownerKind === ownerKind && link.ownerId === ownerId);
      artifacts = record && owned && (!args.kind || record.kind === args.kind) && matchesMetadataKindFilter(record, args) ? [record] : [];
    } else {
    if (ownerKind && ownerId) {
      artifacts = readArtifactRows(
        `
          select distinct a.id, a.artifact_kind, a.backend_style, a.backend_name, a.source_tool_name,
                 a.original_type, a.title, a.description, a.uri, a.storage_kind, a.mime_type,
                 a.metadata_json, a.lane_id, a.created_at
          from computer_use_artifacts a
          left join computer_use_artifact_links l
            on l.artifact_id = a.id
           and l.project_id = ?
          where a.project_id = ?
            and (
              (l.owner_kind = ? and l.owner_id = ?)
              or (? = 'lane' and a.lane_id = ?)
            )
            ${args.kind ? "and a.artifact_kind = ?" : ""}
            ${metadataFilter.sql("a.")}
          order by a.created_at desc
          limit ?
        `,
        [
          projectId,
          projectId,
          ownerKind,
          ownerId,
          ownerKind,
          ownerId,
          ...(args.kind ? [args.kind] : []),
          ...metadataFilter.params,
          limit,
        ],
      );
    } else {
      artifacts = readArtifactRows(
        `
          select ${ARTIFACT_SELECT_COLUMNS}
          from computer_use_artifacts
          where project_id = ?
            ${args.kind ? "and artifact_kind = ?" : ""}
            ${metadataFilter.sql("")}
          order by created_at desc
          limit ?
        `,
        [projectId, ...(args.kind ? [args.kind] : []), ...metadataFilter.params, limit],
      );
    }
    }
    const links = readLinkRows(artifacts.map((artifact) => artifact.id));
    const linksByArtifact = new Map<string, ComputerUseArtifactLink[]>();
    for (const link of links) {
      const bucket = linksByArtifact.get(link.artifactId) ?? [];
      bucket.push(link);
      linksByArtifact.set(link.artifactId, bucket);
    }
    return artifacts.map((artifact) => toArtifactView(artifact, linksByArtifact.get(artifact.id) ?? []));
  };

  /** Adds `owner` to each artifact that lacks it. All or none, in one savepoint. */
  const linkArtifactsToOwner = (artifactIds: string[], owner: ComputerUseArtifactOwner): ComputerUseArtifactView[] => {
    const ids = [...new Set(artifactIds.map((id) => String(id ?? "").trim()).filter(Boolean))];
    const missing = ids.filter((id) => !readArtifactById(id));
    if (missing.length) throw new Error(`Computer-use artifact not found: ${missing.join(", ")}`);
    const at = nowIso();
    const added: string[] = [];
    // A savepoint, like ingest: one call links all or none, and it nests.
    db.run("savepoint computer_use_link");
    try {
      for (const artifactId of ids) {
        const existing = readLinkRows([artifactId])
          .some((link) => link.ownerKind === owner.kind && link.ownerId === owner.id);
        if (existing) continue;
        insertLink(artifactId, owner);
        added.push(artifactId);
      }
      db.run("release computer_use_link");
    } catch (error) {
      try {
        db.run("rollback to computer_use_link");
        db.run("release computer_use_link");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    }
    for (const artifactId of added) {
      emit({
        type: "artifact-linked",
        artifactId,
        at,
        owner: { kind: owner.kind, id: owner.id, relation: owner.relation ?? "attached_to" },
      });
    }
    return ids.map((artifactId) => toArtifactView(readArtifactById(artifactId)!, readLinkRows([artifactId])));
  };

  return {
    /** The artifact's file on disk, confined to the artifacts directory; null for links or paths outside it. */
    resolveArtifactFilePath(artifact: Pick<ComputerUseArtifactRecord, "storageKind" | "uri">): string | null {
      return resolveArtifactFilePath(artifact);
    },

    /**
     * Files proof that needs no file hashed here: ADE's own captures, text, and
     * copies (a copy is hashed as it is made). A file that would have to be
     * read again for its hash goes through `ingestAsync`, so the hash never
     * holds the event loop.
     */
    ingest(request: ComputerUseArtifactIngestionRequest): ComputerUseArtifactIngestionResult {
      const prepared = prepareIngest(request);
      if (prepared.entries.some((entry) => pathToHash(prepared, entry))) {
        prepared.discard();
        throw new Error("This proof needs its bytes hashed while filing. File it with ingestAsync.");
      }
      const fingerprints = prepared.entries.map((entry) => entry.stored.fingerprint);
      return commitIngest(proofJudge.downgradeIfChanged(prepared, fingerprints), fingerprints);
    },

    /** Files any proof, streaming the hash an attach or a re-checked capture needs. */
    async ingestAsync(request: ComputerUseArtifactIngestionRequest): Promise<ComputerUseArtifactIngestionResult> {
      const prepared = prepareIngest(request);
      const fingerprints = await Promise.all(prepared.entries.map(async (entry) => {
        const target = pathToHash(prepared, entry);
        return entry.stored.fingerprint ?? (target ? await hashFile(target) : null);
      }));
      return commitIngest(proofJudge.downgradeIfChanged(prepared, fingerprints), fingerprints);
    },

    /** Late wiring for the chat service, which is built after the broker. */
    setChatTurnStartResolver: proofJudge.setChatTurnStartResolver,

    /** Late wiring for the chat service: the turn id new proof is stamped with. */
    setChatTurnIdResolver(resolver: ((sessionId: string) => string | null | undefined) | null): void {
      resolveChatTurnId = resolver;
    },

    listArtifacts,

    /**
     * The proof among `ids` that one of `owners` holds: linked to it, or, for
     * a lane, captured in it. Scene stills are not proof. Each id is read on
     * its own, so an old item is not lost behind a listing limit.
     */
    findProofForOwners(args: { ids: string[]; owners: Array<Pick<ComputerUseArtifactOwner, "kind" | "id">> }): ComputerUseArtifactView[] {
      const found = new Map<string, ComputerUseArtifactView>();
      for (const artifactId of new Set(args.ids)) {
        for (const owner of args.owners) {
          const [artifact] = listArtifacts({ ownerKind: owner.kind, ownerId: owner.id, artifactId, ...PROOF_LISTING_ARTIFACT_FILTER, limit: 1 });
          if (artifact) {
            found.set(artifact.id, artifact);
            break;
          }
        }
      }
      return [...found.values()];
    },


    deleteArtifacts,
    listBrokenArtifacts,

    /** Drop every unrenderable record. Files were never there to remove. */
    pruneBrokenArtifacts(): ComputerUseArtifactDeleteResult {
      const broken = collectBrokenArtifacts(null);
      if (!broken.length) return { deleted: [], missing: [], failed: [], freedBytes: 0 };
      return deleteArtifacts({ artifactIds: broken.map((entry) => entry.artifactId) });
    },

    /**
     * Re-import a broken record's original file when it still exists on disk,
     * turning a dead row back into a viewable artifact.
     */
    recoverArtifact(args: { artifactId: string }): ComputerUseArtifactView {
      const artifactId = toOptionalString(args?.artifactId);
      if (!artifactId) throw new Error("artifactId is required.");
      const record = readArtifactById(artifactId);
      if (!record) throw new Error(`Computer-use artifact not found: ${artifactId}`);
      if (resolveAvailability(record) === "available") {
        return toArtifactView(record, readLinkRows([artifactId]));
      }
      const source = resolveRecoverableSource(record);
      if (source.status === "ambiguous") {
        throw new Error(
          `The original file for "${record.title}" matches multiple surviving roots and cannot be recovered safely: `
          + source.paths.join(", "),
        );
      }
      if (source.status === "missing") {
        throw new AdeExpectedError(
          `The original file for "${record.title}" no longer exists, so it cannot be recovered. Remove the record instead.`,
          "user",
        );
      }
      const sourcePath = source.path;
      const artifactLaneRoots = resolveArtifactLaneRoots(record);
      const recoveryImportRoots = [...allowedImportRoots, ...artifactLaneRoots];
      if (!isAllowedExternalArtifactSource(sourcePath, recoveryImportRoots)
        || isDeniedArtifactSource(sourcePath, deniedImportRoots)) {
        throw outsideImportRootsError(sourcePath, recoveryImportRoots);
      }
      // Recovery re-imports bytes from a surviving lane worktree, so it is an
      // import like any other and gets the same file-type gate.
      if (!isImportableArtifactFile(sourcePath)) {
        throw new AdeExpectedError(`Artifact file type is not importable as proof: ${sourcePath}`, "user");
      }
      const extension = inferArtifactExtension({ path: sourcePath }, record.kind);
      const targetPath = createComputerUseArtifactPath(projectRoot, record.title, extension);
      secureCopyFromDescriptor(sourcePath, targetPath);
      db.run(
        "update computer_use_artifacts set uri = ?, storage_kind = 'file' where id = ? and project_id = ?",
        [toProjectArtifactUri(projectRoot, targetPath), artifactId, projectId],
      );
      const refreshed = readArtifactById(artifactId);
      if (!refreshed) throw new Error(`Failed to refresh computer-use artifact: ${artifactId}`);
      return toArtifactView(refreshed, readLinkRows([artifactId]));
    },

    /**
     * Lane cascade. Deleting a lane deletes the captures taken in it — that is
     * the behaviour users expect from "delete the lane and its stuff".
     * Artifacts also linked to a chat outside the lane are kept so a shared
     * capture never disappears from a chat the user did not delete.
     */
    deleteArtifactsForLane(args: { laneId: string }): ComputerUseArtifactDeleteResult {
      const laneId = toOptionalString(args?.laneId);
      if (!laneId) throw new Error("laneId is required.");
      const rows = db.all<{ id: string }>(
        `
          select a.id
          from computer_use_artifacts a
          where a.project_id = ?
            and (
              a.lane_id = ?
              or exists (
                select 1 from computer_use_artifact_links l
                where l.artifact_id = a.id
                  and l.owner_kind = 'lane'
                  and l.owner_id = ?
              )
            )
            and not exists (
              select 1
              from computer_use_artifact_links l2
              join terminal_sessions s on s.id = l2.owner_id
              where l2.artifact_id = a.id
                and l2.owner_kind = 'chat_session'
                and s.lane_id is not null
                and s.lane_id <> ?
            )
        `,
        [projectId, laneId, laneId, laneId],
      );
      if (!rows.length) return { deleted: [], missing: [], failed: [], freedBytes: 0 };
      return deleteArtifacts({ artifactIds: rows.map((row) => row.id) });
    },

    /** Drop every artifact record for the project (used by "clear local data"). */
    deleteAllArtifacts(): ComputerUseArtifactDeleteResult {
      const rows = db.all<{ id: string }>(
        "select id from computer_use_artifacts where project_id = ?",
        [projectId],
      );
      if (!rows.length) return { deleted: [], missing: [], failed: [], freedBytes: 0 };
      return deleteArtifacts({ artifactIds: rows.map((row) => row.id) });
    },

    /**
     * True when an artifact row stores its bytes at `filePath`. The broker
     * references a file under `.ade/artifacts` in place, so a module that
     * cleans up its own scratch files there asks first.
     */
    isFileReferenced(filePath: string): boolean {
      const name = path.basename(filePath);
      if (!name) return false;
      const escaped = name.replace(/[\\%_]/g, (char) => `\\${char}`);
      const rows = readArtifactRows(
        `
          select ${ARTIFACT_SELECT_COLUMNS}
          from computer_use_artifacts
          where project_id = ?
            and storage_kind = 'file'
            and uri like ? escape '\\'
        `,
        [projectId, `%${escaped}`],
      );
      return rows.some((record) => pathsEqual(resolveArtifactFilePath(record), filePath));
    },

    /**
     * Drop records whose stored file lived at or under `removedPath`. Called
     * after Settings → Disk space removes proof files so the rows never outlive
     * the bytes.
     */
    purgeArtifactRecordsUnder(removedPath: string): ComputerUseArtifactDeleteResult {
      const root = path.resolve(removedPath);
      const rows = readArtifactRows(
        `
          select ${ARTIFACT_SELECT_COLUMNS}
          from computer_use_artifacts
          where project_id = ?
            and storage_kind = 'file'
        `,
        [projectId],
      );
      const ids = rows
        .filter((record) => {
          const filePath = resolveArtifactFilePath(record);
          if (!filePath) return false;
          return filePath === root || filePath.startsWith(root + path.sep);
        })
        .map((record) => record.id);
      if (!ids.length) return { deleted: [], missing: [], failed: [], freedBytes: 0 };
      return deleteArtifacts({ artifactIds: ids });
    },

    /**
     * Records that these artifacts were posted to a pull request: one
     * `github_pr` owner link each, relation `published_to`, keyed by the PR's
     * URL. Posting again adds nothing; the link from the first post stays.
     * The caller has already checked that it owns every artifact.
     */
    linkArtifactsToPullRequest(args: {
      artifactIds: string[];
      prUrl: string;
      commentUrl?: string | null;
    }): ComputerUseArtifactView[] {
      const prUrl = String(args.prUrl ?? "").trim();
      if (!/^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d+\/?$/.test(prUrl)) {
        throw new Error("prUrl must be a pull request URL, such as https://github.com/owner/repo/pull/12.");
      }
      const commentUrl = toOptionalString(args.commentUrl);
      const ids = [...new Set(args.artifactIds.map((id) => String(id ?? "").trim()).filter(Boolean))];
      const missing = ids.filter((id) => !readArtifactById(id));
      if (missing.length) throw new Error(`Computer-use artifact not found: ${missing.join(", ")}`);
      const at = nowIso();
      // A savepoint, like ingest: one call links all or none, and it nests.
      db.run("savepoint computer_use_publish");
      try {
        for (const artifactId of ids) {
          const existing = readLinkRows([artifactId])
            .some((link) => link.ownerKind === "github_pr" && link.ownerId === prUrl);
          if (existing) continue;
          insertLink(artifactId, {
            kind: "github_pr",
            id: prUrl,
            relation: "published_to",
            metadata: { publishedAt: at, ...(commentUrl ? { commentUrl } : {}) },
          });
        }
        db.run("release computer_use_publish");
      } catch (error) {
        try {
          db.run("rollback to computer_use_publish");
          db.run("release computer_use_publish");
        } catch {
          // The original error is the one worth reporting.
        }
        throw error;
      }
      const views = ids.map((artifactId) => {
        const record = readArtifactById(artifactId)!;
        return toArtifactView(record, readLinkRows([artifactId]));
      });
      for (const view of views) {
        emit({
          type: "artifact-linked",
          artifactId: view.id,
          at,
          owner: { kind: "github_pr", id: prUrl, relation: "published_to" },
        });
      }
      return views;
    },

    /**
     * Shows proof another chat filed in this chat too, without a copy: one
     * more owner link on the same record. The CTO uses it to put a child's
     * screenshot in its own answer. The record keeps its lane and its first
     * owner, so deleting it there removes it here too.
     */
    /**
     * Refuses `absolutePath` the way ingest refuses a caller's file: a
     * secret, or outside the import roots. For a caller that turns the file
     * into another one first (an MP4 copy) and would otherwise only have the
     * copy checked.
     */
    assertImportableSource(absolutePath: string): void {
      if (isDeniedArtifactSource(absolutePath, deniedImportRoots)) {
        throw new Error(`Artifact path is not allowed as a proof source: ${absolutePath}`);
      }
      try {
        resolvePathWithinRoot(layout.artifactsDir, absolutePath);
        return;
      } catch {
        // Not filed proof already; it has to sit in an import root.
      }
      if (!isAllowedExternalArtifactSource(absolutePath, allowedImportRoots)) {
        throw outsideImportRootsError(absolutePath, allowedImportRoots);
      }
    },

    linkArtifactsToChat(args: { artifactIds: string[]; chatSessionId: string }): ComputerUseArtifactView[] {
      const chatSessionId = String(args.chatSessionId ?? "").trim();
      if (!chatSessionId) throw new Error("chatSessionId is required.");
      return linkArtifactsToOwner(args.artifactIds, {
        kind: "chat_session",
        id: chatSessionId,
        relation: "attached_to",
        metadata: { sharedAt: nowIso() },
      });
    },

    updateArtifactReview(args: ComputerUseArtifactReviewArgs): ComputerUseArtifactView {
      const artifactId = String(args.artifactId ?? "").trim();
      if (!artifactId.length) throw new Error("artifactId is required.");
      const updated = updateArtifactMetadata(artifactId, (current) => ({
        ...current,
        ...(args.reviewState ? { reviewState: args.reviewState } : {}),
        ...(args.workflowState ? { workflowState: args.workflowState } : {}),
        ...(args.reviewNote !== undefined ? { reviewNote: toOptionalString(args.reviewNote) } : {}),
      }));
      emit({
        type: "artifact-reviewed",
        artifactId,
        at: nowIso(),
        owner: updated.links[0]
          ? {
              kind: updated.links[0].ownerKind,
              id: updated.links[0].ownerId,
              relation: updated.links[0].relation,
              metadata: updated.links[0].metadata,
            }
          : null,
      });
      return updated;
    },

    readArtifactPreview(args: { uri?: string }): Promise<string | null> {
      return readArtifactPreviewDataUrl({
        uri: args?.uri,
        projectRoot,
        artifactsDir: layout.artifactsDir,
      });
    },

    readArtifactRange(args: { uri?: string; offset?: number; length?: number; variant?: "display" }) {
      return readArtifactRangeChunk({
        uri: args?.uri,
        offset: args?.offset,
        length: args?.length,
        variant: args?.variant,
        projectRoot,
        artifactsDir: layout.artifactsDir,
        displayCopies,
      });
    },

    getBackendStatus,
  };
}

export type ComputerUseArtifactBrokerService = ReturnType<typeof createComputerUseArtifactBrokerService>;
