import type { AgentChatEvent, GeneratedMediaKind } from "./types/chat";

/**
 * Generated media in a chat: the `generated_media` event and how DAEX finds
 * it in a tool's result. Shared by the brain (which emits the event) and the
 * renderer (which picks a viewer for each file).
 *
 * The card is driven by the event, never by the provider: a provider whose
 * protocol names its media (OpenCode's `generate_video` job, Codex's image
 * item) maps it in its own adapter; every other provider gets the tool-result
 * detector below (`PROVIDER_MEDIA` in `providerCapabilities.ts` says which).
 */

export type GeneratedMediaEvent = Extract<AgentChatEvent, { type: "generated_media" }>;

const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"] as const;
const VIDEO_EXTS = ["mp4", "mov", "webm", "m4v", "mkv", "ogv"] as const;
/** 3D model files. Which of them DAEX can draw is the viewer's call (`model3dFormat`). */
export const MODEL_3D_EXTS = ["glb", "gltf", "fbx", "usdz", "usd", "usda", "usdc"] as const;

const KIND_BY_EXT: ReadonlyMap<string, GeneratedMediaKind> = new Map<string, GeneratedMediaKind>([
  ...IMAGE_EXTS.map((ext) => [ext, "image"] as const),
  ...VIDEO_EXTS.map((ext) => [ext, "video"] as const),
  ...MODEL_3D_EXTS.map((ext) => [ext, "model"] as const),
]);

function extensionOf(path: string): string {
  const base = path.toLowerCase().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/** The media kind a file's extension names, or null for any other file. */
export function generatedMediaKindOfPath(path: string): GeneratedMediaKind | null {
  return KIND_BY_EXT.get(extensionOf(path)) ?? null;
}

/**
 * Tool names that MAKE media. Deliberately tight, like the image-only rule
 * OpenCode's adapter keeps: a false positive stamps "Video generated" on a
 * file the tool only read. Anything unrecognised stays an ordinary tool row.
 */
// `(?![a-z0-9])` rather than `\b`, so `generate_3d_model` and `generate_image_v2` match too.
const VIDEO_TOOL = /(?:generate|create|make|render)[_-]?(?:video|clip|animation)(?![a-z0-9])|video[_-]?(?:generate|generation|gen)(?![a-z0-9])|text[_-]?to[_-]?video|image[_-]?to[_-]?video/i;
const MODEL_TOOL = /(?:generate|create|make)[_-]?(?:3d|mesh|model[_-]?3d)(?![a-z0-9])|(?:3d|mesh)[_-]?(?:generate|generation|gen|asset)(?![a-z0-9])|(?:text|image)[_-]?to[_-]?(?:3d|mesh)(?![a-z0-9])/i;
const IMAGE_TOOL = /(?:generate|create|make|draw|render)[_-]?(?:image|picture|photo|art)(?![a-z0-9])|image[_-]?(?:generate|generation|gen)(?![a-z0-9])|text[_-]?to[_-]?image/i;

/** What a tool makes, from its name, or null for a tool that makes no media. */
export function mediaGenerationToolKind(tool: string | null | undefined): GeneratedMediaKind | null {
  if (typeof tool !== "string" || !tool) return null;
  if (MODEL_TOOL.test(tool)) return "model";
  if (VIDEO_TOOL.test(tool)) return "video";
  if (IMAGE_TOOL.test(tool)) return "image";
  return null;
}

const MEDIA_EXT_GROUP = [...KIND_BY_EXT.keys()].join("|");
// An absolute path (POSIX or a Windows drive) ending in a media file,
// stopped by white space, quotes, brackets or a list separator. A path with a
// space in it is cut short, and then names no file this card shows. The
// lookbehind keeps the tail of a relative path (`out/cat.png`) or a URL from
// reading as a path of its own.
const MEDIA_PATH = new RegExp(
  String.raw`(?<![A-Za-z0-9_.~\\/-])(?:[A-Za-z]:[\\/]|/)[^\s"'\x60<>|()\[\]{},;]*\.(?:${MEDIA_EXT_GROUP})(?![A-Za-z0-9])`,
  "gi",
);
const MAX_SCANNED_CHARS = 64_000;
const MAX_PATHS = 8;

/** Absolute media file paths named anywhere in a tool's result, in order, without repeats. */
export function mediaPathsInValue(value: unknown): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  let budget = MAX_SCANNED_CHARS;
  const visit = (node: unknown, depth: number): void => {
    if (budget <= 0 || found.length >= MAX_PATHS || depth > 6 || node == null) return;
    if (typeof node === "string") {
      const text = node.length > budget ? node.slice(0, budget) : node;
      budget -= text.length;
      // A `data:` URI is bytes, not a path; its base64 can spell one by chance.
      if (/^data:/i.test(text)) return;
      for (const match of text.matchAll(MEDIA_PATH)) {
        // `/x.png` inside a URL is the URL's path, not a file on the machine.
        const before = text.slice(Math.max(0, (match.index ?? 0) - 3), match.index ?? 0);
        if (/:\/$|\/\/$/.test(before) || /^\/\//.test(match[0])) continue;
        const path = match[0].replace(/[.:]+$/, "");
        if (seen.has(path)) continue;
        seen.add(path);
        found.push(path);
        if (found.length >= MAX_PATHS) return;
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry, depth + 1);
      return;
    }
    if (typeof node === "object") {
      for (const entry of Object.values(node as Record<string, unknown>)) visit(entry, depth + 1);
    }
  };
  visit(value, 0);
  return found;
}

function promptOf(args: unknown): string | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const record = args as Record<string, unknown>;
  for (const key of ["prompt", "description", "text", "query"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 2_000);
  }
  return null;
}

