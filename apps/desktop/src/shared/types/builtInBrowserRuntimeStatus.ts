/**
 * The read-only browser snapshot the runtime daemon itself may read.
 *
 * The daemon's Work-tools aggregator is not an agent: it is the process that
 * renders the Tools pane for iOS and the hosted web client, and it reads this
 * deliberately narrow shape instead of one chat's view.
 *
 * What is here is what the Tools pane shows: which tabs exist, who owns them,
 * and whether one is recording or handed off. What is NOT here — no cookies,
 * no observation bytes, no network log, no screenshot, no page content, and no
 * way to act on a tab — is what a phone mirroring the pane has no use for.
 */
import type { BuiltInBrowserAgentPresence, BuiltInBrowserHttpAuthChallenge } from "./builtInBrowser";

export type BuiltInBrowserRuntimeTabStatus = {
  id: string;
  url: string | null;
  title: string | null;
  ownerLaneId: string | null;
  ownerChatSessionId: string | null;
  /** Booleanized: the recording's file path and frame buffer stay in Electron. */
  recording: boolean;
  handoff: {
    reason: string | null;
    previousOwner: {
      laneId: string | null;
      chatSessionId: string | null;
    };
  } | null;
  /** An HTTP sign-in the page waits on (no credentials). Absent on an older desktop. */
  pendingHttpAuth?: BuiltInBrowserHttpAuthChallenge | null;
};

export type BuiltInBrowserRuntimeStatus = {
  activeTabId: string | null;
  tabs: BuiltInBrowserRuntimeTabStatus[];
  /**
   * Set when the desktop is attached to this machine but cannot answer for the
   * project the asking daemon serves. `tabs` is empty whenever this is set.
   *
   * The alternative — answering out of whatever window is frontmost — is worse
   * than answering nothing: it hides the asking project's tabs and renders
   * another project's tab titles and URLs on a phone bound to this one.
   *
   * The two cases are kept apart because they carry opposite instructions
   * (`workToolsUnavailableMessage` in `shared/types/workTools.ts` words both):
   * `desktop_not_attached_for_project` means no window on this machine has the
   * project open, while `browser_pane_not_opened` means one does and its
   * Browser pane has simply never been used — telling that user to open a
   * project that is already open sends them chasing the wrong thing.
   */
  unavailable: "desktop_not_attached_for_project" | "browser_pane_not_opened" | null;
  /**
   * Chats driving the browser right now, scoped to the asking daemon's project.
   *
   * Optional because it is version skew, not absence: a daemon that outruns the
   * desktop build serving this socket gets a status with no presence field at
   * all, and "this desktop cannot tell me" must read as "nobody is browsing"
   * rather than crash the Work-tools mirror. Absent and empty therefore mean the
   * same thing here, which is why nothing downstream distinguishes them.
   */
  presence?: BuiltInBrowserAgentPresence[];
};

/** Bridge method name for {@link BuiltInBrowserRuntimeStatus}. */
export const BUILT_IN_BROWSER_RUNTIME_STATUS_METHOD = "getStatusForRuntime";
