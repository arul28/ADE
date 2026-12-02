/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatLaunchSnapshot, ChatLaunchStage, OpenProjectBinding } from "../../../shared/types";
import {
  applyChatLaunchSnapshot,
  buildOptimisticChatLaunchSnapshot,
  getChatLaunchOriginClientId,
  resetChatLaunchStoreForTests,
  watchChatLaunch,
} from "../../state/chatLaunchStore";
import { CHAT_LAUNCH_SLIDE_OUT_AUTO_DISMISS_MS, ChatLaunchesSlideOut, currentSlideOutLaunchesForTests } from "./ChatLaunchesSlideOut";

const navigateMock = vi.fn();
vi.mock("react-router-dom", () => ({ useNavigate: () => navigateMock }));

const BINDING: OpenProjectBinding = { kind: "local", key: "local:/p", rootPath: "/p", displayName: "p" };

function stage(id: ChatLaunchStage["id"], status: ChatLaunchStage["status"]): ChatLaunchStage {
  return { id, status, startedAt: null, endedAt: null, percent: null, detail: null, error: null };
}

function launch(
  launchId: string,
  kind: ChatLaunchSnapshot["kind"],
  mode: ChatLaunchSnapshot["mode"],
  overrides: Partial<ChatLaunchSnapshot> = {},
): ChatLaunchSnapshot {
  return {
    ...buildOptimisticChatLaunchSnapshot({
      launch: {
        kind,
        mode,
        launchId,
        laneId: `lane-${launchId}`,
        laneName: `Lane ${launchId}`,
        prompt: `Prompt ${launchId}`,
        originClientId: getChatLaunchOriginClientId(),
      },
      includeFetch: true,
    }),
    sequence: 1,
    ...overrides,
  };
}

beforeEach(() => {
  (window as unknown as { ade: unknown }).ade = { chatLaunch: {} };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetChatLaunchStoreForTests();
  navigateMock.mockReset();
  delete (window as unknown as { ade?: unknown }).ade;
});

