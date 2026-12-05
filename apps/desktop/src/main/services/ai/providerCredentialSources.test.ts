import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { createCipheriv, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const mockState = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => mockState.spawn(...args),
}));

import {
  cacheClaudeCredentials,
  claudeKeychainServiceName,
  clearClaudeCredentialCache,
  invalidateCachedClaudeCredentials,
  probeClaudeCredentialsFile,
  probeClaudeKeychainSecret,
  readClaudeCredentials,
  readClaudeLogin,
  readCodexCredentials,
  savedLoginUsability,
} from "./providerCredentialSources";

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

/**
 * A `security` child that writes `stdout` and exits, in Node's order (exit,
 * then close). No pid: the reaper would otherwise signal a real process group.
 */
function fakeSecurityChild(stdout: string, exitCode = 0) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: () => void;
    pid: number | undefined;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  child.pid = undefined;
  queueMicrotask(() => {
    if (stdout) child.stdout.emit("data", Buffer.from(stdout, "utf8"));
    child.emit("exit", exitCode);
    child.emit("close", exitCode);
  });
  return child;
}

const originalPlatform = process.platform;

beforeEach(() => {
  clearClaudeCredentialCache();
  mockState.spawn.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setPlatform(originalPlatform);
  clearClaudeCredentialCache();
});

describe("readClaudeCredentials", () => {
  it("skips macOS Keychain access for background reads", async () => {
    setPlatform("darwin");
    vi.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
    );

    await expect(readClaudeCredentials({ allowKeychain: false })).resolves.toBeNull();
    expect(mockState.spawn).not.toHaveBeenCalled();
  });
});

describe("claudeKeychainServiceName", () => {
  it("uses the bare service for the machine default and the CLI's suffix for a scoped home", () => {
    expect(claudeKeychainServiceName()).toBe("Claude Code-credentials");
    // Claude Code appends the first 8 hex characters of the SHA-256 of the
    // resolved config directory. Fixed vector so a hash/format change here is a
    // failing test rather than a silently invisible account. The Keychain is
    // macOS's, and the vector is of the POSIX path (Windows resolves it to `C:\tmp\…`).
    if (process.platform !== "win32") {
      expect(claudeKeychainServiceName("/tmp/ade-claude-account"))
        .toBe("Claude Code-credentials-9a35bdb5");
    }
  });
});

