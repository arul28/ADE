import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudPhoneCallRequest, CloudPhoneStart, CloudPhoneState } from "../../../../../account-directory/src/cloud/contract";
import type { CloudProvider } from "./cloudProvider";
import { createCloudPhoneService } from "./cloudPhoneService";

const JOB = "33333333-3333-4333-8333-333333333333";

/**
 * A build that runs before any phone starts a phone for its install as the
 * build step passes. When the build then fails, that phone is stopped, but
 * only when this command's own start made it: a phone the start found already
 * running (another chat's, the person's) keeps running. The account server is
 * faked at its network boundary; packing runs the system's tar.
 */
describe("ADE Cloud iPhone: a phone started for a build that fails", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A Simulator `.app` folder on disk, as `ade apple install --app` takes. */
  function simulatorApp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-phone-test-"));
    dirs.push(dir);
    const app = path.join(dir, "Demo.app");
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, "Info.plist"), "<plist><dict><key>CFBundleIdentifier</key><string>com.example.demo</string><key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array></dict></plist>");
    return app;
  }

  /**
   * The account server: builds run before the phone; the build's step passes,
   * then packing its app fails. `alreadyRunning`: a phone was up before, so a
   * start answers it (`reused`) rather than making one.
   */
  function accountServer({ alreadyRunning }: { alreadyRunning: boolean }) {
    let live: CloudPhoneStart["phone"] | null = null;
    let statusReads = 0;
    const stops: number[] = [];
    const json = (body: unknown) => ({ status: 200, type: "application/json", body: Buffer.from(JSON.stringify(body)) });
    const phone: CloudPhoneStart["phone"] = { id: "phone-1", state: "ready", device: "iphone", readyAt: Date.now(), queueUntil: null, endReason: null, stopNotice: null, provider: "revyl" };
    const client = {
      account: "account-1",
      async phoneState(): Promise<CloudPhoneState> {
        return {
          access: "on",
          minutes: { included: 100, used: 0, left: 100 },
          phone: live,
          toolchains: [{ xcode: "27.2", sdk: "iOS 27.2", buildsBeforePhone: true, lacks: [] }],
        };
      },
      async phoneStart(): Promise<CloudPhoneStart> {
        live = phone;
        return { phone, reused: alreadyRunning, token: { token: "", expiresAt: Date.now() + 3_600_000 }, minutes: { included: 100, used: 0, left: 100 }, apiBase: "", provider: "revyl" };
      },
      async phoneStop(input?: { phoneId?: string }) {
        // The server stops only the phone named, when it is the live one.
        if (input?.phoneId && input.phoneId !== live?.id) return { stopped: false };
        stops.push(Date.now());
        live = null;
        return { stopped: true };
      },
      async phoneCall(input: CloudPhoneCallRequest) {
        if (input.action === "build.upload_url") return json({ upload_url: "https://uploads.example/put", upload_fields: { key: "k" } });
        if (input.action === "build.start") return json({ build_job_id: JOB });
        if (input.action === "build.logs") return json({ events: [{ message: "error: packing the app failed" }], has_more_before: false });
        if (input.action === "build.status") {
          statusReads += 1;
          const steps = [{ index: 1, type: "run", status: "success" }];
          return json(statusReads === 1 ? { status: "running", steps } : { status: "failed", error: "Upload application archive failed with exit code 1", steps });
        }
        return { status: 404, type: "application/json", body: Buffer.from("{}") };
      },
    } as unknown as CloudProvider;
    return { client, stops };
  }

  it.each([
    { name: "the phone its own start made is stopped, and the answer says so", alreadyRunning: false, stops: 1, said: /stopped at once/ },
    { name: "a phone that was already running keeps running", alreadyRunning: true, stops: 0, said: null },
  ])("$name", async ({ alreadyRunning, stops, said }) => {
    const server = accountServer({ alreadyRunning });
    const service = createCloudPhoneService({
      provider: async () => server.client,
      whyNoProvider: async () => null,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    });

    const answer = await service.installApp({ appPath: simulatorApp() });

    expect(answer.failed).toBe(true);
    expect(server.stops).toHaveLength(stops);
    if (said) expect(answer.text).toMatch(said);
    else expect(answer.text).not.toMatch(/no phone minutes|stopped at once/);
  }, 30_000);
});

