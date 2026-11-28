// Preload for every measurement brain and rig app: no process it runs can start an agent turn or reach a model.
//   node --require scripts/perf/net/no-agents.cjs ...   (measure-brain.mjs and rig.mjs add it themselves)
// A rig brain on a copy of a real project once resumed that project's 26 interrupted chats (17 Claude, 5 Codex,
// 4 OpenCode): the provider programs started under the rig's home and OpenCode reached a model server on this PC.
// The brains also start with "continue after restart" off and automations off, and their copies are stripped of
// queued work (brain-rpc.mts quietCopiedProject); this is the last line, in this process and in every Node process
// it starts (NODE_OPTIONS):
//   - a launch of any provider's program (the 13 providers' CLIs: claude, codex, cursor-agent/agent, droid,
//     opencode, pi, muse, qwen, kimi, grok, copilot, devin, agy), directly, through a shell line (`bash -c`,
//     `powershell -Command`, `-EncodedCommand`, `cmd /c`, a `.cmd` shim), through node-pty (terminal CLIs), or a
//     Node child that is a provider SDK (ADE's copilot/cursor/droid/pi SDK workers, Claude Code, Codex, OpenCode
//     packages) runs a stand-in instead that prints "[no-agents] blocked …" on stderr and exits 1;
//   - fetch, http(s).request/get and net/tls connections to model APIs (Anthropic, OpenAI, Cursor, Factory, xAI,
//     Moonshot/Kimi, DashScope, Devin, Gemini, OpenRouter, DeepSeek, Mistral, Groq, Together, Fireworks) and to the
//     local model servers' loopback ports (Ollama 11434, LM Studio 1234, Jan 1337, GPT4All 4891, llama.cpp 8080,
//     and 5000/8000) fail before a byte leaves.
// Each blocked attempt is one JSON line on stderr and in $ADE_PERF_NO_AGENTS_LOG (if set): a run proves nothing
// started by showing that file empty (or only `blocked` lines) and no provider process. Rig processes only.
"use strict";
const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const Module = require("node:module");
const net = require("node:net");
const path = require("node:path");
const tls = require("node:tls");
const util = require("node:util");

const logFile = process.env.ADE_PERF_NO_AGENTS_LOG || "";
const standIn = path.join(__dirname, "no-agents-stand-in.cjs");

function report(kind, detail) {
  const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, blocked: kind, detail: String(detail).slice(0, 240) });
  try { process.stderr.write(`[no-agents] ${line}\n`); } catch { /* closed */ }
  if (logFile) try { fs.appendFileSync(logFile, `${line}\n`); } catch { /* never break the host */ }
}

const self = __filename;
const requireFlag = `--require ${JSON.stringify(self)}`;
if (!String(process.env.NODE_OPTIONS || "").includes(self)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : ""}${requireFlag}`;
}

// `LAUNCH_PROFILE_TOOL_TYPE` / `defaultTrackedCliStartupCommand` (apps/desktop/src/shared/cliLaunch.ts): every
// provider's program name. Cursor's CLI answers to both names; Antigravity's is `agy`.
const PROVIDER_PROGRAMS = new Set([
  "claude", "codex", "cursor-agent", "agent", "droid", "opencode", "pi", "muse", "qwen", "kimi", "grok", "copilot",
  "devin", "agy", "antigravity",
]);
// Node children that are a provider: ADE's SDK workers (apps/ade-cli/dist/*SdkWorker.cjs) and the providers' npm packages.
const PROVIDER_NODE_ENTRY = /(copilot|cursor|droid|pi)SdkWorker\.c?js|@anthropic-ai[\\/](claude-code|claude-agent-sdk)|claude-code[\\/]cli\.js|@openai[\\/]codex|opencode-ai|@github[\\/]copilot|@qwen-code|@google[\\/]gemini-cli/i;
const SHELLS = new Set(["cmd", "powershell", "pwsh", "bash", "sh", "zsh", "fish", "dash", "wsl", "busybox"]);
const NODE_HOSTS = new Set(["node", "electron", "bun", "deno"]);
const PREFIXES = new Set(["exec", "env", "command", "call", "start", "nohup", "&", "npx", "pnpm", "bunx", "time", "sudo"]);

function programName(token) {
  const bare = String(token ?? "").trim().replace(/^["'`]+|["'`]+$/g, "");
  return bare.split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1|sh|js|mjs|cjs)$/i, "");
}

