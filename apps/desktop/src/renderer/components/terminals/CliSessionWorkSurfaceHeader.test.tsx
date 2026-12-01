/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { LaneSummary, TerminalSessionSummary } from "../../../shared/types";
import { CliSessionWorkSurfaceHeader } from "./CliSessionWorkSurfaceHeader";

vi.mock("../chat/ChatGitToolbar", () => ({
  ChatGitToolbar: ({ laneId }: { laneId: string }) => (
    <div data-testid="chat-git-toolbar" data-lane-id={laneId} />
  ),
}));

vi.mock("./LaneChip", () => ({
  LaneChip: ({ laneName, onClick }: { laneName: string; onClick?: () => void }) => (
    <button data-testid="lane-chip" onClick={onClick}>
      {laneName}
    </button>
  ),
  SessionLaneHeaderLabel: () => null,
}));

afterEach(() => cleanup());

function makeSession(overrides: Partial<TerminalSessionSummary> = {}): TerminalSessionSummary {
  return {
    id: "session-1",
    laneId: "lane-1",
    laneName: "fix-login",
    label: "Investigation",
    toolType: "claude",
    status: "running",
    runtimeState: "running",
    summary: null,
    lastOutputPreview: null,
    pendingInputItemId: null,
    chatIdleSinceAt: null,
    endedAt: null,
    exitCode: null,
    ptyId: "pty-1",
    workflowName: null,
    description: null,
    ...overrides,
  } as TerminalSessionSummary;
}

const lanes: LaneSummary[] = [
  { id: "lane-1", name: "fix-login", isDefault: false } as unknown as LaneSummary,
];

function renderHeader(overrides: Partial<TerminalSessionSummary> = {}, callbacks: {
  onInfoClick?: () => void;
  onContextMenu?: () => void;
} = {}) {
  const session = makeSession(overrides);
  return render(
    <MemoryRouter>
      <CliSessionWorkSurfaceHeader
        session={session}
        lanes={lanes}
        onInfoClick={callbacks.onInfoClick}
        onContextMenu={callbacks.onContextMenu}
      />
    </MemoryRouter>,
  );
}

describe("CliSessionWorkSurfaceHeader", () => {
  it("renders Claude login prompt when the Claude CLI session preview reports auth failure", () => {
    renderHeader({
      status: "failed",
      runtimeState: "exited",
      ptyId: null,
      lastOutputPreview: "Please run /login · API Error: 401 Invalid authentication credentials",
    });

    expect(screen.getByRole("button", { name: "Login to Claude" })).toBeTruthy();
  });

  it("fires onInfoClick when the Info button is pressed", () => {
    const onInfoClick = vi.fn();
    renderHeader({}, { onInfoClick });
    fireEvent.click(screen.getByLabelText("Session info"));
    expect(onInfoClick).toHaveBeenCalledTimes(1);
  });

  it("fires onContextMenu when the kebab is pressed", () => {
    const onContextMenu = vi.fn();
    renderHeader({}, { onContextMenu });
    fireEvent.click(screen.getByLabelText("Session actions"));
    expect(onContextMenu).toHaveBeenCalledTimes(1);
  });
});
