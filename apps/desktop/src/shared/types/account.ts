// Renderer/preload contract for the machine-owned ADE account (Clerk identity).
// Mirrors the daemon `account` action domain (#815) but only exposes the
// token-free surface — the raw bearer never crosses into the renderer.

import type { MachinePower, MachineSleepState } from "./power";
import type { MachineInventorySummary } from "./machineInventory";
import type { AppPackageChannel } from "../packageChannel";

/** Which identity provider signed this account in, when known. */
export type AdeAccountProvider = "github" | "google" | "apple" | "email";

/**
 * Token-free account status surfaced to the renderer. Mirrors the daemon
 * `account.status` shape; `provider`/`imageUrl` are optional because an issuer
 * may omit those claims — the UI degrades to a GitHub-creds image and a
 * monogram when they are absent.
 */
export type AdeAccountStatus = {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  name: string | null;
  expiresAt: string | null;
  /** Identity provider, when the daemon can determine it. */
  provider?: AdeAccountProvider | null;
  /** Profile image URL, when the daemon can determine it. */
  imageUrl?: string | null;
  /**
   * True when the daemon has no OAuth config (CLERK_* secrets/env), so login is
   * unavailable. Lets the UI explain "not configured" instead of failing hard.
   */
  configured?: boolean;
  /**
   * Why `signedIn` is false. "missing" is a real signed-out machine;
   * "unreadable" means the stored session could not be decrypted on this read
   * (on Windows the OS-bound key comes from a PowerShell/DPAPI helper that can
   * transiently time out) and says NOTHING about whether the user is signed in.
   * The brain's directory publisher has always split these two — the desktop
   * dropped the distinction and rendered every failed read as a sign-out.
   */
  sessionReadState?: AdeAccountSessionReadState;
  /**
   * What the stored session actually is, which `signedIn: false` alone cannot
   * say. "signed_out" is a real sign-out, "expired" is a session the issuer
   * definitively rejected (still on disk, marked dead), and "unreadable" is a
   * session that could not be read on this attempt and may be perfectly valid.
   * Only "expired" and "signed_out" should ever invite a fresh sign-in — an
   * unreadable read that offers one is how a good session gets clobbered.
   */
  sessionState?: AdeAccountSessionState;
  /**
   * Present only while signed out because the account removed this computer
   * (another device's "Remove from account", or "Sign out and remove" here).
   * Cleared by the next sign-in.
   */
  signedOutNotice?: AdeAccountSignedOutNotice | null;
};

/** Mirrors the daemon's `AccountSessionReadState`. */
export type AdeAccountSessionReadState = "available" | "missing" | "unreadable";

/** Mirrors the daemon's `AccountSessionState`. */
export type AdeAccountSessionState = "active" | "signed_out" | "expired" | "unreadable";

export type AdeAccountLoginStart = {
  sessionId: string;
  authorizeUrl: string;
  expiresAt: string;
};

export type AdeAccountLoginPoll = {
  status: "pending" | "signed_in" | "expired" | "error";
  message: string | null;
  authStatus: AdeAccountStatus;
};

/**
 * Start of the OAuth 2.0 device-authorization sign-in, as the renderer sees it.
 *
 * Unlike `startLogin`'s loopback PKCE flow — which goes straight to the issuer
 * and is invisible to ADE's account directory — this flow runs through the
 * directory's `/device/*` endpoints, so the directory can observe that a human
 * completed an interactive sign-in on this machine and mint the single-use
 * pairing grant a removed machine needs to re-join. `verificationUriComplete`
 * pre-fills the code, so the user only has to press Continue.
 */
export type AdeAccountDeviceLoginStart = {
  sessionId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresAt: string;
  intervalSec: number;
};

export type AdeAccountDeviceLoginPoll = {
  status: "pending" | "slow_down" | "signed_in" | "expired" | "error";
  message: string | null;
  /** Directory-requested backoff, when it asked for one. */
  intervalSec: number | null;
  authStatus: AdeAccountStatus;
};

/** A reachable route advertised by an account machine in the directory Worker. */
export type AdeAccountMachineEndpoint = {
  kind: "lan" | "tailnet" | "relay";
  url?: string;
  host?: string;
  port?: number;
};

/** Which ADE build an install runs. A custom ADE home has no channel. */
export type AdeInstallChannel = AppPackageChannel;

/** The longest ADE home a host sends and a row shows. The directory keeps the same cap. */
export const MAX_ADE_HOME_DISPLAY_CHARS = 120;

/**
 * What a machine announced about an update it is installing. Only
 * `"installing"`: a download never stops the machine, so it never counts.
 */
export type MachineUpdateAnnouncementState = "installing";

