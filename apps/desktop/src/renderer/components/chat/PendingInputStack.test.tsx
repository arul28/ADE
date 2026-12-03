/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PendingInputRequest } from "../../../shared/types";
import { PendingInputStack, type PendingInputStackEntry } from "./PendingInputStack";

function entry(itemId: string, description: string, command?: string): PendingInputStackEntry {
  const request = {
    requestId: itemId,
    itemId,
    source: "claude",
    kind: "approval",
    description,
    questions: [],
    allowsFreeform: false,
    blocking: true,
    canProceedWithoutAnswer: false,
    ...(command ? { providerMetadata: { input: { command } } } : {}),
  } as unknown as PendingInputRequest;
  return { itemId, request };
}

afterEach(cleanup);

describe("PendingInputStack", () => {
  it("marks only the rows whose card holds a character a screen would not draw", () => {
    const onSelect = vi.fn();
    render(
      <PendingInputStack
        entries={[
          entry("clean", "Run command: npm test", "npm test"),
          entry("command", "This command requires approval", "git status\r"),
          entry("prose", "Run command: ls‮"),
        ]}
        activeItemId="clean"
        onSelect={onSelect}
      />,
    );
    const rows = screen.getAllByRole("button");
    const marked = rows.map((row) => row.querySelector("[data-testid='pending-input-hidden-chars']") !== null);
    expect(marked).toEqual([false, true, true]);
    // The mark explains itself to a screen reader, and the row still opens its card.
    expect(screen.getAllByRole("img")[0]?.getAttribute("aria-label")).toMatch(/characters a screen does not draw/);
    fireEvent.click(rows[1]!);
    expect(onSelect).toHaveBeenCalledWith("command");
  });

  it("masks a secret the prose quotes", () => {
    render(
      <PendingInputStack
        entries={[
          entry("a", "Run command: API_KEY=sk-live-0123456789abcdef npm run deploy"),
          entry("b", "Run command: npm test"),
        ]}
        activeItemId="a"
        onSelect={() => {}}
      />,
    );
    expect(screen.getByTestId("pending-input-stack").textContent).not.toContain("sk-live-0123456789abcdef");
  });
});
