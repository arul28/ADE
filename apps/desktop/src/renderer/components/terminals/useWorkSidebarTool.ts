import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { WorkToolId } from "../../../shared/types/workTools";
import {
  laneWorkViewScopeKey,
  projectStateKeyForBinding,
  selectActiveProjectStateKey,
  useAppStore,
  type WorkProjectViewState,
  type WorkSidebarTab,
} from "../../state/appStore";
import { isWorkLiveScreenTool } from "../../state/workLiveCardState";
import { getAppleMiniPlayerTarget, retakeAppleMiniPlayer, suppressAppleMiniPlayerHandoff } from "../apple/appleMiniPlayerStore";
import { retakeAndroidMiniPlayer, suppressAndroidMiniPlayerHandoff } from "../android/androidMiniPlayerStore";
import { unfloatWorkLiveCardForChat } from "../chat/chatCompanionUiState";
import { isDesktopWorkTool } from "./workTools";
import { subscribeRemoteRuntimeIdentityChanges, subscribeRuntimeIdentityChanges } from "../../lib/runtimeIdentity";
import { confirmSideChatToolClose } from "../chat/sideChatState";

/**
 * The scope key is the store's own — `laneWorkViewScopeKey`. Re-exported under
 * the name this module's callers already use; the third hand-rolled copy of
 * `"<project>::<lane>"` is gone.
 */
export { laneWorkViewScopeKey as workToolScopeKey };

/**
 * The one product fact the Work tools pane reports: which tool an installation
 * actually opens.
 *
 * `ade_screen_viewed` already records that the Work screen was reached, and it
 * cannot tell an install that lives in the Browser from one that only ever
 * opens Git — which is the question this pane exists to answer. Emitted here,
 * at the single writer every entry point funnels through (picker card, command
 * palette, the reveal channel a dev-server chip uses), rather than at each of
 * them, so the count cannot depend on how the tool was reached.
 *
 * Coarse and closed: the tool id and nothing else. No lane, project, tab, URL,
 * session, duration, or ordering — a tool id says what was used, and any of
 * those would say what was being worked on. Returning to the picker emits
 * nothing: a null tool is not a tool.
 *
 * A per-tool 24-hour deduplication key holds this to at most one accepted
 * event per tool id per installation per UTC day no matter how often the user
 * flips between panes, which is well inside the existing `ade_feature_used`
 * 140-per-day / 30-per-minute limits and the shared 200-event ceiling. No
 * ceiling was raised. The dashboard spec is deliberately untouched: no card
 * asks this yet.
 */
function captureWorkToolOpened(tool: WorkToolId): void {
  void window.ade?.analytics?.capture({
    event: "ade_feature_used",
    properties: {
      feature: "work",
      action: "tool_opened",
      outcome: `tool_${tool.replace(/-/g, "_")}`,
      source: "renderer_route",
    },
    dedupeKey: `work_tool_opened:${tool}`,
    minimumIntervalMs: 24 * 60 * 60_000,
  }).catch(() => undefined);
}

/**
 * Appends a tool to the strip, or leaves it where it already is.
 *
 * Re-picking an open tool must not move its tab: the strip is the user's own
 * ordering, and a picker choice that reshuffled it would make the tabs jump
 * every time you came back to one.
 */
export function openWorkToolTab(
  openTools: readonly WorkSidebarTab[],
  tool: WorkSidebarTab,
): WorkSidebarTab[] {
  return openTools.includes(tool) ? [...openTools] : [...openTools, tool];
}

/**
 * Closes a tab and says what is on screen afterwards.
 *
 * The neighbour to the RIGHT inherits, falling back to the left and then to the
 * picker — the same rule every tabbed editor uses, and the only one where
 * closing a run of tabs left-to-right does not throw you across the strip.
 * Closing a background tab never changes what you are looking at.
 */
export function closeWorkToolTab(
  openTools: readonly WorkSidebarTab[],
  activeTool: WorkSidebarTab | null,
  tool: WorkSidebarTab,
): { openTools: WorkSidebarTab[]; activeTool: WorkSidebarTab | null } {
  const index = openTools.indexOf(tool);
  if (index < 0) return { openTools: [...openTools], activeTool };
  const next = openTools.filter((entry) => entry !== tool);
  if (activeTool !== tool) return { openTools: next, activeTool };
  return { openTools: next, activeTool: next[index] ?? next[index - 1] ?? null };
}

