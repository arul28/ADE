import type { LaneSummary, OpenProjectBinding, PrEventPayload, PrSummary, TerminalSessionSummary } from "../../../shared/types";
import type { NotchDeskEvent, NotchMachine } from "../../../shared/notch";
import { laneDisplayName, sessionLaneDisplayName } from "../../../shared/laneDisplayName";
import { primarySessionLabel } from "../../lib/sessions";
import { activityStore } from "../../state/activityStore";
import { isCloudPin } from "../../state/cloudSavedChats";
import { buildPrsRouteSearch } from "../prs/prsRouteState";
import { machineColor, machineFormFactor, machinePlatform } from "../remoteTargets/MachineIdentity";
import { machineColorKey } from "../remoteTargets/remoteMachineModel";
import type { DeskEntry } from "./notchFocusDesk";

/** The extras (diff, PR, machine) may come from a slow machine; the peek does not wait for it. */
const EXTRA_MS = 700;

function soon<T>(read: () => Promise<T> | undefined): Promise<T | null> {
  return Promise.race([
    Promise.resolve().then(read).then((value) => value ?? null, () => null),
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), EXTRA_MS)),
  ]);
}

const hexColor = (color: string | null | undefined): string | null => (color && /^#[0-9a-f]{6}$/i.test(color) ? color : null);

/** The computer a pin names, as the notch draws it; null for this Mac. */
async function notchMachine(pin: OpenProjectBinding): Promise<NotchMachine | null> {
  if (pin.kind !== "remote") return null;
  const snapshot = await soon(() => window.ade.remoteRuntime.getConnectionSnapshot());
  const connection = snapshot?.connections.find((candidate) => candidate.target.id === pin.targetId);
  const name = connection?.target.name ?? pin.runtimeName;
  return {
    name,
    platform: machinePlatform(connection?.arch, connection?.target.lastSeenArch),
    formFactor: machineFormFactor({ name }),
    color: connection ? machineColor(machineColorKey(connection.target)) : null,
    cloud: isCloudPin(pin),
  };
}

/** The key the pin's machine has in notification settings, from any of its Activity; null for this Mac, which main knows. */
async function notificationMachineKey(pin: OpenProjectBinding): Promise<string | null> {
  if (pin.kind !== "remote") return null;
  const snapshot = await soon(() => window.ade.remoteRuntime.getConnectionSnapshot());
  const accountKey = snapshot?.connections.find((candidate) => candidate.target.id === pin.targetId)?.target.pairedMachine?.machineKey;
  if (!accountKey) return null;
  return Object.values(activityStore.getState().itemsById)
    .find((item) => item.machine.accountMachineKey === accountKey)?.machine.machineKey ?? null;
}

const firstLine = (text: string | null | undefined): string =>
  text?.split("\n").map((line) => line.trim()).find(Boolean) ?? "";

function prFact(pr: PrSummary | null): string {
  if (!pr || pr.state === "merged" || pr.state === "closed") return "";
  const checks = pr.checksStatus === "passing" ? " checks passing" : pr.checksStatus === "failing" ? " checks failing" : "";
  return `PR #${pr.githubPrNumber}${checks}`;
}

async function detailOf({ kind, session }: DeskEntry, pin: OpenProjectBinding, failure: string | null): Promise<string> {
  if (kind === "needs_you") return firstLine(session.attentionMessage) || (session.signInNeeded ? "Sign in needed" : "");
  if (kind === "failed") return firstLine(failure) || firstLine(session.lastOutputPreview);
  // The main checkout's PR is not this chat's.
  const pr = session.laneType === "primary" ? null : await soon(() => window.ade.prs.getForLane(session.laneId, pin));
  return firstLine(session.statusNote) || prFact(pr);
}

/** Everything the notch draws for a chat that entered the desk. Every read goes to the chat's own machine. */
export async function notchEventFor(entry: DeskEntry, pin: OpenProjectBinding, lane: Pick<LaneSummary, "color"> | null): Promise<NotchDeskEvent> {
  const session: TerminalSessionSummary = entry.session;
  const [delta, machine] = await Promise.all([
    entry.kind === "needs_you" ? null : soon(() => window.ade.sessions.getDelta(session.id, pin)),
    notchMachine(pin),
  ]);
  const changed = entry.kind === "done" && delta && delta.insertions + delta.deletions > 0 ? delta : null;
  const activity = Object.values(activityStore.getState().itemsById)
    .find((item) => item.destination.kind === "session" && item.destination.sessionId === session.id);
  return {
    kind: entry.kind,
    sessionId: session.id,
    entry: entry.entry,
    title: primarySessionLabel(session),
    detail: await detailOf(entry, pin, delta?.failureLines[0] ?? null),
    lane: sessionLaneDisplayName(session),
    laneColor: hexColor(lane?.color),
    insertions: changed?.insertions ?? null,
    deletions: changed?.deletions ?? null,
    toolType: session.toolType,
    machine,
    open: { kind: "chat", sessionId: session.id, laneId: session.laneId, pin, projectKey: null },
    projectIds: activity
      ? [activity.project.settingsKey, activity.project.canonicalId, activity.project.projectId].filter((id): id is string => Boolean(id))
      : [],
    machineKey: activity?.machine.machineKey ?? await notificationMachineKey(pin),
  };
}

/** DAEX settled a lane's chats because its PR merged: one peek for the merge. */
export async function reportMergeToNotch(
  event: Extract<PrEventPayload, { type: "pr-sessions-auto-settled" }>,
  lane: { name: string; laneType?: string | null; color?: string | null } | null,
  pin: OpenProjectBinding,
): Promise<void> {
  const [, repoOwner, repoName] = /github\.com\/([^/]+)\/([^/]+)\/pull\//.exec(event.githubUrl) ?? [];
  const search = buildPrsRouteSearch({
    activeTab: "github",
    selectedPrId: null,
    selectedPrNumber: event.prNumber,
    repoOwner,
    repoName,
  });
  window.ade.notch?.report({
    left: [],
    entered: [{
      kind: "settled",
      sessionId: null,
      entry: `pr:${`${repoOwner}/${repoName}`.toLowerCase()}#${event.prNumber}`,
      title: `PR #${event.prNumber} merged`,
      detail: `${event.settledCount} ${event.settledCount === 1 ? "chat" : "chats"} settled`,
      lane: lane ? laneDisplayName(lane) : null,
      laneColor: hexColor(lane?.color),
      insertions: null,
      deletions: null,
      toolType: null,
      machine: await notchMachine(pin),
      open: { kind: "route", route: `/prs${search}`, projectKey: null },
      projectIds: [],
      machineKey: await notificationMachineKey(pin),
    }],
  });
}