/** The program each command of a shell line starts: after `;`, `&&`, `||`, `|`, a newline, and prefixes. */
function shellLineProvider(line) {
  let text = String(line ?? "");
  const encoded = /-e(nc(odedcommand)?)?\s+([A-Za-z0-9+/=]{8,})/i.exec(text);
  if (encoded) {
    try { text += `\n${Buffer.from(encoded[3], "base64").toString("utf16le")}`; } catch { /* not base64 */ }
  }
  if (PROVIDER_NODE_ENTRY.test(text)) return text.match(PROVIDER_NODE_ENTRY)[0];
  for (const segment of text.split(/\r?\n|;|&&|\|\||\|/)) {
    const tokens = segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    for (const token of tokens.slice(0, 6)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) || /^\$env:/i.test(token)) continue;
      const name = programName(token);
      if (PREFIXES.has(name) || /^[-/]/.test(token)) continue;
      if (PROVIDER_PROGRAMS.has(name)) return name;
      break;
    }
  }
  return null;
}

/** What provider a launch would start, or null. `args` as passed (array, or a Windows command-line string). */
function providerLaunch(file, args) {
  const list = Array.isArray(args) ? args.map(String) : typeof args === "string" ? [args] : [];
  const name = programName(file);
  if (PROVIDER_PROGRAMS.has(name)) return name;
  if (NODE_HOSTS.has(name) || String(file) === process.execPath) {
    const entry = list.find((arg) => PROVIDER_NODE_ENTRY.test(arg));
    if (entry) return entry;
  }
  if (SHELLS.has(name)) return shellLineProvider(list.join(" "));
  return null;
}

function standInLaunch(what) {
  report("launch", what);
  return [process.execPath, [standIn, String(what).slice(0, 160)]];
}
function standInOptions(options) {
  const base = options && typeof options === "object" ? options : {};
  return { ...base, shell: false, env: { ...(base.env ?? process.env), ELECTRON_RUN_AS_NODE: "1" } };
}

// spawn / execFile / spawnSync / execFileSync: (file, [args], [options], [callback]).
function wrapFileCall(original, label) {
  return function wrapped(file, ...rest) {
    const hasArgs = Array.isArray(rest[0]);
    const options = hasArgs ? rest[1] : rest[0];
    const viaShell = options && typeof options === "object" && options.shell;
    const what = viaShell ? shellLineProvider([file, ...(hasArgs ? rest[0] : [])].join(" ")) : providerLaunch(file, hasArgs ? rest[0] : []);
    if (!what) return original.call(this, file, ...rest);
    const [cmd, args] = standInLaunch(`${label} ${what}: ${file} ${hasArgs ? rest[0].join(" ") : ""}`);
    const tail = hasArgs ? rest.slice(1) : rest;
    const opts = tail[0] && typeof tail[0] === "object" ? standInOptions(tail[0]) : standInOptions(undefined);
    const after = tail[0] && typeof tail[0] === "object" ? tail.slice(1) : tail;
    return original.call(this, cmd, args, opts, ...after);
  };
}
const originalExecFile = childProcess.execFile;
const wrappedExecFile = wrapFileCall(originalExecFile, "execFile");
wrappedExecFile[util.promisify.custom] = (file, ...rest) => new Promise((resolve, reject) => {
  wrappedExecFile(file, ...rest, (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr })));
});
childProcess.execFile = wrappedExecFile;
childProcess.execFileSync = wrapFileCall(childProcess.execFileSync, "execFileSync");
childProcess.spawn = wrapFileCall(childProcess.spawn, "spawn");
childProcess.spawnSync = wrapFileCall(childProcess.spawnSync, "spawnSync");
// fork(modulePath, [args], [options]): a Node child running a provider SDK.
const originalFork = childProcess.fork;
childProcess.fork = function fork(modulePath, ...rest) {
  if (!PROVIDER_NODE_ENTRY.test(String(modulePath))) return originalFork.call(this, modulePath, ...rest);
  report("fork", modulePath);
  return originalFork.call(this, standIn, [`fork ${modulePath}`]);
};
// exec / execSync: a whole shell line.
for (const name of ["exec", "execSync"]) {
  const original = childProcess[name];
  childProcess[name] = function wrapped(command, ...rest) {
    const what = shellLineProvider(command);
    if (!what) return original.call(this, command, ...rest);
    report(name, `${what}: ${command}`);
    const options = rest[0] && typeof rest[0] === "object" ? standInOptions(rest[0]) : standInOptions(undefined);
    const after = rest[0] && typeof rest[0] === "object" ? rest.slice(1) : rest;
    return original.call(this, `"${process.execPath}" "${standIn}" "${name} ${what}"`, options, ...after);
  };
}

