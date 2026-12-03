import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from "react";
import { captureError } from "../../../shared/sentry/capture";
import {
  cloudCatalogOf,
  cloudHoursLeftMilli,
  cloudOutOfHours,
  type CloudAccountState,
  type CloudMachine,
} from "../../../shared/adeCloud";
import { cloudLaneLaunchStartRefusal, cloudLaneStartBlock } from "../../../shared/cloudLaneLaunch";
import type { CloudGitPreflight } from "../../../shared/cloudGitCredential";
import type { AgentChatFileRef, AgentChatProvider, ChatLaunchChatArgs, ChatLaunchLaneConfig, OpenProjectBinding } from "../../../shared/types";
import type { RemoteRuntimeConnectionStatus } from "../../../shared/types/remoteRuntime";
import { cloudTierHoursAt, cloudTiers, cloudTierUsesHours, type CloudTier, type CloudTierId } from "../../../shared/cloudTiers";
import { cloudAdsViewOf, cloudPricingOf, cloudTierRateNowMilli } from "../../../shared/cloudAdPriceWords";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { openCloudComputerLimitCard } from "../cloudLane/CloudComputerLimitCard";
import { normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import { adeCloudDoBlock, useAdeCloudAccess, useAdeCloudEnabled } from "../../state/cloudAccess";
import { isWebClientMode } from "../../lib/webClientMode";
import { accountCloudLaunchesAvailable } from "../../state/accountCloudLaunches";
import { cloudRemoteSignInOf, cloudRemoteSignInRefusal } from "../../../shared/accountCloudLaunches";
import { cloudNothingSignedIn, cloudSignInFactsOfSignIns } from "../../../shared/freeModels";
import { rootAppStoreApi, useRootAppStore } from "../../state/appStore";
import { cloudMacOfferOf, cloudMacProviderRefusal, cloudMacTimeAt, type CloudComputerOs } from "../../../shared/cloudMac";
import { pickCloudDefaultTier } from "../../lib/cloudDefaultTier";
import { useAdeCloudLaneComputers, type AdeCloudLaneComputer } from "../../state/adeCloudLaneIndex";
import { useCloudMachines } from "../remoteTargets/useCloudMachines";
import { laneRecipeName, type NewLaneDraftConfig } from "../lanes/CreateLaneDialogHost";
import { originUrlForBinding, projectOriginMemoryVersion, subscribeProjectOriginMemory } from "../lanes/laneMachines";
import { settingsRouteFor } from "../settings/settingsManifest";
import { ADE_CLOUD_FREE_SPACE_ANCHOR, ADE_CLOUD_PLAN_ANCHOR, adeCloudSettingsRoute } from "../settings/settingsHash";
import { isAutoCreateLaneOptionId } from "../terminals/LaneCombobox";
import { AUTO_CREATE_DRAFT_LANE_OPTION as AUTO_CREATE_LANE_OPTION, type RoutedDraftLane } from "./useDraftMachineRouting";
import { freePlanGithubHold, type CloudFreeGithubHoldFacts } from "../settings/cloudDashboard/CloudFreeGithubNotice";

const NO_MACHINES: readonly CloudMachine[] = [];

/** The Run on menu's ADE Cloud entry. One entry for every ADE Cloud lane. */
import { ADE_CLOUD_MACHINE_ID } from "../../../shared/adeCloudMachine";
import { BRAND } from "../../../shared/brand";
import { setCloudAdsOn, showCloudAdsAnswerFailure } from "./sponsored/cloudAdsAnswer";
import { cloudAccountNow } from "../../state/cloudAccountStore";
import { accountReadStamp, isAccountReadCurrent, useAccountScope } from "../../state/accountScopedStorage";
import { useAccountProjectList } from "../../state/accountProjectListStore";
import { sameRepository } from "../../../shared/repositoryAliases";
export { ADE_CLOUD_MACHINE_ID };

/**
 * What can open from the label above the box: the plan row, the Free up space
 * flow, the ADE Cloud page, GitHub's settings, the computer limit card
 * (all the plan's cloud computers in use: free one up, delete a lane, or a
 * bigger plan), or the ads answer itself (`ads-on`, the Settings switch's yes).
 */
export type AdeCloudTrayAction = "upgrade" | "free-space" | "settings" | "github" | "computer-limit" | "ads-on";

/**
 * The label above the prompt box while ADE Cloud is picked and Send can't go:
 * `blocked` is a fact of the account (hours, computers, disk); `notice` is
 * something about this message the person can change (a file, a setting).
 */
export type AdeCloudTrayNotice = {
  tone: "blocked" | "notice";
  message: string;
  /** One short line for a narrow prompt box, so the label never wraps there. */
  short: string;
  actions: AdeCloudTrayAction[];
  /**
   * The free plan's GitHub rule is why the hours are 0 (not hours spent):
   * the tray shows the hold, with "Add a card (no charge)" or "Connect
   * GitHub", instead of an out-of-credits line.
   */
  hold?: CloudFreeGithubHoldFacts;
};

/**
 * Why the account can't start a new ADE Cloud lane now, or null. Unknown
 * (no account read yet) is never a block: the server still refuses and the
 * step card says why.
 */
export function adeCloudAccountBlock(
  account: CloudAccountState | null,
  options: { newLane: boolean; sizeId?: string | null; personMessage?: boolean; os?: CloudComputerOs | null },
): AdeCloudTrayNotice | null {
  // One wording with `cloud.status` and the launch's early refusal.
  const block = cloudLaneStartBlock(account, options);
  if (!account || !block) return null;
  // Out of hours because the GitHub rule holds the free plan's: the hold, not "out of credits".
  const hold = block.code === "out_of_hours" ? freePlanGithubHold(account) : null;
  if (hold) return { tone: "blocked", message: block.message, short: block.short, actions: [], hold };
  const upgrade: AdeCloudTrayAction[] = account.rules === "free" ? ["upgrade"] : [];
  // Out of credits with ads off where they're shown: with ads on, a message starts a Small for free.
  // That free way out (the Settings switch's answer) comes first: a narrow tray keeps only its first
  // action, and it must never hide the one that costs nothing. Upgrade follows it.
  const ads = block.code === "out_of_hours" ? cloudAdsViewOf(account) : null;
  const adsOn: AdeCloudTrayAction[] = ads?.available && !ads.on ? ["ads-on"] : [];
  const actions: AdeCloudTrayAction[] = block.code === "computer_limit"
    ? ["computer-limit"]
    : [...adsOn, ...(upgrade.length ? upgrade : ["settings" as const])];
  return { tone: "blocked", message: block.message, short: block.short, actions };
}

/**
 * Where a tray action opens: Settings › ADE Cloud where the action is,
 * "Upgrade" on the Plan and billing row, "Free up space" with the dashboard's
 * flow already open, or GitHub's settings.
 */
export function adeCloudTrayActionRoute(action: AdeCloudTrayAction): string {
  return action === "upgrade" || action === "computer-limit"
    ? adeCloudSettingsRoute(ADE_CLOUD_PLAN_ANCHOR)
    : action === "free-space"
      ? adeCloudSettingsRoute(ADE_CLOUD_FREE_SPACE_ANCHOR)
      : action === "github"
        ? settingsRouteFor("integrations.github")
        : settingsRouteFor("integrations.ade-cloud");
}

/**
 * Runs a tray action: the computer limit card opens in place (the account
 * read gives its facts); every other action opens its Settings route.
 */
export function runAdeCloudTrayAction(action: AdeCloudTrayAction, navigate: (route: string) => void): void {
  if (action === "computer-limit") {
    openCloudComputerLimitCard();
    return;
  }
  if (action === "ads-on") {
    // The Settings switch's yes: its "Turn on ads?" confirm when the server asks for one, and `noticeSeen`.
    // The account read that follows lifts the block, so Send works.
    void setCloudAdsOn(true, cloudAccountNow() ?? {}).catch((error: unknown) => showCloudAdsAnswerFailure(error, "Couldn't turn on ads"));
    return;
  }
  navigate(adeCloudTrayActionRoute(action));
}

/** Keeps one array identity while its signature does not change, so memos downstream hold. */
function useStableList<T>(list: T[], signatureOf: (item: T) => string): T[] {
  const ref = useRef<{ signature: string; list: T[] }>({ signature: "", list });
  const signature = list.map(signatureOf).join("\u0002");
  if (signature !== ref.current.signature) ref.current = { signature, list };
  return ref.current.list;
}

/**
 * Everything the composer needs for "Run on ADE Cloud", from data already in
 * memory: the account's computers (one shared read while the draft shows, see
 * `useCloudMachines`), the last list of lane computers (`adeCloudLaneIndex`)
 * until that read answers, and the saved default size. Nothing here reads on
 * a keystroke or on a menu open.
 */
export function useAdeCloudDraft({
  enabled,
  originUrl,
  savedOs = true,
  fullPrice = false,
}: {
  /** The draft's launch controls show. */
  enabled: boolean;
  /** The tab project's git origin: which lanes on ADE Cloud are this project's. */
  originUrl: string | null;
  /**
   * Start from the person's saved Linux or Mac pick. False where lanes start
   * for work no person looks at one by one (a Linear batch): Linux until the
   * person picks a Mac there.
   */
  savedOs?: boolean;
  /**
   * The start pays the full price whatever the ads (a CLI session): the Run on
   * line counts time at it. A chat's start gets the price with ads while ads are on.
   */
  fullPrice?: boolean;
}) {
  const cloudEnabled = useAdeCloudEnabled();
  const access = useAdeCloudAccess();
  // Reading the account's computers needs the account to be allowed in; a
  // blocked account still sees the entry, read-only, with the server's sentence.
  const active = enabled && cloudEnabled && access.state !== "blocked";
  // No settle re-reads from here: the menu needs the list in memory, not a timer.
  const machines = useCloudMachines(active, { settle: false });
  const index = useAdeCloudLaneComputers();
  const result = machines.result?.state === "ok" ? machines.result : null;
  const account = result?.account ?? null;
  const origin = useMemo(() => normalizeGitRemoteIdentity(originUrl), [originUrl]);

  // The index is filled by the same read, and keeps the last list while a
  // new read runs: the Run on menu never waits on it.
  const computers = useStableList(
    index.computers.slice(),
    (computer) => `${computer.instanceId}:${computer.laneId}:${computer.laneName}:${computer.projectOrigin ?? ""}:${computer.state}`,
  );
  /** This project's lanes on ADE Cloud, by name: under any address of a renamed repository. */
  const accountProjects = useAccountProjectList();
  const projectLanes = useMemo<AdeCloudLaneComputer[]>(
    () => (origin
      ? computers.filter((computer) => sameRepository(computer.projectOrigin, origin, accountProjects.state === "ready" ? accountProjects.projects : null))
      : []),
    [accountProjects, computers, origin],
  );

  const tiers = useMemo<CloudTier[]>(() => cloudTiers(cloudCatalogOf(account)), [account]);
  const defaultTier = useRootAppStore((state) => state.cloudDefaultTier);
  // The person's size pick in this draft, or null while nobody picked one here.
  const [pickedTier, setPickedTier] = useState<CloudTierId | null>(null);
  const savedTierId: CloudTierId = (tiers.some((tier) => tier.id === defaultTier) ? defaultTier : null)
    ?? tiers[0]?.id
    ?? defaultTier;
  // The draft's own pick wins (a person's, or a saved draft's coming back); else the saved size.
  // Outside batch work a person's pick is also the saved size, like Linux or Mac (a synced
  // account setting), so a draft with no pick of its own starts on the size picked last.
  const tierId: CloudTierId = pickedTier && tiers.some((tier) => tier.id === pickedTier) ? pickedTier : savedTierId;
  const chooseTier = useCallback((next: CloudTierId) => {
    setPickedTier(next);
    if (savedOs) pickCloudDefaultTier(next);
  }, [savedOs]);
  // A saved draft's pick coming back: marks the size as picked, never writes the saved size.
  const restoreTier = useCallback((next: CloudTierId) => setPickedTier(next), []);
  const resetTier = useCallback(() => setPickedTier(null), []);
  // Linux or a DAEX Cloud Mac: offered only while the catalog has `mac`.
  const macOffer = useMemo(() => cloudMacOfferOf(account), [account]);
  const defaultOs = useRootAppStore((state) => state.cloudDefaultOs);
  // Batch work keeps its own pick (Linux until the person picks a Mac there).
  const [pickedOs, setPickedOs] = useState<CloudComputerOs | null>(null);
  // A batch dialog stays mounted between opens: each open starts on Linux again.
  useEffect(() => {
    if (!enabled) setPickedOs(null);
  }, [enabled]);
  const os: CloudComputerOs = macOffer ? (savedOs ? defaultOs : pickedOs ?? "linux") : "linux";
  // Elsewhere the last pick is the saved one (a synced account setting), so
  // the composer, the new lane dialog and every other window show one answer.
  const chooseOs = useCallback((next: CloudComputerOs) => {
    if (savedOs) rootAppStoreApi.getState().setCloudDefaultOs(next);
    else setPickedOs(next);
  }, [savedOs]);
  // Hours left now (the plan's and earned ones), and the Run on row's line: the
  // size a new lane gets and how long those hours last at it.
  const hoursLeftMilli = account ? cloudHoursLeftMilli(account) : null;
  const words = useMemo(() => cloudUnitWords(account), [account]);
  // Pricing v3: the size menu shows each size's two prices (the account's ads decide which leads).
  const priced = useMemo(() => (cloudPricingOf(account) ? { view: cloudAdsViewOf(account) } : null), [account]);
  // The ads that price this start: none for a start that pays the full price.
  const startView = fullPrice ? null : priced?.view ?? null;
  const runOnLine = useMemo(() => {
    if (os === "mac" && macOffer && account) {
      if (cloudOutOfHours(account) && hoursLeftMilli === 0) return `Mac · no ${words.noun} left`;
      return `Mac · ${cloudMacTimeAt(macOffer, hoursLeftMilli ?? 0, startView)} left`;
    }
    const tier = tiers.find((entry) => entry.id === tierId) ?? null;
    if (!account || !tier) return null;
    // Small never uses hours: it stays unlimited, also at 0 hours left (`cloudTierHoursAt` says so).
    if (!cloudTierUsesHours(tier)) return `${tier.label} · ${cloudTierHoursAt(tier, 0).toLowerCase()}`;
    // Pricing v3: free with ads on here (Free's Small), whatever credits are left.
    if (startView?.available && startView.on && tier.adMultiplierMilli === 0) return `${tier.label} · free with ads`;
    if (cloudOutOfHours(account) && hoursLeftMilli === 0) return `${tier.label} · no ${words.noun} left`;
    // Time at the price this start pays now (Settings' "Left at this size" for a chat).
    return `${tier.label} · ${cloudTierHoursAt({ multiplierMilli: cloudTierRateNowMilli(tier, startView) }, hoursLeftMilli ?? 0)} left at this size`;
  }, [account, hoursLeftMilli, macOffer, os, startView, tierId, tiers, words]);

  return {
    /**
     * ADE Cloud is one machine every account has: the Run on menu always
     * lists it (also before the server answers). ADE Web starts the lane
     * through the account server (`POST /cloud/launches`).
     */
    available: true,
    /**
     * Why ADE Cloud can't start or wake anything from here, or null: the
     * account is blocked (the server's sentence), ADE is signed out, or ADE
     * Web has no account sign-in in this browser. The entry still shows, off.
     */
    doBlock: adeCloudDoBlock(access)
      ?? (isWebClientMode() && !accountCloudLaunchesAvailable() ? `Sign in to ${BRAND.NAME} in this browser to use ${BRAND.CLOUD_NAME}.` : null),
    account,
    /** The account's computers from the shared read (empty until it answers). */
    machines: result?.machines ?? NO_MACHINES,
    /** True once any read (or the saved copy) said which lanes exist. */
    // A lane that matches only through a renamed repository's other address
    // is missing until the account's project list loads: not known before then.
    lanesKnown: index.known && accountProjects.state !== "unknown",
    projectLanes,
    /** The account's lane computers: the Run on menu lists them under ADE Cloud, not as computers. */
    computers,
    /** Every ADE Cloud computer of the account (`isAdeCloudComputer`), a lane's or not. */
    index,
    tiers,
    tierId,
    /** The size picked in this draft, or null while nobody picked one here (what a saved pick keeps). */
    pickedTier,
    defaultTier,
    /** A person's size pick: outside batch work it is also the saved size. */
    chooseTier,
    restoreTier,
    /** Back to the saved size: after a launch, the next draft starts on the size picked last. */
    resetTier,
    /** The DAEX Cloud Mac offer, or null (nothing about a Mac shows). */
    macOffer,
    /** Linux or Mac for this draft: always `linux` while the catalog has no Mac. */
    os,
    chooseOs,
    hoursLeftMilli,
    /** The account's words (`cloudUnitWords`). */
    words,
    /** Pricing v3's ads for the size menu's two prices; null without Pricing v3. */
    priced,
    runOnLine,
    refresh: machines.refresh,
  };
}

export type AdeCloudDraft = ReturnType<typeof useAdeCloudDraft>;

/** What a send to ADE Cloud needs, written each render by `useAdeCloudComposer` (the pane's send callback is defined earlier). */
export type AdeCloudSend = {
  tierId: string;
  /** `default` while the size follows the default (nobody picked one): a Small may move to Medium when its setup needs more memory. */
  sizeChoice: "default" | "picked";
  /** `mac` only while the catalog offers a Mac and this draft shows it picked. */
  os: CloudComputerOs;
  originUrl: string | null;
  tabBinding: OpenProjectBinding | null;
  /** The ADE Cloud lane picked, or null for a new lane. */
  lane: AdeCloudLaneComputer | null;
  /** Set while Send is off; the send never starts then. */
  notice: AdeCloudTrayNotice | null;
  connections: readonly RemoteRuntimeConnectionStatus[];
  /** After a new lane starts: the draft drops its pick, so the next one starts on the saved size. */
  resetTier: () => void;
};

/**
 * The composer's ADE Cloud pick, derived each render from the draft's Run on
 * state: the lane list, the picked lane, the label above the box (why Send
 * can't go), what Send needs (`sendRef`), and where the label's actions open.
 */
/**
 * Antigravity on ADE Cloud uses the Google sign-in ADE carries from a
 * person's own computer. Without it a computer would wait for a browser
 * sign-in it can't do.
 */
export const ANTIGRAVITY_NOT_CARRIED_SENTENCE =
  `Sign in to Antigravity in ${BRAND.NAME} on your computer once (Allow the Keychain or Credential Manager if asked). ${BRAND.CLOUD_NAME} then uses that sign-in.`;

/**
 * Whether the account carries an Antigravity sign-in to ADE Cloud: true,
 * false, or null while unknown (no answer yet, or a server that doesn't say).
 * Read once when Antigravity is picked with ADE Cloud, and again on window
 * focus (a sign-in on the computer, then back here). No timer. Account level,
 * so no pin.
 *
 * On ADE Web the same read (`GET /cloud/sign-ins`) also answers whether the
 * account has nothing to run a chat with on DAEX Cloud
 * (`cloudNothingSignedIn`), for a fresh draft's free default: one read per
 * fresh draft (`freeDefaultDraftKey`), not again on a model change. The
 * answer belongs to the account and to that draft: the read is keyed on both,
 * a read that started under another account is not kept, and the answer is
 * dropped when the draft stops being fresh, so the next fresh draft reads
 * again. Never stored; a failed read is "not known" (null), which keeps
 * today's default.
 */
function useAntigravityCarried(wanted: boolean, freeDefaultDraftKey: string | null): { carried: boolean | null; nothingSignedIn: boolean | null } {
  const [answer, setAnswer] = useState<{ key: string; carried: boolean | null; nothingSignedIn: boolean | null } | null>(null);
  const scope = useAccountScope();
  // A fresh web draft keys the read on the draft, so Antigravity coming and
  // going reads nothing more. Both keys name the account: another account reads again.
  const base = freeDefaultDraftKey != null ? `draft:${freeDefaultDraftKey}` : wanted ? "antigravity" : null;
  const readKey = base && scope !== undefined ? `${base}@${scope ?? "signed-out"}` : null;
  const read = useCallback((key: string, isCancelled: () => boolean) => {
    const stamp = accountReadStamp();
    // ADE Web reads the account's sign-ins (`GET /cloud/sign-ins`), whose
    // `carried` answers Antigravity and whose facts answer the free default.
    // Its `cloud.carriedSignIns` reads the same route for `carried` alone, so
    // web takes this one. The desktop has no `cloudLaunches`: it asks main.
    const webRead = isWebClientMode() ? window.ade?.cloudLaunches?.signIns : undefined;
    const desktopRead = window.ade?.cloud?.carriedSignIns;
    const reply: Promise<{ carried: boolean | null; nothingSignedIn: boolean | null }> = webRead
      // With no account client the web's read throws at once: a failed read like any other, never a throw here.
      ? Promise.resolve().then(webRead).then((signIns) => ({
        carried: typeof signIns.carried?.antigravity === "boolean" ? signIns.carried.antigravity : null,
        nothingSignedIn: cloudNothingSignedIn(cloudSignInFactsOfSignIns(signIns)),
      }))
      : desktopRead
        ? desktopRead().then((value) => ({ carried: typeof value?.antigravity === "boolean" ? value.antigravity : null, nothingSignedIn: null }))
        : Promise.resolve({ carried: null, nothingSignedIn: null });
    void reply.then(
      (value) => {
        if (!isCancelled() && isAccountReadCurrent(stamp)) setAnswer({ key, ...value });
      },
      // Unknown stays unknown; the next focus reads again (Antigravity only).
      (error: unknown) => {
        captureError(error, { level: "warning", handled: true, fingerprint: ["ade-cloud", "carried-sign-ins-read"] });
      },
    );
  }, []);
  useEffect(() => {
    // The last draft's or account's answer is not this one's (the next fresh draft reads again).
    setAnswer(null);
    if (!readKey) return undefined;
    let cancelled = false;
    read(readKey, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [read, readKey]);
  // Only while Antigravity is picked: a sign-in on the computer, then back here.
  useEffect(() => {
    if (!wanted || !readKey) return undefined;
    let cancelled = false;
    const onFocus = () => read(readKey, () => cancelled);
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [read, readKey, wanted]);
  const current = answer && answer.key === readKey ? answer : null;
  return { carried: wanted ? current?.carried ?? null : null, nothingSignedIn: freeDefaultDraftKey != null ? current?.nothingSignedIn ?? null : null };
}

export function useAdeCloudComposer(input: {
  draft: ReturnType<typeof useAdeCloudDraft>;
  mode: boolean;
  laneId: string | null;
  setLaneId: (laneId: string | null) => void;
  showControls: boolean;
  parallelChatMode: boolean;
  isCliDraft: boolean;
  /** The draft chat's provider: ADE Web can't start one that signs in only from the desktop. */
  provider: AgentChatProvider | null;
  /** The provider's name, for a Mac's refusal sentence when the server sent none. */
  providerLabel?: string | null;
  attachments: AgentChatFileRef[];
  newLaneConfig: NewLaneDraftConfig | null;
  /** Stable (module level): the launch's lane config from the "+" lane's draft. */
  laneConfigOf: (config: NewLaneDraftConfig) => ChatLaunchLaneConfig;
  selectorLanes: readonly RoutedDraftLane[];
  tabBinding: OpenProjectBinding | null;
  connections: readonly RemoteRuntimeConnectionStatus[];
  sendRef: MutableRefObject<AdeCloudSend | null>;
  navigate: (to: string) => void;
  /** Whether the composer is on screen (the Work tab shown and its tile visible); coming back re-reads a refusal. */
  visible: boolean;
  /**
   * ADE Web only: the key of a fresh DAEX Cloud chat draft that may start on
   * a free model. The account's sign-ins are read once for it; null otherwise.
   */
  freeDefaultDraftKey?: string | null;
}) {
  const { draft, mode, laneId, setLaneId, navigate } = input;
  /**
   * The lane list with ADE Cloud picked: Auto-create lane first (or the "+"
   * lane's name), then this project's lanes on ADE Cloud by name, read from
   * the computers' metadata with no wake. No Primary: ADE Cloud has none.
   */
  const shelfLanes = useMemo<RoutedDraftLane[]>(() => {
    const autoRow = input.selectorLanes.find((lane) => isAutoCreateLaneOptionId(lane.id))
      ?? (AUTO_CREATE_LANE_OPTION as RoutedDraftLane);
    const recipeName = laneRecipeName(input.newLaneConfig);
    return [
      // A recipe with only a start picked (the lane capsule's start menu) keeps the row's name.
      recipeName ? { ...autoRow, name: recipeName, detail: "New" } : { ...autoRow, detail: null },
      ...draft.projectLanes.map((lane) => ({ id: lane.laneId, name: lane.laneName } as RoutedDraftLane)),
    ];
  }, [draft.projectLanes, input.selectorLanes, input.newLaneConfig]);
  const selectedLane = laneId
    ? draft.projectLanes.find((lane) => lane.laneId === laneId) ?? null
    : null;
  // A lane that went away (deleted elsewhere) falls back to a new lane.
  useEffect(() => {
    if (laneId && draft.lanesKnown && !selectedLane) setLaneId(null);
  }, [draft.lanesKnown, laneId, selectedLane, setLaneId]);
  const newLane = mode && !selectedLane;
  // The origin of a local tab comes from the recent projects read, which can
  // land after this renders (a project just cloned or opened): read it again
  // when that memory changes, or "no GitHub origin" stays on Send.
  useSyncExternalStore(subscribeProjectOriginMemory, projectOriginMemoryVersion, projectOriginMemoryVersion);
  const originUrl = originUrlForBinding(input.tabBinding);
  // Can a new computer clone this repository with the account's credentials?
  // Asked before Send (account-level, no pin), once per repository, so a
  // private repository with no git credential that follows the account is a
  // label here, never a failed "Clone repository" step after the computer was
  // made (C4, beta.12 #15). Asked again when GitHub's connection changes
  // (main tells again once the account's copy is written), and while it
  // refuses, when the composer comes back into view (back from Settings, the
  // tile shown again), on window focus and on a blocked Send: the Work tab
  // stays mounted while the person connects GitHub in Settings.
  const [gitPreflight, setGitPreflight] = useState<{ originUrl: string; result: CloudGitPreflight | null } | null>(null);
  const [gitPreflightRead, setGitPreflightRead] = useState(0);
  const preflightWanted = mode && newLane && input.showControls && Boolean(originUrl);
  useEffect(() => {
    if (!preflightWanted || !originUrl) return undefined;
    const read = window.ade?.cloud?.gitPreflight;
    if (typeof read !== "function") return undefined;
    let cancelled = false;
    void read({ originUrl }).then(
      (result) => {
        if (!cancelled) setGitPreflight({ originUrl, result });
      },
      (error: unknown) => {
        // Unknown is never a block: the launch's own check still says why.
        console.warn("[chat] ADE Cloud git preflight failed", error);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [gitPreflightRead, originUrl, preflightWanted]);
  const gitRefusal = gitPreflight && gitPreflight.originUrl === originUrl && gitPreflight.result && !gitPreflight.result.ok
    ? gitPreflight.result
    : null;
  const recheckGitPreflight = useCallback(() => setGitPreflightRead((count) => count + 1), []);
  useEffect(() => {
    if (!preflightWanted) return undefined;
    return window.ade?.github?.onStatusChanged?.(() => recheckGitPreflight()) ?? undefined;
  }, [preflightWanted, recheckGitPreflight]);
  const refusedNow = gitRefusal != null;
  useEffect(() => {
    if (!preflightWanted || !refusedNow) return undefined;
    window.addEventListener("focus", recheckGitPreflight);
    return () => window.removeEventListener("focus", recheckGitPreflight);
  }, [preflightWanted, recheckGitPreflight, refusedNow]);
  // Back from Settings is a route change (no window focus): the parked Work
  // surface's tile turns visible again, and that re-reads while a refusal
  // holds Send. So does a hidden tile shown again.
  const visible = input.visible;
  const wasVisible = useRef(visible);
  useEffect(() => {
    const cameBack = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (cameBack && preflightWanted && refusedNow) recheckGitPreflight();
  }, [preflightWanted, recheckGitPreflight, refusedNow, visible]);
  /**
   * Why Send can't go to ADE Cloud now, shown above the box before Send:
   * a fact of the account (out of hours, all computers in use, disk full) or
   * a start refusal the composer can already see (a local file, an
   * "uncommitted" start, no GitHub origin, parallel models). A CLI draft
   * runs there: its lane is set up, then this window starts the CLI session
   * on the new computer.
   * The same sentences main would refuse with, so none appears after Send.
   */
  const { carried: antigravityCarried, nothingSignedIn: accountNothingSignedIn } = useAntigravityCarried(
    Boolean(mode && input.showControls && !input.isCliDraft && input.provider === "antigravity"),
    mode && input.showControls && !input.isCliDraft ? input.freeDefaultDraftKey ?? null : null,
  );
  const notice = useMemo<AdeCloudTrayNotice | null>(() => {
    if (!mode || !input.showControls) return null;
    // One rule for every start refusal, new lane or existing lane: while the
    // pick can't run this draft, the label says why and Send is off. The pick
    // stays, so switching back (to one model, to a chat) runs it again.
    if (input.parallelChatMode) {
      return {
        tone: "notice",
        message: "Parallel models runs on this computer. Pick This computer to use it.",
        short: "Parallel models runs here only.",
        actions: [],
      };
    }
    // Blocked or signed out: nothing can start or wake; reading still works.
    if (draft.doBlock) {
      return { tone: "blocked", message: draft.doBlock, short: `${BRAND.CLOUD_NAME} can't start work now.`, actions: [] };
    }
    // A new lane's size decides whether hours matter (Small never uses them).
    // A chat draft's send is the person's first message (Pricing v3: Free's Small starts free with ads); a CLI's is not.
    const mac = newLane && draft.os === "mac";
    const accountBlock = adeCloudAccountBlock(draft.account, { newLane, sizeId: newLane ? draft.tierId : null, personMessage: !input.isCliDraft, os: mac ? "mac" : null });
    if (accountBlock) return accountBlock;
    // A provider the server says can't run on a Mac, before the person starts.
    const macRefusal = mac ? cloudMacProviderRefusal(draft.macOffer, input.provider, input.isCliDraft ? "cli" : "chat", input.providerLabel) : null;
    if (macRefusal) return { tone: "notice", message: macRefusal, short: "This one can't run on a Mac.", actions: [] };
    // Antigravity runs on the sign-in the account carries from a computer of
    // the person's own. Known not carried, say how; on the web, also while
    // unknown (it can't carry one itself).
    if (!input.isCliDraft && input.provider === "antigravity" && (antigravityCarried === false || (antigravityCarried == null && isWebClientMode()))) {
      return {
        tone: "notice",
        message: ANTIGRAVITY_NOT_CARRIED_SENTENCE,
        short: "Sign in to Antigravity on your computer first.",
        actions: [],
      };
    }
    if (!newLane) return null;
    // ADE Web starts a new lane through the account server, which takes a
    // chat and its message. A CLI session needs a terminal on the new
    // computer, and files go up with the desktop's launch.
    if (isWebClientMode() && input.isCliDraft) {
      return {
        tone: "notice",
        message: `A CLI session on ${BRAND.CLOUD_NAME} starts from the ${BRAND.NAME} desktop app. Send a chat here, or pick one of your computers.`,
        short: `CLI on ${BRAND.CLOUD_NAME}: desktop app only.`,
        actions: [],
      };
    }
    // The account server can't finish a sign-in that runs only on the desktop:
    // the computer would wait on it until it gives up. Antigravity has its own
    // rule above (the carried sign-in).
    const remoteSignIn = isWebClientMode() && !input.isCliDraft && input.provider !== "antigravity" ? cloudRemoteSignInOf(input.provider) : null;
    if (remoteSignIn?.remoteSignIn === "desktop") {
      return {
        tone: "notice",
        message: cloudRemoteSignInRefusal(remoteSignIn),
        short: `${remoteSignIn.label} on ${BRAND.CLOUD_NAME}: desktop app only.`,
        actions: [],
      };
    }
    if (isWebClientMode() && input.attachments.length > 0) {
      return {
        tone: "notice",
        message: `Files go to a new ${BRAND.CLOUD_NAME} lane from the ${BRAND.NAME} desktop app. Remove them to send this chat from here.`,
        short: "Remove the files to send here.",
        actions: [],
      };
    }
    const problem = cloudLaneLaunchStartRefusal({
      args: {
        kind: input.isCliDraft ? "cli" : "chat",
        mode: "foreground",
        launchId: "",
        prompt: "",
        attachments: input.attachments,
        cloud: { sizeId: draft.tierId },
        ...(input.newLaneConfig ? { laneConfig: input.laneConfigOf(input.newLaneConfig) } : {}),
        ...(input.isCliDraft ? {} : { chat: { create: {} as ChatLaunchChatArgs["create"], message: { text: "", attachments: input.attachments } } }),
      },
      originUrl,
    });
    if (problem) return { tone: "notice", message: problem.message, short: problem.short, actions: [] };
    if (gitRefusal) {
      return {
        tone: "blocked",
        message: gitRefusal.message,
        short: "Connect GitHub to clone this repository.",
        actions: ["github"],
      };
    }
    return null;
  }, [
    antigravityCarried,
    draft.account,
    draft.doBlock,
    gitRefusal,
    draft.tierId,
    draft.os,
    draft.macOffer,
    mode,
    newLane,
    originUrl,
    input.attachments,
    input.newLaneConfig,
    input.laneConfigOf,
    input.isCliDraft,
    input.parallelChatMode,
    input.provider,
    input.providerLabel,
    input.showControls,
  ]);
  input.sendRef.current = mode
    ? {
        tierId: draft.tierId,
        sizeChoice: draft.pickedTier ? "picked" : "default",
        os: newLane ? draft.os : "linux",
        originUrl,
        tabBinding: input.tabBinding,
        lane: selectedLane,
        notice,
        connections: input.connections,
        resetTier: draft.resetTier,
      }
    : null;
  const openSettings = useCallback((action: AdeCloudTrayAction) => runAdeCloudTrayAction(action, navigate), [navigate]);

  /** A blocked Send: ask GitHub again when its refusal is what holds Send. */
  const recheckSendBlock = useCallback(() => {
    if (refusedNow) recheckGitPreflight();
  }, [recheckGitPreflight, refusedNow]);

  return { shelfLanes, selectedLane, newLane, notice, openSettings, recheckSendBlock, accountNothingSignedIn };
}
