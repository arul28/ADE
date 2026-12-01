/**
 * What goes up to a cloud iPhone, packed on this machine: a checkout's files
 * (what git tracks or would track, minus build output, dependencies and key
 * files) or one Simulator `.app`, as a `.tar.gz` made with the system's tar;
 * the folder inside it to build; and where a capture or a log may be saved
 * here. `cloudPhoneService.ts` uses these for every provider.
 */

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { resolveTrustedWindowsTool } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { isPathInside } from "../shared/pathCompare";
import { isPathEscapeError, resolvePathWithinRoot } from "../shared/utils";
import { CloudPhoneError, type CloudPhonePacked as Packed } from "./cloudPhoneDriver";
import { ADE_DIR_NAMES } from "../../../shared/adeDirNames";

const UPLOAD_LIMIT_BYTES = 2 * 1024 ** 3;
/** NoMac's own list of what never goes up (`simulator-use` sync): build output, dependencies, version control, keys. */
const SKIP_DIRS = new Set([".git", ".hg", ".svn", "DerivedData", "build", ".build", "node_modules", "Pods", "xcuserdata", ".swiftpm", ".expo", ".gradle", ...ADE_DIR_NAMES]);
const isSecretFile = (name: string): boolean =>
  (/^\.env(\..+)?$/.test(name) && !/\.(example|sample|template)$/.test(name))
  || /\.(p8|p12|pfx|pem|key|mobileprovision|provisionprofile|keystore|jks)$/i.test(name)
  || /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/.test(name)
  || name === ".netrc";
const skipFile = (name: string): boolean => name === ".DS_Store" || name.endsWith(".xcuserstate") || isSecretFile(name);

function cloudPhoneSkipsPath(relative: string): boolean {
  const parts = relative.split(/[\\/]/);
  const name = parts[parts.length - 1] ?? "";
  return parts.slice(0, -1).some((part) => SKIP_DIRS.has(part)) || SKIP_DIRS.has(name) || skipFile(name);
}


function run(command: string, args: string[], options: { cwd: string; input?: Buffer }): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: err.slice(-2000) }));
    child.stdin.end(options.input ?? undefined);
  });
}

/** The system's tar: on Windows System32's bsdtar by its absolute path (a GNU tar earlier on PATH, Git's, reads `C:\…` as a remote host). */
const systemTar = (): string => (process.platform === "win32" ? resolveTrustedWindowsTool("tar") : "tar");

/** Runs tar with its archive on stdout (`-f -`), written to `out` as it comes; never held in memory. */
function runTarTo(out: string, args: string[], options: { cwd: string; input: Buffer }): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(systemTar(), args, { cwd: options.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf8"); });
    child.on("error", reject);
    const written = pipeline(child.stdout, fs.createWriteStream(out));
    child.on("close", (code) => { written.then(() => resolve({ code: code ?? 1, stderr: err.slice(-2000) }), reject); });
    // A tar that stops early closes its stdin: its own exit code says why, never an EPIPE thrown here.
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input);
  });
}

/** Copies `from` to `to` with every CRLF as LF, as a stream (a CR at a chunk's end waits for the next chunk). */
async function copyWithLf(from: string, to: string): Promise<void> {
  let carry = false;
  const toLf = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      let bytes = carry ? Buffer.concat([Buffer.from([13]), chunk]) : chunk;
      carry = bytes.length > 0 && bytes[bytes.length - 1] === 13;
      if (carry) bytes = bytes.subarray(0, -1);
      done(null, Buffer.from(bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1"));
    },
    flush(done) {
      done(null, carry ? Buffer.from([13]) : Buffer.alloc(0));
    },
  });
  await pipeline(fs.createReadStream(from), toLf, fs.createWriteStream(to));
}

/** One `git ls-files --eol` entry: its index and working-tree line endings, its attributes, its path. */
const EOL_ENTRY = /^i\/(\S*)\s+w\/(\S*)\s+attr\/(.*?)\t(.*)$/s;

