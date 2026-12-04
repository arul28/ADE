/** How Settings › Passwords & Secrets words things: scopes, counts, items and errors. */
import { PASSWORDS_PERSON_CHECK_DECLINED, type PasswordItemSummary, type PasswordSecretCopies, type PasswordsProject } from "../../../../shared/types/passwords";
import { ipcErrorMessage } from "../../../lib/format";

/** The project a secret's key belongs to: its own key, or one of its repository's earlier addresses. */
export function projectForScope(scope: string | null, projects: readonly PasswordsProject[]): PasswordsProject | null {
  if (scope === null) return null;
  return projects.find((project) => project.scope === scope)
    ?? projects.find((project) => project.aliases?.includes(scope))
    ?? null;
}

/** The key a secret is grouped under: its project's, so a renamed repository's secrets stay in one group. */
export function groupScope(scope: string | null, projects: readonly PasswordsProject[]): string | null {
  return projectForScope(scope, projects)?.scope ?? scope;
}

/**
 * What a delete of `item` removes, oldest first. A project's group holds the
 * addresses of its repository this computer proved (`PasswordsProject.aliases`);
 * the same name in the same place (the account, or this computer) under
 * another of them is a copy that would come back once this one is gone, so
 * it goes too. Oldest first: a delete that stops partway never revives an
 * older value. Anything else (a login, a secret for every project, another
 * project, an address not proved here) is only itself.
 */
export function secretCopiesToDelete(
  item: PasswordItemSummary,
  items: readonly PasswordItemSummary[],
  projects: readonly PasswordsProject[],
): PasswordItemSummary[] {
  if (item.kind !== "secret" || item.projectScope === null) return [item];
  const group = groupScope(item.projectScope, projects);
  return items
    .filter((other) => other.id === item.id || (
      other.kind === "secret"
      && other.title === item.title
      && other.deviceOnly === item.deviceOnly
      && other.projectScope !== null
      && groupScope(other.projectScope, projects) === group))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
}

/** A secret as the page shows it: one copy, or the copies one save made for several projects. */
export type SecretRow = { item: PasswordItemSummary; copies: PasswordItemSummary[] };

/**
 * Copies that one save made for several projects (`copyGroup`) are one row.
 * Nothing else is: the same name in two projects is often two values.
 */
export function secretRows(secrets: readonly PasswordItemSummary[]): SecretRow[] {
  const rows = new Map<string, SecretRow>();
  for (const item of secrets) {
    const key = item.copyGroup ? `${item.copyGroup} ${item.deviceOnly} ${item.title}` : item.id;
    const row = rows.get(key);
    if (row) row.copies.push(item);
    else rows.set(key, { item, copies: [item] });
  }
  return [...rows.values()];
}

/** The projects a row's copies are for, each once (`groupScope`). */
export function rowScopes(copies: readonly PasswordItemSummary[], projects: readonly PasswordsProject[]): Array<string | null> {
  return [...new Set(copies.map((copy) => groupScope(copy.projectScope, projects)))];
}

/**
 * What to save when `copies` should now be for `picked`. A project that stays
 * keeps the key its copy is under. One that goes takes its other copies of the
 * name along, as a delete does (`secretCopiesToDelete`).
 */
export function secretCopiesFor(
  copies: readonly PasswordItemSummary[],
  picked: ReadonlyArray<string | null>,
  items: readonly PasswordItemSummary[],
  projects: readonly PasswordsProject[],
): PasswordSecretCopies {
  const stays = copies.filter((copy) => picked.includes(groupScope(copy.projectScope, projects)));
  const goes = copies.filter((copy) => !stays.includes(copy));
  const held = new Set(stays.map((copy) => groupScope(copy.projectScope, projects)));
  return {
    projectScopes: [...stays.map((copy) => copy.projectScope), ...picked.filter((scope) => !held.has(scope))],
    ids: [...new Set([
      ...copies.map((copy) => copy.id),
      ...goes.flatMap((copy) => secretCopiesToDelete(copy, items, projects).map((other) => other.id)),
    ])],
  };
}

/** "web", "web and api", "web, api and ios". */
export function scopeNames(scopes: ReadonlyArray<string | null>, projects: readonly PasswordsProject[]): string {
  const names = scopes.map((scope) => (scope === null ? "every project" : scopeLabel(scope, projects)));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Every project", or one project, as the person reads it. */
export function scopeLabel(scope: string | null, projects: readonly PasswordsProject[]): string {
  if (scope === null) return "Every project";
  const known = projectForScope(scope, projects);
  if (known) return known.name;
  if (scope.startsWith("repo:")) return scope.slice("repo:".length).replace(/^[^/]+\//, "");
  if (scope.startsWith("path:")) return scope.split(/[\\/]/).filter(Boolean).pop() ?? scope;
  return scope;
}

/** "1 login", "3 secrets". */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** A login row's second line: passkey or not, username, sites. */
export function loginHint(item: PasswordItemSummary): string {
  const parts = [item.kind === "passkey" ? "Passkey" : null, item.username, item.sites.join(", ")].filter((part): part is string => Boolean(part));
  return parts.join(" · ") || "No username";
}

/** A failed call's message, or `fallback` when it has none. */
export function errorText(error: unknown, fallback: string): string {
  return ipcErrorMessage(error) || fallback;
}

/** The person said no to Touch ID / Windows Hello: not a failure to show. */
export function personCheckDeclined(error: unknown): boolean {
  return ipcErrorMessage(error) === PASSWORDS_PERSON_CHECK_DECLINED;
}
