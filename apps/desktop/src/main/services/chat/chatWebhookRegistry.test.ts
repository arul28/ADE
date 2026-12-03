import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The network is the boundary: DNS answers a public address, and each POST is
// recorded and answered 200 (or the next status queued in `answers`).
const posts: Array<{ url: string; authorization: string | undefined; body: Record<string, unknown> }> = [];
const answers: number[] = [];
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
vi.mock("node:https", () => {
  const request = (url: URL, options: { headers: Record<string, string> }, onResponse: (response: { statusCode: number; resume: () => void; destroy: () => void }) => void) => ({
    on: () => undefined,
    destroy: () => undefined,
    end: (body: string) => {
      posts.push({ url: url.toString(), authorization: options.headers.authorization, body: JSON.parse(body) });
      onResponse({ statusCode: answers.shift() ?? 200, resume: () => undefined, destroy: () => undefined });
    },
  });
  return { default: { request } };
});

const { createChatWebhookRegistry } = await import("./chatWebhookRegistry");
const { lookup } = await import("node:dns/promises");

const logger = { info: vi.fn(), warn: vi.fn() };

/** One brain's registry on the shared secrets folder, with the chat state it sees. */
function brain(secretsDir: string, opts: { runs: boolean }) {
  const summaries = new Map<string, Record<string, unknown>>();
  const registry = createChatWebhookRegistry({
    logger,
    secretsDir,
    readSummary: async (sessionId) => summaries.get(sessionId) ?? null,
    runsHere: () => opts.runs,
    ownedElsewhere: () => !opts.runs,
  });
  return { registry, summaries };
}