/**
 * Whether git would hand this file to a Mac with LF where this checkout has
 * CRLF: a text file git stores with LF (or would, for one it doesn't track
 * yet) that this machine has with CRLF (`core.autocrlf=true`, a Windows
 * default), every line or some (`mixed`: `git add` stores those with LF too).
 * A Mac's checkout has LF, so a build there must get LF: a shell script with
 * CRLF fails (`/bin/bash^M`). A file the repository keeps with CRLF (stored
 * so, or `eol=crlf`) and a binary stay as they are.
 */
function checkedOutWithCrlf(index: string, worktree: string, attr: string, autocrlf: boolean): boolean {
  if ((worktree !== "crlf" && worktree !== "mixed") || /(^|\s)-text\b/.test(attr) || /\beol=crlf\b/.test(attr)) return false;
  if (index === "lf") return true;
  // Not tracked yet: what `git add` would store, its `text` attribute's or `core.autocrlf`'s.
  return index === "" && (/(^|\s)text(=auto)?\b/.test(attr) || autocrlf);
}

/** `core.autocrlf` of the checkout at `cwd` normalizes text on add (`true` or `input`). */
async function normalizesOnAdd(cwd: string): Promise<boolean> {
  const read = await run("git", ["config", "--get", "core.autocrlf"], { cwd });
  return /^(true|input)$/i.test(read.stdout.toString("utf8").trim());
}

type ProjectFiles = {
  files: string[];
  stats: Map<string, { size: number; mtimeMs: number }>;
  /** Files that go up with LF where this checkout has CRLF (`checkedOutWithCrlf`). */
  lf: Set<string>;
  /** Each tracked file's mode in git's index: `100755` (executable) or `120000` (a symlink); the rest are plain. */
  modes: Map<string, string>;
};

/**
 * The files a build needs: what git tracks or would track (its ignores kept),
 * minus NoMac's skip list, and those that go up with LF where this checkout
 * has CRLF (`lf`, `checkedOutWithCrlf`). Only files go to tar, never a folder:
 * git lists a submodule as its folder, so its own files are listed the same
 * way, under its path, and each passes the same filter (a folder whole would
 * carry its keys).
 */
async function projectFiles(root: string, prefix = "", into: ProjectFiles = { files: [], stats: new Map(), lf: new Set(), modes: new Map() }): Promise<ProjectFiles> {
  const cwd = prefix ? path.join(root, prefix) : root;
  const [listed, staged, autocrlf] = await Promise.all([
    run("git", ["ls-files", "--eol", "-co", "--exclude-standard", "-z"], { cwd }),
    run("git", ["ls-files", "-s", "-z"], { cwd }),
    normalizesOnAdd(cwd),
  ]);
  if (listed.code !== 0) throw new CloudPhoneError(`Could not list the project's files: ${listed.stderr.trim() || "git failed"}.`, "pack_failed");
  // `<mode> <object> <stage>\t<path>`: only the modes a Windows checkout can't show (an executable, a symlink).
  for (const line of staged.stdout.toString("utf8").split("\0")) {
    const entry = /^(100755|120000) \S+ \d\t(.*)$/s.exec(line);
    if (entry) into.modes.set(prefix ? `${prefix}/${entry[2]}` : entry[2]!, entry[1]!);
  }
  for (const line of listed.stdout.toString("utf8").split("\0")) {
    const entry = EOL_ENTRY.exec(line);
    if (!entry) continue;
    const [, index = "", worktree = "", attr = "", name = ""] = entry;
    const relative = prefix ? `${prefix}/${name}` : name;
    if (cloudPhoneSkipsPath(relative)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(path.join(root, relative));
    } catch {
      continue; // Tracked but deleted here.
    }
    if (!stat.isDirectory()) {
      into.files.push(relative);
      into.stats.set(relative, { size: stat.size, mtimeMs: stat.mtimeMs });
      if (stat.isFile() && checkedOutWithCrlf(index, worktree, attr.trim(), autocrlf)) into.lf.add(relative);
    }
    // A submodule that is checked out; one that isn't has no files to send.
    else if (fs.existsSync(path.join(root, relative, ".git"))) await projectFiles(root, relative, into);
  }
  return into;
}