/**
 * The phone's provider is never named to the person or the agent, but what the
 * phone read from the person's own app is theirs and reaches the agent as it
 * is, even a label that is a provider's name. The account server is faked at
 * its network boundary.
 */
describe("ADE Cloud iPhone: the person's app text is never rewritten", () => {
  it("a screen label of the person's app keeps the provider's word; the provider's own refusal loses its name", async () => {
    const phone: CloudPhoneStart["phone"] = { id: "phone-1", state: "ready", device: "iphone", readyAt: Date.now(), queueUntil: null, endReason: null, stopNotice: null, provider: "revyl" };
    let refuse = false;
    const json = (status: number, body: unknown) => ({ status, type: "application/json", body: Buffer.from(JSON.stringify(body)) });
    const client = {
      account: "account-1",
      async phoneState(): Promise<CloudPhoneState> {
        return { access: "on", minutes: { included: 100, used: 0, left: 100 }, phone };
      },
      async phoneStart(): Promise<CloudPhoneStart> {
        return { phone, reused: true, token: { token: "", expiresAt: Date.now() + 3_600_000 }, minutes: { included: 100, used: 0, left: 100 }, apiBase: "", provider: "revyl" };
      },
      async phoneCall(input: CloudPhoneCallRequest) {
        if (input.action !== "proxy.hierarchy") return json(404, {});
        if (refuse) return json(409, { error: { code: "busy", message: "Revyl's device is busy with another session" } });
        return json(200, {
          AXLabel: "Probe", type: "Application", frame: { x: 0, y: 0, width: 390, height: 844 },
          children: [{ type: "StaticText", AXLabel: "Provider", AXValue: "nomac", frame: { x: 20, y: 100, width: 200, height: 40 } }],
        });
      },
    } as unknown as CloudProvider;
    const service = createCloudPhoneService({
      provider: async () => client,
      whyNoProvider: async () => null,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    });

    expect((await service.look({})).text).toContain("nomac");
    refuse = true;
    const refused = await service.look({}).then(() => null, (error: unknown) => error as Error);
    expect(refused?.message).toMatch(/busy/);
    expect(refused?.message).not.toMatch(/revyl/i);
  });
});

/**
 * Pricing v3: a chat's messages give the account's cloud iPhone the ad price
 * only while the brain names that chat as the phone's holder
 * (`getStatus.chatSessionId`). The chat whose agent started the phone holds it
 * from the start, not only after its next phone command.
 */
describe("ADE Cloud iPhone: the chat that holds the phone", () => {
  it("is the chat that started it", async () => {
    let live: CloudPhoneStart["phone"] | null = null;
    const phone: CloudPhoneStart["phone"] = { id: "phone-1", state: "ready", device: "iphone", readyAt: Date.now(), queueUntil: null, endReason: null, stopNotice: null, provider: "revyl" };
    const client = {
      account: "account-1",
      async phoneState(): Promise<CloudPhoneState> {
        return { access: "on", minutes: { included: 100, used: 0, left: 100 }, phone: live };
      },
      async phoneStart(): Promise<CloudPhoneStart> {
        live = phone;
        return { phone, reused: false, token: { token: "", expiresAt: Date.now() + 3_600_000 }, minutes: { included: 100, used: 0, left: 100 }, apiBase: "", provider: "revyl" };
      },
    } as unknown as CloudProvider;
    const service = createCloudPhoneService({
      provider: async () => client,
      whyNoProvider: async () => null,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    });

    await service.start({ approval: { chatSessionId: "chat-a" } } as Parameters<typeof service.start>[0]);

    expect((await service.getStatus()).chatSessionId).toBe("chat-a");
  });
});

/**
 * The account server keeps which chat drove which phone: the brain reports a
 * pair until the server took it (a failed report goes again with the chat's
 * next call, a taken one never again), and reads the server's count, its own
 * only while the server holds none of the chat's phones (a report still on
 * its way). The account server is faked at its network boundary.
 */
