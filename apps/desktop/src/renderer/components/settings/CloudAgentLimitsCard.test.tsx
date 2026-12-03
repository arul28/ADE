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
});