/**
 * Makes a temp `.tar.gz` with `make` (it writes the archive to the path it is
 * given, or throws), then reads its size and sha256 as a stream: an archive up
 * to 2 GB is never held in memory. The file is removed when packing fails or
 * it is over the limit.
 */
async function packWithTar(noun: "project" | "app", make: (out: string) => Promise<void>): Promise<Packed> {
  const out = path.join(os.tmpdir(), `ade-cloud-phone-${noun === "app" ? "app-" : ""}${randomUUID()}.tar.gz`);
  try {
    await make(out);
    const { size } = await fs.promises.stat(out);
    if (size > UPLOAD_LIMIT_BYTES) throw new CloudPhoneError(`The ${noun} is over 2 GB packed, more than a cloud iPhone takes.`, "pack_too_large");
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(out)) hash.update(chunk as Buffer);
    return { file: out, size, sha256: hash.digest("hex") };
  } catch (error) {
    fs.rmSync(out, { force: true });
    throw error;
  }
}

/** Runs the system's tar to make the `.tar.gz` at `out`, or throws a sentence. */
async function tarInto(noun: "project" | "app", args: string[], options: { cwd: string; input?: Buffer }): Promise<void> {
  const packed = await run(systemTar(), args, options);
  if (packed.code !== 0) throw new CloudPhoneError(`Could not pack the ${noun}: ${packed.stderr.trim() || "tar failed"}.`, "pack_failed");
}

/** A name in an mtree file: every byte that isn't plain printable ASCII, and `#`, `\` and `=`, as `\ooo`. */
function mtreeName(name: string): string {
  let out = "";
  for (const byte of Buffer.from(name, "utf8")) {
    out += byte <= 0x20 || byte >= 0x7f || byte === 0x23 || byte === 0x5c || byte === 0x3d ? `\\${byte.toString(8).padStart(3, "0")}` : String.fromCharCode(byte);
  }
  return out;
}

/** A path Windows' tar can open: plain ASCII only (it opens files by the ANSI code page, so `Résumé/naïve.swift` fails). */
const tarCanOpen = (name: string): boolean => /^[\x20-\x7e]*$/.test(name);

/** One entry of a Windows archive (`packWithMtree`): a file read from `contents` (`MtreeFiles`), or a symlink. */
type MtreeEntry = { name: string; mode: "0644" | "0755"; contents: string } | { name: string; link: string };

/** Where an mtree entry's bytes come from: the source file by its path inside the folder, or a copy (LF, or a name tar can't open). */
type MtreeFiles = { source: (relative: string) => string; stage: (from: string, lf: boolean) => Promise<string> };

/**
 * A `.tar.gz` on Windows from an mtree list (bsdtar's `@-`): each entry's name,
 * type, mode and the file to read it from. Windows can't show what a Mac's
 * checkout has, so the list says it: an executable's mode from git's index
 * (bsdtar alone records `-rw-rw-rw-` for every file, and a script committed
 * executable then fails with "Permission denied"), a symlink git checked out as
 * a text file (`core.symlinks=false`) as the symlink, and files that need
 * other bytes or that tar can't open by name (`stage`: a CRLF file as LF, a
 * non-ASCII path, which Windows' tar opens by the ANSI code page) read from a
 * copy with a plain name.
 *
 * Tar runs in an empty temp folder, so no entry's name is a file there (bsdtar
 * refuses an entry whose type differs from a file at its name, as a symlink's
 * placeholder is). It reads `folder` through a junction at `.ade/root` (no
 * entry is ever under `.ade`: `cloudPhoneSkipsPath`), so a folder with any name
 * is read by a plain one. The archive goes to stdout and onto disk as it comes.
 * The junction is removed on its own before the temp folder, never followed.
 */
