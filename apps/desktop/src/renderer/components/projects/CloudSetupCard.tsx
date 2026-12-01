import { useState } from "react";
import { ArrowSquareOut, Copy, PaperPlaneRight } from "@phosphor-icons/react";
import { SetupSteps, type SetupStep, type SetupStepState } from "./SetupSteps";
import { Banner } from "../ui/notice";
import { extractError } from "../../lib/format";
import { openExternalUrl } from "../../lib/openExternal";
import { CloudSignInCodeField } from "../chat/launch/CloudSignInCodeField";
import { CloudSignInWayOuts } from "../chat/launch/CloudSignInStep";
import { cloudSignInStepWords } from "../../../shared/cloudSignInStep";
import {
  accountCloudLaunchHideable,
  cancelAccountCloudLaunch,
  queueAccountCloudMessage,
  refreshAccountCloudLaunches,
  retryAccountCloudLaunch,
  type AccountCloudLaunchEntry,
} from "../../state/accountCloudLaunches";
import { CLOUD_REMOTE_SIGN_IN, type CloudLaunchRecord, type CloudLaunchSignIn, type CloudLaunchStage } from "../../../shared/accountCloudLaunches";
import { humanizeProvider } from "../usage/usageProviderNames";
import { BRAND } from "../../../shared/brand";
import { CLOUD_LAUNCH_IN_USE_CANCEL_NOTE } from "../../../shared/chatLaunch";
import { confirmDialog } from "../ui/dialog";

/**
 * The launch's stage ids (`CloudLaunchStage.id`) by the step they show on.
 * The computer's boot reports `computer`, `join`, `clone` and `sign_in`; its
 * brain then reports the lane's own (`fetch`, `checkout`, `environment`,
 * `agent`). `environment` is the lane's setup script, where a disk that fills
 * up (and grows) shows too: part of getting the repo ready.
 */
const COMPUTER_STAGES = ["computer", "join"];
const REPO_STAGES = ["clone", "fetch", "checkout", "environment"];
const SIGN_IN_STAGES = ["sign_in"];
const AGENT_STAGE = "agent";
/** Stages only the computer's brain reports: it has the launch, so the sign-in is behind it. */
const HANDED_OFF_STAGES = new Set(["fetch", "checkout", "environment", AGENT_STAGE]);

function stagesState(stages: readonly CloudLaunchStage[], ids: readonly string[]): SetupStepState | null {
  const mine = stages.filter((stage) => ids.includes(stage.id));
  if (mine.length === 0) return null;
  if (mine.some((stage) => stage.status === "failed")) return "failed";
  if (mine.every((stage) => stage.status === "done" || stage.status === "skipped" || stage.status === "warning")) return "done";
  if (mine.some((stage) => stage.status === "running" || stage.status === "done")) return "running";
  return "todo";
}

const AFTER_JOIN = new Set(["joined", "waiting_for_sign_in", "running", "done"]);

type CloudSetupStepStates = {
  computer: SetupStepState;
  repo: SetupStepState;
  signIn: SetupStepState;
  send: SetupStepState;
};

