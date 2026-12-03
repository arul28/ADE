import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isBotId, type BotId } from "../../../shared/types/bots";
import { botsSnapshot, refreshBots, useBotsById, useBotsLoad } from "../../state/botsStore";
import { PersonalChatsPage, type AdoptedChat, type MakeScoutRequest } from "../personalChats/PersonalChatsPage";
import { machineScopedId } from "../../state/foreignMachineReads";
import { BotRailList, type BotRailPinnedChats } from "./BotRailList";
import { forgetBotsTabPath, readBotsTabPath, rememberBotsTabPath } from "./botsTabMemory";
import "./bots.css";

const BotPage = React.lazy(() => import("./BotPage").then((m) => ({ default: m.BotPage })));
const BotChildChatPage = React.lazy(() => import("./BotChildChatPage").then((m) => ({ default: m.BotChildChatPage })));
const NewBotSheet = React.lazy(() => import("./NewBotSheet").then((m) => ({ default: m.NewBotSheet })));

/** What a `/bots…` path asks for. */
export type BotsRoute =
  | { kind: "chats" }
  | { kind: "chat"; machineId: string; sessionId: string }
  | { kind: "bot"; botId: BotId; settings: boolean; section: string | null }
  /** A chat the scout started, opened from its Activity (`BotChildChatPage`). */
  | { kind: "botChat"; botId: BotId; sessionId: string };

export function parseBotsRoute(pathname: string): BotsRoute {
  const parts = pathname.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  if (parts[0] !== "bots") return { kind: "chats" };
  if (parts[1] === "chat" && parts[2] && parts[3]) return { kind: "chat", machineId: parts[2], sessionId: parts[3] };
  if (parts[1] && isBotId(parts[1]) && parts[2] === "chat" && parts[3]) {
    return { kind: "botChat", botId: parts[1], sessionId: parts[3] };
  }
  if (parts[1] && isBotId(parts[1])) {
    return { kind: "bot", botId: parts[1], settings: parts[2] === "settings", section: parts[2] === "settings" ? parts[3] ?? null : null };
  }
  return { kind: "chats" };
}

export function botPath(botId: BotId, settings?: boolean | string): string {
  const base = `/bots/${encodeURIComponent(botId)}`;
  if (!settings) return base;
  return typeof settings === "string" ? `${base}/settings/${encodeURIComponent(settings)}` : `${base}/settings`;
}

/** `/bots/<botId>/chat/<sessionId>`: a chat the scout started, opened from its Activity. */
export function botChatPath(botId: BotId, sessionId: string): string {
  return `${botPath(botId)}/chat/${encodeURIComponent(sessionId)}`;
}

/** The project-less chats page's place for a chat; for a scout whose chats no pin reaches. */
export function botChatFallbackPath(machineId: string, sessionId: string): string {
  return `/bots/chat/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`;
}

/**
 * The Scouts tab: one rail (every scout on the account, then the chats with
 * no project, one search and one New), and beside it the chat or the scout
 * that is open. It replaces the project-less Chats tab (`/chats` redirects
 * here), so the chats part is that page, embedded.
 */