async function packWithMtree(noun: "project" | "app", folder: string, entries: (files: MtreeFiles) => Promise<MtreeEntry[]>): Promise<Packed> {
  const work = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-cloud-phone-pack-"));
  const junction = path.join(work, ".ade", "root");
  let linked = false;
  try {
    await fs.promises.mkdir(path.join(work, ".ade", "copies"), { recursive: true });
    await fs.promises.symlink(folder, junction, "junction");
    linked = true;
    let copies = 0;
    const files: MtreeFiles = {
      source: (relative) => `.ade/root/${relative}`,
      stage: async (from, lf) => {
        const copy = `.ade/copies/f${copies++}`;
        if (lf) await copyWithLf(from, path.join(work, copy));
        else await fs.promises.copyFile(from, path.join(work, copy));
        return copy;
      },
    };
    const lines = ["#mtree"];
    for (const entry of await entries(files)) {
      lines.push("link" in entry
        ? `./${mtreeName(entry.name)} type=link mode=0777 link=${mtreeName(entry.link)}`
        : `./${mtreeName(entry.name)} type=file mode=${entry.mode} contents=${mtreeName(entry.contents)}`);
    }
    return await packWithTar(noun, async (out) => {
      // pax with its names as bytes (`hdrcharset=BINARY`): bsdtar reads the list's names by the ANSI code page and
      // would store `Résumé` re-encoded as `RÃ©sumÃ©`; as bytes, a Mac reads the UTF-8 the list has.
      const made = await runTarTo(out, ["-czf", "-", "--format", "pax", "--options", "hdrcharset=BINARY", "@-"], { cwd: work, input: Buffer.from(`${lines.join("\n")}\n`, "utf8") });
      if (made.code !== 0) throw new CloudPhoneError(`Could not pack the ${noun}: ${made.stderr.trim() || "tar failed"}.`, "pack_failed");
    });
  } finally {
    // The junction first, as a link: the project behind it is never touched. If that fails, the temp folder stays.
    const unlinked = !linked || await fs.promises.unlink(junction).then(() => true, () => fs.promises.rmdir(junction).then(() => true, () => false));
    if (unlinked) await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/**
 * The folder inside the upload to build, from the files that go up. The phone
 * looks only at the folder it is given, so with no `path`, ADE finds the
 * project where a Mac's own `ade apple launch` looks (`discoverXcodeProjectPaths`
 * in `iosSimulatorService.ts`): the top, each folder at the top, and `apps/*`.
 * A `.xcodeproj`, `.xcworkspace` or XcodeGen `project.yml` marks a folder; a
 * `Package.swift` at the top leaves the choice to the phone. A named `path`
 * must be something that goes up. Throws a sentence that names `--path`.
 */
function cloudPhoneBuildFolder(files: readonly string[], requested: string | undefined, root: string): string | undefined {
  if (requested) {
    // `ios/.`, `./ios/` and `ios` are one folder; `..` never gets here (`projectArgs`).
    const named = path.posix.normalize(requested.replace(/\\/g, "/")).replace(/\/+$/, "");
    if (!named || named === ".") return undefined;
    // A folder, or a .xcodeproj / .xcworkspace bundle, with files under it: never a file.
    if (!files.some((file) => file.startsWith(`${named}/`))) {
      throw new CloudPhoneError(`${requested} isn't a folder that goes up from ${root}: it isn't there, it's a file, or git doesn't track it. Pass --path <folder>: the folder inside the project with the .xcodeproj or .xcworkspace.`, "bad_request");
    }
    return named;
  }
  // Each folder's build choices: its workspaces (a workspace carries its project), else its projects, else a project.yml.
  const folders = new Map<string, { workspaces: Set<string>; projects: Set<string>; spec: boolean }>();
  let packageAtTop = false;
  for (const file of files) {
    if (file === "Package.swift") packageAtTop = true;
    const parts = file.split("/");
    // The first bundle on the path: a project's own inner project.xcworkspace sits inside it and is never a choice.
    const marker = parts.findIndex((part, index) => /\.(xcodeproj|xcworkspace)$/i.test(part) || (part === "project.yml" && index === parts.length - 1));
    if (marker < 0) continue;
    const folder = parts.slice(0, marker);
    if (!(folder.length <= 1 || (folder.length === 2 && folder[0] === "apps"))) continue;
    const key = folder.join("/");
    const entry = folders.get(key) ?? { workspaces: new Set<string>(), projects: new Set<string>(), spec: false };
    folders.set(key, entry);
    const bundle = parts[marker]!;
    if (/\.xcworkspace$/i.test(bundle)) entry.workspaces.add(bundle);
    else if (/\.xcodeproj$/i.test(bundle)) entry.projects.add(bundle);
    else entry.spec = true;
  }
  const choices: string[] = [];
  const within = (folder: string, bundle: string): string => (folder ? `${folder}/${bundle}` : bundle);
  for (const [folder, entry] of folders) {
    const bundles = entry.workspaces.size ? entry.workspaces : entry.projects;
    if (bundles.size > 1) choices.push(...[...bundles].map((bundle) => within(folder, bundle)));
    else choices.push(folder);
  }
  // A Swift package at the top is a choice of its own when the top has no project.
  if (packageAtTop && !folders.has("")) choices.push("");
  if (choices.length === 1) return choices[0] || undefined;
  if (choices.length > 1) {
    const shown = choices.sort().map((choice) => choice || ".");
    throw new CloudPhoneError(`This project has ${shown.length} things to build (${shown.slice(0, 8).join(", ")}${shown.length > 8 ? ", …" : ""}). Pass --path to pick one, e.g. --path ${shown.find((choice) => choice !== ".") ?? shown[0]}.`, "bad_request");
  }
  throw new CloudPhoneError(`No Xcode project, workspace or XcodeGen project.yml in ${root}, its folders, or apps/*. Pass --path <folder>: the folder inside the project with the .xcodeproj or .xcworkspace.`, "no_project");
}

/** The cache name of one project build (its workspace folder and the folder inside it), as the provider's build keeps it. */
export const cacheKeyOf = (name: string, sub: string | undefined): string =>
  createHash("sha256").update(`${name}\0${sub ?? ""}`).digest("hex").slice(0, 24);

/**
 * What a build's source is, without its archive: every file that goes up, by
 * path, size and change time, as listed before it was packed (a file saved
 * while tar runs reads as changed next time, never as the same source). Two
 * packs with one fingerprint build the same app (a tarball's own bytes differ
 * each time: its gzip header has a clock), so a build that worked is used
 * again rather than paid for twice.
 */
function sourceFingerprint(files: readonly string[], stats: ReadonlyMap<string, { size: number; mtimeMs: number }>): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort()) {
    const stat = stats.get(file);
    hash.update(`${file}\0${stat?.size ?? -1}\0${stat?.mtimeMs ?? -1}\n`);
  }
  return hash.digest("hex");
}

