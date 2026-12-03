import React, { memo } from "react";
import type { Icon } from "@phosphor-icons/react";
import { BOT_ANIMALS, BOT_SKIN_IDS, type BotAnimal, type BotLook, type BotSkinId } from "../../../shared/types/bots";
import { useBotFrontFacesKey } from "../../state/botsStore";
import { cn } from "../ui/cn";
import { BotAvatar } from "./avatar/BotAvatar";

/** Before the person has a scout: a fixed trio. */
const FALLBACK_KEY = "fox:natural|owl:natural|bear:natural";

function looksOf(key: string): BotLook[] {
  return key.split("|").flatMap((part): BotLook[] => {
    const [animal, skin] = part.split(":");
    if (!(BOT_ANIMALS as readonly string[]).includes(animal ?? "")) return [];
    const skinId = (BOT_SKIN_IDS as readonly string[]).includes(skin ?? "") ? (skin as BotSkinId) : undefined;
    return [{ animal: animal as BotAnimal, color: "indigo", ...(skinId && skinId !== "natural" ? { skin: skinId } : {}) }];
  });
}

/**
 * The DAEX Scouts icon: up to three of the person's own scouts as 16 px
 * stills (no disc), overlapping by about a third, the one that needs them (or
 * the newest) in front. A fixed fox, owl and bear before they have one.
 * Stills only: it costs what three small images cost, and redraws only when
 * those faces change.
 */
export const BotsCluster = memo(function BotsCluster({ size = 16, className }: { size?: number; className?: string }) {
  const key = useBotFrontFacesKey(3);
  const looks = looksOf(key || FALLBACK_KEY);
  const step = Math.round(size * (2 / 3));
  return (
    <span
      className={cn("relative inline-flex shrink-0", className)}
      style={{ width: size + step * Math.max(0, looks.length - 1), height: size }}
      aria-hidden
      data-testid="bots-cluster"
    >
      {looks.map((look, index) => (
        <span
          key={`${index}:${look.animal}:${look.skin ?? ""}`}
          className="absolute top-0"
          // The first face is the front one: drawn last in z order, leftmost.
          style={{ left: index * step, zIndex: looks.length - index }}
        >
          <BotAvatar look={look} size={size} />
        </span>
      ))}
    </span>
  );
});

function BotsFrontFace({ size = 14 }: { size?: number | string }) {
  const key = useBotFrontFacesKey(1);
  const [look] = looksOf(key || FALLBACK_KEY);
  const px = typeof size === "number" ? Math.round(size) + 1 : 14;
  return look ? <BotAvatar look={look} size={px} /> : null;
}

/** The front scout's still where a menu wants an icon ("Make this a scout"). */
export const BotsFrontFaceIcon = BotsFrontFace as unknown as Icon;
