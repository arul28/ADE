/**
 * The provider list: one ordered list of small tiles. Each has the maker's
 * logo on a tile of its colour, the name, the one fact that matters (accounts
 * and models when it works, what is wrong when it does not), one status chip
 * and, when it needs one, one action. Each tile opens the provider's own page,
 * where the rest lives. With several computers (`EverywhereGrid`) a tile says
 * how many accounts the provider has, and where.
 */
import React, { useMemo, useState } from "react";
import { CaretDown, CaretRight } from "@phosphor-icons/react";
import { BRAND } from "../../../../shared/brand";
import { isAgentCliLoginProvider } from "../../../../shared/types";
import { isProviderLoginProvider } from "../../../../shared/types/providerLogins";
import { CloudMark } from "../../remoteTargets/cloudBrand";
import { useSettingsMachines } from "../machines/settingsMachinesContext";
import { ADE_CLOUD_PLACE_ID, useSettingsMachineScope } from "../SettingsMachineScope";
import { ComputerTile } from "./computers/AccountPlaces";
import {
  computerLabel,
  NAMES_SHOWN,
  providerAccounts,
  providerWhere,
  signedInWhere,
  type ProviderWhere,
} from "./computers/computerSignInsModel";
import { useComputerSignIns } from "./computers/useComputerSignIns";
import { providerStatusFor } from "./descriptors";
import { providerSignedIn } from "./providerConnected";
import { providerBrand } from "./providerBrand";
import { providerSignIn } from "./providerSignInCommands";
import { ProviderTileView, providerListMark, type ProviderTileFact } from "./ProviderTileView";
import { normalizeProviderVersion } from "./providerUi";
import { signInMachineWords } from "./signInSheetParts";
import type { ProviderDescriptor, ProvidersViewContext } from "./types";

/**
 * One provider tile.
 *
 * The whole tile is the open button, so its accessible name ("Open Claude
 * Code settings") covers the chip and the fact — a screen reader that lands
 * on it hears what a sighted reader sees. The one quick action (Sign in,
 * Download, Review) is a sibling button, never nested inside it.
 */
function ProviderCard({
  descriptor,
  ctx,
  view,
  accountCount,
  hidden = false,
  onOpen,
}: {
  descriptor: ProviderDescriptor;
  ctx: ProvidersViewContext;
  view: CardView;
  /** Local logins for this provider. Only Claude and Codex can exceed one. */
  accountCount?: number;
  /** Folded away with "Not set up". */
  hidden?: boolean;
  onOpen: () => void;
}) {
  const { status, where } = view;
  const models = descriptor.models(ctx);
  const version = normalizeProviderVersion(descriptor.version?.(ctx));
  // A count of zero while the probe is still out is a claim we cannot make.
  // A disabled provider's count is real but beside the point.
  // A connected provider reporting none yet uses its defaults; "0 models"
  // beside "Connected" reads as broken.
  const showModelCount = status.state !== "checking" && status.state !== "disabled"
    && !(status.state === "connected" && models.length === 0);

  // A provider in trouble says what is wrong; a healthy one what it has. A
  // missing sign-in is a plain status on the tile: the provider's own message
  // can be a terminal command ("Run: codex login"), which belongs on its page.
  const healthy = status.state === "connected";
  // The chip already says "Not signed in" or "Unknown"; the fact line says
  // the account or what is wrong, never the chip again.
  const problem = status.errorLine
    ?? (healthy || status.state === "sign-in" || status.state === "unknown" ? null : status.message);
  const metaParts = [
    // The signed-in account first: it is the half of "Signed in" the chip
    // has no room for.
    ...(healthy && status.account ? [status.account] : []),
    // Only when there is more than one: "1 account" is noise on every tile.
    ...(accountCount && accountCount > 1 ? [`${accountCount} accounts`] : []),
    ...(showModelCount ? [`${models.length} model${models.length === 1 ? "" : "s"}`] : []),
    ...(version && healthy ? [version] : []),
  ];
  const { pin, isThisMachine, machineName } = useSettingsMachineScope();
  // A provider that is not set up has nothing to say yet beyond its chip. A
  // sign-in whose agent is still coming to this machine says so, never a
  // flat "Signed in" for a computer that cannot run it yet.
  const unset = status.state === "not-installed" || status.state === "disabled";
  const fact = status.settingUp
    ? `Signed in · setting up on ${signInMachineWords(isThisMachine, machineName)}`
    : unset
      ? null
      : problem ?? (metaParts.length > 0 ? metaParts.join(" · ") : healthy ? descriptor.credentialLine?.(ctx) ?? "Signed in" : null);

  // The providers whose login ADE runs open the sign-in sheet from the tile;
  // the rest (accounts, keys, their own pages) open the provider's page.
  const opensSheet = providerSignIn(descriptor.id) !== null || isAgentCliLoginProvider(descriptor.id);
  // A provider that is not set up is one whose pinned copy is not on this
  // machine yet: start (or retry) its download there and open the page,
  // which shows the progress.
  const startDownload = () => {
    void window.ade?.ai?.pinnedToolDownload?.({ provider: descriptor.id }, pin).catch(() => undefined);
    onOpen();
  };
  // "Unknown" offers the same sign-in: signing in again is the way to know.
  const asks = view.action !== undefined ? view.action
    : status.state === "sign-in" || status.state === "unknown" ? "sign-in"
      : status.state === "not-installed" ? "download"
        : status.state === "attention" ? "review" : null;
  const action = asks === "sign-in"
    ? {
      label: "Sign in",
      aria: `Sign in to ${descriptor.label}`,
      run: () => (opensSheet ? ctx.actions.openSignIn(descriptor.id) : onOpen()),
    }
    : asks === "download"
      ? { label: "Download", aria: `Download ${descriptor.label} for this machine`, run: startDownload }
      : asks === "review"
        ? { label: "Review", aria: `Review ${descriptor.label}`, run: onOpen }
        : null;
  const brand = providerBrand(descriptor.id);
  // Every computer: how many accounts and where, unless something here is wrong.
  const count = where?.accounts ?? 0;
  const whereFact = count > 0 ? `${count} account${count === 1 ? "" : "s"}` : null;
  const shownFact = where && status.state !== "attention" && !status.settingUp ? null : fact;
  // Beside computer names there is no room for a chip: its words are a line.
  const listed = Boolean(where?.computers.length);
  const words = view.chip ?? (status.state === "connected" ? null : status.label);
  const facts: ProviderTileFact[] = shownFact ? [{ text: shownFact }] : listed && words ? [{ text: words, ...(status.state === "sign-in" ? { tone: "warn" as const } : {}) }] : [];

  return (
    <ProviderTileView
      descriptor={descriptor}
      state={status.state}
      chipLabel={listed ? null : view.chip ?? status.label}
      chipTone={view.chip ? undefined : PROVIDER_TAG_TONE[status.state]}
      facts={facts}
      count={whereFact}
      places={where?.computers.length ? (
        <span className="ade-pvl-places">
          {where.computers.map((computer) => (
            <span key={computer.id} data-ph-mask=""><ComputerTile computer={computer} size={15} /><span>{computerLabel(computer)}</span></span>
          ))}
        </span>
      ) : null}
      accent={brand.neutral ? "var(--color-fg)" : brand.accent}
      hidden={hidden}
      onOpen={onOpen}
      action={action ? { kind: "button", ...action } : null}
    />
  );
}