/**
 * A `.tar.gz` of the project's files as a Mac's checkout has them. On Windows
 * from an mtree list (`packWithMtree`): LF where git stores LF, executables
 * and symlinks from git's index, any path. On macOS and Linux the filesystem
 * already shows modes and symlinks, so the system's tar reads the files by
 * name, in one pass, as before; only a checkout with CRLF text (`lf`, rare
 * there) appends those files as LF copies to a plain tar, which Node gzips.
 */
async function packProjectFiles(root: string, project: ProjectFiles): Promise<Packed> {
  const { files, lf, modes } = project;
  if (process.platform === "win32") {
    return packWithMtree("project", root, async ({ source, stage }) => {
      const entries: MtreeEntry[] = [];
      for (const file of files) {
        const full = path.join(root, ...file.split("/"));
        if (modes.get(file) === "120000") {
          // A symlink: a real one (`core.symlinks=true`), or the text file git checked out in its place.
          const stat = await fs.promises.lstat(full);
          const target = stat.isSymbolicLink() ? (await fs.promises.readlink(full)).replace(/\\/g, "/") : await fs.promises.readFile(full, "utf8");
          entries.push({ name: file, link: target });
          continue;
        }
        const contents = lf.has(file) || !tarCanOpen(file) ? await stage(full, lf.has(file)) : source(file);
        entries.push({ name: file, mode: modes.get(file) === "100755" ? "0755" : "0644", contents });
      }
      return entries;
    });
  }
  const list = (names: readonly string[]): Buffer => Buffer.from(`${names.join("\0")}\0`, "utf8");
  if (!lf.size) return packWithTar("project", (out) => tarInto("project", ["--null", "-czf", out, "-T", "-"], { cwd: root, input: list(files) }));
  const work = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-cloud-phone-lf-"));
  try {
    const staged = path.join(work, "files");
    for (const file of lf) {
      const target = path.join(staged, ...file.split("/"));
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await copyWithLf(path.join(root, file), target);
      await fs.promises.chmod(target, (await fs.promises.stat(path.join(root, file))).mode);
    }
    const plain = path.join(work, "project.tar");
    const rest = files.filter((file) => !lf.has(file));
    if (rest.length) await tarInto("project", ["--null", "-cf", plain, "-T", "-"], { cwd: root, input: list(rest) });
    await tarInto("project", ["--null", rest.length ? "-rf" : "-cf", plain, "-T", "-"], { cwd: staged, input: list([...lf]) });
    return await packWithTar("project", (out) => pipeline(fs.createReadStream(plain), createGzip(), fs.createWriteStream(out)));
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/** A `.tar.gz` of those files, made with the system's tar (Windows 10+, macOS and Linux all ship one that reads `--null -T -`). */
export async function packProject(root: string, requested?: string): Promise<Packed & { count: number; sub: string | undefined; metal: boolean; lockfiles: string[]; fingerprint: string }> {
  const project = await projectFiles(root);
  const { files, stats } = project;
  if (!files.length) throw new CloudPhoneError("The project has no files to send.", "pack_failed");
  // Before packing: a project that can't build spends no upload and starts no phone.
  const sub = cloudPhoneBuildFolder(files, requested, root);
  const fingerprint = sourceFingerprint(files, stats);
  const packed = await packProjectFiles(root, project);
  // The project's own shaders (a Swift package's show only when it builds: `metalProjects` keeps those).
  const inside = sub ? `${sub.replace(/\\/g, "/").replace(/\/+$/, "").replace(/\/[^/]+\.(xcodeproj|xcworkspace)$/i, "")}/` : "";
  const metal = files.some((file) => file.startsWith(inside) && /\.metal$/i.test(file));
  // Its dependency lockfiles: the build's dependency caches are saved again only when one changes.
  const lockfiles = files.filter((file) => file.startsWith(inside) && (/(^|\/)Package\.resolved$/.test(file) || file === `${inside}Podfile.lock`)).slice(0, 20);
  return { ...packed, count: files.length, sub, metal, lockfiles, fingerprint };
}

/** Sent for a `.ipa` or a device build: the cloud iPhone runs Simulator builds. */
export const DEVICE_BUILD = "That is a device build (.ipa). The cloud iPhone needs a Simulator build: for Expo/EAS set \"simulator\": true; for Flutter run flutter build ios --simulator.";

/** What a bundle's Info.plist says it is for: "iPhoneSimulator", "iPhoneOS", or null when it can't be told. */
export function supportedPlatformOf(bundle: string): string | null {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(bundle, "Info.plist"));
  } catch {
    return null;
  }
  // XML and binary plists both keep these names as plain bytes.
  const text = bytes.toString("latin1");
  if (text.includes("iPhoneSimulator")) return "iPhoneSimulator";
  if (text.includes("iPhoneOS")) return "iPhoneOS";
  return null;
}

