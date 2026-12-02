import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAdeCliAutoInstall } from "./adeCliAutoInstall";
import type { GlobalState } from "../state/globalState";
import type { AdeCliInstallResult, AdeCliStatus } from "../../../shared/types";

function logger() {
  return { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() };
}

function status(overrides: Partial<AdeCliStatus> = {}): AdeCliStatus {
  return {
    command: "ade",
    platform: "darwin",
    isPackaged: true,
    bundledAvailable: true,
    bundledBinDir: "/Applications/ADE.app/Contents/Resources/ade-cli/bin",
    bundledCommandPath: "/Applications/ADE.app/Contents/Resources/ade-cli/bin/ade",
    installerPath: "/Applications/ADE.app/Contents/Resources/ade-cli/install.sh",
    agentPathReady: true,
    terminalInstalled: false,
    terminalCommandPath: null,
    installAvailable: true,
    installTargetPath: "/Users/someone/.local/bin/ade",
    installTargetDirOnPath: false,
    message: "",
    nextAction: null,
    ...overrides,
  };
}

function harness(args: {
  state?: GlobalState;
  getStatus?: () => Promise<AdeCliStatus>;
  installForUser?: (options?: { keepPath?: boolean }) => Promise<AdeCliInstallResult>;
  env?: NodeJS.ProcessEnv;
  repairRequestPath?: string;
}) {
  let state: GlobalState = args.state ?? {};
  const installForUser = vi.fn(
    args.installForUser
      ?? (async () => ({ ok: true, message: "Installed ade.", status: status({ terminalInstalled: true }) })),
  );
  const getStatus = vi.fn(args.getStatus ?? (async () => status()));
  const log = logger();
  return {
    installForUser,
    getStatus,
    log,
    readState: () => state,
    run: () =>
      runAdeCliAutoInstall({
        adeCli: { getStatus, installForUser },
        logger: log,
        appVersion: "1.0.0",
        readState: () => state,
        writeState: (next) => {
          state = next;
        },
        repairRequestPath: args.repairRequestPath,
        env: args.env ?? {},
        now: () => new Date("2026-08-19T00:00:00.000Z"),
      }),
  };
}