const PROVIDER_TAG_TONE: Record<ProviderDescriptorState, string | undefined> = {
  checking: undefined,
  connected: "ok",
  "sign-in": "warn",
  unknown: undefined,
  attention: "crit",
  "not-installed": undefined,
  disabled: undefined,
};

type ProviderDescriptorState = ReturnType<typeof providerStatusFor>["state"];

/** The order inside the one list: what works, then what asks for something, then the rest. */
const STATE_ORDER: Record<ProviderDescriptorState, number> = {
  connected: 0,
  attention: 1,
  "sign-in": 2,
  unknown: 3,
  checking: 4,
  "not-installed": 5,
  disabled: 6,
};
const UNSET_STATES: ReadonlySet<ProviderDescriptorState> = new Set(["not-installed", "disabled"]);

/** What a card says: this computer's status, or (with `where`) every computer's. */
type CardView = {
  status: ReturnType<typeof providerStatusFor>;
  where: ProviderWhere | null;
  /** In place of the status's own chip. */
  chip?: string;
  /** In place of what the status asks for; null asks for nothing. */
  action?: "download" | null;
};

type Everywhere = {
  where: ReadonlyMap<string, ProviderWhere>;
  /** Computers that gave no answer, so "Not set up" can't speak for them. */
  unasked: string[];
};

function cardView(descriptor: ProviderDescriptor, ctx: ProvidersViewContext, everywhere: Everywhere | null): CardView {
  const status = providerStatusFor(descriptor, ctx);
  const where = everywhere?.where.get(descriptor.id) ?? null;
  if (!everywhere || !where || status.state === "checking") return { status, where: null };
  const { computers, elsewhere, again } = signedInWhere(where, status.state);
  const shown = { ...where, computers };
  if (status.state === "connected" || status.state === "attention") return { status, where: shown };
  // Its sign-in here stopped working: a real problem, beside where it still works.
  if (again) return elsewhere.length ? { status, where: shown, chip: "Sign in again here" } : { status, where: null };
  if (computers.length) {
    return {
      status: { ...status, state: "connected" },
      where: shown,
      // Signed in here, with the tool still to download: the one thing to offer.
      action: status.state === "not-installed" && elsewhere.length < computers.length ? "download" : null,
      ...(status.state === "disabled" ? { chip: "Off here" } : {}),
    };
  }
  if (where.checking) return { status: { ...status, state: "checking", label: "Checking…" }, where: null };
  // Another computer can't say, so this is not "set up nowhere".
  if (where.unsure && status.state === "not-installed") return { status: { ...status, state: "unknown" }, where, chip: "Not set up here", action: null };
  return { status, where: null };
}

