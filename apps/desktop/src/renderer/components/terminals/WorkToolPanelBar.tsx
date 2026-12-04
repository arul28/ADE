import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CaretDown, CloudArrowUp, HandGrabbing, HandPalm } from "@phosphor-icons/react";
import { useId, type CSSProperties } from "react";
import type { DeviceKind } from "../../../shared/types/deviceSources";
import { sameMachineKey } from "../../../shared/machineAddress";
import { cn } from "../ui/cn";
import { MENU_CONTENT_CLASS, MENU_ITEM_CLASS } from "../ui/paneMenuTokens";
import { Spinner } from "../ui/Spinner";
import { WORK_TOOL_CHROME_CHIP, WORK_TOOL_CHROME_ROW } from "./workToolChrome";
import { chatCloudKind, DEVICE_KINDS, machinesForKind, railMachineName } from "./workToolCatalog";
import type { CatalogCardView } from "./useWorkToolCatalog";
import type { ToolMachine, ToolMachines } from "./useToolMachines";
import { MachineOsMark } from "./workToolTileMarks";
import { BRAND } from "../../../shared/brand";
import { cloudAdsViewOf, cloudPriceNowPair, cloudPricingOf, cloudRateCompactCounted, cloudRateText, type CloudRatePair } from "../../../shared/cloudAdPriceWords";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { useCloudAccount } from "../../state/cloudAccountStore";

/** The tool as a note to the agent names it. */
export function toolNoun(tile: Pick<CatalogCardView, "kind" | "label">): string {
  return tile.kind ? DEVICE_KINDS[tile.kind].noun : tile.label;
}

export type PanelBarMode = "agent" | "held" | "free";

/**
 * The rows above an open tool.
 *
 * - The agent is using it (`agent`): what it is doing, and Take over. The
 *   machine row ASKS the agent: a pick sends it a note ("Please switch the
 *   Apple simulator to …") on the chat's own send path, and changes nothing
 *   itself. The agent keeps its turn.
 * - The person took it over (`held`): Return to agent, and the person's own
 *   options. An agent that takes input mid-turn was told to leave it alone
 *   and is told when it is free; one that cannot (`canTellAgent` false) is
 *   told nothing, and the row says so.
 * - Nobody is (`free`): for a device, the machine it runs on, switched in
 *   place. A switch is this chat's device choice (`chat.setDeviceSource`, the
 *   setting `ade devices use` writes), so the tile, this row and the agent's
 *   next command agree. When the chat's brain cannot keep a choice
 *   (`viewOnly`), a pick changes only what this panel shows.
 */
