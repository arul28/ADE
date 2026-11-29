import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { YAML } from "../shared/lazyPackages";

import {
  PROJECT_ICON_EXTENSIONS,
  PROJECT_ICON_MIME_TYPES_BY_EXTENSION,
  PROJECT_ICON_TYPE_ERROR,
  REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES,
} from "../../../shared/projectIcons";
import type { ProjectIcon } from "../../../shared/types";
import type { RemoteRuntimeProjectIconUpload } from "../../../shared/types/remoteRuntime";
import { isWithinDir, PATH_ESCAPES_ROOT_MESSAGE, resolvePathWithinRoot } from "../shared/utils";
import { writeFileAtomic } from "../state/durableFile";
import { ensureSharedAdeProjectScaffold } from "./adeProjectService";
import { ADE_DIR_NAMES, resolveProjectAdeDir } from "../../../shared/adeDirNames";

const ICON_MAX_BYTES = 10 * 1024 * 1024;
const ICON_MAX_LABEL = "10 MB";
const SUPPORTED_ICON_EXTENSIONS = new Set(PROJECT_ICON_EXTENSIONS);
/** Imported icons live in `<data folder>/project-icons`, relative to the project root. */
const IMPORTED_PROJECT_ICON_FOLDER = "project-icons";

/** The imported-icon folder relative to `root`: under the name the project's data folder has (`.daex`, or `.ade`). */
function importedProjectIconDir(root: string): string {
  return `${path.basename(resolveProjectAdeDir(root))}/${IMPORTED_PROJECT_ICON_FOLDER}`;
}

/** Whether a stored icon path is one DAEX imported, under either data folder name (DAEX-TRACKED-ADE: old overrides say `.ade/`). */
function isImportedProjectIconPath(relativePath: string): boolean {
  return ADE_DIR_NAMES.some((name) => relativePath.startsWith(`${name}/${IMPORTED_PROJECT_ICON_FOLDER}/`));
}

/**
 * DAEX-WINDOW: an imported icon stored under the other data folder name,
 * spelled under the name the project's folder has now (`.ade/project-icons/x`
 * in a moved project → `.daex/project-icons/x`), or null when it already
 * matches or is not an imported icon. Only stored paths written before the
 * move need it, and the repoint pass rewrites those (`dataFolderRepoint.ts`);
 * delete with that pass.
 */
function importedIconPathInCurrentFolder(root: string, relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, "/");
  if (!isImportedProjectIconPath(normalized)) return null;
  const current = path.basename(resolveProjectAdeDir(root));
  const [folder, ...rest] = normalized.split("/");
  return folder === current ? null : [current, ...rest].join("/");
}

const IGNORED_ICON_DIRS = new Set([
  ...ADE_DIR_NAMES,
  ".git",
  ".next",
  ".open-next",
  "coverage",
  "dist",
  "node_modules",
  "out",
]);

const ICON_BASE_CANDIDATES = [
  ".",
  "app",
  "src",
  "src/app",
  "public",
  "assets",
  "build",
] as const;

const ICON_FILE_CANDIDATES = [
  "macIcon.png",
  "macicon.png",
  "app-icon.png",
  "app-icon.svg",
  "app-icon.webp",
  "icon.png",
  "icon.svg",
  "icon.ico",
  "icon.webp",
  "logo.png",
  "logo.svg",
  "logo.webp",
  "favicon.png",
  "favicon.svg",
  "favicon.ico",
] as const;

const ICON_SOURCE_FILES = [
  "index.html",
  "public/index.html",
  "app/routes/__root.tsx",
  "src/routes/__root.tsx",
  "app/root.tsx",
  "src/root.tsx",
  "src/index.html",
] as const;

const IOS_ASSET_CATALOG_CANDIDATE_DIRS = [
  "Assets.xcassets",
  "Resources/Assets.xcassets",
] as const;

const IOS_ASSET_ICONSET_EXTENSIONS = new Set([".appiconset", ".imageset"]);

// `rel` is an unordered, whitespace-separated token list; any `icon` token marks an icon link.
const ICON_REL_VALUE = String.raw`(?:"(?:[^"]*[\t\n\f\r ])?icon(?=[\t\n\f\r "])|'(?:[^']*[\t\n\f\r ])?icon(?=[\t\n\f\r ']))`;
const LINK_ICON_HTML_RE = new RegExp(
  String.raw`<link\b(?=[^>]*\brel=${ICON_REL_VALUE})(?=[^>]*\bhref=["']([^"'?]+))[^>]*>`,
  "gi",
);
const LINK_ICON_OBJ_RE = new RegExp(
  String.raw`(?=[^}]*\brel\s*:\s*${ICON_REL_VALUE})(?=[^}]*\bhref\s*:\s*["']([^"'?]+))[^}]*`,
  "gi",
);

type ProjectIconOverride = string | null | undefined;

function extractIconHrefs(source: string): string[] {
  // Every icon link in order, so one unusable href (a missing file, a CDN URL,
  // a `data:` URL) does not mask a later usable icon in the same file.
  const hrefs: string[] = [];
  for (const match of source.matchAll(LINK_ICON_HTML_RE)) {
    if (match[1]) hrefs.push(match[1]);
  }
  for (const match of source.matchAll(LINK_ICON_OBJ_RE)) {
    if (match[1]) hrefs.push(match[1]);
  }
  return hrefs;
}

function isLocalIconHref(href: string): boolean {
  return !/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(href)
    && !href.startsWith("data:")
    && !href.startsWith("#");
}

