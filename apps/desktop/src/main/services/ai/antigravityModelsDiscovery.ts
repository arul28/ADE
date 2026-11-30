/**
 * Antigravity's model list, from `agy models` on DAEX's pinned copy.
 *
 * It replaces the ACP `session/new` probe, which left a saved conversation
 * behind on every run. `agy models` (1.5.20) opens none, sends no prompt and
 * takes about 1 s. It has no JSON flag: stdout is one model per line,
 * `<id>\t<name>`, and stderr says "Fetching available models...".
 *
 *   gemini-4-neon-high    Gemini 4 Neon (High)
 *   gemini-4-neon-low     Gemini 4 Neon (Low)
 *   claude-opus-5-5-high  Claude Opus 5.5 (High)
 *   gpt-oss-120b-medium   GPT-OSS 120B (Medium)
 *
 * Every id carries its effort, while a chat's `model` option lists one id per
 * model and the effort as `thought_level`. So the variants of one model fold
 * into its base id (`gemini-4-neon`, efforts low … xhigh), which is exactly
 * what `session/new` listed. A model with one variant keeps its full id and no
 * effort (`gpt-oss-120b-medium`, as `session/new` lists it).
 *
 * Claude and GPT-OSS take no effort even when listed with levels: over ACP
 * their `thought_level` is absent, and `agy --effort` on them makes agy drop
 * the model and run the account's default (verified 1.5.6 and 1.5.19).
 */

import os from "node:os";
import { ACP_EFFORT_LADDER } from "../chat/acpHost/acpDialects/shared";
import { antigravityNoopBrowser } from "../chat/acpHost/acpDialects/antigravity";
import { antigravityCredentialEnv, readAntigravitySettings } from "./antigravityAuth";
import { providerSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import { runReapedCommand } from "../shared/runReapedCommand";

const LIST_TIMEOUT_MS = 20_000;
const MAX_MODELS = 200;

export type AntigravityListedModel = { id: string; name: string; efforts: string[] };

const LEVELS: readonly string[] = ACP_EFFORT_LADDER.filter((level) => level !== "none");

function splitLevel(id: string): { base: string; level: string } | null {
  for (const level of LEVELS) {
    const suffix = `-${level}`;
    if (id.length > suffix.length && id.toLowerCase().endsWith(suffix)) {
      return { base: id.slice(0, -suffix.length), level };
    }
  }
  return null;
}

function nameWithoutLevel(name: string, level: string): string {
  const match = /\s*\(([^()]+)\)\s*$/.exec(name);
  return match && match[1]!.trim().toLowerCase() === level ? name.slice(0, match.index).trim() || name : name;
}

/** Models that take no effort over ACP whatever `agy models` lists (see the header). */
function takesNoEffort(baseId: string): boolean {
  return /^(claude-|gpt-oss-)/i.test(baseId);
}

/** Pure parse of `agy models` stdout. Lines that are not `<id>\t<name>` are skipped. */
export function parseAntigravityModelsList(stdout: string): AntigravityListedModel[] {
  const rows: Array<{ id: string; name: string }> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const id = line.slice(0, tab).trim();
    const name = line.slice(tab + 1).trim();
    if (!id || /\s/.test(id)) continue;
    rows.push({ id, name: name || id });
    if (rows.length >= MAX_MODELS) break;
  }
  // Group each id's variants under its base, in the order agy listed them.
  const groups = new Map<string, Array<{ id: string; name: string; level: string | null }>>();
  for (const row of rows) {
    const split = splitLevel(row.id);
    const key = split?.base ?? row.id;
    const list = groups.get(key) ?? [];
    list.push({ ...row, level: split?.level ?? null });
    groups.set(key, list);
  }
  const out: AntigravityListedModel[] = [];
  const seen = new Set<string>();
  for (const [base, variants] of groups) {
    const leveled = variants.filter((variant) => variant.level);
    if (leveled.length >= 2) {
      if (seen.has(base)) continue;
      seen.add(base);
      const first = leveled[0]!;
      const efforts = takesNoEffort(base)
        ? []
        : LEVELS.filter((level) => leveled.some((variant) => variant.level === level));
      out.push({ id: base, name: nameWithoutLevel(first.name, first.level!), efforts });
      // A plain id listed beside the variants is the same model.
      continue;
    }
    for (const variant of variants) {
      if (seen.has(variant.id)) continue;
      seen.add(variant.id);
      out.push({ id: variant.id, name: variant.name, efforts: [] });
    }
  }
  return out;
}

/**
 * Run `agy models` on the pinned binary with the recorded sign-in method's
 * credentials, as the quota read does. Throws when agy fails, so the caller's
 * failure backoff applies; an empty list is returned as is.
 */
export async function listAntigravityModels(args: {
  binaryPath: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<AntigravityListedModel[]> {
  const baseEnv = args.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...antigravityCredentialEnv(baseEnv, readAntigravitySettings(baseEnv).method),
    ...providerSelfUpdateEnv("antigravity"),
    // A signed-out agy must never open a browser from a background read.
    BROWSER: antigravityNoopBrowser(process.platform, baseEnv),
  };
  const result = await runReapedCommand(args.binaryPath, ["models"], {
    cwd: os.tmpdir(),
    env,
    timeoutMs: args.timeoutMs ?? LIST_TIMEOUT_MS,
    maxBuffer: 256 * 1024,
  });
  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.error?.message || "").trim().slice(0, 300);
    throw new Error(`agy models failed${result.timedOut ? " (timed out)" : ""}${detail ? `: ${detail}` : "."}`);
  }
  return parseAntigravityModelsList(result.stdout);
}