export function WorkToolPanelBar({
  tile,
  mode,
  machines,
  cloudIphone,
  canChoose,
  viewOnly,
  chooseUnavailableReason,
  pendingMachineKey,
  canTellAgent,
  told,
  onChooseMachine,
  onAskMachine,
  onTakeOver,
  onHandBack,
}: {
  tile: CatalogCardView;
  mode: PanelBarMode;
  machines: readonly ToolMachine[];
  /** The account's ADE Cloud iPhone (`useToolMachines`): shown only when it is on; "update" says to update the chat's machine. */
  cloudIphone: ToolMachines["cloudIphone"];
  /** A machine can be picked here: kept for this chat, or for this view only (`viewOnly`). */
  canChoose: boolean;
  /** The chat's brain keeps no choice: a pick only changes what this panel shows. */
  viewOnly: boolean;
  /** Why no machine can be picked, or what a view-only pick means, in a sentence. */
  chooseUnavailableReason: string | null;
  /** The machine a switch of this tool is going to now: that chip is busy and the others wait. */
  pendingMachineKey: string | null;
  /** The chat's provider takes a note while it works (`inline`); a queue-only one does not. */
  canTellAgent: boolean;
  /** The agent was told about the take-over (`held` only). */
  told: boolean;
  onChooseMachine: (kind: DeviceKind, machine: ToolMachine) => void;
  onAskMachine: (kind: DeviceKind, machine: ToolMachine) => void;
  onTakeOver: (() => void) | null;
  onHandBack: () => void;
}) {
  const style = { ["--tool-color" as string]: tile.color } as CSSProperties;
  const noun = toolNoun(tile);
  let head = null;
  if (mode === "agent" && tile.activity) {
    head = (
      <div className={cn(WORK_TOOL_CHROME_ROW, "gap-2 px-3")} data-testid="work-tool-agent-bar">
        <span aria-hidden="true" className="ade-tool-tile-dot ade-tool-agent-dot" style={{ background: "var(--tool-color)" }} />
        <span className="min-w-0 flex-1 truncate font-sans text-[12.5px] text-fg/85" title={tile.activity.text}>
          <span className="font-medium text-fg">Agent</span>
          <span className="text-muted-fg">: </span>
          {tile.activity.text}
        </span>
        {onTakeOver ? (
          <button
            type="button"
            className={WORK_TOOL_CHROME_CHIP}
            onClick={onTakeOver}
            title={canTellAgent
              ? `Use the ${noun} yourself. The agent keeps working and is asked to leave it alone until you hand it back.`
              : `Use the ${noun} yourself. This agent can't be told while it works, so it may still use it.`}
          >
            <HandGrabbing size={13} weight="fill" />
            <span>Take over</span>
          </button>
        ) : null}
      </div>
    );
  } else if (mode === "held") {
    head = (
      <div className={cn(WORK_TOOL_CHROME_ROW, "gap-2 px-3")} data-testid="work-tool-held-bar">
        <HandPalm size={14} weight="fill" className="shrink-0" style={{ color: "var(--tool-color)" }} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate font-sans text-[12.5px] text-fg/85">
          You have the {noun}. {heldLine(canTellAgent, told)}
        </span>
        <button type="button" className={WORK_TOOL_CHROME_CHIP} onClick={onHandBack} title={`The agent can use the ${noun} again`}>
          <span>Return to agent</span>
        </button>
      </div>
    );
  }

  const kind = tile.kind;
  const machineRow = kind ? (
    <MachineRow
      tile={tile}
      kind={kind}
      machines={machines}
      cloudIphoneNeedsUpdate={cloudIphone === "update"}
      asking={mode === "agent"}
      canChoose={canChoose}
      viewOnly={viewOnly}
      chooseUnavailableReason={chooseUnavailableReason}
      pendingMachineKey={mode === "agent" ? null : pendingMachineKey}
      onPick={(machine) => (mode === "agent" ? onAskMachine(kind, machine) : onChooseMachine(kind, machine))}
    />
  ) : null;
  if (!head && !machineRow) return null;
  return (
    <div style={style} className="shrink-0">
      {head}
      {machineRow}
    </div>
  );
}

/** What the held row says about the agent. */
function heldLine(canTellAgent: boolean, told: boolean): string {
  if (told) return "The agent was asked to wait.";
  if (!canTellAgent) return "This agent can't be told while it works, so it may still use it.";
  return "The agent isn't working now.";
}

/** A machine chip's tooltip. */
function machineChipTitle(args: {
  noun: string;
  machine: ToolMachine;
  chosen: boolean;
  asking: boolean;
  enabled: boolean;
  viewOnly: boolean;
  chooseUnavailableReason: string | null;
}): string | undefined {
  const { noun, machine } = args;
  if (args.chosen) return args.viewOnly ? `Showing ${machine.name}'s ${noun}` : `This chat's ${noun} runs on ${machine.name}`;
  if (args.asking) return `Ask the agent to switch the ${noun} to ${machine.name}`;
  if (args.enabled && args.viewOnly) return `Show ${machine.name}'s ${noun} here. The agent's commands still pick with --machine.`;
  if (args.enabled) return `Use ${machine.name} for this chat's ${noun}s. The agent starts them there (same as ade devices use).`;
  return args.chooseUnavailableReason ?? undefined;
}

function chatMachineName(machines: readonly ToolMachine[]): string {
  const chat = machines.find((machine) => machine.isChat);
  return chat ? railMachineName(chat) : "this chat's machine";
}

/** Why the ADE Cloud iPhone isn't offered: the chat's machine runs an older ADE. */
export function cloudIphoneUpdateLine(machines: readonly ToolMachine[]): string {
  return `The ${BRAND.CLOUD_NAME} iPhone needs a newer ${BRAND.NAME} on ${chatMachineName(machines)}. Update ${BRAND.NAME} there, then open this again.`;
}

function rowLabel(asking: boolean, viewOnly: boolean): string {
  if (asking) return "Ask the agent to use";
  return viewOnly ? "Show from" : "Runs on";
}

/** The row's one quiet note on the right: why nothing can be picked, or what a view-only pick means. */
function rowNote(args: { enabled: boolean; asking: boolean; viewOnly: boolean; chooseUnavailableReason: string | null }): string | null {
  if (!args.enabled || (args.viewOnly && !args.asking)) return args.chooseUnavailableReason;
  return null;
}

