import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ctoBotIdFor, ctoBotScopeFor, parseBotRows, type BotRegistryRowInput } from "./botRegistry";
import { BOT_ID_PATTERN, type BotRegistryPart } from "./types/bots";

/** An independent reference for the documented id: node's SHA-256 and a plain bit-string base32. */
function referenceCtoId(scope: string): string {
  const digest = createHash("sha256").update(`cto:${scope}`, "utf8").digest();
  const bits = [...digest].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  let out = "";
  for (let index = 0; index < 100; index += 5) out += "abcdefghijklmnopqrstuvwxyz234567"[Number.parseInt(bits.slice(index, index + 5), 2)];
  return `cto_${out}`;
}

describe("a project CTO's bot id is the same on every machine", () => {
  it.each([
    ["git@github.com:arul28/ADE.git"],
    ["https://github.com/arul28/ADE.git"],
    ["https://GitHub.com/Arul28/ADE"],
    ["ssh://git@github.com/arul28/ade.git"],
    ["https://x-access-token:secret@github.com/arul28/ADE.git"],
  ])("every spelling of one origin gives one id (%s)", (origin) => {
    const scope = ctoBotScopeFor({ origin, deviceId: "mac-a", projectId: "p1" });
    expect(scope).toBe("repo:github.com/arul28/ade");
    expect(ctoBotIdFor(scope!)).toBe(referenceCtoId("repo:github.com/arul28/ade"));
  });

  it.each([
    "repo:github.com/arul28/ade",
    "repo:gitlab.example.com:8443/group/sub/project",
    `repo:github.com/${"long-owner-name".repeat(6)}/${"repository".repeat(8)}`,
    "local:device-ä-1:project-ü",
    "",
  ])("matches the documented hash for %j", (scope) => {
    const id = ctoBotIdFor(scope);
    expect(id).toBe(referenceCtoId(scope));
    expect(id).toMatch(BOT_ID_PATTERN);
  });

  it("gives other repositories other ids, and a project with no origin its machine's", () => {
    const a = ctoBotIdFor(ctoBotScopeFor({ origin: "git@github.com:arul28/ade.git" })!);
    const b = ctoBotIdFor(ctoBotScopeFor({ origin: "git@github.com:arul28/other.git" })!);
    expect(a).not.toBe(b);
    expect(ctoBotScopeFor({ origin: null, deviceId: "mac-a", projectId: "p1" })).toBe("local:mac-a:p1");
    expect(ctoBotScopeFor({ origin: "github.com", deviceId: null, projectId: "p1" })).toBeNull();
  });
});

const ID = "bot_abcdefghijklmnopqrstuvwxyz";
const OTHER = "bot_zyxwvutsrqponmlkjihgfedcba";
const STAMP = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-02T00:00:00.000Z";

const record = (id: string, extra: Record<string, unknown> = {}) => ({
  v: 1, id, kind: "bot", name: "Release scout", look: { animal: "fox", color: "teal" },
  createdAt: STAMP, createdBy: { kind: "person" }, ...extra,
});
const status = { v: 1, homeDeviceId: "mac-a", sessionId: "s1", lastReplySeq: 4, lastReplyAt: STAMP, needsYou: true, needsYouSince: STAMP, working: false, updatedAt: STAMP };
const row = (part: BotRegistryPart | string, id: string, value: unknown, updatedAt = STAMP, extra: Partial<BotRegistryRowInput> = {}): BotRegistryRowInput =>
  ({ scope: "all", key: part.includes(".") ? part : `bots.${part}.${id}`, value, updatedAt, ...extra });

