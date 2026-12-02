import { describe, expect, it } from "vitest";
import type { PendingInputRequest } from "../../../shared/types";
import { approvalDescriptionText, approvalDetailIsRedundant, approvalRequestDetail } from "./approvalRequestDetail";

function request(providerMetadata: Record<string, unknown>): Pick<PendingInputRequest, "providerMetadata"> {
  return { providerMetadata };
}

describe("approvalRequestDetail", () => {
  it("finds the command behind a policy reason that never names it", () => {
    // The real card: description "This command requires approval", command
    // nowhere on screen.
    const detail = approvalRequestDetail(request({
      tool: "Bash",
      input: { command: "ade --socket browser status --text", description: "check status" },
      decisionReason: "This command requires approval",
    }));
    expect(detail).toEqual({ text: "ade --socket browser status --text", kind: "command" });
  });

  it("reads the other providers' argument key", () => {
    expect(approvalRequestDetail(request({ toolName: "shell", toolInput: { cmd: "rm -rf build" } })))
      .toEqual({ text: "rm -rf build", kind: "command" });
  });

  it("falls back to the path a file tool would touch", () => {
    expect(approvalRequestDetail(request({ tool: "Write", input: { file_path: "/repo/src/app.ts" } })))
      .toEqual({ text: "/repo/src/app.ts", kind: "path" });
    expect(approvalRequestDetail(request({ tool: "Edit", input: {}, blockedPath: "/repo/.env" })))
      .toEqual({ text: "/repo/.env", kind: "path" });
  });

  it("returns nothing rather than guessing", () => {
    expect(approvalRequestDetail(request({ tool: "WebFetch", input: { url: "https://example.com" } }))).toBeNull();
    expect(approvalRequestDetail(request({ tool: "Bash", input: { command: "   " } }))).toBeNull();
    expect(approvalRequestDetail(request({ tool: "Bash", input: { command: " \t\n" } }))).toBeNull();
  });

  it.each(["\r", "\uFEFF", "\u2028"])("keeps a command made only of %j, so the card names it", (command) => {
    expect(approvalRequestDetail(request({ tool: "Bash", input: { command } }))).toEqual({ text: command, kind: "command" });
    expect(approvalRequestDetail({ providerMetadata: undefined })).toBeNull();
    expect(approvalRequestDetail(null)).toBeNull();
  });
});

describe("approvalDetailIsRedundant", () => {
  it("stays quiet when the prose already spells the command out", () => {
    const detail = { text: "npm test", kind: "command" as const };
    expect(approvalDetailIsRedundant(detail, "Run command: npm test")).toBe(true);
    expect(approvalDetailIsRedundant(detail, "This command requires approval")).toBe(false);
    expect(approvalDetailIsRedundant(detail, null)).toBe(false);
    expect(approvalDetailIsRedundant(null, "anything")).toBe(true);
  });

  it.each([
    // The same command, but the detail holds a character a screen would not draw.
    ["git status\r", "Run command: git status\r"],
    ["git status\r", "Run command: git status"],
    ["rm -rf ./build\u202E", "Run command: rm -rf ./build"],
    ["ls\u200B", "Run command: ls\u200B"],
  ])("keeps a detail with hidden characters in its own box: %j", (text, description) => {
    expect(approvalDetailIsRedundant({ text, kind: "command" }, description)).toBe(false);
  });

  it("keeps the detail when the prose is cut and the command stands in its left-out middle", () => {
    const detail = { text: "npm test", kind: "command" as const };
    expect(approvalDetailIsRedundant(detail, `${"x".repeat(96_000)}npm test${"y".repeat(5_000)}`)).toBe(false);
  });

  it("compares the detail with the prose as shown, masked", () => {
    const raw = "API_KEY=sk-live-0123456789abcdef npm run deploy";
    const detail = approvalRequestDetail(request({ input: { command: raw } }));
    expect(detail?.text).not.toContain("sk-live-0123456789abcdef");
    // The prose quotes the raw command; masked, it shows the same text as the detail.
    expect(approvalDetailIsRedundant(detail, `Run command: ${raw}`)).toBe(true);
    expect(approvalDescriptionText(`Run command: ${raw}`)).not.toContain("sk-live-0123456789abcdef");
  });
});
