import React from "react";
import { BRAND } from "../../../shared/brand";
import { normalizeBotLook } from "../../../shared/botRegistry";
import { isBotId } from "../../../shared/types/bots";
import { useBot } from "../../state/botsStore";
import { BotAvatar } from "./avatar/BotAvatar";
import { BotsFrontFaceIcon } from "./BotsCluster";

/** A scout's own tools (`bot` in code; copy says scout), by base tool name. */
const SCOUT_TOOLS = new Set(["listBots", "askBot", "createBot", "updateBot"]);

export function isScoutTool(baseName: string): boolean {
  return SCOUT_TOOLS.has(baseName);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * A scout tool's row in a chat: the asked (or changed) scout's face, the way
 * the rail and the @ menu draw it, then what the call did in words. The face
 * is the account's current look when the scouts store has the scout, else its
 * default look; a call that names no scout draws the scouts' mark.
 */
export function ScoutToolRowLead({ baseName, args, size = 14 }: { baseName: string; args: Record<string, unknown>; size?: number }) {
  const rawId = str(args.botId);
  const botId = rawId && isBotId(rawId) ? rawId : null;
  const bot = useBot(botId);
  const face = botId
    ? <BotAvatar look={bot?.look ?? normalizeBotLook(null, botId)} size={size} className="shrink-0" />
    : <BotsFrontFaceIcon size={size} />;
  const name = bot?.name ?? null;
  const text = scoutToolWords(baseName, args, name);
  return (
    <>
      <span className="inline-flex shrink-0 items-center" aria-hidden>{face}</span>
      {text ? (
        <span className="min-w-0 truncate font-sans text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.55] text-fg/88">{text}</span>
      ) : null}
    </>
  );
}

function scoutToolWords(baseName: string, args: Record<string, unknown>, name: string | null): string {
  const who = name ?? `a ${BRAND.BOT_NOUN}`;
  switch (baseName) {
    case "askBot": {
      const asked = str(args.text);
      return asked ? `Asked ${who}: ${asked}` : `Asked ${who}`;
    }
    case "createBot": {
      const made = str(args.name);
      return made ? `New ${BRAND.BOT_NOUN}: ${made}` : `New ${BRAND.BOT_NOUN}`;
    }
    case "updateBot":
      return `Updated ${who}`;
    case "listBots":
    default:
      return `Looked at your ${BRAND.BOTS_NOUN}`;
  }
}