/** One machine in the account directory (#814 Worker `GET /account/machines`). */
export type AdeAccountMachine = {
  machineKey: string;
  deviceId: string | null;
  name: string | null;
  /** User-authored account-wide display name. Wins over the reported hostname. */
  customName?: string | null;
  /**
   * The ADE install this row belongs to. Two installs on one Mac share a
   * hostname, so rows show this beside the name. Absent from a directory that
   * does not store it yet.
   */
  channel?: AdeInstallChannel | null;
  /** The install's ADE home as `~/.ade-alpha`, when the directory returns it. */
  adeHome?: string | null;
  platform: string | null;
  deviceType: string | null;
  /** Long-lived machine identity key used to verify sealed account adoption. */
  pubkey?: string | null;
  reachableEndpoints: AdeAccountMachineEndpoint[];
  lastSeenAt: number | null;
  online: boolean;
  /**
   * Battery and wall power as the machine last reported them. Absent on hosts
   * too old to publish power at all — which is why it is optional rather than
   * nullable-required: "no reading" and "no battery" are different facts, and
   * `MachinePower.battery` already carries the second one.
   */
  power?: MachinePower | null;
  /**
   * The machine's own last announcement about being awake. `resolveMachinePresence`
   * is the only thing that should read this — never re-derive presence from it.
   */
  sleepState?: MachineSleepState | null;
  /** Epoch ms at which `sleepState` last changed. */
  sleepStateAt?: number | null;
  /**
   * `"installing"` while the machine is stopped to install an update. The
   * directory stamps it with its own clock, clears it on the next heartbeat,
   * and drops it after the platform's limit, so it is never stale. Read it
   * through `resolveMachineUpdatingState` (`shared/machineUpdating.ts`).
   */
  updateState?: MachineUpdateAnnouncementState | null;
  updateTargetVersion?: string | null;
  /** Epoch ms (the directory's clock) at which the install was announced. */
  updateStateAt?: number | null;
  /** Provider/preset counts from the machine's most recent heartbeat. */
  inventory?: MachineInventorySummary | null;
};

/**
 * Result of listing account machines. The Worker may not be deployed or the
 * account may be signed out — the renderer degrades gracefully on each state
 * rather than blocking the Machines panel.
 */
export type AdeAccountMachinesResult = {
  state: "ok" | "signed_out" | "auth_expired" | "not_configured" | "unavailable" | "cancelled";
  machines: AdeAccountMachine[];
  /**
   * Machines the person hid from the list with "Forget", newest first (the
   * account server's `forgotten`, up to 100). Absent from a server or a
   * caller that does not return them.
   */
  forgotten?: AdeAccountForgottenMachine[];
  /**
   * Machines removed from the account (`sign_out = 1`), newest first (up to
   * 100). Clients use this to drop stale saved targets, pairings, and caches
   * for machines removed on another device. Absent from older servers.
   */
  removed?: AdeAccountRemovedMachine[];
  /** Human-readable detail for non-success states that need explanation. */
  message: string | null;
  /**
   * Computers this account signed out and wiped in the last 30 days, newest
   * first. They are off `machines` already. Absent from an older directory.
   */
  wipes?: AdeAccountMachineWipe[];
};

/**
 * One "Sign out and wipe" as the account server holds it
 * (`apps/account-directory/src/machineWipes.ts`). The computer was revoked
 * the moment it was asked; `state` is how far its own wipe got.
 */
export type AdeAccountMachineWipe = {
  machineKey: string;
  deviceId: string | null;
  name: string | null;
  requestedAt: number;
  deliveredAt: number | null;
  confirmedAt: number | null;
  /** `pending`: not seen since. `delivered`: it got the wipe, no receipt yet. `wiped`: its receipt arrived. */
  state: "pending" | "delivered" | "wiped";
  /** What it reported it could not remove (`MACHINE_WIPE_GAPS` codes); empty before its receipt. */
  gaps: string[];
};

/**
 * A machine hidden from the account's list ("Forget"). It stays signed in;
 * "Show again" (`unforgetMachine`) or a reconnect from that computer lists it
 * again. Every client drops its own saved pairing and catalog for the key.
 */
export type AdeAccountForgottenMachine = {
  machineKey: string;
  /** The computer's device id, so a client can match a pairing it saved by device. Absent from older servers. */
  deviceId?: string | null;
  /** The name the list showed when it was forgotten (the person's own name first). */
  name: string | null;
  /** Epoch ms. */
  forgottenAt: number;
};

/**
 * A machine removed from the account (`revoked_machines.sign_out = 1`).
 * Returned on `GET /account/machines` so every client drops stale saved
 * targets, pairings, and caches for machines removed on another device.
 */
export type AdeAccountRemovedMachine = {
  machineKey: string;
  /** The computer's device id, so a client can match a pairing saved by device. */
  deviceId?: string | null;
  /** Epoch ms. */
  revokedAt: number;
};