function findExistingFile(projectRoot: string, candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    // Most candidates do not exist. One stat says so; the containment walk
    // below resolves every directory from the drive root, which on Windows is
    // a slow call per level, and doing it for each missing candidate held the
    // brain's event loop for seconds on every project-catalog read.
    // A `..` segment is resolved against the real (symlink-followed) parent by
    // the walk, which a plain join cannot predict, so those keep the full walk.
    const plainRelative = !path.isAbsolute(candidate) && !candidate.split(/[\\/]/).includes("..");
    if (plainRelative && !fs.existsSync(path.join(projectRoot, candidate))) continue;
    // resolvePathWithinRoot follows symlinks via fs.realpath, so a `public ->
    // /etc` symlink in the checked-out repo can't trick us into stat'ing or
    // reading outside the project root. Treat any failure (escape, missing
    // file, ENOENT, etc.) as "no icon" and keep probing.
    let resolved: string;
    try {
      resolved = resolvePathWithinRoot(projectRoot, candidate, { allowMissing: false });
    } catch {
      continue;
    }
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) return resolved;
    } catch {
      // Keep probing other candidates.
    }
  }
  return null;
}

function resolveIconHref(projectRoot: string, href: string): string[] {
  const clean = href.replace(/^\//, "");
  return [path.join(projectRoot, "public", clean), path.join(projectRoot, clean)];
}

function isSupportedIconPath(filePath: string): boolean {
  return SUPPORTED_ICON_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function realpathExisting(filePath: string): string {
  return typeof fs.realpathSync.native === "function"
    ? fs.realpathSync.native(filePath)
    : fs.realpathSync(filePath);
}

/**
 * Canonicalize a project root the same way every path this module hands back is
 * canonicalized: `resolvePathWithinRoot` realpaths each existing segment, so an
 * icon path is always spelled the way the filesystem spells it.
 *
 * `path.resolve` alone does not get the root there. On Windows a root can
 * arrive as an 8.3 short name (`C:\Users\RUNNER~1\...` whenever the account
 * name exceeds eight characters — `Administrator`, most `First Last` accounts,
 * and GitHub's own `runneradmin`), and on every platform it can arrive through
 * a junction or symlink. The root and the resolved icon then name the same file
 * with different strings, and `path.relative` between them yields a `..`
 * traversal instead of a project-relative path — which `setProjectIconOverride`
 * would persist into the local `.ade/local.yaml` as the project's `iconPath`.
 *
 * Falls back to the lexical resolve when the root does not exist, so callers
 * that probe a stale project directory still get "no icon" rather than a throw.
 */
function canonicalProjectRoot(projectRoot: string): string {
  const resolved = path.resolve(projectRoot);
  try {
    return realpathExisting(resolved);
  } catch {
    return resolved;
  }
}

function toProjectRelative(projectRoot: string, filePath: string): string {
  const relative = path.relative(projectRoot, filePath).split(path.sep).join("/");
  return relative || ".";
}

function readProjectIconOverride(scan: ProjectTreeScan): ProjectIconOverride {
  let filePath: string;
  try {
    filePath = resolveWithinScan(scan, `${path.basename(resolveProjectAdeDir(scan.root))}/local.yaml`);
  } catch {
    return undefined;
  }
  try {
    const parsed = YAML.parse(fs.readFileSync(filePath, "utf8"));
    const project = parsed?.project;
    if (!project || typeof project !== "object" || !Object.prototype.hasOwnProperty.call(project, "iconPath")) {
      return undefined;
    }
    const iconPath = project.iconPath;
    if (iconPath === null) return null;
    return typeof iconPath === "string" && iconPath.trim().length > 0 ? iconPath.trim() : null;
  } catch {
    // Project config validation surfaces malformed YAML. Icon lookup should
    // quietly degrade to automatic detection.
    return undefined;
  }
}

function resolveConfiguredProjectIconPath(projectRoot: string, configured: ProjectIconOverride): string | null {
  if (!configured || !isSupportedIconPath(configured)) return null;
  const moved = importedIconPathInCurrentFolder(projectRoot, configured);
  const match = findExistingFile(projectRoot, moved ? [configured, moved] : [configured]);
  return match && isSupportedIconPath(match) ? match : null;
}

/**
 * One icon resolve's view of the project tree. Each directory is canonicalized
 * and listed at most once per resolve, so a candidate costs a lookup in its
 * folder's listing instead of a `realpath` and an `lstat` per path segment.
 * Whatever is read or returned is resolved by `resolveWithinScan`, which keeps
 * the containment rule of `resolvePathWithinRoot`, so a symlink that leaves the
 * root is refused as before.
 */
type ProjectTreeScan = {
  root: string;
  /** Canonical path per relative directory; null when the walk to it fails. */
  canonicalDirs: Map<string, string | null>;
  /** Listing per relative directory; null when it is missing, outside the root, or unreadable. */
  listings: Map<string, DirectoryListing | null>;
};

type DirectoryListing = {
  entries: fs.Dirent[];
  /** Entries by their exact on-disk name. */
  byName: Map<string, fs.Dirent>;
  /** Lowercased names that are plain ASCII. */
  asciiNames: Set<string>;
  /** Some entry name is not plain ASCII, so a case-folded lookup cannot answer for this folder. */
  hasOtherNames: boolean;
};

const PLAIN_NAME_RE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
const RESERVED_NAME_CHARS_RE = /[~<>:"|?*\\/]/;
const PLAIN_ASCII_NAME_RE = /^[\x20-\x7e]+$/;

/**
 * Whether a folder listing answers for this name the way the filesystem does:
 * printable ASCII with no leading or trailing space and no trailing dot (Windows
 * strips those, so `icon.png.` would reach `icon.png`), no `~` (an 8.3 short
 * name), and no reserved character. Anything else is probed directly.
 */
function isPlainName(name: string): boolean {
  return PLAIN_NAME_RE.test(name) && !RESERVED_NAME_CHARS_RE.test(name) && !name.endsWith(".");
}

function createProjectTreeScan(root: string): ProjectTreeScan {
  return { root, canonicalDirs: new Map(), listings: new Map() };
}

/** Whether no entry of a plain-ASCII listing can be this name in any letter case, so the filesystem cannot find it. */
function listingLacksName(listing: DirectoryListing, name: string): boolean {
  return !listing.hasOtherNames && isPlainName(name) && !listing.asciiNames.has(name.toLowerCase());
}

/**
 * The path `resolvePathWithinRoot` would give this directory, or null when the
 * walk to it fails. A real folder whose exact name the parent listing gives is
 * already canonical, so it costs no syscall. A name with no case variant in a
 * plain-ASCII listing is missing. Anything else goes through lstat and realpath.
 */
function canonicalProjectDirectory(scan: ProjectTreeScan, relativeDir: string): string | null {
  if (relativeDir === ".") return scan.root;
  const known = scan.canonicalDirs.get(relativeDir);
  if (known !== undefined) return known;
  const parentDir = path.posix.dirname(relativeDir);
  const name = path.posix.basename(relativeDir);
  const parent = canonicalProjectDirectory(scan, parentDir);
  let canonical: string | null = null;
  if (parent !== null) {
    const parentListing = listProjectDirectory(scan, parentDir);
    const exact = parentListing?.byName.get(name);
    if (exact?.isDirectory()) {
      canonical = path.join(parent, name);
    } else if (parentListing && listingLacksName(parentListing, name)) {
      canonical = null;
    } else {
      canonical = realpathIfPresent(path.join(parent, name));
    }
  }
  scan.canonicalDirs.set(relativeDir, canonical);
  return canonical;
}

/** realpath for a path that may be absent: one lstat says so without the throw that realpath would raise. */
function realpathIfPresent(filePath: string): string | null {
  try {
    return fs.lstatSync(filePath, { throwIfNoEntry: false }) ? realpathExisting(filePath) : null;
  } catch {
    return null;
  }
}

function listProjectDirectory(scan: ProjectTreeScan, relativeDir: string): DirectoryListing | null {
  const known = scan.listings.get(relativeDir);
  if (known !== undefined) return known;
  let listing: DirectoryListing | null = null;
  const dirPath = canonicalProjectDirectory(scan, relativeDir);
  if (dirPath !== null && isWithinDir(scan.root, dirPath)) {
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      const byName = new Map<string, fs.Dirent>();
      const asciiNames = new Set<string>();
      let hasOtherNames = false;
      for (const entry of entries) {
        byName.set(entry.name, entry);
        if (PLAIN_ASCII_NAME_RE.test(entry.name)) asciiNames.add(entry.name.toLowerCase());
        else hasOtherNames = true;
      }
      listing = { entries, byName, asciiNames, hasOtherNames };
    } catch {
      listing = null;
    }
  }
  scan.listings.set(relativeDir, listing);
  return listing;
}

/**
 * False only when the candidate provably does not resolve: its folder does not
 * resolve, or the folder's listing has no entry with that name. True means
 * "probe it": `resolveWithinScan` then makes the containment-checked call.
 */
function mayResolveCandidate(scan: ProjectTreeScan, candidate: string): boolean {
  if (!candidate.split("/").every(isPlainName)) return true;
  const parentDir = path.posix.dirname(candidate);
  if (canonicalProjectDirectory(scan, parentDir) === null) return false;
  const listing = listProjectDirectory(scan, parentDir);
  if (!listing || listing.hasOtherNames) return true;
  return listing.asciiNames.has(path.posix.basename(candidate).toLowerCase());
}

/**
 * `resolvePathWithinRoot` for a path under the scan's root. The parent folder
 * comes from the scan, so only the final name is realpath'd. The result and the
 * refusal for a path that leaves the root are the same.
 */
function resolveWithinScan(scan: ProjectTreeScan, relativePath: string): string {
  if (!relativePath.split("/").every(isPlainName)) {
    return resolvePathWithinRoot(scan.root, relativePath, { allowMissing: false });
  }
  const parent = canonicalProjectDirectory(scan, path.posix.dirname(relativePath));
  if (parent === null) throw new Error(`Path does not exist: ${relativePath}`);
  const resolved = realpathExisting(path.join(parent, path.posix.basename(relativePath)));
  if (!isWithinDir(scan.root, resolved)) throw new Error(PATH_ESCAPES_ROOT_MESSAGE);
  return resolved;
}

/** The file a detected candidate names, or null. */
function findDetectedIconFile(scan: ProjectTreeScan, candidate: string): string | null {
  if (!mayResolveCandidate(scan, candidate)) return null;
  let resolved: string;
  try {
    resolved = resolveWithinScan(scan, candidate);
  } catch {
    return null;
  }
  try {
    return fs.statSync(resolved).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function listSubdirectories(scan: ProjectTreeScan, relativeDir: string): string[] {
  const listing = listProjectDirectory(scan, relativeDir);
  if (!listing) return [];
  return listing.entries
    .filter((entry) => entry.isDirectory() && !IGNORED_ICON_DIRS.has(entry.name))
    .map((entry) => path.posix.join(relativeDir === "." ? "" : relativeDir, entry.name));
}

type IconSearchRootsCacheEntry = {
  rootMtimeMs: number;
  appsMtimeMs: number;
  packagesMtimeMs: number;
  value: string[];
};

const iconSearchRootsCache = new Map<string, IconSearchRootsCacheEntry>();
const PROJECT_ICON_RESULT_CACHE_MAX = 64;
const PROJECT_ICON_RESULT_CACHE_TTL_MS = 5 * 60_000;

type ProjectIconResultCacheEntry = {
  rootMtimeMs: number;
  appsMtimeMs: number;
  packagesMtimeMs: number;
  configMtimeMs: number;
  sourcePath: string | null;
  sourceMtimeMs: number;
  sourceSize: number;
  expiresAtMs: number;
  value: ProjectIcon;
};

const projectIconResultCache = new Map<string, ProjectIconResultCacheEntry>();

type ProjectIconPathCacheEntry = {
  rootMtimeMs: number;
  appsMtimeMs: number;
  packagesMtimeMs: number;
  configMtimeMs: number;
  sourceMtimeMs: number;
  sourceSize: number;
  expiresAtMs: number;
  /** Null: the project has no icon. Cached too, or every read rescans it. */
  value: string | null;
};

const projectIconPathCache = new Map<string, ProjectIconPathCacheEntry>();

function dirMtimeMs(absPath: string): number {
  try {
    return fs.statSync(absPath).mtimeMs;
  } catch {
    return -1;
  }
}

function fileSignature(absPath: string | null): { mtimeMs: number; size: number } {
  if (!absPath) return { mtimeMs: -1, size: -1 };
  try {
    const stat = fs.statSync(absPath);
    return stat.isFile()
      ? { mtimeMs: stat.mtimeMs, size: stat.size }
      : { mtimeMs: -1, size: -1 };
  } catch {
    return { mtimeMs: -1, size: -1 };
  }
}

function projectIconResultCacheKey(root: string, options: { iconPathOverride?: string | null }): string {
  // An override given as `undefined` means "ignore the project's own
  // override and detect", which must not share an entry with `null` ("no
  // icon at all").
  const overrideKey = !Object.prototype.hasOwnProperty.call(options, "iconPathOverride")
    ? "auto"
    : options.iconPathOverride === undefined
      ? "detected"
      : `override:${options.iconPathOverride ?? "null"}`;
  return `${root}\0${overrideKey}`;
}

function setProjectIconResultCache(key: string, entry: ProjectIconResultCacheEntry): void {
  if (projectIconResultCache.has(key)) {
    projectIconResultCache.delete(key);
  } else if (projectIconResultCache.size >= PROJECT_ICON_RESULT_CACHE_MAX) {
    const oldestKey = projectIconResultCache.keys().next().value;
    if (oldestKey !== undefined) {
      projectIconResultCache.delete(oldestKey);
    }
  }
  projectIconResultCache.set(key, entry);
}

function setProjectIconPathCache(key: string, entry: ProjectIconPathCacheEntry): void {
  if (projectIconPathCache.has(key)) {
    projectIconPathCache.delete(key);
  } else if (projectIconPathCache.size >= PROJECT_ICON_RESULT_CACHE_MAX) {
    const oldestKey = projectIconPathCache.keys().next().value;
    if (oldestKey !== undefined) projectIconPathCache.delete(oldestKey);
  }
  projectIconPathCache.set(key, entry);
}

function clearProjectIconResultCache(projectRoot: string): void {
  const root = canonicalProjectRoot(projectRoot);
  for (const key of projectIconResultCache.keys()) {
    if (key === root || key.startsWith(`${root}\0`)) {
      projectIconResultCache.delete(key);
    }
  }
  for (const key of projectIconPathCache.keys()) {
    if (key === root || key.startsWith(`${root}\0`)) {
      projectIconPathCache.delete(key);
    }
  }
}

// Resolving a project icon scans the project root and every first-level child
// of `apps/` and `packages/`. On large monorepos the project-tab render fan-out
// turned into hundreds of `readdirSync` calls per refresh; cache the result
// keyed on the mtime of those three directories so it invalidates when a
// workspace dir is added/removed.
function iconSearchRoots(scan: ProjectTreeScan): string[] {
  const projectRoot = scan.root;
  const rootMtimeMs = dirMtimeMs(projectRoot);
  const appsMtimeMs = dirMtimeMs(path.join(projectRoot, "apps"));
  const packagesMtimeMs = dirMtimeMs(path.join(projectRoot, "packages"));
  const cached = iconSearchRootsCache.get(projectRoot);
  if (
    cached
    && cached.rootMtimeMs === rootMtimeMs
    && cached.appsMtimeMs === appsMtimeMs
    && cached.packagesMtimeMs === packagesMtimeMs
  ) {
    return cached.value;
  }

  const roots = new Set<string>(["."]);
  for (const dir of listSubdirectories(scan, ".")) {
    roots.add(dir);
  }
  for (const workspaceDir of ["apps", "packages"]) {
    for (const dir of listSubdirectories(scan, workspaceDir)) {
      roots.add(dir);
    }
  }

  const value = Array.from(roots);
  iconSearchRootsCache.set(projectRoot, {
    rootMtimeMs,
    appsMtimeMs,
    packagesMtimeMs,
    value,
  });
  return value;
}

function candidateDirectoriesForRoot(root: string): string[] {
  return ICON_BASE_CANDIDATES.map((candidate) =>
    root === "." ? candidate : path.posix.join(root, candidate === "." ? "" : candidate)
  );
}

function isLikelyIconFile(fileName: string): boolean {
  if (!isSupportedIconPath(fileName)) return false;
  const base = path.basename(fileName, path.extname(fileName)).toLowerCase();
  if (base.includes("placeholder")) return false;
  return base.includes("icon") || base.includes("logo") || base === "favicon";
}

function discoverDirectoryIconFiles(scan: ProjectTreeScan, relativeDir: string): string[] {
  const listing = listProjectDirectory(scan, relativeDir);
  if (!listing) return [];
  return listing.entries
    .filter((entry) => entry.isFile() && isLikelyIconFile(entry.name))
    .map((entry) => path.posix.join(relativeDir === "." ? "" : relativeDir, entry.name));
}

function buildDetectedIconCandidates(scan: ProjectTreeScan): string[] {
  const candidates = new Set<string>();
  for (const root of iconSearchRoots(scan)) {
    for (const candidateDir of candidateDirectoriesForRoot(root)) {
      for (const fileName of ICON_FILE_CANDIDATES) {
        candidates.add(path.posix.join(candidateDir === "." ? "" : candidateDir, fileName));
      }
      for (const discovered of discoverDirectoryIconFiles(scan, candidateDir)) {
        candidates.add(discovered);
      }
    }
  }
  for (const discovered of discoverIosAssetCatalogIconFiles(scan)) {
    candidates.add(discovered);
  }
  return Array.from(candidates);
}

function assetCatalogCandidateRoots(scan: ProjectTreeScan): string[] {
  const candidates = new Set<string>();
  const addCatalogCandidates = (root: string) => {
    for (const candidateDir of IOS_ASSET_CATALOG_CANDIDATE_DIRS) {
      candidates.add(root === "." ? candidateDir : path.posix.join(root, candidateDir));
    }
  };
  const addNestedCatalogCandidates = (root: string, remainingDepth: number) => {
    addCatalogCandidates(root);
    if (remainingDepth <= 0) return;
    for (const child of listSubdirectories(scan, root)) {
      addNestedCatalogCandidates(child, remainingDepth - 1);
    }
  };

  for (const root of iconSearchRoots(scan)) {
    addNestedCatalogCandidates(root, 2);
  }

  const existing: string[] = [];
  for (const candidate of candidates) {
    if (!mayResolveCandidate(scan, candidate)) continue;
    let resolved: string;
    try {
      resolved = resolveWithinScan(scan, candidate);
    } catch {
      continue;
    }
    try {
      if (fs.statSync(resolved).isDirectory()) existing.push(candidate);
    } catch {
      // Keep probing.
    }
  }
  return existing;
}

function isLikelyIosAssetIconSet(dirName: string): boolean {
  const ext = path.extname(dirName).toLowerCase();
  if (!IOS_ASSET_ICONSET_EXTENSIONS.has(ext)) return false;
  if (ext === ".appiconset") return true;

  const base = path.basename(dirName, ext).toLowerCase();
  return base.includes("icon")
    || base.includes("logo")
    || base.includes("brand")
    || base.includes("mark");
}

function assetContentsFilenames(scan: ProjectTreeScan, relativeSetDir: string): string[] {
  // Contents.json is read, so it goes through the containment check like any other read.
  let contentsPath: string;
  try {
    contentsPath = resolveWithinScan(scan, path.posix.join(relativeSetDir, "Contents.json"));
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(contentsPath, "utf8"));
  } catch {
    return [];
  }
  const images = parsed && typeof parsed === "object" && "images" in parsed
    ? (parsed as { images?: unknown }).images
    : undefined;
  if (!Array.isArray(images)) return [];

  return images
    .map((entry) => {
      if (!entry || typeof entry !== "object" || !("filename" in entry)) return null;
      const filename = (entry as { filename?: unknown }).filename;
      return typeof filename === "string" ? filename.trim() : null;
    })
    .filter((filename): filename is string =>
      !!filename
      && !path.isAbsolute(filename)
      && !filename.includes("/")
      && !filename.includes("\\")
      && isSupportedIconPath(filename)
    );
}

function discoverIosAssetCatalogIconFiles(scan: ProjectTreeScan): string[] {
  const candidates: string[] = [];
  for (const catalogDir of assetCatalogCandidateRoots(scan)) {
    const listing = listProjectDirectory(scan, catalogDir);
    if (!listing) continue;

    for (const entry of listing.entries) {
      if (!entry.isDirectory() || !isLikelyIosAssetIconSet(entry.name)) continue;
      const relativeSetDir = path.posix.join(catalogDir, entry.name);
      const filenames = assetContentsFilenames(scan, relativeSetDir);
      if (filenames.length > 0) {
        for (const filename of filenames) {
          candidates.push(path.posix.join(relativeSetDir, filename));
        }
        continue;
      }
      for (const discovered of discoverDirectoryIconFiles(scan, relativeSetDir)) {
        candidates.push(discovered);
      }
    }
  }
  return candidates;
}

function scoreIconCandidate(projectRoot: string, filePath: string): number {
  const relativePath = toProjectRelative(projectRoot, filePath);
  const normalized = relativePath.toLowerCase();
  const fileName = path.basename(normalized, path.extname(normalized));
  const depth = relativePath.split("/").length;
  let score = 0;

  if (fileName === "macicon" || fileName === "app-icon" || fileName === "app_icon") score += 120;
  else if (fileName === "icon") score += 100;
  else if (fileName.includes("logo")) score += 80;
  else if (fileName === "favicon") score += 45;
  else if (fileName.includes("icon")) score += 70;

  if (normalized.includes("/app/") || normalized.includes("/src/app/")) score += 16;
  if (normalized.includes("/assets/")) score += 14;
  if (normalized.includes("/assets.xcassets/")) score += 24;
  if (normalized.includes(".appiconset/")) score += 90;
  if (normalized.includes("/appicon.appiconset/")) score += 35;
  if (normalized.includes(".imageset/")) score += 18;
  if (normalized.includes("/brandmark.imageset/")) score += 30;
  if (normalized.includes("/public/")) score += 8;
  if (normalized.includes("/apps/desktop/build/")) score += 20;
  if (normalized.includes("/docs/") || normalized.includes("/mintlify/")) score -= 30;

  const pixelMatch = normalized.match(/(?:^|[-_])(\d{2,4})x(\d{2,4})(?:@(\d)x)?/);
  if (pixelMatch) {
    const width = Number(pixelMatch[1]);
    const height = Number(pixelMatch[2]);
    const scale = pixelMatch[3] ? Number(pixelMatch[3]) : 1;
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      const displayEdge = Math.sqrt(width * height) * (Number.isFinite(scale) && scale > 0 ? scale : 1);
      score += Math.min(44, Math.round(displayEdge / 24));
    }
  }
  if (normalized.includes("1024")) score += 18;

  switch (path.extname(normalized)) {
    case ".png":
      score += 8;
      break;
    case ".svg":
      score += 6;
      break;
    case ".ico":
      score += 2;
      break;
    case ".webp":
      score += 1;
      break;
    default:
      break;
  }

  return score - depth;
}

function isInlineableIconFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size <= ICON_MAX_BYTES;
  } catch {
    return false;
  }
}

