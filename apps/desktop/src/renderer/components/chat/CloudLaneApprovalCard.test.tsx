/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudLaneApprovalCardMetadata } from "../../../shared/cloudLaneApprovalCard";
import type { PendingInputRequest } from "../../../shared/types";
import { navigateToAppTarget } from "../../lib/openExternal";
import { CloudLaneApprovalComposer, CloudLaneApprovalReceipt } from "./CloudLaneApprovalCard";

vi.mock("../../lib/openExternal", () => ({
  navigateToAppTarget: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const baseRequest: PendingInputRequest = {
  requestId: "req-1",
  itemId: "item-1",
  source: "claude",
  kind: "structured_question",
  title: "Start a lane on DAEX Cloud",
  description: "Start a lane on DAEX Cloud?",
  questions: [],
  allowsFreeform: false,
  blocking: true,
  canProceedWithoutAnswer: false,
};

const linuxCard: CloudLaneApprovalCardMetadata = {
  v: 1,
  os: "linux",
  question: "Start a lane on DAEX Cloud?",
  specsLine: "Medium (4 CPU, 8 GB) · 10 credits an hour (8 with ads)",
  confirmLabel: "Start it",
  alwaysAllowOptions: [
    { value: "always_agent", label: "Always allow this chat" },
    { value: "always_project", label: "Always allow any agent in acme/widgets", hint: "On all machines" },
    { value: "always_all", label: "Always allow all agents in DAEX" },
  ],
  alwaysAllowNote: "Covers Linux lanes only (Macs and iPhone still ask). Limits still apply.",
};

const macCard: CloudLaneApprovalCardMetadata = {
  v: 1,
  os: "mac",
  question: "Start a lane on a DAEX Cloud Mac?",
  specsLine: "6 CPU, 8 GB, 20 GB drive · 5 credits a minute (4 with ads)",
  confirmLabel: "Start the Mac",
  alwaysAllowOptions: [
    { value: "always_agent", label: "Always allow Ops Scout", hint: "On all machines" },
    { value: "always_project", label: "Always allow any agent in acme/widgets", hint: "On all machines" },
    { value: "always_all", label: "Always allow all agents in DAEX" },
  ],
  alwaysAllowNote: "Covers DAEX Cloud Macs only (5 credits/min, 4 with ads). Daily limit still applies.",
};

const iphoneCard: CloudLaneApprovalCardMetadata = {
  v: 1,
  os: "iphone",
  question: "Start the DAEX Cloud iPhone?",
  specsLine: "iPhone 17 Pro · 5 credits a minute (4 with ads)",
  confirmLabel: "Start the iPhone",
  alwaysAllowOptions: [
    { value: "always_agent", label: "Always allow this chat" },
    { value: "always_project", label: "Always allow any agent in acme/widgets", hint: "On all machines" },
    { value: "always_all", label: "Always allow all agents in DAEX" },
  ],
  alwaysAllowNote: "Covers the DAEX Cloud iPhone only (5 credits/min, 4 with ads). Daily limit still applies.",
};

describe("CloudLaneApprovalCard", () => {
  it("renders compact Linux card with split Start it button, hidden always-allow menu, and exact settings link", () => {
    const onAnswer = vi.fn();
    const onDecline = vi.fn();
    render(
      <CloudLaneApprovalComposer
        request={baseRequest}
        card={linuxCard}
        responding={false}
        error={null}
        onAnswer={onAnswer}
        onDecline={onDecline}
      />,
    );

    expect(screen.getByText("Start a lane on DAEX Cloud?")).toBeTruthy();
    // Compact closed state: menu is not rendered until toggled.
    expect(screen.queryByTestId("cloud-lane-approval-always-menu")).toBeNull();

    fireEvent.click(screen.getByTestId("cloud-lane-approval-confirm"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "yes" });

    // Open the split-button menu: it portals to document.body (outside the card) so composer overflow cannot clip it,
    // and moves focus to the first choice with ArrowDown/ArrowUp + Escape returning focus to the trigger.
    fireEvent.click(screen.getByTestId("cloud-lane-approval-more"));
    const menu = screen.getByTestId("cloud-lane-approval-always-menu");
    expect(menu).toBeTruthy();
    expect(screen.getByTestId("cloud-lane-approval-card").contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("cloud-lane-approval-always_agent"));

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("cloud-lane-approval-always_project"));
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("cloud-lane-approval-always_agent"));

    // Escape closes the open menu without declining the card and returns focus to the trigger.
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByTestId("cloud-lane-approval-always-menu")).toBeNull();
    expect(onDecline).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByTestId("cloud-lane-approval-more"));

    // Re-open and choose project always-allow.
    fireEvent.click(screen.getByTestId("cloud-lane-approval-more"));
    fireEvent.click(screen.getByTestId("cloud-lane-approval-always_project"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "always_project" });
    expect(screen.queryByTestId("cloud-lane-approval-always-menu")).toBeNull();

    // Link opens Settings › DAEX Cloud › What agents may do directly.
    fireEvent.click(screen.getByTestId("cloud-lane-approval-settings-link"));
    expect(navigateToAppTarget).toHaveBeenCalledWith({
      kind: "settings",
      entryId: "integrations.ade-cloud-agent-limits",
    });

    fireEvent.click(screen.getByTestId("cloud-lane-approval-decline"));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("renders Mac and Cloud iPhone cards with 5 credits/min rates and distinct always-allow menus", () => {
    const onAnswer = vi.fn();
    const { rerender } = render(
      <CloudLaneApprovalComposer
        request={baseRequest}
        card={macCard}
        responding={false}
        error={null}
        onAnswer={onAnswer}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.getByText(/5 credits a minute/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("cloud-lane-approval-more"));
    expect(screen.getByText(/DAEX Cloud Macs only/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("cloud-lane-approval-always_all"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "always_all" });

    rerender(
      <CloudLaneApprovalComposer
        request={baseRequest}
        card={iphoneCard}
        responding={false}
        error={null}
        onAnswer={onAnswer}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.getByText("Start the DAEX Cloud iPhone?")).toBeTruthy();
    expect(screen.getByTestId("cloud-lane-approval-confirm").textContent).toContain("Start the iPhone");
    fireEvent.click(screen.getByTestId("cloud-lane-approval-more"));
    expect(screen.getByText(/DAEX Cloud iPhone only/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("cloud-lane-approval-always_agent"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "always_agent" });
  });

  it("shows limit notice and omits split menu trigger when blocked by a limit", () => {
    render(
      <CloudLaneApprovalComposer
        request={baseRequest}
        card={{
          ...linuxCard,
          limitNotice: "Your agents reached today's limit of 3 new computers a day.",
          alwaysAllowOptions: [],
        }}
        responding={false}
        error={null}
        onAnswer={vi.fn()}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.getByTestId("cloud-lane-approval-limit-notice").textContent).toContain("today's limit of 3");
    expect(screen.queryByTestId("cloud-lane-approval-more")).toBeNull();
  });

  it("renders transcript receipts for Linux, Mac, and Cloud iPhone answers", () => {
    const { rerender } = render(<CloudLaneApprovalReceipt card={linuxCard} resolution="accepted" answers={{ decision: "yes" }} />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("started once");

    rerender(<CloudLaneApprovalReceipt card={macCard} resolution="accepted" answers={{ decision: "always_project" }} />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("any agent in acme/widgets");

    rerender(<CloudLaneApprovalReceipt card={iphoneCard} resolution="accepted" answers={{ decision: "always_agent" }} />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("DAEX Cloud iPhone");

    rerender(<CloudLaneApprovalReceipt card={linuxCard} resolution="declined" />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("not now");
  });
});
