// What the rig preloads (no-github.cjs, no-agents.cjs, slow-git.cjs) share: one way to put a stand-in in place of a
// child process, and, in an Electron main process (the rig app), one request filter on its sessions.
"use strict";
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");

/**
 * Wraps spawn / spawnSync / execFile / execFileSync, each called as (file, [args], [options], [callback]).
 * `decide(label, file, args, options)` returns null (run it as asked) or { file, args, options } to run instead;
 * a replacement without options keeps the caller's.
 */
function wrapFileCalls(decide, methods = ["spawn", "spawnSync", "execFile", "execFileSync"]) {
  for (const method of methods) {
    const original = childProcess[method];
    const wrapped = function wrapped(file, ...rest) {
      const hasArgs = Array.isArray(rest[0]);
      const args = hasArgs ? rest[0] : [];
      const tail = hasArgs ? rest.slice(1) : rest;
      const hasOptions = tail[0] != null && typeof tail[0] === "object";
      const options = hasOptions ? tail[0] : undefined;
      const replacement = decide(method, file, args, options);
      if (!replacement) return original.call(this, file, ...rest);
      const after = hasOptions ? tail.slice(1) : tail;
      return original.call(this, replacement.file, replacement.args, replacement.options ?? options ?? {}, ...after);
    };
    if (method === "execFile") {
      wrapped[util.promisify.custom] = (file, ...rest) => new Promise((resolve, reject) => {
        wrapped(file, ...rest, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr })));
      });
    }
    childProcess[method] = wrapped;
  }
}

/**
 * The options a stand-in runs with: no shell, and ELECTRON_RUN_AS_NODE, so `process.execPath` is Node even inside the
 * rig app's Electron main process (there it is Electron, and would start a second app instead of the stand-in).
 */
function standInOptions(options) {
  const base = options && typeof options === "object" ? options : {};
  return { ...base, shell: false, env: { ...(base.env ?? process.env), ELECTRON_RUN_AS_NODE: "1" } };
}

/** Wraps exec / execSync (a whole shell line). `decide(label, command, options)` returns null or { command, options }. */
function wrapShellCalls(decide) {
  for (const method of ["exec", "execSync"]) {
    const original = childProcess[method];
    childProcess[method] = function wrapped(command, ...rest) {
      const hasOptions = rest[0] != null && typeof rest[0] === "object";
      const replacement = decide(method, String(command), hasOptions ? rest[0] : undefined);
      if (!replacement) return original.call(this, command, ...rest);
      if (replacement.options) return original.call(this, replacement.command, replacement.options, ...(hasOptions ? rest.slice(1) : rest));
      return original.call(this, replacement.command, ...rest);
    };
  }
}

/**
 * What programs a launch would start, read the way the shell it names reads it, so a guard sees `gh` or `claude`
 * behind `cmd.exe /d /s /c "gh api user"`, `sh -c "…"`, `powershell -Command "& 'C:\…\claude.exe'"`,
 * `pwsh -EncodedCommand …`, a `.cmd` shim, or a Node `shell: true` spawn. Best effort and deliberately wide: a launch
 * is read every way its shell might read it (cmd's quote stripping applied and not), and every command of every
 * segment counts, so a guard errs on the side of blocking.
 */
const SHELL_KINDS = {
  cmd: "cmd", powershell: "ps", pwsh: "ps", bash: "sh", sh: "sh", zsh: "sh", dash: "sh", ksh: "sh", fish: "sh",
  busybox: "sh", wsl: "wsl",
};
// Words that run the next word as the program: sh (`exec`, `env`, `command`, `nohup`, `sudo`, …), cmd (`call`,
// `start`), PowerShell (`&`, `.`, `Start-Process`, `Invoke-Expression`/`iex`), and package runners.
const PREFIXES = new Set([
  "exec", "env", "command", "builtin", "nohup", "sudo", "doas", "nice", "time", "timeout", "xargs", "call", "start",
  "&", ".", "start-process", "saps", "invoke-expression", "iex", "invoke-command", "npx", "bunx", "pnpx", "pnpm",
  "yarn", "dlx",
]);
const MAX_DEPTH = 4;

/** A token's program name: its last path segment, lower case, without quotes or a launcher extension. */
function programName(token) {
  const bare = String(token ?? "").trim().replace(/^["'`]+|["'`]+$/g, "");
  return bare.split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|com|ps1|sh|js|mjs|cjs)$/i, "");
}