/** A bundle id as Apple allows it: letters, digits, `-` and `.`. */
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

const readUInt = (bytes: Buffer, offset: number, size: number): number => {
  if (offset < 0 || offset + size > bytes.length) throw new RangeError("outside the plist");
  let value = 0;
  for (let index = 0; index < size; index += 1) value = value * 256 + bytes[offset + index]!;
  return value;
};

/**
 * One string value of a binary plist's top dictionary (`bplist00`), or null.
 * Only what an Info.plist key needs: the trailer, the offset table, a dict, and
 * ASCII or UTF-16 strings. Anything else, or a malformed file, is null.
 */
function binaryPlistString(bytes: Buffer, key: string): string | null {
  if (bytes.length < 40 || bytes.toString("latin1", 0, 8) !== "bplist00") return null;
  const trailer = bytes.length - 32;
  const offsetSize = bytes[trailer + 6]!;
  const refSize = bytes[trailer + 7]!;
  const count = readUInt(bytes, trailer + 8, 8);
  const top = readUInt(bytes, trailer + 16, 8);
  const tableAt = readUInt(bytes, trailer + 24, 8);
  const offsetOf = (ref: number): number => {
    if (ref >= count) throw new RangeError("no such object");
    return readUInt(bytes, tableAt + ref * offsetSize, offsetSize);
  };
  // A length in the marker's low half, or (0xF) in the int object after it.
  const lengthAt = (at: number): { length: number; start: number } => {
    const low = readUInt(bytes, at, 1) & 0x0f;
    if (low !== 0x0f) return { length: low, start: at + 1 };
    const size = 1 << (readUInt(bytes, at + 1, 1) & 0x0f);
    return { length: readUInt(bytes, at + 2, size), start: at + 2 + size };
  };
  const stringOf = (ref: number): string | null => {
    const at = offsetOf(ref);
    const type = readUInt(bytes, at, 1) >> 4;
    if (type !== 0x5 && type !== 0x6) return null;
    const { length, start } = lengthAt(at);
    const end = start + (type === 0x6 ? length * 2 : length);
    if (end > bytes.length) throw new RangeError("outside the plist");
    return type === 0x5
      ? bytes.toString("latin1", start, end)
      : Buffer.from(bytes.subarray(start, end)).swap16().toString("utf16le");
  };
  const dictAt = offsetOf(top);
  if (readUInt(bytes, dictAt, 1) >> 4 !== 0xd) return null;
  const { length, start } = lengthAt(dictAt);
  for (let index = 0; index < length; index += 1) {
    if (stringOf(readUInt(bytes, start + index * refSize, refSize)) !== key) continue;
    return stringOf(readUInt(bytes, start + (length + index) * refSize, refSize));
  }
  return null;
}

