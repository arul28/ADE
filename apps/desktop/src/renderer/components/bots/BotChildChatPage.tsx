import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowSquareOut, ChatCircle, SpinnerGap } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { captureError } from "../../../shared/sentry/capture";
import type { AgentChatSessionSummary, OpenProjectBinding } from "../../../shared/types";
import type { BotId } from "../../../shared/types/bots";
import { useAppStore } from "../../state/appStore";
import { useBot, useBotsLoad } from "../../state/botsStore";
import { navigateToAppTarget } from "../../lib/openExternal";
import { showToast } from "../app/toast/toastStore";
import { AgentChatPane } from "../chat/AgentChatPane";
import { ChipPrOpensInProjectContext, OnScoutsTabContext, projectInFrontIs } from "../chat/chatPrProjectOpen";
import { BOT_PAGE_ACCENT } from "../cto/ctoLook";
import "../cto/ctoPage.css";
import { ProviderLogo } from "../shared/ProviderLogos";
import { BotAvatar } from "./avatar/BotAvatar";
import { listBotChildren } from "./botAgentChatApi";
import { readBotChild, rememberBotChildren } from "./botChildChats";
import { useBotHome } from "./botHome";
import { useBotHomeProjectPin } from "./useBotHomeProjectPin";
import { botChatFallbackPath, botPath } from "./BotsPage";

/** How long the project copy may take to resolve before the old page takes over. */
const PIN_WAIT_MS = 5_000;

/**
 * Opens the scout's project copy on its home in front, then the chat in Work.
 * The copy is the chat's own (its machine, its project), never the tab's.
 */
async function openChatInWork(pin: OpenProjectBinding, sessionId: string, laneId: string | null): Promise<void> {
  const state = useAppStore.getState();
  if (pin.kind === "local") await state.switchProjectToPath(pin.rootPath);
  else await state.switchRemoteProject(pin.targetId, pin.projectId);
  // The person picked another project while this one opened: leave it be.
  if (!projectInFrontIs(pin)) return;
  const now = useAppStore.getState();
  if (now.isNewTabOpen) now.cancelNewTab();
  navigateToAppTarget({ kind: "chat", sessionId, laneId });
}

/**
 * A chat the scout started, read in the Scouts tab. It used to open in the
 * project-less chats page, which cannot see a project's chats: the title read
 * "New chat" and the pane stayed blank for up to a minute while it retried
 * "not found". It reads through the scout's project copy on its home instead
 * (the runtime the scout itself runs in, so already awake), draws the summary
 * the Activity tab listed at once, and says where you are with a way back to
 * the scout and a way to the same chat in its project's Work tab.
 */