/** The four steps, from the launch's record. */
function cloudSetupStepStates(record: CloudLaunchRecord | null): CloudSetupStepStates {
  if (!record) return { computer: "running", repo: "todo", signIn: "todo", send: "todo" };
  const stages = record.stages ?? [];
  const failed = record.state === "failed";
  const cancelled = record.state === "cancelled";
  const agent = stages.find((stage) => stage.id === AGENT_STAGE)?.status ?? null;
  const agentStarted = agent === "running" || agent === "done" || record.state === "running" || record.state === "done";
  const handedOff = agentStarted || stages.some((stage) => HANDED_OFF_STAGES.has(stage.id));
  const computer = stagesState(stages, COMPUTER_STAGES)
    ?? (AFTER_JOIN.has(record.state) ? "done" : record.state === "needs_approval" ? "waiting" : "running");
  const repo = stagesState(stages, REPO_STAGES)
    ?? (handedOff || record.state === "waiting_for_sign_in" ? "done" : computer === "done" ? "running" : "todo");
  const signInStage = stagesState(stages, SIGN_IN_STAGES);
  const signIn: SetupStepState = record.state === "waiting_for_sign_in"
    ? "waiting"
    : signInStage === "failed"
      ? "failed"
      : signInStage === "done" || handedOff
        ? "done"
        : signInStage === "running" ? "running" : "todo";
  const send: SetupStepState = record.sessionId || record.state === "done" || agent === "done"
    ? "done"
    : agent === "failed" ? "failed" : agentStarted ? "running" : "todo";
  const steps: CloudSetupStepStates = { computer, repo, signIn, send };
  // The person cancelled it: nothing failed, and nothing runs any more.
  if (cancelled) {
    for (const key of Object.keys(steps) as (keyof CloudSetupStepStates)[]) {
      if (steps[key] === "running" || steps[key] === "waiting") steps[key] = "todo";
    }
    return steps;
  }
  if (!failed) return steps;
  // A failure shows on its own step. One no step claims (a stage none maps,
  // or none at all) shows on the step that was running: the first one not
  // done. Never on the sign-in, which fails only by its own stage.
  const order: (keyof CloudSetupStepStates)[] = ["computer", "repo", "signIn", "send"];
  if (order.some((key) => steps[key] === "failed")) {
    // Nothing after a failed step still runs.
    let past = false;
    for (const key of order) {
      if (past && (steps[key] === "running" || steps[key] === "waiting")) steps[key] = "todo";
      if (steps[key] === "failed") past = true;
    }
    return steps;
  }
  const running = order.find((key) => steps[key] !== "done" && (key !== "signIn" || steps[key] === "running" || steps[key] === "waiting"));
  if (!running) return steps;
  steps[running] = "failed";
  for (const key of order.slice(order.indexOf(running) + 1)) {
    if (steps[key] === "running" || steps[key] === "waiting") steps[key] = "todo";
  }
  return steps;
}

function providerLabel(provider: string | null | undefined): string {
  if (!provider) return "your provider";
  return CLOUD_REMOTE_SIGN_IN.find((row) => row.provider === provider)?.label ?? humanizeProvider(provider);
}

/** What the person does for a provider sign-in the launch waits on. */
function SignInDetail({ signIn, instanceId, launchId }: { signIn: CloudLaunchSignIn; instanceId: string | null; launchId: string }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // The step's words (`cloudSignInStepWords`), worked out again on each render; no timer of its own.
  const words = cloudSignInStepWords(signIn, Date.now());
  const wayOuts = (
    <CloudSignInWayOuts signIn={signIn} words={words} launchId={launchId} className="text-[12px]" onChanged={refreshAccountCloudLaunches} />
  );

  if (signIn.kind === "desktop") {
    return (
      <div className="mt-1 flex flex-col gap-2">
        <p className="m-0 text-[12px]" style={{ color: "var(--kit-text-2)" }}>
          {signIn.reason ?? `Sign in from ${BRAND.NAME} desktop; it reaches ${BRAND.CLOUD_NAME}.`} Sign in from {BRAND.NAME} desktop, or pick another model.
        </p>
        {wayOuts}
      </div>
    );
  }

  const saveKey = async () => {
    const text = key.trim();
    const api = window.ade?.cloudLaunches;
    if (!text || !api) return;
    setBusy(true);
    setError(null);
    try {
      if (!signIn.signInId) throw new Error(`${BRAND.CLOUD_NAME} didn't say which key to save.`);
      await api.saveSignIn(signIn.signInId, text);
      setKey("");
      setSaved(true);
      refreshAccountCloudLaunches();
    } catch (cause) {
      setError(extractError(cause));
    } finally {
      setBusy(false);
    }
  };

  const needsCode = signIn.kind !== "api_key" && (signIn.needsPastedCode || signIn.kind === "url_paste");
  const said = signIn.kind === "api_key" ? null : words.detail ?? "";
  const meta = [words.timeLeft, words.charge].filter(Boolean).join(" ");
  return (
    <div className="mt-1.5 flex flex-col gap-2">
      {said ? <p className="m-0 text-[12px]" style={{ color: "var(--kit-text-2)" }}>{said}</p> : null}
      {signIn.kind === "device" && signIn.userCode ? (
        <div className="flex items-center gap-2">
          <span className="ade-signin-code" aria-label="Sign-in code">{signIn.userCode}</span>
          <button
            type="button"
            className="kit-icon-btn"
            aria-label="Copy the code"
            onClick={() => void navigator.clipboard?.writeText(signIn.userCode ?? "").catch(() => undefined)}
          >
            <Copy size={13} aria-hidden />
          </button>
        </div>
      ) : null}
      {signIn.reason && signIn.kind === "api_key" ? (
        <p className="m-0 text-[12px]" style={{ color: "var(--kit-text-2)" }}>{signIn.reason}</p>
      ) : null}
      {signIn.url ? (
        <div>
          <button type="button" className="kit-btn kit-btn-primary" data-size="sm" onClick={() => openExternalUrl(signIn.url)}>
            <ArrowSquareOut size={13} aria-hidden />
            Open sign-in
          </button>
        </div>
      ) : null}
      {needsCode && signIn.jobId ? (
        <CloudSignInCodeField key={`${signIn.jobId}:${signIn.url ?? ""}`} jobId={signIn.jobId} instanceId={instanceId} className="text-[12px]" onSent={refreshAccountCloudLaunches} />
      ) : null}
      {needsCode && !signIn.jobId ? (
        <p className="m-0 text-[12px]" style={{ color: "var(--kit-text-2)" }}>The computer isn't ready for the code yet. It asks for it in a moment.</p>
      ) : null}
      {signIn.kind === "api_key" ? (
        <form
          className="flex min-w-[220px] items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void saveKey();
          }}
        >
          <input
            className="kit-input min-w-0 flex-1"
            data-size="sm"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your key"
            aria-label="Key"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <button type="submit" className="kit-btn" data-size="sm" disabled={busy || !key.trim()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </form>
      ) : null}
      {saved && !error ? (
        <p className="m-0 text-[11.5px]" style={{ color: "var(--kit-text-3)" }}>Saved. The chat starts when the sign-in is done.</p>
      ) : null}
      {error ? (
        <Banner layout="inline" model={{ id: "cloud-setup-sign-in", tone: "error", title: "The sign-in didn't go through", detail: error }} />
      ) : null}
      {meta ? <p className="m-0 text-[11.5px]" style={{ color: "var(--kit-text-3)" }}>{meta}</p> : null}
      {wayOuts}
    </div>
  );
}

