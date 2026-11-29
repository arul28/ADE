import { useMemo, useState, type CSSProperties } from "react";
import { cloudCatalogOf, cloudHoursLeftMilli, type CloudAccountState } from "../../../shared/adeCloud";
import type { CloudLaneWithoutComputer } from "../../../shared/cloudLaneLife";
import { cloudTiers, isCloudTierId, type CloudTierId } from "../../../shared/cloudTiers";
import { pickCloudDefaultTier } from "../../lib/cloudDefaultTier";
import { pickNewComputerSize } from "../../state/adeCloudChatQueue";
import { useRootAppStore } from "../../state/appStore";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { adeCloudDoBlock, useAdeCloudAccess } from "../../state/cloudAccess";
import { useCloudAccount } from "../../state/cloudAccountStore";
import { SAVED_CHAT_COMPUTER_GONE_MESSAGE, type SavedChatLocation } from "../../state/cloudSavedChats";
import { CloudSizeButton, TRAY_ACTION_LABEL } from "../chat/AdeCloudComposerParts";
import { adeCloudAccountBlock, type AdeCloudTrayAction } from "../chat/useAdeCloudDraft";
import { CloudMark } from "../remoteTargets/cloudBrand";
import { Banner, NoticePopover, type NoticeAction } from "../ui/notice";
import { cloudAdsViewOf, cloudPricingOf } from "../../../shared/cloudAdPriceWords";
import { cloudLaneRestartOs, cloudLaneRestartProblem, cloudLaneRestartTier, useStartLaneOnNewComputer } from "./CloudLaneWithoutComputer";
import { CLOUD_MAC_NAME, cloudMacOfferOf } from "../../../shared/cloudMac";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import {
  CLOUD_LANE_WITHOUT_COMPUTER_DELETE_LABEL,
  CLOUD_QUEUE_SIZE_ID,
  canDeleteCloudLaneWithoutComputer,
  cloudLaneWithoutComputerBranch,
  cloudLaneWithoutComputerFate,
  cloudLaneWithoutComputerRowNow,
  cloudQueueSizeLabel,
  cloudTierLabel,
  deleteCloudLaneWithoutComputer,
  onlyChatsLeftSentence,
  savedChatFateSentence,
  type CloudLaneWithoutComputerRow,
} from "./cloudLanesWithoutComputer";
import { BRAND } from "../../../shared/brand";

/**
 * A lane whose ADE Cloud computer was deleted looks like a sleeping one: the
 * lane and its chats stay as they were, and one inline banner says the
 * computer was deleted and what the next message does. Shown in the chat's
 * banner stack (a kept lane's chat and a plain deleted computer's saved chat
 * alike) and in the Lanes tab's detail of such a lane.
 *
 * A send in the chat goes through the account's queue
 * (`sendThroughCloudQueue`): the server makes a new computer for the lane at
 * the size picked in the banner's chip, else at the lane's last size (the
 * kept lane's `sizeId`, a Mac lane's Mac), else at ADE's size, Small or
 * bigger (`cloudQueueSizeLabel`), and continues the chat there. A server without the queue gets a kept lane's
 * old path, a new chat on a new computer at the old size
 * (`startFreedLaneChat`). When a new computer can't start, the banner turns
 * to a warning with the reason, and the composer's Send is off with the same
 * reason (`blocked.message` in its send-blocked chain).
 *
 * Everything it does is account level: the kept lane, the saved chats, the
 * account's hours and disk. Nothing goes through a pin.
 */

export type CloudLaneComputerDeleted = {
  laneId: string;
  laneName: string;
  /** What happened to the computer, in the shared words (`cloudComputerFateSentence`). */
  fate: string;
  /** The branch a new computer starts on, or null when ADE never learned it. */
  branch: string | null;
  /** The size a new computer starts at, as the catalog names it. */
  sizeLabel: string;
  /** The new computer is a Mac (a kept Mac lane's own start): no size, the Mac's words. */
  mac: boolean;
  /** The lane's last computer was a Mac: the chip offers Linux | Mac, and Mac is its own (no pick). */
  macLane: boolean;
  /** The size the chip shows: the person's pick, else the lane's last size; null is ADE's size. */
  chipTier: CloudTierId | null;
  /** Why no new computer can start now, and the fixes that reason implies. */
  blocked: { message: string; actions: AdeCloudTrayAction[] } | null;
  kept: CloudLaneWithoutComputer | null;
};

/**
 * The banner's facts for a chat (or a lane) whose computer is gone. `viaQueue`:
 * the next step is the account's queue (a send in the chat); false is a kept
 * lane's own new computer at its old size. Pure.
 */