/**
 * Reads and writes the Work tools pane's tab strip.
 *
 * Per LANE, because that is the unit of work: the lane you are shipping a UI
 * change in wants the browser, the lane you are rebasing wants Git, and
 * flipping between them should not make you re-pick. Falls back to the
 * project-scoped copy when no lane is bound — a projectless or personal chat
 * still gets a strip it can return to.
 *
 * `tool` is the tab on screen (null = the picker page, with the strip still
 * showing); `openTools` is the strip itself. `setTool` opens or activates a tab,
 * `closeTool` removes one. Openness and width stay tab-owned
 * (`workSidebarOpen`, `workSidebarWidthPct`); the strip follows the lane on
 * the focused chat's machine.
 * `runtimePin` is the focused chat's machine for the phone/web mirror
 * publish and for the lane strip's storage key; null means the tab's bound
 * runtime. Pane openness stays tab-owned.
 */
const EMPTY_OPEN_TOOLS: WorkSidebarTab[] = [];

/** The write that forgets a tool's ×, or nothing to write when it has none. */
function withoutClosedTool(
  closed: readonly WorkSidebarTab[],
  tool: WorkSidebarTab | null,
): Partial<Pick<WorkProjectViewState, "workSidebarClosedTools">> {
  return tool && closed.includes(tool)
    ? { workSidebarClosedTools: closed.filter((entry) => entry !== tool) }
    : {};
}