// node-pty (terminal CLIs, provider sign-ins): spawn(file, args, options).
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  const loaded = originalLoad.call(this, request, parent, isMain);
  if (/node-pty/.test(String(request)) && loaded && typeof loaded.spawn === "function" && !loaded.__noAgents) {
    const originalSpawn = loaded.spawn;
    const spawn = function spawn(file, args, options) {
      const what = providerLaunch(file, args);
      if (!what) return originalSpawn.call(this, file, args, options);
      const [cmd, standInArgs] = standInLaunch(`pty ${what}: ${file} ${Array.isArray(args) ? args.join(" ") : args ?? ""}`);
      return originalSpawn.call(this, cmd, standInArgs, standInOptions(options));
    };
    try {
      Object.defineProperty(loaded, "spawn", { value: spawn, configurable: true, writable: true });
      Object.defineProperty(loaded, "__noAgents", { value: true });
    } catch { /* a frozen module: the child_process wraps still hold for its helpers */ }
  }
  return loaded;
};

// Model APIs, and the local model servers on loopback.
const MODEL_HOST = /(^|\.)(anthropic\.com|claude\.ai|openai\.com|chatgpt\.com|oaiusercontent\.com|cursor\.sh|cursor\.com|factory\.ai|x\.ai|moonshot\.ai|moonshot\.cn|kimi\.ai|kimi\.com|aliyuncs\.com|devin\.ai|cognition\.ai|generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|openrouter\.ai|deepseek\.com|mistral\.ai|groq\.com|together\.xyz|fireworks\.ai)$/i;
const LOCAL_MODEL_PORTS = new Set([11434, 1234, 1337, 4891, 8080, 5000, 8000]);
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\]|0\.0\.0\.0)$/i;
function modelTarget(host, port) {
  const h = String(host ?? "").replace(/^\[|\]$/g, "");
  if (MODEL_HOST.test(h)) return h;
  if (LOOPBACK.test(h) && LOCAL_MODEL_PORTS.has(Number(port))) return `${h}:${port}`;
  return null;
}
function urlTarget(input) {
  try {
    const url = typeof input === "string" || input instanceof URL ? new URL(String(input)) : input?.url ? new URL(input.url) : null;
    if (url) return modelTarget(url.hostname, url.port || (url.protocol === "https:" ? 443 : 80));
  } catch { /* not a URL */ }
  if (input && typeof input === "object") return modelTarget(input.hostname || input.host, input.port);
  return null;
}

if (typeof globalThis.fetch === "function") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function fetch(input, init) {
    const target = urlTarget(input);
    if (target) {
      report("fetch", target);
      return Promise.reject(new TypeError(`fetch to ${target} blocked by no-agents.cjs`));
    }
    return originalFetch.call(this, input, init);
  };
}
for (const [label, mod] of [["http", http], ["https", https]]) {
  for (const method of ["request", "get"]) {
    const original = mod[method];
    mod[method] = function wrapped(...args) {
      const target = urlTarget(args[0]) || (args[1] && typeof args[1] === "object" ? urlTarget(args[1]) : null);
      if (target) {
        report(`${label}.${method}`, target);
        throw new Error(`${label}.${method} to ${target} blocked by no-agents.cjs`);
      }
      return original.apply(this, args);
    };
  }
}
for (const [label, mod] of [["net", net], ["tls", tls]]) {
  const original = mod.connect;
  const wrapped = function connect(...args) {
    const first = args[0];
    const target = first && typeof first === "object"
      ? modelTarget(first.host || first.servername || "localhost", first.port)
      : modelTarget(typeof args[1] === "string" ? args[1] : "localhost", first);
    if (target) {
      report(`${label}.connect`, target);
      throw new Error(`${label}.connect to ${target} blocked by no-agents.cjs`);
    }
    return original.apply(this, args);
  };
  mod.connect = wrapped;
  if (label === "net") mod.createConnection = wrapped;
}

if (process.env.ADE_PERF_NO_AGENTS_VERBOSE === "1") report("loaded", path.basename(process.argv[1] || process.execPath));
module.exports = { providerLaunch, shellLineProvider, modelTarget };
