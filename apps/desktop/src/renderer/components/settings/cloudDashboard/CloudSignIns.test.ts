import { describe, expect, it } from "vitest";
import { describeCloudGithubSignIn } from "./CloudSignIns";

describe("describeCloudGithubSignIn", () => {
  it("reports the real cloud GitHub sign-in state and points to Settings › Integrations › GitHub", () => {
    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: true, appNeedsReauth: false, appLogin: "ada",
      vaultLoaded: true, ghCli: true, pat: false,
    })).toMatchObject({ ready: true, tone: "ok", detail: expect.stringContaining("@ada and GitHub CLI") });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: true, appNeedsReauth: false, appLogin: "ada",
      vaultLoaded: true, ghCli: false, pat: false,
    })).toMatchObject({ ready: true, tone: "ok", detail: expect.stringContaining("Settings › Integrations › GitHub") });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: false, appNeedsReauth: true, appLogin: null,
      vaultLoaded: true, ghCli: false, pat: true,
    })).toMatchObject({ ready: true, tone: "warn", detail: expect.stringContaining("using shared token") });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: false, appNeedsReauth: true, appLogin: null,
      vaultLoaded: true, ghCli: false, pat: false,
    })).toMatchObject({ ready: false, tone: "warn", detail: expect.stringContaining("Reconnect in Settings › Integrations › GitHub") });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: false, appNeedsReauth: false, appLogin: null,
      vaultLoaded: true, ghCli: true, pat: false,
    })).toMatchObject({ ready: true, tone: "ok", detail: expect.stringContaining("shared GitHub CLI") });

    expect(describeCloudGithubSignIn({
      appLoaded: false, appConnected: false, appNeedsReauth: false, appLogin: null,
      vaultLoaded: false, ghCli: false, pat: false,
    })).toMatchObject({ ready: false, tone: "neutral", detail: "Checking GitHub…" });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: false, appNeedsReauth: false, appLogin: null,
      appUnreadable: true, vaultLoaded: true, vaultAvailable: false, ghCli: false, pat: false,
    })).toMatchObject({ ready: false, tone: "neutral", detail: expect.stringContaining("Couldn't check GitHub") });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: false, appNeedsReauth: false, appLogin: null,
      vaultLoaded: true, vaultAvailable: false, ghCli: false, pat: false,
    })).toMatchObject({ ready: false, tone: "neutral", detail: expect.stringContaining("GitHub App not connected") });

    expect(describeCloudGithubSignIn({
      appLoaded: true, appConnected: false, appNeedsReauth: false, appLogin: null,
      vaultLoaded: true, ghCli: false, pat: false,
    })).toMatchObject({ ready: false, tone: "warn", detail: expect.stringContaining("Not connected") });
  });
});