/** Stable identities used to recognize this computer in the account directory. */
export type AdeAccountLocalMachineIdentity = {
  machineKey: string;
  deviceId: string;
};

/**
 * Successful removal of a machine from the signed-in account directory.
 * Removal signs the machine out: the server ends the sign-in grants it kept
 * for that computer, and the computer signs itself out on its next call.
 */
export type AdeAccountMachineRemovalResult = {
  ok: true;
  machineKey: string;
  /** Present when the removal also asked the computer to wipe its DAEX data. */
  wipe?: AdeAccountMachineWipe | null;
  /** Sign-in grants the server ended at Clerk now. Absent from older servers. */
  grantsRevoked?: number;
  /**
   * The server kept no grant for this computer (an install from before grants
   * were kept). No extra copy: the computer still signs itself out on its
   * next call. Absent from older servers.
   */
  grantsUnknown?: boolean;
};

/** Successful "Forget" of a machine: hidden from the list on every device, still signed in. */
export type AdeAccountMachineForgetResult = {
  ok: true;
  machineKey: string;
  /** Epoch ms. */
  forgottenAt: number;
};

/** Successful "Show again" of a forgotten machine (idempotent). */
export type AdeAccountMachineUnforgetResult = {
  ok: true;
  machineKey: string;
};

/**
 * Outcome of "Sign out and remove" on THIS computer: it leaves the account
 * (the same server removal as for another machine), then signs out here. The
 * local sign-out happens even when the server call failed (offline).
 */
export type AdeAccountThisComputerRemovalResult = {
  ok: true;
  machineKey: string;
  /** The account server confirmed the removal. False when it could not be reached. */
  serverRemoved: boolean;
};

/**
 * Why this computer's brain signed itself out, stored with the time so the
 * desktop, the CLI and the This computer card can say why.
 * `removed_from_account`: another device removed it (a `signOut: true`
 * refusal or `machine_signed_out`). `removed_here`: "Sign out and remove" on
 * this computer.
 */
export type AdeAccountSignedOutReason = "removed_from_account" | "removed_here";

export type AdeAccountSignedOutNotice = {
  reason: AdeAccountSignedOutReason;
  /** ISO time of the removal, when known. */
  removedAt: string | null;
};

/**
 * Outcome of re-pairing THIS machine into the signed-in account after it was
 * removed from the account directory.
 *
 * Mirrors `MachinePairingRepairResult` in
 * `apps/ade-cli/src/services/account/machinePairingRepair.ts`. Removal latches
 * two independent halves — the directory publisher (heartbeats stop) and the
 * push publisher plus its durable `machineRevokedAt` (delivery stops, across
 * restarts) — and only the brain owns them, so the desktop can only report what
 * the brain did. `published && !pushRestored` is a REAL outcome, not a rounding
 * error: the push half is cleared only after the directory confirms the pairing
 * register, because a machine back on the roster but silently undelivering is
 * worse than one that is plainly gone.
 */
/**
 * Machine-readable refusal codes the desktop knows how to act on.
 *
 * Mirrors `AccountMachinePairingRefusalCode` in
 * `apps/ade-cli/src/services/account/accountMachinePublisherService.ts`. Both
 * refusals reach the desktop as `state: "http_error"`; only
 * `pairing_authentication_required` is recoverable in the app, by signing in
 * again so the directory mints a pairing grant.
 */
type AdeAccountMachinePairingRefusalCode =
  | "machine_revoked"
  | "pairing_authentication_required";

/**
 * The token `account.deleteMachine` requires in `confirmation`, and the value
 * `ade machines remove --confirm` takes. Removal cannot be undone from here,
 * so the action refuses without it.
 */
export const ADE_ACCOUNT_DELETE_MACHINE_CONFIRMATION = "REMOVE";

export const ADE_ACCOUNT_PAIRING_AUTHENTICATION_REQUIRED_CODE:
  AdeAccountMachinePairingRefusalCode = "pairing_authentication_required";

/** Outcome of the Connections card's "Start sync" on this computer. */
export type AdeAccountSyncHostStartResult = {
  ok: boolean;
  /** `ready` | `starting` | `conflict` | `unavailable`, from the brain's readiness snapshot. */
  state: string;
  /** One sentence for the user. */
  message: string;
};