function findBestDetectedIcon(scan: ProjectTreeScan): string | null {
  const matches: string[] = [];
  for (const candidate of buildDetectedIconCandidates(scan)) {
    const match = findDetectedIconFile(scan, candidate);
    if (match && isSupportedIconPath(match) && isInlineableIconFile(match)) matches.push(match);
  }
  matches.sort((a, b) => {
    const delta = scoreIconCandidate(scan.root, b) - scoreIconCandidate(scan.root, a);
    if (delta !== 0) return delta;
    return toProjectRelative(scan.root, a).localeCompare(toProjectRelative(scan.root, b));
  });
  return matches[0] ?? null;
}

export function resolveProjectIconPath(
  projectRoot: string,
  options: { iconPathOverride?: string | null } = {},
): string | null {
  const root = canonicalProjectRoot(projectRoot);
  const cacheKey = projectIconResultCacheKey(root, options);
  const rootMtimeMs = dirMtimeMs(root);
  const appsMtimeMs = dirMtimeMs(path.join(root, "apps"));
  const packagesMtimeMs = dirMtimeMs(path.join(root, "packages"));
  const configMtimeMs = dirMtimeMs(path.join(resolveProjectAdeDir(root), "local.yaml"));
  const cached = projectIconPathCache.get(cacheKey);
  if (
    cached
    && cached.expiresAtMs > Date.now()
    && cached.rootMtimeMs === rootMtimeMs
    && cached.appsMtimeMs === appsMtimeMs
    && cached.packagesMtimeMs === packagesMtimeMs
    && cached.configMtimeMs === configMtimeMs
  ) {
    const sourceSignature = fileSignature(cached.value);
    if (
      sourceSignature.mtimeMs === cached.sourceMtimeMs
      && sourceSignature.size === cached.sourceSize
    ) {
      projectIconPathCache.delete(cacheKey);
      projectIconPathCache.set(cacheKey, cached);
      return cached.value;
    }
  }
  const cacheValue = <T extends string | null>(value: T): T => {
    const sourceSignature = fileSignature(value);
    setProjectIconPathCache(cacheKey, {
      rootMtimeMs,
      appsMtimeMs,
      packagesMtimeMs,
      configMtimeMs,
      sourceMtimeMs: sourceSignature.mtimeMs,
      sourceSize: sourceSignature.size,
      expiresAtMs: Date.now() + PROJECT_ICON_RESULT_CACHE_TTL_MS,
      value,
    });
    return value;
  };
  const scan = createProjectTreeScan(root);
  const configured = Object.prototype.hasOwnProperty.call(options, "iconPathOverride")
    ? options.iconPathOverride
    : readProjectIconOverride(scan);
  if (configured === null) return cacheValue(null);
  const configuredMatch = resolveConfiguredProjectIconPath(root, configured);
  if (configuredMatch) return cacheValue(configuredMatch);

  const directMatch = findBestDetectedIcon(scan);
  if (directMatch) return cacheValue(directMatch);

  for (const sourceFile of ICON_SOURCE_FILES) {
    // Resolve through the real filesystem so a symlinked source file (e.g.
    // `index.html -> ../outside.html`) can't trick us into reading outside
    // the project root.
    let sourcePath: string;
    try {
      sourcePath = resolveWithinScan(scan, sourceFile);
    } catch {
      continue;
    }
    let source: string;
    try {
      source = fs.readFileSync(sourcePath, "utf8");
    } catch {
      continue;
    }
    for (const href of extractIconHrefs(source)) {
      if (!isLocalIconHref(href)) continue;
      const existing = findExistingFile(root, resolveIconHref(root, href));
      if (existing && isSupportedIconPath(existing) && isInlineableIconFile(existing)) {
        return cacheValue(existing);
      }
    }
  }

  // No icon found: do not cache. A new icon can appear in any nested folder,
  // and the cache checks only a few folder times. The scan is cheap: each
  // folder is listed once per resolve and a missing candidate costs no lookup.
  return null;
}