describe("reading the bot registry rows", () => {
  it("joins every part of a live bot", () => {
    const parsed = parseBotRows([
      row("bot", ID, record(ID)),
      row("project", ID, { origin: "git@github.com:arul28/ade.git", name: "ADE" }),
      row("home", ID, { kind: "cloud", instanceId: "i1", deviceId: null, machineKey: "mk", chosenAt: STAMP }),
      row("brain", ID, { modelId: "opus", reasoningEffort: "high" }),
      row("mute", ID, true),
      row("status", ID, status),
      row("read", ID, { seq: 3 }),
    ]);
    expect(parsed.skipped).toEqual([]);
    expect(parsed.bots).toHaveLength(1);
    expect(parsed.bots[0]).toMatchObject({
      id: ID, name: "Release scout", look: { animal: "fox", color: "teal" }, muted: true, readSeq: 3,
      project: { origin: "git@github.com:arul28/ade.git", name: "ADE" },
      home: { kind: "cloud", instanceId: "i1", machineKey: "mk" },
      brain: { modelId: "opus", reasoningEffort: "high" },
      status: { lastReplySeq: 4, needsYou: true },
    });
  });

  it.each<[string, BotRegistryRowInput[]]>([
    ["a tombstone, even when a later rename won the record", [
      row("bot", ID, record(ID, { name: "Renamed" }), LATER),
      row("deleted", ID, { v: 1, deletedAt: STAMP }),
      row("mute", ID, true, LATER),
    ]],
    ["a tombstone whose value this build cannot read", [
      row("bot", ID, record(ID)),
      row("deleted", ID, { v: 9 }),
      row("mute", ID, true),
    ]],
    ["deletedAt on the record", [
      row("bot", ID, record(ID, { deletedAt: STAMP })),
      row("mute", ID, true, LATER),
    ]],
  ])("a deleted bot stays deleted: %s", (_label, rows) => {
    const parsed = parseBotRows(rows);
    expect(parsed.bots).toEqual([]);
    expect(parsed.deleted.map((entry) => entry.id)).toEqual([ID]);
    expect(parsed.skipped).toContainEqual({ key: `bots.mute.${ID}`, reason: "deleted" });
  });

  it.each<[string, BotRegistryRowInput[], Array<{ key: string; reason: string }>]>([
    ["a part this build does not know", [row("bot", ID, record(ID)), row("bots.skills.x", ID, {})], [{ key: "bots.skills.x", reason: "unknown_part" }]],
    ["a status of a newer version", [row("bot", ID, record(ID)), row("status", ID, { ...status, v: 2 })], [{ key: `bots.status.${ID}`, reason: "unreadable" }]],
    ["a broken mute", [row("bot", ID, record(ID)), row("mute", ID, "yes")], [{ key: `bots.mute.${ID}`, reason: "unreadable" }]],
    ["a key whose id is not a bot id", [row("bot", ID, record(ID)), row("bots.home.not-an-id", ID, {})], [{ key: "bots.home.not-an-id", reason: "bad_id" }]],
  ])("leaves out and reports %s, and keeps the bot", (_label, rows, skipped) => {
    const parsed = parseBotRows(rows);
    expect(parsed.bots.map((bot) => bot.id)).toEqual([ID]);
    expect(parsed.bots[0]).toMatchObject({ muted: false, status: null, home: null });
    expect(parsed.skipped).toEqual(skipped);
  });

  it.each<[string, BotRegistryRowInput[], Array<{ key: string; reason: string }>]>([
    ["rows of a bot with no record", [row("home", OTHER, { kind: "machine", deviceId: "d", name: "Mac", chosenAt: STAMP })],
      [{ key: `bots.home.${OTHER}`, reason: "no_bot" }]],
    ["a record of a newer version, and its rows", [row("bot", ID, { ...record(ID), v: 2 }), row("mute", ID, true)],
      [{ key: `bots.bot.${ID}`, reason: "unreadable" }, { key: `bots.mute.${ID}`, reason: "no_bot" }]],
    ["a record filed under another bot's key", [row("bot", ID, record(OTHER))], [{ key: `bots.bot.${ID}`, reason: "id_mismatch" }]],
    ["a bot record under a cto id", [row("bot", "cto_abcdefghijklmnopqrst", record("cto_abcdefghijklmnopqrst"))],
      [{ key: "bots.bot.cto_abcdefghijklmnopqrst", reason: "unreadable" }]],
  ])("makes no bot from %s", (_label, rows, skipped) => {
    const parsed = parseBotRows(rows);
    expect(parsed.bots).toEqual([]);
    expect(parsed.skipped).toEqual(skipped);
  });

  it("reads the newer of two rows for one key, and a removed key as absent", () => {
    const parsed = parseBotRows([
      row("bot", ID, record(ID, { name: "Older" }), STAMP),
      row("bot", ID, record(ID, { name: "Newer" }), LATER),
      row("bot", ID, record(ID, { name: "Oldest" }), "2026-11-01T00:00:00.000Z"),
      row("bot", OTHER, record(OTHER), STAMP, { deleted: true }),
      { scope: "repo:github.com/a/b", key: `bots.bot.${OTHER}`, value: record(OTHER), updatedAt: STAMP },
    ]);
    expect(parsed.bots.map((bot) => [bot.id, bot.name])).toEqual([[ID, "Newer"]]);
  });

  it("keeps a bot whose look names an animal or colour this build does not know", () => {
    const parsed = parseBotRows([row("bot", ID, record(ID, { look: { animal: "axolotl", color: "chartreuse" } }))]);
    expect(parsed.bots).toHaveLength(1);
    expect(parsed.bots[0]!.look.animal).not.toBe("axolotl");
    expect(parsed.bots[0]!.look.color).not.toBe("chartreuse");
  });

  // The pins row is written by the phone and the desktop alike: only version 1 is this build's list.
  it.each<[string, unknown, string[]]>([
    ["a v1 list", { v: 1, ids: [ID] }, [ID]],
    ["a newer version", { v: 2, ids: [ID] }, []],
    ["a list with no version", { ids: [ID] }, []],
  ])("reads the account's pins from %s", (_label, value, pins) => {
    const parsed = parseBotRows([row("bot", ID, record(ID)), row("bots.pins", ID, value)]);
    expect(parsed.pins).toEqual(pins);
  });

  it.each([null, 7, "text", [], { v: 1 }])("never throws on a value like %j", (value) => {
    const rows = (["bot", "deleted", "project", "home", "brain", "mute", "status", "read"] as const).map((part) => row(part, ID, value));
    expect(() => parseBotRows(rows)).not.toThrow();
  });
});
