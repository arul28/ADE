import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSdkWorkerModule } from "./sdkWorkerLoader";

describe("loadSdkWorkerModule", () => {
  const originalExecArgv = process.execArgv;
  const originalGetBuiltinModule = (process as NodeJS.Process & { getBuiltinModule?: unknown }).getBuiltinModule;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(process, "execArgv", { value: originalExecArgv, configurable: true });
    Object.defineProperty(process, "getBuiltinModule", {
      value: originalGetBuiltinModule,
      configurable: true,
      writable: true,
    });
  });

  it("loads and executes a worker bundle from node:sea assets when running in SEA mode", async () => {
    Object.defineProperty(process, "getBuiltinModule", {
      value: (id: string) =>
        id === "node:sea"
          ? {
              isSea: () => true,
              getAsset: (key: string) =>
                key === "droidSdkWorker.cjs"
                  ? "exports.workerLoaded = true; exports.echo = (v) => `sea:${v}`;"
                  : null,
            }
          : undefined,
      configurable: true,
      writable: true,
    });

    const mod = (await loadSdkWorkerModule("droid")) as {
      workerLoaded?: boolean;
      echo?: (v: string) => string;
    };
    expect(mod.workerLoaded).toBe(true);
    expect(mod.echo?.("ok")).toBe("sea:ok");
  });

  it("throws a clear error when running in SEA mode and the worker asset is missing", async () => {
    Object.defineProperty(process, "getBuiltinModule", {
      value: (id: string) =>
        id === "node:sea"
          ? {
              isSea: () => true,
              getAsset: () => null,
            }
          : undefined,
      configurable: true,
      writable: true,
    });

    await expect(loadSdkWorkerModule("pi")).rejects.toThrow(/Missing SEA asset 'piSdkWorker\.cjs'/);
  });
});