function mimeTypeForIconPath(filePath: string): string | null {
  switch (path.extname(filePath).toLowerCase()) {
    case ".svg":
      return "image/svg+xml";
    case ".ico":
      return "image/x-icon";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return null;
  }
}

/** `undefined` deletes the setting, so the project's icon is detected again. */
function writeProjectIconPathOverride(projectRoot: string, iconPath: string | null | undefined): void {
  ensureSharedAdeProjectScaffold(projectRoot);
  const localConfigPath = path.join(resolveProjectAdeDir(projectRoot), "local.yaml");
  let config: Record<string, unknown> = {};
  try {
    const parsed = YAML.parse(fs.readFileSync(localConfigPath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      config = parsed as Record<string, unknown>;
    }
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? (error as NodeJS.ErrnoException).code
      : undefined;
    if (code !== "ENOENT") throw error;
  }

  const project = config.project && typeof config.project === "object" && !Array.isArray(config.project)
    ? { ...(config.project as Record<string, unknown>) }
    : {};
  const previousIconPath = typeof project.iconPath === "string" ? project.iconPath : null;
  if (iconPath === undefined) delete project.iconPath;
  else project.iconPath = iconPath;
  config.project = project;
  config.version = typeof config.version === "number" ? config.version : 1;

  writeFileAtomic(localConfigPath, YAML.stringify(config, { indent: 2 }), { mode: 0o600 });
  removeReplacedImportedIcon(projectRoot, previousIconPath, iconPath ?? null);
}

/**
 * Each imported icon is a new content-hash file, so replacing or removing the
 * icon would otherwise leave every earlier upload behind. Only files inside
 * the import folder are ADE's to delete; an icon the project itself ships is
 * never touched.
 */
function removeReplacedImportedIcon(
  projectRoot: string,
  previousIconPath: string | null,
  nextIconPath: string | null,
): void {
  if (!previousIconPath || previousIconPath === nextIconPath) return;
  const normalized = previousIconPath.replace(/\\/g, "/");
  if (!isImportedProjectIconPath(normalized)) return;
  for (const candidate of [normalized, importedIconPathInCurrentFolder(projectRoot, normalized)]) {
    if (!candidate) continue;
    try {
      fs.unlinkSync(resolvePathWithinRoot(projectRoot, candidate, { allowMissing: false }));
      return;
    } catch {
      // Already gone, or outside the root after all: nothing to clean up.
    }
  }
}

export function setProjectIconOverride(projectRoot: string, iconPath: string): ProjectIcon {
  const root = canonicalProjectRoot(projectRoot);
  const resolvedIconPath = resolvePathWithinRoot(root, iconPath, { allowMissing: false });
  assertUsableProjectIconFile(resolvedIconPath);

  const relativeIconPath = toProjectRelative(root, resolvedIconPath);
  writeProjectIconPathOverride(root, relativeIconPath);
  clearProjectIconResultCache(root);
  return resolveProjectIcon(root, { iconPathOverride: relativeIconPath });
}

function assertUsableProjectIconFile(iconPath: string): void {
  const stat = fs.statSync(iconPath);
  if (!stat.isFile()) throw new Error("Project icon must be a file.");
  if (!isSupportedIconPath(iconPath)) {
    throw new Error(PROJECT_ICON_TYPE_ERROR);
  }
  if (stat.size > ICON_MAX_BYTES) {
    throw new Error(`Project icon must be ${ICON_MAX_LABEL} or smaller.`);
  }
}

function importedProjectIconRelativePath(root: string, sourcePath: string, data: Buffer): string {
  // Split on both separators so a Windows-style name uploaded to a POSIX host
  // (or the reverse) still reduces to its last segment.
  const fileName = sourcePath.split(/[\\/]/).pop() ?? "";
  const ext = path.extname(fileName).toLowerCase();
  const rawBase = path.basename(fileName, path.extname(fileName));
  const safeBase = rawBase
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    || "icon";
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 12);
  return path.posix.join(importedProjectIconDir(root), `${safeBase}-${hash}${ext}`);
}