export function cloudLaneComputerDeletedFacts(input: {
  laneId: string;
  laneName: string;
  kept: CloudLaneWithoutComputer | null;
  /** The saved chats' answer for their computer, when the lane wasn't kept. */
  computer: SavedChatLocation["row"]["computer"] | null;
  /** The lane's branch as its saved chats list it, when not kept. */
  branch?: string | null;
  account: CloudAccountState | null;
  /** Why ADE Cloud can't start or wake anything now (`adeCloudDoBlock`: blocked, signed out), or null. */
  doBlock: string | null;
  defaultTier: CloudTierId;
  viaQueue: boolean;
  /** The size picked in the banner's chip for the new computer (`useNewComputerSize`), queue only. */
  picked?: CloudTierId | null;
  binding: OpenProjectBinding | null;
  originUrl: string | null;
}): CloudLaneComputerDeleted {
  const { kept, account } = input;
  const fate = kept ? cloudLaneWithoutComputerFate({ kept, computer: null }) : savedChatFateSentence(input.computer);
  const branch = cloudLaneWithoutComputerBranch(kept, input.branch ?? null);
  // A send through the queue makes the lane's last size (`sizeId`; left out by an older server) unless a size is
  // picked, which wins on Linux, also for a Mac lane. A kept lane's own start keeps its old shape.
  const last = input.viaQueue ? kept?.sizeId : undefined;
  const picked = input.viaQueue ? input.picked ?? null : null;
  // A kept Mac lane continues on a Mac: its own start and a send through the queue both make one.
  const macLane = kept != null && (last !== undefined ? last === "mac" && cloudMacOfferOf(account) != null : cloudLaneRestartOs(kept, account) === "mac");
  const mac = macLane && !picked;
  const chipTier = picked ?? (last && isCloudTierId(last) ? last : null);
  // The size the send makes is the size the refusal is for: credits and the computer limit, as a new start of it.
  const shownSize = chipTier && !mac ? { sizeId: chipTier, personMessage: true } : {};
  const accountBlock = adeCloudAccountBlock(account, { newLane: true, os: mac ? "mac" : null, ...shownSize });
  // Without the queue, the new computer starts from this window: a kept lane's own start, or nothing.
  const localProblem = input.viaQueue
    ? null
    : kept ? cloudLaneRestartProblem(kept, input.binding, input.originUrl) : SAVED_CHAT_COMPUTER_GONE_MESSAGE;
  const blocked = input.doBlock
    ? { message: input.doBlock, actions: [] }
    : accountBlock
      ? { message: accountBlock.message, actions: accountBlock.actions }
      : localProblem ? { message: localProblem, actions: [] } : null;
  return {
    laneId: input.laneId,
    laneName: kept?.laneName ?? input.laneName,
    fate,
    branch,
    sizeLabel: mac
      ? CLOUD_MAC_NAME
      : chipTier
        ? cloudTierLabel(account, chipTier)
        : input.viaQueue || !kept ? cloudQueueSizeLabel(account) : cloudTierLabel(account, cloudLaneRestartTier(kept, account, input.defaultTier)),
    mac,
    macLane,
    chipTier,
    blocked,
    kept,
  };
}

/** "Why?": why ADE Cloud deletes a computer, and what stays. ADE's own words, so they show in replays. */
function WhyComputerDeleted({ onOpenPlans }: { onOpenPlans?: (() => void) | null }) {
  const [open, setOpen] = useState(false);
  return (
    <NoticePopover
      open={open}
      onOpenChange={setOpen}
      width={300}
      unmask
      trigger={(
        <button
          type="button"
          className="ml-1 rounded px-0.5 font-medium text-fg/75 underline decoration-fg/25 underline-offset-2 hover:bg-fg/[0.06] hover:text-fg"
          aria-label={`Why ${BRAND.CLOUD_NAME} deleted this computer`}
        >
          Why?
        </button>
      )}
    >
      <p className="m-0 text-[12px] leading-snug text-fg/85">
        {BRAND.CLOUD_NAME} deletes a computer that isn&apos;t used for a while, or to fit your plan, so it doesn&apos;t use your credits and disk.
      </p>
      <p className="m-0 text-[12px] leading-snug text-fg/85">
        Your chats and the work that isn&apos;t on GitHub stay on your account. A new computer gets them back.
      </p>
      {onOpenPlans ? (
        <button
          type="button"
          className="self-start rounded px-0.5 text-[12px] font-medium text-fg/75 underline decoration-fg/25 underline-offset-2 hover:bg-fg/[0.06] hover:text-fg"
          onClick={() => {
            setOpen(false);
            onOpenPlans();
          }}
        >
          See plans
        </button>
      ) : null}
    </NoticePopover>
  );
}