export function BotsPage({ standalone = false }: { standalone?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const route = useMemo(() => parseBotsRoute(location.pathname), [location.pathname]);
  const [sheetOpen, setSheetOpen] = useState(false);
  // "Make this a scout" on a chat: the sheet opens for that chat.
  const [adopt, setAdopt] = useState<MakeScoutRequest | null>(null);
  // Chats that became scouts in this window: they leave the chat list at once.
  const [adopted, setAdopted] = useState<readonly AdoptedChat[]>([]);
  // A scout made in this window plays its birth entrance once, when its page opens.
  const [bornId, setBornId] = useState<BotId | null>(null);

  // Coming back to the tab (plain `/bots` from another tab): the scout or chat
  // that was open, unless that scout is gone. Before paint, so the chats home
  // never flashes. Afterwards every move inside the tab is noted.
  const restoredRef = useRef(false);
  const enteredRef = useRef(false);
  useLayoutEffect(() => {
    if (!enteredRef.current) {
      enteredRef.current = true;
      const saved = readBotsTabPath();
      if (saved && location.pathname === "/bots" && !location.search) {
        const savedRoute = parseBotsRoute(saved.split("?", 1)[0] ?? "");
        const known = botsSnapshot();
        if ((savedRoute.kind === "bot" || savedRoute.kind === "botChat") && known.load === "ready" && !known.byId.has(savedRoute.botId)) {
          forgetBotsTabPath();
        } else {
          restoredRef.current = true;
          navigate(saved, { replace: true });
          return;
        }
      }
    }
    rememberBotsTabPath(location.pathname, location.search);
  }, [location.pathname, location.search, navigate]);
  // A restored scout deleted meanwhile (the registry read lands after the
  // return): the normal Scouts page, not "isn't on your account".
  const botsById = useBotsById();
  const { load: botsLoad } = useBotsLoad();
  useEffect(() => {
    if (!restoredRef.current || (route.kind !== "bot" && route.kind !== "botChat") || botsLoad !== "ready") return;
    restoredRef.current = false;
    if (botsById.has(route.botId)) return;
    forgetBotsTabPath();
    navigate("/bots", { replace: true });
  }, [botsById, botsLoad, navigate, route]);

  // The tab opened: read the registry again. On the hosted web client this is
  // how a "needs you" raised on another machine shows up.
  useEffect(() => {
    void refreshBots();
  }, []);

  // `/bots?new=1` (the command palette's "New scout") opens the sheet once.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("new") !== "1") return;
    setSheetOpen(true);
    params.delete("new");
    const rest = params.toString();
    navigate({ pathname: location.pathname, search: rest ? `?${rest}` : "" }, { replace: true });
  }, [location.pathname, location.search, navigate]);

  const openBot = useCallback((id: BotId) => navigate(botPath(id)), [navigate]);
  const selectedBotId = route.kind === "bot" || route.kind === "botChat" ? route.botId : null;
  const railTop = useCallback(
    (query: string, pinnedChats: BotRailPinnedChats) => (
      <BotRailList query={query} selectedBotId={selectedBotId} onOpen={openBot} pinnedChats={pinnedChats} />
    ),
    [openBot, selectedBotId],
  );
  const onChatOpened = useCallback(() => {
    if (location.pathname !== "/bots") navigate("/bots");
  }, [location.pathname, navigate]);

  const content = route.kind === "bot" ? (
    <Suspense fallback={null}>
      <BotPage
        key={route.botId}
        botId={route.botId}
        settings={route.settings}
        section={route.section}
        born={bornId === route.botId}
        onBornShown={() => setBornId(null)}
      />
    </Suspense>
  ) : route.kind === "botChat" ? (
    <Suspense fallback={null}>
      <BotChildChatPage key={`${route.botId}:${route.sessionId}`} botId={route.botId} sessionId={route.sessionId} />
    </Suspense>
  ) : null;

  return (
    <>
      <PersonalChatsPage
        standalone={standalone}
        basePath="/bots"
        railTop={railTop}
        content={content}
        onChatOpened={onChatOpened}
        onNewBot={() => { setAdopt(null); setSheetOpen(true); }}
        onMakeScout={(chat) => { setAdopt(chat); setSheetOpen(true); }}
        adopted={adopted}
        openChat={route.kind === "chat" ? { machineId: route.machineId, sessionId: route.sessionId } : null}
      />
      {sheetOpen ? (
        <Suspense fallback={null}>
          <NewBotSheet
            key={adopt ? machineScopedId(adopt.machineId, adopt.sessionId) : "new"}
            adopt={adopt}
            onClose={() => { setSheetOpen(false); setAdopt(null); }}
            onMade={(id) => {
              if (adopt) setAdopted((current) => [...current, { rowId: machineScopedId(adopt.machineId, adopt.sessionId), botId: id }]);
              setSheetOpen(false);
              setAdopt(null);
              setBornId(id);
              navigate(botPath(id));
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