describe("ChatLaunchesSlideOut", () => {
  it("shows every launch of this window whose setup no pane on screen shows, whatever its mode", () => {
    applyChatLaunchSnapshot(BINDING, launch("fg-chat", "chat", "foreground"));
    applyChatLaunchSnapshot(BINDING, launch("fg-chat-watched", "chat", "foreground"));
    // A cloud computer's foreground chat reaches this window as "background".
    applyChatLaunchSnapshot(BINDING, launch("cloud-chat-watched", "chat", "background"));
    applyChatLaunchSnapshot(BINDING, launch("bg-chat", "chat", "background"));
    applyChatLaunchSnapshot(BINDING, launch("fg-cli", "cli", "foreground"));
    applyChatLaunchSnapshot(BINDING, launch("bg-cli", "cli", "background"));
    applyChatLaunchSnapshot(BINDING, launch("elsewhere", "chat", "background", { originClientId: "phone" }));
    applyChatLaunchSnapshot(BINDING, launch("gone", "cli", "background", { phase: "cancelled" }));
    const releaseFg = watchChatLaunch("fg-chat-watched");
    const releaseCloud = watchChatLaunch("cloud-chat-watched");
    // Two panes on one launch (a grid): it stays watched until both leave.
    const releaseCloudAgain = watchChatLaunch("cloud-chat-watched");

    expect(currentSlideOutLaunchesForTests().map((entry) => entry.launchId).sort()).toEqual(["bg-chat", "bg-cli", "fg-chat", "fg-cli"]);
    render(<ChatLaunchesSlideOut />);
    expect(screen.getAllByTestId("chat-launch-row")).toHaveLength(4);
    expect(screen.getByTestId("chat-launches-headline").textContent).toBe("Setting up 4 lanes…");

    // The person moved to another chat: those launches' setups show here again.
    act(() => {
      releaseFg();
      releaseFg();
      releaseCloud();
    });
    expect(currentSlideOutLaunchesForTests().map((entry) => entry.launchId)).not.toContain("cloud-chat-watched");
    act(() => releaseCloudAgain());
    expect(currentSlideOutLaunchesForTests().map((entry) => entry.launchId).sort())
      .toEqual(["bg-chat", "bg-cli", "cloud-chat-watched", "fg-chat", "fg-chat-watched", "fg-cli"]);
  });

  it("renders nothing when there is nothing of ours to show", () => {
    applyChatLaunchSnapshot(BINDING, launch("fg-chat", "chat", "foreground"));
    watchChatLaunch("fg-chat");
    const { container } = render(<ChatLaunchesSlideOut />);
    expect(container.firstChild).toBeNull();
  });

  it("leaves on its own once everything it shows has started", () => {
    vi.useFakeTimers();
    applyChatLaunchSnapshot(BINDING, launch("bg-chat", "chat", "background"));
    render(<ChatLaunchesSlideOut />);
    act(() => {
      applyChatLaunchSnapshot(BINDING, launch("bg-chat", "chat", "background", {
        sequence: 5,
        phase: "completed",
        agentStarted: true,
        stages: [stage("fetch", "done"), stage("checkout", "done"), stage("agent", "done")],
      }));
    });
    expect(screen.getByTestId("chat-launches-headline").textContent).toBe("1 ready");
    act(() => {
      vi.advanceTimersByTime(CHAT_LAUNCH_SLIDE_OUT_AUTO_DISMISS_MS + 10);
    });
    expect(screen.queryByTestId("chat-launches-slide-out")).toBeNull();
  });

  it("keeps a failed launch until it is dismissed with X, and brings back one that fails after it left on its own", () => {
    vi.useFakeTimers();
    applyChatLaunchSnapshot(BINDING, launch("ok", "cli", "background", { phase: "running", agentStarted: true }));
    applyChatLaunchSnapshot(BINDING, launch("bad", "chat", "background", {
      phase: "failed",
      error: "fetch failed",
      stages: [stage("fetch", "failed"), stage("checkout", "pending"), stage("agent", "pending")],
    }));
    render(<ChatLaunchesSlideOut />);
    expect(screen.getByTestId("chat-launches-headline").textContent).toBe("1 ready · 1 failed");
    act(() => {
      vi.advanceTimersByTime(CHAT_LAUNCH_SLIDE_OUT_AUTO_DISMISS_MS + 10);
    });
    const rows = screen.getAllByTestId("chat-launch-row");
    expect(rows.map((row) => row.getAttribute("data-launch-id"))).toEqual(["bad"]);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss launches" }));
    expect(screen.queryByTestId("chat-launches-slide-out")).toBeNull();
    // "ok" left on its own once its agent started; its host then restarted
    // before setup ended. It comes back for its Retry; "bad", closed by the
    // person, stays closed.
    act(() => {
      applyChatLaunchSnapshot(BINDING, launch("ok", "cli", "background", { sequence: 9, phase: "failed", agentStarted: true, error: "host restarted" }));
      applyChatLaunchSnapshot(BINDING, launch("bad", "chat", "background", { sequence: 9, phase: "failed", error: "fetch failed again" }));
    });
    expect(screen.getAllByTestId("chat-launch-row").map((row) => row.getAttribute("data-launch-id"))).toEqual(["ok"]);
  });

  it("cancels a CLI launch still fetching when the slide-out is dismissed, and leaves one past fetch alone", () => {
    const cancel = vi.fn(async (args: { launchId: string }) => launch(args.launchId, "cli", "background", { phase: "cancelled" }));
    (window as unknown as { ade: { chatLaunch: { cancel: typeof cancel } } }).ade.chatLaunch.cancel = cancel;
    applyChatLaunchSnapshot(BINDING, launch("fetching", "cli", "background", {
      phase: "running",
      laneCreated: false,
      sessionId: null,
      stages: [stage("fetch", "running"), stage("checkout", "pending"), stage("agent", "pending")],
    }));
    applyChatLaunchSnapshot(BINDING, launch("checking-out", "cli", "background", {
      phase: "running",
      laneCreated: true,
      sessionId: null,
      stages: [stage("fetch", "done"), stage("checkout", "running"), stage("agent", "pending")],
    }));
    render(<ChatLaunchesSlideOut />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss launches" }));
    expect(cancel.mock.calls.map((call) => call[0])).toEqual([{ launchId: "fetching" }]);
    expect(screen.queryByTestId("chat-launches-slide-out")).toBeNull();
  });

  it("opens a CLI launch's session once it exists", () => {
    applyChatLaunchSnapshot(BINDING, launch("cli", "cli", "background", {
      phase: "failed",
      sessionId: "pty-session-1",
      stages: [stage("checkout", "done"), stage("agent", "failed")],
    }));
    render(<ChatLaunchesSlideOut />);
    fireEvent.click(screen.getByTestId("lane-setup-open"));
    expect(navigateMock).toHaveBeenCalledWith("/work?laneId=lane-cli&sessionId=pty-session-1");
  });
});
