/* @vitest-environment jsdom */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { LaneStart } from "../../../shared/laneStart";
import type { NewLaneDefaultsSnapshot, OpenProjectBinding } from "../../../shared/types";
import { DraftLaneStartPopover } from "./DraftLaneStartPopover";

const PIN = { key: "local:/repo", kind: "local" } as unknown as OpenProjectBinding;

const SNAPSHOT = {
  defaults: { start: { from: "default", on: "remote" }, templateId: null, branchPattern: "daex/{slug}" },
  scope: { kind: "account-repo" },
  defaultBranch: "main",
  primaryBranch: "main",
  branchPrefix: "daex/",
} as unknown as NewLaneDefaultsSnapshot;

const branch = (name: string) => ({ name, isRemote: false, isCurrent: false });

let ade: {
  lanes: { list: ReturnType<typeof vi.fn>; setNewLaneDefaults: ReturnType<typeof vi.fn> };
  git: { listBranches: ReturnType<typeof vi.fn>; getUserIdentity: ReturnType<typeof vi.fn> };
  prs: { listOpenForRepo: ReturnType<typeof vi.fn> };
};

beforeEach(() => {
  ade = {
    lanes: {
      list: vi.fn().mockResolvedValue([
        { id: "primary", name: "Primary", laneType: "primary", branchRef: "refs/heads/main" },
        { id: "feature", name: "feature-lane", laneType: "worktree", branchRef: "refs/heads/feature/x" },
      ]),
      setNewLaneDefaults: vi.fn(),
    },
    git: {
      listBranches: vi.fn().mockResolvedValue([branch("main"), branch("feature/x")]),
      getUserIdentity: vi.fn().mockResolvedValue({ name: "Dev" }),
    },
    prs: { listOpenForRepo: vi.fn().mockResolvedValue([]) },
  };
  (window as unknown as { ade: typeof ade }).ade = ade;
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { ade?: unknown }).ade;
});

function renderPopover(props: { start: LaneStart; remoteOnly?: boolean; onChange?: (start: LaneStart) => void }) {
  return render(
    <DraftLaneStartPopover
      pin={PIN}
      start={props.start}
      snapshot={SNAPSHOT}
      overridden={false}
      onChange={props.onChange ?? (() => {})}
      remoteOnly={props.remoteOnly}
      onMoreOptions={() => {}}
    />,
  );
}

describe("DraftLaneStartPopover", () => {
  it("reads branches only once opened, and a pick is for this draft only", async () => {
    const onChange = vi.fn();
    renderPopover({ start: { from: "default", on: "remote" }, onChange });
    expect(ade.lanes.list).not.toHaveBeenCalled();
    expect(ade.git.listBranches).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /New lane starts from origin\/main/ }));
    await waitFor(() => expect(ade.git.listBranches).toHaveBeenCalledWith({ laneId: "primary" }, PIN));

    const search = screen.getByRole("textbox", { name: "Search start from" });
    fireEvent.change(search, { target: { value: "feature" } });
    fireEvent.keyDown(search, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith({ from: "branch", branch: "feature/x", on: "remote" });
    expect(ade.lanes.setNewLaneDefaults).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Search start from" })).toBeNull());
  });

  it.each([
    { remoteOnly: false, localLocked: false, offersCopy: true },
    { remoteOnly: true, localLocked: true, offersCopy: false },
  ])("remoteOnly=$remoteOnly: Local locked=$localLocked, uncommitted copy offered=$offersCopy", async ({ remoteOnly, localLocked, offersCopy }) => {
    const onChange = vi.fn();
    renderPopover({ start: { from: "branch", branch: "feature/x", on: "local" }, remoteOnly, onChange });
    fireEvent.click(screen.getByRole("button", { name: /New lane starts from feature\/x/ }));
    await waitFor(() => expect(ade.lanes.list).toHaveBeenCalled());

    const local = screen.getByRole("radio", { name: "Local" }) as HTMLButtonElement;
    expect(local.disabled).toBe(localLocked);
    const copy = await waitFor(() => {
      const found = screen.queryByRole("checkbox");
      if (offersCopy && !found) throw new Error("copy checkbox not shown yet");
      return found;
    });
    expect(Boolean(copy)).toBe(offersCopy);
    if (copy) {
      fireEvent.click(copy);
      expect(onChange).toHaveBeenCalledWith({ from: "branch", branch: "feature/x", on: "uncommitted" });
    }
  });
});