/**
 * The bundle id a `.app` names in its Info.plist (XML or binary), read here
 * before upload, or null when it can't be told.
 */
export function bundleIdOfApp(bundle: string): string | null {
  try {
    const bytes = fs.readFileSync(path.join(bundle, "Info.plist"));
    const id = bytes.toString("latin1", 0, 6) === "bplist"
      ? binaryPlistString(bytes, "CFBundleIdentifier")
      : /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<]*?)\s*<\/string>/.exec(bytes.toString("utf8"))?.[1] ?? null;
    return id && BUNDLE_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** A Mach-O binary (thin or fat, either byte order): its first four bytes. */
const MACH_O = new Set(["feedface", "cefaedfe", "feedfacf", "cffaedfe", "cafebabe", "bebafeca"]);

/** Whether a file of a `.app` must stay executable: a Mach-O binary (the app's own, a framework's) or a `#!` script. */
async function runsAsProgram(file: string): Promise<boolean> {
  const handle = await fs.promises.open(file, "r");
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    return bytesRead === 4 && (MACH_O.has(head.toString("hex")) || head.toString("latin1", 0, 2) === "#!");
  } finally {
    await handle.close();
  }
}

/**
 * A `.tar.gz` of one `.app` folder, whole: a bundle's own folders and files
 * are part of it. On Windows from an mtree list (`packWithMtree`): a bundle
 * unpacked there lost its executables' mode, so each Mach-O binary and script
 * goes up executable (else the phone can't start the app), and its symlinks
 * (a framework's `Versions/Current`) as symlinks.
 */
