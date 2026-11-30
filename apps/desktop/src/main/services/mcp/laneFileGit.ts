import fs from "node:fs";
import path from "node:path";

import { runGit } from "../git/git";

/**
 * Git checks for a config file DAEX adds to a lane folder for an agent CLI
 * (Antigravity's `.agents/mcp_config.json`, Kimi's, Grok's and Devin's MCP
 * files): a committed file is the repository's and is left alone, and a file
 * DAEX creates goes in the checkout's local exclude list so it never shows in
 * Git. `relativePath` uses forward slashes, from the lane folder.
 */

/** True when Git tracks `relativePath` in `folder`'s checkout. */
export async function laneFileTrackedByGit(folder: string, relativePath: string): Promise<boolean> {
  const result = await runGit(["ls-files", "--", relativePath], { cwd: folder, timeoutMs: 10_000 });
  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

async function excludeFilePath(folder: string): Promise<string | null> {
  const result = await runGit(["rev-parse", "--git-path", "info/exclude"], { cwd: folder, timeoutMs: 10_000 });
  const relative = result.exitCode === 0 ? result.stdout.trim() : "";
  return relative ? path.resolve(folder, relative) : null;
}

/**
 * Takes `/<relativePath>` back out of the exclude list `folder`'s repository
 * shares with all its worktrees (`excludeLaneFileFromGit` added it). Every
 * other line stays as it was.
 */
export async function removeLaneFileExclude(folder: string, relativePath: string): Promise<void> {
  const rule = `/${relativePath}`;
  const excludePath = await excludeFilePath(folder);
  if (!excludePath || !fs.existsSync(excludePath)) return;
  const raw = fs.readFileSync(excludePath, "utf8");
  const lines = raw.split(/(?<=\n)/);
  const kept = lines.filter((line) => line.trim() !== rule);
  if (kept.length === lines.length) return;
  fs.writeFileSync(excludePath, kept.join(""), "utf8");
}

/** Adds `/<relativePath>` to the checkout's `.git/info/exclude` (a linked worktree shares its repo's). */
export async function excludeLaneFileFromGit(folder: string, relativePath: string): Promise<void> {
  const rule = `/${relativePath}`;
  const excludePath = await excludeFilePath(folder);
  if (!excludePath) return;
  const raw = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (raw.split(/\r?\n/).some((line) => line.trim() === rule)) return;
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  const separator = raw.length > 0 && !raw.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(excludePath, `${raw}${separator}${rule}\n`, "utf8");
}