describe("ADE Cloud iPhone: a chat's phones on the account server", () => {
  it("a report goes again until the server takes it, and a chat the server knows nothing of yet reads this brain's count", async () => {
    const phone: CloudPhoneStart["phone"] = { id: "phone-1", state: "ready", device: "iphone", readyAt: Date.now(), queueUntil: null, endReason: null, stopNotice: null, provider: "revyl" };
    const reports: string[] = [];
    let refuse = true;
    const client = {
      account: "account-1",
      async phoneState(input?: { chat?: string }): Promise<CloudPhoneState> {
        return {
          access: "on",
          minutes: { included: 100, used: 1, left: 99 },
          phone,
          recent: [{ id: "phone-1", startedAt: Date.now() - 41_000, endedAt: null, minutes: 1, seconds: 41, device: "iphone", ended: null }],
          // The server holds none of this chat's phones yet.
          ...(input?.chat ? { chatUse: { minutes: 0, seconds: 0, phones: 0 } } : {}),
        } as CloudPhoneState;
      },
      async phoneStart(): Promise<CloudPhoneStart> {
        return { phone, reused: true, token: { token: "", expiresAt: Date.now() + 3_600_000 }, minutes: { included: 100, used: 1, left: 99 }, apiBase: "", provider: "revyl" };
      },
      async phoneChat(input: { phoneId: string; chatId: string }): Promise<void> {
        reports.push(`${input.chatId}:${input.phoneId}`);
        if (refuse) throw new Error("the account server is busy");
      },
    } as unknown as CloudProvider;
    const service = createCloudPhoneService({
      provider: async () => client,
      whyNoProvider: async () => null,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    });
    const fromChat = { approval: { chatSessionId: "chat-a" } };

    await service.start(fromChat as Parameters<typeof service.start>[0]);
    await vi.waitFor(() => expect(reports).toEqual(["chat-a:phone-1"]));
    // The server took none of it: this brain's own count, from the seconds the server lists.
    expect((await service.getStatus(fromChat as Parameters<typeof service.getStatus>[0])).chatUse).toEqual({ minutes: 0.6, seconds: 41, phones: 1, partial: false });

    // The chat's next call reports it again; once taken, never again.
    refuse = false;
    await service.start(fromChat as Parameters<typeof service.start>[0]);
    await vi.waitFor(() => expect(reports).toHaveLength(2));
    await service.start(fromChat as Parameters<typeof service.start>[0]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reports).toHaveLength(2);
  });
});

/**
 * A person's taps go straight to the phone's provider, so the cloud
 * computer's brain sees no use while someone works its phone. The brain's
 * keep-awake check (once a minute) asks the phone service, which holds the
 * computer awake only for a live phone it started, reads that phone at most
 * once a minute, and stops reading once the phone has ended or is gone. A
 * phone it cannot read counts only until the phone's time limit.
 */
