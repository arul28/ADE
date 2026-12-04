import fs from "node:fs";
import type { WorkPathResult, WorkPathRunView } from "../../../desktop/src/shared/workPaths";

export const PATHS_HELP = `Usage:
  daex paths list
  daex paths start <path> [--bind <path>=<run> ...]
  daex paths status [<run>]
  daex paths report <run> <step> <check> (--passed | --failed) [--note <text>]
  daex paths not-applicable <run> <step> <check> --reason <text>
  daex paths document set <run> scope|design --file <file>
  daex paths recheck <run> <step> [<check>]
  daex paths cancel <run>

  All commands take --session <id> (defaults to $DAEX_CHAT_SESSION_ID),
  --machine <name>, and --text or --json. JSON is the default.
  Script checks run in the lane worktree. DAEX_PATH_DIR points to the
  Path folder, e.g. sh "$DAEX_PATH_DIR/scripts/smoke.sh". Scripts use the files
  in that folder at recheck time. Marketplace Paths use a fixed installed
  version. Project Paths use the working tree. Windows uses Git Bash.
  Use the desktop to approve, send back, or waive a check.`;

type Scalar = string | boolean;
type PathCommand = { action: string; args: Record<string, Scalar | Record<string, string>> };

export function parsePathsCommand(argv: string[], defaultSession: string | undefined): PathCommand | null {
  const [verb, ...rest] = argv;
  if (!verb) return null;
  const flags = new Map<string, string[]>();
  const positional: string[] = [];
  const takesValue = new Set(["--session", "--session-id", "--bind", "--note", "--reason", "--file"]);
  for (let i = 0; i < rest.length; i++) {
    const item = rest[i]!;
    if (!item.startsWith("--")) {
      positional.push(item);
      continue;
    }
    const separator = item.indexOf("=");
    const name = separator > 0 ? item.slice(0, separator) : item;
    if (takesValue.has(name)) {
      const value = separator > 0 ? item.slice(separator + 1) : rest[++i];
      if (!value || (separator < 0 && value.startsWith("--"))) throw new Error(`${name} needs a value.`);
      flags.set(name, [...(flags.get(name) ?? []), value]);
    } else if ((name === "--passed" || name === "--failed") && separator < 0) {
      flags.set(name, ["true"]);
    } else {
      throw new Error(`Unknown Paths flag "${name}".`);
    }
  }
  function flag(name: string, required = false): string | undefined {
    const values = flags.get(name) ?? [];
    flags.delete(name);
    if (required && !values.length) throw new Error(`${name} is required.`);
    if (values.length > 1) throw new Error(`Use ${name} only once.`);
    return values[0];
  }
  function positions(min: number, max = min) {
    if (positional.length < min || positional.length > max) throw new Error(`Wrong arguments for daex paths ${verb}. See daex help paths.`);
  }
  const session = flag("--session");
  const sessionId = flag("--session-id");
  if (session && sessionId) throw new Error("Pass only one session id.");
  const chatSessionId = session ?? sessionId ?? defaultSession;
  const scope: PathCommand["args"] = chatSessionId ? { chatSessionId } : {};
  let command: PathCommand;
  switch (verb) {
    case "list":
      positions(0);
      command = { action: "definitions", args: scope };
      break;
    case "status":
      positions(0, 1);
      command = { action: "runs", args: { ...scope, ...(positional[0] ? { runId: positional[0] } : {}) } };
      break;
    case "start": {
      positions(1);
      if (!chatSessionId) throw new Error("Pass --session <id> to start a Path from outside its chat.");
      const bindings = Object.fromEntries((flags.get("--bind") ?? []).map((binding) => {
        const pair = binding.split("=");
        if (pair.length !== 2 || !pair[0] || !pair[1]) throw new Error("Use --bind <path>=<run>.");
        return [pair[0], pair[1]];
      }));
      flags.delete("--bind");
      command = { action: "start", args: { chatSessionId, pathId: positional[0]!, bindings } };
      break;
    }
    case "report": {
      positions(3);
      const passed = flag("--passed");
      const failed = flag("--failed");
      const note = flag("--note");
      if (Boolean(passed) === Boolean(failed)) throw new Error("Choose one of --passed or --failed.");
      const [runId, stepId, checkId] = positional as [string, string, string];
      command = { action: "report", args: { ...scope, runId, stepId, checkId, outcome: passed ? "passed" : "failed", ...(note ? { note } : {}) } };
      break;
    }
    case "not-applicable": {
      positions(3);
      const [runId, stepId, checkId] = positional as [string, string, string];
      command = { action: "notApplicable", args: { ...scope, runId, stepId, checkId, reason: flag("--reason", true)! } };
      break;
    }
    case "document": {
      positions(3);
      const [operation, runId, name] = positional as [string, string, string];
      if (operation !== "set" || (name !== "scope" && name !== "design")) throw new Error("Use document set <run> scope|design --file <file>.");
      const file = flag("--file", true)!;
      if (fs.statSync(file).size > 1_048_576) throw new Error("A Path document can be at most 1 MiB.");
      command = { action: "setDocument", args: { ...scope, runId, name, text: fs.readFileSync(file, "utf8") } };
      break;
    }
    case "recheck": {
      positions(2, 3);
      const [runId, stepId, checkId] = positional as [string, string, string?];
      command = { action: "recheck", args: { ...scope, runId, stepId, ...(checkId ? { checkId } : {}) } };
      break;
    }
    case "cancel":
      positions(1);
      command = { action: "cancel", args: { ...scope, runId: positional[0]! } };
      break;
    default:
      throw new Error(`Unknown Paths command "${verb}". See daex help paths.`);
  }
  if (flags.size) throw new Error(`daex paths ${verb} does not take ${[...flags.keys()].join(", ")}.`);
  return command;
}

function formatRun(run: WorkPathRunView): string {
  const lines = [`${run.pathName} · ${run.status} · ${run.doneCount} of ${run.steps.length} · ${run.id}`];
  for (const step of run.steps) {
    lines.push(`  ${step.id}  ${step.status}  ${step.title}${step.reason ? ` (${step.reason})` : ""}`);
    if (step.messageError) lines.push(`    ${step.messageError}`);
    for (const check of step.checks) {
      lines.push(`    ${check.id}  ${check.status}${check.blockedReason ? ` (${check.blockedReason})` : ""}`);
    }
  }
  return lines.join("\n");
}

export function formatPathsResult(value: unknown): string {
  const result = value as WorkPathResult;
  if (result.action === "definitions") {
    return result.definitions.map(({ id, name, source, invalid }) =>
      `${id}  ${name}  [${source}]${invalid ? `  Could not load: ${invalid}` : ""}`).join("\n") || "No Paths found.";
  }
  if (result.action === "runs") return result.runs.map(formatRun).join("\n\n") || "No Path runs found.";
  return formatRun(result.run);
}