export function setProjectIconOverrideFromSelection(projectRoot: string, iconPath: string): ProjectIcon {
  // Both sides are canonicalized with the same realpath, so the containment
  // check below compares like-for-like spellings.
  const root = canonicalProjectRoot(projectRoot);
  const selectedPath = realpathExisting(path.resolve(iconPath));
  assertUsableProjectIconFile(selectedPath);

  if (isWithinDir(root, selectedPath)) {
    return setProjectIconOverride(root, selectedPath);
  }

  const data = fs.readFileSync(selectedPath);
  return importProjectIconBytes(root, selectedPath, data);
}

/**
 * Store icon bytes that came from outside the project (a file picked elsewhere
 * on this machine, or bytes a remote desktop uploaded) under the project's
 * `<data folder>/project-icons` folder with a content-hash name, then point the
 * project's icon override at that copy.
 *
 * `fileName` only supplies the extension and a readable base name; any
 * directory part is dropped, so it can never steer the write outside the
 * import folder.
 */
export function importProjectIconBytes(projectRoot: string, fileName: string, data: Buffer): ProjectIcon {
  const root = canonicalProjectRoot(projectRoot);
  if (!isSupportedIconPath(fileName)) {
    throw new Error(PROJECT_ICON_TYPE_ERROR);
  }
  if (data.length === 0) {
    throw new Error("Project icon file is empty.");
  }
  // Also the TOCTOU safety net for the selection path: the file may have
  // grown between assertUsableProjectIconFile's stat and the read.
  if (data.length > ICON_MAX_BYTES) {
    throw new Error(`Project icon must be ${ICON_MAX_LABEL} or smaller.`);
  }
  const relativeImportPath = importedProjectIconRelativePath(root, fileName, data);
  const importDir = resolvePathWithinRoot(root, importedProjectIconDir(root), { allowMissing: true });
  fs.mkdirSync(importDir, { recursive: true });
  const importPath = resolvePathWithinRoot(root, relativeImportPath, { allowMissing: true });
  try {
    fs.writeFileSync(importPath, data, { flag: "wx", mode: 0o644 });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? (error as NodeJS.ErrnoException).code
      : undefined;
    if (code !== "EEXIST") throw error;
  }

  return setProjectIconOverride(root, relativeImportPath);
}

