import { describe, expect, it, vi } from "vitest";
import type { CloudApiClient } from "../cloudApiClient";
import { runAdeCloudAccountCall } from "./accountCalls";

/**
 * The account calls the web client and the desktop's main process both send:
 * what reaches the account server from a surface's input. The client is the
 * network boundary, so it is the one fake.
 */
function client(overrides: Partial<Record<keyof CloudApiClient, unknown>> = {}): CloudApiClient {
  return {
    saveAgentLimits: vi.fn(async (update: unknown) => ({ limits: (update as { limits: unknown }).limits, revision: "r2", stored: true })),
    macView: vi.fn(async (_id: string, input?: { control?: boolean }) => ({ url: "https://nomac.app/mac/view/tok?embed=1", expiresAt: 1, control: input?.control === true, provider: "nomac" })),
    ...overrides,
  } as unknown as CloudApiClient;
}

describe("account calls", () => {
  it.each([
    ["on", true],
    ["off", false],
  ])("a limits save keeps \"May they start a Mac?\" %s, with the other fields", async (_name, allowMacStart) => {
    const api = client();
    const answer = await runAdeCloudAccountCall(api, { call: "saveLimits", update: { limits: { machinesPerDay: 3, allowMacStart }, ifRevision: "r1" } });
    expect(answer.ok).toBe(true);
    expect(api.saveAgentLimits).toHaveBeenCalledWith({ limits: { machinesPerDay: 3, allowMacStart }, ifRevision: "r1" });
  });

  it("a limits save drops an allowMacStart that isn't true or false", async () => {
    const api = client();
    await runAdeCloudAccountCall(api, { call: "saveLimits", update: { limits: { machinesPerDay: 3, allowMacStart: "yes" } } });
    expect(api.saveAgentLimits).toHaveBeenCalledWith({ limits: { machinesPerDay: 3 } });
  });

  it("a limits save forwards normalized alwaysAllow rules and drops malformed alwaysAllow", async () => {
    const api = client();
    const valid = [{ id: "all:linux", scope: "all", os: "linux", target: null, label: null, createdAt: 42 }];
    const ok = await runAdeCloudAccountCall(api, { call: "saveLimits", update: { limits: { alwaysAllow: valid }, ifRevision: "r1" } });
    expect(ok.ok).toBe(true);
    expect(api.saveAgentLimits).toHaveBeenCalledWith({ limits: { alwaysAllow: valid }, ifRevision: "r1" });

    const bad = await runAdeCloudAccountCall(api, { call: "saveLimits", update: { limits: { machinesPerDay: 3, alwaysAllow: [{ scope: "project", os: "linux", target: "" }] } } });
    expect(bad.ok).toBe(true);
    expect(api.saveAgentLimits).toHaveBeenLastCalledWith({ limits: { machinesPerDay: 3 } });
  });

  it("a Mac's screen link asks the account server for that computer, watch only unless control is true", async () => {
    const api = client();
    const watch = await runAdeCloudAccountCall(api, { call: "macView", instanceId: "mac-1" });
    const drive = await runAdeCloudAccountCall(api, { call: "macView", instanceId: "mac-1", control: true });
    expect(api.macView).toHaveBeenNthCalledWith(1, "mac-1", { control: false });
    expect(api.macView).toHaveBeenNthCalledWith(2, "mac-1", { control: true });
    expect(watch).toMatchObject({ ok: true, result: { control: false } });
    expect(drive).toMatchObject({ ok: true, result: { control: true } });
  });

  it.each([
    ["a computer id that isn't one", { instanceId: "../../cloud/account" }],
    ["a control that isn't true or false", { instanceId: "mac-1", control: "yes" }],
  ])("a Mac's screen link refuses %s before anything is sent", async (_name, given) => {
    const api = client();
    const answer = await runAdeCloudAccountCall(api, { call: "macView", ...given });
    expect(answer).toMatchObject({ ok: false, code: "invalid", status: 400 });
    expect(api.macView).not.toHaveBeenCalled();
  });
});