/**
 * A command line as words and separators, with `kind`'s quoting: cmd and a Windows argv string take only double
 * quotes and `^` escapes; sh takes double and single quotes and backslash escapes; PowerShell double and single
 * quotes and backtick escapes. Separators (`;`, `&&`, `||`, `|`, `&`, a newline, and `( ) { }` outside sh words)
 * come back as `{ sep: true }`.
 */
function tokenize(text, kind) {
  const out = [];
  let word = "";
  let inWord = false;
  let quote = null;
  const flush = () => {
    if (inWord) out.push(word);
    word = "";
    inWord = false;
  };
  const sep = () => {
    flush();
    if (out.length && out[out.length - 1]?.sep) return;
    out.push({ sep: true });
  };
  const singleQuotes = kind === "sh" || kind === "ps";
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) { quote = null; continue; }
      if (quote === "\"" && kind === "sh" && c === "\\" && i + 1 < text.length) { word += text[++i]; continue; }
      if (quote === "\"" && kind === "ps" && c === "`" && i + 1 < text.length) { word += text[++i]; continue; }
      word += c;
      continue;
    }
    if (c === "\"" || (c === "'" && singleQuotes)) { quote = c; inWord = true; continue; }
    if (kind === "cmd" && c === "^" && i + 1 < text.length) { word += text[++i]; inWord = true; continue; }
    if (kind === "sh" && c === "\\" && i + 1 < text.length) { word += text[++i]; inWord = true; continue; }
    if (kind === "ps" && c === "`" && i + 1 < text.length) { word += text[++i]; inWord = true; continue; }
    if (c === " " || c === "\t" || c === "\r") { flush(); continue; }
    if (c === "\n" || c === ";" || c === "|" || c === "&" || c === "(" || c === ")" || c === "{" || c === "}") {
      // PowerShell's call operator: `& 'path'` starts a command, like a separator does.
      sep();
      continue;
    }
    word += c;
    inWord = true;
  }
  flush();
  return out;
}

/** The command lines a shell runs from its own arguments (cmd /c, PowerShell -Command / -EncodedCommand, sh -c, wsl). */
function shellPayloads(kind, argv) {
  const lines = [];
  if (kind === "cmd") {
    const at = argv.findIndex((arg) => /^\/[ck]$/i.test(arg) || /^\/[a-z]*\/[ck]$/i.test(arg));
    if (at < 0) return lines;
    const raw = argv.slice(at + 1).join(" ").trim();
    lines.push(raw);
    // `/s /c "…"` (and the legacy rule for one quoted pair) strips the first and last quote of the line.
    if (raw.startsWith("\"")) {
      const last = raw.lastIndexOf("\"");
      lines.push(last > 0 ? raw.slice(1, last) + raw.slice(last + 1) : raw.slice(1));
    }
    return lines;
  }
  if (kind === "ps") {
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (/^-(c|co|com|comm|comma|comman|command)$/i.test(arg)) { lines.push(argv.slice(i + 1).join(" ")); return lines; }
      if (/^-(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/i.test(arg)) {
        try { lines.push(Buffer.from(String(argv[i + 1] ?? ""), "base64").toString("utf16le")); } catch { /* not base64 */ }
        return lines;
      }
      if (/^-(f|fi|fil|file)$/i.test(arg)) { i += 1; continue; }
      if (/^-/.test(arg)) continue;
      // A bare first argument: Windows PowerShell runs it as a command, pwsh as a script; read it both ways.
      lines.push(argv.slice(i).join(" "));
      return lines;
    }
    return lines;
  }
  if (kind === "sh") {
    const at = argv.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg) && arg !== "--");
    if (at >= 0 && argv[at + 1] != null) lines.push(String(argv[at + 1]));
    return lines;
  }
  if (kind === "wsl") {
    const at = argv.findIndex((arg) => arg === "--" || arg === "-e" || arg === "--exec");
    const rest = at >= 0 ? argv.slice(at + 1) : argv.filter((arg) => !arg.startsWith("-"));
    if (rest.length) lines.push(rest.join(" "));
    return lines;
  }
  return lines;
}

/** Every program a command line starts, `kind` being the shell that reads it. */
function programsOfLine(line, kind, out, depth) {
  const tokens = tokenize(String(line ?? ""), kind === "win" ? "cmd" : kind);
  let segment = [];
  const segments = [];
  for (const token of tokens) {
    if (token && token.sep) { if (segment.length) segments.push(segment); segment = []; } else segment.push(token);
  }
  if (segment.length) segments.push(segment);
  for (const words of segments) programsOfWords(words, kind, out, depth);
}