type CardPhase = "working" | "ready" | "failed" | "cancelled";

const CARD_TITLE: Record<CardPhase, string> = {
  working: `Getting ${BRAND.CLOUD_NAME} ready`,
  ready: `Your chat is on ${BRAND.CLOUD_NAME}`,
  failed: `${BRAND.CLOUD_NAME} couldn't start this chat`,
  cancelled: "Chat cancelled",
};

function cardPhaseOf(entry: AccountCloudLaunchEntry): CardPhase {
  const record = entry.record;
  if (entry.startError != null || record?.state === "failed") return "failed";
  if (record?.state === "cancelled") return "cancelled";
  if (record?.sessionId && (record.state === "running" || record.state === "done")) return "ready";
  return "working";
}

/** A failed launch older than this shows as one row, not the full step list. */
const FAILED_COLLAPSE_AFTER_MS = 15 * 60 * 1000;

/** A failure from an earlier visit: it folds into the "earlier launches failed" row. */
function isEarlierFailure(entry: AccountCloudLaunchEntry, now: number): boolean {
  const failedAt = entry.record?.updatedAt ?? null;
  return cardPhaseOf(entry) === "failed" && failedAt != null && now - failedAt > FAILED_COLLAPSE_AFTER_MS;
}

/**
 * Every setup card of a list, with failures from earlier visits folded into
 * one quiet row (Retry the newest, Hide them all), so old failures never pile
 * up above the work that is happening now.
 */
