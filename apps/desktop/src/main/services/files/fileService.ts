import { createHash } from "node:crypto";
import type fs from "node:fs";
import path from "node:path";
import type {
  FileChangeEvent,
  FileContent,
  FileTreeChangeStatus,
  FileTreeNode,
  FileTreeStatusEntry,
  FilesCreateDirectoryArgs,
  FilesCreateFileArgs,
  FilesDeleteArgs,
  FilesGitBlameArgs,
  FilesGitBlameLine,
  FilesGitBlameResult,
  FilesGitStatusEvent,
  FilesListTreeArgs,
  FilesListTreeChildrenArgs,
  FilesListTreeChildrenResult,
  FilesListWorkspacesArgs,
  FilesOpenExternalPathArgs,
  FilesOpenExternalPathResult,
  FilesQuickOpenArgs,
  FilesReadFileRangeArgs,
  FilesReadFileRangeResult,
  FilesRefreshGitDecorationsArgs,
  FilesQuickOpenItem,
  FilesReadFileArgs,
  FilesRenameArgs,
  FilesSearchTextArgs,
  FilesSearchTextMatch,
  FilesWatchArgs,
  FilesWorkspace,
  FilesWriteReceipt,
  FilesWriteTextArgs
} from "../../../shared/types";
import type { createLaneService } from "../lanes/laneService";
import type { ExternalFilesWorkspaceRegistry } from "./externalFilesWorkspaceRegistry";
import { parseGitOwnershipError, runGit } from "../git/git";
import {
  hasNullByte,
  isPathEscapeError,
  normalizeRelative,
  resolvePathWithinRoot,
  secureMkdirWithinRoot,
  secureRenameWithinRoot,
  secureWriteFileWithinRoot,
  readFileWithinRootSecure,
  secureWriteAtomicWithinRoot,
  withUserPath,
} from "../shared/utils";
import { createFileWatcherService } from "./fileWatcherService";
import { markFeatureFound } from "../onboarding/featureFound";
import { createFileSearchIndexService } from "./fileSearchIndexService";
import { nonAsarFs } from "../shared/nonAsarFs";
import { removeTreeOffProcess } from "../shared/removeTreeOffProcess";
import { AdeExpectedError, markExpected } from "../../../shared/expectedError";
import { BRAND } from "../../../shared/brand";
import { isAdeDirName, isUnderAdeDirRelative } from "../../../shared/adeDirNames";
import { isVolatileAdeRuntimePath } from "../../../shared/adeLayout";
import { projectAttachmentsDir } from "../../../shared/chatAttachmentStagingFs";
import { MAX_INLINE_PICTURE_BYTES, sniffWebPictureType } from "../../../shared/imageSniff";
import { pathIsWithinRoot } from "../../../shared/pathContainment";
export { createExternalFilesWorkspaceRegistry, type ExternalFilesWorkspaceRegistry } from "./externalFilesWorkspaceRegistry";

export type FileServiceLaneAdapter = Pick<
  ReturnType<typeof createLaneService>,
  "getFilesWorkspaces" | "resolveWorkspaceById" | "getLaneBaseAndBranch"
>;

const MAX_EDITOR_TEXT_READ_BYTES = 1024 * 1024;
const MAX_INLINE_IMAGE_PREVIEW_BYTES = 1024 * 1024;
/**
 * The most a caller may raise that to (`FilesReadFileArgs.maxImageBytes`):
 * DAEX MCP's picture limit, which fits the relay's 4 MiB answer once base64
 * grows it by a third.
 */
const MAX_REQUESTED_INLINE_IMAGE_BYTES = MAX_INLINE_PICTURE_BYTES;
const MAX_INLINE_BINARY_BYTES = 256 * 1024;
const MAX_TREE_CHILDREN_PER_DIRECTORY = 1_000;
// Streaming reads: first chunk size for an oversized text file, and the hard cap
// on a single readFileRange request.
const STREAM_FIRST_CHUNK_BYTES = 256 * 1024;
const MAX_RANGE_READ_BYTES = 512 * 1024;
const DEFAULT_RANGE_READ_BYTES = 256 * 1024;
const GIT_BLAME_TIMEOUT_MS = 5_000;
const GIT_STATUS_CACHE_TTL_MS = 5_000;
const GIT_STATUS_BACKGROUND_TIMEOUT_MS = 2_000;
const GIT_STATUS_FOREGROUND_TIMEOUT_MS = 10_000;
const PAGED_DIRECTORY_ENTRIES_CACHE_TTL_MS = 2_000;
const PAGED_DIRECTORY_ENTRIES_CACHE_MAX = 32;
const TEXT_EXTENSIONS = new Set([
  ".bash",
  ".c",
  ".cc",
  ".cfg",
  ".cjs",
  ".conf",
  ".cpp",
  ".cs",
  ".css",
  ".csv",
  ".cts",
  ".env",
  ".fish",
  ".go",
  ".h",
  ".hpp",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".jsonc",
  ".jsx",
  ".less",
  ".log",
  ".md",
  ".mmd",
  ".mermaid",
  ".mdx",
  ".mjs",
  ".mts",
  ".py",
  ".rb",
  ".rs",
  ".sass",
  ".scss",
  ".sh",
  ".sql",
  ".swift",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
  ".zsh",
]);
const BASE64_RANGE_EXTENSIONS = new Set([
  ".7z",
  ".bin",
  ".bz2",
  ".dat",
  ".db",
  ".dmg",
  ".gz",
  ".iso",
  ".rar",
  ".sqlite",
  ".tar",
  ".tgz",
  ".wasm",
  ".xz",
  ".zip",
  ".pdf",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
  ".mp3",
  ".m4a",
  ".aac",
  ".wav",
  ".weba",
  ".flac",
  ".ogg",
  ".oga",
  ".opus",
  ".mp4",
  ".m4v",
  ".mov",
  ".webm",
  ".ogv",
  ".avi",
  ".mkv",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".xls",
  ".xlsx",
]);