describe("runAdeCliAutoInstall", () => {
  it("does nothing when ade already resolves on the user's PATH", async () => {
    // Homebrew, install.sh's ~/.ade/bin/ade, or a hand-made symlink: ADE must
    // never clobber or shadow an install it does not own.
    const h = harness({
      getStatus: async () =>
        status({ terminalInstalled: true, terminalCommandPath: "/opt/homebrew/bin/ade" }),
    });

    await expect(h.run()).resolves.toBe("already-available");
    expect(h.installForUser).not.toHaveBeenCalled();
    expect(h.readState().adeCliAutoInstall).toEqual({
      completedAt: "2026-08-19T00:00:00.000Z",
      outcome: "already-available",
      command: "ade",
    });
  });

  it("does not run again once a previous launch settled the machine", async () => {
    // The user deleting the binary or stripping the PATH line is deliberate.
    const h = harness({
      state: {
        adeCliAutoInstall: {
          completedAt: "2026-08-01T00:00:00.000Z",
          outcome: "installed",
          command: "ade",
          daexAliasCheckedV2At: "2026-08-01T00:00:00.000Z",
        },
      },
    });

    await expect(h.run()).resolves.toBe("already-settled");
    expect(h.getStatus).not.toHaveBeenCalled();
    expect(h.installForUser).not.toHaveBeenCalled();
  });

  it("rewrites a shim the installer could not restore, even once settled, and clears the request only on success", async () => {
    // The Windows installer leaves the request when an update could neither
    // refresh nor restore the shim. The half-written file still resolves as
    // `ade`, and the machine is already settled; neither may skip the rewrite.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-repair-"));
    const repairRequestPath = path.join(dir, "cli-shim-repair-request");
    fs.writeFileSync(repairRequestPath, "shim refresh failed");
    const settled: GlobalState = {
      adeCliAutoInstall: { completedAt: "2026-08-01T00:00:00.000Z", outcome: "installed", command: "ade" },
    };
    try {
      const failing = harness({
        state: settled,
        repairRequestPath,
        getStatus: async () => status({ terminalInstalled: true }),
        installForUser: async () => ({ ok: false, message: "locked", status: status() }),
      });
      await expect(failing.run()).resolves.toBe("failed");
      expect(failing.installForUser).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(repairRequestPath)).toBe(true);

      const repaired = harness({
        state: settled,
        repairRequestPath,
        getStatus: async () => status({ terminalInstalled: true }),
      });
      await expect(repaired.run()).resolves.toBe("installed");
      expect(repaired.installForUser).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(repairRequestPath)).toBe(false);
      expect(repaired.readState().adeCliAutoInstall?.completedAt).toBe("2026-08-19T00:00:00.000Z");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("when this AppImage's ade command names another file", () => {
    const realPlatform = process.platform;
    const image = "/home/me/Apps/ADE-1.2.3.AppImage";
    const shim = (target: string) =>
      `#!/bin/sh\nexport ADE_APPIMAGE_CLI=1 ELECTRON_RUN_AS_NODE=1\nexec '${target}' "$@"\n`;
    const settled: GlobalState = {
      adeCliAutoInstall: { completedAt: "2026-08-01T00:00:00.000Z", outcome: "installed", command: "ade" },
    };

    afterEach(() => {
      Object.defineProperty(process, "platform", { value: realPlatform });
    });

    it.each([
      { name: "a moved image, with the shim first on PATH", file: shim("/old/ADE.AppImage"), onPath: "target", installs: 1 },
      { name: "a moved image, with PATH reaching the shim through a symlink", file: shim("/old/ADE.AppImage"), onPath: "link", installs: 1 },
      { name: "a moved image, with the shim not on PATH", file: shim("/old/ADE.AppImage"), onPath: "none", installs: 1 },
      { name: "a moved image, with another ade first on PATH", file: shim("/old/ADE.AppImage"), onPath: "other", installs: 0 },
      { name: "a shim already naming this image", file: shim(image), onPath: "target", installs: 0 },
      { name: "a file ADE did not write", file: "#!/bin/sh\nexec /opt/ade \"$@\"\n", onPath: "target", installs: 0 },
    ])("$name: $installs install(s)", async ({ file, onPath, installs }) => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-appimage-shim-"));
      try {
        fs.mkdirSync(path.join(root, "bin"));
        fs.mkdirSync(path.join(root, "other"));
        fs.symlinkSync(path.join(root, "bin"), path.join(root, "link"), "junction");
        const target = path.join(root, "bin", "ade");
        fs.writeFileSync(target, file);
        fs.writeFileSync(path.join(root, "other", "ade"), "#!/bin/sh\n");
        const terminalCommandPath = {
          target,
          link: path.join(root, "link", "ade"),
          other: path.join(root, "other", "ade"),
          none: null,
        }[onPath] ?? null;
        const h = harness({
          state: settled,
          env: { APPIMAGE: image },
          getStatus: async () =>
            status({ terminalInstalled: terminalCommandPath != null, terminalCommandPath, installTargetPath: target }),
        });

        const outcome = await h.run();

        expect(h.installForUser).toHaveBeenCalledTimes(installs);
        expect(outcome).toBe(installs ? "installed" : "already-settled");
        expect(h.readState().adeCliAutoInstall?.completedAt).toBe(
          installs ? "2026-08-19T00:00:00.000Z" : settled.adeCliAutoInstall?.completedAt,
        );
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("installs once and records the marker when ade is missing", async () => {
    const h = harness({});

    await expect(h.run()).resolves.toBe("installed");
    expect(h.installForUser).toHaveBeenCalledTimes(1);
    expect(h.readState().adeCliAutoInstall).toEqual({
      completedAt: "2026-08-19T00:00:00.000Z",
      outcome: "installed",
      command: "ade",
      daexAliasAttemptVersion: "1.0.0",
    });

    // Second launch: the marker stops it.
    await expect(h.run()).resolves.toBe("already-settled");
    expect(h.installForUser).toHaveBeenCalledTimes(1);
  });

  describe("adding daex beside an ade from before daex existed", () => {
    const ours = "#!/bin/sh\nexec '/Applications/ADE.app/Contents/Resources/ade-cli/bin/ade' \"$@\"\n";
    const theirs = "#!/bin/sh\nexec /opt/homebrew/Cellar/ade/1.0/bin/ade \"$@\"\n";

    it.each([
      { name: "our ade, no daex", ade: ours, daex: null, attempted: null, installs: 1 },
      { name: "our ade, a daex another install owns", ade: ours, daex: theirs, attempted: null, installs: 0 },
      { name: "an ade another install owns, no daex", ade: theirs, daex: null, attempted: null, installs: 0 },
      { name: "our ade, no daex, this version's installer already ran", ade: ours, daex: null, attempted: "1.0.0", installs: 0 },
    ])("$name: $installs install(s)", async ({ ade, daex, attempted, installs }) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-daex-alias-"));
      try {
        const adePath = path.join(root, "ade");
        const daexPath = path.join(root, "daex");
        fs.writeFileSync(adePath, ade);
        if (daex) fs.writeFileSync(daexPath, daex);
        const h = harness({
          state: {
            adeCliAutoInstall: {
              completedAt: "2026-08-01T00:00:00.000Z",
              outcome: "installed",
              command: "ade",
              ...(attempted ? { daexAliasAttemptVersion: attempted } : {}),
            },
          },
          getStatus: async () =>
            status({ terminalInstalled: true, installTargetPath: adePath, aliasCommand: "daex", aliasInstallTargetPath: daexPath }),
          installForUser: async () => {
            fs.writeFileSync(daexPath, ours);
            return { ok: true, message: "Installed.", status: status({ terminalInstalled: true }) };
          },
        });

        await expect(h.run()).resolves.toBe("already-settled");

        expect(h.installForUser).toHaveBeenCalledTimes(installs);
        // Files only: the installer never edits PATH from this step.
        if (installs) expect(h.installForUser).toHaveBeenCalledWith({ keepPath: true });
        expect(fs.readFileSync(adePath, "utf8")).toBe(ade);
        expect(fs.existsSync(daexPath) ? fs.readFileSync(daexPath, "utf8") : null).toBe(installs ? ours : daex);
        // Done once a daex is there or the ade is not ours; a spent attempt waits for an update.
        expect(Boolean(h.readState().adeCliAutoInstall?.daexAliasCheckedV2At)).toBe(attempted == null);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("preserves unrelated global state when it records the marker", async () => {
    const h = harness({ state: { lastProjectRoot: "/repo" } });

    await h.run();

    expect(h.readState().lastProjectRoot).toBe("/repo");
  });

  it("reports a failed install without marking the machine settled", async () => {
    // No marker: a build that shipped a broken installer must self-heal on the
    // next update rather than leave the user without the command forever.
    const h = harness({
      installForUser: async () => ({
        ok: false,
        message: "The ADE CLI installer is missing from this app build.",
        status: status(),
      }),
    });

    await expect(h.run()).resolves.toBe("failed");
    expect(h.readState().adeCliAutoInstall).toBeUndefined();
    expect(h.log.warn).toHaveBeenCalledWith("ade_cli.auto_install_failed", expect.anything());
  });

  it("never throws when the installer rejects, so startup is unaffected", async () => {
    const h = harness({
      installForUser: async () => {
        throw new Error("spawn EACCES");
      },
    });

    await expect(h.run()).resolves.toBe("failed");
    expect(h.readState().adeCliAutoInstall).toBeUndefined();
    expect(h.log.warn).toHaveBeenCalledWith("ade_cli.auto_install_failed", {
      error: "spawn EACCES",
    });
  });

  it("skips builds that cannot install without marking them settled", async () => {
    const h = harness({ getStatus: async () => status({ installAvailable: false }) });

    await expect(h.run()).resolves.toBe("unavailable");
    expect(h.installForUser).not.toHaveBeenCalled();
    expect(h.readState().adeCliAutoInstall).toBeUndefined();
  });

  it("honours ADE_DISABLE_CLI_AUTO_INSTALL", async () => {
    const h = harness({ env: { ADE_DISABLE_CLI_AUTO_INSTALL: "1" } });

    await expect(h.run()).resolves.toBe("disabled");
    expect(h.getStatus).not.toHaveBeenCalled();
  });
});
