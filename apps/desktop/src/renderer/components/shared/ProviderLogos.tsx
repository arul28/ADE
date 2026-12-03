import React from "react";
import {
  Anthropic,
  Claude,
  Codex,
  Cursor,
  Gemini,
  GithubCopilot,
  Google,
  Grok,
  Groq,
  Kimi,
  LmStudio,
  Ollama,
  OpenAI,
  OpenCode,
  OpenRouter,
  Qwen,
  XAI,
} from "@lobehub/icons";
import {
  parseDynamicCursorModelRef,
  parseDynamicDroidModelRef,
  type ProviderFamily,
} from "../../../shared/modelRegistry";
import { ADE_FREE_OPENCODE_PROVIDER_ID } from "../../../shared/adeFreeModels";
import { lobeProviderIconSrc } from "../../lib/lobeProviderIconSrc";
import { cn } from "../ui/cn";
import { adeWordmarkSrc } from "../ui/AdeWordmark";
import droidMarkSrc from "../../assets/provider-logos/droid.svg";
import piMarkSrc from "../../assets/provider-logos/pi.svg";
import museMarkSrc from "@lobehub/icons-static-svg/icons/meta-color.svg";
import devinMarkSrc from "../../assets/provider-logos/devin.svg";
import devinGlyphSrc from "../../assets/provider-logos/devin-glyph.svg";

type LogoProps = { size?: number; className?: string };

function lobeMarkClass(className?: string) {
  return cn("shrink-0 inline-flex [&_svg]:max-h-none [&_svg]:max-w-none", className);
}

/**
 * The Codex avatar. The icon set draws it as a pale lilac mark on a white
 * disc, which vanishes on a light page. The disc takes its color from
 * `--ade-codex-avatar-bg` (set dark under `[data-theme="light"]` in
 * foundation.css) and stays white everywhere else, so the dark theme is
 * unchanged.
 */
export function CodexAvatarMark({
  size,
  className,
  shape,
}: {
  size: number;
  className?: string;
  shape?: "circle" | "square";
}) {
  return (
    <Codex.Avatar
      size={size}
      {...(shape ? { shape } : {})}
      background="var(--ade-codex-avatar-bg, #fff)"
      className={lobeMarkClass(cn("opacity-95", className))}
    />
  );
}

const FALLBACK_COLORS: Record<string, string> = {
  groq: "#06B6D4",
  together: "#22C55E",
  meta: "#3B82F6",
};

function FallbackInitialLogo({ family, size = 16, className }: { family: string; size?: number; className?: string }) {
  const ch = (family.trim().charAt(0) || "?").toUpperCase();
  const bg = FALLBACK_COLORS[family.toLowerCase()] ?? "#6B7280";
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-md font-sans font-bold text-white", className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, size * 0.45),
        backgroundColor: `${bg}cc`,
      }}
    >
      {ch}
    </span>
  );
}

function LobeStaticMark({ src, size, className }: { src: string; size: number; className?: string }) {
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      draggable={false}
      className={cn("shrink-0 object-contain", className)}
    />
  );
}

export function DroidLogo({ size = 16, className }: LogoProps) {
  return <LobeStaticMark src={droidMarkSrc} size={size} className={cn("rounded-full", className)} />;
}

export function PiLogo({ size = 16, className }: LogoProps) {
  return <LobeStaticMark src={piMarkSrc} size={size} className={className} />;
}

/** Muse Code is Meta's agent, so it wears Meta's own mark (LobeHub's `meta-color`). */
export function MuseLogo({ size = 16, className }: LogoProps) {
  return <LobeStaticMark src={museMarkSrc} size={size} className={className} />;
}

export function DevinLogo({ size = 16, className }: LogoProps) {
  return <LobeStaticMark src={devinMarkSrc} size={size} className={cn("rounded-[3px]", className)} />;
}

/**
 * The bare Cognition glyph with no tile/box, tinted by the surrounding text
 * color. Used where the mark sits inline next to other providers' bare marks
 * (the top-bar quick-view), so it reads at the same weight as Cursor Cloud
 * rather than as a tiny boxed app icon.
 */