const DOCUMENT_MIME_BY_EXTENSION = new Map<string, string>([
  [".pdf", "application/pdf"],
  [".doc", "application/msword"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".ppt", "application/vnd.ms-powerpoint"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".xls", "application/vnd.ms-excel"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
]);

const AUDIO_MIME_BY_EXTENSION = new Map<string, string>([
  [".aac", "audio/aac"],
  [".flac", "audio/flac"],
  [".m4a", "audio/mp4"],
  [".mp3", "audio/mpeg"],
  [".oga", "audio/ogg"],
  [".ogg", "audio/ogg"],
  [".opus", "audio/ogg"],
  [".wav", "audio/wav"],
  [".weba", "audio/webm"],
]);

const VIDEO_MIME_BY_EXTENSION = new Map<string, string>([
  [".avi", "video/x-msvideo"],
  [".m4v", "video/mp4"],
  [".mkv", "video/x-matroska"],
  [".mov", "video/quicktime"],
  [".mp4", "video/mp4"],
  [".ogv", "video/ogg"],
  [".webm", "video/webm"],
]);

const OTHER_BINARY_MIME_BY_EXTENSION = new Map<string, string>([
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function containsDotGit(absPath: string): boolean {
  const parts = absPath.split(path.sep);
  return parts.includes(".git");
}

function languageIdFromPath(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  if (isImagePath(relPath)) return "image";
  if (ext === ".ts" || ext === ".tsx") return "typescript";
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") return "javascript";
  if (ext === ".json") return "json";
  if (ext === ".yml" || ext === ".yaml") return "yaml";
  if (ext === ".md") return "markdown";
  if (ext === ".py") return "python";
  if (ext === ".rs") return "rust";
  if (ext === ".go") return "go";
  if (ext === ".java") return "java";
  if (ext === ".c" || ext === ".h" || ext === ".cpp" || ext === ".hpp") return "cpp";
  if (ext === ".sh" || ext === ".bash") return "shell";
  if (ext === ".css") return "css";
  if (ext === ".html") return "html";
  return "plaintext";
}

function isImagePath(relPath: string): boolean {
  return inferImageMimeType(relPath) !== null;
}

function inferImageMimeType(relPath: string): string | null {
  const ext = path.extname(relPath).toLowerCase();
  switch (ext) {
    case ".avif":
      return "image/avif";
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    case ".ico":
    case ".cur":
      return "image/x-icon";
    case ".jpg":
    case ".jpeg":
    case ".jfif":
    case ".pjpeg":
    case ".pjp":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml";
    case ".webp":
      return "image/webp";
    default:
      return null;
  }
}

function inferBinaryMimeType(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  return (
    inferImageMimeType(relPath)
    ?? AUDIO_MIME_BY_EXTENSION.get(ext)
    ?? VIDEO_MIME_BY_EXTENSION.get(ext)
    ?? DOCUMENT_MIME_BY_EXTENSION.get(ext)
    ?? OTHER_BINARY_MIME_BY_EXTENSION.get(ext)
    ?? "application/octet-stream"
  );
}

function shouldReturnRangeAsBase64(relPath: string): boolean {
  return isImagePath(relPath) || BASE64_RANGE_EXTENSIONS.has(path.extname(relPath).toLowerCase());
}

function looksLikeBinary(buf: Buffer, relPath: string): boolean {
  if (hasNullByte(buf)) return true;
  if (TEXT_EXTENSIONS.has(path.extname(relPath).toLowerCase())) return false;

  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.length === 0) return false;

  const decoded = sample.toString("utf8");
  const replacementChars = decoded.match(/\uFFFD/g)?.length ?? 0;
  if (replacementChars > 0) {
    return replacementChars / decoded.length > 0.01;
  }

  let suspiciousControlChars = 0;
  for (const byte of sample) {
    const isAllowedWhitespace = byte === 9 || byte === 10 || byte === 12 || byte === 13;
    if (byte < 32 && !isAllowedWhitespace) {
      suspiciousControlChars += 1;
    }
  }
  return suspiciousControlChars / sample.length > 0.3;
}

function isAlwaysIgnoredPath(normalized: string): boolean {
  return (
    normalized.startsWith(".git/") ||
    normalized === ".git" ||
    normalized.startsWith("node_modules/") ||
    isUnderAdeDirRelative(normalized)
  );
}


/**
 * Largest prefix length of `buf` that ends on a complete UTF-8 sequence, so a
 * range read never splits a multi-byte character across two chunks. Returns the
 * byte count to keep.
 */
function completeUtf8ByteLength(buf: Buffer): number {
  let trailing = 0;
  let i = buf.length;
  while (i > 0 && (buf[i - 1] & 0b1100_0000) === 0b1000_0000 && trailing < 3) {
    i -= 1;
    trailing += 1;
  }
  if (i === 0) return buf.length; // all continuation bytes — leave untouched
  const lead = buf[i - 1];
  let seqLen = 1;
  if ((lead & 0b1000_0000) === 0) seqLen = 1;
  else if ((lead & 0b1110_0000) === 0b1100_0000) seqLen = 2;
  else if ((lead & 0b1111_0000) === 0b1110_0000) seqLen = 3;
  else if ((lead & 0b1111_1000) === 0b1111_0000) seqLen = 4;
  const have = 1 + trailing;
  return have >= seqLen ? buf.length : i - 1;
}

async function readFilePrefix(absPath: string, maxBytes: number): Promise<Buffer> {
  const fd = await nonAsarFs.promises.open(absPath, "r");
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    return bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
  } finally {
    await fd.close();
  }
}

function omittedFileContent(args: {
  relPath: string;
  size: number;
  encoding: "utf-8" | "base64";
  mimeType?: string | null;
  reason: FileContent["omittedReason"];
}): FileContent {
  return {
    content: "",
    encoding: args.encoding,
    size: args.size,
    languageId: languageIdFromPath(args.relPath),
    isBinary: true,
    previewKind: "binary",
    mimeType: args.mimeType ?? null,
    contentOmitted: true,
    omittedReason: args.reason,
  };
}

/** A batch stops at each submodule it meets, so this is how many it can get past. */
const CHECK_IGNORE_MAX_SUBMODULES = 16;

/**
 * The paths git ignores, or null when git could not answer. Null is not cached,
 * so the tree is right once it can (a folder git refuses to use until the user
 * trusts it, a timeout). A folder that is not a repository has a real answer:
 * nothing is ignored.
 *
 * `check-ignore` dies at the first path inside a submodule and drops the rest
 * of the batch, so paths in a submodule are asked of the submodule itself.
 */
async function runGitCheckIgnoreBatch(args: {
  cwd: string;
  paths: string[];
  timeoutMs?: number;
  submodulesLeft?: number;
}): Promise<Set<string> | null> {
  if (args.paths.length === 0) return new Set<string>();
  const result = await runGit(["check-ignore", "--stdin"], {
    cwd: args.cwd,
    timeoutMs: args.timeoutMs ?? 7_000,
    stdin: `${args.paths.join("\n")}\n`,
  });
  const ignored = new Set(
    result.stdout
      .split(/\r?\n/)
      .map((line) => normalizeRelative(line.trim()))
      .filter(Boolean)
  );
  // check-ignore exits 1 when nothing matched.
  if (result.exitCode === 0 || result.exitCode === 1) return ignored;
  if (/not a git repository/i.test(result.stderr)) return ignored;
  const submodule = /is in submodule '(.+)'\s*$/m.exec(result.stderr)?.[1]?.replace(/\/+$/, "");
  const submodulesLeft = args.submodulesLeft ?? CHECK_IGNORE_MAX_SUBMODULES;
  if (!submodule || submodulesLeft <= 0) return null;
  const prefix = `${submodule}/`;
  const nested = args.paths.filter((entry) => entry.startsWith(prefix));
  if (nested.length === 0) return null;
  const [rest, inSubmodule] = await Promise.all([
    runGitCheckIgnoreBatch({
      ...args,
      paths: args.paths.filter((entry) => !entry.startsWith(prefix) && !ignored.has(entry)),
      submodulesLeft: submodulesLeft - 1,
    }),
    runGitCheckIgnoreBatch({
      ...args,
      cwd: path.join(args.cwd, submodule),
      paths: nested.map((entry) => entry.slice(prefix.length)),
      submodulesLeft: submodulesLeft - 1,
    }),
  ]);
  if (!rest || !inSubmodule) return null;
  for (const entry of rest) ignored.add(entry);
  for (const entry of inSubmodule) ignored.add(`${prefix}${entry}`);
  return ignored;
}

/**
 * Whether a path, once `..` is collapsed, lands in ADE's runtime folders.
 * Checking the text as given let `foo/../.ade/secrets/x` (and `.ADE/Secrets`
 * on a case-insensitive disk) through.
 */
function resolvesIntoVolatileAdePath(rootPath: string, joinedPath: string): boolean {
  const relative = path.relative(path.normalize(rootPath), joinedPath).split(path.sep).join("/");
  const folded = process.platform === "darwin" || process.platform === "win32" ? relative.toLowerCase() : relative;
  return isVolatileAdeRuntimePath(folded);
}

function imageLimitFor(args: FilesReadFileArgs): number {
  // A lane-sharing guest's read keeps the editor's limit, whatever it asks.
  if (args.refuseIgnored) return MAX_INLINE_IMAGE_PREVIEW_BYTES;
  return typeof args.maxImageBytes === "number" && Number.isFinite(args.maxImageBytes)
    ? Math.min(MAX_REQUESTED_INLINE_IMAGE_BYTES, Math.max(MAX_INLINE_IMAGE_PREVIEW_BYTES, Math.floor(args.maxImageBytes)))
    : MAX_INLINE_IMAGE_PREVIEW_BYTES;
}

function isAbsolutePathAnyPlatform(value: string): boolean {
  return path.posix.isAbsolute(value) || path.win32.isAbsolute(value);
}

/**
 * A chat's picture from the project's attachment folder, or null when the
 * path is not in that folder (the read then goes on as a lane path). Links
 * are resolved first, so a link in the folder cannot reach anything else.
 * Only a PNG, JPEG, WebP or GIF by its bytes is returned; nothing else under
 * `.ade` becomes readable.
 */
async function readChatAttachmentPicture(projectRoot: string, filePath: string, limit: number): Promise<FileContent | null> {
  const refuse = (message: string): never => {
    throw markExpected(new Error(message), "user");
  };
  const lexicalFolder = projectAttachmentsDir(projectRoot);
  const lexicalPath = path.resolve(filePath);
  let real: string;
  let folder: string;
  try {
    folder = await nonAsarFs.promises.realpath(lexicalFolder);
    real = await nonAsarFs.promises.realpath(lexicalPath);
  } catch {
    if (pathIsWithinRoot(lexicalFolder, lexicalPath) && lexicalPath !== path.resolve(lexicalFolder)) {
      refuse("That chat picture is no longer on this machine.");
    }
    return null;
  }
  if (real === folder || !pathIsWithinRoot(folder, real)) return null;
  const stat = await nonAsarFs.promises.stat(real);
  if (!stat.isFile()) refuse("That chat attachment is not a file.");
  const relPath = path.basename(real);
  if (stat.size > limit) {
    return omittedFileContent({ relPath, size: stat.size, encoding: "base64", mimeType: inferImageMimeType(relPath), reason: "too_large" });
  }
  const bytes = await nonAsarFs.promises.readFile(real);
  const mimeType = sniffWebPictureType(bytes);
  if (!mimeType) refuse("Only a chat's PNG, JPEG, WebP or GIF pictures can be read.");
  return {
    content: bytes.toString("base64"),
    encoding: "base64",
    size: stat.size,
    languageId: languageIdFromPath(relPath),
    isBinary: true,
    previewKind: "image",
    mimeType,
  };
}

function ensureSafePath(
  rootPath: string,
  relPath: string,
  opts: { allowMissing?: boolean } = {},
): { absPath: string; normalizedRel: string } {
  const normalizedRel = normalizeRelative(relPath);
  const joinedPath = path.normalize(path.join(rootPath, normalizedRel));
  if (isVolatileAdeRuntimePath(normalizedRel) || resolvesIntoVolatileAdePath(rootPath, joinedPath)) {
    throw new Error(`Refusing to access ${BRAND.NAME} runtime paths`);
  }
  let absPath: string;
  try {
    absPath = resolvePathWithinRoot(rootPath, joinedPath, { allowMissing: opts.allowMissing });
  } catch (error) {
    // Files paths come from the user or an agent, so a path outside the
    // workspace is their answer, not a fault.
    if (isPathEscapeError(error)) {
      throw markExpected(new Error("Refusing to access path outside workspace"), "user");
    }
    // Files paths come from the user or an agent (a tab on a deleted
    // worktree, a guessed name): a missing one is an answer, not a fault.
    if (error instanceof Error && error.message.startsWith("Path does not exist:")) {
      throw markExpected(error, "user");
    }
    throw error;
  }
  if (containsDotGit(absPath)) {
    throw new Error("Refusing to access .git internals");
  }
  return { absPath, normalizedRel };
}

const CHUNKED_WRITE_MAX_BYTES = 64 * 1024 * 1024;

function decodeBase64Strict(text: string): Buffer {
  const compact = text.replace(/\s+/g, "");
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) throw new Error("The text isn't valid base64.");
  return Buffer.from(compact, "base64");
}

