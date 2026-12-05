/**
 * One account's computers, and the way to change them: what each checkmark
 * shows, and what a click does on that computer (`provider_logins.setOnComputer`
 * through its own pin; a computer that is off gets it through the account).
 *
 * A checkmark moves at once and goes back when the change could not be made;
 * the row says why. Nothing here runs a provider's logout, except for Claude,
 * whose login is only ever on the one computer.
 */
import { useEffect, useRef, useState } from "react";
import type { ProviderLoginChange, ProviderLoginSignIn } from "../../../../../shared/types/providerLogins";
import { DAEX_CLOUD_WHERE_KEY } from "../../../../../shared/whereScope";
import { isUnsupportedAdeActionError } from "../../../../../shared/codedError";
import { isProviderInstanceProvider, type ProviderInstance } from "../../../../../shared/types/providerInstances";
import { BRAND } from "../../../../../shared/brand";
import { ipcErrorMessage } from "../../../../lib/format";
import { showToast } from "../../../app/toast/toastStore";
import { checkboxConfirmDialog, confirmDialog } from "../../../ui/dialog";
import { pinnedProviderInstances } from "../accounts/useProviderInstances";
import type { AccountsWhere } from "./AccountPlaces";
import { accountOfInstance, chosenFor, computerLabel, computerWords, signInsOf, signsInOnEach, type ProviderAccount, type SignInComputer } from "./computerSignInsModel";

/** A switched login file follows within a pass or two. */
const FINISHING_MS = 6_000;

export type AccountComputerRow = {
  computer: SignInComputer;
  on: boolean;
  status: string;
  /** It can't be changed from here; `status` says why. */
  fixed: boolean;
  busy: boolean;
  problem: boolean;
};

type Moving = { on: boolean } | { problem: string };

const chatsWords = (count: number) => (count === 1 ? "1 chat or terminal is" : `${count} chats and terminals are`);

/** The brain's words are about the computer it runs on. */
const onComputer = (message: string, computer: SignInComputer) =>
  (computer.kind === "this" ? message : message.replace(/\bthis computer\b/gi, computerLabel(computer)));

/** Asks the person what the change needs, and makes it. Null: the person said no. */
export async function answerChange(
  { title, providerLabel, where, Who }: { title: string; providerLabel: string; where: string; Who: string },
  send: (more: { replace?: boolean; evenIfInUse?: boolean }) => Promise<{ change?: ProviderLoginChange }>,
): Promise<ProviderLoginChange | null> {
  const more: { replace?: boolean; evenIfInUse?: boolean } = {};
  for (;;) {
    const answer = (await send(more)).change;
    if (!answer) throw new Error(`Update ${BRAND.NAME} on ${where} to change this.`);
    if (answer.result === "in_use" && !more.evenIfInUse) {
      const ok = await confirmDialog({
        title,
        message: `${chatsWords(answer.chats ?? 1)} using ${providerLabel} there now. They stop working until it is signed in again.`,
        confirmLabel: "Sign out anyway",
        destructive: true,
      });
      if (!ok) return null;
      more.evenIfInUse = true;
    } else if (answer.result === "other_account" && !more.replace) {
      const ok = await confirmDialog({
        title: `Switch ${providerLabel} on ${where}?`,
        message: `It uses ${answer.otherAccount ?? "another account"} now, and ${providerLabel} holds one account at a time. ${Who} takes its place.`,
        confirmLabel: "Switch account",
      });
      if (!ok) return null;
      more.replace = true;
    } else {
      return answer;
    }
  }
}

/** The copy to send: the newest. */
function bestKey(signIns: readonly ProviderLoginSignIn[], account: ProviderAccount): { key: string; slot: string | null } | null {
  const newest = signIns.slice().sort((a, b) => (b.renewedAt ?? b.capturedAt ?? "").localeCompare(a.renewedAt ?? a.capturedAt ?? ""))[0];
  return newest ? { key: newest.key, slot: newest.slot } : account.keys[0] ? { key: account.keys[0], slot: null } : null;
}