export function DevinMark({ size = 15, className }: LogoProps) {
  const mask = `url("${devinGlyphSrc}")`;
  return (
    <span
      aria-hidden
      data-devin-mark
      className={cn("inline-block shrink-0", className)}
      style={{
        width: size,
        height: size,
        backgroundColor: "currentColor",
        WebkitMaskImage: mask,
        WebkitMaskSize: "contain",
        WebkitMaskRepeat: "no-repeat",
        WebkitMaskPosition: "center",
        maskImage: mask,
        maskSize: "contain",
        maskRepeat: "no-repeat",
        maskPosition: "center",
      }}
    />
  );
}

/**
 * The round DAEX mark: the white "æ" glyph on the app icon's violet, as a
 * disc. The glyph is the dark-theme wordmark picture (`logo.png`, white with
 * alpha) used as a mask, so no new asset; the violet is the icon's own and
 * stays the same on every theme, as an app icon does. Stays a plain styled
 * span so the composer chip's static markup carries it too.
 */
export function DaexRoundMark({ size = 16, className }: LogoProps) {
  const mask = `url("${adeWordmarkSrc("dark")}")`;
  return (
    <span
      aria-hidden
      data-daex-mark
      className={cn("relative inline-block shrink-0 rounded-full", className)}
      style={{
        width: size,
        height: size,
        background: "radial-gradient(circle at 30% 22%, #7c3aed 0%, #4c1d95 72%)",
        boxShadow: "inset 0 0 0 0.5px rgba(255, 255, 255, 0.18)",
      }}
    >
      <span
        className="absolute inset-0"
        style={{
          backgroundColor: "#fff",
          WebkitMaskImage: mask,
          WebkitMaskSize: "64% auto",
          WebkitMaskRepeat: "no-repeat",
          WebkitMaskPosition: "50% 54%",
          maskImage: mask,
          maskSize: "64% auto",
          maskRepeat: "no-repeat",
          maskPosition: "50% 54%",
        }}
      />
    </span>
  );
}

function CursorSubscriptionModelMark({ providerModelId, size, className }: { providerModelId: string; size: number; className?: string }) {
  const s = providerModelId.trim().toLowerCase();
  const c = lobeMarkClass(className);
  if (s === "auto" || s.includes("composer")) {
    return <Cursor.Avatar size={size} className={c} />;
  }
  if (/gemini/.test(s)) {
    return <Gemini.Color size={size} className={c} />;
  }
  if (/grok/.test(s)) {
    return <Grok.Avatar size={size} className={c} />;
  }
  if (/kimi/.test(s)) {
    return <Kimi.Color size={size} className={cn(c, "ade-mark-kimi")} />;
  }
  if (/claude|sonnet|opus|haiku/.test(s)) {
    return <Claude.Avatar size={size} className={c} />;
  }
  if (/^gpt|^o\d|codex/.test(s)) {
    return <OpenAI size={size} className={c} />;
  }
  return <Cursor.Avatar size={size} className={c} />;
}

function resolveCursorProviderModelId(modelId: string | undefined, providerModelId: string | undefined): string {
  const fromField = (providerModelId ?? "").trim();
  if (fromField.length) return fromField;
  const parsed = modelId ? parseDynamicCursorModelRef(modelId) : null;
  return parsed?.providerModelId?.trim() ?? "";
}

function resolveDroidProviderModelId(modelId: string | undefined, providerModelId: string | undefined): string {
  const fromField = (providerModelId ?? "").trim();
  if (fromField.length) return fromField;
  const parsed = modelId ? parseDynamicDroidModelRef(modelId) : null;
  return parsed?.providerModelId?.trim() ?? "";
}