export type AdeAccountMachinePairingRepairResult = {
  /** The directory accepted the re-pair and both halves were lifted. */
  repaired: boolean;
  /** Was anything actually gated before this call? */
  wasRevoked: boolean;
  /** Did the pairing publish reach the directory and get a 2xx? */
  published: boolean;
  /** Did the push half lift, so delivery resumes without a restart? */
  pushRestored: boolean;
  /** Brain-side state token; `reason` carries the explanation for the user. */
  state: string;
  reason: string | null;
  /**
   * Why the brain's directory publish was refused, machine-readable.
   *
   * Typed as a plain string rather than the known-code union because it crosses
   * a version boundary: a newer brain may name a refusal this desktop build has
   * never heard of, and the honest thing is to carry it through rather than
   * discard it. Compare against
   * `ADE_ACCOUNT_PAIRING_AUTHENTICATION_REQUIRED_CODE` (or the union above) and
   * treat anything unrecognised — including absence, which is what a brain
   * older than this field sends — as "unknown", never as "not that code".
   */
  reasonCode?: string | null;
};

/**
 * What the "Can't read your sign-in" Repair control actually did.
 *
 * The control used to restart the background service and nothing else, which
 * could not fix any credential-store condition — the one class of failure the
 * surface offering it exists for. Now it runs the store's own repair first
 * (converge the file's key binding, merge back anything a peer process set
 * aside) and restarts the brain after, so `outcome` can say which of the three
 * real endings happened rather than "we restarted something".
 */
export type AdeAccountSessionRepairResult = {
  /** `repaired` — readable again. `sign_in_required` — nothing on this computer can open it. */
  outcome: "repaired" | "sign_in_required" | "no_problem_found";
  /** Did the credential file end up readable? */
  readable: boolean;
  /** Credentials put back from a file a peer process had set aside. */
  recoveredKeys: number;
  /** Did the brain restart succeed? Null when this window cannot restart it. */
  brainRestarted: boolean | null;
};

/** Token-free result of adopting an account-directory machine for paired use. */
export type AdeAccountMachinePairResult = {
  targetId: string;
  machineKey: string;
  deviceId: string;
  name: string;
};

export type AdeAccountPairMachineProgress = {
  machineKey: string;
  stage: "relay" | "tailnet" | "lan" | "verifying" | "opening";
  label: string;
};

/**
 * Where Tailscale stands on one computer, read from its own
 * `tailscale status --json`. `not_installed` means the CLI was not found;
 * `unknown` means it ran but its answer could not be read.
 */
export type MachineTailscaleState =
  | "running"
  | "needs_login"
  | "stopped"
  | "starting"
  | "not_installed"
  | "unknown";

export type MachineTailscaleStatus = {
  state: MachineTailscaleState;
  /** This computer's MagicDNS name, such as `my-mac.tail1234.ts.net`. */
  dnsName: string | null;
  /** Null when Tailscale did not say (signed out, not installed). */
  magicDnsEnabled: boolean | null;
  /** The tailnet can issue HTTPS certificates (`CertDomains` is non-empty). */
  httpsCertsEnabled: boolean | null;
  /** When this computer's Tailscale sign-in expires, ISO. Null when it never does. */
  keyExpiry: string | null;
  /** The sign-in (node key) has expired: Tailscale is off until someone signs in again. */
  keyExpired: boolean;
  /** Tailscale's own warnings (its `Health` list), as it wrote them. Empty from an older ADE. */
  health: string[];
  /** Why ADE couldn't read Tailscale (state `unknown`): a timeout or Tailscale's own error line. */
  readError: string | null;
  checkedAt: string;
};

/**
 * The secure Tailscale route: `tailscale serve --https` in front of the sync
 * listener, so a browser can open `wss://<name>.ts.net:<port>`.
 */
export type MachineTailnetHttpsState =
  | "published"
  | "publishing"
  /** The tailnet has HTTPS certificates turned off. */
  | "needs_https_certs"
  /** MagicDNS is off, so there is no name to put a certificate on. */
  | "needs_magic_dns"
  /** Tailscale is missing, signed out, or this ADE process does not host sync. */
  | "unavailable"
  | "failed";

export type MachineTailnetHttpsRoute = {
  state: MachineTailnetHttpsState;
  url: string | null;
  error: string | null;
};

/**
 * One computer's connection routes, as that computer reports them. Read with
 * `account.getConnectionRoutes` from the computer itself, never inferred from
 * another machine.
 */
export type MachineConnectionRoutes = {
  machineKey: string;
  checkedAt: string;
  tailscale: MachineTailscaleStatus;
  /**
   * Plain tailnet route (`tailscale serve --tcp`) for apps and phones.
   * `observed` is false when the ADE process that answered doesn't host sync,
   * so it can't see the route; read the account directory instead.
   */
  tailnet: { observed: boolean; published: boolean; error: string | null };
  tailnetHttps: MachineTailnetHttpsRoute;
  relay: {
    /** The owner's setting on this computer. On unless turned off. */
    enabled: boolean;
    /** False when the ADE process that answered doesn't run the relay connection. */
    observed: boolean;
    /** This computer's relay connection is up right now. */
    connected: boolean;
    /** When the setting last changed, ISO. Null while it is the default. */
    changedAt: string | null;
    error: string | null;
  };
};