/** The list for every computer: one read per reachable computer when it opens. */
export function EverywhereGrid(props: Omit<Parameters<typeof ProviderGrid>[0], "everywhere">) {
  const { descriptors, ctx } = props;
  const { available, computers, reads, account, names } = useComputerSignIns({ accounts: true });
  const everywhere = useMemo((): Everywhere | null => {
    if (!available) return null;
    const now = Date.now();
    const where = new Map<string, ProviderWhere>();
    for (const { id } of descriptors) {
      if (isProviderLoginProvider(id)) where.set(id, providerWhere(providerAccounts({ provider: id, computers, reads, account, names, now, live: providerSignedIn(id, ctx.status) }), computers));
    }
    return {
      where,
      unasked: computers.flatMap((computer) => {
        const state = reads.get(computer.id)?.state;
        return state === "offline" || state === "unreachable" || state === "failed" ? [computerLabel(computer)] : [];
      }),
    };
  }, [account, available, computers, ctx.status, descriptors, names, reads]);
  return <ProviderGrid {...props} everywhere={everywhere} />;
}

export function ProviderGrid({
  descriptors,
  ctx,
  accountCounts,
  everywhere = null,
  onOpen,
}: {
  descriptors: ProviderDescriptor[];
  ctx: ProvidersViewContext;
  accountCounts: Partial<Record<string, number>>;
  everywhere?: Everywhere | null;
  onOpen: (id: string) => void;
}) {
  const [unsetOpen, setUnsetOpen] = useState(false);
  const card = (descriptor: ProviderDescriptor, view = cardView(descriptor, ctx, everywhere), hidden = false) => (
    <ProviderCard
      key={descriptor.id}
      descriptor={descriptor}
      ctx={ctx}
      view={view}
      hidden={hidden}
      {...(accountCounts[descriptor.id] != null ? { accountCount: accountCounts[descriptor.id] } : {})}
      onOpen={() => onOpen(descriptor.id)}
    />
  );
  // Until the first status lands every tile says Checking, and the list stays
  // in its given order rather than shuffling as answers arrive.
  if (ctx.status == null) {
    return <div className="ade-pvl-grid">{descriptors.map((descriptor) => card(descriptor))}</div>;
  }
  // One flat, keyed list in one parent — the divider included — so a tile
  // whose status lands is moved, not remounted, and keeps keyboard focus.
  const ordered = descriptors
    .map((descriptor, index) => ({ descriptor, index, view: cardView(descriptor, ctx, everywhere) }))
    .sort((a, b) => STATE_ORDER[a.view.status.state] - STATE_ORDER[b.view.status.state] || a.index - b.index);
  const set = ordered.filter((row) => !UNSET_STATES.has(row.view.status.state));
  const unset = ordered.filter((row) => UNSET_STATES.has(row.view.status.state));
  // With nothing set up yet, there is nothing to fold away behind.
  const foldable = set.length > 0 && unset.length > 0;
  const open = !foldable || unsetOpen;
  // One array, so every tile stays the same element when the divider appears.
  const children: React.ReactNode[] = set.map((row) => card(row.descriptor, row.view));
  if (foldable) {
    children.push(
      <button
        key="unset-divider"
        type="button"
        className="ade-pvl-divider"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} ${unset.length} providers that are not set up`}
        onClick={() => setUnsetOpen((value) => !value)}
      >
        <span className="ade-pvl-divider-label">Not set up</span>
        <span className="kit-num ade-pvl-divider-count">{unset.length}</span>
        {open ? null : (
          <span className="ade-pvl-divider-logos" aria-hidden>
            {unset.slice(0, 10).map((row) => <span key={row.descriptor.id}>{providerListMark(row.descriptor, 18)}</span>)}
          </span>
        )}
        {everywhere?.unasked.length ? <span className="ade-pvl-divider-note" data-ph-mask="">Not checked: {everywhere.unasked.length > NAMES_SHOWN ? `${everywhere.unasked.length} computers` : everywhere.unasked.join(", ")}</span> : null}
        <CaretDown size={11} weight="bold" className="ade-pvl-divider-caret" style={{ transform: open ? "rotate(180deg)" : undefined }} aria-hidden />
      </button>,
    );
  }
  for (const row of unset) children.push(card(row.descriptor, row.view, !open));
  return <div className="ade-pvl-grid">{children}</div>;
}

/** The way to DAEX Cloud's own sign-ins. */
export function AdeCloudEntry() {
  const { openMachine } = useSettingsMachines();
  return (
    <div className="ade-pvl-tile ade-pvl-cloud">
      <button type="button" className="ade-pvl-open" onClick={() => openMachine(ADE_CLOUD_PLACE_ID, "agents")}>
        <span className="ade-pvl-logo" aria-hidden><CloudMark brand size={26} /></span>
        <span className="ade-pvl-id">
          <span className="ade-pvl-name">{BRAND.CLOUD_NAME}</span>
          <span className="ade-pvl-fact">The accounts its chats use</span>
        </span>
        <CaretRight size={14} aria-hidden />
      </button>
    </div>
  );
}
