import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { packApp, packProject } from "./cloudPhonePack";

/** One archive member: its type (`file` or `link`), mode bits, bytes, or a link's target. */
type Member = { type: "file" | "link"; mode: number; data: Buffer; link: string };

/** The members of a `.tar.gz`, read here (ustar, pax `x` records, GNU `L`/`K` long names), so no tar's own reading is trusted. */
function membersOf(file: string): Map<string, Member> {
  const bytes = gunzipSync(fs.readFileSync(file));
  const members = new Map<string, Member>();
  const field = (at: number, length: number) => bytes.toString("utf8", at, at + length).replace(/\0.*$/s, "");
  let next: { path?: string; linkpath?: string } = {};
  for (let at = 0; at + 512 <= bytes.length;) {
    if (bytes.subarray(at, at + 512).every((byte) => byte === 0)) break;
    const size = parseInt(field(at + 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(bytes[at + 156]!);
    const data = bytes.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      for (const record of data.toString("utf8").split("\n")) {
        const match = /^\d+ (path|linkpath)=(.*)$/s.exec(record);
        if (match) next[match[1] as "path" | "linkpath"] = match[2]!;
      }
      continue;
    }
    if (type === "L" || type === "K") {
      next[type === "L" ? "path" : "linkpath"] = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "g" || type === "5") { next = {}; continue; }
    const header = at - 512 - Math.ceil(size / 512) * 512;
    const prefix = field(header + 345, 155);
    const name = (next.path ?? (prefix ? `${prefix}/${field(header, 100)}` : field(header, 100))).replace(/^\.\//, "");
    members.set(name, { type: type === "2" ? "link" : "file", mode: parseInt(field(header + 100, 8).trim() || "0", 8) & 0o777, data: Buffer.from(data), link: next.linkpath ?? field(header + 157, 100) });
    next = {};
  }
  return members;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });

/**
 * What a cloud iPhone builds is what goes up, and it must be what a Mac's
 * checkout of the same commit has: LF text (a script with CRLF fails there),
 * the executable bit, symlinks as symlinks, any file name, binaries and files
 * the repository keeps with CRLF byte for byte. A Windows checkout shows none
 * of that on disk. Real git, the system's tar; the archive is read here.
 */
describe("packProject: what goes up is what a Mac's checkout has", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A line that ends right at a stream chunk's end (64 KiB), so a CRLF is split between two chunks. */
  const LONG = `${"a".repeat(65_535)}\n${"b\n".repeat(40_000)}`;
  const BINARY = Buffer.from([0, 13, 10, 1, 13, 10, 255]);

  /** The project committed with LF, then checked out again with `config`, then edited the way that checkout writes text. */
  function checkout(config: Record<string, string>): { dir: string; crlf: boolean } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-pack-eol-"));
    dirs.push(dir);
    git(dir, "init", "-q");
    git(dir, "config", "core.autocrlf", "false");
    git(dir, "config", "core.eol", "lf");
    const write = (name: string, data: string | Buffer) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), data);
    };
    write("App.xcodeproj/project.pbxproj", "// !$*UTF8*$!\n{\n}\n");
    write(".gitattributes", "* text=auto\nwin.bat eol=crlf\n*.bin -text\n");
    write("Scripts/build.sh", "#!/bin/sh\necho ok\n");
    write("win.bat", "@echo off\r\n");
    write("data.bin", BINARY);
    write("Résumé/naïve.swift", "let café = 1\n");
    write("long.txt", LONG);
    write("mixed.txt", "one\ntwo\n");
    git(dir, "add", "-A");
    git(dir, "update-index", "--chmod=+x", "Scripts/build.sh");
    // A symlink in the index, whatever this filesystem can make.
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: "Scripts/build.sh" }).toString().trim();
    git(dir, "update-index", "--add", "--cacheinfo", `120000,${blob},run-build`);
    git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
    for (const [key, value] of Object.entries(config)) git(dir, "config", key, value);
    for (const name of ["Scripts/build.sh", "win.bat", "data.bin", "App.xcodeproj/project.pbxproj", ".gitattributes", "Résumé/naïve.swift", "long.txt", "mixed.txt", "run-build"]) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
    git(dir, "checkout", "--", ".");
    const crlf = fs.readFileSync(path.join(dir, "Scripts", "build.sh"), "utf8").includes("\r\n");
    const eol = crlf ? "\r\n" : "\n";
    // Edits since: a mixed file, and a script not committed yet.
    write("mixed.txt", `one${eol}two\n`);
    write("new.sh", `#!/bin/sh${eol}echo new${eol}`);
    return { dir, crlf };
  }

  it.each<{ name: string; config: Record<string, string>; crlf: boolean }>([
    { name: "core.autocrlf=true (Git for Windows' default)", config: { "core.autocrlf": "true" }, crlf: true },
    { name: "text=auto with core.eol=crlf", config: { "core.autocrlf": "false", "core.eol": "crlf" }, crlf: true },
    { name: "an LF checkout", config: { "core.autocrlf": "false", "core.eol": "lf" }, crlf: false },
  ])("$name", async ({ config, crlf }) => {
    const { dir, crlf: checkedOutCrlf } = checkout(config);
    expect(checkedOutCrlf).toBe(crlf);

    const packed = await packProject(dir);
    dirs.push(packed.file);
    const members = membersOf(packed.file);
    const text = (name: string) => members.get(name)?.data.toString("utf8");

    // LF where git stores LF: tracked, edited (mixed) and not tracked yet; a line split between stream chunks too.
    expect(text("Scripts/build.sh")).toBe("#!/bin/sh\necho ok\n");
    expect(text("App.xcodeproj/project.pbxproj")).toBe("// !$*UTF8*$!\n{\n}\n");
    expect(text("long.txt")).toBe(LONG);
    expect(text("mixed.txt")).toBe("one\ntwo\n");
    expect(text("new.sh")).toBe("#!/bin/sh\necho new\n");
    expect(text("Résumé/naïve.swift")).toBe("let café = 1\n");
    // As the repository keeps them: CRLF by attribute, a binary byte for byte.
    expect(text("win.bat")).toBe("@echo off\r\n");
    expect(members.get("data.bin")?.data.equals(BINARY)).toBe(true);
    // The executable bit and the symlink, from git's index.
    expect(members.get("Scripts/build.sh")?.mode).toBe(0o755);
    expect(members.get("long.txt")!.mode & 0o111).toBe(0);
    expect(members.get("run-build")).toMatchObject({ type: "link", link: "Scripts/build.sh" });
  }, 60_000);
});

