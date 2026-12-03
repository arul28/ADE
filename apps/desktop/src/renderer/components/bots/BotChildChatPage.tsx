import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowSquareOut, SpinnerGap } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type { AgentChatSessionSummary, OpenProjectBinding } from "../../../shared/types";
import type { BotId } from "../../../shared/types/bots";
import { useAppStore } from "../../state/appStore";
import { useBot } from "../../state/botsStore";
import { navigateToAppTarget } from "../../lib/openExternal";
import { showToast } from "../app/toast/toastStore";
import { AgentChatPane } from "../chat/AgentChatPane";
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

  // Opened from a link or a restore, with no Activity list read yet: read it once.
  const target = home.live ? home.target : null;
  useEffect(() => {
    if (summary || !target) return undefined;
    let cancelled = false;
    void listBotChildren(botId, target).then((rows) => {
      rememberBotChildren(botId, rows);
      if (!cancelled) setSummary(rows.find((row) => row.sessionId === sessionId) ?? null);
    }).catch(() => undefined);
    return () => { cancelled = true; };
    // Keyed on the home's key, not the rebuilt target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, home.key, sessionId, summary]);

  // No copy of the project on the scout's home answers (another scout kind,
  // a checkout not listed yet): the old page, after a short wait.
  const machineId = home.target?.machineId ?? null;
  useEffect(() => {
    if (pin || !home.live || !machineId) return undefined;
    const timer = window.setTimeout(() => navigate(botChatFallbackPath(machineId, sessionId), { replace: true }), PIN_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [home.live, machineId, navigate, pin, sessionId]);

  const presentation = useMemo(() => ({
    mode: "standard" as const,
    title: summary?.title?.trim() || "Chat",
    assistantLabel: summary?.title?.trim() || BRAND.NAME,
  }), [summary?.title]);

  if (!bot) return null;
  const title = summary?.title?.trim() || null;
  const projectName = pin?.displayName?.trim() || bot.project?.name?.trim() || null;
  const where = projectName ? `Viewing a chat in ${projectName}` : `Viewing a chat ${bot.name} started`;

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
    <div className="ade-bot-child" data-testid="bot-child-chat">
      <div className="ade-bot-viewing-bar" role="region" aria-label="Viewing a scout's chat">
        <button
          type="button"
          className="ade-bot-viewing-back"
          onClick={() => navigate(botPath(botId))}
          title={`Back to ${bot.name}`}
        >
          <ArrowLeft size={13} weight="bold" aria-hidden />
          <BotAvatar look={bot.look} size={18} />
          <span>Back to {bot.name}</span>
        </button>
        <div className="ade-bot-viewing-text">
          <span className="ade-bot-viewing-title" title={title ?? undefined}>{title ?? "Loading the chat…"}</span>
          <span className="ade-bot-viewing-where">{where}</span>
        </div>
        {pin ? (
          <button
            type="button"
            className="ade-bot-viewing-open"
            onClick={openInWork}
            disabled={opening}
            title={projectName ? `Open this chat in ${projectName}'s Work tab` : "Open this chat in its project's Work tab"}
          >
            {opening ? <SpinnerGap size={13} className="animate-spin" aria-hidden /> : <ArrowSquareOut size={13} aria-hidden />}
            <span>Open in Work</span>
          </button>
        ) : null}
      </div>
      <div className="ade-bot-child-pane">
        {pin ? (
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
        ) : (
          <div className="ade-bot-child-waiting" role="status">
            <SpinnerGap size={18} className="animate-spin" aria-hidden />
            <span>{home.offline ? `${bot.name}'s computer is offline. This chat opens once it is back.` : "Opening the chat…"}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// `useBotHomeProjectPin` needs a scout; before the registry answers it gets one with no project.
const FALLBACK_BOT = { kind: "bot", project: null } as unknown as Parameters<typeof useBotHomeProjectPin>[0];
