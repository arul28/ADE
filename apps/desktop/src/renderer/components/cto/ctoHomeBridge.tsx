import React, { createContext, useContext, useMemo } from "react";
import type { AgentChatEventEnvelope, OpenProjectBinding } from "../../../shared/types";

/**
 * Where the CTO's memory, skills, routines and live state are read and
 * written: its home. One shape for the two kinds of home:
 *
 * - A project's CTO: `window.ade.cto.*` and `window.ade.agentChat.*` with the
 *   CTO home's pin (the default; `useCtoHomeBridge(pin)` builds it).
 * - A scout (DAEX Scouts): `window.ade.bots.call(req, target)` to the scout's
 *   home, provided by the scout page with `CtoHomeBridgeProvider`. The pin a
 *   component holds is then ignored: every call names the scout's home.
 *
 * Components read it with `useCtoHomeBridge(pin)` and key their effects on
 * `bridge?.key`, so a rebuilt pin (or bridge) for the same home reloads
 * nothing. Null: the home cannot be reached; nothing is read or written.
 */

type CtoIpc = NonNullable<Window["ade"]["cto"]>;
type ChatIpc = Window["ade"]["agentChat"];
type Arg<F> = F extends (args: infer A, ...rest: never[]) => unknown ? A : never;
type Ret<F> = F extends (...args: never[]) => infer R ? R : never;

export type CtoHomeBridge = {
  /** Stable while the home holds: effects key on it. */
  key: string;
  getMemory(): Ret<CtoIpc["getMemory"]>;
  updateNotes(args: Arg<CtoIpc["updateNotes"]>): Ret<CtoIpc["updateNotes"]>;
  updateOpenWork(args: Arg<CtoIpc["updateOpenWork"]>): Ret<CtoIpc["updateOpenWork"]>;
  recallArchivedNote(args: Arg<CtoIpc["recallArchivedNote"]>): Ret<CtoIpc["recallArchivedNote"]>;
  searchMemoryArchive(args: Arg<CtoIpc["searchMemoryArchive"]>): Ret<CtoIpc["searchMemoryArchive"]>;
  getSkill(args: Arg<CtoIpc["getSkill"]>): Ret<CtoIpc["getSkill"]>;
  writeSkill(args: Arg<CtoIpc["writeSkill"]>): Ret<CtoIpc["writeSkill"]>;
  deleteSkill(args: Arg<CtoIpc["deleteSkill"]>): Ret<CtoIpc["deleteSkill"]>;
  undoLearned(args: Arg<CtoIpc["undoLearned"]>): Ret<CtoIpc["undoLearned"]>;
  previewSystemPrompt(): Ret<CtoIpc["previewSystemPrompt"]>;
  refreshContext(): Ret<CtoIpc["refreshContext"]>;
  getSummary(args: Arg<ChatIpc["getSummary"]>): Ret<ChatIpc["getSummary"]>;
  listScheduledWork(args: Arg<ChatIpc["listScheduledWork"]>): Ret<ChatIpc["listScheduledWork"]>;
  setScheduledWorkItemPaused(args: Arg<ChatIpc["setScheduledWorkItemPaused"]>): Ret<ChatIpc["setScheduledWorkItemPaused"]>;
  runScheduledWorkNow(args: Arg<ChatIpc["runScheduledWorkNow"]>): Ret<ChatIpc["runScheduledWorkNow"]>;
  cancelScheduledWork(args: Arg<ChatIpc["cancelScheduledWork"]>): Ret<ChatIpc["cancelScheduledWork"]>;
  setScheduledWorkPaused(args: Arg<ChatIpc["setScheduledWorkPaused"]>): Ret<ChatIpc["setScheduledWorkPaused"]>;
  /** The home chat's events; returns the unsubscribe. */
  onEvent(listener: (envelope: AgentChatEventEnvelope) => void): () => void;
};

const CtoHomeBridgeContext = createContext<CtoHomeBridge | null>(null);

/** A scout page's bridge, for every CTO component under it (and the chat pane's learned rows). */
export function CtoHomeBridgeProvider({ bridge, children }: { bridge: CtoHomeBridge | null; children: React.ReactNode }) {
  return <CtoHomeBridgeContext.Provider value={bridge}>{children}</CtoHomeBridgeContext.Provider>;
}

/** True under a scout page: the CTO components there talk to a scout, not a project's CTO. */
export function useHasCtoHomeBridgeOverride(): boolean {
  return useContext(CtoHomeBridgeContext) != null;
}

function projectCtoBridge(pin: OpenProjectBinding): CtoHomeBridge {
  const cto = () => {
    const api = window.ade?.cto;
    if (!api) throw new Error("Home machine unreachable");
    return api;
  };
  const chat = () => window.ade.agentChat;
  return {
    key: `project:${pin.key}`,
    getMemory: () => cto().getMemory(pin),
    updateNotes: (args) => cto().updateNotes(args, pin),
    updateOpenWork: (args) => cto().updateOpenWork(args, pin),
    recallArchivedNote: (args) => cto().recallArchivedNote(args, pin),
    searchMemoryArchive: (args) => cto().searchMemoryArchive(args, pin),
    getSkill: (args) => cto().getSkill(args, pin),
    writeSkill: (args) => cto().writeSkill(args, pin),
    deleteSkill: (args) => cto().deleteSkill(args, pin),
    undoLearned: (args) => cto().undoLearned(args, pin),
    previewSystemPrompt: () => cto().previewSystemPrompt(undefined, pin),
    refreshContext: () => cto().refreshContext(pin),
    getSummary: (args) => chat().getSummary(args, pin),
    listScheduledWork: (args) => chat().listScheduledWork(args, pin),
    setScheduledWorkItemPaused: (args) => chat().setScheduledWorkItemPaused(args, pin),
    runScheduledWorkNow: (args) => chat().runScheduledWorkNow(args, pin),
    cancelScheduledWork: (args) => chat().cancelScheduledWork(args, pin),
    setScheduledWorkPaused: (args) => chat().setScheduledWorkPaused(args, pin),
    onEvent: (listener) => chat().onEvent(listener, pin),
  };
}

/**
 * The home bridge for a CTO component: the scout page's when one is around,
 * otherwise the project CTO's for `pin` (null while the home is unreachable).
 */
export function useCtoHomeBridge(pin: OpenProjectBinding | null): CtoHomeBridge | null {
  const override = useContext(CtoHomeBridgeContext);
  const hasCto = typeof window !== "undefined" && Boolean(window.ade?.cto);
  const pinKey = pin?.key ?? null;
  // Keyed on the pin's key: a rebuilt pin for the same machine is the same bridge.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const project = useMemo(() => (pin && hasCto ? projectCtoBridge(pin) : null), [pinKey, hasCto]);
  return override ?? project;
}