describe("readClaudeLogin", () => {
  it("reports a live file token as ok", async () => {
    setPlatform("linux");
    vi.spyOn(fs.promises, "readFile").mockResolvedValue(JSON.stringify({
      claudeAiOauth: {
        accessToken: "file-access",
        refreshToken: "file-refresh",
        expiresAt: Date.now() + 8 * 60 * 60_000,
      },
    }));

    await expect(readClaudeLogin({ allowKeychain: false })).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "file-access" }),
    });
  });

  it("reports an expired token as expired when the CLI can still refresh it", async () => {
    setPlatform("linux");
    vi.spyOn(fs.promises, "readFile").mockResolvedValue(JSON.stringify({
      claudeAiOauth: {
        accessToken: "expired-access",
        refreshToken: "live-refresh",
        expiresAt: Date.now() - 60 * 60_000,
      },
    }));

    // ADE never spends the refresh token itself; the CLI does on its next run.
    await expect(readClaudeLogin({ allowKeychain: false })).resolves.toEqual({ state: "expired", source: "claude-credentials-file" });
  });

  it("reports an expired token with no refresh token as signed out", async () => {
    setPlatform("linux");
    vi.spyOn(fs.promises, "readFile").mockResolvedValue(JSON.stringify({
      claudeAiOauth: {
        accessToken: "expired-access",
        expiresAt: Date.now() - 60 * 60_000,
      },
    }));

    await expect(readClaudeLogin({ allowKeychain: false })).resolves.toEqual({ state: "signed_out" });
  });

  it("reports a missing login as signed out and caches the miss for background reads", async () => {
    setPlatform("linux");
    const readFileSpy = vi.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
    );

    await expect(readClaudeLogin({ allowKeychain: false })).resolves.toEqual({ state: "signed_out" });
    // A background poll reuses the miss instead of re-probing on every tick.
    await expect(readClaudeLogin({ allowKeychain: false })).resolves.toEqual({ state: "signed_out" });
    expect(readFileSpy).toHaveBeenCalledTimes(1);
  });

  it("reports unreadable when the Keychain read fails and no file token exists", async () => {
    setPlatform("darwin");
    mockState.spawn.mockImplementation(() => fakeSecurityChild("", 1));
    vi.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
    );

    // A failed Keychain read proves nothing about the login; it is not a miss.
    await expect(readClaudeLogin()).resolves.toEqual({ state: "unreadable" });
  });

  it("falls back to a usable file token when the Keychain read fails", async () => {
    setPlatform("darwin");
    mockState.spawn.mockImplementation(() => fakeSecurityChild("", 1));
    vi.spyOn(fs.promises, "readFile").mockResolvedValue(JSON.stringify({
      claudeAiOauth: {
        accessToken: "file-access",
        refreshToken: "file-refresh",
        expiresAt: Date.now() + 8 * 60 * 60_000,
      },
    }));

    await expect(readClaudeLogin()).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "file-access", source: "claude-credentials-file" }),
      keychainFailed: true,
    });
    // Subsequent cached read preserves `keychainFailed: true` provenance.
    await expect(readClaudeLogin()).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "file-access", source: "claude-credentials-file" }),
      keychainFailed: true,
    });

    // Once invalidated and a Keychain read succeeds, `keychainFailed` clears.
    clearClaudeCredentialCache();
    mockState.spawn.mockImplementation(() => fakeSecurityChild(JSON.stringify({
      claudeAiOauth: {
        accessToken: "keychain-recovered",
        refreshToken: "keychain-refresh",
        expiresAt: Date.now() + 8 * 60 * 60_000,
      },
    })));
    const recovered = await readClaudeLogin();
    expect(recovered).toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "keychain-recovered", source: "macos-keychain" }),
    });
    expect("keychainFailed" in recovered && recovered.keychainFailed).toBeFalsy();
  });

  it("carries keychainFailed on expired file fallback and returns unreadable when expired file lacks refreshToken", async () => {
    setPlatform("darwin");
    mockState.spawn.mockImplementation(() => fakeSecurityChild("", 1));
    vi.spyOn(fs.promises, "readFile").mockResolvedValueOnce(JSON.stringify({
      claudeAiOauth: {
        accessToken: "stale-access",
        refreshToken: "stale-refresh",
        expiresAt: Date.now() - 60_000,
      },
    }));

    await expect(readClaudeLogin()).resolves.toEqual({
      state: "expired",
      source: "claude-credentials-file",
      keychainFailed: true,
    });

    clearClaudeCredentialCache();
    vi.spyOn(fs.promises, "readFile").mockResolvedValueOnce(JSON.stringify({
      claudeAiOauth: {
        accessToken: "stale-access-no-refresh",
        expiresAt: Date.now() - 60_000,
      },
    }));

    await expect(readClaudeLogin()).resolves.toEqual({ state: "unreadable" });
  });

  it("lets background polls reuse credentials cached from a Keychain read", async () => {
    setPlatform("darwin");
    const keychainPayload = JSON.stringify({
      claudeAiOauth: {
        accessToken: "live-access",
        refreshToken: "live-refresh",
        expiresAt: Date.now() + 8 * 60 * 60_000,
      },
    });
    mockState.spawn.mockImplementation(() => fakeSecurityChild(keychainPayload));
    const readFileSpy = vi.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
    );

    // A user-initiated read (Settings, provider status) hits the Keychain.
    await expect(readClaudeLogin()).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "live-access", source: "macos-keychain" }),
    });

    // A background poll (Keychain forbidden) must reuse the cached login
    // rather than falling back to the (missing/stale) credentials file.
    await expect(readClaudeLogin({ allowKeychain: false })).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "live-access" }),
    });
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it("rebuilds pointer-only Claude Keychain logins from sealed overflow items and classifies unreadable pointers as unreadable", async () => {
    setPlatform("darwin");
    vi.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
    );
    const sealOverflow = (key: Buffer, sections: Record<string, unknown>): string => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
      const sealed = Buffer.concat([
        iv,
        cipher.update(JSON.stringify(sections), "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return sealed.toString("base64");
    };

    const key = randomBytes(32);
    const mainPointer = JSON.stringify({
      organizationUuid: "org-123",
      keychainOverflow: {
        slot: "a",
        key: key.toString("base64"),
        organizationUuid: "org-123",
        login: "0123456789abcdef",
      },
    });
    const sealedLogin = sealOverflow(key, {
      claudeAiOauth: {
        accessToken: "overflow-access-token",
        refreshToken: "overflow-refresh-token",
        expiresAt: Date.now() + 8 * 60 * 60_000,
      },
    });

    const service = claudeKeychainServiceName();
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd !== "/usr/bin/security") return fakeSecurityChild("", 1);
      const svc = args[args.indexOf("-s") + 1];
      if (svc === service) return fakeSecurityChild(mainPointer, 0);
      if (svc === `${service}-overflow-a`) return fakeSecurityChild(sealedLogin, 0);
      return fakeSecurityChild("", 44);
    });

    await expect(readClaudeLogin()).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({
        accessToken: "overflow-access-token",
        refreshToken: "overflow-refresh-token",
        source: "macos-keychain",
      }),
    });

    // Hex-rendered overflow bytes (e.g. `security -w` when stored payload has a trailing newline)
    // must still decode and pass AES-256-GCM authentication instead of failing as base64.
    clearClaudeCredentialCache();
    const hexRenderedOverflow = Buffer.from(`${sealedLogin}\n`, "utf8").toString("hex");
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd !== "/usr/bin/security") return fakeSecurityChild("", 1);
      const svc = args[args.indexOf("-s") + 1];
      if (svc === service) return fakeSecurityChild(mainPointer, 0);
      if (svc === `${service}-overflow-a`) return fakeSecurityChild(hexRenderedOverflow, 0);
      return fakeSecurityChild("", 44);
    });
    await expect(readClaudeLogin()).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({
        accessToken: "overflow-access-token",
        refreshToken: "overflow-refresh-token",
        source: "macos-keychain",
      }),
    });

    // Missing overflow part must stay `unreadable`, never `signed_out`.
    clearClaudeCredentialCache();
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd !== "/usr/bin/security") return fakeSecurityChild("", 1);
      const svc = args[args.indexOf("-s") + 1];
      if (svc === service) return fakeSecurityChild(mainPointer, 0);
      return fakeSecurityChild("", 44);
    });
    await expect(readClaudeLogin()).resolves.toEqual({ state: "unreadable" });

    // Corrupt/tampered overflow payload must stay `unreadable`.
    clearClaudeCredentialCache();
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd !== "/usr/bin/security") return fakeSecurityChild("", 1);
      const svc = args[args.indexOf("-s") + 1];
      if (svc === service) return fakeSecurityChild(mainPointer, 0);
      if (svc === `${service}-overflow-a`) return fakeSecurityChild(Buffer.alloc(40, 0xaa).toString("base64"), 0);
      return fakeSecurityChild("", 44);
    });
    await expect(readClaudeLogin()).resolves.toEqual({ state: "unreadable" });

    // Unrecognized pointer shape must stay `unreadable`.
    clearClaudeCredentialCache();
    mockState.spawn.mockImplementation(() => fakeSecurityChild(JSON.stringify({ keychainOverflow: { slot: "z" } }), 0));
    await expect(readClaudeLogin()).resolves.toEqual({ state: "unreadable" });

    // Valid decrypted overflow with no claudeAiOauth (only non-OAuth sections) -> genuinely signed_out.
    clearClaudeCredentialCache();
    const sealedNoOauth = sealOverflow(key, { mcpOAuth: { srv: { token: "mcp" } } });
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd !== "/usr/bin/security") return fakeSecurityChild("", 1);
      const svc = args[args.indexOf("-s") + 1];
      if (svc === service) return fakeSecurityChild(mainPointer, 0);
      if (svc === `${service}-overflow-a`) return fakeSecurityChild(sealedNoOauth, 0);
      return fakeSecurityChild("", 44);
    });
    await expect(readClaudeLogin()).resolves.toEqual({ state: "signed_out" });
  });

  it("probeClaudeKeychainSecret distinguishes unlocked-but-unreadable secrets from readable and absent items", async () => {
    setPlatform("darwin");
    // Attributes present + Keychain unlocked, but secret `-w` read denied (exit 36) -> unreadable.
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "/usr/bin/osascript") return fakeSecurityChild("unlocked\n", 0);
      if (cmd === "/usr/bin/security") {
        return args.includes("-w") ? fakeSecurityChild("", 36) : fakeSecurityChild("", 0);
      }
      return fakeSecurityChild("", 1);
    });
    await expect(probeClaudeKeychainSecret()).resolves.toEqual({ state: "unreadable" });

    // Attributes absent (exit 44) -> absent without calling `-w`.
    clearClaudeCredentialCache();
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "/usr/bin/security") {
        expect(args.includes("-w")).toBe(false);
        return fakeSecurityChild("", 44);
      }
      return fakeSecurityChild("", 1);
    });
    await expect(probeClaudeKeychainSecret()).resolves.toEqual({ state: "absent" });

    // Readable item returns accessToken.
    clearClaudeCredentialCache();
    mockState.spawn.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "/usr/bin/osascript") return fakeSecurityChild("unlocked\n", 0);
      if (cmd === "/usr/bin/security") {
        if (args.includes("-w")) {
          return fakeSecurityChild(JSON.stringify({ claudeAiOauth: { accessToken: "secret-probe-tok" } }), 0);
        }
        return fakeSecurityChild("", 0);
      }
      return fakeSecurityChild("", 1);
    });
    await expect(probeClaudeKeychainSecret()).resolves.toEqual({ state: "readable", accessToken: "secret-probe-tok" });
  });

  it("probeClaudeCredentialsFile distinguishes absent, unreadable (EACCES/EBUSY/malformed), and readable files", async () => {
    const configHome = path.join(os.tmpdir(), "ade-claude-file-probe");
    const readSpy = vi.spyOn(fs.promises, "readFile");
    try {
      readSpy.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "ENOENT" }));
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({ state: "absent" });

      readSpy.mockRejectedValueOnce(Object.assign(new Error("permission denied"), { code: "EACCES" }));
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({ state: "unreadable", errorCode: "EACCES" });

      readSpy.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({ state: "unreadable", errorCode: "EBUSY" });

      readSpy.mockResolvedValueOnce('{"claudeAiOauth":{"accessToken":"truncated');
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({
        state: "unreadable",
        errorCode: "INVALID_JSON",
      });

      readSpy.mockResolvedValueOnce("[]");
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({
        state: "unreadable",
        errorCode: "INVALID_JSON",
      });

      readSpy.mockResolvedValueOnce(JSON.stringify({ claudeAiOauth: { accessToken: "file-probe-tok" } }));
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({
        state: "readable",
        accessToken: "file-probe-tok",
      });

      readSpy.mockResolvedValueOnce(JSON.stringify({}));
      await expect(probeClaudeCredentialsFile(configHome)).resolves.toEqual({ state: "readable" });
    } finally {
      readSpy.mockRestore();
    }
  });
});