/** Delete for the banner: the same flow the old lanes-without-a-computer list ran, with its confirm. */
function useDeleteAction(facts: CloudLaneComputerDeleted, row: CloudLaneWithoutComputerRow | null): NoticeAction | null {
  const [busy, setBusy] = useState(false);
  // The row as the stores hold it at the click: its chats and slices now.
  const target = () => row ?? cloudLaneWithoutComputerRowNow(facts.laneId, facts.kept, facts.laneName);
  const preview = row ?? { kept: facts.kept, sessions: [] };
  if (!canDeleteCloudLaneWithoutComputer(preview)) return null;
  return {
    label: CLOUD_LANE_WITHOUT_COMPUTER_DELETE_LABEL,
    variant: "secondary",
    busy,
    onClick: () => {
      if (busy) return;
      setBusy(true);
      void deleteCloudLaneWithoutComputer(target()).finally(() => setBusy(false));
    },
  };
}

/**
 * The size chip of the new computer a chat's next message makes: the lane's
 * last size (a Mac lane's Mac, with Linux | Mac), else ADE's size (Small, or
 * bigger if the project needed it), until the person picks one. Picking Mac
 * again drops the pick: the lane's own Mac is what an unpicked send makes.
 */
function NewComputerSizeChip({ machineKey, account, facts }: { machineKey: string; account: CloudAccountState | null; facts: CloudLaneComputerDeleted }) {
  const defaultTier = useRootAppStore((state) => state.cloudDefaultTier);
  const tiers = useMemo(() => cloudTiers(cloudCatalogOf(account)), [account]);
  const macOffer = facts.macLane ? cloudMacOfferOf(account) : null;
  return (
    <CloudSizeButton
      tiers={tiers}
      tierId={facts.chipTier ?? CLOUD_QUEUE_SIZE_ID}
      macOffer={macOffer}
      os={facts.mac ? "mac" : "linux"}
      onChooseOs={macOffer ? (os) => pickNewComputerSize(machineKey, os === "mac" ? null : facts.chipTier ?? defaultTier) : undefined}
      defaultTier={defaultTier}
      onChoose={(tier) => pickNewComputerSize(machineKey, tier)}
      onSetDefault={pickCloudDefaultTier}
      hoursLeftMilli={account ? cloudHoursLeftMilli(account) : null}
      words={cloudUnitWords(account)}
      priced={cloudPricingOf(account) ? { view: cloudAdsViewOf(account) } : null}
    />
  );
}

