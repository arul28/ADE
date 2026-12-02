/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ChatGoal } from "../../../shared/chatGoals";
import type { GoalControls } from "../../../shared/providerCapabilities";
import { GoalCard } from "./GoalCard";

afterEach(cleanup);

const goal = (overrides: Partial<ChatGoal> = {}): ChatGoal => ({
  objective: "all tests pass",
  status: "active",
  updatedAt: 1_700_000_400_000,
  statusReported: true,
  ...overrides,
});

const betweenTurns: GoalControls = {
  edit: true,
  pauseResume: false,
  clear: true,
  markOutcome: false,
  betweenTurns: true,
  status: "reported",
};

describe("GoalCard", () => {
  it("saves an edit normalized to one line, and Escape discards it", () => {
    const onEdit = vi.fn();
    render(<GoalCard goal={goal()} controls={betweenTurns} providerLabel="Claude" onEdit={onEdit} onClear={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit goal" }));
    const editor = screen.getByRole("textbox", { name: "Edit goal" });
    fireEvent.change(editor, { target: { value: "  all tests\npass and PR merged " } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith("all tests pass and PR merged");

    fireEvent.click(screen.getByRole("button", { name: "Edit goal" }));
    const second = screen.getByRole("textbox", { name: "Edit goal" });
    fireEvent.change(second, { target: { value: "something else" } });
    fireEvent.keyDown(second, { key: "Escape" });
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox", { name: "Edit goal" })).toBeNull();
  });

  it("clears on request, and holds the controls while a turn is running", () => {
    const onClear = vi.fn();
    const { rerender } = render(
      <GoalCard goal={goal()} controls={betweenTurns} providerLabel="Claude" onEdit={vi.fn()} onClear={onClear} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear goal" }));
    expect(onClear).toHaveBeenCalledTimes(1);

    rerender(<GoalCard goal={goal()} controls={betweenTurns} providerLabel="Claude" onEdit={vi.fn()} onClear={onClear} locked />);
    const edit = screen.getByRole("button", { name: "Edit goal" }) as HTMLButtonElement;
    const clear = screen.getByRole("button", { name: "Clear goal" }) as HTMLButtonElement;
    expect(edit.disabled).toBe(true);
    expect(clear.disabled).toBe(true);
    fireEvent.click(clear);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("renders nothing for a blank goal, and no setter without a profile row", () => {
    const { container, rerender } = render(
      <GoalCard goal={goal({ objective: "   " })} controls={null} providerLabel="Claude" onSet={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();

    const onSet = vi.fn();
    rerender(<GoalCard goal={null} controls={betweenTurns} providerLabel="Claude" onSet={onSet} />);
    fireEvent.click(screen.getByRole("button", { name: "Set a goal" }));
    const editor = screen.getByRole("textbox", { name: "New goal" });
    fireEvent.change(editor, { target: { value: "ship it" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSet).toHaveBeenCalledWith("ship it");
  });
});
