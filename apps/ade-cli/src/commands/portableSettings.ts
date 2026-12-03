import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  PORTABLE_CATEGORIES, PORTABLE_EXCLUSIONS, PORTABLE_FIELDS, PORTABLE_KEYS, PORTABLE_SETTINGS_MAX_BYTES,
  parsePortableSettings, serializePortableSettings, setPortableField, type PortableKey, type PortableSettings,
} from "../../../desktop/src/shared/portableSettings";

const DEFAULTS: PortableSettings = {
  "chat.fontSizePx": 14,
  "chat.transcriptDensity": "comfortable",
  "chat.minimapEnabled": true,
  "notifications.completionSound": "off",
  "notifications.completionVolume": 0.7,
  "notifications.quietWhenFocused": true,
};
const USAGE = [
  "daex settings export <file> [--category chat|notifications]",
  "daex settings import <file> [--category chat|notifications] [--apply <review-id> --rollback-file <file>]",
  "The CLI handles account chat and completion notification preferences. Use Settings for client-specific fields.",
].join("\n");

type Connection = {
  accountUserId: string;
  read: (key: string) => Promise<unknown>;
  write: (key: string, value: unknown, owner: string) => Promise<void>;
  remove: (key: string, owner: string) => Promise<void>;
  close: () => Promise<void>;
};

export function readPortableAccountSettingReply(value: unknown): unknown {
  if (value && typeof value === "object" && "domain" in value && value.domain === "account_settings"
      && "action" in value && value.action === "get") {
    // JSON-RPC drops undefined result fields when the preference was never set.
    return "result" in value ? value.result : undefined;
  }
  return value;
}

async function readPortableFile(file: string): Promise<string> {
  if (!(await fs.stat(file)).isFile()) throw new Error("Choose a regular settings file.");
  const handle = await fs.open(file, "r");
  try {
    const length = (await handle.stat()).size;
    if (length > PORTABLE_SETTINGS_MAX_BYTES) throw new Error("This settings file is too large.");
    const buffer = Buffer.alloc(PORTABLE_SETTINGS_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

export async function runPortableSettingsCommand(
  args: string[], connect: () => Promise<Connection>, text: boolean,
): Promise<{ output: string; exitCode: number }> {
  const [verb, ...rest] = args;
  if (rest.includes("--help") || rest.includes("-h")) return { output: `${USAGE}\n`, exitCode: 0 };
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    category: { type: "string", multiple: true }, apply: { type: "string" }, "rollback-file": { type: "string" },
  } });
  if (positionals.length !== 1 || (verb === "export" && (values.apply || values["rollback-file"])) ||
      (Boolean(values.apply) !== Boolean(values["rollback-file"]))) throw new Error(USAGE);
  const categories = values.category?.map((entry) => PORTABLE_CATEGORIES.find((category) => category.toLowerCase() === entry.toLowerCase()));
  if (categories?.some((category) => category !== "Chat" && category !== "Notifications")) throw new Error(USAGE);
  const eligible = PORTABLE_KEYS.filter((key) => PORTABLE_FIELDS[key].accountKey && (!categories || categories.includes(PORTABLE_FIELDS[key].category)));
  const file = positionals[0];
  const parsed = verb === "import" ? parsePortableSettings(await readPortableFile(file), "cli") : null;
  const keys = parsed ? eligible.filter((key) => Object.hasOwn(parsed.values, key)) : eligible;
  const connection = await connect();
  try {
    const current = await Promise.all(keys.map(async (key) => [key, await connection.read(PORTABLE_FIELDS[key].accountKey!)] as const));
    const before: PortableSettings = {};
    for (const [key, value] of current) setPortableField(before, key, value ?? DEFAULTS[key]);
    if (!parsed) {
      await fs.writeFile(file, serializePortableSettings(before, "cli", keys), { flag: "wx", mode: 0o600 });
      return { output: `Exported settings to ${file}.\n`, exitCode: 0 };
    }
    const reviewId = createHash("sha256").update(JSON.stringify([connection.accountUserId, current, keys.map((key) => parsed.values[key])])).digest("hex");
    if (!values.apply) {
      const result = { destination: "account", reviewId, changes: keys.map((key) => ({ key, before: before[key], after: parsed.values[key] })),
        unsupported: parsed.unsupported, invalid: parsed.invalid, excluded: PORTABLE_EXCLUSIONS };
      return { output: `${text ? ["Destination: account preferences", ...result.changes.map((change) =>
        `${PORTABLE_FIELDS[change.key].label}: ${JSON.stringify(change.before)} → ${JSON.stringify(change.after)}`),
        ...(result.unsupported.length ? [`Unavailable here: ${JSON.stringify(result.unsupported)}`] : []),
        ...(result.invalid.length ? [`Skipped invalid values: ${JSON.stringify(result.invalid)}`] : []),
        ...PORTABLE_EXCLUSIONS.map((entry) => `Excluded: ${entry}`),
        `To apply, repeat the command with --apply ${reviewId} --rollback-file <file>.`].join("\n") : JSON.stringify(result, null, 2)}\n`, exitCode: 0 };
    }
    if (values.apply !== reviewId) throw new Error("The file or destination values changed. Preview the settings again.");
    if (!keys.length) throw new Error("The file contains no supported settings in the selected categories.");
    const rollback = values["rollback-file"]!;
    await fs.writeFile(rollback, serializePortableSettings(before, "cli", keys), { flag: "wx", mode: 0o600 });
    const applied: (readonly [PortableKey, unknown])[] = [];
    try {
      for (const [key, value] of current) {
        const accountKey = PORTABLE_FIELDS[key].accountKey!;
        if (!Object.is(await connection.read(accountKey), value)) throw new Error("A destination setting changed during import.");
        await connection.write(accountKey, parsed.values[key], connection.accountUserId);
        applied.push([key, value]);
      }
    } catch (error) {
      let undoFailed = false;
      for (const [key, value] of applied.reverse()) {
        const accountKey = PORTABLE_FIELDS[key].accountKey!;
        try {
          if (!Object.is(await connection.read(accountKey), parsed.values[key])) continue;
          if (value === undefined || value === null) await connection.remove(accountKey, connection.accountUserId);
          else await connection.write(accountKey, value, connection.accountUserId);
        } catch {
          undoFailed = true;
        }
      }
      if (undoFailed) throw new Error(`Couldn't restore every previous value. The rollback file is at ${rollback}.`);
      throw error;
    }
    return { output: `Applied ${keys.length} settings. To undo, preview and import ${rollback}.\n`, exitCode: 0 };
  } finally {
    await connection.close();
  }
}