function DroidModelMark({ providerModelId, size, className }: { providerModelId: string; size: number; className?: string }) {
  const raw = providerModelId.trim();
  const normalized = raw.toLowerCase().startsWith("custom:")
    ? raw.slice("custom:".length)
    : raw;
  const s = normalized.toLowerCase();
  const c = lobeMarkClass(className);
  if (/claude|sonnet|opus|haiku/.test(s)) {
    return <Claude.Avatar size={size} className={c} />;
  }
  if (/gpt|(?:^|[:/])o\d|codex/.test(s)) {
    return <OpenAI size={size} className={lobeMarkClass(cn("opacity-95", className))} />;
  }
  if (/gemini/.test(s)) {
    return <Gemini.Color size={size} className={c} />;
  }
  if (/kimi/.test(s)) {
    return <Kimi.Color size={size} className={cn(c, "ade-mark-kimi")} />;
  }
  return <DroidLogo size={size} className={className} />;
}

/**
 * Provider / nav marks — company (or router) branding.
 * @see https://lobehub.com/icons/skill.md
 */
export function ProviderLogo({
  family,
  size = 16,
  className,
}: {
  family: ProviderFamily | string;
  size?: number;
  className?: string;
}) {
  const raw = String(family ?? "").toLowerCase();
  const c = lobeMarkClass(className);
  switch (raw) {
    case "anthropic":
      return <Anthropic.Avatar size={size} className={c} />;
    // Runtime `source` values ("claude", "codex") map to the branded product
    // marks — used by the chat question/plan card header.
    case "claude":
      return <Claude.Avatar size={size} className={c} />;
    case "codex":
      return <CodexAvatarMark size={size} className={className} />;
    case "openai-codex":
      return <CodexAvatarMark size={size} className={className} />;
    case "openai":
      return <OpenAI size={size} className={c} />;
    case "cursor":
      return <Cursor.Avatar size={size} className={c} />;
    case "factory":
    case "droid":
      return <DroidLogo size={size} className={className} />;
    case "pi":
      return <PiLogo size={size} className={className} />;
    case "muse":
      return <MuseLogo size={size} className={className} />;
    case "devin":
      return <DevinLogo size={size} className={className} />;
    case "opencode":
    case "opencode-go":
      return <OpenCode.Avatar size={size} className={c} />;
    // DAEX Free Models' OpenCode provider (`shared/adeFreeModels.ts`).
    case ADE_FREE_OPENCODE_PROVIDER_ID:
      return <DaexRoundMark size={size} className={className} />;
    case "xai":
      return <XAI.Avatar size={size} className={c} />;
    case "grok":
      return <Grok.Avatar size={size} className={c} />;
    case "groq":
      return <Groq.Avatar size={size} className={c} />;
    case "openrouter":
      return <OpenRouter.Avatar size={size} className={c} />;
    case "google":
    case "google-vertex":
    case "google-vertex-anthropic":
      return <Google.Avatar size={size} className={c} />;
    case "gemini":
      return <Gemini.Color size={size} className={c} />;
    case "ollama":
      return <Ollama.Avatar size={size} className={c} />;
    case "lmstudio":
      return <LmStudio.Avatar size={size} className={c} />;
    case "qwen":
      return <Qwen.Color size={size} className={c} />;
    case "moonshotai":
    case "moonshot":
    case "kimi":
    case "kimi-for-coding":
      return <Kimi.Color size={size} className={cn(c, "ade-mark-kimi")} />;
    case "github-copilot":
    case "githubcopilot":
    case "copilot":
      return <GithubCopilot.Avatar size={size} className={c} />;
    case "github":
    case "github-models":
      return <FallbackInitialLogo family="github" size={size} className={className} />;
    case "gitlab":
    case "gitlab-duo":
      return <FallbackInitialLogo family="gitlab" size={size} className={className} />;
    default: {
      const lobeSrc = lobeProviderIconSrc(raw);
      if (lobeSrc) {
        return <LobeStaticMark src={lobeSrc} size={size} className={className} />;
      }
      return <FallbackInitialLogo family={raw} size={size} className={className} />;
    }
  }
}