/**
 * Validates and decodes icon bytes that arrived inline from another device
 * (`projects.setIcon` from a remote desktop, `project_set_icon_request` from
 * a phone): a supported extension, a matching MIME type when one is given,
 * and at most `REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES`, checked before the
 * base64 is decoded so an oversized upload is never materialized. Throws an
 * Error whose message names `label` (the request that carried it).
 */
export function decodeProjectIconUpload(
  input: { fileName?: unknown; mimeType?: unknown; dataBase64?: unknown },
  label: string,
): { fileName: string; data: Buffer } {
  const fileName = typeof input.fileName === "string" ? input.fileName.trim() : "";
  if (!fileName) throw new Error(`${label} requires fileName.`);
  // Only the last path segment matters; the extension picks the format.
  const baseName = fileName.split(/[\\/]/).pop() ?? "";
  const extension = path.extname(baseName).toLowerCase();
  const allowedMimeTypes = PROJECT_ICON_MIME_TYPES_BY_EXTENSION[extension];
  if (!allowedMimeTypes) throw new Error(PROJECT_ICON_TYPE_ERROR);
  const mimeType = typeof input.mimeType === "string" ? input.mimeType.trim().toLowerCase() : "";
  if (mimeType && !allowedMimeTypes.includes(mimeType)) {
    throw new Error(`Project icon type ${mimeType} does not match a ${extension} file.`);
  }
  const dataBase64 = typeof input.dataBase64 === "string" ? input.dataBase64.trim() : "";
  // base64 expands 3 bytes to 4 characters.
  if (!dataBase64 || dataBase64.length > Math.ceil(REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES / 3) * 4) {
    throw new Error(
      dataBase64
        ? `Project icon must be ${REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller.`
        : `${label} requires dataBase64.`,
    );
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
    throw new Error(`${label} dataBase64 is not valid base64.`);
  }
  const data = Buffer.from(dataBase64, "base64");
  if (data.length === 0 || data.length > REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES) {
    throw new Error(
      data.length === 0
        ? "Project icon file is empty."
        : `Project icon must be ${REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller.`,
    );
  }
  return { fileName: baseName, data };
}

