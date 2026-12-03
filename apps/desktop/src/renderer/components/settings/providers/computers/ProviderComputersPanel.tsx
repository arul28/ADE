/**
 * A provider's "On each computer": one row per computer of the account (this
 * one, the person's other computers, DAEX Cloud as one row) with the account
 * it uses and how it got there. Claude and Codex also list their sign-ins
 * here, each once with where it is; the other providers' sign-ins are the
 * cards above (`ProviderSignInsPanel`), which carry the same label.
 *
 * Read-only (stage 1). The reads are `useComputerSignIns` on the page, and
 * Refresh asks every computer again; nothing here polls or wakes DAEX Cloud.
 */
import { ArrowClockwise, Desktop } from "@phosphor-icons/react";
import { BRAND } from "../../../../../shared/brand";
import { MachineAvatar, machineFormFactor } from "../../../remoteTargets/MachineIdentity";
import { CloudMark } from "../../../remoteTargets/cloudBrand";
import type { ComputerRow, ProviderWhere, SignInComputer, WhereLabel } from "./computerSignInsModel";
import "./computerSignIns.css";

export function ComputerTile({ computer, size = 22 }: { computer: SignInComputer; size?: number }) {
  if (computer.kind === "cloud") {
    return (
      <span aria-hidden style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: size, height: size, flexShrink: 0 }}>
        <CloudMark brand size={Math.round(size * 0.75)} />
      </span>
    );
  }
  return (
    <MachineAvatar
      colorKey={computer.machineKey ?? computer.id}
      name={computer.name}
      platform={computer.platform}
      formFactor={machineFormFactor({ name: computer.name })}
      size={size}
      dimmed={!computer.online}
    />
  );
}

/** A sign-in's read-only "where": a quiet tag, its computers named for a screen reader. */
export function WhereTag({ label }: { label: WhereLabel }) {
  return (
    <span
      className="kit-tag ade-where-label"
      data-tone={label.everywhere ? "accent" : undefined}
      title={label.names.length ? `On ${label.names.join(", ")}` : undefined}
      aria-label={label.names.length ? `Where: ${label.text} (${label.names.join(", ")})` : `Where: ${label.text}`}
    >
      {label.text}
    </span>
  );
}

export function ComputerRowView({ row }: { row: ComputerRow }) {
  const { computer } = row;
  return (
    <div className="ade-where-row" role="listitem" data-computer={computer.kind} data-tone={row.tone}>
      <span className="ade-where-who">
        <ComputerTile computer={computer} />
        <span className="ade-where-name" data-ph-mask="">{computer.name}</span>
        {computer.kind === "this" && computer.name !== "This computer" ? <span className="kit-tag">This computer</span> : null}
      </span>
      <span className="ade-where-accounts" data-ph-mask="">
        {row.accounts.length
          ? row.accounts.map((account) => <span key={account}>{account}</span>)
          : <span className="ade-where-muted">—</span>}
      </span>
      <span className="ade-where-how" data-tone={row.tone}>
        <span>{row.how}</span>
        {row.note ? <span className="ade-where-note">{row.note}</span> : null}
      </span>
    </div>
  );
}

export function ProviderComputersPanel({
  providerLabel,
  where,
  showSignIns,
  refreshing,
  onRefresh,
}: {
  providerLabel: string;
  where: ProviderWhere;
  /** List the sign-ins here (Claude, Codex); the other providers show them as cards above. */
  showSignIns: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const signIns = showSignIns ? where.signIns : [];
  let lastGroup: string | null = null;
  return (
    <section className="kit-card ade-where-card" aria-label={`${providerLabel} on each computer`} data-testid="provider-on-each-computer">
      <header className="kit-card-head">
        <Desktop size={14} />
        On each computer
        <span className="kit-card-head-count">{where.rows.length}</span>
        <button
          type="button"
          className="kit-card-head-action"
          onClick={onRefresh}
          disabled={refreshing}
          aria-busy={refreshing || undefined}
          aria-label={`Ask each computer again about ${providerLabel}`}
        >
          <ArrowClockwise size={12} weight="bold" style={{ marginRight: 4, verticalAlign: "-1px" }} />
          {refreshing ? "Checking…" : "Refresh"}
        </button>
      </header>
      {signIns.length ? (
        <>
          <div className="kit-eyebrow ade-where-sectiontitle">Sign-ins</div>
          <div className="ade-where-list" role="list" aria-label={`${providerLabel} sign-ins`}>
            {signIns.map((signIn) => {
              const groupTitle = signIn.group && signIn.group !== lastGroup ? signIn.group : null;
              lastGroup = signIn.group;
              return (
                <div key={signIn.id} role="listitem">
                  {groupTitle ? <div className="ade-where-group-title">{groupTitle}</div> : null}
                  <div className="ade-where-signin">
                    <span className="ade-where-signin-text">
                      <span className="ade-where-signin-title" data-ph-mask="">{signIn.title}</span>
                      {signIn.sub ? <span className="ade-where-sub" data-ph-mask="">{signIn.sub}</span> : null}
                    </span>
                    <WhereTag label={signIn.where} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="kit-eyebrow ade-where-sectiontitle">Computers</div>
        </>
      ) : null}
      <div className="ade-where-list" role="list" aria-label={`Which ${providerLabel} account each computer uses`}>
        {where.rows.map((row) => <ComputerRowView key={row.computer.id} row={row} />)}
      </div>
      {where.provider === "claude" ? (
        <div className="kit-card-body ade-where-note">
          Claude&apos;s own sign-in is never copied: each computer signs in itself, and {BRAND.CLOUD_NAME} uses a Claude pass.
        </div>
      ) : null}
    </section>
  );
}
