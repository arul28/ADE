import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Chats, Code } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type { CtoAvatarState } from "../../../shared/types";
import { botBadges } from "../../../shared/botRegistry";
import { selectActiveProjectStateKey, useAppStore, type WorkDraftKind } from "../../state/appStore";
import { SceneFrost } from "../../scene/SceneFrost";
import { scoutRoute, useMainScout } from "../bots/useMainScout";
import { CtoAvatar } from "../cto/avatar/CtoAvatar";
import { useRememberedCtoLook } from "../cto/ctoLook";
import { cn } from "../ui/cn";
import { SmartTooltip } from "../ui/SmartTooltip";
import { pressActivation } from "../../lib/pressActivation";
import { slideStartModeThumb } from "./startModeThumb";

export type StartMode = WorkDraftKind | "scout";

/**
 * What the new-chat page starts: a chat, a CLI, or a word with the project's
 * main scout. It sits at the same spot on the new-chat page and on the scout's.
 */
export function StartModeSwitch({
  mode,
  visible,
  scoutState,
  onPickDraft,
  onPickScout,
}: {
  mode: StartMode;
  visible: boolean;
  /** What the scout is doing, on its own page: the face shows it. */
  scoutState?: CtoAvatarState;
  onPickDraft: (kind: WorkDraftKind) => void;
  /** `route` is the scout's page. */
  onPickScout: (route: string) => void;
}) {
  const { scout, none } = useMainScout();
  const rememberedLook = useRememberedCtoLook(useAppStore(selectActiveProjectStateKey));
  const ctoAwaitingInput = useAppStore((s) => s.ctoAttention.awaitingInput);
  const other = scout?.kind === "bot" ? scout : null;
  const waiting = other ? botBadges(other).needsYou : ctoAwaitingInput;
  const name = scout?.name ?? "CTO";
  const pillRef = useRef<HTMLDivElement | null>(null);
  const thumbFromRef = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    slideStartModeThumb(pillRef.current, thumbFromRef.current);
    thumbFromRef.current = null;
  }, [mode]);

  const option = (kind: StartMode, label: string, description: string, icon: ReactNode, onPick: () => void) => {
    const active = mode === kind;
    return (
      <SmartTooltip
        key={kind}
        forceEnabled={visible ? undefined : false}
        content={{ label, description, effect: active ? "This start mode is selected." : undefined }}
        // On a narrow page only the scout's name gives way.
        wrapperClassName={kind === "scout" ? "min-w-0" : "shrink-0"}
      >
        <button
          type="button"
          aria-pressed={active}
          className={cn(
            "relative inline-flex min-w-0 min-h-[36px] cursor-pointer items-center gap-2 rounded-full border-0 bg-transparent px-4 py-2 text-[12px] font-medium transition-colors",
            active ? "text-fg" : "text-muted-fg",
          )}
          {...pressActivation(() => {
            if (active) return;
            thumbFromRef.current = pillRef.current?.querySelector("[data-start-thumb]")?.getBoundingClientRect() ?? null;
            onPick();
          })}
        >
          {active ? <span aria-hidden data-start-thumb="" className="ade-work-tab-active absolute inset-0 rounded-full" /> : null}
          <span className="relative inline-flex shrink-0">{icon}</span>
          <span className="relative max-w-[13.5ch] truncate">{label}</span>
        </button>
      </SmartTooltip>
    );
  };

  return (
    <div ref={pillRef} className="ade-liquid-glass-pill inline-flex min-w-0 max-w-full items-center gap-1 rounded-full p-1" data-onboarding-anchor="draft-mode-switch">
      {/* Over the scene picture: frosted without a live blur. The scout's page has no picture. */}
      {mode === "scout" ? null : <SceneFrost />}
      {option("chat", "Chat", `Compose a new ${BRAND.NAME} chat in this lane.`, <Chats size={14} className="shrink-0 opacity-80" />, () => onPickDraft("chat"))}
      {option("cli", "CLI", "Start a tracked agent CLI session.", <Code size={14} className="shrink-0 opacity-80" />, () => onPickDraft("cli"))}
      {none ? null : option(
        "scout",
        name,
        waiting ? `${name} is waiting on you.` : other ? `Open ${name}.` : `Talk to ${name}. What you typed comes along.`,
        <span className="relative inline-flex shrink-0">
          <CtoAvatar look={scout?.look ?? rememberedLook} state={scoutState ?? (waiting ? "waiting" : "idle")} size={18} motion={scoutState ? "lazy" : "static"} />
          {waiting ? <span className="absolute -right-1 -top-1 ade-status-dot ade-status-dot-warning" /> : null}
        </span>,
        () => onPickScout(other ? scoutRoute(other.id) : "/cto"),
      )}
    </div>
  );
}