function programsOfWords(words, kind, out, depth) {
  let afterPrefix = false;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === "") continue;
    // Assignments before the program (sh `A=b claude`, PowerShell `$env:A=…`).
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || /^\$env:/i.test(word)) continue;
    const name = programName(word);
    if (PREFIXES.has(name)) {
      afterPrefix = true;
      // `iex "claude …"` / `Invoke-Expression '…'`: the next word is itself a line.
      if ((name === "iex" || name === "invoke-expression") && words[i + 1] != null && depth < MAX_DEPTH) {
        programsOfLine(words[i + 1], "ps", out, depth + 1);
      }
      continue;
    }
    // A prefix's options and numbers (`env -i`, `nice -n 5`, `timeout 90`, `start /b ""`, `Start-Process -FilePath`).
    const windowsSwitch = (kind === "cmd" || kind === "win") && /^\/[a-z?]{1,3}$/i.test(word);
    if (afterPrefix && (/^-/.test(word) || windowsSwitch || /^\d+(\.\d+)?[smhd]?$/i.test(word))) continue;
    out.programs.add(name);
    const kindOf = SHELL_KINDS[name];
    if (kindOf && depth < MAX_DEPTH) {
      for (const payload of shellPayloads(kindOf, words.slice(i + 1))) {
        out.lines.push(payload);
        programsOfLine(payload, kindOf, out, depth + 1);
      }
    }
    return;
  }
}

/** A Windows argv string (node-pty takes one) as words: double quotes group, as CommandLineToArgvW reads it. */
function splitWindowsArgs(text) {
  return tokenize(String(text), "cmd").filter((token) => typeof token === "string");
}

/**
 * Every program a launch would start: `file` itself, and, for a shell (or `options.shell`), what its command line
 * starts. `lines` are the shell lines read, for a guard that also looks for package names in them.
 */
function launchesOf(file, args, options) {
  const out = { programs: new Set(), lines: [] };
  const argv = Array.isArray(args) ? args.map(String) : typeof args === "string" ? splitWindowsArgs(args) : [];
  if (options && options.shell) {
    const line = [file, ...argv].join(" ");
    const shellName = typeof options.shell === "string" ? programName(options.shell) : process.platform === "win32" ? "cmd" : "sh";
    const kind = SHELL_KINDS[shellName] ?? (process.platform === "win32" ? "cmd" : "sh");
    out.lines.push(line);
    programsOfLine(line, kind, out, 0);
    return out;
  }
  programsOfWords([String(file), ...argv], "win", out, 0);
  return out;
}

/** Every program an `exec` line starts: Node runs it with `cmd.exe /d /s /c` on Windows and `/bin/sh -c` elsewhere. */
function launchesOfExecLine(line, options) {
  const shellName = options && typeof options.shell === "string" ? programName(options.shell) : process.platform === "win32" ? "cmd" : "sh";
  const kind = SHELL_KINDS[shellName] ?? (process.platform === "win32" ? "cmd" : "sh");
  const out = { programs: new Set(), lines: [String(line)] };
  programsOfLine(String(line), kind, out, 0);
  return out;
}

/**
 * The rig app's own network stack: Electron's `net` module and every renderer request go through a session, which
 * Node's fetch/http/net patches never see. One `webRequest.onBeforeRequest` on the default session (the window's,
 * and `net`'s) and on every session created later, cancelling any URL a guard names, before a byte leaves. A session
 * may have one such listener, so every guard adds its rule here instead of registering its own; a session that sets
 * its own listener later (the built-in browser's) replaces this one, and it browses only what a person opens.
 */
const urlRules = [];
let electronInstalled = false;
function blockElectronUrls(name, isBlocked, report) {
  urlRules.push({ name, isBlocked, report });
  if (electronInstalled || !process.versions.electron || process.type !== "browser") return;
  electronInstalled = true;
  // A preload runs before Electron puts its own module in place: `require("electron")` here is the npm package (a
  // path string). One turn later it is Electron's, and the app is not ready yet.
  setImmediate(() => {
    let electron;
    try {
      electron = require("electron");
    } catch {
      return;
    }
    if (!electron || typeof electron !== "object" || !electron.app) return;
    installElectronFilter(electron);
  });
}

