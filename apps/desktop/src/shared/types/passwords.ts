/**
 * Passwords: the types every surface shares.
 *
 * Two shapes, kept apart on purpose:
 * - `PasswordItemSecret` is what is sealed inside an item's ciphertext. It
 *   holds the values. It exists only in the brain's memory while it seals or
 *   opens an item, and in desktop main for the moment it fills a page. It is
 *   never returned by an action, never logged, never sent to a renderer
 *   except through the person-only reveal.
 * - `PasswordItemSummary` is what anyone may see, agents included: which
 *   sites, which username, which kinds of value an item holds, never a value.
 */

export type PasswordItemKind = "login" | "secret" | "passkey";

export type PasswordLoginSecret = {
  kind: "login";
  title: string;
  /** Sites this login is for, as normalized https origins (localhost may be http). */
  origins: string[];
  username: string;
  password: string;
  notes: string;
  /** An `otpauth://totp/...` URI when the login has authenticator codes. */
  totpUri: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PasswordSecretSecret = {
  kind: "secret";
  /** The environment variable name agents use it by, e.g. OPENAI_API_KEY. */
  name: string;
  value: string;
  /** The project it belongs to (its account repo scope key), or null for every project. */
  projectScope: string | null;
  notes: string;
  /**
   * Set when one save wrote this secret for several projects: a random id, the
   * same on each project's copy, new at every such save. Copies that share it
   * hold the same value. Any other save of one copy drops it (older apps too),
   * so a copy changed by itself stands alone again.
   */
  copyGroup?: string;
  createdAt: string;
  updatedAt: string;
};

/** A passkey ADE's browser made for a site (a software authenticator, ES256). */
export type PasswordPasskeySecret = {
  kind: "passkey";
  rpId: string;
  /** Base64url. */
  credentialId: string;
  /** Base64url. */
  userHandle: string;
  userName: string;
  userDisplayName: string;
  /** Base64 PKCS#8 DER of the P-256 private key. */
  privateKeyPkcs8: string;
  signCount: number;
  createdAt: string;
  updatedAt: string;
};

export type PasswordItemSecret = PasswordLoginSecret | PasswordSecretSecret | PasswordPasskeySecret;

/** What an agent, a list or a log line may see about an item. Never a value. */
export type PasswordItemSummary = {
  id: string;
  kind: PasswordItemKind;
  /** Logins: the title; secrets: the name. */
  title: string;
  /** Logins: the registrable domains it is for (e.g. "github.com"). */
  sites: string[];
  /** Logins only. */
  username: string | null;
  hasPassword: boolean;
  hasTotp: boolean;
  /** Secrets only. */
  projectScope: string | null;
  /** Secrets only: the copies one save made for several projects share it (`PasswordSecretSecret.copyGroup`). */
  copyGroup?: string;
  /**
   * Secrets only: kept on this computer and never synced. It shows only on the
   * computer that holds it.
   */
  deviceOnly: boolean;
  updatedAt: string;
};

/**
 * `passwords.answerLoginWithSaved`: answer the open sign-in card with a saved
 * login. `otherSite` (with the two site names, for the Touch ID line) when the
 * login was saved for another site than the card's.
 */
export type PasswordLoginAnswerWithSavedArgs = {
  sessionId: string;
  itemId: string;
  savedItemId: string;
} & ({ otherSite?: undefined } | { otherSite: true; savedSite: string; cardSite: string });

/** One use of a saved item, for Settings › Passwords & Secrets › Activity. */
export type PasswordUseRecord = {
  itemId: string;
  kind: PasswordItemKind;
  /** The site it was filled on, or the command a secret was given to. */
  target: string;
  by: "person" | "agent";
  chatSessionId: string | null;
  machineName: string | null;
  at: string;
};

export type PasswordImportResult = {
  imported: number;
  skippedDuplicate: number;
  skippedInvalid: number;
};

/** What Settings › Passwords & Secrets sends to save (or change) a login. */
export type PasswordLoginSaveInput = {
  id?: string;
  title?: string;
  /** Required for a new login; a change by id keeps its sites when omitted. */
  origins?: string[];
  username?: string;
  password: string;
  notes?: string;
  totpUri?: string | null;
};

/** What Settings › Passwords & Secrets sends to save (or change) a secret. */
export type PasswordSecretSaveInput = {
  id?: string;
  name: string;
  value: string;
  projectScope: string | null;
  notes?: string;
  /** Keep it on this computer only, never synced. Fixed when the secret is made. */
  deviceOnly?: boolean;
  /**
   * Save it for exactly these projects, as one step: all of them or none.
   * Only with a brain that says `PasswordsStatus.secretsForSeveralProjects`;
   * an older one would save `projectScope` alone.
   */
  copies?: PasswordSecretCopies;
};

export type PasswordSecretCopies = {
  /** The projects' keys, or `[null]` for every project. */
  projectScopes: Array<string | null>;
  /**
   * A change: every copy the person is changing. Those for a project that is
   * not in `projectScopes` are deleted. An empty `value` keeps the first one's.
   * Empty for a new secret.
   */
  ids: string[];
};

/**
 * A project on this computer a secret can be for, by the key its secrets are
 * saved under. `aliases`: the other keys its secrets are read from (its
 * repository's earlier addresses, from the account's project list).
 */
export type PasswordsProject = { scope: string; name: string; rootPath: string; aliases?: string[] };

/** Secrets from a `.env` file, for one project (or every project when null). */
export type PasswordSecretsImportInput = {
  projectScope: string | null;
  entries: Array<{ name: string; value: string }>;
};

/** Whether Passwords is on for one computer, for Settings and `ade passwords status`. */
export type PasswordsStatus = {
  signedIn: boolean;
  /** On for this computer (on an ADE Cloud computer: the ADE Cloud switch). */
  enabled: boolean;
  machineKind: "desktop" | "phone" | "cloud" | "web" | "cli";
  /** The account-wide ADE Cloud switch; null until Passwords was first turned on. */
  cloudEnabled: boolean | null;
  /** Saved items this computer can open, or null when it can't open them now. */
  itemCount: number | null;
  /** This brain takes `PasswordSecretSaveInput.copies`. */
  secretsForSeveralProjects?: boolean;
};

/** A `.env` file the person picked, read on this computer. */
export type PasswordEnvFile = { fileName: string; entries: Array<{ name: string; value: string }> };

/**
 * A `.env` file in a project's main checkout on the machine that owns it,
 * as names and lengths only: its values stay on that machine
 * (`passwords.previewLaneEnv`).
 */
export type PasswordLaneEnvPreview = { fileName: string; path: string; entries: Array<{ name: string; length: number }> };

/** Saves the picked names of that file as secrets, on its machine (`passwords.importLaneEnv`). */
export type PasswordLaneEnvImportInput = { path: string; names: string[]; projectScope: string | null };

/** Which names an import added, and which it changed. */
export type PasswordSecretsImportResult = { imported: string[]; replaced: string[] };

/** Where an export wrote its `.env`, and how many secrets it holds. */
export type PasswordSecretsExportResult = { filePath: string; secretCount: number };

/** A secret's name: what a process sees as its variable. Old project secrets also allowed `.` and `-`. */
export const SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
export const SECRET_NAME_RULE = "A secret's name is letters, digits, _, . or -, starting with a letter or _ (like STRIPE_API_KEY).";

/**
 * The secrets that say which account server this computer signs in to (a
 * development Clerk project, a private account directory). They are read
 * before anyone is signed in, so they are always this-computer-only.
 */
export const SIGN_IN_CONFIG_SECRET_NAMES: ReadonlySet<string> = new Set([
  "CLERK_ISSUER",
  "CLERK_OAUTH_CLIENT_ID",
  "CLERK_JWKS_URL",
  "ADE_ACCOUNT_DIRECTORY_URL",
]);

/** The account settings key of the DAEX Cloud switch (Settings › Passwords). */
export const PASSWORDS_CLOUD_SETTING_KEY = "passwords.cloudEnabled";

/** What a Passwords call that needs Touch ID / Windows Hello fails with when the person says no. */
export const PASSWORDS_PERSON_CHECK_DECLINED = "Cancelled.";