export function useWorkSidebarTool(
  laneId: string | null,
  runtimePin: OpenProjectBinding | null = null,
  /**
   * The chat the pane's tools are attached to. Null on a chatless surface.
   */
  chatSessionId: string | null = null,
): {
  tool: WorkSidebarTab | null;
  openTools: WorkSidebarTab[];
  /** Tools the person closed with × that still run: they do not float on their own. */
  closedTools: WorkSidebarTab[];
  setTool: (tool: WorkSidebarTab | null) => void;
  /**
   * Activates a tool for a surface SHOW request (an agent's `ade ui show`),
   * without revealing the pane.
   *
   * Openness is the person's workspace preference and a request is not a
   * reason to change it, so an agent may use the pane while it is already
   * open — that is the pane it is for — and gets the floating player instead
   * when the person has closed it (see `useWorkShowRequests`). The tool is
   * still remembered for the lane, so the pane shows it the next time the
   * person opens the pane themselves.
   */
  showTool: (tool: WorkSidebarTab) => void;
  /**
   * Puts a tab in the strip behind the one on screen: no switch, no reveal.
   * For a tool a chat starts using on its own (`useRemoteDeviceTabs`).
   */
  addTool: (tool: WorkSidebarTab) => void;
  /** Takes the tab off the strip. The tool behind it keeps running: Stop is the tool's own. */
  closeTool: (tool: WorkSidebarTab) => void;
  /** The tool ended, so its × ends with it: a new run may float again. */
  noteToolEnded: (tool: WorkSidebarTab) => void;
} {
  const projectStateKey = useAppStore(selectActiveProjectStateKey);
  const setLaneWorkViewState = useAppStore((state) => state.setLaneWorkViewState);
  const setWorkViewState = useAppStore((state) => state.setWorkViewState);
  const toolStateKey = projectStateKeyForBinding(runtimePin, projectStateKey) || projectStateKey;

  const scopeKey = laneWorkViewScopeKey(toolStateKey, laneId);
  // Only the one record this lane resolves to: subscribing to the whole maps
  // re-rendered every chat pane whenever any lane's or project's view changed.
  const view = useAppStore((state): WorkProjectViewState | undefined => (
    (scopeKey ? state.laneWorkViewByScope?.[scopeKey] : undefined)
    ?? (toolStateKey ? state.workViewByProject?.[toolStateKey] : undefined)
    ?? (projectStateKey ? state.workViewByProject?.[projectStateKey] : undefined)
  ));

  // Both fields come from ONE resolved record: reading the active tool from the
  // lane scope and the strip from the project fallback would produce a strip
  // that does not contain its own active tab.
  const { tool, openTools } = useMemo<{
    tool: WorkSidebarTab | null;
    openTools: WorkSidebarTab[];
  }>(() => {
    const active = view?.workSidebarTool ?? null;
    const strip = view?.workSidebarOpenTools ?? EMPTY_OPEN_TOOLS;
    // A tool on screen is open by definition. State written before the strip
    // existed has an active tool and no strip at all, and a lane that inherited
    // its tool from the project scope has the same shape — both become the
    // one-tab strip that build's pane actually had.
    return {
      tool: active,
      openTools: active && !strip.includes(active) ? [...strip, active] : strip,
    };
  }, [view]);

  // The setters are pointer-driven and must not close over a stale render's
  // strip: two clicks inside one commit would otherwise both write against the
  // strip as it was before the first.
  const closedTools = view?.workSidebarClosedTools ?? EMPTY_OPEN_TOOLS;
  const latestStrip = useRef({ tool, openTools, closedTools });
  latestStrip.current = { tool, openTools, closedTools };

  /**
   * Reveals the pane. Picking a tool has always done this — every entry point
   * that used to call `setWorkSidebarTab` relied on it, and returning to the
   * picker is not a reason to close it. Openness is tab-owned; the strip
   * follows the session machine above.
   */
  const revealPane = useCallback(() => {
    if (projectStateKey) setWorkViewState(projectStateKey, { workSidebarOpen: true });
  }, [projectStateKey, setWorkViewState]);

  /** Writes the lane's strip, touching nothing else. */
  const write = useCallback(
    (next: Partial<Pick<WorkProjectViewState, "workSidebarTool" | "workSidebarOpenTools" | "workSidebarClosedTools">>) => {
      if (!toolStateKey) return;
      const current = latestStrip.current;
      latestStrip.current = {
        tool: next.workSidebarTool === undefined ? current.tool : next.workSidebarTool,
        openTools: next.workSidebarOpenTools ?? current.openTools,
        closedTools: next.workSidebarClosedTools ?? current.closedTools,
      };
      if (laneId) {
        setLaneWorkViewState(toolStateKey, laneId, next);
      } else {
        setWorkViewState(toolStateKey, next);
      }
    },
    [laneId, setLaneWorkViewState, setWorkViewState, toolStateKey],
  );

  /**
   * Makes `next` the tab on screen, opening it in the strip if it is not there.
   * Returns to the picker when `next` is null, which keeps the strip: the tabs
   * are still open, the pane is just showing the page you pick a new one from.
   */
  const activate = useCallback((next: WorkSidebarTab | null) => {
    const current = latestStrip.current;
    write({
      workSidebarTool: next,
      workSidebarOpenTools: next
        ? openWorkToolTab(current.openTools, next)
        : [...current.openTools],
      ...withoutClosedTool(current.closedTools, next),
    });
  }, [write]);

  const setTool = useCallback(
    (next: WorkSidebarTab | null) => {
      if (next) captureWorkToolOpened(next);
      activate(next);
      revealPane();
    },
    [activate, revealPane],
  );

  /** A surface request: the same strip write, and no reveal (see the type). */
  const showTool = useCallback(
    (next: WorkSidebarTab) => {
      activate(next);
    },
    [activate],
  );

  const addTool = useCallback(
    (next: WorkSidebarTab) => {
      const current = latestStrip.current;
      if (current.openTools.includes(next)) return;
      write({
        workSidebarTool: current.tool,
        workSidebarOpenTools: openWorkToolTab(current.openTools, next),
        ...withoutClosedTool(current.closedTools, next),
      });
    },
    [write],
  );

  const noteToolEnded = useCallback((ended: WorkSidebarTab) => {
    const { closedTools: closed } = latestStrip.current;
    if (closed.includes(ended)) write(withoutClosedTool(closed, ended));
  }, [write]);

  const closeTool = useCallback(
    (target: WorkSidebarTab) => {
      const drop = () => {
        // A close is not a minimize: nothing floats, and a player already
        // floating goes with the tab. Before the strip write, which unmounts
        // the pane, and that is also how a minimize looks.
        if (target === "ios") {
          suppressAppleMiniPlayerHandoff();
          const floating = getAppleMiniPlayerTarget();
          if (floating?.laneId === laneId && (!floating.runtimePin || !runtimePin || floating.runtimePin.key === runtimePin.key)) retakeAppleMiniPlayer();
        } else if (target === "android") {
          suppressAndroidMiniPlayerHandoff({ laneId, runtimePin });
          retakeAndroidMiniPlayer({ laneId, runtimePin });
        }
        // Both desktop tools share one preview marker (see `MacDesktopMiniPlayer`).
        const previewTool = isDesktopWorkTool(target) ? "mac-desktop" : target;
        if (chatSessionId && isWorkLiveScreenTool(previewTool)) unfloatWorkLiveCardForChat(chatSessionId, previewTool);
        const current = latestStrip.current;
        const next = closeWorkToolTab(current.openTools, current.tool, target);
        // No reveal: a tab is closed from the pane's own strip, so the pane is
        // open by definition, and closing one must never open a closed pane.
        write({
          workSidebarTool: next.activeTool,
          workSidebarOpenTools: next.openTools,
          ...(isWorkLiveScreenTool(previewTool)
            ? { workSidebarClosedTools: openWorkToolTab(current.closedTools, target) }
            : {}),
        });
      };
      // Closing the Side chat tab asks whether to hide it or end it. Either
      // way the tab goes; Hide keeps the chat for Tools to bring back.
      if (target === "side-chat") {
        void confirmSideChatToolClose({ mainSessionId: chatSessionId, runtimePin }).then((close) => {
          if (close) drop();
        });
        return;
      }
      drop();
    },
    [chatSessionId, laneId, runtimePin, write],
  );

  usePublishActiveWorkTool(laneId, tool, openTools, runtimePin);

  return { tool, openTools, closedTools, setTool, showTool, addTool, closeTool, noteToolEnded };
}