function installElectronFilter(electron) {
  const install = (session) => {
    session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      let host = "";
      try { host = new URL(details.url).hostname; } catch { /* not a URL */ }
      const port = (() => { try { return Number(new URL(details.url).port || 0); } catch { return 0; } })();
      const rule = urlRules.find((candidate) => candidate.isBlocked(host, port, details.url));
      if (!rule) return callback({});
      rule.report(`electron.${details.resourceType || "request"}`, `${host} ${details.url}`);
      callback({ cancel: true });
    });
  };
  electron.app.on("session-created", (session) => install(session));
  void electron.app.whenReady().then(() => install(electron.session.defaultSession));
}

/**
 * A guard's report: each blocked attempt as one JSON line on stderr (`[tag] {…}`) and, when `logPath` is set, in that
 * file, so a run can prove nothing went out and see what tried. Never throws into the host.
 */
function createReporter(tag, logPath, detailMax = 200) {
  return function report(kind, detail) {
    const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, blocked: kind, detail: String(detail).slice(0, detailMax) });
    try { process.stderr.write(`[${tag}] ${line}\n`); } catch { /* closed */ }
    if (logPath) try { fs.appendFileSync(logPath, `${line}\n`); } catch { /* never break the host */ }
  };
}

/**
 * A path as the file system names it: symlinks and junctions resolved (for the part that exists), and, on Windows
 * and macOS, case folded, so `C:\Rig` and `c:\rig` are one place.
 */
function canonicalPath(target) {
  let existing = path.resolve(target);
  const missing = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try { real = fs.realpathSync.native(existing); } catch { /* keep the resolved path */ }
  const full = path.join(real, ...missing);
  return process.platform === "win32" || process.platform === "darwin" ? full.toLowerCase() : full;
}

/** One path is the other or inside it (both canonical). */
function pathsOverlap(a, b) {
  const inside = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return a === b || inside(a, b) || inside(b, a);
}

/**
 * Every real ADE home on this computer, by the names the product gives them (machineLayout.ts `adeHomeForChannel`,
 * syncHostSingleton.ts's old Beta channel): `~/.ade` (Stable, and Beta as an update track), `~/.ade-alpha`, the
 * removed Beta package's `~/.ade-beta`, and the caller's own `ADE_HOME` (read before any script scrubs `ADE_*`).
 */
function realAdeHomes(env = process.env) {
  const homes = [".ade", ".ade-alpha", ".ade-beta"].map((name) => [path.join(os.homedir(), name), `~/${name}`]);
  if (env.ADE_HOME && env.ADE_HOME.trim()) homes.push([path.resolve(env.ADE_HOME.trim()), `ADE_HOME (${env.ADE_HOME.trim()})`]);
  return homes;
}

function registeredProjectRoots(adeHome) {
  try {
    const registry = JSON.parse(fs.readFileSync(path.join(adeHome, "projects.json"), "utf8"));
    return (Array.isArray(registry?.projects) ? registry.projects : []).map((project) => project?.rootPath).filter((root) => typeof root === "string" && root);
  } catch {
    return [];
  }
}

/**
 * Throws unless `target` is a path a measurement script may delete and write: it must not be or contain the real home,
 * nor overlap (be, contain or lie inside) any real ADE home (`realAdeHomes`), any project registered in one of their
 * `projects.json`, or any of `extra` (`[path, label]`: the repo worktree, a copy's source). Checked before the first
 * removal, by canonical paths.
 */
function assertScratchPath(target, { label = "the scratch path", extra = [], env = process.env } = {}) {
  const scratch = canonicalPath(target);
  const home = canonicalPath(os.homedir());
  if (scratch === home || home.startsWith(scratch.endsWith(path.sep) ? scratch : scratch + path.sep)) {
    throw new Error(`${label} ${target} is or contains the real home; refusing to delete or write anything`);
  }
  const homes = realAdeHomes(env);
  const forbidden = [
    ...homes,
    ...homes.flatMap(([adeHome, name]) => registeredProjectRoots(adeHome).map((root) => [root, `the project ${root} registered in ${name}`])),
    ...extra,
  ];
  for (const [place, placeLabel] of forbidden) {
    if (pathsOverlap(scratch, canonicalPath(place))) throw new Error(`${label} ${target} overlaps ${placeLabel}; refusing to delete or write anything`);
  }
}

module.exports = {
  wrapFileCalls, wrapShellCalls, blockElectronUrls, launchesOf, launchesOfExecLine, programName, standInOptions,
  createReporter, canonicalPath, pathsOverlap, assertScratchPath,
};
