// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CtoLearnedChange } from "../../../../shared/types/chat";
import { CtoLearnedRow } from "./CtoLearnedRow";

vi.mock("../ChatRuntimeScope", () => ({
  useChatRuntimeScope: () => ({ pin: null, isActiveBinding: true }),
}));

const undoLearnedMock = vi.fn(async () => ({ undone: true }));
vi.mock("../../cto/ctoHomeBridge", () => ({
  useCtoHomeBridge: () => ({ undoLearned: undoLearnedMock }),
}));

afterEach(() => {
  cleanup();
  undoLearnedMock.mockClear();
});

describe("CtoLearnedRow", () => {
  it("shows only the short label for project notes when closed, and opens full text with Undo on click", () => {
    const changes: CtoLearnedChange[] = [
      {
        id: "ch-1",
        area: "project_notes",
        op: "changed",
        text: "Long project note that should stay hidden until clicked.",
        previous: "Old project note",
      },
    ];
    render(<CtoLearnedRow learnId="learn-1" changes={changes} />);

    expect(screen.getByText("Updated a note")).toBeTruthy();
    expect(screen.queryByText(/Long project note/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Undo:/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { expanded: false }));

    expect(screen.getByText("Long project note that should stay hidden until clicked.")).toBeTruthy();
    expect(screen.getByText("Was: Old project note")).toBeTruthy();
    const undoBtn = screen.getByRole("button", { name: "Undo: Long project note that should stay hidden until clicked." });
    fireEvent.click(undoBtn);
    expect(undoLearnedMock).toHaveBeenCalledWith({ learnId: "learn-1", changeId: "ch-1" });
  });

  it("uses short labels for added and removed project notes without showing note text when closed", () => {
    const { rerender } = render(
      <CtoLearnedRow
        learnId="learn-add"
        changes={[{ id: "c-add", area: "project_notes", op: "added", text: "Added internal note body" }]}
      />,
    );
    expect(screen.getByText("Saved a note")).toBeTruthy();
    expect(screen.queryByText(/Added internal note body/)).toBeNull();

    rerender(
      <CtoLearnedRow
        learnId="learn-rem"
        changes={[{ id: "c-rem", area: "project_notes", op: "removed", text: "Dropped internal note body" }]}
      />,
    );
    expect(screen.getByText("Dropped a note")).toBeTruthy();
    expect(screen.queryByText(/Dropped internal note body/)).toBeNull();
  });

  it("keeps rules and notes about the person visible on one clean line when closed", () => {
    const { rerender } = render(
      <CtoLearnedRow
        learnId="learn-rule"
        changes={[{ id: "c-rule", area: "rules", op: "added", text: "Line one\n  line two for the rule." }]}
      />,
    );
    expect(screen.getByText("New rule")).toBeTruthy();
    expect(screen.getByText("Line one line two for the rule.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Undo:/ })).toBeTruthy();

    rerender(
      <CtoLearnedRow
        learnId="learn-user"
        changes={[{ id: "c-user", area: "user_notes", op: "added", text: "Prefers short summaries\nwith proof." }]}
      />,
    );
    expect(screen.getByText("Noted about you")).toBeTruthy();
    expect(screen.getByText("Prefers short summaries with proof.")).toBeTruthy();
  });

  it("keeps a rule or person note visible as the headline when mixed with a project note in one row", () => {
    render(
      <CtoLearnedRow
        learnId="learn-mix"
        changes={[
          { id: "c-p", area: "project_notes", op: "changed", text: "Quiet project note" },
          { id: "c-r", area: "rules", op: "added", text: "Always ask before merging" },
        ]}
      />,
    );
    expect(screen.getByText("New rule")).toBeTruthy();
    expect(screen.getByText("Always ask before merging")).toBeTruthy();
    expect(screen.getByText("+1 more")).toBeTruthy();
  });
});
