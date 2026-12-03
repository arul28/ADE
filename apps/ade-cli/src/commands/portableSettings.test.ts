import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { readPortableAccountSettingReply, runPortableSettingsCommand } from "./portableSettings";
import { parsePortableSettings } from "../../../desktop/src/shared/portableSettings";

it("round-trips selected account preferences without exporting trust or credentials", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "settings-file-"));
  try {
    const source = new Map<string, unknown>([["chatTranscriptDensity", "compact"], ["chatFontSizePx", 18], ["marketplace.trust", true], ["secret", "excluded"]]);
    const target = new Map<string, unknown>([["chatTranscriptDensity", "comfortable"], ["agentTurnCompletionSound", "bell"]]);
    const connect = (values: Map<string, unknown>) => async () => ({
      accountUserId: "account-for-test",
      read: async (key: string) => readPortableAccountSettingReply(JSON.parse(JSON.stringify({
        domain: "account_settings",
        action: "get",
        result: values.get(key),
        statusHints: {},
      }))),
      write: async (key: string, value: unknown) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
      close: async () => {},
    });
    const file = path.join(dir, "settings.json");
    const undo = path.join(dir, "undo.json");
    await runPortableSettingsCommand(["export", file, "--category", "chat"], connect(source), false);
    const text = await fs.readFile(file, "utf8");
    expect(parsePortableSettings(text, "desktop").values).toMatchObject({ "chat.fontSizePx": 18, "chat.transcriptDensity": "compact" });
    expect(text).not.toMatch(/trust|secret|account-for-test/);
    const preview = await runPortableSettingsCommand(["import", file], connect(target), false);
    const reviewId = JSON.parse(preview.output).reviewId;
    expect(target.get("chatTranscriptDensity")).toBe("comfortable");
    await runPortableSettingsCommand(["import", file, "--apply", reviewId, "--rollback-file", undo], connect(target), false);
    expect(target.get("chatTranscriptDensity")).toBe("compact");
    expect(target.get("chatFontSizePx")).toBe(18);
    expect(target.get("agentTurnCompletionSound")).toBe("bell");
    expect(parsePortableSettings(await fs.readFile(undo, "utf8"), "cli").values["chat.transcriptDensity"]).toBe("comfortable");
    expect(parsePortableSettings(await fs.readFile(undo, "utf8"), "cli").values["chat.fontSizePx"]).toBe(14);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