export function BotChildChatPage({ botId, sessionId }: { botId: BotId; sessionId: string }) {
  const navigate = useNavigate();
  const bot = useBot(botId);
  const home = useBotHome(bot);
  const pin = useBotHomeProjectPin(bot ?? FALLBACK_BOT, home);
  const [summary, setSummary] = useState<AgentChatSessionSummary | null>(() => readBotChild(botId, sessionId));
  const [opening, setOpening] = useState(false);
  // The read below answered without this chat (ended since, or the read
  // failed): the bar stops saying it is loading; the pane reads the chat itself.
  const [summaryRead, setSummaryRead] = useState(false);

  // Opened from a link or a restore, with no Activity list read yet: read it once.
  const target = home.live ? home.target : null;
  useEffect(() => {
    if (summary || !target) return undefined;
    let cancelled = false;
    void listBotChildren(botId, target)
      .then((rows) => {
        rememberBotChildren(botId, rows);
        if (!cancelled) setSummary(rows.find((row) => row.sessionId === sessionId) ?? null);
      })
      .catch((error: unknown) => {
        console.warn("[scouts] reading the scout's chats for the chat bar failed", error);
        captureError(error, { level: "warning", handled: true, fingerprint: ["scout-child-chat", "list-children"] });
      })
      .finally(() => {
        if (!cancelled) setSummaryRead(true);
      });
    return () => { cancelled = true; };
    // Keyed on the home's key, not the rebuilt target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, home.key, sessionId, summary]);

  // No pin reaches this chat: another kind of scout (its chats live in its
  // home's scouts space): the project-less chats page, at once. A live home
  // whose project copy does not answer: the same, after a wait. A resting
  // DAEX Cloud home stays here: that page cannot read a project's chat, and
  // the pin (and the chat) arrive once the home is back.
  const machineId = home.target?.machineId ?? null;
  const fallbackNow = Boolean(bot) && bot?.kind !== "cto";
  useEffect(() => {
    if (pin || !machineId) return undefined;
    const fallback = () => navigate(botChatFallbackPath(machineId, sessionId), { replace: true });
    if (fallbackNow) {
      fallback();
      return undefined;
    }
    if (!home.live) return undefined;
    const timer = window.setTimeout(fallback, PIN_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [fallbackNow, home.live, machineId, navigate, pin, sessionId]);

  // A scout that is not on the account (deleted, a stale link): its own page
  // says so.
  const { load: botsLoad } = useBotsLoad();
  useEffect(() => {
    if (!bot && botsLoad === "ready") navigate(botPath(botId), { replace: true });
  }, [bot, botId, botsLoad, navigate]);

  const presentation = useMemo(() => ({
    mode: "standard" as const,
    title: summary?.title?.trim() || "Chat",
    assistantLabel: summary?.title?.trim() || BRAND.NAME,
  }), [summary?.title]);

  if (!bot) return null;
  const title = summary?.title?.trim() || null;
  const projectName = pin?.displayName?.trim() || bot.project?.name?.trim() || null;
  const where = projectName ? `in ${projectName}` : `started by ${bot.name}`;

  const openInWork = () => {
    if (!pin || opening) return;
    setOpening(true);
    void openChatInWork(pin, sessionId, summary?.laneId ?? null)
      .catch((error: unknown) => {
        showToast({
          tone: "error",
          title: `Couldn't open ${projectName ?? "the project"}`,
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => setOpening(false));
  };

  return (
    <div
      className="ade-cto-page ade-bot-child"
      style={{ "--cto-accent": BOT_PAGE_ACCENT } as React.CSSProperties}
      data-testid="bot-child-chat"
    >
      {/* The scout page's header, kept: same grid, height and centred pill, so
          nothing moves going from the scout to its chat and back. */}
      <div className="ade-cto-header ade-bot-viewing-bar" role="region" aria-label="Viewing a scout's chat">
        <button
          type="button"
          className="ade-bot-viewing-btn ade-bot-viewing-back"
          onClick={() => navigate(botPath(botId))}
          aria-label={`Back to ${bot.name}`}
          title={`Back to ${bot.name}`}
        >
          <ArrowLeft size={13} aria-hidden />
          <BotAvatar look={bot.look} size={18} />
          <span className="ade-bot-viewing-btn-label">{bot.name}</span>
        </button>
        <div className="ade-cto-pill ade-bot-viewing-pill" title={title ? `${title}${projectName ? `, in ${projectName}` : ""}` : undefined}>
          <span className="ade-bot-viewing-mark" aria-hidden>
            {summary?.provider ? <ProviderLogo family={summary.provider} size={14} /> : <ChatCircle size={13} />}
          </span>
          <span className="ade-cto-pill-name ade-bot-viewing-title">{title ?? (summaryRead ? "Chat" : "Loading the chat…")}</span>
          <span className="ade-cto-pill-status ade-bot-viewing-where">{where}</span>
        </div>
        {pin ? (
          <button
            type="button"
            className="ade-bot-viewing-btn ade-bot-viewing-open"
            onClick={openInWork}
            disabled={opening}
            aria-label={projectName ? `Open this chat in ${projectName}'s Work tab` : "Open this chat in its project's Work tab"}
            title={projectName ? `Open this chat in ${projectName}'s Work tab` : "Open this chat in its project's Work tab"}
          >
            <span className="ade-bot-viewing-btn-label">Open in Work</span>
            {opening ? <SpinnerGap size={13} className="animate-spin" aria-hidden /> : <ArrowSquareOut size={13} aria-hidden />}
          </button>
        ) : <span />}
      </div>
      <div className="ade-bot-child-pane">
        {pin ? (
          // A scout's transcript on the Scouts tab: PR links open the PR's
          // project, other pages the system browser (no browser pane here).
          <ChipPrOpensInProjectContext.Provider value>
            <OnScoutsTabContext.Provider value>
              <AgentChatPane
                key={`${pin.key}:${sessionId}`}
                laneId={summary?.laneId ?? null}
                runtimePin={pin}
                lockSessionId={sessionId}
                lockSessionProvider={summary?.provider ?? null}
                initialSessionSummary={summary}
                hideSessionTabs
                hideWorkspaceChrome
                hideSurfaceHeader
                hideLaneToolDrawers
                presentation={presentation}
              />
            </OnScoutsTabContext.Provider>
          </ChipPrOpensInProjectContext.Provider>
        ) : (
          <div className="ade-bot-child-waiting" role="status">
            <SpinnerGap size={18} className="animate-spin" aria-hidden />
            <span>
              {home.offline
                ? `${bot.name}'s computer is offline. This chat opens once it is back.`
                : home.resting
                  ? `This chat opens once ${bot.name} is working again.`
                  : !machineId
                    ? `This chat opens once ${bot.name} has a computer.`
                    : "Opening the chat…"}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

// `useBotHomeProjectPin` needs a scout; before the registry answers it gets one with no project.
const FALLBACK_BOT = { kind: "bot", project: null } as unknown as Parameters<typeof useBotHomeProjectPin>[0];