/**
 * Reads a picked icon file so it can be sent to a host. The size check runs
 * after the read, so a file that grows after it was picked is still caught.
 */
export async function readProjectIconForUpload(filePath: string): Promise<RemoteRuntimeProjectIconUpload> {
  const extension = path.extname(filePath).toLowerCase();
  const mimeType = PROJECT_ICON_MIME_TYPES_BY_EXTENSION[extension]?.[0];
  if (!mimeType) throw new Error(PROJECT_ICON_TYPE_ERROR);
  const data = await fs.promises.readFile(filePath);
  if (data.length === 0) throw new Error("Project icon file is empty.");
  if (data.length > REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES) {
    throw new Error(
      `Project icon must be ${REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES / (1024 * 1024)} MB or smaller for a project on another machine.`,
    );
  }
  return { fileName: path.basename(filePath), mimeType, dataBase64: data.toString("base64") };
}

/**
 * The file this machine's own icon setting (`.ade/local.yaml`
 * `project.iconPath`) points at, or null when there is no such setting or its
 * file is gone. A detected icon is never returned.
 */
export function resolveProjectIconOverridePath(projectRoot: string): string | null {
  const root = canonicalProjectRoot(projectRoot);
  return resolveConfiguredProjectIconPath(root, readProjectIconOverride(createProjectTreeScan(root)));
}

