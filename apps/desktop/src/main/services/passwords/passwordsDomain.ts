import type { AdeRuntime } from "../../../../../ade-cli/src/bootstrap";
import { AdeExpectedError } from "../../../shared/expectedError";
import fs from "node:fs/promises";
import path from "node:path";
import type { PasswordLaneEnvPreview, PasswordSecretCopies, PasswordSecretsImportResult } from "../../../shared/types/passwords";
import { listIgnoredDotenvFiles } from "../projects/projectRemovalState";
import { projectSecretScopes } from "../secrets/projectSecretService";
import { capturePasswordsAnalytics } from "../analytics/featureProductAnalytics";
import { createDomainArgReaders } from "../adeActions/domainArgs";
import { markFeatureFound } from "../onboarding/featureFound";
import {
  PROJECT_SECRET_ENV_MAX_BYTES,
  PROJECT_SECRET_ENV_MAX_ENTRIES,
  parseProjectSecretEnv,
  writeSecretsEnvFile,
} from "../secrets/projectSecretEnv";
import { answerPasswordLoginRequestWithSaved, requestPasswordLoginFromUser } from "./passwordLoginRequest";
import { signInWithPasswords, signUpWithPasswords, type PasswordAgentUse } from "./passwordSignin";

type OpaqueService = Record<string, unknown>;

/**
 * One ignored `.env` file of the main checkout, parsed. Only a path the
 * checkout's own ignored-file list names is read, so a caller can't name any
 * other file on this machine.
 */
async function readMainCheckoutEnv(projectRoot: string | null | undefined, rawPath: unknown) {
  const wanted = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!projectRoot || !wanted) throw new AdeExpectedError("Pick a .env file to import.", "user");
  if (!(await listIgnoredDotenvFiles(projectRoot)).includes(wanted)) {
    throw new AdeExpectedError("That .env file isn't in this project's main checkout anymore.", "user");
  }
  const absolute = path.join(projectRoot, ...wanted.split("/"));
  const stat = await fs.stat(absolute);
  if (!stat.isFile()) throw new AdeExpectedError("Pick a .env file to import.", "user");
  if (stat.size > PROJECT_SECRET_ENV_MAX_BYTES) throw new AdeExpectedError("That .env file is larger than 1 MB.", "user");
  return { path: wanted, entries: parseProjectSecretEnv(await fs.readFile(absolute, "utf8")) };
}

/** `saveSecret`'s `copies`, or null when it has none. A list it can't read is refused, never read as "every project". */
function secretCopiesArg(value: unknown): PasswordSecretCopies | null {
  if (value === undefined || value === null) return null;
  const { projectScopes, ids } = value as { projectScopes?: unknown; ids?: unknown };
  if (!Array.isArray(projectScopes) || !projectScopes.every((scope) => scope === null || (typeof scope === "string" && scope.length > 0))
    || !Array.isArray(ids) || !ids.every((id) => typeof id === "string" && id.length > 0)) {
    throw new AdeExpectedError("Pick the projects this secret is for.", "user");
  }
  return { projectScopes: projectScopes as Array<string | null>, ids: ids as string[] };
}

/**
 * The `passwords` action domain over the brain's Passwords service. Each
 * method takes one plain object. `resolveForFill`, `revealValue` and
 * `passkeysForRp` are the only ones that return a value, and the policy
 * tables keep them for this computer's own desktop app (user-only,
 * this-desktop-only, secret-bearing).
 */