describe("per-account credential reads", () => {
  /** A file reader that answers per absolute path, and records what was asked. */
  function fileReader(byPath: Record<string, unknown>) {
    const asked: string[] = [];
    const spy = vi.spyOn(fs.promises, "readFile").mockImplementation(async (file) => {
      const key = String(file);
      asked.push(key);
      const body = byPath[key];
      if (body === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return JSON.stringify(body);
    });
    return { asked, spy };
  }

  function liveClaudeCreds(accessToken: string) {
    return {
      claudeAiOauth: {
        accessToken,
        refreshToken: `${accessToken}-refresh`,
        expiresAt: Date.now() + 8 * 60 * 60_000,
      },
    };
  }

  it("reads a scoped account's own Keychain item, never the default account's", async () => {
    setPlatform("darwin");
    const configHome = path.join(os.tmpdir(), "ade-instance-claude-work");
    const scopedService = claudeKeychainServiceName(configHome);
    mockState.spawn.mockImplementation(() => fakeSecurityChild(JSON.stringify(liveClaudeCreds("work-access"))));
    fileReader({});

    const login = await readClaudeLogin({ configHome });

    expect(login).toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "work-access", source: "macos-keychain" }),
    });
    const [command, args] = mockState.spawn.mock.calls[0] as [string, string[]];
    expect(command).toBe("/usr/bin/security");
    expect(args[args.indexOf("-s") + 1]).toBe(scopedService);
    expect(args).not.toContain("Claude Code-credentials");
  });

  it("never touches the Keychain for a scoped background read", async () => {
    setPlatform("darwin");
    const configHome = path.join(os.tmpdir(), "ade-instance-claude-work");
    fileReader({
      [path.join(configHome, ".credentials.json")]: liveClaudeCreds("work-access"),
    });

    const login = await readClaudeLogin({ allowKeychain: false, configHome });

    expect(login).toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "work-access" }),
    });
    expect(mockState.spawn).not.toHaveBeenCalled();
  });

  it("caches a scoped Keychain read under that account, so background polls reuse it", async () => {
    setPlatform("darwin");
    const configHome = path.join(os.tmpdir(), "ade-instance-claude-work");
    mockState.spawn.mockImplementation(() => fakeSecurityChild(JSON.stringify(liveClaudeCreds("work-access"))));
    const readFileSpy = vi.spyOn(fs.promises, "readFile").mockRejectedValue(
      Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
    );

    await expect(readClaudeLogin({ configHome })).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "work-access" }),
    });
    const background = await readClaudeLogin({ allowKeychain: false, configHome });

    expect(background).toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "work-access" }),
    });
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it("decodes hex-encoded Keychain output when security -w prints hex for UTF-8/newline secrets", async () => {
    setPlatform("darwin");
    const configHome = path.join(os.tmpdir(), "ade-instance-claude-hex");
    const rawJson = JSON.stringify({
      claudeAiOauth: {
        accessToken: "hex-access-tok",
        refreshToken: "hex-refresh-tok",
        expiresAt: Date.now() + 3_600_000,
        note: "café\nline2",
      },
    });
    const hexPrinted = Buffer.from(rawJson, "utf8").toString("hex");
    mockState.spawn.mockImplementation(() => fakeSecurityChild(hexPrinted));

    await expect(readClaudeLogin({ configHome })).resolves.toEqual({
      state: "ok",
      credentials: expect.objectContaining({ accessToken: "hex-access-tok" }),
    });
  });

  it("caches each account's token under its own config home", async () => {
    setPlatform("linux");
    const workHome = path.join(os.tmpdir(), "ade-instance-claude-work");
    const { spy } = fileReader({
      [path.join(workHome, ".credentials.json")]: liveClaudeCreds("work-access"),
      [path.join(os.homedir(), ".claude", ".credentials.json")]: liveClaudeCreds("default-access"),
    });

    const first = await readClaudeLogin({ allowKeychain: false });
    const second = await readClaudeLogin({ allowKeychain: false, configHome: workHome });
    // Both are now cached; neither may answer with the other's token.
    const firstAgain = await readClaudeLogin({ allowKeychain: false });
    const secondAgain = await readClaudeLogin({ allowKeychain: false, configHome: workHome });

    expect(first).toEqual({ state: "ok", credentials: expect.objectContaining({ accessToken: "default-access" }) });
    expect(second).toEqual({ state: "ok", credentials: expect.objectContaining({ accessToken: "work-access" }) });
    expect(firstAgain).toEqual({ state: "ok", credentials: expect.objectContaining({ accessToken: "default-access" }) });
    expect(secondAgain).toEqual({ state: "ok", credentials: expect.objectContaining({ accessToken: "work-access" }) });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("does not let one account's missing login suppress another's read", async () => {
    setPlatform("linux");
    const emptyHome = path.join(os.tmpdir(), "ade-instance-claude-empty");
    fileReader({
      [path.join(os.homedir(), ".claude", ".credentials.json")]: liveClaudeCreds("default-access"),
    });

    // The scoped account has no credentials file at all: that must record a
    // miss for THAT home only.
    await expect(
      readClaudeLogin({ allowKeychain: false, configHome: emptyHome }),
    ).resolves.toEqual({ state: "signed_out" });
    await expect(
      readClaudeLogin({ allowKeychain: false }),
    ).resolves.toEqual({ state: "ok", credentials: expect.objectContaining({ accessToken: "default-access" }) });
  });

  it("invalidates and clears per account", async () => {
    const workHome = path.join(os.tmpdir(), "ade-instance-claude-work");
    cacheClaudeCredentials({ accessToken: "default-access" });
    cacheClaudeCredentials({ accessToken: "work-access" }, workHome);
    fileReader({});

    invalidateCachedClaudeCredentials(workHome);
    await expect(
      readClaudeLogin({ allowKeychain: false, configHome: workHome }),
    ).resolves.toEqual({ state: "signed_out" });
    await expect(
      readClaudeLogin({ allowKeychain: false }),
    ).resolves.toEqual({ state: "ok", credentials: expect.objectContaining({ accessToken: "default-access" }) });

    clearClaudeCredentialCache();
    await expect(
      readClaudeLogin({ allowKeychain: false }),
    ).resolves.toEqual({ state: "signed_out" });
  });

  it("reads Codex auth from the account's home, outranking CODEX_HOME", async () => {
    const workHome = path.join(os.tmpdir(), "ade-instance-codex-work");
    const envHome = path.join(os.tmpdir(), "ade-env-codex");
    vi.stubEnv("CODEX_HOME", envHome);
    fileReader({
      [path.join(workHome, "auth.json")]: { tokens: { access_token: "work-token" } },
      [path.join(envHome, "auth.json")]: { tokens: { access_token: "env-token" } },
    });

    await expect(readCodexCredentials(workHome)).resolves.toEqual(
      expect.objectContaining({ accessToken: "work-token" }),
    );
    await expect(readCodexCredentials()).resolves.toEqual(
      expect.objectContaining({ accessToken: "env-token" }),
    );
  });
});