export function CloudLaneComputerDeletedBanner({
  facts,
  where = "chat",
  row = null,
  onOpenSettings,
  onOpenChat,
  newComputer = null,
  sizeMachineKey = null,
  style,
}: {
  facts: CloudLaneComputerDeleted;
  /** `chat`: in the chat's banner stack. `lane`: the Lanes tab's detail of the lane. */
  where?: "chat" | "lane";
  /** The lane's row, when the surface holds one (Lanes); a chat reads it at the click. */
  row?: CloudLaneWithoutComputerRow | null;
  /** Settings › ADE Cloud, opened where a fix is (the composer's `openSettings`). */
  onOpenSettings?: ((action: AdeCloudTrayAction) => void) | null;
  /** Lanes: open the lane's newest chat. */
  onOpenChat?: (() => void) | null;
  /** Lanes, a kept lane with no chat: its own "New computer". */
  newComputer?: { start: () => void; busy: boolean } | null;
  /** A chat whose next message goes through the account's queue: the deleted computer's key, for the new computer's size chip. */
  sizeMachineKey?: string | null;
  style?: CSSProperties;
}) {
  const deleteAction = useDeleteAction(facts, row);
  const account = useCloudAccount(Boolean(sizeMachineKey));
  const branch = facts.branch ?? "the lane's branch";
  // A refusal for the size shown keeps the chip, so the person can pick another.
  const sizeChip = sizeMachineKey ? <NewComputerSizeChip machineKey={sizeMachineKey} account={account} facts={facts} /> : undefined;
  // In Lanes, a lane with no kept record is only its saved chats: say so, so its Delete reads plainly.
  const onlyChats = where === "lane" && !facts.kept && row && row.sessions.length > 0 ? onlyChatsLeftSentence(row.sessions.length) : null;
  if (facts.blocked) {
    const fixes: NoticeAction[] = onOpenSettings
      ? facts.blocked.actions.map((action) => ({ label: TRAY_ACTION_LABEL[action], onClick: () => onOpenSettings(action) }))
      : [];
    return (
      <Banner
        layout="inline"
        style={style}
        testId="cloud-lane-computer-deleted"
        model={{
          id: "cloud-lane-computer-deleted-blocked",
          tone: "warning",
          icon: <CloudMark size={13} brand />,
          title: `${BRAND.NAME} can't make a new computer for this lane`,
          detail: onlyChats ? `${facts.blocked.message} ${onlyChats}` : facts.blocked.message,
          actions: [...fixes, ...(onOpenChat ? [{ label: "Open chat", variant: "secondary" as const, onClick: onOpenChat }] : []), ...(deleteAction ? [deleteAction] : [])],
          extra: sizeChip,
        }}
      />
    );
  }
  const next = where === "chat"
    ? facts.mac
      ? `Your next message starts a new Mac on ${branch} and continues this chat there.`
      : `Your next message makes a new computer on ${branch}, at ${facts.sizeLabel}, and continues this chat there.`
    : newComputer
      ? facts.mac ? `A new Mac for it starts on ${branch}.` : `A new computer for it starts on ${branch}, at ${facts.sizeLabel}.`
      : facts.mac
        ? `A message in its chat starts a new Mac on ${branch} and continues the chat there.`
        : `A message in its chat makes a new computer on ${branch}, at ${facts.sizeLabel}, and continues the chat there.`;
  const primary: NoticeAction[] = newComputer
    ? [{ label: newComputer.busy ? "Starting…" : facts.mac ? "Start the Mac" : "New computer", busy: newComputer.busy, onClick: newComputer.start }]
    : onOpenChat ? [{ label: "Open chat", onClick: onOpenChat }] : [];
  return (
    <Banner
      layout="inline"
      style={style}
      testId="cloud-lane-computer-deleted"
      model={{
        id: "cloud-lane-computer-deleted",
        tone: "info",
        icon: <CloudMark size={13} brand />,
        title: `This lane's ${BRAND.CLOUD_NAME} computer was deleted`,
        detail: (
          <>
            {facts.fate} {onlyChats ? `${onlyChats} ` : ""}{next}
            <WhyComputerDeleted onOpenPlans={onOpenSettings ? () => onOpenSettings("upgrade") : null} />
          </>
        ),
        actions: [...primary, ...(deleteAction ? [deleteAction] : [])],
        extra: sizeChip,
      }}
    />
  );
}

/**
 * The Lanes tab's detail of a lane whose computer was deleted: its name and
 * the banner. Opening a row with chats goes to its newest chat (Work); this
 * shows when the lane is opened another way (the first lane, the keys) or
 * has no chat yet.
 */
export function CloudLaneWithoutComputerDetail({
  row,
  binding,
  originUrl,
  defaultTier,
  onOpenChat,
  onOpenSettings,
}: {
  row: CloudLaneWithoutComputerRow;
  binding: OpenProjectBinding | null;
  originUrl: string | null;
  defaultTier: CloudTierId;
  onOpenChat: ((sessionId: string) => void) | null;
  onOpenSettings: (action: AdeCloudTrayAction) => void;
}) {
  const account = useCloudAccount();
  const doBlock = adeCloudDoBlock(useAdeCloudAccess());
  const newest = row.sessions[0] ?? null;
  // A lane with no chat starts its own new computer; one with chats goes on in its chat.
  const startsOwn = !newest && row.kept != null;
  const start = useStartLaneOnNewComputer(startsOwn ? row.kept : null, account);
  const facts = cloudLaneComputerDeletedFacts({
    laneId: row.laneId,
    laneName: row.laneName,
    kept: row.kept,
    computer: row.computer,
    branch: row.lane?.branchRef ?? null,
    account,
    doBlock,
    defaultTier,
    viaQueue: !startsOwn && Boolean(window.ade?.cloud?.sendChatMessage),
    binding,
    originUrl,
  });
  const shown = startsOwn && start.problem && !facts.blocked ? { ...facts, blocked: { message: start.problem, actions: [] } } : facts;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="lane-detail-cloud-computer-deleted">
      <div className="shrink-0 px-4 pt-3">
        <div className="truncate text-[13px] font-medium text-fg">{row.laneName}</div>
      </div>
      <CloudLaneComputerDeletedBanner
        facts={shown}
        where="lane"
        row={row}
        onOpenSettings={onOpenSettings}
        onOpenChat={newest && onOpenChat ? () => onOpenChat(newest.id) : null}
        newComputer={startsOwn ? { start: () => void start.start(), busy: start.busy } : null}
        style={{ margin: "8px 16px", flexShrink: 0 }}
      />
    </div>
  );
}