/**
 * The file's bytes for a chunk appended at `offset`, read inside the root
 * without following links; empty when it is not there. A file longer than
 * `offset` is refused before it is read, so a wrong offset never loads a huge file.
 */
function readExistingWithinRoot(rootPath: string, relPath: string, offset: number): Buffer {
  try {
    return withUserPath(() => readFileWithinRootSecure(rootPath, relPath, { maxBytes: offset }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return Buffer.alloc(0);
    const tooLarge = error instanceof Error ? /^File is too large \((\d+) bytes\)$/.exec(error.message) : null;
    if (tooLarge) throw new Error(`Can't write at byte ${offset}: ${relPath} is ${tooLarge[1]} bytes. Send the chunk that starts there.`);
    throw error;
  }
}

function assertMutablePathAllowed(rootPath: string, relPath: string): string {
  // Actions arrive from agents and the CLI as untyped JSON (ADE-BRAIN-8W: a
  // write with no `relPath` threw a TypeError here).
  if (typeof relPath !== "string") throw new AdeExpectedError("Name the file: a path relative to the lane is required.", "user");
  const normalizedRel = normalizeRelative(relPath);
  const candidatePath = path.join(rootPath, normalizedRel);
  if (isVolatileAdeRuntimePath(normalizedRel) || resolvesIntoVolatileAdePath(rootPath, path.normalize(candidatePath))) {
    throw new Error(`Refusing to mutate ${BRAND.NAME} runtime paths`);
  }
  if (containsDotGit(candidatePath)) {
    throw new Error("Refusing to access .git internals");
  }
  return normalizedRel;
}

function isWorkspaceRootRelativePath(normalizedRel: string): boolean {
  return normalizedRel === "" || normalizedRel === ".";
}

type GitStatusSnapshot = {
  fileStatus: Map<string, FileTreeChangeStatus>;
  changedDirectories: Set<string>;
};

type GitStatusCacheEntry = {
  fetchedAt: number;
  snapshot: GitStatusSnapshot;
  inFlight: Promise<GitStatusSnapshot> | null;
};

type VisibleChildEntries = { entry: fs.Dirent; rel: string }[];

type VisibleChildEntriesCacheEntry = {
  fetchedAt: number;
  entries: VisibleChildEntries;
};

function buildGitStatusSnapshot(fileStatus: Map<string, FileTreeChangeStatus>): GitStatusSnapshot {
  const changedDirectories = new Set<string>();
  for (const [filePath, status] of fileStatus) {
    if (!status) continue;
    const segments = normalizeRelative(filePath).split("/").filter(Boolean);
    for (let i = 1; i < segments.length; i++) {
      changedDirectories.add(segments.slice(0, i).join("/"));
    }
  }
  return { fileStatus, changedDirectories };
}

/**
 * Ceiling on how many decoration entries one `refreshGitDecorations` response
 * may carry. A dirty tree is unbounded in principle (a stray `rm -rf` or a
 * generated-output commit can make every file changed), and the sync transport
 * drops the whole peer socket once a single response overruns its byte budget.
 * Capping degrades the deep tail of the tree to undecorated instead.
 */
const MAX_GIT_DECORATION_ENTRIES = 20_000;
/**
 * The entry count alone does not bound the response: 20,000 deeply nested paths
 * serialize to megabytes, and it is bytes — not entries — that the transport
 * budget is denominated in. Cap the estimated serialized size too, well under
 * the socket's 16 MiB ceiling so the rest of the response has room.
 */
const MAX_GIT_DECORATION_BYTES = 2 * 1024 * 1024;
/** `{"path":"…","changeStatus":"untracked"},` minus the path itself. */
const GIT_DECORATION_ENTRY_OVERHEAD_BYTES = 48;

function capGitDecorationEntries(
  entries: FileTreeStatusEntry[],
  byteBudget: number,
): { entries: FileTreeStatusEntry[]; bytesUsed: number } {
  // Shallowest paths first: what the user can actually see near the tree root
  // keeps its decoration, and the deep tail is what gets dropped.
  const depthOf = (entry: FileTreeStatusEntry) => {
    let depth = 0;
    for (let i = 0; i < entry.path.length; i++) {
      if (entry.path.charCodeAt(i) === 47) depth += 1;
    }
    return depth;
  };
  const sizeOf = (entry: FileTreeStatusEntry) =>
    Buffer.byteLength(entry.path, "utf8") + GIT_DECORATION_ENTRY_OVERHEAD_BYTES;
  // Either cap can be the one that bites — at realistic path lengths the byte
  // budget runs out before 20,000 entries do — and truncating an unsorted list
  // drops whatever git happened to report last, not the deep tail. So order by
  // depth whenever either budget is in play, not just the entry one.
  let totalBytes = 0;
  for (const entry of entries) totalBytes += sizeOf(entry);
  const ordered = entries.length <= MAX_GIT_DECORATION_ENTRIES && totalBytes <= byteBudget
    ? entries
    : entries
      .slice()
      .sort((left, right) => depthOf(left) - depthOf(right) || left.path.localeCompare(right.path));
  const limit = Math.min(ordered.length, MAX_GIT_DECORATION_ENTRIES);
  const out: FileTreeStatusEntry[] = [];
  let bytesUsed = 0;
  for (let i = 0; i < limit; i++) {
    const entry = ordered[i];
    const entryBytes = sizeOf(entry);
    // Skip rather than stop: one very long path near the budget edge must not
    // forfeit the room that every shorter path after it would still fit in.
    if (bytesUsed + entryBytes > byteBudget) continue;
    bytesUsed += entryBytes;
    out.push(entry);
  }
  return { entries: out, bytesUsed };
}

function inferDirectoryStatus(statusSnapshot: GitStatusSnapshot, relPath: string): FileTreeChangeStatus {
  return statusSnapshot.changedDirectories.has(normalizeRelative(relPath)) ? "modified" : null;
}

function parseFileTreeStatus(code: string): FileTreeChangeStatus {
  if (code === "??") return "untracked";
  if (code === "!!") return "ignored";
  const combined = code.replace(/\s/g, "");
  if (!combined) return null;
  if (combined.includes("R")) return "renamed";
  if (combined.includes("D")) return "deleted";
  if (combined.includes("A")) return "added";
  if (combined.includes("M")) return "modified";
  return "unknown";
}

export function createFileService({
  laneService,
  onLaneWorktreeMutation,
  externalWorkspaces,
  projectRoot,
}: {
  laneService: FileServiceLaneAdapter;
  onLaneWorktreeMutation?: (args: { laneId: string; reason: string }) => void;
  externalWorkspaces?: ExternalFilesWorkspaceRegistry;
  /** The project whose chat pictures `readFile` may return (`.ade/attachments`). */
  projectRoot?: string;
}) {
  const watcherService = createFileWatcherService();
  const indexService = createFileSearchIndexService();
  const ignoreCache = new Map<string, boolean>();
  const ignoredPrefixCache = new Set<string>();
  const emptyGitStatusSnapshot = buildGitStatusSnapshot(new Map());
  const gitStatusCache = new Map<string, GitStatusCacheEntry>();
  const pagedDirectoryEntriesCache = new Map<string, VisibleChildEntriesCacheEntry>();

  const clearIgnoreCacheForRoot = (rootPath: string): void => {
    const prefix = `${rootPath}::`;
    for (const key of ignoreCache.keys()) {
      if (key.startsWith(prefix)) {
        ignoreCache.delete(key);
      }
    }
    for (const key of ignoredPrefixCache) {
      if (key.startsWith(prefix)) {
        ignoredPrefixCache.delete(key);
      }
    }
  };

  const invalidateGitStatusCache = (rootPath: string): void => {
    const previous = gitStatusCache.get(rootPath);
    if (!previous) return;
    gitStatusCache.set(rootPath, {
      fetchedAt: 0,
      snapshot: previous.snapshot,
      inFlight: null,
    });
  };

  const clearPagedDirectoryEntriesCacheForRoot = (rootPath: string): void => {
    const prefix = `${rootPath}::`;
    for (const key of pagedDirectoryEntriesCache.keys()) {
      if (key.startsWith(prefix)) {
        pagedDirectoryEntriesCache.delete(key);
      }
    }
  };

  const pagedDirectoryEntriesCacheKey = (
    rootPath: string,
    parentPath: string,
    includeIgnored: boolean,
  ): string => `${rootPath}::${parentPath}::${includeIgnored ? "ignored" : "tracked"}`;

  const resolveWorkspace = (workspaceId: string) => {
    // A caller (often an agent) that left out its workspace: it fixes the call.
    if (typeof workspaceId !== "string" || !workspaceId.trim()) throw new AdeExpectedError("workspaceId is required.", "user");
    return externalWorkspaces?.resolve(workspaceId) ?? laneService.resolveWorkspaceById(workspaceId);
  };

  const primeIgnoreCache = async (rootPath: string, relPaths: string[], includeIgnored: boolean): Promise<void> => {
    if (includeIgnored || relPaths.length === 0) return;
    const keyPrefix = `${rootPath}::`;
    const unresolved: string[] = [];
    const seen = new Set<string>();

    for (const relPath of relPaths) {
      const normalized = normalizeRelative(relPath);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      if (isVolatileAdeRuntimePath(normalized)) continue;
      if (isAlwaysIgnoredPath(normalized)) continue;

      const segments = normalized.split("/");
      let coveredByParentIgnore = false;
      for (let i = segments.length; i > 0; i--) {
        const probe = segments.slice(0, i).join("/");
        if (ignoredPrefixCache.has(`${keyPrefix}${probe}`)) {
          coveredByParentIgnore = true;
          break;
        }
      }
      if (coveredByParentIgnore) continue;

      const cacheKey = `${rootPath}::${normalized}`;
      if (ignoreCache.has(cacheKey)) continue;
      unresolved.push(normalized);
    }

    if (unresolved.length === 0) return;
    const ignoredSet = await runGitCheckIgnoreBatch({ cwd: rootPath, paths: unresolved });
    if (!ignoredSet) return;
    for (const normalized of unresolved) {
      const cacheKey = `${rootPath}::${normalized}`;
      const ignored = ignoredSet.has(normalized);
      ignoreCache.set(cacheKey, ignored);
      if (ignored) {
        ignoredPrefixCache.add(cacheKey);
      }
    }
  };

  const shouldIgnoreForRoot = (rootPath: string) =>
    (relPath: string, includeIgnored: boolean) => isIgnoredPath(rootPath, relPath, includeIgnored);
  const primeIgnoreCacheForRoot = (rootPath: string) =>
    (relPaths: string[], includeIgnored: boolean) => primeIgnoreCache(rootPath, relPaths, includeIgnored);
  /**
   * Git's list of every file that is not ignored, for the search index. Null
   * (walk the tree instead) outside a git repo, when git refuses, and when the
   * repo has submodules: ls-files names a submodule but not the files in it.
   */
  const listVisibleFilesForRoot = (rootPath: string) => async () => {
    if (nonAsarFs.existsSync(path.join(rootPath, ".gitmodules"))) return null;
    const gitOpts = {
      cwd: rootPath,
      timeoutMs: 15_000,
      maxOutputBytes: 64 * 1024 * 1024,
    };
    // `-v --stage` reads `.git/index` directly with both status tag (`H` normal
    // tracked vs `S`/`s` skip-worktree or `h` assume-unchanged) and file mode
    // (excluding symlinks 120000 and submodules 160000 without Node `lstatSync`).
    // When `rootPath` is the worktree root (`.git` dir or worktree `.git` file
    // present), `git status --porcelain=v1 -z` uses Git's multi-threaded
    // `core.preloadIndex` + fsmonitor path instead of `ls-files`'s single-threaded
    // stat loop (3-5x faster on Windows NTFS); subdirectory workspaces fall back
    // to `ls-files -t` so paths remain relative to `rootPath`.
    const useGitStatus = nonAsarFs.existsSync(path.join(rootPath, ".git"));
    const [stageResult, statusResult] = await Promise.all([
      runGit(["ls-files", "-z", "-v", "--stage"], gitOpts),
      useGitStatus
        ? runGit(
            [
              "-c",
              "core.quotePath=false",
              "status",
              "--porcelain=v1",
              "-z",
              "--untracked-files=all",
              "--no-renames",
              "--ignore-submodules=all",
            ],
            gitOpts,
          )
        : runGit(["ls-files", "-z", "-t", "--deleted", "--modified", "--others", "--exclude-standard"], gitOpts),
    ]);
    // A cut-off list would silently drop files; walk instead.
    if (
      stageResult.exitCode !== 0 || stageResult.stdoutTruncated
      || statusResult.exitCode !== 0 || statusResult.stdoutTruncated
    ) {
      return null;
    }

    const deletedPaths = new Set<string>();
    const modifiedPaths = new Set<string>();
    const unverifiedPaths: string[] = [];
    const seenUnverified = new Set<string>();
    const addUnverified = (relPath: string): void => {
      if (!relPath || seenUnverified.has(relPath)) return;
      seenUnverified.add(relPath);
      unverifiedPaths.push(relPath);
    };

    if (useGitStatus) {
      const records = statusResult.stdout.split("\0");
      for (let i = 0; i < records.length; i += 1) {
        const record = records[i]!;
        if (record.length < 4 || record[2] !== " ") continue;
        const x = record[0];
        const y = record[1];
        const relPath = record.slice(3);
        // Defensive: `--no-renames` suppresses R/C records, but skip the extra
        // NUL-terminated source path if git config ever emits one.
        if (x === "R" || x === "C") i += 1;
        if (!relPath) continue;
        // Unmerged codes (`UD`, `DD`, etc.) may still exist on disk (e.g. `UD`
        // modify/delete conflict keeps our working-tree file) and stay verified
        // through `ls-files --stage` (`stage !== "0"` -> `addUnverified`).
        const isUnmerged = x === "U" || y === "U" || (x === "D" && y === "D") || (x === "A" && y === "A");
        if (x === "?" && y === "?") addUnverified(relPath);
        else if (!isUnmerged && y === "D") deletedPaths.add(relPath);
        else if (y === "M" || y === "T") modifiedPaths.add(relPath);
      }
    } else {
      for (const record of statusResult.stdout.split("\0")) {
        if (record.length < 3) continue;
        const tag = record[0];
        const relPath = record.slice(2);
        if (!relPath) continue;
        if (tag === "R") deletedPaths.add(relPath);
        else if (tag === "C") modifiedPaths.add(relPath);
        else if (tag === "?") addUnverified(relPath);
      }
    }

    const verifiedRegularFiles: string[] = [];
    for (const record of stageResult.stdout.split("\0")) {
      if (record.length < 10) continue;
      const tab = record.indexOf("\t");
      if (tab < 10) continue;
      const tag = record[0];
      const mode = record.slice(2, 8);
      if (mode !== "100644" && mode !== "100755") continue;
      const relPath = record.slice(tab + 1);
      if (!relPath || deletedPaths.has(relPath)) continue;
      const stage = record[tab - 1];
      // Route non-`H` entries (`S`/`s` skip-worktree, `h` assume-unchanged, etc.),
      // unmerged stages, and modified entries through `lstatSync` verification so
      // sparse-checkout missing files are never indexed without existing on disk.
      if (tag !== "H" || stage !== "0" || modifiedPaths.has(relPath)) {
        addUnverified(relPath);
        continue;
      }
      verifiedRegularFiles.push(relPath);
    }

    return { verifiedRegularFiles, unverifiedPaths };
  };
  /** The ignore inputs every search-index call takes for one workspace root. */
  const indexIgnoreOptions = (rootPath: string) => ({
    shouldIgnore: shouldIgnoreForRoot(rootPath),
    primeIgnoreCache: primeIgnoreCacheForRoot(rootPath),
    listVisibleFiles: listVisibleFilesForRoot(rootPath),
  });
  const workspaceRootExists = (rootPath: string): boolean => {
    try {
      return nonAsarFs.existsSync(rootPath) && nonAsarFs.statSync(rootPath).isDirectory();
    } catch {
      return false;
    }
  };

  const releaseIdleCaches = (): void => {
    indexService.dispose();
    ignoreCache.clear();
    ignoredPrefixCache.clear();
  };

  const emitLaneMutation = (workspaceId: string, reason: string) => {
    if (!onLaneWorktreeMutation) return;
    const workspace = resolveWorkspace(workspaceId);
    if (!workspace.laneId) return;
    onLaneWorktreeMutation({
      laneId: workspace.laneId,
      reason
    });
  };

  const listWorkspaces = (_args: FilesListWorkspacesArgs = {}): FilesWorkspace[] => {
    const scopes = [...laneService.getFilesWorkspaces()]
      .filter((scope) => scope.kind === "primary" || workspaceRootExists(scope.rootPath))
      .sort((a, b) => {
        if (a.kind === b.kind) return 0;
        if (a.kind === "primary") return -1;
        if (b.kind === "primary") return 1;
        return 0;
      });
    return [
      ...scopes.map((scope) => ({
        id: scope.id,
        kind: scope.kind,
        laneId: scope.laneId,
        name: scope.name,
        branchRef: scope.branchRef,
        rootPath: scope.rootPath,
        isReadOnlyByDefault: scope.isReadOnlyByDefault,
        mobileReadOnly: true,
      })),
      ...(externalWorkspaces?.list() ?? []),
    ];
  };

  const resolveKnownWorkspaceOpenPath = async (requestedPath: string): Promise<FilesOpenExternalPathResult | null> => {
    const trimmedPath = requestedPath.trim();
    if (!trimmedPath || trimmedPath.includes("\0")) {
      throw new Error("Invalid external path.");
    }
    if (!path.isAbsolute(trimmedPath)) {
      throw new Error("External path must be absolute.");
    }

    const realPath = await nonAsarFs.promises.realpath(trimmedPath);
    const stat = await nonAsarFs.promises.stat(realPath);
    if (!stat.isFile() && !stat.isDirectory()) {
      throw new Error("External path must be a file or directory.");
    }

    const workspaceCandidates = await Promise.all(
      listWorkspaces().filter((workspace) => workspace.kind !== "external").map(async (workspace) => {
        try {
          const realRootPath = await nonAsarFs.promises.realpath(workspace.rootPath);
          const relativePath = path.relative(realRootPath, realPath);
          if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) return null;
          return { workspace, relativePath: normalizeRelative(relativePath), realRootPath };
        } catch {
          return null;
        }
      })
    );
    const candidates = workspaceCandidates
      .filter((candidate): candidate is { workspace: FilesWorkspace; relativePath: string; realRootPath: string } => candidate !== null)
      .sort((a, b) => b.realRootPath.length - a.realRootPath.length);

    const target = candidates[0] ?? null;
    if (!target) return null;
    return {
      workspace: target.workspace,
      openPath: stat.isFile() ? target.relativePath : target.relativePath || null,
      pathType: stat.isDirectory() ? "directory" : "file",
    };
  };

  const readGitStatusSnapshot = async (rootPath: string, timeoutMs: number): Promise<GitStatusSnapshot> => {
    const res = await runGit(["status", "--porcelain=v1"], { cwd: rootPath, timeoutMs });
    const out = new Map<string, FileTreeChangeStatus>();
    if (res.exitCode !== 0) return buildGitStatusSnapshot(out);
    const lines = res.stdout.split("\n").map((line) => line.trimEnd()).filter(Boolean);
    for (const line of lines) {
      const code = line.slice(0, 2);
      let rel = line.slice(3).trim();
      if (!rel) continue;
      if (rel.includes("->")) {
        rel = rel.split("->")[1]?.trim() ?? rel;
      }

      const normalized = normalizeRelative(rel);
      out.set(normalized, parseFileTreeStatus(code));
    }
    return buildGitStatusSnapshot(out);
  };

  const refreshGitStatusSnapshot = (
    rootPath: string,
    timeoutMs: number,
    opts: { forceFresh?: boolean } = {},
  ): Promise<GitStatusSnapshot> => {
    const cached = gitStatusCache.get(rootPath);
    if (cached?.inFlight && !opts.forceFresh) return cached.inFlight;

    const startedAt = Date.now();
    const inFlight = readGitStatusSnapshot(rootPath, timeoutMs)
      .catch(() => emptyGitStatusSnapshot)
      .then((snapshot) => {
        const current = gitStatusCache.get(rootPath);
        if (!opts.forceFresh && current && current.inFlight !== inFlight) {
          return current.snapshot;
        }
        if (!opts.forceFresh && current && current.fetchedAt > startedAt) {
          return current.snapshot;
        }
        gitStatusCache.set(rootPath, {
          fetchedAt: Date.now(),
          snapshot,
          inFlight: current?.inFlight === inFlight ? null : current?.inFlight ?? null,
        });
        return snapshot;
      });

    gitStatusCache.set(rootPath, {
      fetchedAt: cached?.fetchedAt ?? 0,
      snapshot: cached?.snapshot ?? emptyGitStatusSnapshot,
      inFlight: opts.forceFresh ? cached?.inFlight ?? null : inFlight,
    });

    return inFlight;
  };

  const getGitStatusSnapshot = async (
    rootPath: string,
    opts: { forceFresh?: boolean } = {},
  ): Promise<GitStatusSnapshot> => {
    if (opts.forceFresh) {
      return await refreshGitStatusSnapshot(rootPath, GIT_STATUS_FOREGROUND_TIMEOUT_MS, { forceFresh: true });
    }

    const cached = gitStatusCache.get(rootPath);
    const now = Date.now();
    if (cached && now - cached.fetchedAt <= GIT_STATUS_CACHE_TTL_MS) {
      return cached.snapshot;
    }

    void refreshGitStatusSnapshot(rootPath, GIT_STATUS_BACKGROUND_TIMEOUT_MS);
    return cached?.snapshot ?? emptyGitStatusSnapshot;
  };

  /**
   * A lane-sharing guest's read (`refuseIgnored`): refuses a file under
   * `.ade/` (ADE's own state), a file git ignores (`.env`, keys, build
   * output), and a link that resolves to either. Git answers fresh, not from
   * the tree's cache; when git cannot answer, the read is refused.
   */
  const assertSharedReadable = async (rootPath: string, normalizedRel: string, absPath: string): Promise<void> => {
    const refuse = (): never => {
      throw markExpected(new Error("That file is not shared on this lane."), "user");
    };
    const candidates = new Set<string>([normalizedRel]);
    try {
      const realRoot = await nonAsarFs.promises.realpath(rootPath);
      const resolved = path.relative(realRoot, absPath).split(path.sep).join("/");
      if (resolved && !resolved.startsWith("..") && !path.isAbsolute(resolved)) candidates.add(resolved);
    } catch {
      refuse();
    }
    for (const rel of candidates) {
      if (isAdeDirName(rel.split("/")[0] ?? "")) refuse();
    }
    const ignored = await runGitCheckIgnoreBatch({ cwd: rootPath, paths: [...candidates] });
    if (!ignored || [...candidates].some((rel) => ignored.has(normalizeRelative(rel)))) refuse();
  };

  const isIgnoredPath = async (rootPath: string, relPath: string, includeIgnored: boolean): Promise<boolean> => {
    const normalized = normalizeRelative(relPath);
    if (!normalized) return false;
    if (isVolatileAdeRuntimePath(normalized)) return true;
    if (includeIgnored) return false;
    if (isAlwaysIgnoredPath(normalized)) return true;

    const keyPrefix = `${rootPath}::`;
    const segments = normalized.split("/");
    for (let i = segments.length; i > 0; i--) {
      const probe = segments.slice(0, i).join("/");
      if (ignoredPrefixCache.has(`${keyPrefix}${probe}`)) {
        return true;
      }
    }

    const cacheKey = `${rootPath}::${normalized}`;
    if (!ignoreCache.has(cacheKey)) {
      await primeIgnoreCache(rootPath, [normalized], includeIgnored);
    }
    if (ignoreCache.has(cacheKey)) return ignoreCache.get(cacheKey) ?? false;
    return false;
  };

  // Read, filter (volatile/ignored/.git) and deterministically sort a single
  // directory's entries. Shared by the recursive `listTreeNode` walk and the
  // paginated `listTreeChildren` so both apply identical visibility + ordering.
  const collectVisibleChildEntries = async (
    rootPath: string,
    parentPath: string,
    includeIgnored: boolean,
  ): Promise<VisibleChildEntries> => {
    const { absPath: dirPath } = ensureSafePath(rootPath, parentPath);
    const entries = await nonAsarFs.promises.readdir(dirPath, { withFileTypes: true });
    const entryPaths = entries.map((entry) => normalizeRelative(path.join(parentPath, entry.name)));
    await primeIgnoreCache(rootPath, entryPaths, includeIgnored);
    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    const visible: { entry: fs.Dirent; rel: string }[] = [];
    for (const entry of entries) {
      const rel = normalizeRelative(path.join(parentPath, entry.name));
      if (isVolatileAdeRuntimePath(rel)) continue;
      if (entry.name === ".git") continue;
      if (await isIgnoredPath(rootPath, rel, includeIgnored)) continue;
      visible.push({ entry, rel });
    }
    return visible;
  };

  const collectPagedVisibleChildEntries = async (
    rootPath: string,
    parentPath: string,
    includeIgnored: boolean,
  ): Promise<VisibleChildEntries> => {
    const key = pagedDirectoryEntriesCacheKey(rootPath, parentPath, includeIgnored);
    const now = Date.now();
    const cached = pagedDirectoryEntriesCache.get(key);
    if (cached && now - cached.fetchedAt <= PAGED_DIRECTORY_ENTRIES_CACHE_TTL_MS) {
      return cached.entries;
    }
    const entries = await collectVisibleChildEntries(rootPath, parentPath, includeIgnored);
    pagedDirectoryEntriesCache.set(key, { fetchedAt: now, entries });
    while (pagedDirectoryEntriesCache.size > PAGED_DIRECTORY_ENTRIES_CACHE_MAX) {
      const oldestKey = pagedDirectoryEntriesCache.keys().next().value;
      if (!oldestKey) break;
      pagedDirectoryEntriesCache.delete(oldestKey);
    }
    return entries;
  };

  const buildChildNode = (
    entry: fs.Dirent,
    rel: string,
    statusSnapshot: GitStatusSnapshot,
  ): FileTreeNode => {
    const node: FileTreeNode = {
      name: entry.name,
      path: rel,
      type: entry.isDirectory() ? "directory" : "file",
      changeStatus: statusSnapshot.fileStatus.get(rel) ?? null,
    };
    if (entry.isDirectory() && !node.changeStatus) {
      node.changeStatus = inferDirectoryStatus(statusSnapshot, rel);
    }
    return node;
  };

  const listTreeNode = async ({
    rootPath,
    parentPath,
    depth,
    includeIgnored,
    statusSnapshot
  }: {
    rootPath: string;
    parentPath: string;
    depth: number;
    includeIgnored: boolean;
    statusSnapshot: GitStatusSnapshot;
  }): Promise<{ children: FileTreeNode[]; truncated: boolean }> => {
    const visible = await collectVisibleChildEntries(rootPath, parentPath, includeIgnored);

    const out: FileTreeNode[] = [];
    let truncated = false;
    for (const { entry, rel } of visible) {
      if (out.length >= MAX_TREE_CHILDREN_PER_DIRECTORY) {
        truncated = true;
        break;
      }

      const node = buildChildNode(entry, rel, statusSnapshot);

      if (entry.isDirectory() && depth > 1) {
        const sub = await listTreeNode({
          rootPath,
          parentPath: rel,
          depth: depth - 1,
          includeIgnored,
          statusSnapshot
        });
        node.children = sub.children;
        if (sub.truncated) {
          node.childrenTruncated = true;
          node.loadMoreOffset = MAX_TREE_CHILDREN_PER_DIRECTORY;
        }
        if (!node.changeStatus && node.children.some((child) => child.changeStatus)) {
          node.changeStatus = "modified";
        }
      }

      out.push(node);
    }
    return { children: out, truncated };
  };

  return {
    writeTextAtomic({ laneId, relPath, text }: { laneId: string; relPath: string; text: string }): void {
      const { worktreePath } = laneService.getLaneBaseAndBranch(laneId);
      assertMutablePathAllowed(worktreePath, relPath);
      withUserPath(() => secureWriteAtomicWithinRoot(worktreePath, relPath, text));
      invalidateGitStatusCache(worktreePath);
      clearPagedDirectoryEntriesCacheForRoot(worktreePath);
      if (onLaneWorktreeMutation) {
        onLaneWorktreeMutation({
          laneId,
          reason: "file_write_atomic"
        });
      }
      markFeatureFound("files");
    },

    listWorkspaces(args: FilesListWorkspacesArgs = {}): FilesWorkspace[] {
      return listWorkspaces(args);
    },

    async openExternalPath(args: FilesOpenExternalPathArgs): Promise<FilesOpenExternalPathResult> {
      if (!externalWorkspaces) {
        throw new Error("External files are not available in this runtime.");
      }
      const knownWorkspaceTarget = await resolveKnownWorkspaceOpenPath(args.path);
      if (knownWorkspaceTarget) {
        return knownWorkspaceTarget;
      }
      return await externalWorkspaces.openPath(args);
    },

    isExternalWorkspaceRoot(rootPath: string): boolean {
      return externalWorkspaces?.isRegisteredRoot(rootPath) ?? false;
    },

    async listTree(args: FilesListTreeArgs): Promise<FileTreeNode[]> {
      const workspace = resolveWorkspace(args.workspaceId);
      const depth = Number.isFinite(args.depth) ? Math.max(1, Math.min(8, Math.floor(args.depth ?? 1))) : 1;
      const parentPath = normalizeRelative(args.parentPath ?? "");
      const statusSnapshot = await getGitStatusSnapshot(workspace.rootPath, {
        forceFresh: args.forceFreshStatus === true,
      });
      const result = await listTreeNode({
        rootPath: workspace.rootPath,
        parentPath,
        depth,
        includeIgnored: Boolean(args.includeIgnored),
        statusSnapshot
      });
      return result.children;
    },

    /**
     * Resolve Git decorations for a workspace independently of the tree walk.
     * `listTree` returns structure immediately (cached/empty status); the
     * renderer calls this with `forceFresh` to stream real decorations in once
     * `git status` resolves, replacing the old fixed-delay double tree fetch.
     */
    async refreshGitDecorations(args: FilesRefreshGitDecorationsArgs): Promise<FilesGitStatusEvent> {
      const workspace = resolveWorkspace(args.workspaceId);
      const snapshot = await getGitStatusSnapshot(workspace.rootPath, {
        forceFresh: args.forceFresh === true,
      });
      const allFiles: FileTreeStatusEntry[] = [];
      for (const [filePath, changeStatus] of snapshot.fileStatus) {
        allFiles.push({ path: filePath, changeStatus });
      }
      const allDirectories: FileTreeStatusEntry[] = [];
      for (const dirPath of snapshot.changedDirectories) {
        allDirectories.push({ path: dirPath, changeStatus: "modified" });
      }
      // One shared byte budget: files and directories ride the same response, so
      // capping them independently would let the pair overrun it together.
      const cappedFiles = capGitDecorationEntries(allFiles, MAX_GIT_DECORATION_BYTES);
      const cappedDirectories = capGitDecorationEntries(
        allDirectories,
        MAX_GIT_DECORATION_BYTES - cappedFiles.bytesUsed,
      );
      const files = cappedFiles.entries;
      const directories = cappedDirectories.entries;
      const truncated = files.length < allFiles.length || directories.length < allDirectories.length;
      return {
        workspaceId: args.workspaceId,
        files,
        directories,
        ...(truncated ? { truncated: true } : {}),
      };
    },

    /**
     * Paginated lazy load of a directory's children. Replaces the silent
     * 1,000-child truncation: callers request a page via `offset`/`limit` and
     * follow `nextOffset` until it is null, so arbitrarily large directories
     * load fully without blocking or dropping entries.
     */
    async listTreeChildren(args: FilesListTreeChildrenArgs): Promise<FilesListTreeChildrenResult> {
      const workspace = resolveWorkspace(args.workspaceId);
      const parentPath = normalizeRelative(args.parentPath ?? "");
      const offset = Number.isFinite(args.offset) ? Math.max(0, Math.floor(args.offset ?? 0)) : 0;
      const limit = Number.isFinite(args.limit)
        ? Math.max(1, Math.min(2_000, Math.floor(args.limit ?? 500)))
        : 500;
      const includeIgnored = Boolean(args.includeIgnored);
      const statusSnapshot = await getGitStatusSnapshot(workspace.rootPath, { forceFresh: false });
      const visible = await collectPagedVisibleChildEntries(workspace.rootPath, parentPath, includeIgnored);

      const total = visible.length;
      const pageEnd = Math.min(offset + limit, total);
      const children: FileTreeNode[] = [];
      for (let i = offset; i < pageEnd; i++) {
        const { entry, rel } = visible[i];
        children.push(buildChildNode(entry, rel, statusSnapshot));
      }
      const nextOffset = pageEnd < total ? pageEnd : null;
      return { parentPath, children, offset, limit, total, nextOffset };
    },

    async readFile(args: FilesReadFileArgs): Promise<FileContent> {
      const workspace = resolveWorkspace(args.workspaceId);
      // A chat's picture, by the absolute path its transcript lists. Only a
      // lane of this project reads one, and never a lane-sharing guest.
      if (projectRoot && workspace.laneId && !args.refuseIgnored && isAbsolutePathAnyPlatform(args.path)) {
        const picture = await readChatAttachmentPicture(projectRoot, args.path, imageLimitFor(args));
        if (picture) return picture;
      }
      const { absPath, normalizedRel } = ensureSafePath(workspace.rootPath, args.path);
      if (args.refuseIgnored) await assertSharedReadable(workspace.rootPath, normalizedRel, absPath);
      const stat = await nonAsarFs.promises.stat(absPath);
      if (!stat.isFile()) {
        throw new Error("Path is not a file.");
      }
      const imageMimeType = inferImageMimeType(normalizedRel);
      if (imageMimeType) {
        const imageLimit = imageLimitFor(args);
        if (stat.size > imageLimit) {
          return omittedFileContent({
            relPath: normalizedRel,
            size: stat.size,
            encoding: "base64",
            mimeType: imageMimeType,
            reason: "too_large",
          });
        }
        const buf = await nonAsarFs.promises.readFile(absPath);
        const base64 = buf.toString("base64");
        return {
          content: base64,
          encoding: "base64",
          size: stat.size,
          languageId: languageIdFromPath(normalizedRel),
          isBinary: true,
          previewKind: "image",
          mimeType: imageMimeType,
        };
      }
      // One open instead of three: anything within the text cap is read whole
      // and sniffed from its own first 8 KB, and anything larger reads the
      // streaming first chunk once and sniffs that. `looksLikeBinary` only ever
      // saw an 8 KB prefix, so keep feeding it exactly that much.
      // Above the inline-binary cap a binary can only ever come back omitted, so
      // sniff those from an 8 KB prefix first rather than reading (say) 900 KB of
      // a video whole and throwing it away. Text in that range pays one extra
      // 8 KB open before its real read, which is noise next to the file itself.
      const withinTextCap = stat.size <= MAX_EDITOR_TEXT_READ_BYTES;
      const sniffBeforeFullRead = withinTextCap && stat.size > MAX_INLINE_BINARY_BYTES;
      const head = !withinTextCap
        ? await readFilePrefix(absPath, STREAM_FIRST_CHUNK_BYTES)
        : sniffBeforeFullRead
          ? await readFilePrefix(absPath, 8192)
          : await nonAsarFs.promises.readFile(absPath);
      const isBinary = looksLikeBinary(head.subarray(0, 8192), normalizedRel);
      if (isBinary) {
        const mimeType = inferBinaryMimeType(normalizedRel);
        if (stat.size > MAX_INLINE_BINARY_BYTES) {
          return omittedFileContent({
            relPath: normalizedRel,
            size: stat.size,
            encoding: "base64",
            mimeType,
            reason: "unsupported_binary",
          });
        }
        // The inline-binary cap is below the text cap, so `head` is the whole file.
        return {
          content: head.toString("base64"),
          encoding: "base64",
          size: stat.size,
          languageId: languageIdFromPath(normalizedRel),
          isBinary: true,
          previewKind: "binary",
          mimeType,
        };
      }
      if (!withinTextCap) {
        // Oversized text: return the first chunk and mark it partial. The
        // renderer streams the remainder via readFileRange into a read-only
        // virtualized view, rather than showing a blank "preview unavailable".
        const keep = completeUtf8ByteLength(head);
        const rangeEnd = keep;
        return {
          content: head.subarray(0, keep).toString("utf8"),
          encoding: "utf-8",
          size: stat.size,
          languageId: languageIdFromPath(normalizedRel),
          isBinary: false,
          previewKind: "text",
          mimeType: null,
          totalSize: stat.size,
          isPartial: true,
          rangeStart: 0,
          rangeEnd,
          nextOffset: rangeEnd < stat.size ? rangeEnd : null,
        };
      }
      const body = sniffBeforeFullRead ? await nonAsarFs.promises.readFile(absPath) : head;
      return {
        content: body.toString("utf8"),
        encoding: "utf-8",
        size: stat.size,
        languageId: languageIdFromPath(normalizedRel),
        isBinary: false,
        previewKind: "text",
        mimeType: null,
        totalSize: stat.size,
        isPartial: false,
      };
    },

    /**
     * Read a byte range of a file for streaming large text (and CSV/PDF byte
     * access). UTF-8 reads are trimmed to a complete code-point boundary so
     * chunks concatenate cleanly; binary/image ranges come back base64.
     */
    async readFileRange(args: FilesReadFileRangeArgs): Promise<FilesReadFileRangeResult> {
      const workspace = resolveWorkspace(args.workspaceId);
      const { absPath, normalizedRel } = ensureSafePath(workspace.rootPath, args.path);
      if (args.refuseIgnored) await assertSharedReadable(workspace.rootPath, normalizedRel, absPath);
      const stat = await nonAsarFs.promises.stat(absPath);
      if (!stat.isFile()) {
        throw new Error("Path is not a file.");
      }
      const totalSize = stat.size;
      const offset = Math.max(0, Math.floor(args.offset ?? 0));
      const length = Number.isFinite(args.length)
        ? Math.max(1, Math.min(MAX_RANGE_READ_BYTES, Math.floor(args.length ?? DEFAULT_RANGE_READ_BYTES)))
        : DEFAULT_RANGE_READ_BYTES;

      if (offset >= totalSize) {
        return {
          path: normalizedRel,
          encoding: "utf-8",
          content: "",
          rangeStart: totalSize,
          rangeEnd: totalSize,
          totalSize,
          nextOffset: null,
          eof: true,
        };
      }

      const fd = await nonAsarFs.promises.open(absPath, "r");
      try {
        const buf = Buffer.alloc(Math.min(length, totalSize - offset));
        const { bytesRead } = await fd.read(buf, 0, buf.length, offset);
        const slice = buf.subarray(0, bytesRead);
        const treatAsBinary = shouldReturnRangeAsBase64(normalizedRel)
          || looksLikeBinary(slice, normalizedRel);

        if (treatAsBinary) {
          const rangeEnd = offset + bytesRead;
          return {
            path: normalizedRel,
            encoding: "base64",
            content: slice.toString("base64"),
            rangeStart: offset,
            rangeEnd,
            totalSize,
            nextOffset: rangeEnd < totalSize ? rangeEnd : null,
            eof: rangeEnd >= totalSize,
          };
        }

        const atEof = offset + bytesRead >= totalSize;
        const keep = atEof ? bytesRead : completeUtf8ByteLength(slice);
        const rangeEnd = offset + keep;
        return {
          path: normalizedRel,
          encoding: "utf-8",
          content: slice.subarray(0, keep).toString("utf8"),
          rangeStart: offset,
          rangeEnd,
          totalSize,
          nextOffset: rangeEnd < totalSize ? rangeEnd : null,
          eof: rangeEnd >= totalSize,
        };
      } finally {
        await fd.close();
      }
    },

    /**
     * `git blame --line-porcelain` for a file (optionally a line range),
     * returning per-line author/sha/time/summary for hover annotations.
     */
    async blame(args: FilesGitBlameArgs): Promise<FilesGitBlameResult> {
      const workspace = resolveWorkspace(args.workspaceId);
      const { normalizedRel } = ensureSafePath(workspace.rootPath, args.path);
      const range = args.startLine && args.endLine && args.endLine >= args.startLine
        ? ["-L", `${Math.max(1, Math.floor(args.startLine))},${Math.floor(args.endLine)}`]
        : [];
      const res = await runGit(
        ["blame", "--line-porcelain", ...range, "--", normalizedRel],
        { cwd: workspace.rootPath, timeoutMs: GIT_BLAME_TIMEOUT_MS },
      );
      if (res.exitCode !== 0) {
        return { path: normalizedRel, lines: [] };
      }
      const lines: FilesGitBlameLine[] = [];
      let sha = "";
      let author = "";
      let authorTime = 0;
      let summary = "";
      let finalLine = 0;
      for (const raw of res.stdout.split("\n")) {
        if (/^[0-9a-f]{40} /.test(raw)) {
          const parts = raw.split(" ");
          sha = parts[0] ?? "";
          finalLine = Number.parseInt(parts[2] ?? "0", 10) || 0;
        } else if (raw.startsWith("author ")) {
          author = raw.slice("author ".length);
        } else if (raw.startsWith("author-time ")) {
          authorTime = Number.parseInt(raw.slice("author-time ".length), 10) || 0;
        } else if (raw.startsWith("summary ")) {
          summary = raw.slice("summary ".length);
        } else if (raw.startsWith("\t")) {
          if (finalLine > 0) {
            lines.push({ line: finalLine, sha, author, authorTime, summary });
          }
        }
      }
      return { path: normalizedRel, lines };
    },

    writeWorkspaceText(args: FilesWriteTextArgs): FilesWriteReceipt {
      const workspace = resolveWorkspace(args.workspaceId);
      const normalizedRel = assertMutablePathAllowed(workspace.rootPath, args.path);
      const chunk = args.encoding === "base64" ? decodeBase64Strict(args.text) : Buffer.from(args.text, "utf8");
      const offset = args.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("`offset` is the number of bytes already written: a whole number, 0 or more.");
      // Each chunk rewrites the whole file, so a chunked write stops at a size where that stays cheap.
      if (offset > 0 && offset + chunk.length > CHUNKED_WRITE_MAX_BYTES) {
        throw new Error(`A chunked write stops at ${CHUNKED_WRITE_MAX_BYTES / (1024 * 1024)} MB. Move bigger files another way (git, a clone).`);
      }
      let content = chunk;
      if (offset > 0) {
        const existing = readExistingWithinRoot(workspace.rootPath, normalizedRel, offset);
        if (existing.length !== offset) {
          throw new Error(`Can't write at byte ${offset}: ${normalizedRel} is ${existing.length} bytes. Send the chunk that starts there.`);
        }
        content = Buffer.concat([existing, chunk]);
      }
      withUserPath(() => secureWriteAtomicWithinRoot(workspace.rootPath, args.path, content));
      const receipt: FilesWriteReceipt = {
        path: normalizedRel,
        bytes: content.length,
        sha256: createHash("sha256").update(content).digest("hex"),
      };
      invalidateGitStatusCache(workspace.rootPath);
      clearPagedDirectoryEntriesCacheForRoot(workspace.rootPath);
      if (normalizedRel === ".gitignore") {
        clearIgnoreCacheForRoot(workspace.rootPath);
      }
      indexService.onFileChanged({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        path: normalizedRel,
        type: "modified",
        shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
      });
      emitLaneMutation(args.workspaceId, "file_write");
      markFeatureFound("files");
      return receipt;
    },

    createFile(args: FilesCreateFileArgs): void {
      const workspace = resolveWorkspace(args.workspaceId);
      const normalizedRel = assertMutablePathAllowed(workspace.rootPath, args.path);
      const { absPath } = ensureSafePath(workspace.rootPath, args.path, { allowMissing: true });
      const created = !nonAsarFs.existsSync(absPath);
      if (created) {
        withUserPath(() => secureWriteFileWithinRoot(workspace.rootPath, args.path, args.content ?? "", "utf8"));
      }
      invalidateGitStatusCache(workspace.rootPath);
      clearPagedDirectoryEntriesCacheForRoot(workspace.rootPath);
      indexService.onFileChanged({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        path: normalizedRel,
        type: "created",
        shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
      });
      emitLaneMutation(args.workspaceId, "file_create");
      if (created) markFeatureFound("files");
    },

    createDirectory(args: FilesCreateDirectoryArgs): void {
      const workspace = resolveWorkspace(args.workspaceId);
      const normalizedRel = assertMutablePathAllowed(workspace.rootPath, args.path);
      withUserPath(() => secureMkdirWithinRoot(workspace.rootPath, args.path));
      invalidateGitStatusCache(workspace.rootPath);
      clearPagedDirectoryEntriesCacheForRoot(workspace.rootPath);
      // A new folder holds no files, so the index gains the folder (and any
      // parent the mkdir made) rather than being thrown away and rebuilt.
      const segments = normalizedRel.split("/").filter((segment) => segment && segment !== ".");
      for (let depth = 1; depth <= segments.length; depth += 1) {
        indexService.onFileChanged({
          workspaceId: args.workspaceId,
          rootPath: workspace.rootPath,
          path: segments.slice(0, depth).join("/"),
          type: "created",
          shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
        });
      }
      emitLaneMutation(args.workspaceId, "directory_create");
    },

    rename(args: FilesRenameArgs): void {
      const workspace = resolveWorkspace(args.workspaceId);
      const oldRel = assertMutablePathAllowed(workspace.rootPath, args.oldPath);
      const newRel = assertMutablePathAllowed(workspace.rootPath, args.newPath);
      withUserPath(() => secureRenameWithinRoot(workspace.rootPath, args.oldPath, args.newPath));
      invalidateGitStatusCache(workspace.rootPath);
      clearPagedDirectoryEntriesCacheForRoot(workspace.rootPath);
      if (oldRel === ".gitignore" || newRel === ".gitignore") {
        clearIgnoreCacheForRoot(workspace.rootPath);
      }
      indexService.onFileChanged({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        type: "renamed",
        oldPath: oldRel,
        path: newRel,
        shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
      });
      emitLaneMutation(args.workspaceId, "file_rename");
    },

    async deletePath(args: FilesDeleteArgs): Promise<void> {
      const workspace = resolveWorkspace(args.workspaceId);
      const { absPath, normalizedRel } = ensureSafePath(workspace.rootPath, args.path, { allowMissing: true });
      if (isWorkspaceRootRelativePath(normalizedRel)) {
        throw new Error("Refusing to delete workspace root.");
      }
      // A folder such as node_modules holds enough files that removing it here
      // would stop this process for minutes; see removeTreeOffProcess.
      await removeTreeOffProcess(absPath);
      invalidateGitStatusCache(workspace.rootPath);
      clearPagedDirectoryEntriesCacheForRoot(workspace.rootPath);
      if (normalizedRel === ".gitignore") {
        clearIgnoreCacheForRoot(workspace.rootPath);
      }
      indexService.onFileChanged({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        path: normalizedRel,
        type: "deleted",
        shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
      });
      emitLaneMutation(args.workspaceId, "file_delete");
    },

    async watchWorkspace(args: FilesWatchArgs, callback: (ev: FileChangeEvent) => void, senderId: number): Promise<void> {
      const workspace = resolveWorkspace(args.workspaceId);
      if (!args.includeIgnored) {
        await indexService.ensureIndexed({
          workspaceId: args.workspaceId,
          rootPath: workspace.rootPath,
          includeIgnored: false,
          shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
        });
      }
      watcherService.watch(
        {
          workspaceId: args.workspaceId,
          rootPath: workspace.rootPath,
          senderId,
          includeIgnored: Boolean(args.includeIgnored)
        },
        (ev) => {
          invalidateGitStatusCache(workspace.rootPath);
          clearPagedDirectoryEntriesCacheForRoot(workspace.rootPath);
          if (ev.path === ".gitignore") {
            clearIgnoreCacheForRoot(workspace.rootPath);
          }
          indexService.onFileChanged({
            workspaceId: ev.workspaceId,
            rootPath: workspace.rootPath,
            type: ev.type,
            path: ev.path,
            oldPath: ev.oldPath,
            shouldIgnore: shouldIgnoreForRoot(workspace.rootPath)
          });
          callback(ev);
        }
      );
    },

    stopWatching(args: FilesWatchArgs, senderId: number): void {
      watcherService.stop(args.workspaceId, senderId, Boolean(args.includeIgnored));
    },

    stopWatchingBySender(senderId: number): void {
      watcherService.stopAllForSender(senderId);
    },

    stopAllWatchersForWorkspace(workspaceId: string): number {
      return watcherService.stopAllForWorkspace(workspaceId);
    },

    countActiveWatchersForWorkspace(workspaceId: string): number {
      return watcherService.countActiveForWorkspace(workspaceId);
    },

    async quickOpen(args: FilesQuickOpenArgs): Promise<FilesQuickOpenItem[]> {
      const workspace = resolveWorkspace(args.workspaceId);
      // An empty query is a browse request, not a no-op: it returns the
      // workspace's shallowest paths (see `scorePath`) so a bare `@` in any
      // composer — desktop, iOS, web — opens a navigable list instead of
      // "No files found". Callers that genuinely want nothing back on an empty
      // query still guard on their own side (global search, chat.fileSearch).
      const query = args.query.trim();
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(500, args.limit)) : 120;
      if (args.refreshIndex) indexService.invalidateWorkspace(args.workspaceId);
      return await indexService.quickOpen({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        query,
        limit,
        includeIgnored: Boolean(args.includeIgnored),
        allowComposerPrefixFallback: Boolean(args.allowComposerPrefixFallback),
        includeDirectories: Boolean(args.includeDirectories),
        ...indexIgnoreOptions(workspace.rootPath),
      });
    },

    /**
     * Every file and folder the composer's `@` menu can list, in its browse
     * order (shallowest first), at most `limit`: what an ADE Cloud computer
     * saves before it rests, so the menu lists the same files while it sleeps
     * (`cloudMentionSnapshot.ts`). The same index and filters as `quickOpen`.
     */
    async listQuickOpenPaths(args: { workspaceId: string; limit: number }): Promise<FilesQuickOpenItem[]> {
      const workspace = resolveWorkspace(args.workspaceId);
      return await indexService.quickOpen({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        query: "",
        limit: Math.max(1, Math.min(50_000, args.limit)),
        includeIgnored: false,
        allowComposerPrefixFallback: true,
        includeDirectories: true,
        ...indexIgnoreOptions(workspace.rootPath),
      });
    },

    async warmQuickOpenIndex(args: { workspaceId: string; includeIgnored?: boolean }): Promise<void> {
      try {
        const workspace = resolveWorkspace(args.workspaceId);
        await indexService.ensureIndexed({
          workspaceId: args.workspaceId,
          rootPath: workspace.rootPath,
          includeIgnored: Boolean(args.includeIgnored),
          ...indexIgnoreOptions(workspace.rootPath),
        });
      } catch {
        // Warming is best-effort; the interactive query path reports real errors.
      }
    },

    async searchText(args: FilesSearchTextArgs): Promise<FilesSearchTextMatch[]> {
      const workspace = resolveWorkspace(args.workspaceId);
      const query = args.query.trim();
      if (!query) return [];
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(5000, args.limit)) : 250;
      return await indexService.searchText({
        workspaceId: args.workspaceId,
        rootPath: workspace.rootPath,
        query,
        limit,
        includeIgnored: Boolean(args.includeIgnored),
        ...indexIgnoreOptions(workspace.rootPath),
      });
    },

    releaseIdleCaches,

    dispose(): void {
      watcherService.disposeAll();
      releaseIdleCaches();
    }
  };
}