/**
 * Order a result's files for the card: the media the tool makes first, then
 * the rest of that kind, with the first image kept as the poster of a video or
 * model (a 3D tool's preview render).
 */
export function arrangeGeneratedMediaPaths(
  kind: GeneratedMediaKind,
  paths: readonly string[],
): { paths: string[]; posterPath: string | null } {
  const main = paths.filter((path) => generatedMediaKindOfPath(path) === kind);
  const poster = kind === "image" ? null : paths.find((path) => generatedMediaKindOfPath(path) === "image") ?? null;
  return { paths: main, posterPath: poster };
}

/**
 * The media card for a finished tool call that made media, or null.
 *
 * Only a media-making tool ({@link mediaGenerationToolKind}) counts, and only
 * when its result names a file of that kind, or when it failed (the card then
 * says so). The id is derived from the tool call's, so a second pass over the
 * same result updates the one card.
 */
export function generatedMediaFromToolResult(args: {
  tool: string;
  toolArgs?: unknown;
  result: unknown;
  structured?: unknown;
  itemId: string;
  turnId?: string;
  status?: "running" | "completed" | "failed" | "interrupted";
}): GeneratedMediaEvent | null {
  const kind = mediaGenerationToolKind(args.tool);
  if (!kind) return null;
  if (args.status === "running" || args.status === "interrupted") return null;
  const failed = args.status === "failed";
  const { paths, posterPath } = arrangeGeneratedMediaPaths(kind, mediaPathsInValue([args.structured, args.result]));
  if (!paths.length && !failed) return null;
  const errorText = failed && typeof args.result === "string" ? args.result.trim().slice(0, 600) : null;
  return {
    type: "generated_media",
    itemId: generatedMediaItemId(args.itemId),
    ...(args.turnId ? { turnId: args.turnId } : {}),
    mediaKind: kind,
    status: failed ? "failed" : "completed",
    prompt: promptOf(args.toolArgs),
    paths,
    posterPath,
    tool: args.tool,
    ...(errorText ? { error: errorText } : {}),
  };
}

/** The card id for media a tool call made. */
export function generatedMediaItemId(toolItemId: string): string {
  return `media:${toolItemId}`;
}

/** A card's title word for each kind. */
export function generatedMediaNoun(kind: GeneratedMediaKind): string {
  return kind === "model" ? "3D model" : kind;
}
