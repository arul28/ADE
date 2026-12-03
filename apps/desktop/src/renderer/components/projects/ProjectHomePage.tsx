import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, ChatCircleDots, CirclesThree, GitBranch, ListChecks, SlidersHorizontal } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type { RepositoryCopy, RepositoryTab } from "../../../shared/repositoryTab";
import type { AgentChatSessionSummary, LaneSummary, OpenProjectBinding, PrSummary } from "../../../shared/types";
import { isAdeCloudBinding } from "../../../shared/adeCloud/binding";
import { callEachMachine, useActiveRepositoryTab, useTabCopyPin } from "../../state/repositoryScope";
import { useRepositoryCopies } from "../../state/useRepositoryCopies";
import { useAppStore } from "../../state/appStore";
import { accountReadStamp } from "../../state/accountScopedStorage";
import { isReadStillOwned, useAccountOwnedDropEpoch } from "../../state/accountOwnedCaches";
import { isWebClientMode } from "../../lib/webClientMode";
import { openChatInWork } from "../../lib/workSessionRequests";
import { openLaneOnMachinePath } from "../../lib/laneNavigation";
import { openExternalUrl } from "../../lib/openExternal";
import { WorkToolPickerBackdrop } from "../terminals/WorkToolPickerBackdrop";
import { useCtoBot } from "../bots/avatar/botLookRegistry";
import { useBotHome } from "../bots/botHome";
import { botPath } from "../bots/BotsPage";
import { createBotAgentChatApi } from "../bots/botAgentChatApi";
import { collapseChatTranscriptEvents } from "../chat/chatTranscriptRows";
import { HomeAction } from "./ProjectWelcomeHome";
import { WelcomeCardHead } from "./ProjectWelcomeSidePanels";
import { mergeProjectHomeIssues, type ProjectHomeIssue, type ProjectHomeReport } from "./projectHomeData";
import "./ProjectWelcomePage.css";
import "./projectHome.css";

const CLOUD_SCOPE = "cloud";
const ALL_SCOPE = "all";
const MAX_ROWS = 60;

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
    void callEachMachine(pins, readReport).then((rows) => {
      if (cancelled) return;
      setResult({ pinKey, retry, reports: rows.filter((row) => isReadStillOwned(row.pin.key, account)).map((row) => row.ok ? row.value : { pin: row.pin, lanes: null, chats: null, prs: null, asOf: Date.now() }) });
    });
    return () => { cancelled = true; };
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
  return <p className="kit-card-body ade-project-home-empty">{children}</p>;
}

function issueStatusText(issue: ProjectHomeIssue): string {
  if (issue.due === undefined) return "Deadline unavailable";
  if (issue.due === null) return "Undated";
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return issue.due < today && !issue.completed ? "Overdue" : issue.due === today ? "Today" : issue.due > today ? "Upcoming" : "Due";
}