/** Per-model row: product marks (Claude, Codex, Cursor lines, etc.). */
export function ModelRowLogo({
  modelFamily,
  cliCommand,
  modelId,
  providerModelId,
  openCodeProviderId,
  size = 13,
  className,
}: {
  modelFamily: string;
  cliCommand?: string;
  modelId?: string;
  providerModelId?: string;
  openCodeProviderId?: string;
  size?: number;
  className?: string;
}) {
  const fam = String(modelFamily ?? "").toLowerCase();
  const cli = String(cliCommand ?? "").toLowerCase();
  const c = lobeMarkClass(className);

  // Pi is the selected harness even when the model itself belongs to an
  // underlying provider family (for example openai-codex). Keep the Pi mark on
  // picker rows so the route is not mistaken for a direct OpenAI chat.
  if (String(modelId ?? "").trim().toLowerCase().startsWith("pi/")) {
    return <PiLogo size={size} className={className} />;
  }

  // OpenCode-routed models: route the row logo by their underlying sub-provider
  // (Anthropic, OpenAI, DeepSeek, Kimi, …) rather than the generic OpenCode mark
  // so each row is visually distinguishable inside the OpenCode rail.
  if (fam === "opencode" && openCodeProviderId) {
    const sub = openCodeProviderId.trim().toLowerCase();
    if (sub === "anthropic") return <Claude.Avatar size={size} className={c} />;
    if (sub === "openai") return <OpenAI size={size} className={lobeMarkClass(cn("opacity-95", className))} />;
    if (sub === "google") return <Gemini.Color size={size} className={c} />;
    if (sub === "xai") return <XAI.Avatar size={size} className={c} />;
    if (sub === "groq") return <Groq.Avatar size={size} className={c} />;
    if (sub === "openrouter") return <OpenRouter.Avatar size={size} className={c} />;
    if (sub === "ollama") return <Ollama.Avatar size={size} className={c} />;
    if (sub === "lmstudio") return <LmStudio.Avatar size={size} className={c} />;
    // Any other routed maker (deepseek, kimi, qwen, mistral, …) keeps its own
    // mark via the shared provider icon table instead of collapsing to the
    // OpenCode logo, which hid which company actually made the model.
    return <ProviderLogo family={sub} size={size} className={className} />;
  }

  if (fam === "cursor" || cli === "cursor") {
    const providerModel = resolveCursorProviderModelId(modelId, providerModelId);
    if (!providerModel.length) {
      return <Cursor.Avatar size={size} className={c} />;
    }
    return <CursorSubscriptionModelMark providerModelId={providerModel} size={size} className={className} />;
  }

  if (fam === "muse" || cli === "muse") {
    return <MuseLogo size={size} className={className} />;
  }

  if (fam === "factory" || cli === "droid") {
    const providerModel = resolveDroidProviderModelId(modelId, providerModelId);
    if (!providerModel.length) {
      return <DroidLogo size={size} className={className} />;
    }
    return <DroidModelMark providerModelId={providerModel} size={size} className={className} />;
  }

  if (fam === "anthropic" || cli === "claude") {
    return <Claude.Avatar size={size} className={c} />;
  }

  if (cli === "codex") {
    return <CodexAvatarMark size={size} className={className} />;
  }

  if (fam === "openai") {
    return <OpenAI size={size} className={lobeMarkClass(cn("opacity-95", className))} />;
  }

  if (fam === "opencode") {
    return <OpenCode.Avatar size={size} className={c} />;
  }

  if (fam === "google") {
    return <Gemini.Color size={size} className={c} />;
  }

  if (fam === "xai") {
    const hint = `${providerModelId ?? ""} ${modelId ?? ""}`.toLowerCase();
    if (/grok/.test(hint)) {
      return <Grok.Avatar size={size} className={c} />;
    }
    return <XAI.Avatar size={size} className={c} />;
  }

  if (fam === "ollama") {
    return <Ollama.Avatar size={size} className={c} />;
  }

  if (fam === "lmstudio") {
    return <LmStudio.Avatar size={size} className={c} />;
  }

  return <ProviderLogo family={fam} size={size} className={className} />;
}