export function CloudSetupCardList({
  entries,
  onOpenChat,
  openingLaunchId = null,
  onHide,
  compact = false,
  chatStateOf,
}: {
  entries: readonly AccountCloudLaunchEntry[];
  /** The started chat's state of a launch, when the page can tell. */
  chatStateOf?: (record: CloudLaunchRecord) => LaunchChatState | null;
  /** Cards above a composer: see `CloudSetupCard`'s `compact`. */
  compact?: boolean;
  onOpenChat?: (record: CloudLaunchRecord) => void;
  openingLaunchId?: string | null;
  onHide?: (launchId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const now = Date.now();
  const earlier = entries.filter((entry) => isEarlierFailure(entry, now));
  const current = entries.filter((entry) => !isEarlierFailure(entry, now));
  const newest = earlier.reduce<AccountCloudLaunchEntry | null>(
    (best, entry) => (best && (best.record?.updatedAt ?? 0) >= (entry.record?.updatedAt ?? 0) ? best : entry),
    null,
  );
  const hideable = onHide ? earlier.filter(accountCloudLaunchHideable) : [];
  const newestName = newest ? launchCardName(newest) : "";
  return (
    <>
      {current.map((entry) => (
        <CloudSetupCard
          key={entry.launchId}
          entry={entry}
          onOpenChat={onOpenChat}
          openingChat={openingLaunchId === entry.launchId}
          onHide={onHide ? () => onHide(entry.launchId) : undefined}
          compact={compact}
          chatState={entry.record && chatStateOf ? chatStateOf(entry.record) : null}
        />
      ))}
      {newest ? (
        <section className="kit-panel flex w-full flex-col text-[12.5px]" aria-label={`Earlier ${BRAND.CLOUD_NAME} launches`} data-testid="ade-cloud-earlier-failures">
          <div className="flex items-center gap-2 px-3 py-1.5">
            <span className="shrink-0" style={{ color: "var(--kit-text-2)" }}>
              {earlier.length === 1 ? "Earlier launch failed" : `${earlier.length} earlier launches failed`}
            </span>
            <span className="min-w-0 flex-1 truncate" style={{ color: "var(--kit-text-3)" }} title={failureOf(newest) ?? newestName}>
              {expanded ? "" : newestName}
            </span>
            {earlier.length > 1 ? (
              <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
                {expanded ? "Less" : "Show"}
              </button>
            ) : null}
            {expanded ? null : (
              <button type="button" className="kit-btn" data-size="sm" onClick={() => void retryAccountCloudLaunch(newest.launchId)}>
                {earlier.length === 1 ? "Retry" : "Retry latest"}
              </button>
            )}
            {onHide && hideable.length > 0 ? (
              <button
                type="button"
                className="kit-btn kit-btn-ghost"
                data-size="sm"
                onClick={() => {
                  for (const entry of hideable) onHide(entry.launchId);
                }}
              >
                {hideable.length === 1 ? "Hide" : "Hide all"}
              </button>
            ) : null}
          </div>
          {expanded ? (
            <ul className="m-0 flex list-none flex-col p-0" aria-label="Earlier failed launches">
              {earlier.map((entry) => (
                <li key={entry.launchId} className="flex items-center gap-2 border-t px-3 py-1.5" style={{ borderColor: "var(--kit-rule)" }}>
                  <span className="min-w-0 flex-1 truncate" title={failureOf(entry) ?? undefined}>
                    {launchCardName(entry)}
                    {failureOf(entry) ? <span style={{ color: "var(--kit-text-3)" }}> · {failureOf(entry)}</span> : null}
                  </span>
                  <button type="button" className="kit-btn" data-size="sm" onClick={() => void retryAccountCloudLaunch(entry.launchId)}>
                    Retry
                  </button>
                  {onHide && accountCloudLaunchHideable(entry) ? (
                    <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" onClick={() => onHide(entry.launchId)}>
                      Hide
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/**
 * "Getting ADE Cloud ready": the chat's first message made a computer on
 * ADE Cloud. The message waits on the server (the tab may close) while the
 * computer starts, clones the repository, and signs in to the chat's
 * provider; then the computer sends it. Messages typed now wait with it.
 */
function firstWords(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const head = words.slice(0, 6).join(" ");
  return words.length > 6 ? `${head}…` : head;
}

/** The step happening now (or the one that failed), with how many of the steps are done. */
function CompactSteps({ rows }: { rows: readonly SetupStep[] }) {
  const done = rows.filter((row) => row.state === "done").length;
  const current = rows.find((row) => row.state === "failed")
    ?? rows.find((row) => row.state === "running" || row.state === "waiting")
    ?? rows.find((row) => row.state === "todo");
  if (!current) return null;
  return (
    <div className="flex flex-col gap-1">
      <SetupSteps steps={[current]} label={`Getting ${BRAND.CLOUD_NAME} ready`} />
      <span className="px-1 text-[11.5px]" style={{ color: "var(--kit-text-3)" }}>
        {done} of {rows.length} steps done
      </span>
    </div>
  );
}

/** What the launch's chat is doing now, when the page can tell. */
export type LaunchChatState = "working" | "waiting" | "done";

function readyLine(laneName: string | null | undefined, state: LaunchChatState | null): string {
  // A lane named like a sentence ("Reply with READY.") keeps its own stop.
  const name = laneName?.trim().replace(/[.!?…]+$/, "") ?? "";
  const lane = name ? `Lane “${name}”` : null;
  if (state === "working") return lane ? `${lane} is working.` : "The agent is working.";
  if (state === "waiting") return lane ? `${lane} is waiting for you.` : "The agent is waiting for you.";
  if (state === "done") return lane ? `${lane} is done.` : "The agent is done.";
  return lane ? `The chat is in ${lane.charAt(0).toLowerCase()}${lane.slice(1)}.` : `The chat is on ${BRAND.CLOUD_NAME}.`;
}

/** What a failed launch said went wrong, if anything. */
function failureOf(entry: AccountCloudLaunchEntry): string | null {
  return entry.startError?.trim() || entry.record?.error?.trim() || null;
}

/** The card's name: the lane's, or the first words of the first message. */
function launchCardName(entry: AccountCloudLaunchEntry): string {
  const firstText = entry.messages.find((message) => message.seq === 1)?.text ?? entry.request?.chat?.prompt ?? "";
  return entry.record?.laneName?.trim() || firstWords(firstText);
}

export function CloudSetupCard({
  entry,
  onOpenChat,
  openingChat = false,
  onHide,
  compact = false,
  chatState = null,
}: {
  entry: AccountCloudLaunchEntry;
  /** The started chat's state, when known; the ready line says it. */
  chatState?: LaunchChatState | null;
  /**
   * Above a composer, where height is short: only the step that is happening
   * now (or failed), with how many are done, and no closing note.
   */
  compact?: boolean;
  /** Opens the chat on the cloud computer once it exists. */
  onOpenChat?: (record: CloudLaunchRecord) => void;
  /** "Open chat" waits for the computer's copy to be listed. */
  openingChat?: boolean;
  /** Takes a card whose chat started off the screen ("Hide"). */
  onHide?: () => void;
}) {
  const record = entry.record;
  const provider = record?.request?.chat?.provider ?? entry.request?.chat?.provider ?? null;
  const steps = cloudSetupStepStates(record);
  const [draft, setDraft] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const phase = cardPhaseOf(entry);
  const failed = phase === "failed";
  const ready = phase === "ready";
  const working = phase === "working";
  const failureReason = entry.startError?.trim() || record?.error?.trim() || null;
  const signIn = record?.signIn ?? null;
  const cancel = async () => {
    // Someone used the computer meanwhile (a terminal, another chat): the cancel deletes that work too, so ask first.
    const warnedInUse = record?.computerInUse === true;
    if (warnedInUse && !await confirmDialog({
      title: "Cancel this chat?",
      message: `${BRAND.NAME} deletes the ${BRAND.CLOUD_NAME} computer it made for this chat. ${CLOUD_LAUNCH_IN_USE_CANCEL_NOTE}`,
      confirmLabel: "Cancel and delete computer",
      destructive: true,
    })) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await cancelAccountCloudLaunch(entry.launchId, { deleteComputer: warnedInUse });
    } catch (error) {
      // The server refuses once the agent started (`launch_started`); the card says so.
      setCancelError(extractError(error));
    } finally {
      setCancelling(false);
    }
  };

  const rows: SetupStep[] = [
    {
      id: "computer",
      title: record?.os === "mac" ? "Mac started" : "Computer started",
      state: entry.startError ? "failed" : steps.computer,
      // A DAEX Cloud Mac waits for a free Mac, then starts: the server's sentence while it does.
      detail: record?.state === "making" && record.os === "mac" && record.mac?.message ? (
        <span className="text-[12px]" style={{ color: "var(--kit-text-2)" }}>{record.mac.message}</span>
      ) : record?.state === "needs_approval" && record.approval ? (
        <div className="mt-1 flex items-center gap-2">
          <span className="text-[12px]" style={{ color: "var(--kit-text-2)" }}>Confirm the computer's sign-in to your account.</span>
          <button type="button" className="kit-btn" data-size="sm" onClick={() => openExternalUrl(record.approval!.url)}>
            Confirm
          </button>
        </div>
      ) : undefined,
    },
    { id: "repo", title: "Cloned repo", state: steps.repo },
    {
      id: "sign-in",
      title: `Sign in to ${signIn?.label ?? providerLabel(provider)}`,
      state: steps.signIn,
      detail: signIn && record?.state === "waiting_for_sign_in"
        ? <SignInDetail key={signIn.jobId ?? signIn.signInId ?? signIn.kind} signIn={signIn} instanceId={record.instanceId} launchId={entry.launchId} />
        : undefined,
    },
    { id: "send", title: "Send your message", state: steps.send },
  ];

  const pending = entry.messages.filter((message) => message.state !== "delivered");
  const messageNotSent = (message: AccountCloudLaunchEntry["messages"][number]) => message.state === "failed" || failed || phase === "cancelled";
  const messageTag = (message: AccountCloudLaunchEntry["messages"][number]) => {
    if (messageNotSent(message)) return "Not sent";
    return message.state === "sending" ? "Sending" : "Waiting";
  };
  const canQueue = working && record != null;
  // Two cards side by side tell apart by their lane, or by the first words of the message.
  const cardName = launchCardName(entry);

  return (
    <section className="kit-card w-full" aria-label={`Getting ${BRAND.CLOUD_NAME} ready`} data-testid="ade-cloud-setup-card">
      <header className="kit-card-head">
        <span className="shrink-0">{CARD_TITLE[phase]}</span>
        {cardName ? (
          <span className="min-w-0 truncate font-normal" style={{ color: "var(--kit-text-3)" }} title={cardName}>{cardName}</span>
        ) : null}
        {working && record ? (
          <button type="button" className="kit-card-head-action" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "Cancelling…" : "Cancel"}
          </button>
        ) : null}
        {(ready || failed) && onHide && accountCloudLaunchHideable(entry) ? (
          <button type="button" className="kit-card-head-action" onClick={onHide}>
            Hide
          </button>
        ) : null}
      </header>
      <div className="kit-card-body flex flex-col gap-2.5" style={{ paddingTop: 4 }}>
        {compact ? (
          <CompactSteps rows={rows} />
        ) : (
          <SetupSteps steps={rows} label={`Getting ${BRAND.CLOUD_NAME} ready`} />
        )}
        {pending.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="Messages waiting to send">
            {pending.map((message) => (
              <li key={message.messageId} className="kit-panel flex items-start gap-2 px-2.5 py-1.5">
                <span className="min-w-0 flex-1 whitespace-pre-wrap text-[12.5px]" style={{ overflowWrap: "anywhere" }}>{message.text}</span>
                <span className="kit-tag shrink-0" data-tone={messageNotSent(message) ? "crit" : undefined}>
                  {messageTag(message)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {cancelError ? (
          <Banner layout="inline" model={{ id: `cloud-setup-cancel-${entry.launchId}`, tone: "error", title: "The chat wasn't cancelled", detail: cancelError }} />
        ) : null}
        {failed ? (
          <Banner
            layout="inline"
            model={{
              id: `cloud-setup-failed-${entry.launchId}`,
              tone: "error",
              // The detail says why (a stop, a sign-in that timed out, a clone): the title never guesses it.
              title: "The chat didn't start",
              // The server's sentence once: the report's raw error is the same
              // text, so the notice hides its "›" line. The message rows above
              // already say "Not sent".
              detail: failureReason ?? `${BRAND.CLOUD_NAME} didn't say why.`,
              actions: [{ label: "Retry", onClick: () => void retryAccountCloudLaunch(entry.launchId) }],
              report: { surface: "cloud_setup_card", code: "launch_failed", technicalDetail: failureReason },
            }}
          />
        ) : null}
        {/* A start that ended in its sign-in step: whether its wait was charged (`endNote`). */}
        {(failed || phase === "cancelled") && record?.endNote ? (
          <p className="m-0 text-[12px]" style={{ color: "var(--kit-text-2)" }}>{record.endNote}</p>
        ) : null}
        {ready && record ? (
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-[12px]" style={{ color: "var(--kit-text-2)" }}>
              {readyLine(record.laneName, chatState)}
            </span>
            {onOpenChat ? (
              <button type="button" className="kit-btn kit-btn-primary" data-size="sm" disabled={openingChat} onClick={() => onOpenChat(record)}>
                {openingChat ? "Opening…" : "Open chat"}
              </button>
            ) : null}
          </div>
        ) : null}
        {canQueue ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (!text) return;
              setDraft("");
              void queueAccountCloudMessage(entry.launchId, text);
            }}
          >
            <input
              className="kit-input min-w-0 flex-1"
              data-size="sm"
              placeholder="Add a message; it waits for the computer"
              aria-label="Add a message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" className="kit-icon-btn" aria-label="Queue message" disabled={!draft.trim()}>
              <PaperPlaneRight size={14} aria-hidden />
            </button>
          </form>
        ) : null}
        {working && !compact ? (
          <p className="m-0 text-[11.5px]" style={{ color: "var(--kit-text-3)" }}>
            You can close this tab. {BRAND.CLOUD_NAME} sends your message when the computer is ready.
          </p>
        ) : null}
      </div>
    </section>
  );
}
