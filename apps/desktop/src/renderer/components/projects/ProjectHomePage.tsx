import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowClockwise, Bell, ChatCircleDots, CirclesThree, GitBranch, ListChecks, NotePencil, Plus, SlidersHorizontal } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import { newClientSendId } from "../../../shared/adeCloud/chatQueue";
import { checkoutSlotId, THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import type { RepositoryCopy, RepositoryTab } from "../../../shared/repositoryTab";
import type { AgentChatSessionSummary, LaneSummary, OpenProjectBinding, PrSummary } from "../../../shared/types";
import { isAdeCloudBinding } from "../../../shared/adeCloud/binding";
import { callEachMachine, useActiveRepositoryTab, useTabCopyPin } from "../../state/repositoryScope";
import { useRepositoryCopies } from "../../state/useRepositoryCopies";
import { selectActiveProjectStateKey, useAppStore } from "../../state/appStore";
import { accountReadStamp } from "../../state/accountScopedStorage";
import { isReadStillOwned, useAccountOwnedDropEpoch } from "../../state/accountOwnedCaches";
import { isWebClientMode } from "../../lib/webClientMode";
import { requestIssueCreate } from "../../lib/issueCreateRequests";
import { requestLinearPaneOpen } from "../../lib/linearIssueQuickViewNavigation";
import { openStartChatDraft } from "../../lib/workDraft";
import { HomeAction } from "./ProjectWelcomeHome";
import { openChatInWork } from "../../lib/workSessionRequests";
import { openLaneOnMachinePath } from "../../lib/laneNavigation";
import { originUrlForBinding } from "../lanes/laneMachines";
import { openExternalUrl } from "../../lib/openExternal";
import { shouldRefreshSessionListForChatEvent } from "../../lib/chatSessionEvents";
import { WorkToolPickerBackdrop } from "../terminals/WorkToolPickerBackdrop";
import { useCtoBot } from "../bots/avatar/botLookRegistry";
import { useBotHome } from "../bots/botHome";
import { botPath } from "../bots/BotsPage";
import { createBotAgentChatApi } from "../bots/botAgentChatApi";
import { collapseChatTranscriptEvents } from "../chat/chatTranscriptRows";
import { WelcomeCardHead } from "./ProjectWelcomeSidePanels";
import { HomeWidgetGrid, type WidgetRenderContext } from "../home/HomeWidgetGrid";
import { homeCardAppearanceStyle, useHomeLayoutStore, type HomeLayoutItem } from "../home/homeLayout";
import { Dialog } from "../ui/dialog";
import { mergeProjectHomeIssues, type ProjectHomeIssue, type ProjectHomeReport } from "./projectHomeData";
import "./ProjectWelcomePage.css";
import "./projectHome.css";

const CLOUD_SCOPE = "cloud";
const ALL_SCOPE = "all";
const MAX_ROWS = 60;
const PROJECT_WIDGETS: readonly HomeLayoutItem[] = [
  { id: "issues", type: "projectIssues", size: "m" },
  { id: "attention", type: "projectAttention", size: "s" },
  { id: "active", type: "projectActive", size: "s" },
  { id: "copies", type: "projectCopies", size: "s" },
  { id: "cto", type: "projectCto", size: "s" },
];
const PROJECT_WIDGETS_WITHOUT_CTO = PROJECT_WIDGETS.filter(({ type }) => type !== "projectCto");

function preference(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function savePreference(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* Private browsing can refuse storage. */ }
}

async function readReport(pin: OpenProjectBinding): Promise<ProjectHomeReport> {
  const results = await Promise.allSettled([
    window.ade.lanes.list({ includeStatus: false, includeArchived: false }, pin),
    window.ade.agentChat.list({ includeArchived: false }, pin),
    window.ade.prs.listAll(pin),
  ]);
  const [lanes, chats, prs] = results;
  function value<T>(result: PromiseSettledResult<T[]>): T[] | null {
    return result.status === "fulfilled" && Array.isArray(result.value) ? result.value : null;
  }
  return { pin, lanes: value<LaneSummary>(lanes), chats: value<AgentChatSessionSummary>(chats), prs: value<PrSummary>(prs), asOf: Date.now() };
}

function reportComplete(report: ProjectHomeReport): boolean {
  return report.lanes != null && report.chats != null && report.prs != null;
}

function useProjectReports(pins: OpenProjectBinding[], retry: number) {
  const pinKey = pins.map(({ key }) => key).join("\n");
  const [result, setResult] = useState<{ pinKey: string; retry: number; reports: ProjectHomeReport[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const account = accountReadStamp();
    const timers = new Map<string, number>();
    const dirty = new Map<string, OpenProjectBinding>();
    const latest = new Map<string, number>();
    const byKey = new Map<string, ProjectHomeReport>();
    let initialComplete = false;
    function publish() {
      if (!cancelled && initialComplete) {
        const reports = pins.flatMap((pin) => {
          const report = byKey.get(pin.key);
          return report && isReadStillOwned(pin.key, account) ? [report] : [];
        });
        setResult({ pinKey, retry, reports });
      }
    }
    async function load(targets: OpenProjectBinding[], initial = false) {
      const requests = new Map(targets.map((pin) => [pin.key, (latest.get(pin.key) ?? 0) + 1]));
      for (const [key, request] of requests) latest.set(key, request);
      const rows = await callEachMachine(targets, readReport);
      if (cancelled) return;
      for (const row of rows) {
        if (latest.get(row.pin.key) !== requests.get(row.pin.key)) continue;
        byKey.set(row.pin.key, row.ok ? row.value : { pin: row.pin, lanes: null, chats: null, prs: null, asOf: Date.now() });
      }
      if (initial) initialComplete = true;
      publish();
    }
    function queue(pin: OpenProjectBinding) {
      if (document.visibilityState !== "visible") {
        dirty.set(pin.key, pin);
        return;
      }
      if (timers.has(pin.key)) return;
      timers.set(pin.key, window.setTimeout(() => {
        timers.delete(pin.key);
        if (document.visibilityState === "visible") void load([pin]);
        else dirty.set(pin.key, pin);
      }, 400));
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "visible" || !dirty.size) return;
      const targets = [...dirty.values()];
      dirty.clear();
      void load(targets);
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const subscriptions = pins.flatMap((pin) => [
      window.ade.agentChat.onEvent?.((event) => { if (shouldRefreshSessionListForChatEvent(event)) queue(pin); }, pin),
      window.ade.prs.onEvent?.(() => queue(pin), pin),
      window.ade.sessions.onChanged?.(() => queue(pin), pin),
    ]);
    void load(pins, true);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      for (const timer of timers.values()) window.clearTimeout(timer);
      for (const unsubscribe of subscriptions) unsubscribe?.();
    };
    // A rebuilt pin for the same checkout must not repeat the read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey, retry]);
  return result?.pinKey === pinKey && result.retry === retry ? result.reports : null;
}

function useCloudReport(origin: string | null, retry: number) {
  const [result, setResult] = useState<{ origin: string; retry: number; lanes: number | null; checkedAt: number | null } | null>(null);
  useEffect(() => {
    const read = window.ade?.adeCloud?.projectOverview;
    if (!origin || !read) return;
    let cancelled = false;
    const account = accountReadStamp();
    void read({ origin }).then((overview) => {
      if (!cancelled && isReadStillOwned(origin, account)) setResult({ origin, retry, lanes: overview?.lanes.length ?? null, checkedAt: overview?.checkedAt ?? null });
    }, () => {
      if (!cancelled && isReadStillOwned(origin, account)) setResult({ origin, retry, lanes: null, checkedAt: null });
    });
    return () => { cancelled = true; };
  }, [origin, retry]);
  return result?.origin === origin && result.retry === retry ? result : null;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="ade-home-empty">{children}</p>;
}

function issueStatusText(issue: ProjectHomeIssue): string {
  if (issue.due === undefined) return "Deadline unavailable";
  if (issue.due === null) return "Undated";
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return issue.due < today && !issue.completed ? "Overdue" : issue.due === today ? "Today" : issue.due > today ? "Upcoming" : "Due";
}

function IssueRow({ issue, checkoutFor }: { issue: ProjectHomeIssue; checkoutFor: (pin: OpenProjectBinding) => string }) {
  const navigate = useNavigate();
  return <li className="kit-row ade-project-home-issue">
    <button type="button" className="ade-project-home-link" disabled={!issue.url} onClick={() => { if (issue.url) void openExternalUrl(issue.url); }}>
      <span className="ade-project-home-subtitle">{issue.label}</span> {issue.title}
    </button>
    <span className="ade-project-home-subtitle">{issue.assignee ?? "Unassigned"} · {issue.status} · {issueStatusText(issue)}{issue.due ? ` · ${issue.due}` : ""}</span>
    <div className="ade-project-home-related">
      {issue.lanes.map(({ lane, pin, key }) => <button type="button" className="kit-card-head-action" key={key} onClick={() => navigate(openLaneOnMachinePath(lane.id, checkoutFor(pin)))}>{lane.name}</button>)}
      {issue.prs.map((pr) => <button type="button" className="kit-card-head-action" key={pr.githubUrl} onClick={() => void openExternalUrl(pr.githubUrl)}>PR #{pr.githubPrNumber}</button>)}
    </div>
  </li>;
}

function ProjectIssues({ issues, machine, loading, hasCheckouts, available, retry, checkoutFor }: {
  issues: ProjectHomeIssue[]; machine: string; loading: boolean; hasCheckouts: boolean; available: boolean; retry: () => void;
  checkoutFor: (pin: OpenProjectBinding) => string;
}) {
  const [boardOpen, setBoardOpen] = useState(false);
  const [linkedOnly, setLinkedOnly] = useState(false);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const scoped = linkedOnly && machine !== ALL_SCOPE ? issues.filter((issue) => issue.lanes.some((lane) => lane.machineId === machine)) : issues;
  const statuses = [...new Set(scoped.map((issue) => issue.status))].sort();
  const selectedStatus = statuses.includes(status) ? status : "";
  const search = query.trim().toLocaleLowerCase();
  const shown = scoped.filter((issue) => (!selectedStatus || issue.status === selectedStatus)
    && (!search || [issue.label, issue.title, issue.assignee].some((text) => text?.toLocaleLowerCase().includes(search))));
  const columns = new Map<string, ProjectHomeIssue[]>();
  for (const issue of boardOpen ? shown : []) {
    const group = `${issue.tracker}: ${issue.status}`;
    columns.set(group, [...(columns.get(group) ?? []), issue]);
  }
  return <section className="kit-card ade-home-card">
    <WelcomeCardHead icon={ListChecks} title="Issues" count={available ? shown.length : null}
      action={shown.length ? { label: "Board", onClick: () => setBoardOpen(true) } : !loading && hasCheckouts && !available ? { label: "Retry", onClick: retry } : null} />
    <div className="ade-project-issue-actions">
      <button className="kit-card-head-action" type="button" onClick={requestLinearPaneOpen}>Browse Linear issues</button>
      <button className="kit-card-head-action" type="button" onClick={() => requestIssueCreate({ provider: "linear" })}>
        <Plus size={12} aria-hidden /> New Linear issue
      </button>
    </div>
    {scoped.length > 0 && <div className="ade-project-issue-filters">
      <input type="search" aria-label="Search linked issues by title, identifier or assignee" placeholder="Find an issue…" value={query} onChange={(event) => setQuery(event.target.value)} />
      <select aria-label="Filter linked issues by status" value={selectedStatus} onChange={(event) => setStatus(event.target.value)}>
        <option value="">All statuses</option>{statuses.map((name) => <option key={name}>{name}</option>)}
      </select>
    </div>}
    {machine !== ALL_SCOPE ? <label className="ade-project-home-filter"><input type="checkbox" checked={linkedOnly} onChange={(event) => setLinkedOnly(event.target.checked)} /> Linked to work on this machine</label> : null}
    {!shown.length ? <Empty>{loading ? "Loading linked issues…" : scoped.length ? "No issues match these filters." : available ? "No linked issues yet."
      : hasCheckouts ? "Couldn’t load linked issues for this project." : "Connect a checkout to see its linked issues."}</Empty>
      : <div className="kit-card-body ade-project-home-scroll" data-flush="true">
      <ul className="ade-project-home-list">{shown.slice(0, MAX_ROWS).map((issue) => <IssueRow key={issue.key} issue={issue} checkoutFor={checkoutFor} />)}</ul>
      {shown.length > MAX_ROWS ? <button className="kit-card-head-action" type="button" onClick={() => setBoardOpen(true)}>View all {shown.length} issues</button> : null}
    </div>}
    <Dialog open={boardOpen} onOpenChange={setBoardOpen} title="Issue board" size="lg">
      <div className="ade-project-home-board">
      {[...columns].map(([column, items]) => <section key={column} className="kit-card">
        <h3 className="kit-card-head">{column}</h3>
        <ul className="kit-card-body ade-project-home-list">{items.map((issue) => <IssueRow key={issue.key} issue={issue} checkoutFor={checkoutFor} />)}</ul>
      </section>)}
      </div>
    </Dialog>
  </section>;
}

/** The project owns the draft even if the widget moves into the overflow dialog. */
function useProjectCtoCard(origin: string | null, shown: boolean) {
  const navigate = useNavigate();
  const bot = useCtoBot(origin);
  const home = useBotHome(bot, shown && Boolean(bot));
  const sessionId = bot?.status?.sessionId ?? null;
  const botId = bot?.id ?? null;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [readError, setReadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const busy = useRef(false);
  const sendId = useRef<{ text: string; id: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; at: string } | null>(null);
  const api = useMemo(() => botId ? createBotAgentChatApi(botId, { target: home.target, machineKey: home.machineKey, resting: home.resting, sessionId }) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [botId, home.key, sessionId]);
  useEffect(() => {
    setMessage(null);
  }, [botId, sessionId]);
  useEffect(() => {
    setReadError(false);
    if (!shown || !api || !sessionId || (!home.live && !home.resting)) return;
    let cancelled = false;
    const account = accountReadStamp();
    void api.getEventHistory({ sessionId, maxEvents: 160, maxBytes: 96 * 1024 }, null as never).then(({ events, sessionFound }) => {
      if (cancelled || !isReadStillOwned(origin, account)) return;
      if (sessionFound === false) { setReadError(true); return; }
      const visible = events.filter(({ provenance }) => !provenance?.providerParentAgentId && provenance?.role !== "worker" && provenance?.role !== "user");
      const latest = collapseChatTranscriptEvents(visible).findLast(({ event }) =>
        event.type === "text" && event.phase !== "commentary" && event.text.trim());
      if (latest?.event.type === "text") setMessage({ text: latest.event.text.slice(0, 420), at: latest.timestamp });
    }, () => { if (!cancelled && isReadStillOwned(origin, account)) setReadError(true); });
    return () => { cancelled = true; };
  }, [api, home.live, home.resting, sessionId, bot?.status?.lastReplySeq, origin, retry, shown]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !bot || !api || busy.current || (!home.resting && !home.target)) return;
    const receipt = sendId.current?.text === text ? sendId.current : { text, id: newClientSendId() };
    sendId.current = receipt;
    busy.current = true;
    setSending(true);
    setError(false);
    try {
      let thread = sessionId;
      if (home.live && home.target) {
        const created = await window.ade.bots.call<{ sessionId?: string; id?: string }>({
          botId: bot.id,
          method: "ensureSession",
          args: { modelId: bot.brain?.modelId, reasoningEffort: bot.brain?.reasoningEffort },
        }, home.target);
        thread = created?.sessionId ?? created?.id ?? null;
        if (!thread) throw new Error("The CTO conversation couldn't open.");
      }
      await api.send({ sessionId: thread ?? "", text, clientSendId: receipt.id }, null as never);
      setDraft((current) => current.trim() === text ? "" : current);
      sendId.current = null;
    } catch {
      setError(true);
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  return <section className="kit-card ade-home-card">
    <WelcomeCardHead icon={ChatCircleDots} title="CTO" action={bot ? { label: "Open conversation", onClick: () => navigate(botPath(bot.id)) } : null} />
    <div className="kit-card-body ade-project-home-cto">
      {bot ? <>
        {readError ? <div>Couldn’t load the saved reply. <button className="kit-card-head-action" type="button" onClick={() => setRetry(retry + 1)}>Retry</button></div>
          : message ? <><p>{message.text}</p><time dateTime={message.at}>{new Date(message.at).toLocaleString()}</time></>
            : <p>Ask your CTO about this project.</p>}
        <form onSubmit={(event) => void send(event)}>
          <input aria-label="Quick reply to the CTO" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={4000} placeholder="Quick reply" />
          <button className="ade-home-action" type="submit" disabled={sending || !draft.trim() || (!home.target && !home.resting)}>{sending ? "Sending…" : "Send"}</button>
        </form>
        {error ? <p role="alert">Couldn’t send the reply. Your draft is still here.</p> : null}
      </> : <div className="ade-home-empty">
        <p>Set up a CTO to ask about this repository.</p>
        <button type="button" className="ade-home-action" onClick={() => navigate("/cto")}>Set up CTO</button>
      </div>}
    </div>
  </section>;
}

export function ProjectHomePage({ active }: { active: boolean }) {
  const tab = useActiveRepositoryTab();
  const accountEpoch = useAccountOwnedDropEpoch();
  if (!active || !tab) return null;
  return <ProjectHome key={`${accountEpoch}:${tab.id}`} tab={tab} />;
}

function ProjectHome({ tab }: { tab: RepositoryTab }) {
  const theme = useAppStore((state) => state.theme);
  const projectKey = useAppStore(selectActiveProjectStateKey);
  const setWorkView = useAppStore((state) => state.setWorkViewState);
  const appearance = useHomeLayoutStore((state) => state.layout.appearance);
  const navigate = useNavigate();
  const copies = useRepositoryCopies(tab);
  const bound = useTabCopyPin();
  const origin = tab.kind === "account" ? tab.repoKeys[0]?.replace(/^repo:/, "https://") ?? null : originUrlForBinding(bound);
  const [retry, setRetry] = useState(0);
  const scopeKey = `ade.projectHome.scope.${tab.id}`;
  const ctoKey = `ade.projectHome.ctoHidden.${tab.id}`;
  const [scope, setScope] = useState(() => preference(scopeKey) ?? ALL_SCOPE);
  const [customizing, setCustomizing] = useState(false);
  const [packedWidth, setPackedWidth] = useState<number | null>(null);
  const [showCto, setShowCto] = useState(() => preference(ctoKey) !== "yes");
  const ctoCard = useProjectCtoCard(origin, showCto);
  const machines = new Map<string, RepositoryCopy>();
  for (const copy of copies) if (!copy.isAdeCloud && (!machines.has(copy.machineId) || copy.isMain)) machines.set(copy.machineId, copy);
  const cloud = Boolean(origin && (copies.some((copy) => copy.isAdeCloud) || (bound && isAdeCloudBinding(bound))));
  const pins = copies.flatMap((copy) => copy.online && copy.address && !copy.isAdeCloud && !isAdeCloudBinding(copy.address) ? [copy.address] : []);
  if (bound && !isAdeCloudBinding(bound) && !pins.some((pin) => pin.key === bound.key)) pins.push(bound);
  const reports = useProjectReports(pins, retry);
  const cloudReport = useCloudReport(cloud ? origin : null, retry);
  const machineFor = (pin: OpenProjectBinding) => copies.find((copy) => copy.address?.key === pin.key)?.machineId ?? (pin.kind === "remote" ? pin.targetId : THIS_MACHINE_ID);
  const checkoutFor = (pin: OpenProjectBinding) => {
    const copy = copies.find((entry) => entry.address?.key === pin.key);
    const id = pin.kind === "remote" ? pin.targetId : THIS_MACHINE_ID;
    return copy && !copy.isMain && bound?.key !== pin.key ? checkoutSlotId(id, pin.kind === "remote" ? pin.projectId : pin.rootPath) : id;
  };
  const labelFor = (pin: OpenProjectBinding) => copies.find((copy) => copy.address?.key === pin.key)?.machineName ?? pin.displayName;
  const selected = scope === ALL_SCOPE || (scope === CLOUD_SCOPE && cloud) || machines.has(scope) ? scope : ALL_SCOPE;
  const visible = (reports ?? []).filter(({ pin }) => selected === ALL_SCOPE || machineFor(pin) === selected);
  const currentChats = new Map<string, { chat: AgentChatSessionSummary; pin: OpenProjectBinding }>();
  for (const { pin, chats } of reports ?? []) for (const chat of chats ?? []) {
    const previous = currentChats.get(chat.sessionId);
    if (!previous || chat.lastActivityAt > previous.chat.lastActivityAt) currentChats.set(chat.sessionId, { chat, pin });
  }
  const chats = [...currentChats.values()].filter(({ pin }) => selected === ALL_SCOPE || machineFor(pin) === selected);
  const awaiting = chats.filter(({ chat }) => chat.awaitingInput || chat.attentionRequestedAt);
  const running = chats.filter(({ chat }) => chat.status === "active" && !chat.awaitingInput);
  const activeLaneKeys = new Set(running.map(({ pin, chat }) => `${pin.key}:${chat.laneId}`));
  const activeLanes = visible.flatMap(({ pin, lanes }) => (lanes ?? [])
    .filter((lane) => activeLaneKeys.has(`${pin.key}:${lane.id}`))
    .map((lane) => ({ lane, pin })));
  const prs = new Map<string, PrSummary>();
  for (const report of reports ?? []) for (const pr of report.prs ?? []) {
    if (!prs.has(pr.githubUrl) || prs.get(pr.githubUrl)!.updatedAt < pr.updatedAt) prs.set(pr.githubUrl, pr);
  }
  const prAttention = [...prs.values()].filter((pr) => pr.state === "open" && (pr.checksStatus === "failing" || pr.reviewStatus === "requested"));
  const issues = mergeProjectHomeIssues(reports ?? [], machineFor);
  const gitHubRepo = tab.kind === "account" && tab.host === "github.com"
    ? `GitHub · ${tab.repoKeys[0]?.replace(/^repo:github\.com\//, "")}` : null;
  const workspaces = [...new Set([...issues.map((issue) => issue.workspace), ...(gitHubRepo ? [gitHubRepo] : [])])];
  const reporting = new Set(visible.map(({ pin }) => machineFor(pin)));
  for (const report of visible) if (!reportComplete(report)) reporting.delete(machineFor(report.pin));
  const possible = selected === ALL_SCOPE ? Math.max(machines.size, new Set(pins.map(machineFor)).size) + Number(cloud) : 1;
  const includesCloud = cloud && (selected === ALL_SCOPE || selected === CLOUD_SCOPE);
  const reported = reporting.size;
  const localPossible = possible - Number(includesCloud);
  const coverage = localPossible > 0 ? `Live reports from ${reported} of ${localPossible} ${localPossible === 1 ? "machine" : "machines"}` : null;
  const savedCloud = includesCloud && cloudReport?.lanes != null;
  const needsRetry = reports != null && (reported < localPossible || (includesCloud && cloudReport?.lanes === null));
  const refresh = () => setRetry((current) => current + 1);

  const renderWidget = ({ item }: WidgetRenderContext): ReactNode => {
    switch (item.type) {
      case "projectIssues":
        return <ProjectIssues issues={issues} machine={selected} loading={!reports} hasCheckouts={pins.length > 0}
          available={Boolean(reports?.some(({ lanes }) => lanes != null))} retry={refresh} checkoutFor={checkoutFor} />;
      case "projectAttention":
        return <section className="kit-card ade-home-card">
          <WelcomeCardHead icon={Bell} title="Needs you" count={reports && reported === localPossible && localPossible > 0 ? awaiting.length + prAttention.length : null} />
          {awaiting.length || prAttention.length ? <div className="kit-card-body ade-project-home-scroll" data-flush="true">
            <ul className="ade-project-home-list">
              {awaiting.slice(0, 24).map(({ chat, pin }) => <li key={`${pin.key}:${chat.sessionId}`}>
                <ProjectRow label={chat.title ?? "Chat waiting for you"} detail={`${chat.awaitingInput ? "Waiting for input" : "Asked for help"} · ${labelFor(pin)}`}
                  tone="warn" onClick={() => openChatInWork({ chatSessionId: chat.sessionId, laneId: chat.laneId }, pin)} />
              </li>)}
              {prAttention.slice(0, 24).map((pr) => <li key={pr.githubUrl}>
                <ProjectRow label={`#${pr.githubPrNumber} ${pr.title}`} detail={pr.checksStatus === "failing" ? "Failing checks" : "Review requested"}
                  tone={pr.checksStatus === "failing" ? "crit" : "warn"} onClick={() => void openExternalUrl(pr.githubUrl)} />
              </li>)}
            </ul>
          </div> : <Empty>{!reports ? "Loading work and checks…" : reported && reported === localPossible && !includesCloud ? "You’re all caught up." : reported ? "No pending work on the machines that reported." : "Work and checks are unavailable for this machine scope."}</Empty>}
        </section>;
      case "projectActive":
        return <section className="kit-card ade-home-card">
          <WelcomeCardHead icon={GitBranch} title="Active work" count={reports && reported === localPossible && localPossible > 0 ? running.length : null} />
          {reports ? <div className="kit-card-body ade-project-home-scroll" data-flush="true">
            <ul className="ade-project-home-list">
              {running.slice(0, 12).map(({ chat, pin }) => <li key={`${pin.key}:${chat.sessionId}`}><ProjectRow label={chat.title ?? "Running chat"} detail={labelFor(pin)} tone="accent" onClick={() => openChatInWork({ chatSessionId: chat.sessionId, laneId: chat.laneId }, pin)} /></li>)}
              {activeLanes.slice(0, 12).map(({ lane, pin }) => <li key={`${pin.key}:${lane.id}`}><ProjectRow label={lane.name} detail={`Active lane · ${labelFor(pin)}`} onClick={() => navigate(openLaneOnMachinePath(lane.id, checkoutFor(pin)))} /></li>)}
              {visible.map(({ pin, chats: rows, asOf }) => <li key={pin.key}>
                <ProjectRow label={labelFor(pin)} detail={rows ? `${rows.filter((chat) => chat.status === "active" && !chat.awaitingInput).length} running · ${new Date(asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Couldn’t load chats"} tone={rows ? "ok" : undefined} />
              </li>)}
              {includesCloud ? <li><ProjectRow label={BRAND.CLOUD_NAME} detail={cloudReport?.lanes == null ? "Live counts unavailable" : `${cloudReport.lanes} saved lanes${cloudReport.checkedAt ? ` · as of ${new Date(cloudReport.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}`} /></li> : null}
            </ul>
            {!visible.length && !includesCloud ? <Empty>No machine activity reported.</Empty> : null}
          </div> : <Empty>Loading project activity…</Empty>}
        </section>;
      case "projectCopies":
        return <section className="kit-card ade-home-card">
          <WelcomeCardHead icon={CirclesThree} title="Workspaces and copies" action={{ label: "Settings", onClick: () => navigate("/settings?tab=location") }} />
          <div className="kit-card-body ade-project-home-scroll" data-flush="true">
            <div className="kit-eyebrow ade-project-home-section-label">Workspaces</div>
            <ul className="ade-project-home-list">{workspaces.length ? workspaces.map((workspace) => <li key={workspace}><ProjectRow label={workspace} /></li>) : <li><ProjectRow label="No workspace found in linked work" /></li>}</ul>
            <div className="kit-eyebrow ade-project-home-section-label">Checkout copies</div>
            <ul className="ade-project-home-list">{copies.filter((copy) => !copy.isAdeCloud).map((copy) => <li key={`${copy.machineId}:${copy.rootPath}`}>
              <ProjectRow label={copy.machineName} detail={copy.rootPath} tone={copy.online ? "ok" : undefined} />
            </li>)}
              {!copies.some((copy) => !copy.isAdeCloud) && bound && !isAdeCloudBinding(bound) ? <li><ProjectRow label={bound.displayName} detail={bound.rootPath} tone="ok" /></li> : null}
            </ul>
          </div>
        </section>;
      case "projectCto":
        return ctoCard;
      default:
        return null;
    }
  };

  return <div className="ade-welcome ade-project-home">
    <div className="ade-project-home-backdrop" aria-hidden><WorkToolPickerBackdrop theme={theme} field="window" /></div>
    <div className="ade-home">
      <header className="ade-home-hero" style={{ maxWidth: packedWidth ?? undefined }}>
        <div className="ade-home-hero-text">
          <div className="kit-eyebrow ade-home-eyebrow">{workspaces.length ? workspaces.join(" · ") : "Project Home"}</div>
          <h1 className="ade-home-title">{tab.displayName}</h1>
          <p className="ade-home-line" aria-live="polite">
            {!reports ? "Loading machine reports…" : [coverage, savedCloud ? `${BRAND.CLOUD_NAME} saved report` : null].filter(Boolean).join(" · ") || "No machine reports available"}
            {needsRetry ? <button type="button" className="kit-card-head-action" onClick={refresh}>Retry</button> : null}
          </p>
        </div>
        <div className="ade-home-actions">
          <HomeAction icon={NotePencil} primary label="New chat" onClick={() => {
            if (!projectKey) return;
            openStartChatDraft(setWorkView, projectKey, "", null);
            navigate("/work");
          }} />
          <select aria-label="Project machine scope" className="ade-home-action" value={selected} onChange={(event) => { setScope(event.target.value); savePreference(scopeKey, event.target.value); }}>
            <option value={ALL_SCOPE}>All machines</option>
            {[...machines].map(([id, copy]) => <option value={id} key={id}>{copy.isThisMachine && !isWebClientMode() ? "This machine" : copy.machineName}</option>)}
            {cloud ? <option value={CLOUD_SCOPE}>{BRAND.CLOUD_NAME}</option> : null}
          </select>
          <button type="button" className="ade-home-action ade-home-customize" aria-label="Refresh Project Home" title="Refresh Project Home" onClick={refresh}>
            <ArrowClockwise size={15} aria-hidden />
          </button>
          <button type="button" className="ade-home-action ade-home-customize" aria-label="Customize Project Home" title="Customize Project Home" onClick={() => setCustomizing(true)}>
            <SlidersHorizontal size={15} aria-hidden />
          </button>
        </div>
      </header>
      <HomeWidgetGrid minColumnWidth={256} fixedItems={showCto ? PROJECT_WIDGETS : PROJECT_WIDGETS_WITHOUT_CTO} onPackedWidth={setPackedWidth}
        style={homeCardAppearanceStyle(appearance)} renderWidget={renderWidget} />
    </div>
    <Dialog open={customizing} onOpenChange={setCustomizing} title="Customize Project Home"
      actions={[{ label: "Done", onClick: () => setCustomizing(false) }]}>
      <label className="kit-row">
        <input type="checkbox" checked={showCto} onChange={(event) => { setShowCto(event.target.checked); savePreference(ctoKey, event.target.checked ? "no" : "yes"); }} />
        Show the CTO widget
      </label>
    </Dialog>
  </div>;
}

function ProjectRow({ label, detail, tone, onClick }: { label: string; detail?: string; tone?: "ok" | "warn" | "crit" | "accent"; onClick?: () => void }) {
  const content = <>
    {tone ? <span className="kit-dot" data-state={tone} aria-hidden /> : null}
    <span className="ade-project-home-row-text">
      <span>{label}</span>
      {detail ? <span className="ade-project-home-subtitle">{detail}</span> : null}
    </span>
  </>;
  return onClick
    ? <button type="button" className="kit-row" onClick={onClick}>{content}</button>
    : <span className="kit-row">{content}</span>;
}