export async function packApp(appPath: string): Promise<Packed> {
  const parent = path.dirname(appPath);
  if (process.platform !== "win32") return packWithTar("app", (out) => tarInto("app", ["-czf", out, "-C", parent, path.basename(appPath)], { cwd: parent }));
  return packWithMtree("app", parent, async ({ source, stage }) => {
    const entries: MtreeEntry[] = [];
    const walk = async (folder: string): Promise<void> => {
      for (const item of await fs.promises.readdir(path.join(parent, folder), { withFileTypes: true })) {
        const name = `${folder}/${item.name}`;
        const full = path.join(parent, ...name.split("/"));
        if (item.isSymbolicLink()) entries.push({ name, link: (await fs.promises.readlink(full)).replace(/\\/g, "/") });
        else if (item.isDirectory()) await walk(name);
        else if (item.isFile()) entries.push({ name, mode: (await runsAsProgram(full)) ? "0755" : "0644", contents: tarCanOpen(name) ? source(name) : await stage(full, false) });
      }
    };
    await walk(path.basename(appPath));
    return entries;
  });
}

/** Create or truncate, never through a symlink (no `O_NOFOLLOW` on Windows, where `/tmp` isn't allowed). */
const WRITE_NO_FOLLOW = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0);

/** The temp folders: the OS's, and on macOS and Linux `/tmp` too (`/private/tmp` on macOS, its real path). */
const tempRoots = (): string[] => (process.platform === "win32" ? [os.tmpdir()] : [...new Set([os.tmpdir(), "/tmp"])]);

/**
 * Where a capture or a build log is saved (`fallback`, a file name in the
 * temp folder, when none is asked for). Like the local simulator, which
 * refuses an out path outside its build root, only inside the calling project
 * or a temp folder; a relative path resolves under the project. Both sides are
 * compared as real paths, so `/tmp` and `/private/tmp` match, and a symlink
 * inside an allowed folder that points out of it is caught.
 */
export function outputTarget(requested: string | undefined, projectRoot: string | null, fallback: string): string {
  const temp = os.tmpdir();
  if (!requested) return path.join(temp, fallback);
  const target = path.resolve(projectRoot ?? temp, requested);
  const allowed = [projectRoot, ...tempRoots()].filter((root): root is string => Boolean(root)).some((root) => {
    if (!fs.existsSync(root)) return isPathInside(target, root);
    try {
      resolvePathWithinRoot(root, target, { allowMissing: true });
      return true;
    } catch (error) {
      if (isPathEscapeError(error)) return false;
      throw error;
    }
  });
  if (!allowed) {
    throw new CloudPhoneError(
      `${target} is outside ${projectRoot ? `the project (${projectRoot}) and ` : ""}the temp folder. outPath must be a path inside ${projectRoot ? "one of them; a relative path resolves under the project" : "the temp folder"}.`,
      "out_path_outside_root",
    );
  }
  return target;
}


/** The workspace folder a project unpacks into: the same one each time, so builds stay incremental. */
export function cloudPhoneProjectName(root: string): string {
  const base = path.basename(root).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40) || "project";
  return `${base}-${createHash("sha256").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 12)}`;
}

/**
 * Writes a capture or a log to `outputTarget`'s answer, checked again first
 * (a link planted while the phone worked is refused), creating its folder and
 * never following a symlink.
 */
export function writeOutput(target: string, requested: string | undefined, projectRoot: string | null, data: Buffer | string): void {
  if (requested) outputTarget(requested, projectRoot, path.basename(target));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const fd = fs.openSync(target, WRITE_NO_FOLLOW, 0o600);
  try {
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}