describe("chat webhooks", () => {
  let secretsDir: string;

  beforeEach(() => {
    vi.useFakeTimers();
    posts.length = 0;
    answers.length = 0;
    secretsDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-chat-webhooks-"));
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(secretsDir, { recursive: true, force: true });
  });

  it("reports a turn that starts and ends between two checks, once, with the bearer key", async () => {
    const { registry, summaries } = brain(secretsDir, { runs: true });
    summaries.set("chat-1", { status: "idle", laneId: "lane-1", title: "Fix the test" });
    await registry.arm({ sessionId: "chat-1", url: "https://hooks.example.com/ade", token: "key-1" });
    await vi.advanceTimersByTimeAsync(300);
    // Idle before any turn ran: nothing finished, nothing to report.
    expect(posts).toHaveLength(0);

    // The turn starts and is already over when the check reads the chat.
    registry.signal("chat-1", { type: "status", turnStatus: "started" });
    await vi.advanceTimersByTimeAsync(300);
    registry.signal("chat-1", { type: "done" });
    await vi.advanceTimersByTimeAsync(300);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      url: "https://hooks.example.com/ade",
      authorization: "Bearer key-1",
      body: { event: "chat.idle", sessionId: "chat-1", laneId: "lane-1" },
    });
    // The bearer key never leaves the registry through a listing.
    expect(JSON.stringify(await registry.list())).not.toContain("key-1");

    // A turn that fails leaves the chat idle; only its end event says it failed.
    summaries.set("chat-1", { status: "active", laneId: "lane-1" });
    registry.signal("chat-1", { type: "status", turnStatus: "started" });
    await vi.advanceTimersByTimeAsync(300);
    summaries.set("chat-1", { status: "idle", laneId: "lane-1" });
    registry.signal("chat-1", { type: "done", status: "failed" });
    await vi.advanceTimersByTimeAsync(300);
    expect(posts.map((post) => post.body.event)).toEqual(["chat.idle", "chat.failed"]);
    registry.dispose();
  });

  it("names a failed post's retry as its next wake, and posts it at once after a freeze", async () => {
    const { registry, summaries } = brain(secretsDir, { runs: true });
    summaries.set("chat-1", { status: "idle" });
    const armedAt = Date.now();
    await registry.arm({ sessionId: "chat-1", url: "https://hooks.example.com/ade" });
    await vi.advanceTimersByTimeAsync(300);
    // Nothing queued: the next post is the webhook's own end.
    expect(registry.nextWakeAt()).toBe(armedAt + 7 * 24 * 60 * 60_000);

    answers.push(503);
    registry.signal("chat-1", { type: "status", turnStatus: "started" });
    await vi.advanceTimersByTimeAsync(300);
    registry.signal("chat-1", { type: "done" });
    await vi.advanceTimersByTimeAsync(300);
    expect(posts).toHaveLength(1);
    const retryAt = registry.nextWakeAt();
    expect(retryAt).toBeGreaterThan(Date.now());
    expect(retryAt).toBeLessThan(Date.now() + 10_000);

    // The computer slept past the retry; no timer of this brain has run.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    registry.rearmAfterFreeze();
    await vi.advanceTimersByTimeAsync(50);
    expect(posts.map((post) => post.body.event)).toEqual(["chat.idle", "chat.idle"]);
    expect(registry.nextWakeAt()).toBe(armedAt + 7 * 24 * 60 * 60_000);
    registry.dispose();
  });

  it("drops a webhook another brain on the project cancelled, and never writes it back", async () => {
    const armer = brain(secretsDir, { runs: false });
    const runner = brain(secretsDir, { runs: true });
    runner.summaries.set("chat-2", { status: "active" });
    await armer.registry.arm({ sessionId: "chat-2", url: "https://hooks.example.com/ade" });
    // Both writes land in one timestamp tick, as they can on a busy machine: the
    // file's mtime alone does not change between them.
    const file = path.join(secretsDir, "chat-webhooks.json");
    const tick = new Date(Math.floor(Date.now() / 1_000) * 1_000);
    fs.utimesSync(file, tick, tick);

    // The brain that runs the chat learns of the webhook through the file.
    runner.registry.signal("chat-2", { type: "status", turnStatus: "started" });
    await vi.advanceTimersByTimeAsync(300);
    expect(await runner.registry.list({ sessionId: "chat-2" })).toHaveLength(1);

    await armer.registry.cancel({ sessionId: "chat-2" });
    fs.utimesSync(file, tick, tick);
    runner.summaries.set("chat-2", { status: "idle" });
    await vi.advanceTimersByTimeAsync(1_100);
    runner.registry.signal("chat-2", { type: "done" });
    await vi.advanceTimersByTimeAsync(16_000);

    expect(posts).toHaveLength(0);
    expect(await runner.registry.list({ sessionId: "chat-2" })).toHaveLength(0);
    const onDisk = JSON.parse(fs.readFileSync(path.join(secretsDir, "chat-webhooks.json"), "utf8")) as { hooks: unknown[]; removed: Record<string, number> };
    expect(onDisk.hooks).toHaveLength(0);
    expect(Object.keys(onDisk.removed)).toHaveLength(1);
    armer.registry.dispose();
    runner.registry.dispose();
  });

  it("never posts to a URL that is, or resolves to, this computer or a private network", async () => {
    const { registry, summaries } = brain(secretsDir, { runs: true });
    // A private address in the URL itself is refused when the webhook is armed.
    for (const url of ["https://127.0.0.1/ade", "https://10.0.0.5/ade", "https://[::1]/ade", "https://localhost/ade"]) {
      await expect(registry.arm({ sessionId: "chat-3", url }), url).rejects.toThrow();
    }
    // A public-looking name whose DNS answer includes a private address (a
    // rebinding name) is armed, but its POST is never sent.
    vi.mocked(lookup).mockImplementation((async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]) as never);
    try {
      summaries.set("chat-3", { status: "idle", laneId: "lane-3" });
      await registry.arm({ sessionId: "chat-3", url: "https://rebind.example.com/ade" });
      registry.signal("chat-3", { type: "status", turnStatus: "started" });
      await vi.advanceTimersByTimeAsync(300);
      registry.signal("chat-3", { type: "done" });
      await vi.advanceTimersByTimeAsync(300);
      expect(posts).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith("agent_chat.webhook_private_address", expect.objectContaining({ sessionId: "chat-3" }));
    } finally {
      vi.mocked(lookup).mockImplementation((async () => [{ address: "93.184.216.34", family: 4 }]) as never);
      registry.dispose();
    }
  });
});