/**
 * How long a tool must stay picked before the phone hears about it.
 *
 * Flicking through the picker is one gesture, not six state changes, and every
 * publish costs a runtime round trip plus a fan-out event to every pinned
 * client. The trailing edge wins, so what lands is always the tool the user
 * stopped on.
 */
export const WORK_TOOL_PUBLISH_DEBOUNCE_MS = 250;

/**
 * Tells the runtime which tabs this lane's pane has and which one is showing, so
 * iOS and the hosted web client can mirror it read-only.
 *
 * The renderer is the only thing that knows this — it is view state, not
 * runtime state — so it has to be pushed rather than read. The brain holds it
 * in memory only, which is why the effect re-publishes whenever the runtime
 * binding or runtime status changes: a brain that restarted has forgotten, and
 * a phone looking at a stale "Browser active" would be lying about a pane that
 * is no longer open.
 *
 * The publish is addressed with the focused chat's pin so a Studio session on a
 * MacBook tab updates Studio's work_tools state, not the laptop's. A null pin
 * is the tab's bound runtime, the same path as every other unpinned Work call.
 *
 * Failures are swallowed on purpose. This is a mirror for other devices; a
 * runtime that cannot take the publish must not disturb the pane it describes.
 * One retry comes first: an older runtime rejects a tool it does not know
 * (for example "pr"), and that drops the strip too. The retry sends no active
 * tool, so the other devices still see which tabs are open.
 */
function usePublishActiveWorkTool(
  laneId: string | null,
  tool: WorkSidebarTab | null,
  openTools: readonly WorkSidebarTab[],
  runtimePin: OpenProjectBinding | null,
): void {
  const latest = useRef<{
    laneId: string | null;
    tool: WorkSidebarTab | null;
    openTools: readonly WorkSidebarTab[];
    pin: OpenProjectBinding | null;
  }>({ laneId, tool, openTools, pin: runtimePin });
  latest.current = { laneId, tool, openTools, pin: runtimePin };
  // Incremented by binding/status changes so a reconnect re-publishes through
  // the same debounced effect instead of duplicating the call.
  const [republishToken, setRepublishToken] = useState(0);
  // The project this surface belongs to. A window has one binding at a time,
  // and every mounted project surface used to republish when it changed: one
  // switch between two projects sent a publish from each parked Work surface.
  const surfaceBindingKey = useAppStore((s) => s.projectBinding?.key ?? null);
  const surfaceBindingKeyRef = useRef(surfaceBindingKey);
  // After commit, so a render React throws away never changes what the
  // listener below compares against.
  useLayoutEffect(() => {
    surfaceBindingKeyRef.current = surfaceBindingKey;
  }, [surfaceBindingKey]);

  useEffect(() => {
    const app = window.ade?.app;
    const bump = () => setRepublishToken((token) => token + 1);
    const bumpForOwnBinding = (binding: OpenProjectBinding | null) => {
      const own = surfaceBindingKeyRef.current;
      if (own == null || binding?.key === own) bump();
    };
    const disposers = [
      app?.onProjectBindingChanged?.(bumpForOwnBinding),
      subscribeRuntimeIdentityChanges(bump),
      subscribeRemoteRuntimeIdentityChanges(bump),
    ];
    return () => {
      for (const dispose of disposers) dispose?.();
    };
  }, []);

  // The strip is joined into the dependency rather than compared by identity: a
  // memo rebuilt from an unchanged store still yields a new array on some
  // renders, and publishing on that would defeat the debounce it sits behind.
  const stripKey = openTools.join(",");
  const pinKey = runtimePin?.key ?? "bound";
  useEffect(() => {
    if (!laneId) return;
    const publish = window.ade?.workTools?.setActiveTool;
    if (!publish) return;
    const timer = window.setTimeout(() => {
      const current = latest.current;
      const pin = current.pin;
      // No machine for the lane: nothing to publish to.
      if (!current.laneId || !pin) return;
      const openToolsSnapshot = [...current.openTools];
      void publish(current.laneId, current.tool, openToolsSnapshot, pin).catch((error: unknown) => {
        // An older runtime rejects a tool id it does not know. Only that case
        // retries without the active tool; any other failure keeps the last
        // published state rather than telling other devices "no tool".
        if (current.tool === null || !current.laneId || !isUnknownToolError(error)) return;
        return publish(current.laneId, null, openToolsSnapshot, pin);
      }).catch(() => {});
    }, WORK_TOOL_PUBLISH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [laneId, tool, stripKey, republishToken, pinKey]);
}

function isUnknownToolError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unknown tool/i.test(message);
}
