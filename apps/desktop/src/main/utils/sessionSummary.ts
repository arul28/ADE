import { stripAnsiWithOptions } from "../../shared/ansiStrip";

type ParsedTestSummary = {
  status: "PASS" | "FAIL";
  testsTotal: number | null;
  durationText: string | null;
};

function clip(text: string, max = 140): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function findLikelyCommand(lines: string[]): string | null {
  // Typical prompts: "$ cmd", "❯ cmd", "# cmd"
  const promptRegex = /^(?:\$|❯|#|>)\s+(.+)$/;
  // npm/pnpm script header: "> pkg@1.0.0 test" (including scoped packages).
  const npmScriptHeaderRegex = /^>\s+(?:@[^/\s]+\/)?[^\s@]+@[^\s]+\s+([^\s]+)\s*$/;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    if (npmScriptHeaderRegex.test(line)) continue;
    const match = line.match(promptRegex);
    if (!match) continue;
    const cmd = match[1]?.trim() ?? "";
    if (!cmd) continue;
    if (cmd.toLowerCase() === "clear") continue;
    return clip(cmd, 160);
  }

  // npm/pnpm script header: "> pkg@1.0.0 test"
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    const match = line.match(npmScriptHeaderRegex);
    if (!match) continue;
    const script = match[1]?.trim() ?? "";
    if (!script) continue;
    return `npm run ${script}`;
  }

  return null;
}

function parseTestSummary(lines: string[]): ParsedTestSummary | null {
  // Jest: "Tests: 1 failed, 2 passed, 3 total"
  for (const line of lines) {
    if (!/^Tests:\s+/i.test(line)) continue;
    const passed = Number(line.match(/(\d+)\s+passed/i)?.[1] ?? NaN);
    const failed = Number(line.match(/(\d+)\s+failed/i)?.[1] ?? NaN);
    const total = Number(line.match(/(\d+)\s+total/i)?.[1] ?? NaN);
    const testsTotal = Number.isFinite(total) ? total : Number.isFinite(passed) ? passed : null;
    const status: ParsedTestSummary["status"] = Number.isFinite(failed) && failed > 0 ? "FAIL" : "PASS";
    return { status, testsTotal, durationText: null };
  }

  // Vitest: "Tests  2 passed (2)" / "Tests  1 failed (1)"
  let testsLine: string | null = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    if (!/\bTests?\b/i.test(line)) continue;
    if (!/\b(passed|failed)\b/i.test(line)) continue;
    testsLine = line;
    break;
  }
  if (testsLine) {
    const passed = Number(testsLine.match(/(\d+)\s+passed/i)?.[1] ?? NaN);
    const failed = Number(testsLine.match(/(\d+)\s+failed/i)?.[1] ?? NaN);
    const total = Number(testsLine.match(/\((\d+)\)\s*$/)?.[1] ?? NaN);
    const testsTotal = Number.isFinite(total) ? total : Number.isFinite(passed) ? passed : null;
    const status: ParsedTestSummary["status"] = Number.isFinite(failed) && failed > 0 ? "FAIL" : "PASS";

    let durationText: string | null = null;
    const durationLine = lines.find((l) => /^Duration\b/i.test(l)) ?? null;
    if (durationLine) {
      const match = durationLine.match(/(\d+(?:\.\d+)?)(ms|s)\b/i);
      if (match) durationText = `${match[1]}${match[2]}`;
    }

    return { status, testsTotal, durationText };
  }

  // pytest: "== 2 passed in 0.07s =="
  for (const line of lines) {
    const match = line.match(/\b(\d+)\s+passed\b.*\bin\s+(\d+(?:\.\d+)?)s\b/i);
    if (!match) continue;
    return { status: "PASS", testsTotal: Number(match[1]), durationText: `${match[2]}s` };
  }

  return null;
}

function findFailureHint(lines: string[]): string | null {
  const patterns = [
    /\bEACCES\b/i,
    /\bENOENT\b/i,
    /\bpermission denied\b/i,
    /\bTypeError:\b/i,
    /\bReferenceError:\b/i,
    /\bSyntaxError:\b/i,
    /\bTraceback\b/i,
    /\bfatal:\b/i,
    /^\s*error:\s+/i,
    /\bfailed\b/i
  ];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim() ?? "";
    if (!line) continue;
    if (patterns.some((re) => re.test(line))) return clip(line, 120);
  }
  return null;
}

/**
 * A vendor TUI's own footer or placeholder line, which a plain shell row
 * running that CLI must not take as its preview either (`terminalPreview.ts`):
 * Devin 3000.15's model-and-hint row, its empty-composer placeholder, its
 * terminal warning, and OpenCode 2.4's key hints.
 */
export function isAgentCliFooterLine(raw: string): boolean {
  const line = raw.trim();
  if (/\b(?:Use \/help to see all available slash commands|Press alt\+m to switch between available models|Alt\+Enter for multiline prompts)$/i.test(line)) return true;
  if (/^(?:[❭›>]\s*)?Ask Devin to build features, fix bugs, or work on your code$/u.test(line)) return true;
  if (/^(?:▲\s*)?Unsupported terminal$/u.test(line) || /^Windows Console Host \(conhost\) has limited support\b/i.test(line)) return true;
  if (/(?:^|\s)(?:tab|(?:ctrl|alt|shift)\+\S+)\s+agents\s+(?:ctrl|alt|shift)\+\S+\s+commands$/i.test(line)) return true;
  return false;
}