/**
 * The DAEX Cloud iPhone's price, from the server's numbers: short for its
 * chip, whole for its tooltip. A running phone's own price now
 * (`pricing.phone`), else the catalog's. Null until the account is read.
 */
function useCloudIphonePrice(listed: boolean): { short: string; full: string } | null {
  const account = useCloudAccount(listed);
  if (!listed || !account) return null;
  const words = cloudUnitWords(account);
  const view = cloudPricingOf(account) ? cloudAdsViewOf(account) : null;
  // A running phone: what it costs now (its ad time may have ended while ads stay on).
  const live = cloudPricingOf(account)?.phone ?? null;
  if (live) {
    const now = cloudPriceNowPair(live);
    const leadAd = live.now === "ad";
    return { short: cloudRateCompactCounted(now, view, words, "minute", leadAd), full: cloudRateText(now, view, words, "minute", leadAd) };
  }
  const phone = account.catalog?.phone ?? null;
  const fullMilli = phone?.milliPerMinute ?? account.credits?.phoneMilliPerMinute ?? null;
  if (fullMilli == null || !Number.isFinite(fullMilli) || fullMilli < 0) return null;
  const pair: CloudRatePair = { fullMilli, adMilli: view ? phone?.adMilliPerMinute ?? null : null };
  return { short: cloudRateCompactCounted(pair, view, words, "minute"), full: cloudRateText(pair, view, words, "minute") };
}

const CHIP_CLASS = cn(WORK_TOOL_CHROME_CHIP, "h-6 shrink-0 rounded-full px-2.5");
const CHIP_CHOSEN_CLASS = "bg-[color-mix(in_srgb,var(--tool-color)_16%,transparent)] text-fg shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--tool-color)_55%,transparent)]";