export function buildPasswordsDomainService(runtime: Partial<Pick<AdeRuntime, "passwordService" | "agentChatService" | "builtInBrowserService" | "productAnalyticsService" | "logger">> & { projectRoot?: string | null }): OpaqueService | null {
  const passwords = runtime.passwordService;
  if (!passwords) return null;
  const objectArg = createDomainArgReaders("passwords").objectArgs;
  // Values are read as given, never trimmed: a password's spaces are part of it.
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  // The secure sign-in card in the agent's own chat; null on a runtime without chats.
  const chats = runtime.agentChatService;
  const browser = runtime.builtInBrowserService;
  const askForLogin = chats
    ? (input: unknown) => requestPasswordLoginFromUser({ requestChatInput: (request) => chats.requestChatInput(request), passwords }, input)
    : null;
  // One coarse product fact per decision or agent use (never the site,
  // account, item or error), after the call settles.
  const counted = async <T>(
    action: "passwords_switched" | "logins_imported" | "agent_signed_in" | "agent_signed_up" | "card_filled_from_saved",
    run: () => Promise<T>,
    outcomeOf: (result: T) => "enabled" | "disabled" | "completed" | null = () => "completed",
  ): Promise<T> => {
    try {
      const result = await run();
      const outcome = outcomeOf(result);
      if (outcome) capturePasswordsAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", action, outcome });
      return result;
    } catch (error) {
      // A person's no (a declined card, a page the agent should not fill) is
      // not a failure of Passwords.
      const outcome = error instanceof AdeExpectedError && error.adeExpected === "user" ? "cancelled" : "failed";
      capturePasswordsAnalytics({ analytics: runtime.productAnalyticsService, surface: "api", action, outcome });
      throw error;
    }
  };
  const noteAgentUse = async (use: PasswordAgentUse, line: string): Promise<void> => {
    await passwords.recordUse({ itemId: use.itemId, kind: "login", target: use.site, by: use.by, chatSessionId: use.chatSessionId });
    if (use.chatSessionId) chats?.postQuietNotice(use.chatSessionId, line);
  };
  return {
    status: () => passwords.status(),
    activity: () => passwords.activity(),
    passkeysForRp: (args?: unknown) => passwords.passkeysForRp(text(objectArg(args).rpId)),
    savePasskey: (args?: unknown) => {
      const input = objectArg(args);
      return passwords.savePasskey({
        rpId: text(input.rpId),
        credentialId: text(input.credentialId),
        userHandle: text(input.userHandle),
        userName: text(input.userName),
        userDisplayName: text(input.userDisplayName),
        privateKeyPkcs8: text(input.privateKeyPkcs8),
        signCount: typeof input.signCount === "number" ? input.signCount : 0,
      });
    },
    revealValue: (args?: unknown) => {
      const input = objectArg(args);
      const field = input.field === "username" || input.field === "value" || input.field === "notes" ? input.field : "password";
      return passwords.revealValue({ itemId: text(input.itemId), field });
    },
    // An authenticator code (never the key): agents may read it, it lasts seconds.
    code: (args?: unknown) => {
      const input = objectArg(args);
      return passwords.currentCode({
        itemId: typeof input.itemId === "string" ? input.itemId : null,
        site: typeof input.site === "string" ? input.site : null,
        username: typeof input.username === "string" ? input.username : null,
      });
    },
    // The person's own fills (the key button). Agent uses are recorded by `signin` itself.
    recordUse: (args?: unknown) => {
      const input = objectArg(args);
      const kind = input.kind === "secret" ? "secret" : "login";
      return passwords.recordUse({ itemId: text(input.itemId), kind, target: text(input.target), by: "person", chatSessionId: null });
    },
    setEnabled: (args?: unknown) => {
      const enabled = objectArg(args).enabled === true;
      return counted("passwords_switched", () => passwords.setEnabled(enabled), () => (enabled ? "enabled" : "disabled"));
    },
    setCloudEnabled: (args?: unknown) => passwords.setCloudEnabled(objectArg(args).enabled === true),
    reset: (args?: unknown) => {
      // The person typed it: a stray call can't wipe the account's vault.
      if (objectArg(args).confirm !== "reset") throw new Error("Reset Passwords needs confirm: \"reset\".");
      return passwords.reset();
    },
    list: () => passwords.listSummaries(),
    loginsForPage: (args?: unknown) => passwords.loginsForPage(text(objectArg(args).pageUrl), { exactOrigin: objectArg(args).exactOrigin === true }),
    saveLogin: async (args?: unknown) => {
      const input = objectArg(args);
      // Only what the caller names: a change by id keeps the rest.
      const saved = await passwords.saveLogin({
        ...(typeof input.id === "string" ? { id: input.id } : {}),
        ...(typeof input.title === "string" ? { title: input.title } : {}),
        ...(Array.isArray(input.origins) ? { origins: input.origins.filter((origin): origin is string => typeof origin === "string") } : {}),
        ...(typeof input.username === "string" ? { username: input.username } : {}),
        password: text(input.password),
        ...(typeof input.notes === "string" ? { notes: input.notes } : {}),
        ...(typeof input.totpUri === "string" || input.totpUri === null ? { totpUri: input.totpUri as string | null } : {}),
      });
      markFeatureFound("secrets");
      return saved;
    },
    saveSecret: async (args?: unknown) => {
      const input = objectArg(args);
      const copies = secretCopiesArg(input.copies);
      if (copies) {
        const saved = await passwords.saveSecretCopies({
          name: text(input.name),
          value: text(input.value),
          copies,
          ...(typeof input.notes === "string" ? { notes: input.notes } : {}),
          ...(typeof input.deviceOnly === "boolean" ? { deviceOnly: input.deviceOnly } : {}),
        });
        markFeatureFound("secrets");
        return saved;
      }
      const saved = await passwords.saveSecret({
        ...(typeof input.id === "string" ? { id: input.id } : {}),
        name: text(input.name),
        value: text(input.value),
        projectScope: typeof input.projectScope === "string" ? input.projectScope : null,
        ...(typeof input.notes === "string" ? { notes: input.notes } : {}),
        // Unset keeps the name where it is; only an explicit choice moves it.
        ...(typeof input.deviceOnly === "boolean" ? { deviceOnly: input.deviceOnly } : {}),
      });
      markFeatureFound("secrets");
      return saved;
    },
    // A `.env` file's entries, read on this computer: each saved as a secret
    // for one project (or every project), updating a name already there (in
    // the place it is kept: this computer's own copy stays this computer's).
    importSecrets: async (args?: unknown) => {
      const input = objectArg(args);
      const projectScope = typeof input.projectScope === "string" ? input.projectScope : null;
      const entries = (Array.isArray(input.entries) ? input.entries : [])
        .filter((entry): entry is { name: string; value: string } => Boolean(entry) && typeof (entry as { name?: unknown }).name === "string" && typeof (entry as { value?: unknown }).value === "string");
      if (entries.length === 0) throw new AdeExpectedError("Pick at least one secret to import.", "user");
      if (entries.length > PROJECT_SECRET_ENV_MAX_ENTRIES) throw new AdeExpectedError(`Pick no more than ${PROJECT_SECRET_ENV_MAX_ENTRIES} secrets.`, "user");
      const before = new Set((await passwords.allSecretEntries()).filter((entry) => entry.projectScope === projectScope).map((entry) => entry.name));
      const result: PasswordSecretsImportResult = { imported: [], replaced: [] };
      for (const entry of entries) {
        const name = entry.name.trim();
        await passwords.saveSecret({ name, value: entry.value, projectScope });
        (before.has(name) ? result.replaced : result.imported).push(name);
      }
      if (entries.length > 0) markFeatureFound("secrets");
      return result;
    },
    // A `.env` file in this project's main checkout, on this machine (the
    // tip's pinned call): names and lengths only. The file must be one of
    // the ignored `.env` files the dependency status lists.
    previewLaneEnv: async (args?: unknown) => {
      const file = await readMainCheckoutEnv(runtime.projectRoot, objectArg(args).path);
      return {
        fileName: path.posix.basename(file.path),
        path: file.path,
        entries: file.entries.map((entry) => ({ name: entry.name, length: entry.value.length })),
      } satisfies PasswordLaneEnvPreview;
    },
    // Saves the picked names of that file as secrets, here; the values never
    // leave this machine (the vault syncs them to the account).
    importLaneEnv: async (args?: unknown) => {
      const input = objectArg(args);
      const projectScope = typeof input.projectScope === "string" ? input.projectScope : null;
      const names = new Set((Array.isArray(input.names) ? input.names : []).filter((name): name is string => typeof name === "string"));
      if (names.size === 0) throw new AdeExpectedError("Pick at least one secret to import.", "user");
      const file = await readMainCheckoutEnv(runtime.projectRoot, input.path);
      const entries = file.entries.filter((entry) => names.has(entry.name));
      if (entries.length > PROJECT_SECRET_ENV_MAX_ENTRIES) throw new AdeExpectedError(`Pick no more than ${PROJECT_SECRET_ENV_MAX_ENTRIES} secrets.`, "user");
      const before = new Set((await passwords.allSecretEntries()).filter((entry) => entry.projectScope === projectScope).map((entry) => entry.name));
      const result: PasswordSecretsImportResult = { imported: [], replaced: [] };
      for (const entry of entries) {
        const name = entry.name.trim();
        await passwords.saveSecret({ name, value: entry.value, projectScope });
        (before.has(name) ? result.replaced : result.imported).push(name);
      }
      if (entries.length > 0) markFeatureFound("secrets");
      return result;
    },
    // The secrets one project's commands get (or those for every project),
    // written to a new `.env` in this computer's Downloads. The person asked,
    // here: user-only and this-desktop-only in the policy tables.
    exportSecrets: async (args?: unknown) => {
      const input = objectArg(args);
      const projectScope = typeof input.projectScope === "string" ? input.projectScope : null;
      // What that project's commands get: this computer's own copy over the
      // account's, under every address of its repository.
      const entries = [...(await passwords.secretsForProject(projectScope === null ? null : { ordered: projectSecretScopes(projectScope, passwords.accountUserId()).read })).values()];
      if (entries.length === 0) throw new AdeExpectedError("There are no secrets to export there.", "user");
      return writeSecretsEnvFile(entries.map((entry) => ({ name: entry.name, value: entry.value })));
    },
    remove: (args?: unknown) => passwords.remove(text(objectArg(args).id)),
    importCsv: (args?: unknown) => counted("logins_imported", () => passwords.importCsv(text(objectArg(args).text))),
    sync: () => passwords.sync(),
    resolveForFill: (args?: unknown) => {
      const input = objectArg(args);
      return passwords.resolveForFill({ itemId: text(input.itemId), pageUrl: text(input.pageUrl), exactOrigin: input.exactOrigin === true });
    },
    ...(askForLogin ? { requestLogin: (args?: unknown) => askForLogin(args) } : {}),
    // The person picked a saved login on the sign-in card (person-only).
    ...(chats
      ? {
          answerLoginWithSaved: (args?: unknown) => counted("card_filled_from_saved", () => answerPasswordLoginRequestWithSaved({
            listPendingInputs: (input) => chats.listPendingInputs(input),
            respondToDaexCard: (input) => chats.respondToDaexCard(input),
            passwords,
            // Every brain has a logger; only a partial runtime built for a test lacks one.
            logger: runtime.logger ?? { warn: () => {} },
          }, args)),
        }
      : {}),
    // `ade browser signin`: fill a saved login; with none, ask the person in
    // the agent's own chat (the RPC server stamps it), save, and fill.
    // `ade browser signup`: a new password, saved, then typed into the form.
    // Each writes an Activity row and a quiet line in the agent's chat.
    ...(browser
      ? {
          // Counted only when something was filled (not "sign in yourself").
          signin: (args?: unknown) => counted("agent_signed_in", () => signInWithPasswords({
            browser,
            passwords,
            noteUse: (use) => noteAgentUse(use, `Signed in to ${use.site}${use.username ? ` as ${use.username}` : ""} with a saved login.`),
            requestLogin: askForLogin,
          }, objectArg(args)), (result) => (result.signin?.filled.length ? "completed" : null)),
          signup: (args?: unknown) => counted("agent_signed_up", () => signUpWithPasswords({
            browser,
            noteUse: (use) => noteAgentUse(use, `Made a new password for ${use.site}${use.username ? ` (${use.username})` : ""} and saved it to Passwords.`),
          }, objectArg(args))),
        }
      : {}),
  } as unknown as OpaqueService;
}