/** A Simulator `.app` unpacked where modes are lost: its binary and scripts must still go up executable. */
describe("packApp: what goes up runs on the phone", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("the app's Mach-O binary and scripts go up executable, its data files don't", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-pack-app-"));
    dirs.push(dir);
    const app = path.join(dir, "Demo.app");
    fs.mkdirSync(path.join(app, "Frameworks", "Kit.framework"), { recursive: true });
    fs.writeFileSync(path.join(app, "Demo"), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]));
    fs.writeFileSync(path.join(app, "Frameworks", "Kit.framework", "Kit"), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]));
    fs.writeFileSync(path.join(app, "hook.sh"), "#!/bin/sh\n");
    fs.writeFileSync(path.join(app, "Info.plist"), "<plist/>");
    // As an unzip on Windows leaves them: nothing executable.
    for (const file of ["Demo", "Frameworks/Kit.framework/Kit", "hook.sh"]) fs.chmodSync(path.join(app, file), process.platform === "win32" ? 0o666 : 0o755);

    const packed = await packApp(app);
    dirs.push(packed.file);
    const members = membersOf(packed.file);

    expect(members.get("Demo.app/Demo")?.mode).toBe(0o755);
    expect(members.get("Demo.app/Frameworks/Kit.framework/Kit")?.mode).toBe(0o755);
    expect(members.get("Demo.app/hook.sh")?.mode).toBe(0o755);
    expect(members.get("Demo.app/Info.plist")!.mode & 0o111).toBe(0);
  }, 30_000);
});