function MachineRow({
  tile,
  kind,
  machines,
  cloudIphoneNeedsUpdate,
  asking,
  canChoose,
  viewOnly,
  chooseUnavailableReason,
  pendingMachineKey,
  onPick,
}: {
  tile: CatalogCardView;
  kind: DeviceKind;
  machines: readonly ToolMachine[];
  /** The chat's machine runs an ADE from before the cloud iPhone: the row says to update it. */
  cloudIphoneNeedsUpdate: boolean;
  /** The agent is using it: a pick asks the agent instead of switching. */
  asking: boolean;
  canChoose: boolean;
  viewOnly: boolean;
  chooseUnavailableReason: string | null;
  pendingMachineKey: string | null;
  onPick: (machine: ToolMachine) => void;
}) {
  const noteId = useId();
  // Only the machines that can run it: a machine that can't is not a choice.
  const able = machinesForKind(kind, machines, tile.machine);
  const cloudIphonePrice = useCloudIphonePrice(able.some((machine) => machine.isCloudIphone));
  if (!able.length) return null;
  const enabled = asking || canChoose;
  const noun = toolNoun(tile);
  // A chat on a DAEX Cloud Mac runs its simulators on that Mac: it is the one
  // choice, and the person's own Macs wait in a small "Other" menu.
  const onCloudMac = kind === "ios" && chatCloudKind(machines) === "mac";
  const main = onCloudMac ? able.filter((machine) => machine.isChat || machine.isCloudIphone) : able;
  const others = onCloudMac ? able.filter((machine) => !main.includes(machine)) : [];
  const isChosen = (machine: ToolMachine) => Boolean(tile.machine && sameMachineKey(tile.machine.key, machine.key));
  const isBusy = (machine: ToolMachine) => Boolean(pendingMachineKey && sameMachineKey(pendingMachineKey, machine.key));
  const note = rowNote({ enabled, asking, viewOnly, chooseUnavailableReason })
    ?? (onCloudMac && tile.machine?.isChat ? "This chat's Mac runs the simulator. No extra cost." : null);
  const chipTitle = (machine: ToolMachine) => {
    if (isBusy(machine)) return `Switching the ${noun} to ${machine.name}…`;
    const title = machineChipTitle({ noun, machine, chosen: isChosen(machine), asking, enabled, viewOnly, chooseUnavailableReason });
    return machine.isCloudIphone && cloudIphonePrice ? `${title ? `${title} ` : ""}It uses ${cloudIphonePrice.full}.` : title;
  };
  const chosenOther = others.find(isChosen) ?? null;
  const busyOther = others.find(isBusy) ?? null;
  return (
    <div className={cn(WORK_TOOL_CHROME_ROW, "@container gap-1 px-3")} data-testid="work-tool-machine-bar">
      <span className="mr-1 shrink-0 font-sans text-[12px] text-muted-fg">
        {rowLabel(asking, viewOnly)}
      </span>
      {/* The chips keep their width (scrolling only past the row's); the note gets what is left (never less than
          a few words) and truncates. Its whole text describes the choices, so a screen reader hears it on them. */}
      <div role="radiogroup" aria-label={`${tile.label} runs on`} aria-describedby={note ? noteId : undefined} className="flex min-w-0 flex-[0_1_auto] items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {main.map((machine) => {
          const chosen = isChosen(machine);
          const busy = isBusy(machine);
          return (
            <button
              key={machine.key}
              type="button"
              role="radio"
              aria-checked={chosen}
              aria-busy={busy || undefined}
              // A switch still out holds the row: one answer, not one per click.
              disabled={(!enabled && !chosen) || (Boolean(pendingMachineKey) && !busy && !chosen)}
              onClick={() => { if (!chosen && !pendingMachineKey) onPick(machine); }}
              title={chipTitle(machine)}
              className={cn(CHIP_CLASS, chosen ? CHIP_CHOSEN_CLASS : "text-fg/70", !machine.online && "opacity-55")}
              data-machine-key={machine.key}
            >
              {busy ? <Spinner /> : <MachineOsMark machine={machine} size={12} />}
              <span className="min-w-0 max-w-[140px] truncate">{railMachineName(machine)}</span>
              {machine.isCloudIphone && cloudIphonePrice ? <span className="text-[10.5px] text-muted-fg">{cloudIphonePrice.short}</span> : null}
              {!machine.online ? <span className="text-[10.5px] text-muted-fg">offline</span> : null}
            </button>
          );
        })}
        {others.length ? (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                aria-label={chosenOther ? `${tile.label} runs on ${chosenOther.name}. Other machines` : "Other machines"}
                disabled={(!enabled && !chosenOther) || (Boolean(pendingMachineKey) && !busyOther && !chosenOther)}
                title={chosenOther ? chipTitle(chosenOther) : `Run the ${noun} on one of your own Macs instead`}
                className={cn(CHIP_CLASS, chosenOther ? CHIP_CHOSEN_CLASS : "text-fg/70")}
                data-testid="work-tool-machine-other"
              >
                {busyOther ? <Spinner /> : chosenOther ? <MachineOsMark machine={chosenOther} size={12} /> : null}
                <span className="min-w-0 max-w-[140px] truncate">{chosenOther ? railMachineName(chosenOther) : "Other"}</span>
                <CaretDown size={10} weight="bold" aria-hidden="true" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="start" sideOffset={6} className={MENU_CONTENT_CLASS}>
                {others.map((machine) => {
                  const chosen = isChosen(machine);
                  return (
                    <DropdownMenu.Item
                      key={machine.key}
                      className={MENU_ITEM_CLASS}
                      disabled={chosen || !enabled || Boolean(pendingMachineKey)}
                      onSelect={() => onPick(machine)}
                      title={chipTitle(machine)}
                      data-machine-key={machine.key}
                    >
                      <MachineOsMark machine={machine} size={12} />
                      <span className="min-w-0 flex-1 truncate">{railMachineName(machine)}</span>
                      {!machine.online ? <span className="text-[10.5px] text-muted-fg">offline</span> : null}
                    </DropdownMenu.Item>
                  );
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        ) : null}
        {kind === "ios" && cloudIphoneNeedsUpdate && !onCloudMac ? (
          <span className="inline-flex h-6 shrink-0 items-center gap-1 px-1.5 font-sans text-[11.5px] text-muted-fg/70" title={cloudIphoneUpdateLine(machines)}>
            <CloudArrowUp size={12} weight="bold" aria-label={cloudIphoneUpdateLine(machines)} />
            <span className="hidden @[480px]:inline">{BRAND.CLOUD_NAME}: update {chatMachineName(machines)}</span>
          </span>
        ) : null}
      </div>
      {note ? (
        <span id={noteId} className="ml-auto min-w-[5rem] flex-[1_1_0%] truncate pl-2 text-right font-sans text-[11.5px] text-muted-fg/70" title={note}>
          {note}
        </span>
      ) : null}
    </div>
  );
}
