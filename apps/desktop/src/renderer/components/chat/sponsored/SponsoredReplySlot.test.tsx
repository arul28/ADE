/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { AgentChatEventEnvelope } from "../../../../shared/types";
import type { CloudAccountState, CloudMachinesResult } from "../../../../shared/adeCloud";
import { noteCloudAccountRead } from "../../../state/cloudAccountStore";
import { SponsoredReplySlot } from "./SponsoredReplySlot";

const originalAde = globalThis.window.ade;
const originalObserver = globalThis.IntersectionObserver;

// An account that said yes to DAEX Free Models (Pricing v3, ads on).
const account = {
  plan: "pro",
  freeModels: { consent: "granted", format: "below_reply", test: true },
  sponsored: { ads: true, consent: "granted", test: true, format: "below_reply" },
  pricing: { creditScale: 10, ads: { available: true, on: true, noticeSeen: true, startsOn: true, discountPct: 20, windowMinutes: 60 } },
} as unknown as CloudAccountState;
const listed = { state: "ok", account, machines: [] } as unknown as CloudMachinesResult;

const events = (sessionId: string): AgentChatEventEnvelope[] => {
  const timestamp = new Date().toISOString();
  return [
    { type: "user_message", text: "Fix the login bug" },
    { type: "text", text: "Fixed it.", turnId: "t1" },
    { type: "done", turnId: "t1", status: "completed" },
  ].map((event) => ({ sessionId, timestamp, event })) as unknown as AgentChatEventEnvelope[];
};

let sponsoredAd: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sponsoredAd = vi.fn(async () => ({ ad: null, reason: "no_fill" }));
  // The place under the reply is on screen at once.
  globalThis.IntersectionObserver = class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ isIntersecting: true, intersectionRatio: 1, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  globalThis.window.ade = {
    cloudAccess: { read: async () => ({ enabled: true }), onChanged: () => () => undefined },
    cloud: {
      listMachines: async () => listed,
      onStatusChanged: () => () => undefined,
      sponsoredAd,
      sponsoredSeen: async () => ({}),
      freeModelsSeen: async () => ({}),
    },
  } as unknown as typeof window.ade;
  noteCloudAccountRead(listed);
});

afterEach(() => {
  cleanup();
  globalThis.window.ade = originalAde;
  globalThis.IntersectionObserver = originalObserver;
});

describe("SponsoredReplySlot: a DAEX Free Models chat's ad request", () => {
  // Pricing v3: the request is the proof that gives the chat's computer (and the iPhone it holds) the ad price.
  it.each([
    ["on a DAEX Cloud computer, holding the cloud iPhone", "chat-cloud", "inst-1", "phone-1", { instanceId: "inst-1", phoneId: "phone-1" }],
    ["on the person's own computer", "chat-own", null, null, { instanceId: null }],
  ])("%s names the chat's computer and phone", async (_name, sessionId, instanceId, phoneId, expected) => {
    render(
      <SponsoredReplySlot
        instanceId={instanceId}
        sessionId={sessionId}
        events={events(sessionId)}
        turnActive={false}
        paneVisible
        freeModelChat
        phoneId={phoneId}
      />,
    );
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(1));
    const input = sponsoredAd.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({ chatId: sessionId, turnId: "t1", ...expected });
    if (!phoneId) expect(input).not.toHaveProperty("phoneId");
  });
});
