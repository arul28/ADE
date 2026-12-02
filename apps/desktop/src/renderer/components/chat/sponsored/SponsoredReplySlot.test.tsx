/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { AgentChatEventEnvelope } from "../../../../shared/types";
import type { CloudAccountState, CloudMachinesResult } from "../../../../shared/adeCloud";
import { noteCloudAccountRead } from "../../../state/cloudAccountStore";
import { notePersonActive } from "../../../state/sponsoredPresence";
import { SponsoredReplySlot, type SponsoredReplySlotProps } from "./SponsoredReplySlot";
import { SponsoredDockOutlet, SponsoredOutletsContext, useNewSponsoredOutlets } from "./sponsoredOutlets";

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

describe("SponsoredReplySlot: the card is asked for when the turn's message is sent", () => {
  const AD = {
    id: "ad-1", brand: "Neon", title: "Serverless Postgres", text: "Branch your database.", cta: "Try Neon",
    clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1", favicon: null, test: true,
  };
  // A turn running with its first message and one sent during it (a steer), then the same turn finished.
  const turn = (sessionId: string) => {
    const timestamp = new Date().toISOString();
    const running = [
      ...events(sessionId),
      { sessionId, timestamp, event: { type: "user_message", text: "Now add a test", turnId: "t2" } },
      { sessionId, timestamp, event: { type: "text", text: "On it.", turnId: "t2" } },
      { sessionId, timestamp, event: { type: "user_message", text: "and a queue", steerId: "steer-1", deliveryState: "delivered" } },
    ] as unknown as AgentChatEventEnvelope[];
    const finished = [
      ...running,
      { sessionId, timestamp, event: { type: "text", text: "Added both.", turnId: "t2" } },
      { sessionId, timestamp, event: { type: "done", turnId: "t2", status: "completed" } },
    ] as unknown as AgentChatEventEnvelope[];
    return { running, finished };
  };
  const settle = () => act(async () => { await Promise.resolve(); });

  // One request per turn: the steer shares the turn's ask, and the reply's end asks under the turn's id, as an older app does.
  it("a chat on screen asks once at the send, under the turn's id, then at the reply's end under the same id", async () => {
    const sessionId = "chat-send-on";
    const { running, finished } = turn(sessionId);
    const view = render(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={running} turnActive paneVisible />);
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(1));
    expect(sponsoredAd.mock.calls[0]![0]).toMatchObject({ chatId: sessionId, turnId: "t2", phase: "send" });
    // More of the turn streams in: no second ask.
    view.rerender(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={[...running]} turnActive paneVisible />);
    await settle();
    expect(sponsoredAd).toHaveBeenCalledTimes(1);
    view.rerender(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={finished} turnActive={false} paneVisible />);
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(2));
    const atEnd = sponsoredAd.mock.calls[1]![0] as Record<string, unknown>;
    expect(atEnd).toMatchObject({ chatId: sessionId, turnId: "t2" });
    expect(atEnd).not.toHaveProperty("phase");
  });

  // The send's ask is the turn's own card request (it backs the chat's computer, and opens the turn for timed
  // cards): a chat scrolled up through the whole turn still makes it. Its card draws only once its place is seen.
  it("a chat scrolled away from its end asks at the send; the reply's end asks only once its place scrolls into view", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const observers = new Set<{ callback: IntersectionObserverCallback; targets: Element[] }>();
      globalThis.IntersectionObserver = class {
        private readonly entry: { callback: IntersectionObserverCallback; targets: Element[] };
        constructor(callback: IntersectionObserverCallback) {
          this.entry = { callback, targets: [] };
          observers.add(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.push(target);
          this.entry.callback([{ isIntersecting: false, intersectionRatio: 0, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
        unobserve() {}
        disconnect() { observers.delete(this.entry); }
      } as unknown as typeof IntersectionObserver;
      const scrollIn = () => act(async () => {
        for (const { callback, targets } of [...observers]) {
          callback(targets.map((target) => ({ isIntersecting: true, intersectionRatio: 1, target } as IntersectionObserverEntry)), {} as IntersectionObserver);
        }
        await vi.advanceTimersByTimeAsync(0);
      });
      const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const phases = () => sponsoredAd.mock.calls.map(([input]) => (input as { phase?: string }).phase ?? "end");
      sponsoredAd.mockImplementation(async (input: { phase?: string }) => (input.phase === "send" ? { ad: AD } : { ad: null, reason: "no_fill" }));
      const sessionId = "chat-send-scrolled";
      const { running, finished } = turn(sessionId);
      const view = render(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={running} turnActive paneVisible />);
      await advance();
      expect(phases()).toEqual(["send"]);
      view.rerender(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={finished} turnActive={false} paneVisible />);
      await advance();
      expect(phases()).toEqual(["send"]);
      await scrollIn();
      expect(phases()).toEqual(["send", "end"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a chat in a hidden pane asks for nothing", async () => {
    const sessionId = "chat-send-hidden";
    render(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={turn(sessionId).running} turnActive paneVisible={false} />);
    await settle();
    expect(sponsoredAd).not.toHaveBeenCalled();
  });

  // Only the reply's end's answer draws: the server checks every rule again there.
  it("a card the send's ask filled draws nothing, and sends no view link, when the reply's end is refused", async () => {
    const sessionId = "chat-send-refused";
    const viewed = vi.fn(async () => true);
    window.ade.cloud!.sponsoredViewed = viewed;
    sponsoredAd.mockImplementation(async (input: { phase?: string }) => (input.phase === "send" ? { ad: AD } : { ad: null, reason: "consent" }));
    const { running, finished } = turn(sessionId);
    const view = render(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={running} turnActive paneVisible />);
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(1));
    await settle();
    view.rerender(<SponsoredReplySlot instanceId="inst-1" sessionId={sessionId} events={finished} turnActive={false} paneVisible />);
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(2));
    await settle();
    expect(view.queryByLabelText("Sponsored: Neon")).toBeNull();
    expect(viewed).not.toHaveBeenCalled();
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

describe("SponsoredReplySlot: under timed cards a reply's ask is as before them", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The reply's ask is its ad price proof: timed cards change nothing of it. Nobody at the window, it still asks at once.
  it("asks at once with no input in this window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 10, 29, 12, 0, 0));
    const timedAccount = { ...account, sponsoredCards: { activeMinutes: 5, timed: { everyMinutes: 15 } } } as unknown as CloudAccountState;
    const timedListed = { ...listed, account: timedAccount } as unknown as CloudMachinesResult;
    window.ade.cloud!.listMachines = async () => timedListed;
    noteCloudAccountRead(timedListed);
    render(<SponsoredReplySlot instanceId="inst-1" sessionId="chat-quiet-1" events={events("chat-quiet-1")} turnActive={false} paneVisible freeModelChat />);
    await waitFor(() => expect(sponsoredAd).toHaveBeenCalledTimes(1));
    expect(sponsoredAd.mock.calls[0]![0]).toMatchObject({ chatId: "chat-quiet-1", turnId: "t1" });
  });
});

describe("SponsoredReplySlot: a running turn's timed card", () => {
  const MINUTE = 60_000;
  const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
  const AD = {
    id: "ad-2", brand: "Neon", title: "Serverless Postgres", text: "Branch your database.", cta: "Try Neon",
    clickUrl: "https://api.trygravity.ai/track/click?p=2", impUrl: "https://api.trygravity.ai/ack?p=2", favicon: null, test: true,
  };
  // A chat pane with its dock above the prompt box, where a timed card goes.
  function Pane(props: SponsoredReplySlotProps) {
    const outlets = useNewSponsoredOutlets();
    return (
      <SponsoredOutletsContext.Provider value={outlets}>
        <SponsoredReplySlot {...props} />
        <SponsoredDockOutlet outlets={outlets} />
      </SponsoredOutletsContext.Provider>
    );
  }
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const timedCalls = () => sponsoredAd.mock.calls.filter(([input]) => (input as { phase?: string }).phase === "timed").length;

  afterEach(() => {
    vi.useRealTimers();
  });

  // A window opened 10 minutes into a turn, on a 15-minute rule: the card is due 5 minutes on, from the turn's
  // own start, never from this window's late ask at the send; it never goes before that ask was answered (the
  // server's claim looks for it), and a `no_turn` is asked again a minute later, not the end of the turn's cards.
  it("is due from the turn's start, waits for the send's answer, and asks again after no_turn", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(T0);
    const sessionId = "chat-timed-late-window";
    const timedAccount = { ...account, sponsoredCards: { activeMinutes: 60, timed: { everyMinutes: 15 } } } as unknown as CloudAccountState;
    const timedListed = { ...listed, account: timedAccount } as unknown as CloudMachinesResult;
    window.ade.cloud!.listMachines = async () => timedListed;
    noteCloudAccountRead(timedListed);
    let answerSend: (answer: unknown) => void = () => undefined;
    let timedAnswers = 0;
    sponsoredAd.mockImplementation((input: { phase?: string }) => {
      if (input.phase === "send") return new Promise((resolve) => { answerSend = resolve; });
      timedAnswers += 1;
      return Promise.resolve(timedAnswers === 1 ? { ad: null, reason: "no_turn" } : { ad: AD, key: "timed:1" });
    });
    const running = [
      { sessionId, timestamp: new Date(T0 - 10 * MINUTE).toISOString(), event: { type: "user_message", text: "Refactor the store", turnId: "t1" } },
      { sessionId, timestamp: new Date(T0 - MINUTE).toISOString(), event: { type: "text", text: "Working on it.", turnId: "t1" } },
    ] as unknown as AgentChatEventEnvelope[];
    notePersonActive();
    render(<Pane instanceId="inst-1" sessionId={sessionId} events={running} turnActive paneVisible />);
    await advance(0);
    expect(sponsoredAd.mock.calls.map(([input]) => (input as { phase?: string }).phase)).toEqual(["send"]);
    // Past the card's time, the send's ask still out: no timed ask.
    await advance(6 * MINUTE);
    expect(timedCalls()).toBe(0);
    await act(async () => { answerSend({ ad: null, reason: "no_fill" }); });
    await advance(0);
    expect(timedCalls()).toBe(1);
    await advance(MINUTE);
    expect(timedCalls()).toBe(2);
  });

  it("keeps above_prompt cards docked while tailDetached, and hides below_reply cards until reattached", async () => {
    const dockedAccount = {
      ...account,
      sponsored: { ...account.sponsored, format: "above_prompt" },
    } as unknown as CloudAccountState;
    const dockedListed = { ...listed, account: dockedAccount } as unknown as CloudMachinesResult;
    window.ade.cloud!.listMachines = async () => dockedListed;
    noteCloudAccountRead(dockedListed);
    sponsoredAd.mockResolvedValue({ ad: AD });

    const { rerender, queryByText } = render(
      <Pane instanceId="inst-1" sessionId="chat-detached-dock" events={events("chat-detached-dock")} turnActive={false} paneVisible tailDetached />,
    );
    await waitFor(() => expect(queryByText("Serverless Postgres")).toBeTruthy());

    // A below_reply card waits until the reader returns to the live tail.
    const belowAccount = {
      ...account,
      sponsored: { ...account.sponsored, format: "below_reply" },
    } as unknown as CloudAccountState;
    const belowListed = { ...listed, account: belowAccount } as unknown as CloudMachinesResult;
    window.ade.cloud!.listMachines = async () => belowListed;
    noteCloudAccountRead(belowListed);
    sponsoredAd.mockClear();

    rerender(
      <Pane instanceId="inst-1" sessionId="chat-detached-below" events={events("chat-detached-below")} turnActive={false} paneVisible tailDetached />,
    );
    await act(async () => { await Promise.resolve(); });
    expect(sponsoredAd).not.toHaveBeenCalled();
    expect(queryByText("Serverless Postgres")).toBeNull();
  });
});