function IssueRow({ issue }: { issue: ProjectHomeIssue }) {
  const navigate = useNavigate();
  return <li className="ade-project-home-issue">
    <button type="button" className="ade-project-home-link" disabled={!issue.url} onClick={() => { if (issue.url) void openExternalUrl(issue.url); }}>
      <span className="ade-project-home-subtitle">{issue.label}</span> {issue.title}
    </button>
    <span className="ade-project-home-subtitle">{issue.assignee ?? "Unassigned"} · {issue.status} · {issueStatusText(issue)}{issue.due ? ` · ${issue.due}` : ""}</span>
    <div className="ade-project-home-related">
      {issue.lanes.map(({ lane, machineId, key }) => <button type="button" className="kit-card-head-action" key={key} onClick={() => navigate(openLaneOnMachinePath(lane.id, machineId))}>{lane.name}</button>)}
      {issue.prs.map((pr) => <button type="button" className="kit-card-head-action" key={pr.githubUrl} onClick={() => void openExternalUrl(pr.githubUrl)}>PR #{pr.githubPrNumber}</button>)}
    </div>
  </li>;
}

function ProjectIssues({ issues, machine, loading }: { issues: ProjectHomeIssue[]; machine: string; loading: boolean }) {
  const [view, setView] = useState<"list" | "board">("list");
  const [linkedOnly, setLinkedOnly] = useState(false);
  const shown = linkedOnly && machine !== ALL_SCOPE ? issues.filter((issue) => issue.lanes.some((lane) => lane.machineId === machine)) : issues;
  const columns = new Map<string, ProjectHomeIssue[]>();
  for (const issue of shown.slice(0, MAX_ROWS)) {
    const group = `${issue.tracker}: ${issue.status}`;
    columns.set(group, [...(columns.get(group) ?? []), issue]);
  }
  return <section className="kit-card ade-project-home-wide">
    <WelcomeCardHead icon={ListChecks} title="Issues" count={loading ? null : shown.length} />
    <div className="kit-card-body ade-project-home-issue-controls">
      <div aria-label="Issue layout" role="group">
        <button type="button" className="ade-home-action" aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
        <button type="button" className="ade-home-action" aria-pressed={view === "board"} onClick={() => setView("board")}>Board</button>
      </div>
      {machine !== ALL_SCOPE ? <label><input type="checkbox" checked={linkedOnly} onChange={(event) => setLinkedOnly(event.target.checked)} /> Linked to work on this machine</label> : null}
    </div>
    {loading && !shown.length ? <Empty>Loading linked issues…</Empty> : !shown.length ? <Empty>No linked issues in the reports received.</Empty> : view === "list" ? <ul className="kit-card-body ade-project-home-list">
      {shown.slice(0, MAX_ROWS).map((issue) => <IssueRow key={issue.key} issue={issue} />)}
    </ul> : <div className="kit-card-body ade-project-home-board">
      {[...columns].map(([column, items]) => <section key={column} className="kit-card">
        <h3 className="kit-card-head">{column}</h3>
        <ul className="kit-card-body ade-project-home-list">{items.slice(0, MAX_ROWS).map((issue) => <IssueRow key={issue.key} issue={issue} />)}</ul>
      </section>)}
    </div>}
  </section>;
}

function ProjectCtoCard({ origin }: { origin: string | null }) {
  const navigate = useNavigate();
  const bot = useCtoBot(origin);
  const home = useBotHome(bot, Boolean(bot));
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
    setReadError(false);
    if (!api || !sessionId || (!home.live && !home.resting)) return;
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
  }, [api, home.live, home.resting, sessionId, bot?.status?.lastReplySeq, origin, retry]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !bot || !api || busy.current || (!home.resting && !home.target)) return;
    const receipt = sendId.current?.text === text ? sendId.current : { text, id: crypto.randomUUID() };
    sendId.current = receipt;
    busy.current = true;
    setSending(true);
    setError(false);
    try {
      let thread = sessionId;
      if (!thread && home.live && home.target) {
        const created = await window.ade.bots.call<{ sessionId?: string; id?: string }>({ botId: bot.id, method: "ensureSession" }, home.target);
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

  return <section className="kit-card">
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
      </> : <button type="button" className="kit-card-head-action" onClick={() => navigate("/cto")}>Set up your project CTO</button>}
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
  const navigate = useNavigate();
  const copies = useRepositoryCopies(tab);
  const bound = useTabCopyPin();
  const origin = tab.kind === "account" ? tab.repoKeys[0]?.replace(/^repo:/, "https://") ?? null : null;
  const [retry, setRetry] = useState(0);
  const scopeKey = `ade.projectHome.scope.${tab.id}`;
  const ctoKey = `ade.projectHome.ctoHidden.${tab.id}`;
  const [scope, setScope] = useState(() => preference(scopeKey) ?? ALL_SCOPE);
  const [customizing, setCustomizing] = useState(false);
  const [showCto, setShowCto] = useState(() => preference(ctoKey) !== "yes");
  const machines = new Map<string, RepositoryCopy>();
  for (const copy of copies) if (!copy.isAdeCloud && (!machines.has(copy.machineId) || copy.isMain)) machines.set(copy.machineId, copy);
  const cloud = Boolean(origin && (copies.some((copy) => copy.isAdeCloud) || (bound && isAdeCloudBinding(bound))));
  const pins = copies.flatMap((copy) => copy.online && copy.address && !copy.isAdeCloud && !isAdeCloudBinding(copy.address) ? [copy.address] : []);
  if (bound && !isAdeCloudBinding(bound) && !pins.some((pin) => pin.key === bound.key)) pins.push(bound);
  const reports = useProjectReports(pins, retry);
  const cloudReport = useCloudReport(cloud ? origin : null, retry);
  const machineFor = (pin: OpenProjectBinding) => copies.find((copy) => copy.address?.key === pin.key)?.machineId ?? (pin.kind === "remote" ? pin.targetId : "local");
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
  const reporting = new Set(visible.filter(reportComplete).map(({ pin }) => machineFor(pin)));
  const possible = selected === ALL_SCOPE ? Math.max(machines.size, new Set(pins.map(machineFor)).size) + Number(cloud) : 1;
  const reported = reporting.size;

  return <div className="ade-welcome ade-project-home">
    <div className="ade-project-home-backdrop" aria-hidden><WorkToolPickerBackdrop theme={theme} field="window" /></div>
    <div className="ade-home ade-project-home-content">
      <header className="ade-home-hero">
        <div className="ade-home-hero-text">
          <h1 className="ade-home-title">{tab.displayName}</h1>
          <p className="ade-home-line">{workspaces.length ? workspaces.join(" · ") : "Project Home"}</p>
        </div>
        <div className="ade-home-actions">
          <select aria-label="Project machine scope" className="ade-home-action" value={selected} onChange={(event) => { setScope(event.target.value); savePreference(scopeKey, event.target.value); }}>
            <option value={ALL_SCOPE}>All machines</option>
            {[...machines].map(([id, copy]) => <option value={id} key={id}>{copy.isThisMachine && !isWebClientMode() ? "This machine" : copy.machineName}</option>)}
            {cloud ? <option value={CLOUD_SCOPE}>{BRAND.CLOUD_NAME}</option> : null}
          </select>
          <HomeAction icon={SlidersHorizontal} label={customizing ? "Done" : "Customize"} onClick={() => setCustomizing(!customizing)} />
        </div>
      </header>
      {customizing ? <label className="ade-home-line"><input type="checkbox" checked={showCto} onChange={(event) => { setShowCto(event.target.checked); savePreference(ctoKey, event.target.checked ? "no" : "yes"); }} /> Show CTO</label> : null}
      <p className="ade-home-line" aria-live="polite">{reports ? possible ? `Live reports from ${reported} of ${possible} machines` : "No machine reports available" : "Loading machine reports…"}
        {reports && reported < possible ? <button type="button" className="kit-card-head-action" onClick={() => setRetry(retry + 1)}>Retry</button> : null}
      </p>
      <div className="ade-project-home-grid">
        <section className="kit-card">
          <WelcomeCardHead icon={Bell} title="Needs you" count={reports && reported === possible && possible > 0 ? awaiting.length + prAttention.length : null} />
          {awaiting.length || prAttention.length ? <ul className="kit-card-body ade-project-home-list">
            {awaiting.slice(0, 12).map(({ chat, pin }) => <li key={`${pin.key}:${chat.sessionId}`}><button type="button" className="ade-project-home-link" onClick={() => openChatInWork({ chatSessionId: chat.sessionId, laneId: chat.laneId }, pin)}>{chat.title ?? "Chat waiting for you"}</button><span className="ade-project-home-subtitle">{chat.awaitingInput ? "Waiting for input" : "Asked for help"} · {labelFor(pin)}</span></li>)}
            {prAttention.slice(0, 12).map((pr) => <li key={pr.githubUrl}><button type="button" className="ade-project-home-link" onClick={() => void openExternalUrl(pr.githubUrl)}>#{pr.githubPrNumber} {pr.title}</button><span className="ade-project-home-subtitle">{pr.checksStatus === "failing" ? "Failing checks" : "Review requested"}</span></li>)}
          </ul> : <Empty>{!reports ? "Loading work and checks…" : reported ? "Nothing waiting in the reports received." : "Work and checks are unavailable for this machine scope."}</Empty>}
        </section>
        <section className="kit-card">
          <WelcomeCardHead icon={GitBranch} title="Active work" count={reports && reported === possible && possible > 0 ? running.length : null} />
          {reports ? <div className="kit-card-body">
            {visible.some(({ chats: rows }) => rows != null)
              ? <p className="ade-home-line">{running.length} running chats · {activeLaneKeys.size} lanes with running chats</p>
              : <p className="ade-home-line">Live chat counts unavailable.</p>}
            <ul className="ade-project-home-list">
              {running.slice(0, 12).map(({ chat, pin }) => <li key={`${pin.key}:${chat.sessionId}`}><button type="button" className="ade-project-home-link" onClick={() => openChatInWork({ chatSessionId: chat.sessionId, laneId: chat.laneId }, pin)}>{chat.title ?? "Running chat"}</button><span className="ade-project-home-subtitle">{labelFor(pin)}</span></li>)}
              {activeLanes.slice(0, 12).map(({ lane, pin }) => <li key={`${pin.key}:${lane.id}`}><button type="button" className="ade-project-home-link" onClick={() => navigate(openLaneOnMachinePath(lane.id, machineFor(pin)))}>{lane.name}</button><span className="ade-project-home-subtitle">Active lane · {labelFor(pin)}</span></li>)}
              {visible.map(({ pin, chats: rows, asOf }) => <li key={pin.key} className="ade-project-home-subtitle">{labelFor(pin)} · {rows ? `${rows.filter((chat) => chat.status === "active" && !chat.awaitingInput).length} running · ${new Date(asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Couldn’t load chats"}</li>)}
              {(selected === ALL_SCOPE || selected === CLOUD_SCOPE) && cloud ? <li className="ade-project-home-subtitle">{BRAND.CLOUD_NAME} · {cloudReport?.lanes == null ? "Live counts unavailable" : `${cloudReport.lanes} saved lanes${cloudReport.checkedAt ? ` · as of ${new Date(cloudReport.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}`}</li> : null}
            </ul>
          </div> : <Empty>Loading project activity…</Empty>}
        </section>
        {showCto ? <ProjectCtoCard origin={origin} /> : null}
        <ProjectIssues issues={issues} machine={selected} loading={!reports} />
        <section className="kit-card ade-project-home-wide">
          <WelcomeCardHead icon={CirclesThree} title="Connected workspaces and copies" action={{ label: "Project settings", onClick: () => navigate("/settings?tab=location") }} />
          <div className="kit-card-body ade-project-home-copies">
            <div><h3>Workspaces</h3><ul className="ade-project-home-list">{workspaces.length ? workspaces.map((workspace) => <li key={workspace}>{workspace}</li>) : <li>No tracker workspace found in linked work.</li>}</ul></div>
            <div><h3>Checkout copies</h3><ul className="ade-project-home-list">{copies.filter((copy) => !copy.isAdeCloud).map((copy) => <li key={`${copy.machineId}:${copy.rootPath}`}><strong>{copy.machineName}</strong><span className="ade-project-home-subtitle">{copy.rootPath} · {copy.online ? "Connected" : "Offline"}</span></li>)}</ul></div>
          </div>
        </section>
      </div>
    </div>
  </div>;
}