describe("savedLoginUsability", () => {
  // 2026-12-01T12:00:00Z
  const now = Date.UTC(2026, 11, 1, 12);
  it.each([
    ["an access token with no expiry", "usable", { accessToken: "a" }],
    ["an access token that expires later (epoch ms)", "usable", { accessToken: "a", expiresAt: now + 60_000 }],
    ["an expired access token a refresh token renews", "usable", { accessToken: "a", refreshToken: "r", expiresAt: now - 60_000 }],
    ["a refresh token alone", "usable", { refreshToken: "r" }],
    ["an expiry that cannot be read", "usable", { accessToken: "a", expiresAt: "soon" }],
    // A copy written without its refresh token, past its expiry (Pi's xAI copy, 2026-11-10).
    ["an expired access-only login (epoch ms)", "expired", { accessToken: "a", expiresAt: Date.UTC(2026, 10, 10) }],
    ["an expired access-only login (epoch seconds)", "expired", { accessToken: "a", expiresAt: Math.floor((now - 60_000) / 1000) }],
    ["an expired access-only login (ISO date)", "expired", { accessToken: "a", expiresAt: "2026-11-30T21:08:25Z" }],
    ["an expired login with a blank refresh token", "expired", { accessToken: "a", refreshToken: " ", expiresAt: now - 1 }],
    ["no token at all", "empty", { expiresAt: now + 60_000 }],
    ["blank tokens", "empty", { accessToken: "", refreshToken: "" }],
  ])("reads %s as %s", (_label, expected, login) => {
    expect(savedLoginUsability(login, now)).toBe(expected);
  });
});
