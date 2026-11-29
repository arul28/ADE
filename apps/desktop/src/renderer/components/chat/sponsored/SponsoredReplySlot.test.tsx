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

describe("SponsoredReplySlot: the card is asked for when the person's message is sent", () => {
  // The send's ask is Gravity's request; the reply's end asks under the same key (the server reads the held answer).
  it.each([
    ["a chat on screen asks at the send, then at the reply's end under the same key", true, true],
    ["a chat in a hidden pane asks for nothing", false, false],
  ])("%s", async (_name, paneVisible, asks) => {
    const sessionId = `chat-send-${String(paneVisible)}`;
    const timestamp = new Date().toISOString();
    const running = [
      ...events(sessionId),
      { sessionId, timestamp, event: { type: "user_message", text: "Now add a test", turnId: "t2" } },
    ] as unknown as AgentChatEventEnvelope[];
    const view = render(
      <SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={running} turnActive paneVisible={paneVisible} />,
    );
    if (!asks) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sponsoredAd).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(1));
    expect(sponsoredAd.mock.calls[0]![0]).toMatchObject({ chatId: sessionId, turnId: "t2", phase: "send" });
    const finished = [
      ...running,
      { sessionId, timestamp, event: { type: "text", text: "Added it.", turnId: "t2" } },
      { sessionId, timestamp, event: { type: "done", turnId: "t2", status: "completed" } },
    ] as unknown as AgentChatEventEnvelope[];
    view.rerender(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={finished} turnActive={false} paneVisible />);
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(2));
    const atEnd = sponsoredAd.mock.calls[1]![0] as Record<string, unknown>;
    expect(atEnd).toMatchObject({ chatId: sessionId, turnId: "t2" });
    expect(atEnd).not.toHaveProperty("phase");
  });
});

describe("SponsoredReplySlot: a cloud chat's reply asks for its ad (Pricing v3)", () => {
  // The request is the reply's proof for the price with ads, and where ads start on it delivers the notice.
  const ads = { available: true, discountPct: 20, windowMinutes: 60 };
  it.each([
    ["ads start on, notice due, price with ads", { on: true, startsOn: true, noticeSeen: false, noticeDue: true }, true],
    ["ads start on, notice due, past the first 24 hours", { on: false, startsOn: true, noticeSeen: false, noticeDue: true }, true],
    ["ads start on, notice delivered, no answer", { on: true, startsOn: true, noticeSeen: false, noticeDue: false }, true],
    ["an answer of yes", { on: true, startsOn: false, noticeSeen: true, noticeDue: false }, true],
    ["an ask-first place, not answered", { on: false, startsOn: false, noticeSeen: false, noticeDue: false }, false],
    ["an older server, ads start on, not answered", { on: false, startsOn: true, noticeSeen: false }, false],
  ])("%s", async (_name, adsState, asks) => {
    const sessionId = `chat-${_name}`;
    const pricedAccount = { ...account, freeModels: undefined, pricing: { creditScale: 10, ads: { ...ads, ...adsState } } } as unknown as CloudAccountState;
    const pricedListed = { ...listed, account: pricedAccount } as unknown as CloudMachinesResult;
    // The account read the slot refreshes from answers the same state.
    window.ade.cloud!.listMachines = async () => pricedListed;
    noteCloudAccountRead(pricedListed);
    render(
      <SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={events(sessionId)} turnActive={false} paneVisible />,
    );
    if (asks) {
      await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(1));
      expect(sponsoredAd.mock.calls[0]![0]).toMatchObject({ instanceId: "inst-1", chatId: sessionId, turnId: "t1" });
    } else {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sponsoredAd).not.toHaveBeenCalled();
    }
  });
});