export function isTerminalChromeLine(raw: string): boolean {
  const line = raw.trim();
  if (!line) return true;
  if (/^[╭╮╯╰─━═│┃║┌┐└┘├┤┬┴┼┏┓┗┛┣┫╋╔╗╚╝╹╻╸╺▌▐▛▜▘▝▄▀█▒░\s]+$/u.test(line)) return true;
  // A rule with a title in it ("──── Plan ────", "╭─ Tools ─╮").
  if (/^(?:[╭┌┏╔├┣][─━═]+|[─━═]{2,})\s.{1,80}?\s(?:[─━═]+[╮┐┓╗┤┫]|[─━═]{2,})$/u.test(line)) return true;
  if (isAgentCliFooterLine(line)) return true;
  // OpenCode 2.4: the reply's footer ("Build · claude-sonnet-4 · 4.2s · 52.3
  // tok/s") and its busy hint ("esc interrupt", "esc again to interrupt").
  if (/\s·\s\d+(?:\.\d+)?\s*tok\/s\b/u.test(line)) return true;
  if (/^\S+\s·\s\S+\s·\s(?:\d+h\s?)?(?:\d+m\s?)?\d+(?:\.\d+)?m?s\b/u.test(line)) return true;
  if (/(?:^|\s)esc (?:again to )?interrupt$/i.test(line)) return true;
  // A context-use footer on its own ("37.8K (19%)", with a cost after it).
  if (/^\d+(?:\.\d+)?[KkMm]?\s*\(\d{1,3}%\)(?:\s+\S+)?$/u.test(line)) return true;
  if (/\bClaude Codev?\d/i.test(line) || /^Claude Code\b/i.test(line)) return true;
  if (/\b(?:for shortcuts|for agents|bypass permissions|auto mode on)\b/i.test(line)) return true;
  // Claude Code 2.x TUI chrome: the spinner line (a glyph, a verb, an
  // ellipsis: "✢ Gesticulating…"), the turn-time line ("✻ Sautéed for 12s"),
  // the footer's mode, goal and effort hints, and its tips.
  if (/^[✢✳✶✻✽✺*·]\s*\S+…/u.test(line)) return true;
  if (/^[✢✳✶✻✽✺*·]\s*\S+ for (?:\d+[hm] )*\d+s\b/u.test(line)) return true;
  if (/\besc to interrupt\b|\(shift\+tab\b|\/goal active\b|·\s*\/effort\b|\b(?:accept edits|plan mode) on\b/i.test(line)) return true;
  // Any CLI's busy line and exit hint ("Typing · 8s (esc twice to interrupt)",
  // "Press Ctrl+C again to exit"): a CLI child's stop report quoted both as
  // the child's words (live pass 19).
  if (/\besc(?: twice| again)? to (?:interrupt|cancel|stop)\b/i.test(line)) return true;
  if (/^(?:press\s+)?ctrl\s*\+\s*[cd]\s+(?:again\s+)?to\s+(?:exit|quit)\b/i.test(line)) return true;
  if (/^(?:⎿\s*)?Tip:/u.test(line)) return true;
  if (/^Resume this session with:/i.test(line)) return true;
  if (/^(?:claude\s+--resume|codex\s+resume|cursor-agent\s+--resume|droid\s+--resume|opencode\s+--(?:continue|session)|pi\s+--(?:continue|session))\b/i.test(line)) return true;
  if (/^\[?esc\]?\s+close\b/i.test(line)) return true;
  // Muse Code 1.4.7 TUI chrome: the composer rule, the busy spinner line, the
  // exit hint, and the startup banner.
  if (/^To continue this session, run muse resume\b/i.test(line) || /^muse\s+resume\b/i.test(line)) return true;
  if (/^─+\s*Voice input\b/u.test(line) || /^[◆◈◇]?\s*(?:Working|Thinking) \(\d+s · esc to interrupt\)/u.test(line)) return true;
  if (/^Muse Code \d+\.\d+/i.test(line)) return true;
  return false;
}

export function summarizeTerminalSession(args: {
  title: string;
  goal?: string | null;
  toolType?: string | null;
  exitCode: number | null;
  transcript?: string;
}): string {
  const title = (args.title ?? "").trim();
  const goal = (args.goal ?? "").trim();
  const intent = goal || title || "terminal session";

  const transcript = stripAnsiWithOptions(args.transcript ?? "", { preserveCarriageReturns: true });
  const lines = transcript
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !isTerminalChromeLine(line))
    .slice(-320);

  const cmd = findLikelyCommand(lines) ?? intent;
  const prefix = cmd.toLowerCase().startsWith("ran ") ? cmd : `Ran ${cmd}`;

  const test = parseTestSummary(lines);
  if (test) {
    const testsSuffix = test.testsTotal != null ? `, ${test.testsTotal} tests` : "";
    const durationSuffix = test.durationText ? `, ${test.durationText}` : "";
    return `${prefix} (${test.status}${testsSuffix}${durationSuffix})`;
  }

  if (args.exitCode == null) {
    // Exit code unknown; keep it short.
    return `${prefix} (ENDED)`;
  }
  if (args.exitCode === 0) {
    return `${prefix} (OK)`;
  }
  if (args.exitCode === 130 || args.exitCode === 143) {
    return `${prefix} (STOPPED, exit code ${args.exitCode})`;
  }

  const hint = findFailureHint(lines);
  return `${prefix} (FAIL, exit code ${args.exitCode}${hint ? `, ${hint}` : ""})`;
}
