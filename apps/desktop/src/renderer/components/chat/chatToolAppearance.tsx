import {
  ArrowSquareOut,
  ChatCircle,
  CheckCircle,
  Checks,
  Circle,
  ClipboardText,
  Cpu,
  FileCode,
  FolderOpen,
  Globe,
  Hourglass,
  ListBullets,
  ListChecks,
  MagnifyingGlass,
  Note,
  Notepad,
  PencilSimpleLine,
  Robot,
  Scissors,
  StopCircle,
  Strategy,
  Terminal,
  User,
  Warning,
  XCircle,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import type { ChatSurfaceChipTone } from "../../../shared/types";
import { describeToolIdentifier } from "./toolPresentation";
import { BRAND } from "../../../shared/brand";
import { BotsFrontFaceIcon } from "../bots/BotsCluster";

export type ToolMeta = {
  label: string;
  icon: Icon;
  badgeCls: string;
  category: "read" | "write" | "exec" | "web" | "plan" | "meta" | "codex";
  sourceTone?: ChatSurfaceChipTone;
  getTarget?: (args: Record<string, unknown>) => string | null;
};

/**
 * Cursor's typed `computerUse` call (SDK 1.0.38+, Cursor Cloud VMs only):
 * its own description when the model gave one, else the actions it ran.
 */
function describeCursorComputerUse(args: Record<string, unknown>): string | null {
  const description = typeof args.description === "string" ? args.description.trim() : "";
  if (description) return description;
  if (!Array.isArray(args.actions)) return null;
  const parts = args.actions.flatMap((entry) => {
    const action = entry && typeof entry === "object" ? entry as Record<string, unknown> : null;
    const type = typeof action?.type === "string" ? action.type : "";
    if (!type) return [];
    const at = action?.coordinate && typeof action.coordinate === "object"
      ? action.coordinate as Record<string, unknown>
      : null;
    const point = typeof at?.x === "number" && typeof at?.y === "number" ? ` (${at.x}, ${at.y})` : "";
    if (type === "type" && typeof action?.text === "string") return [`type "${action.text.slice(0, 40)}"`];
    if (type === "key" && typeof action?.key === "string") return [`key ${action.key}`];
    return [`${type}${point}`];
  });
  if (!parts.length) return null;
  return parts.length > 4 ? `${parts.slice(0, 4).join(" · ")} · +${parts.length - 4} more` : parts.join(" · ");
}

const TOOL_META: Record<string, ToolMeta> = {
  Read: { label: "Read", icon: FileCode, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.file_path ?? a.path ?? "") || null },
  Grep: { label: "Search", icon: MagnifyingGlass, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.pattern ?? a.path ?? "") || null },
  Glob: { label: "Find Files", icon: FolderOpen, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.pattern ?? "") || null },
  LS: { label: "List Files", icon: ListBullets, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.path ?? "") || null },
  Write: { label: "Write", icon: Note, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "write", sourceTone: "success", getTarget: a => String(a.file_path ?? "") || null },
  Edit: { label: "Edit", icon: PencilSimpleLine, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "write", sourceTone: "success", getTarget: a => String(a.file_path ?? "") || null },
  MultiEdit: { label: "Multi Edit", icon: Notepad, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "write", sourceTone: "success", getTarget: a => String(a.file_path ?? "") || null },
  NotebookEdit: { label: "Notebook", icon: Notepad, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "write", sourceTone: "success", getTarget: a => String(a.notebook_path ?? "") || null },
  Bash: { label: "Shell", icon: Terminal, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "exec", sourceTone: "warning", getTarget: a => String(a.command ?? "") || null },
  BashOutput: { label: "Output", icon: Terminal, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "exec", sourceTone: "warning" },
  KillBash: { label: "Kill", icon: StopCircle, badgeCls: "border-red-400/25 bg-red-500/12 text-red-200", category: "exec", sourceTone: "warning" },
  WebSearch: { label: "Search", icon: Globe, badgeCls: "border-indigo-400/25 bg-indigo-400/12 text-indigo-200", category: "web", sourceTone: "accent", getTarget: a => String(a.query ?? a.searchTerm ?? a.search_term ?? "") || null },
  WebFetch: { label: "Fetch", icon: Globe, badgeCls: "border-indigo-400/25 bg-indigo-400/12 text-indigo-200", category: "web", sourceTone: "accent", getTarget: a => String(a.url ?? "") || null },
  TodoWrite: { label: "Plan", icon: ClipboardText, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent" },
  TodoRead: { label: "Plan", icon: ClipboardText, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent" },
  // Scout tools (`bot` in code; copy says scout). The rows that know the asked
  // scout draw its face (`ScoutToolFace`); this is the mark everywhere else.
  listBots: { label: `List ${BRAND.BOTS_NOUN}`, icon: BotsFrontFaceIcon, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent" },
  askBot: { label: `Ask a ${BRAND.BOT_NOUN}`, icon: BotsFrontFaceIcon, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent" },
  createBot: { label: `New ${BRAND.BOT_NOUN}`, icon: BotsFrontFaceIcon, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent" },
  updateBot: { label: `Update ${BRAND.BOT_NOUN}`, icon: BotsFrontFaceIcon, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent" },
  Task: { label: "Task", icon: Cpu, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent" },
  TaskCreate: { label: "Create Task", icon: ListChecks, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent", getTarget: a => String(a.subject ?? a.description ?? "") || null },
  TaskGet: { label: "Get Task", icon: ListChecks, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.taskId ?? "") || null },
  TaskUpdate: { label: "Update Task", icon: ListChecks, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent", getTarget: a => String(a.subject ?? a.description ?? a.taskId ?? "") || null },
  TaskList: { label: "List Tasks", icon: ListChecks, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info" },
  REPL: { label: "REPL", icon: Terminal, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "exec", sourceTone: "warning", getTarget: a => String(a.description ?? "") || null },
  Workflow: { label: "Workflow", icon: Strategy, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent", getTarget: a => String(a.name ?? a.description ?? "") || null },
  CronCreate: { label: "Schedule", icon: ListChecks, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.cron ?? "") || null },
  CronDelete: { label: "Delete Schedule", icon: StopCircle, badgeCls: "border-red-400/25 bg-red-500/12 text-red-200", category: "meta", sourceTone: "warning", getTarget: a => String(a.id ?? "") || null },
  CronList: { label: "List Schedules", icon: ListBullets, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info" },
  ScheduleWakeup: { label: "Wake Later", icon: ListChecks, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.reason ?? a.prompt ?? "") || null },
  Monitor: { label: "Monitor", icon: Cpu, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "exec", sourceTone: "warning", getTarget: a => String(a.description ?? a.command ?? "") || null },
  Artifact: { label: "Artifact", icon: Note, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success", getTarget: a => String(a.file_path ?? "") || null },
  PushNotification: { label: "Notify", icon: ChatCircle, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.message ?? "") || null },
  RemoteTrigger: { label: "Remote Trigger", icon: Globe, badgeCls: "border-indigo-400/25 bg-indigo-400/12 text-indigo-200", category: "web", sourceTone: "accent", getTarget: a => String(a.action ?? a.trigger_id ?? "") || null },
  EnterWorktree: { label: "Enter Worktree", icon: FolderOpen, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent", getTarget: a => String(a.name ?? a.path ?? "") || null },
  ExitWorktree: { label: "Exit Worktree", icon: FolderOpen, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent" },
  ExitPlanMode: { label: "Plan Approval", icon: ListChecks, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent" },
  exitPlanMode: { label: "Plan Approval", icon: ListChecks, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent" },
  // Claude's goal tool: SetGoal since Claude Code 2.1.332, ProposeGoal before.
  SetGoal: { label: "Goal", icon: CheckCircle, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent", getTarget: a => String(a.condition ?? "") || null },
  ProposeGoal: { label: "Goal", icon: CheckCircle, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent", getTarget: a => String(a.condition ?? "") || null },
  exec_command: { label: "Shell", icon: Terminal, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "codex", sourceTone: "warning", getTarget: a => String(a.command ?? a.cmd ?? "") || null },
  apply_patch: { label: "Patch", icon: Scissors, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "codex", sourceTone: "success" },
  update_plan: { label: "Plan", icon: ListChecks, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "codex", sourceTone: "accent" },
  sleep: { label: "Sleep", icon: Hourglass, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "codex", sourceTone: "info", getTarget: a => String(a.duration ?? "") || null },
  computerUse: { label: "Computer Use", icon: Cpu, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: describeCursorComputerUse },
  computer_use: { label: "Computer Use", icon: Cpu, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "codex", sourceTone: "info", getTarget: a => {
    const status = String(a.status ?? "").trim();
    return status ? `· ${status}` : null;
  } },
  mcp_event: { label: "MCP", icon: Globe, badgeCls: "border-indigo-400/25 bg-indigo-400/12 text-indigo-200", category: "web", sourceTone: "accent", getTarget: a => [a.server, a.event].filter((value) => typeof value === "string" && value.trim()).join(" · ") || null },
  readFile: { label: "Read", icon: FileCode, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.path ?? a.file_path ?? "") || null },
  grep: { label: "Search", icon: MagnifyingGlass, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.pattern ?? "") || null },
  glob: { label: "Find Files", icon: FolderOpen, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.pattern ?? "") || null },
  listDir: { label: "List", icon: FolderOpen, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.path ?? "") || null },
  gitStatus: { label: "Git Status", icon: ClipboardText, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info" },
  gitDiff: { label: "Git Diff", icon: Scissors, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.path ?? a.ref ?? "") || null },
  gitLog: { label: "Git Log", icon: ClipboardText, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "read", sourceTone: "info", getTarget: a => String(a.ref ?? "") || null },
  editFile: { label: "Edit", icon: PencilSimpleLine, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "write", sourceTone: "success", getTarget: a => String(a.file_path ?? a.path ?? "") || null },
  writeFile: { label: "Write", icon: Note, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "write", sourceTone: "success", getTarget: a => String(a.file_path ?? a.path ?? "") || null },
  bash: { label: "Shell", icon: Terminal, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "exec", sourceTone: "warning", getTarget: a => String(a.command ?? "") || null },
  askUser: { label: "Ask User", icon: ChatCircle, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "meta", sourceTone: "accent", getTarget: a => String(a.question ?? "") || null },
  spawn_worker: { label: "Spawn", icon: Robot, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.name ?? a.workerId ?? "") || null },
  request_specialist: { label: "Specialist", icon: User, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.role ?? a.name ?? "") || null },
  delegate_to_subagent: { label: "Delegate", icon: User, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.name ?? a.parentWorkerId ?? "") || null },
  delegate_parallel: { label: "Delegate Batch", icon: User, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => `${Array.isArray(a.tasks) ? a.tasks.length : 0} task(s)` },
  get_worker_output: { label: "Worker Output", icon: FileCode, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent", getTarget: a => String(a.workerId ?? "") || null },
  revise_plan: { label: "Revise Plan", icon: ListChecks, badgeCls: "border-violet-400/25 bg-violet-400/12 text-violet-200", category: "plan", sourceTone: "accent" },
  retry_step: { label: "Retry", icon: ArrowSquareOut, badgeCls: "border-amber-400/25 bg-amber-400/12 text-amber-200", category: "meta", sourceTone: "warning", getTarget: a => String(a.workerId ?? "") || null },
  skip_step: { label: "Skip", icon: StopCircle, badgeCls: "border-red-400/25 bg-red-500/12 text-red-200", category: "meta", sourceTone: "warning", getTarget: a => String(a.workerId ?? "") || null },
  mark_step_complete: { label: "Mark Complete", icon: CheckCircle, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success", getTarget: a => String(a.workerId ?? "") || null },
  mark_step_failed: { label: "Mark Failed", icon: XCircle, badgeCls: "border-red-400/25 bg-red-500/12 text-red-200", category: "meta", sourceTone: "danger", getTarget: a => String(a.workerId ?? "") || null },
  message_worker: { label: "Message", icon: Note, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success", getTarget: a => String(a.workerId ?? a.to ?? "") || null },
  send_message: { label: "Message", icon: Note, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success", getTarget: a => String(a.to ?? a.workerId ?? "") || null },
  broadcast: { label: "Broadcast", icon: Note, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success" },
  report_status: { label: "Status", icon: Circle, badgeCls: "border-cyan-400/25 bg-cyan-400/12 text-cyan-200", category: "meta", sourceTone: "info", getTarget: a => String(a.workerId ?? "") || null },
  report_result: { label: "Result", icon: CheckCircle, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success", getTarget: a => String(a.workerId ?? "") || null },
  report_validation: { label: "Validation", icon: Checks, badgeCls: "border-emerald-400/25 bg-emerald-400/12 text-emerald-200", category: "meta", sourceTone: "success", getTarget: a => String(a.workerId ?? a.targetWorkerId ?? "") || null },
};

// Provider spellings of the same two web tools: Cursor `webSearch`/`webFetch`,
// OpenCode `websearch`/`webfetch`, Droid `FetchUrl`, snake_case variants.
// Without them these rows fell through to the warning glyph.
for (const alias of ["webSearch", "websearch", "web_search"]) TOOL_META[alias] = TOOL_META.WebSearch!;
for (const alias of ["webFetch", "webfetch", "web_fetch", "FetchUrl", "fetch_url"]) TOOL_META[alias] = TOOL_META.WebFetch!;
// OpenCode 2.0 names its built-in tools in lower case, and calls the shell
// tool `shell` and the child-agent tool `subagent`.
for (const [alias, canonical] of [
  ["read", "Read"],
  ["edit", "Edit"],
  ["write", "Write"],
  ["shell", "Bash"],
  ["subagent", "Task"],
  ["question", "askUser"],
] as const) TOOL_META[alias] ??= TOOL_META[canonical]!;
// OpenCode 2.4 tools with no entry above: Code Mode's `execute`, `patch`, the
// opt-in `todowrite`, `skill`, and the image and video generation tools.
for (const [alias, canonical, label] of [
  ["execute", "REPL", "Run Code"],
  ["patch", "Edit", "Patch"],
  ["todowrite", "TodoWrite", null],
  ["skill", "Task", "Skill"],
  ["generate_image", "Artifact", "Generate Image"],
  ["generate_video", "Artifact", "Generate Video"],
] as const) {
  const base = TOOL_META[canonical]!;
  TOOL_META[alias] ??= label ? { ...base, label } : base;
}
// Droid (Factory) tool names, as `droid exec --list-tools` 1.23 lists them.
// Each takes the look of the closest existing tool; a different label is set
// only where the existing one would describe the call wrongly.
for (const [alias, canonical, label] of [
  ["Execute", "Bash", null],
  ["Create", "Write", "Create"],
  ["ApplyPatch", "apply_patch", null],
  ["CreateTask", "TaskCreate", null],
  ["ReadTask", "TaskGet", "Read Task"],
  ["UpdateTask", "TaskUpdate", null],
  ["ListTasks", "TaskList", null],
  ["DeleteTask", "TaskUpdate", "Delete Task"],
  ["SpawnAgent", "Task", "Spawn Agent"],
  ["ListAgents", "Task", "List Agents"],
  ["InterruptAgent", "Task", "Interrupt Agent"],
  ["RenameAgent", "Task", "Rename Agent"],
  ["ArchiveAgent", "Task", "Archive Agent"],
  ["SendMessage", "send_message", null],
  ["Script", "Bash", "Script"],
  ["WaitForScript", "BashOutput", "Wait for Script"],
  ["loop_create", "CronCreate", null],
  ["loop_list", "CronList", null],
  ["loop_cancel", "CronDelete", null],
  ["loop_pause", "CronCreate", "Pause Schedule"],
  ["loop_resume", "CronCreate", "Resume Schedule"],
  ["ProposeMission", "revise_plan", "Propose Mission"],
  ["StartMissionRun", "revise_plan", "Start Mission"],
] as const) {
  const base = TOOL_META[canonical]!;
  TOOL_META[alias] ??= label ? { ...base, label } : base;
}

export function isCodeChangeTool(toolName: string): boolean {
  return getToolMeta(toolName).category === "write";
}

type DoneStatus = "completed" | "failed" | "interrupted";

function pastTense(status: DoneStatus): "complete" | "failed" | "interrupted" {
  switch (status) {
    case "failed":
      return "failed";
    case "interrupted":
      return "interrupted";
    case "completed":
      return "complete";
  }
}

export function describeToolVerb(
  toolName: string,
  status: "running" | "completed" | "failed" | "interrupted",
): string {
  const meta = getToolMeta(toolName);
  const isShell = meta.category === "exec" || meta.label === "Shell";
  const isRead = meta.category === "read"
    || meta.label === "Read"
    || meta.label === "List Files"
    || meta.label === "List"
    || meta.label === "Find Files";
  const isSearch = meta.label === "Search" || meta.label === "Find Files";
  const isWeb = meta.category === "web";
  const isPlan = meta.category === "plan";

  if (status === "running") {
    if (isShell) return "Running command…";
    if (isWeb) return "Fetching…";
    if (isSearch && !isRead) return "Searching…";
    if (isRead) return "Reading…";
    if (isPlan) return "Planning…";
    return "Running…";
  }

  const past = pastTense(status);
  if (isShell) return past === "complete" ? "Command run complete" : `Command ${past}`;
  if (isWeb) return past === "complete" ? "Fetch complete" : `Fetch ${past}`;
  if (isSearch && !isRead) return past === "complete" ? "Search complete" : `Search ${past}`;
  if (isRead) return past === "complete" ? "Read complete" : `Read ${past}`;
  if (isPlan) return past === "complete" ? "Plan updated" : `Plan ${past}`;
  if (past === "complete") return "Complete";
  return past.charAt(0).toUpperCase() + past.slice(1);
}

export function getToolMeta(toolName: string): ToolMeta {
  const direct = TOOL_META[toolName];
  if (direct) return direct;

  const candidateKeys = [
    toolName.split(".").at(-1) ?? "",
    toolName.split("__").at(-1) ?? "",
  ].filter(Boolean);
  for (const candidate of candidateKeys) {
    const candidateMeta = TOOL_META[candidate];
    if (candidateMeta) return candidateMeta;
  }

  return {
    label: describeToolIdentifier(toolName).label,
    icon: Warning,
    badgeCls: "border-[color:color-mix(in_srgb,var(--chat-accent)_24%,transparent)] bg-[color:color-mix(in_srgb,var(--chat-accent)_10%,transparent)] text-fg/78",
    category: "meta",
    sourceTone: "muted",
  };
}
