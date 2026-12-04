/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudLaneApprovalCardMetadata } from "../../../shared/cloudLaneApprovalCard";
import type { PendingInputRequest } from "../../../shared/types";
import { CloudLaneApprovalComposer, CloudLaneApprovalReceipt } from "./CloudLaneApprovalCard";

vi.mock("../../lib/openExternal", () => ({
  navigateToAppTarget: vi.fn(),
}));

afterEach(cleanup);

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
  specsLine: "Small computer (2 CPU, 4 GB). Uses no credits.",
  confirmLabel: "Start it",
  alwaysAllowOptions: [
    { value: "always_agent", label: "Always allow this chat" },
    { value: "always_project", label: "Always allow any agent in acme/widgets", hint: "On all machines" },
    { value: "always_all", label: "Always allow all agents in DAEX" },
  ],
  alwaysAllowNote: "Covers Linux lanes only (Macs still ask). Your daily limit and largest size still apply.",
};

const macCard: CloudLaneApprovalCardMetadata = {
  v: 1,
  os: "mac",
  question: "Start a lane on a DAEX Cloud Mac?",
  specsLine: "6 CPU, 8 GB, 20 GB drive. Uses 0.5 credits a minute while it runs.",
  detailLine: "Only its drive is kept.",
  confirmLabel: "Start the Mac",
  alwaysAllowOptions: [
    { value: "always_agent", label: "Always allow Ops Scout", hint: "On all machines" },
    { value: "always_project", label: "Always allow any agent in acme/widgets", hint: "On all machines" },
    { value: "always_all", label: "Always allow all agents in DAEX" },
  ],
  alwaysAllowNote: "Covers DAEX Cloud Macs only (Macs use more credits). Your daily limit still applies.",
};

describe("CloudLaneApprovalCard", () => {
  it("renders Linux card with one-time Start it primary and 3 secondary always-allow choices", () => {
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
    expect(screen.getByTestId("cloud-lane-approval-question").textContent).toBe("Start a lane on DAEX Cloud?");
    expect(screen.queryByTestId("cloud-lane-approval-mac-pill")).toBeNull();

    fireEvent.click(screen.getByTestId("cloud-lane-approval-confirm"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "yes" });

    fireEvent.click(screen.getByTestId("cloud-lane-approval-always_project"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "always_project" });

    fireEvent.click(screen.getByTestId("cloud-lane-approval-decline"));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("renders Mac card with credit badge and explicit Mac scope note", () => {
    const onAnswer = vi.fn();
    render(
      <CloudLaneApprovalComposer
        request={baseRequest}
        card={macCard}
        responding={false}
        error={null}
        onAnswer={onAnswer}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.getByTestId("cloud-lane-approval-mac-pill").textContent).toBe("Uses more credits");
    expect(screen.getByTestId("cloud-lane-approval-note").textContent).toContain("DAEX Cloud Macs only");
    fireEvent.click(screen.getByTestId("cloud-lane-approval-always_all"));
    expect(onAnswer).toHaveBeenCalledWith({ decision: "always_all" });
  });

  it("shows limit notice and omits always-allow options when blocked by a limit", () => {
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
    expect(screen.queryByTestId("cloud-lane-approval-always-section")).toBeNull();
  });

  it("renders transcript receipts for once, always-allow, and declined answers", () => {
    const { rerender } = render(<CloudLaneApprovalReceipt card={linuxCard} resolution="accepted" answers={{ decision: "yes" }} />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("started once");

    rerender(<CloudLaneApprovalReceipt card={macCard} resolution="accepted" answers={{ decision: "always_project" }} />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("any agent in acme/widgets");

    rerender(<CloudLaneApprovalReceipt card={linuxCard} resolution="declined" />);
    expect(screen.getByTestId("cloud-lane-approval-receipt").textContent).toContain("not now");
  });
});