export function useAccountComputers({ where, account, providerLabel, shown, onSignIn }: {
  where: AccountsWhere;
  account: ProviderAccount;
  providerLabel: string;
  /** The list is open, so its row says what went wrong. */
  shown: boolean;
  /** Start a sign-in to this account on each of these, one after another. */
  onSignIn: (computers: readonly SignInComputer[]) => void;
}): {
  rows: AccountComputerRow[];
  toggle: (row: AccountComputerRow) => void;
  /** Checked, and waiting for a sign-in of their own. */
  picked: readonly SignInComputer[];
  /** Null: this account has no copies to end. */
  signOutEverywhere: (() => void) | null;
} {
  const { provider, computers, signIns } = where;
  const [moving, setMoving] = useState<ReadonlyMap<string, Moving>>(new Map());
  const [picks, setPicks] = useState<ReadonlySet<string>>(new Set());
  const shownRef = useRef(shown);
  shownRef.current = shown;
  // A list closed without signing in forgets what was checked.
  useEffect(() => {
    if (!shown) setPicks(new Set());
  }, [shown]);
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const running = timers.current;
    return () => running.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const here = computers.find((computer) => computer.kind === "this") ?? null;
  /** The account in a sentence, and at its start. Some sign-ins name nobody. */
  const named = account.named || account.kind === "github";
  const [who, Who] = named ? [account.title, account.title] : ["this account", "This account"];
  const copies = signInsOf(signIns.account, provider).filter((signIn) => account.keys.includes(signIn.key));
  const placeOf = new Map(account.places.map((place) => [place.computer.id, place]));
  const copied = !signsInOnEach(provider);
  /** Why nothing can be copied now (signed out, no DAEX Cloud, sign-ins off). */
  const copyOff = copied && signIns.account?.thisComputer.capture === "off" ? signIns.account.thisComputer.message : null;
  const extraOnly = copies.length > 0 && copies.every((copy) => copy.slot === "extra" && provider === "codex");
  /** Another account in the one place that a tool (or DAEX Cloud) has for it. */
  const rivalOn = (computer: SignInComputer) => (computer.kind !== "cloud" && isProviderInstanceProvider(provider) ? undefined : where.accounts.find((other) =>
    other !== account && (other.group === account.group || other.kind === "key") && other.places.some((place) => place.computer.id === computer.id)));

  const rowOf = (computer: SignInComputer): AccountComputerRow => {
    const place = placeOf.get(computer.id);
    const row = (on: boolean, status: string, fixed = false): AccountComputerRow => ({ computer, on, status, fixed, busy: false, problem: false });
    const held = place != null;
    if (copyOff) return row(held, place?.how ?? "Not signed in", true);
    if (computer.kind === "cloud") {
      if (provider === "copilot") return row(held, place?.how ?? "Uses your GitHub login", true);
      return extraOnly ? row(false, "Uses your main Codex account", true) : row(held, place?.how ?? "Not used there");
    }
    const read = signIns.reads.get(computer.id) ?? { state: "loading" as const };
    if (read.state === "loading") return row(held, "Checking…", true);
    if (read.state === "ok") {
      if (provider !== "claude" && !read.status.offHere) return row(held, `Update ${BRAND.NAME} there to change this`, true);
      const off = read.status.offHere?.find((entry) => (provider === "copilot" ? entry.provider === provider : account.keys.includes(entry.key) && !entry.removed));
      if (off) return row(false, provider === "copilot" ? `${BRAND.NAME} doesn't use it there` : "Signing out…");
      const brokenHere = !held && read.instances?.some((entry) =>
        entry.provider === provider
        && entry.loginBroken === true
        && accountOfInstance([account], entry, computer.id) === account);
      return row(held, place?.how ?? (brokenHere ? "Needs a new sign-in" : "Not signed in"));
    }
    const away = computer.online ? "Can't be reached now" : "Offline";
    if (!copied || !computer.machineKey) return row(held, `${away}. Change it when it's back`, true);
    const chosen = chosenFor(copies, computer.machineKey);
    if (held) return chosen === false ? row(false, "Signs out when it's back online") : row(true, place.how);
    // It keeps the account it has, so this one would not go there.
    if (rivalOn(computer)) return row(false, `${away}, with another account`, true);
    return chosen ? row(true, "Signs in when it's back online") : row(false, away);
  };

  const rows = computers
    // Claude on DAEX Cloud is a Claude pass, which has its own row; Muse signs in on the cloud computer itself.
    .filter((computer) => computer.kind !== "cloud" || (provider !== "claude" && provider !== "muse"))
    .map((computer) => {
      const row = rowOf(computer);
      const move = moving.get(computer.id);
      if (!move) return !row.on && !row.fixed && picks.has(computer.id) ? { ...row, on: true, status: "Sign in below" } : row;
      return "problem" in move
        ? { ...row, status: move.problem, problem: true }
        : { ...row, on: move.on, status: move.on ? "Signing in…" : "Signing out…", busy: true };
    });

  const settle = (id: string, move: Moving | null) => setMoving((current) => {
    const next = new Map(current);
    if (move) next.set(id, move);
    else next.delete(id);
    return next;
  });

  const change = (computer: SignInComputer, title: string, send: Parameters<typeof answerChange>[1]) =>
    answerChange({ title, providerLabel, where: computerWords(computer), Who }, send);

  const write = async (computer: SignInComputer, on: boolean): Promise<ProviderLoginChange | null> => {
    const bridge = window.ade?.providerLogins;
    const best = bestKey(copies, account);
    // A computer that answers changes itself; any other is told through the account, from one that answers.
    const direct = computer.kind !== "cloud" && signIns.reads.get(computer.id)?.state === "ok" ? signIns.reach(computer.id) : null;
    const via = direct ?? (here ? signIns.reach(here.id) : null) ?? computers.map((other) => signIns.reach(other.id)).find(Boolean);
    if (!via || !bridge?.setOnComputer) throw new Error(`${BRAND.NAME} couldn't reach a computer to make this change. Try again.`);
    const machineKey = computer.kind === "cloud" ? DAEX_CLOUD_WHERE_KEY : direct ? null : computer.machineKey;
    const rival = on && computer.kind === "cloud" ? rivalOn(computer) : undefined;
    if (rival) {
      const ok = await confirmDialog({
        title: `Use ${who} on ${BRAND.CLOUD_NAME}?`,
        message: `${BRAND.CLOUD_NAME} uses ${rival.kind === "key" ? "your saved key" : rival.named ? rival.title : "another account"} for ${providerLabel} now. The next message in each cloud chat uses ${who}.`,
        confirmLabel: "Use it",
      });
      if (!ok) return null;
    }
    const done = await change(computer, `Sign out of ${providerLabel} on ${computerWords(computer)}?`, (more) =>
      bridge.setOnComputer({ provider, key: best?.key ?? null, on, machineKey, ...more }, via.pin));
    if (rival && best && done?.result === "done") await bridge.use({ provider, ...best }, via.pin);
    return done;
  };

  /** Claude's login is only on that computer, so signing out there is its own sign-out. */
  const signOutClaude = async (computer: SignInComputer): Promise<boolean> => {
    const read = signIns.reads.get(computer.id);
    const reach = signIns.reach(computer.id);
    const instance: ProviderInstance | undefined = read?.state === "ok"
      ? read.instances?.find((entry) => entry.provider === provider && accountOfInstance(where.accounts, entry, computer.id) === account)
      : undefined;
    const api = reach ? pinnedProviderInstances(reach.pin) : null;
    if (!instance || !api) throw new Error(`Open ${computerLabel(computer)} to sign out there.`);
    const ok = await confirmDialog({
      title: `Sign out of ${providerLabel} on ${computerWords(computer)}?`,
      message: `To use ${who} there again, you sign in again. Chats that use it there stop working until then.`,
      confirmLabel: "Sign out",
      destructive: true,
    });
    if (ok) await api.signOut({ id: instance.id });
    return ok;
  };

  const run = async (computer: SignInComputer, on: boolean, work: () => Promise<ProviderLoginChange | null>) => {
    settle(computer.id, { on });
    const asked = [computer.id, ...(here ? [here.id] : [])];
    try {
      const done = await work();
      if (done?.result === "sign_in_there") {
        settle(computer.id, null);
        onSignIn([computer]);
        return;
      }
      if (done?.result === "failed" || done?.result === "in_use" || done?.result === "other_account") throw new Error(onComputer(done.message, computer));
      if (done) await signIns.askAgain(asked);
      if (done?.result === "finishing") {
        const timer = window.setTimeout(() => {
          timers.current.delete(timer);
          void signIns.askAgain(asked).finally(() => settle(computer.id, null));
        }, FINISHING_MS);
        timers.current.add(timer);
        return;
      }
      settle(computer.id, null);
    } catch (error) {
      const problem = isUnsupportedAdeActionError(error)
        ? `Update ${BRAND.NAME} on ${computerLabel(computer)} to change this.`
        : ipcErrorMessage(error) || "That didn't work. Try again.";
      settle(computer.id, { problem });
      if (!shownRef.current) showToast({ id: `account-computer-${computer.id}`, tone: "error", title: `${providerLabel} on ${computerLabel(computer)} didn't change`, message: problem });
    }
  };

  const endEverywhere = async () => {
    const bridge = window.ade?.providerLogins;
    const best = bestKey(copies, account);
    const via = (here ? signIns.reach(here.id) : null) ?? computers.map((other) => signIns.reach(other.id)).find(Boolean);
    try {
      if (!via || !best || !here || !bridge?.signOutEverywhere) throw new Error(`${BRAND.NAME} couldn't reach a computer to make this change. Try again.`);
      const done = await change(here, "Sign out everywhere?", ({ evenIfInUse }) =>
        bridge.signOutEverywhere({ provider, key: best.key, evenIfInUse }, via.pin));
      if (!done) return;
      if (done.result !== "done" && done.result !== "finishing") throw new Error(done.message);
      showToast({ tone: "success", title: `Signed out of ${who}`, message: done.message });
      signIns.refresh();
    } catch (error) {
      showToast({
        tone: "error",
        title: `${Who} is still signed in`,
        message: isUnsupportedAdeActionError(error) ? `Update ${BRAND.NAME} on this computer to change this.` : ipcErrorMessage(error) || "Try again.",
      });
    }
  };

  const toggle = (row: AccountComputerRow) => {
    const { computer } = row;
    if (row.fixed || row.busy) return;
    const on = !row.on;
    if (!copied && !placeOf.has(computer.id)) {
      setPicks((current) => {
        const next = new Set(current);
        if (!next.delete(computer.id)) next.add(computer.id);
        return next;
      });
      return;
    }
    void (async () => {
      if (provider === "claude") {
        await run(computer, on, async () => (await signOutClaude(computer) ? { result: "done", message: "" } : null));
        return;
      }
      if (!on && copied && rows.filter((other) => other.on).length === 1) {
        const { confirmed, checked } = await checkboxConfirmDialog({
          title: `Sign out of ${who}?`,
          message: `${computerLabel(computer)} is the last computer with this account. ${BRAND.NAME} keeps a saved copy, so you can check a computer again later.`,
          checkboxes: [{ key: "everywhere", label: "Remove the saved copy too", defaultChecked: false }],
          confirmLabel: "Sign out",
        });
        if (!confirmed) return;
        if (checked.everywhere) {
          await endEverywhere();
          return;
        }
      }
      await run(computer, on, () => write(computer, on));
    })();
  };

  const askSignOutEverywhere = () => void confirmDialog({
    title: "Sign out everywhere?",
    message: `${Who} is signed out of ${providerLabel} on all your computers. A computer that is off signs out when it's back online.`,
    confirmLabel: "Sign out everywhere",
    destructive: true,
  }).then((ok) => (ok ? endEverywhere() : undefined));

  return { rows, toggle, picked: rows.flatMap((row) => (picks.has(row.computer.id) && row.on && !row.busy && !placeOf.has(row.computer.id) ? [row.computer] : [])), signOutEverywhere: copied && !copyOff && copies.length ? askSignOutEverywhere : null };
}
