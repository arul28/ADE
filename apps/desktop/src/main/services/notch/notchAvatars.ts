import path from "node:path";

/** How the notch helper draws a provider's round avatar (`PeekAvatar` in its Protocol.swift). */
export type NotchAvatar = { path: string; background?: string; template?: boolean; scale?: number };

type Mark = { file: string; background?: string; template?: boolean; scale?: number };

/**
 * Every provider's avatar as `ToolLogo` draws it in the Work list: Lobe's
 * circle colour and mark size, or a mark that brings its own colours.
 */
const MARKS: Readonly<Record<string, Mark>> = {
  claude: { file: "claude.svg", background: "#D97757", template: true, scale: 0.75 },
  codex: { file: "codex-color.svg", background: "#FFFFFF", scale: 1 },
  cursor: { file: "cursor.svg", background: "#000000", template: true, scale: 0.6 },
  opencode: { file: "opencode.svg", background: "#000000", template: true, scale: 0.75 },
  grok: { file: "grok.svg", background: "#000000", template: true, scale: 0.75 },
  copilot: { file: "githubcopilot.svg", background: "#000000", template: true, scale: 0.75 },
  droid: { file: "droid.svg" },
  pi: { file: "pi.svg", background: "#000000", template: true, scale: 0.9 },
  devin: { file: "devin.svg", background: "#0A0A0A", scale: 0.9 },
  qwen: { file: "qwen-color.svg", background: "#000000", scale: 0.7 },
  kimi: { file: "kimi-color.svg", background: "#000000", scale: 0.6 },
  muse: { file: "meta-color.svg", background: "#000000", scale: 0.7 },
  antigravity: { file: "antigravity-color.svg", background: "#000000", scale: 0.7 },
};

/** The avatar of a session's provider (`claude-chat`, `cursor-cli`, …); null draws the helper's plain mark. */
export function notchAvatar(toolType: string | null, logosPath: string): NotchAvatar | null {
  const mark = toolType ? MARKS[toolType.replace(/-(chat|cli|orchestrated)$/, "")] : undefined;
  if (!mark) return null;
  const { file, ...look } = mark;
  return { path: path.join(logosPath, file), ...look };
}
