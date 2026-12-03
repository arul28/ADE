/**
 * DAEX Scouts: "about you", the notes about the person every scout reads,
 * on every project and every machine of the account.
 *
 * The truth is one account vault item (scope `all`, kind `cto_copy`, key
 * `about-you`, value `{ v: 1, text, updatedAt }`). Every write names the
 * revision it read, so two machines can never write over each other: the
 * vault answers `stale` here, or the account refuses the later upload and
 * this machine takes the account's text (`AccountVaultWriteOptions`).
 *
 * `<ADE home>/cto/USER.md` stays, as the local cache and as the notes while
 * signed out. It is the same file older builds read and write, so an older
 * build on this machine sees the account's notes too, and what it (or a
 * signed-out session) writes there is merged in at the next read:
 * - the file unchanged since the last sync and the account moved: the
 *   account's text is taken;
 * - the file changed and the account did not: the file goes up;
 * - both changed (and the first time, which is the migration): the lines
 *   are joined, the account's first, then the file's new ones as long as
 *   they fit. A line that does not fit is never dropped: it is kept in
 *   `USER.overflow.md` beside the cache and reported.
 *
 * The cap (`CTO_USER_NOTES_MAX_BYTES`) stays: a write over it is refused,
 * never archived (the archive belongs to one project).
 */
import fs from "node:fs";
import path from "node:path";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { CTO_ACCOUNT_COPY_VAULT_KIND } from "../../../shared/ctoAccountCopy";
import { CTO_USER_NOTES_MAX_BYTES } from "../../../shared/types/cto";
import { ACCOUNT_VAULT_NO_REVISION } from "../../../shared/types/accountVault";
import { writeTextAtomic } from "../shared/utils";
import { resolveAdeHomeForOwnership } from "../chat/chatRuntimeOwnership";
import { readFileOrEmpty, textHash, utf8Bytes } from "./ctoNoteText";
import type { CtoAccountCopyVault } from "./ctoAccountCopyService";
import type { AboutYouStore, AboutYouWriteAnswer, BotServicesLogger } from "./botServices";

export const ABOUT_YOU_VAULT_KEY = "about-you";
const META_FILE = "about-you.sync.json";
const OVERFLOW_FILE = "USER.overflow.md";

type SyncMeta = { revision: string | null; hash: string };

export type AboutYouStoreArgs = {
  /** The cache folder; defaults to `<ADE home>/cto` (where `USER.md` always was). */
  dir?: string | null;
  /** The account vault, read at each call (null while signed out). */
  vault: () => CtoAccountCopyVault | null;
  logger?: BotServicesLogger | null;
  now?: () => number;
};

export type AboutYouStoreHandle = AboutYouStore & {
  /** The cache file (`USER.md`). */
  filePath(): string;
  /** Lines a merge could not fit, kept in `USER.overflow.md`. */
  overflow(): string[];
};

/** The vault value: `{ v: 1, text, updatedAt }`. A plain string (never written so) reads as the text. */
export function encodeAboutYou(text: string, at: string): string {
  return JSON.stringify({ v: 1, text, updatedAt: at });
}

export function decodeAboutYou(value: string | null | undefined): string | null {
  if (value == null) return null;
  try {
    const parsed = JSON.parse(value) as { v?: unknown; text?: unknown };
    if (parsed && typeof parsed === "object" && typeof parsed.text === "string") return parsed.text;
  } catch {
    // Not JSON: the text itself.
  }
  return value;
}

const noteLines = (text: string): string[] =>
  text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);

