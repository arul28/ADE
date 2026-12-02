import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { EyeSlash, UserMinus } from "@phosphor-icons/react";
import { ACCOUNT_MACHINE_MENU_LABELS } from "../../../shared/accountDirectory";
import { cloudCatalogOf, cloudMachineSelfUpdating, type CloudMachine } from "../../../shared/adeCloud";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { accountMachineDisplayName } from "../../../shared/accountDirectory";
import { accountMachinePresence, machineIsAwake } from "../../../shared/machinePresence";
import type { AdeAccountMachine, RemoteRuntimeTarget } from "../../../shared/types";
import { useActivityStore } from "../../state/activityStore";
import { AdeCloudMachineRow, CloudBoxStrip, CloudGroupBanners, CloudGroupHead, cloudDeletedRow, cloudParkedRow } from "./CloudMachineGroup";
import { isDeletedCloudRow, matchCloudBoxes } from "./cloudMachineModel";
import type { MachineAction } from "./MachineActionsMenu";
import type { MachineRow, MachineSection, MachineSections } from "./remoteMachineModel";
import { cloudBoxContext, useCloudBoxActions, type CloudBoxContext } from "./useCloudBoxActions";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import { useCloudMachines } from "./useCloudMachines";
import { isAdeCloudComputer, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { BRAND } from "../../../shared/brand";
import { isCloudMacMachine } from "../../../shared/cloudMac";
import { wokenMachineConnectWaitMs } from "../../../shared/wokenMachine";

/** While a box's row lags, how often the account list is read again. */
const CLOUD_ROW_CATCH_UP_REFRESH_MS = 15_000;
/**
 * How long a running box's row may lag (still asleep) before the list stops
 * re-reading. A DAEX Cloud Mac's brain starts minutes after the Mac reads
 * running, so a Mac's row gets its whole start (`wokenMachineConnectWaitMs`).
 */
const cloudRowCatchUpMs = (mac: boolean) => (mac ? wokenMachineConnectWaitMs(true) : 3 * 60_000);

/** What a row in the ADE Cloud group carries beyond the ordinary row. */
export type RowExtras = {
  footer?: ReactNode;
  extraActions?: MachineAction[];
  hideLocalRemove?: boolean;
  parked?: { label: string; action: ReactNode } | null;
  /** A cloud computer that updates itself: its card shows the update line, so the row has no Update button. */
  selfUpdating?: boolean;
};

/**
 * The ADE Cloud group of the machine list: the account's boxes matched to
 * their rows, the extras each row gets, the rows that leave their section for
 * the group, and the group itself. Account-level (cloud access is the account's),
 * so the reads and every box action go out with no pin.
 */
export function useCloudMachineGroup(args: {
  /** Only where the account list comes in: without it no box can find its row. */
  enabled: boolean;
  accountMachines: readonly AdeAccountMachine[] | undefined;
  /** Whether the account's machine list was read; otherwise "not in ADE" is unknown. */
  accountKnown: boolean;
  sections: MachineSections;
  accountMachineForTarget: (target: RemoteRuntimeTarget) => AdeAccountMachine | null;
  /** Drops this computer's saved connection to a removed or deleted machine. */
  forgetTarget: (targetId: string) => Promise<void>;
  setAccountRowError: (machineKey: string, message: string) => void;
  onAccountMachinesChanged?: () => void;
  onOpenSettings?: (() => void) | null;
}) {
  const {
    accountMachines,
    accountKnown,
    sections,
    accountMachineForTarget,
    forgetTarget,
    setAccountRowError,
    onAccountMachinesChanged,
    onOpenSettings,
  } = args;
  const cloudEnabled = useAdeCloudEnabled();
  const cloudMachines = useCloudMachines(args.enabled && cloudEnabled && isAdeAvailable(window.ade?.cloud?.listMachines));
  const cloudResult = cloudMachines.result;
  const cloudBoxes = useMemo(
    () => (cloudResult?.state === "ok" ? cloudResult.machines : []),
    [cloudResult],
  );
  const cloudByMachineKey = useMemo(
    () => matchCloudBoxes(cloudBoxes, accountMachines ?? []),
    [cloudBoxes, accountMachines],
  );
  // A box the provider just woke (or resized) runs before its brain reports in,
  // so its row still says asleep. Read the account list again every 15 s
  // until the row catches up, for at most 3 minutes (a Mac: its start); no standing poll.
  const { cloudRowsBehind, cloudMacRowBehind } = useMemo(() => {
    const keys: string[] = [];
    let mac = false;
    for (const [machineKey, box] of cloudByMachineKey) {
      if (box.state !== "running") continue;
      const machine = (accountMachines ?? []).find((entry) => entry.machineKey === machineKey);
      if (machine && !machineIsAwake(accountMachinePresence(machine, { connected: false }))) {
        keys.push(machineKey);
        mac ||= isCloudMacMachine(box);
      }
    }
    return { cloudRowsBehind: keys.sort().join(","), cloudMacRowBehind: mac };
  }, [cloudByMachineKey, accountMachines]);
  // When the lag started, and for which rows. A newly lagging row (another
  // box woken) starts a new window; a row that caught up does not.
  const cloudBehindSince = useRef<{ keys: Set<string>; since: number } | null>(null);
  useEffect(() => {
    if (!cloudRowsBehind || !onAccountMachinesChanged) {
      cloudBehindSince.current = null;
      return;
    }
    const keys = new Set(cloudRowsBehind.split(","));
    const previous = cloudBehindSince.current;
    const since = previous && [...keys].every((key) => previous.keys.has(key)) ? previous.since : Date.now();
    cloudBehindSince.current = { keys, since };
    if (Date.now() - since > cloudRowCatchUpMs(cloudMacRowBehind)) return;
    // Re-armed by each new account list, so one read at a time.
    const timer = window.setTimeout(() => onAccountMachinesChanged(), CLOUD_ROW_CATCH_UP_REFRESH_MS);
    return () => window.clearTimeout(timer);
  }, [cloudRowsBehind, cloudMacRowBehind, onAccountMachinesChanged, accountMachines]);

  const activityItemsById = useActivityStore((state) => state.itemsById);
  const activityItems = useMemo(() => Object.values(activityItemsById), [activityItemsById]);

  /** The account row a list row is (directly, or through its saved connection). */
  const rowAccountMachine = useCallback((row: MachineRow): AdeAccountMachine | null => {
    if (row.kind === "account") return row.machine;
    if (row.kind === "saved") return accountMachineForTarget(row.target);
    return null;
  }, [accountMachineForTarget]);
  const rowBox = useCallback((row: MachineRow): CloudMachine | null => {
    const machineKey = rowAccountMachine(row)?.machineKey
      ?? (row.kind === "saved" ? row.target.pairedMachine?.machineKey ?? null : null);
    if (!machineKey) return null;
    return cloudByMachineKey.get(machineKey) ?? cloudBoxes.find((box) => box.machineKey === machineKey) ?? null;
  }, [cloudBoxes, cloudByMachineKey, rowAccountMachine]);
  // A row the account (or a cloud connection) knows as an ADE Cloud computer,
  // for when the provider's list did not answer and no box stands for it.
  const cloudIndex = useAdeCloudLaneComputers();
  const rowIsCloudComputer = useCallback((row: MachineRow): boolean => isAdeCloudComputer({
    machineKey: rowAccountMachine(row)?.machineKey ?? (row.kind === "saved" ? row.target.pairedMachine?.machineKey ?? null : null),
    hostname: row.kind === "saved" ? row.target.hostname ?? null : null,
    targetId: row.kind === "saved" ? row.target.id : null,
  }, cloudIndex), [cloudIndex, rowAccountMachine]);

  const cloudActions = useCloudBoxActions({
    refresh: cloudMachines.refresh,
    onAccountChanged: onAccountMachinesChanged,
    forgetTarget,
  });

  const boxContext = useCallback((box: CloudMachine, row: MachineRow | null): CloudBoxContext => cloudBoxContext({
    box,
    accountMachine: row ? rowAccountMachine(row) : null,
    name: row?.kind === "saved" ? row.target.name : null,
    targetId: row?.kind === "saved" ? row.target.id : row?.kind === "account" ? row.matchedTargetId : null,
    activityItems,
    accountKnown,
  }), [accountKnown, activityItems, rowAccountMachine]);

  // A row puts Wake where Connect goes; a box with no row gets it on its card.
  const boxStrip = (ctx: CloudBoxContext, wakeOnCard: boolean) => (
    <CloudBoxStrip
      box={ctx.box}
      catalog={cloudCatalogOf(cloudResult?.account)}
      words={cloudUnitWords(cloudResult?.account)}
      account={cloudResult?.account ?? null}
      work={ctx.work}
      pending={cloudActions.pendingById[ctx.box.instanceId] ?? null}
      approvalUrl={cloudActions.approvalById[ctx.box.instanceId] ?? null}
      error={cloudActions.errorById[ctx.box.instanceId] ?? null}
      onDismissError={() => cloudActions.dismissError(ctx.box.instanceId)}
      onWake={wakeOnCard ? () => void cloudActions.wake(ctx) : null}
      onRetryUpdate={() => void cloudActions.update(ctx)}
      onOpenSettings={onOpenSettings}
    />
  );

  /**
   * The extras every row gets: a cloud box its strip and box actions, any
   * other account machine Remove from account and Forget.
   */
  function rowExtrasFor(row: MachineRow): RowExtras {
    const accountMachine = rowAccountMachine(row);
    const box = rowBox(row);
    const onAccountError = (message: string) => {
      if (accountMachine) setAccountRowError(accountMachine.machineKey, message);
    };
    if (box) {
      const ctx = boxContext(box, row);
      return {
        footer: boxStrip(ctx, false),
        extraActions: cloudActions.actionsFor(ctx, onAccountError),
        // Delete computer takes the saved connection with it; without an
        // account row, the row keeps its own Remove from this computer.
        hideLocalRemove: ctx.accountMachine != null,
        selfUpdating: cloudMachineSelfUpdating(box),
        parked: cloudParkedRow(box, ctx.name, cloudActions.pendingById[box.instanceId] ?? null, () => void cloudActions.wake(ctx)),
      };
    }
    if (!accountMachine) return {};
    const name = row.kind === "saved" ? row.target.name : accountMachineDisplayName(accountMachine) ?? "this computer";
    // A box deleted on the provider site leaves its row on the account, offline for good.
    const deletedBox = cloudResult?.state === "ok" && isDeletedCloudRow(accountMachine, cloudResult.deletedInstanceIds ?? []);
    const targetId = row.kind === "saved" ? row.target.id : row.kind === "account" ? row.matchedTargetId : null;
    const removeFromAde = () => void cloudActions.removeFromAde({
      machine: accountMachine,
      name,
      targetId,
      onError: onAccountError,
    });
    const forgetFromAccount = () => void cloudActions.forgetFromAccount({
      machine: accountMachine,
      name,
      targetId,
      deletedOnCloud: deletedBox,
      onError: onAccountError,
    });
    // A row whose cloud computer was deleted on the provider's side only
    // needs its entry gone: Forget is the cleanup, nothing is left to sign out.
    if (deletedBox) {
      return {
        extraActions: [{
          key: "forget-ade",
          label: ACCOUNT_MACHINE_MENU_LABELS.forget,
          ariaLabel: `Forget ${name}`,
          icon: <EyeSlash size={14} />,
          onSelect: forgetFromAccount,
        }],
        parked: cloudDeletedRow(name, forgetFromAccount),
      };
    }
    return {
      extraActions: [
        {
          key: "remove-ade",
          label: ACCOUNT_MACHINE_MENU_LABELS.remove,
          ariaLabel: `Remove ${name} from your ${BRAND.NAME} account`,
          icon: <UserMinus size={14} />,
          danger: true,
          onSelect: removeFromAde,
        },
        {
          key: "forget-ade",
          label: ACCOUNT_MACHINE_MENU_LABELS.forget,
          ariaLabel: `Forget ${name}`,
          icon: <EyeSlash size={14} />,
          onSelect: forgetFromAccount,
        },
      ],
      parked: null,
    };
  }

  // Rows that are cloud boxes leave their section for the ADE Cloud group,
  // which keeps the order Connected, Not connected, Not reachable.
  const cloudRows: Array<{ row: MachineRow; section: MachineSection; box: CloudMachine }> = [];
  const listedSections: Record<MachineSection, MachineRow[]> = { connected: [], available: [], unavailable: [] };
  const matchedBoxIds = new Set<string>();
  for (const section of ["connected", "available", "unavailable"] as const) {
    for (const row of sections[section]) {
      const box = rowBox(row);
      if (box) {
        if (!matchedBoxIds.has(box.instanceId)) {
          matchedBoxIds.add(box.instanceId);
          cloudRows.push({ row, section, box });
        }
        continue;
      }
      const accountMachine = rowAccountMachine(row);
      const deletedBox = cloudResult?.state === "ok"
        && accountMachine != null
        && isDeletedCloudRow(accountMachine, cloudResult.deletedInstanceIds ?? []);
      if (!deletedBox && rowIsCloudComputer(row)) {
        // ADE Cloud is one machine: a live cloud computer never lists as one
        // of the person's own, even before the provider box list answers or
        // when its saved row has no machineKey for `rowBox`. Provider-deleted
        // boxes stay listed so the user can forget them.
        continue;
      }
      listedSections[section].push(row);
    }
  }
  // Boxes ADE made that no row stands for: joining, removed from ADE, or
  // never signed in. They still use hours; the ADE Cloud dashboard lists them.
  const looseBoxes = cloudBoxes.filter((box) => !matchedBoxIds.has(box.instanceId));
  const cloudGroupBoxes = [...cloudRows.map(({ box }) => box), ...looseBoxes];
  // ADE Cloud is one machine every account has: always one row, also with no
  // lanes yet. Only a window with no ADE account (not connected) leaves it out.
  const showCloudGroup = args.enabled && cloudEnabled && cloudResult?.state !== "not_connected";

  const cloudAccount = cloudResult?.state === "ok" ? cloudResult.account : null;

  /**
   * The group: one "ADE Cloud" machine row, never a row per computer. Each
   * lane's computer is ADE's business; the lanes, their sizes and their
   * actions live in Settings › ADE Cloud, named by lane.
   */
  function renderGroup(): ReactNode {
    if (!showCloudGroup) return null;
    return (
      <div className="ade-cx-section" data-machine-group="cloud">
        <CloudGroupHead boxes={cloudGroupBoxes} loading={cloudMachines.loading} account={cloudAccount} />
        <CloudGroupBanners
          result={cloudResult}
          loadError={cloudMachines.loadError}
          onRetry={cloudMachines.refresh}
          onOpenSettings={onOpenSettings}
        />
        <div className="ade-cx-list">
          <AdeCloudMachineRow
            boxes={cloudGroupBoxes}
            account={cloudAccount}
            known={cloudResult?.state === "ok"}
            onOpenSettings={onOpenSettings}
          />
        </div>
        {cloudActions.dialog}
      </div>
    );
  }


  return {
    rowExtrasFor,
    /** The list's sections without the rows that moved to the group. */
    listedSections,
    showGroup: showCloudGroup,
    renderGroup,
  };
}