/**
 * Drops this machine's own icon setting, so the icon is detected from the
 * project files again. Writes nothing when there is no setting. True when it
 * changed the file.
 */
export function clearProjectIconOverride(projectRoot: string): boolean {
  const root = canonicalProjectRoot(projectRoot);
  if (readProjectIconOverride(createProjectTreeScan(root)) === undefined) return false;
  writeProjectIconPathOverride(root, undefined);
  clearProjectIconResultCache(root);
  return true;
}

export function removeProjectIconOverride(projectRoot: string): ProjectIcon {
  const root = canonicalProjectRoot(projectRoot);
  writeProjectIconPathOverride(root, null);
  clearProjectIconResultCache(root);
  return resolveProjectIcon(root, { iconPathOverride: null });
}

export function resolveProjectIcon(
  projectRoot: string,
  options: { iconPathOverride?: string | null } = {},
): ProjectIcon {
  const root = canonicalProjectRoot(projectRoot);
  const cacheKey = projectIconResultCacheKey(root, options);
  const rootMtimeMs = dirMtimeMs(root);
  const appsMtimeMs = dirMtimeMs(path.join(root, "apps"));
  const packagesMtimeMs = dirMtimeMs(path.join(root, "packages"));
  const configMtimeMs = dirMtimeMs(path.join(resolveProjectAdeDir(root), "local.yaml"));
  const cached = projectIconResultCache.get(cacheKey);
  if (
    cached
    && cached.expiresAtMs > Date.now()
    && cached.rootMtimeMs === rootMtimeMs
    && cached.appsMtimeMs === appsMtimeMs
    && cached.packagesMtimeMs === packagesMtimeMs
    && cached.configMtimeMs === configMtimeMs
  ) {
    const sourceSignature = fileSignature(cached.sourcePath);
    if (sourceSignature.mtimeMs === cached.sourceMtimeMs && sourceSignature.size === cached.sourceSize) {
      projectIconResultCache.delete(cacheKey);
      projectIconResultCache.set(cacheKey, cached);
      return cached.value;
    }
  }

  const cacheValue = (value: ProjectIcon, sourcePath: string | null, sourceMtimeMs = -1, sourceSize = -1): ProjectIcon => {
    setProjectIconResultCache(cacheKey, {
      rootMtimeMs,
      appsMtimeMs,
      packagesMtimeMs,
      configMtimeMs,
      sourcePath,
      sourceMtimeMs,
      sourceSize,
      expiresAtMs: Date.now() + PROJECT_ICON_RESULT_CACHE_TTL_MS,
      value,
    });
    return value;
  };

  const iconPath = resolveProjectIconPath(root, options);
  if (!iconPath) {
    // Don't cache negative lookups: there is no real source path to key off,
    // so adding an icon (e.g. src/app/icon.png) under an existing workspace
    // tree wouldn't change the cached mtimes and the UI would keep showing
    // "no icon" until the cache TTL expires.
    return { dataUrl: null, sourcePath: null, mimeType: null };
  }

  const mimeType = mimeTypeForIconPath(iconPath);
  if (!mimeType) {
    const sourceSignature = fileSignature(iconPath);
    return cacheValue(
      { dataUrl: null, sourcePath: iconPath, mimeType: null },
      iconPath,
      sourceSignature.mtimeMs,
      sourceSignature.size,
    );
  }

  // resolveProjectIconPath already returned a realpath inside the project
  // root, but defensively swallow any read/stat failure (e.g. a race that
  // unlinks the icon between resolve and read) and return "no icon" rather
  // than crashing.
  try {
    const stat = fs.statSync(iconPath);
    if (stat.size > ICON_MAX_BYTES) {
      return cacheValue({ dataUrl: null, sourcePath: iconPath, mimeType }, iconPath, stat.mtimeMs, stat.size);
    }
    const data = fs.readFileSync(iconPath);
    return cacheValue(
      {
        dataUrl: `data:${mimeType};base64,${data.toString("base64")}`,
        sourcePath: iconPath,
        mimeType,
      },
      iconPath,
      stat.mtimeMs,
      stat.size,
    );
  } catch {
    return cacheValue({ dataUrl: null, sourcePath: null, mimeType: null }, null);
  }
}
