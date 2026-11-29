// Who a pid is: its start time and command line, so a script that recorded a pid can tell, later, whether that pid
// is still its own process or one the OS reused for something else. rig.mjs and measure-brain.mjs record it next to
// every pid they start and stop nothing whose identity no longer matches (or cannot be read).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * `{ start, command }` of a running pid, or null when it is not running or cannot be read.
 * - Windows: Win32_Process CreationDate (UTC, ISO) and CommandLine, through System32 PowerShell, hidden.
 * - Linux: /proc/<pid>/stat start time (clock ticks since boot) and /proc/<pid>/cmdline.
 * - macOS: `ps -o lstart= -o command=`.
 */
export function processIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === "win32") {
      const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $p.CreationDate.ToUniversalTime().ToString('o'); [string]$p.CommandLine }`;
      const out = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 20_000,
      });
      const [start, ...command] = out.split(/\r?\n/);
      if (!start?.trim()) return null;
      return { start: start.trim(), command: command.join(" ").trim() };
    }
    if (process.platform === "linux") {
      // "pid (comm) state ppid … starttime …": comm (field 2) may hold spaces and parentheses, so the fields are
      // counted from after its LAST ")". Field 3 (state) is then index 0, and field 22 (starttime, clock ticks
      // since boot) index 19.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      if (close < 0) return null;
      const fields = stat.slice(close + 2).trim().split(/\s+/);
      const state = fields[0];
      const start = fields[19];
      // A zombie has exited (only its exit status is left); an unreadable start is not one we can match.
      if (state === "Z" || state === "X" || !/^\d+$/.test(start ?? "")) return null;
      const command = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim();
      return { start, command };
    }
    // macOS (and other BSDs): two separate `ps` calls in the C locale, so neither field has to be cut out of the
    // other by width. `lstart` is "Sat Nov  8 12:05:12 2026" in that locale; any other shape is not one we can
    // match, and the process is left alone.
    const ps = (field) => execFileSync("/bin/ps", ["-o", `${field}=`, "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    }).trim();
    const start = ps("lstart").replace(/\s+/g, " ");
    if (!/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(start)) return null;
    return { start, command: ps("command") };
  } catch {
    return null;
  }
}

/** True only when `pid` runs and is the process `recorded` describes (same start, and same command when both have one). */
export function stillTheSameProcess(pid, recorded) {
  if (!recorded?.start) return false;
  const current = processIdentity(pid);
  if (!current) return false;
  if (current.start !== recorded.start) return false;
  return !recorded.command || !current.command || current.command === recorded.command;
}

/** A pid record as written: `{ pid, start, command }` (JSON), or a bare pid from before identities (no identity). */
export function readPidRecord(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return { pid: Number(parsed.pid), start: parsed.start ?? null, command: parsed.command ?? null };
    return { pid: Number(parsed), start: null, command: null };
  } catch {
    return { pid: Number(text), start: null, command: null };
  }
}

/** Writes `{ pid, start, command }` for a process just started. */
export function writePidRecord(file, pid) {
  const identity = processIdentity(pid);
  fs.writeFileSync(file, `${JSON.stringify({ pid, start: identity?.start ?? null, command: identity?.command ?? null })}\n`);
}
