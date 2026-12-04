/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudAgentLimits } from "../../../shared/adeCloud";
import { CloudAgentLimitsCard } from "./CloudAgentLimitsCard";

/**
 * "May they start a Mac?": what an unattended agent may spend on a DAEX Cloud
 * Mac. Off by default; the person's Yes is what the save sends.
 */
const BALANCED: CloudAgentLimits = { unattendedSpend: true, machinesPerDay: 3, maxShape: "4x16", extraDiskMonthCents: null, allowMacStart: false };

const getAgentLimits = vi.fn<[], Promise<CloudAgentLimits | null>>();
const setAgentLimits = vi.fn<[Partial<CloudAgentLimits>], Promise<CloudAgentLimits | null>>();

beforeEach(() => {
  getAgentLimits.mockReset().mockResolvedValue(BALANCED);
  setAgentLimits.mockReset().mockImplementation(async (limits) => ({ ...BALANCED, ...limits }));
  (window as unknown as { ade: unknown }).ade = { cloud: { getAgentLimits, setAgentLimits, onStatusChanged: () => () => {} } };
});

afterEach(cleanup);

describe("CloudAgentLimitsCard", () => {
  it("May they start a Mac? starts at No, and Yes saves allowMacStart with the other limits", async () => {
    render(<CloudAgentLimitsCard />);
    const choice = await screen.findByRole("radiogroup", { name: "When nobody is watching, may agents start a Mac?" });
    expect(within(choice).getByRole("radio", { name: "No, always ask me" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(within(choice).getByRole("radio", { name: "Yes" }));

    await waitFor(() => expect(setAgentLimits).toHaveBeenCalledWith({ ...BALANCED, allowMacStart: true }));
    await waitFor(() => expect(within(choice).getByRole("radio", { name: "Yes" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("shows saved always-allow rules and removes one or all of them", async () => {
    const rules = [
      { id: "project:linux:github.com/acme/widgets", scope: "project" as const, os: "linux" as const, target: "github.com/acme/widgets", label: "acme/widgets", createdAt: 10 },
      { id: "all:mac", scope: "all" as const, os: "mac" as const, target: null, label: null, createdAt: 20 },
      { id: "chat:iphone:chat-1", scope: "chat" as const, os: "iphone" as const, target: "chat-1", label: "iOS checkout", createdAt: 30 },
    ];
    getAgentLimits.mockResolvedValue({ ...BALANCED, unattendedSpend: false, alwaysAllow: rules });
    setAgentLimits.mockImplementation(async (limits) => ({ ...BALANCED, unattendedSpend: false, alwaysAllow: rules, ...limits }));

    render(<CloudAgentLimitsCard />);
    expect(await screen.findByText("Any agent in acme/widgets")).toBeTruthy();
    expect(screen.getByText("All agents in DAEX")).toBeTruthy();
    expect(screen.getByText("iOS checkout")).toBeTruthy();
    expect(screen.getByText("Cloud iPhone")).toBeTruthy();
    // Daily limit and largest size remain visible when always-allow rules exist even with unattendedSpend off.
    expect(screen.getByText("New computers a day")).toBeTruthy();

    fireEvent.click(screen.getByTestId("cloud-always-allow-remove-project:linux:github.com/acme/widgets"));
    await waitFor(() => expect(setAgentLimits).toHaveBeenCalledWith(expect.objectContaining({ alwaysAllow: [rules[1], rules[2]] })));
    await waitFor(() => expect(screen.queryByText("Any agent in acme/widgets")).toBeNull());

    fireEvent.click(screen.getByTestId("cloud-always-allow-clear"));
    await waitFor(() => expect(setAgentLimits).toHaveBeenCalledWith(expect.objectContaining({ alwaysAllow: [] })));
    await waitFor(() => expect(screen.getByTestId("cloud-always-allow-empty")).toBeTruthy());
  });
});