/** `- a\n- b\n`: one line each, as the notes file has them. */
function renderLines(lines: readonly string[]): string {
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * The account's lines, then the other side's new ones while they fit the
 * cap. Returns the joined text and the lines left out.
 */
export function mergeAboutYouLines(accountText: string, localText: string): { text: string; leftOut: string[] } {
  const merged = noteLines(accountText);
  const seen = new Set(merged);
  const leftOut: string[] = [];
  for (const line of noteLines(localText)) {
    if (seen.has(line)) continue;
    seen.add(line);
    if (utf8Bytes(renderLines([...merged, line])) > CTO_USER_NOTES_MAX_BYTES) {
      leftOut.push(line);
      continue;
    }
    merged.push(line);
  }
  return { text: renderLines(merged), leftOut };
}

export function createAboutYouStore(args: AboutYouStoreArgs): AboutYouStoreHandle {
  const logger = args.logger ?? null;
  const now = args.now ?? Date.now;
  const dir = (): string => args.dir?.trim() || path.join(resolveAdeHomeForOwnership(), "cto");
  const filePath = (): string => path.join(dir(), "USER.md");
  const metaPath = (): string => path.join(dir(), META_FILE);
  const overflowPath = (): string => path.join(dir(), OVERFLOW_FILE);

  const readMeta = (): SyncMeta | null => {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath(), "utf8")) as Partial<SyncMeta>;
      if (typeof parsed?.hash !== "string") return null;
      return { revision: typeof parsed.revision === "string" ? parsed.revision : null, hash: parsed.hash };
    } catch {
      return null;
    }
  };

  const writeFile = (target: string, text: string): void => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeTextAtomic(target, text);
  };

  const writeMeta = (meta: SyncMeta): void => writeFile(metaPath(), `${JSON.stringify(meta)}\n`);

  const keepOverflow = (lines: readonly string[]): void => {
    if (!lines.length) return;
    const kept = new Set(noteLines(readFileOrEmpty(overflowPath())));
    const fresh = lines.filter((line) => !kept.has(line));
    if (!fresh.length) return;
    writeFile(overflowPath(), renderLines([...kept, ...fresh]));
    logger?.warn("bots.about_you_overflow_kept", { lines: fresh.length, file: OVERFLOW_FILE });
  };

  /** The account row: its revision (`absent` for none) and text (null for none or a delete). */
  const accountRow = (vault: CtoAccountCopyVault): { revision: string; text: string | null } => {
    const row = vault.list(ACCOUNT_SCOPE_ALL).find((item) => item.kind === CTO_ACCOUNT_COPY_VAULT_KIND && item.key === ABOUT_YOU_VAULT_KEY);
    if (!row) return { revision: ACCOUNT_VAULT_NO_REVISION, text: null };
    const text = row.deleted ? null : decodeAboutYou(vault.get(ACCOUNT_SCOPE_ALL, CTO_ACCOUNT_COPY_VAULT_KIND, ABOUT_YOU_VAULT_KEY));
    return { revision: row.revision, text };
  };

  /** Writes `text` to the account naming `expected`; on success the file and the sync mark follow. */
  const push = (vault: CtoAccountCopyVault, text: string, expected: string): "queued" | "stale" | "refused" => {
    const answer = vault.trySet(
      ACCOUNT_SCOPE_ALL,
      CTO_ACCOUNT_COPY_VAULT_KIND,
      ABOUT_YOU_VAULT_KEY,
      encodeAboutYou(text, new Date(now()).toISOString()),
      { expectedRevision: expected },
    );
    if (answer === "queued") {
      writeFile(filePath(), text);
      writeMeta({ revision: accountRow(vault).revision, hash: textHash(text) });
    }
    return answer;
  };

  /** Brings the cache and the account together (see the header). Never throws. */
  const reconcile = (): void => {
    const vault = args.vault();
    if (!vault) return;
    try {
      const fileText = readFileOrEmpty(filePath());
      const fileHash = textHash(fileText);
      const meta = readMeta();
      const row = accountRow(vault);
      if (meta && meta.revision === row.revision) {
        if (fileHash === meta.hash) return;
        // Changed here only (signed out, or an older build): it goes up.
        push(vault, fileText, row.revision);
        return;
      }
      if (meta && fileHash === meta.hash) {
        // Changed on the account only: take it.
        if (row.text == null) {
          // No item (removed, or never uploaded): this machine's notes go up.
          if (fileText.trim()) push(vault, fileText, row.revision);
          else writeMeta({ revision: row.revision, hash: fileHash });
          return;
        }
        if (meta.revision?.startsWith("local:") && row.text !== fileText) {
          // Our queued write lost to another machine's: the account refused it.
          logger?.warn("bots.about_you_write_lost", {});
        }
        writeFile(filePath(), row.text);
        writeMeta({ revision: row.revision, hash: textHash(row.text) });
        return;
      }
      // Both changed, or the first sync on this machine (the migration of
      // `USER.md`): the lines are joined; what does not fit is kept aside.
      const merged = mergeAboutYouLines(row.text ?? "", fileText);
      keepOverflow(merged.leftOut);
      if (row.text != null && merged.text === renderLines(noteLines(row.text))) {
        writeFile(filePath(), row.text);
        writeMeta({ revision: row.revision, hash: textHash(row.text) });
        return;
      }
      if (!merged.text && row.text == null) {
        writeMeta({ revision: row.revision, hash: fileHash });
        return;
      }
      const answer = push(vault, merged.text, row.revision);
      if (answer !== "queued") logger?.info?.("bots.about_you_merge_waits", { answer });
    } catch (error) {
      logger?.warn("bots.about_you_sync_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const currentRevision = (): string | null => {
    const vault = args.vault();
    if (!vault) return `file:${textHash(readFileOrEmpty(filePath()))}`;
    try {
      return accountRow(vault).revision;
    } catch {
      return null;
    }
  };

  const read: AboutYouStore["read"] = () => {
    reconcile();
    return { text: readFileOrEmpty(filePath()), revision: currentRevision() };
  };

  const write: AboutYouStore["write"] = (text, baseRevision): AboutYouWriteAnswer => {
    if (utf8Bytes(text) > CTO_USER_NOTES_MAX_BYTES) return "refused";
    reconcile();
    if (baseRevision !== currentRevision()) return "changed";
    const vault = args.vault();
    if (!vault) {
      // Signed out: the cache is the notes; it goes up at the next sync.
      writeFile(filePath(), text);
      return "saved";
    }
    const answer = push(vault, text, baseRevision ?? ACCOUNT_VAULT_NO_REVISION);
    if (answer === "queued") return "saved";
    if (answer === "stale") return "changed";
    // The vault would not queue it (signed out underneath, a cache it can't
    // save): kept here as a local edit, uploaded at the next sync.
    writeFile(filePath(), text);
    return "saved";
  };

  return {
    read,
    write,
    filePath,
    overflow: () => noteLines(readFileOrEmpty(overflowPath())),
  };
}