describe("ADE Cloud iPhone: the phone keeps its cloud computer awake", () => {
  afterEach(() => { vi.useRealTimers(); });

  type Answer = "ready" | "ended" | "gone" | "unreadable";
  const MINUTE = 60_000;

  /** The account server at its client boundary: after the start, each state read answers the next of `answers`. */
  function phoneService(answers: Answer[]) {
    const phone: CloudPhoneStart["phone"] = { id: "phone-1", state: "ready", device: "iphone", readyAt: Date.now(), queueUntil: null, endReason: null, stopNotice: null, provider: "revyl" };
    let started = false;
    // The start's own reads see the phone ready; the checks' reads answer from `answers`.
    let checking = false;
    let reads = 0;
    let anyReads = 0;
    const client = {
      account: "account-1",
      async phoneState(): Promise<CloudPhoneState> {
        const minutes = { included: 100, used: 0, left: 100 };
        anyReads += 1;
        if (!started) return { access: "on", minutes, phone: null };
        if (!checking) return { access: "on", minutes, phone };
        reads += 1;
        const answer = answers[Math.min(reads, answers.length) - 1] ?? "ready";
        if (answer === "unreadable") throw new Error("account server unreachable");
        if (answer === "gone") return { access: "on", minutes, phone: null };
        return { access: "on", minutes, phone: answer === "ended" ? { ...phone, state: "ended", endReason: "idle" } : phone };
      },
      async phoneStart(): Promise<CloudPhoneStart> {
        started = true;
        return { phone, reused: false, token: { token: "", expiresAt: Date.now() + 3_600_000 }, minutes: { included: 100, used: 0, left: 100 }, apiBase: "", provider: "revyl" };
      },
    } as unknown as CloudProvider;
    const service = createCloudPhoneService({
      provider: async () => client,
      whyNoProvider: async () => null,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    });
    const start = async () => {
      await service.start({ approval: { chatSessionId: "chat-a" } } as Parameters<typeof service.start>[0]);
      checking = true;
    };
    return { service, phone, reads: () => reads, anyReads: () => anyReads, start };
  }

  it("with no live phone, a whole hour of checks answers no and reads nothing", async () => {
    vi.useFakeTimers();
    const { service, anyReads } = phoneService(["ready"]);
    const answers: boolean[] = [];
    for (let minute = 0; minute < 60; minute += 1) {
      answers.push(await service.keepsComputerAwake());
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
    expect(answers.every((awake) => awake === false)).toBe(true);
    expect(anyReads()).toBe(0);
  });

  it.each([
    // [name, state reads after the start, minutes after ready of each check, the answers, the reads made]
    { name: "a ready phone holds it awake, read at most once a minute", answers: ["ready"], at: [0, 0.5, 1, 2], awake: [true, true, true, true], reads: 3 },
    { name: "an ended phone lets it sleep, and is never read again", answers: ["ended"], at: [0, 1, 2, 30], awake: [false, false, false, false], reads: 1 },
    { name: "a phone gone from the account lets it sleep, and is never read again", answers: ["gone"], at: [0, 1, 60], awake: [false, false, false], reads: 1 },
    { name: "a phone it can't read holds it only until the phone's time limit", answers: ["unreadable"], at: [0, 60, 119, 121], awake: [true, true, true, false], reads: 4 },
    { name: "a phone that ends while held lets it sleep from then on", answers: ["ready", "ready", "ended"], at: [0, 1, 2, 3, 4], awake: [true, true, false, false, false], reads: 3 },
  ] as Array<{ name: string; answers: Answer[]; at: number[]; awake: boolean[]; reads: number }>)("$name", async ({ answers, at, awake, reads: expectedReads }) => {
    const { service, phone, reads, start } = phoneService(answers);
    await start();
    const seen: boolean[] = [];
    for (const minutes of at) seen.push(await service.keepsComputerAwake((phone.readyAt ?? 0) + minutes * MINUTE));
    expect(seen).toEqual(awake);
    expect(reads()).toBe(expectedReads);
  });

  it("re-checks the start approval gate when a held phone dies mid-command and retries on a fresh phone", async () => {
    let starts = 0;
    const phone: CloudPhoneStart["phone"] = { id: "phone-1", state: "ready", device: "iphone", readyAt: Date.now(), queueUntil: null, endReason: null, stopNotice: null, provider: "revyl" };
    const client = {
      account: "account-1",
      async phoneState(): Promise<CloudPhoneState> {
        return { access: "on", minutes: { included: 100, used: 0, left: 100 }, phone: starts > 0 ? phone : null, toolchains: [] };
      },
      async phoneStart(): Promise<CloudPhoneStart> {
        starts += 1;
        return { phone: { ...phone, id: `phone-${starts}` }, reused: false, token: { token: "", expiresAt: Date.now() + 3_600_000 }, minutes: { included: 100, used: 0, left: 100 }, apiBase: "", provider: "revyl" };
      },
      async phoneCall(): Promise<{ status: number; type: string; body: Buffer }> {
        // Simulates the live phone vanishing mid-command (CloudPhoneGoneError → retry in withPhone).
        return { status: 409, type: "application/json", body: Buffer.from(JSON.stringify({ code: "phone_not_running" })) };
      },
    } as unknown as CloudProvider;
    const service = createCloudPhoneService({
      provider: async () => client,
      whyNoProvider: async () => null,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    });
    // First start succeeds without gate (e.g. person started it).
    await service.start({});
    expect(starts).toBe(1);

    // Agent runs `look`: held phone dies (410), retry MUST consult gate and stop when declined.
    const gate = vi.fn(async () => {
      throw new Error("Start declined on retry");
    });
    await expect(service.withStartApproval(gate, () => service.look({}))).rejects.toThrow(/Start declined on retry/);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(starts).toBe(1);
  });
});
