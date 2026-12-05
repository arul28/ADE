/* @vitest-environment jsdom */

/**
 * The Accounts panel's contracts, not its pixels.
 *
 * Four things can silently break here and none of them are visual: a row that
 * stops joining its usage numbers to the right instance, a switch offered for a
 * fact that is not true (one account, or no five-hour window), a menu item
 * wired to the wrong store method, and an add-account sheet that declares
 * success without re-reading the registry. Those are what these cover.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderInstance, ProviderLoginStatus } from "../../../../../shared/types/providerInstances";
import type { UsageSnapshot } from "../../../../../shared/types";
import { ProviderAccountsPanel } from "./ProviderAccountsPanel";
import { claudeLoginEndText } from "./AccountCard";
import { providerAccounts, providerWhere, type ComputerRead, type SignInComputer } from "../computers/computerSignInsModel";
import { accountBalanceIssueRoute } from "../../../app/AccountBalanceIndicator";
import { SettingsMachineScopeProvider, settingsMachineScope } from "../../SettingsMachineScope";

function instance(overrides: Partial<ProviderInstance> & { id: string }): ProviderInstance {
  return {
    provider: "claude",
    label: overrides.id,
    configHome: `/home/${overrides.id}`,
    isDefault: false,
    createdAt: "2026-09-01T00:00:00.000Z",
    signedIn: true,
    ...overrides,
  };
}

const DEFAULT_INSTANCE = instance({
  id: "claude",
  label: "Personal",
  isDefault: true,
  account: { email: "arul@gmail.com", plan: "Max" },
});

const WORK_INSTANCE = instance({
  id: "claude-work",
  label: "Work",
  account: { email: "arul@acme.com", plan: "Team" },
  accentColor: "#5b93f5",
});

function snapshot(options?: { fiveHour?: boolean; nextPickInstanceId?: string }): UsageSnapshot {
  const fiveHour = options?.fiveHour ?? true;
  return {
    windows: [
      ...(fiveHour
        ? [
            {
              provider: "claude" as const,
              windowType: "five_hour" as const,
              accountId: "claude:claude",
              percentUsed: 85,
              resetsAt: "2026-09-18T12:00:00.000Z",
              resetsInMs: 1_000,
            },
            {
              provider: "claude" as const,
              windowType: "five_hour" as const,
              accountId: "claude:claude-work",
              percentUsed: 100,
              resetsAt: "2026-09-18T12:00:00.000Z",
              resetsInMs: 1_000,
            },
          ]
        : []),
      {
        provider: "claude" as const,
        windowType: "weekly" as const,
        accountId: "claude:claude",
        percentUsed: 72,
        resetsAt: "2026-09-22T12:00:00.000Z",
        resetsInMs: 2_000,
      },
      {
        provider: "claude" as const,
        windowType: "weekly" as const,
        accountId: "claude:claude-work",
        percentUsed: 92,
        resetsAt: "2026-09-22T12:00:00.000Z",
        resetsInMs: 2_000,
      },
    ],
    accounts: [
      { id: "claude:claude", provider: "claude", instanceId: "claude", machines: [] },
      { id: "claude:claude-work", provider: "claude", instanceId: "claude-work", machines: [] },
    ],
    pacing: {} as UsageSnapshot["pacing"],
    costs: [],
    extraUsage: [],
    lastPolledAt: "2026-09-18T10:00:00.000Z",
    errors: [],
    ...(options?.nextPickInstanceId
      ? { balanceNext: [{ provider: "claude" as const, instanceId: options.nextPickInstanceId }] }
      : {}),
  };
}

/** A sign-in the host reports, in the shape `providerInstances.loginStart` returns. */
function loginStatus(overrides: Partial<ProviderLoginStatus> = {}): ProviderLoginStatus {
  return {
    loginId: "login-1",
    instanceId: "claude-new",
    provider: "claude",
    state: "running",
    url: null,
    awaitingCode: false,
    output: "",
    startedAt: "2026-09-18T10:00:00.000Z",
    ...overrides,
  };
}

type Harness = {
  providerInstances: Record<string, ReturnType<typeof vi.fn>>;
};

function installBridge(options?: {
  instances?: ProviderInstance[];
  usage?: UsageSnapshot;
  smartBalance?: boolean;
}): Harness {
  const list = options?.instances ?? [DEFAULT_INSTANCE, WORK_INSTANCE];

  const providerInstances = {
    list: vi.fn().mockResolvedValue(list),
    create: vi.fn().mockResolvedValue({
      instance: instance({ id: "claude-new", label: "Work", signedIn: false }),
      loginCommand: { command: "claude", args: ["/login"], env: { CLAUDE_CONFIG_DIR: "/home/claude-new" } },
    }),
    remove: vi.fn().mockResolvedValue({ removed: true, configHome: "/home/claude-work" }),
    setDefault: vi.fn().mockResolvedValue(WORK_INSTANCE),
    setAccent: vi.fn().mockResolvedValue(WORK_INSTANCE),
    dismissReplaced: vi.fn().mockResolvedValue(WORK_INSTANCE),
    signOut: vi.fn().mockResolvedValue({ ...WORK_INSTANCE, signedIn: false }),
    getSettings: vi.fn().mockResolvedValue({
      smartBalance: options?.smartBalance ?? false,
      autoStartWindows: false,
    }),
    setSettings: vi.fn().mockResolvedValue({ smartBalance: true, autoStartWindows: false }),
    loginStart: vi.fn().mockResolvedValue(loginStatus()),
    loginStatus: vi.fn().mockResolvedValue(loginStatus()),
    loginSubmitCode: vi.fn().mockResolvedValue(loginStatus()),
    loginCancel: vi.fn().mockResolvedValue(loginStatus({ state: "cancelled" })),
    refresh: vi.fn().mockResolvedValue([
      instance({ id: "claude-new", label: "Work", signedIn: true, account: { email: "arul@acme.com" } }),
    ]),
  };

  (globalThis.window as unknown as { ade: unknown }).ade = {
    providerInstances,
    usage: {
      getSnapshot: vi.fn().mockResolvedValue(options?.usage ?? snapshot()),
      onUpdate: vi.fn(() => () => {}),
    },
    app: {
      onProjectBindingChanged: vi.fn(() => () => {}),
    },
  };

  return { providerInstances };
}

function renderPanel() {
  return render(<ProviderAccountsPanel provider="claude" providerLabel="Claude Code" />);
}

describe("ProviderAccountsPanel", () => {
  const originalAde = (globalThis.window as unknown as { ade: unknown }).ade;

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    cleanup();
    (globalThis.window as unknown as { ade: unknown }).ade = originalAde;
    vi.restoreAllMocks();
  });

  it("marks the account smart balance would use next while it is on", async () => {
    installBridge({ smartBalance: true, usage: snapshot({ nextPickInstanceId: "claude-work" }) });
    renderPanel();

    const work = await screen.findByRole("group", { name: "arul@acme.com account" });
    const personal = screen.getByRole("group", { name: "arul@gmail.com account" });

    expect(within(work).getByText("Next chat")).toBeTruthy();
    expect(within(personal).queryByText("Next chat")).toBeNull();
  });

  it("shows the picked machine's usage, not the tab's, when Settings names another machine", async () => {
    // The accounts come from the picked machine; numbers from the tab's own
    // machine put one computer's login under another's account card.
    const studio = {
      kind: "remote" as const,
      key: "studio",
      targetId: "studio",
      runtimeName: "Studio",
      projectId: "p1",
      rootPath: "/repo",
      displayName: "repo",
    };
    const studioUsage = snapshot();
    studioUsage.windows = studioUsage.windows.map((window) => ({
      ...window,
      // A reset in the past reads as full, which would hide the numbers.
      resetsAt: "2030-01-01T00:00:00.000Z",
      resetsInMs: 1_000_000_000,
      ...(window.windowType === "five_hour" && window.accountId === "claude:claude" ? { percentUsed: 10 } : {}),
    }));
    studioUsage.accounts = studioUsage.accounts!.map((account) => (
      account.id === "claude:claude" ? { ...account, email: "studio@example.com" } : account
    ));
    const laptopUsage = snapshot();
    laptopUsage.windows = laptopUsage.windows.map((window) => ({
      ...window,
      resetsAt: "2030-01-01T00:00:00.000Z",
      resetsInMs: 1_000_000_000,
      ...(window.windowType === "five_hour" && window.accountId === "claude:claude" ? { percentUsed: 90 } : {}),
    }));
    laptopUsage.accounts = laptopUsage.accounts!.map((account) => (
      account.id === "claude:claude" ? { ...account, email: "laptop@example.com" } : account
    ));
    // No registry email: the card falls back to the one the usage poll read,
    // which is how the picked machine's account names the card.
    installBridge({
      instances: [
        { ...DEFAULT_INSTANCE, account: undefined },
        { ...WORK_INSTANCE, account: undefined },
      ],
    });
    const ade = (globalThis.window as unknown as {
      ade: { usage: { getSnapshot: ReturnType<typeof vi.fn> } };
    }).ade;
    ade.usage.getSnapshot.mockImplementation(async (pin?: unknown) => (pin === studio ? studioUsage : laptopUsage));

    render(
      <SettingsMachineScopeProvider
        scope={settingsMachineScope({
          machineId: "studio",
          machineName: "Studio",
          target: { kind: "pinned", binding: studio },
          isThisMachine: false,
          isActiveBinding: false,
          online: true,
        })}
      >
        <ProviderAccountsPanel provider="claude" providerLabel="Claude Code" />
      </SettingsMachineScopeProvider>,
    );

    // The card is named by the email the picked machine's poll read.
    const personal = await screen.findByRole("group", { name: "studio@example.com account" });
    expect((await within(personal).findAllByText("studio@example.com")).length).toBeGreaterThan(0);
    expect(within(personal).queryByText("laptop@example.com")).toBeNull();
    // The reading is the picked machine's too (10% used, so 90% left).
    expect(within(personal).getByRole("button", { name: /90% left/ })).toBeTruthy();
  });

  it("says a signed-in account has no usage yet when it has no windows", async () => {
    const extra = instance({
      id: "claude-extra",
      label: "Extra",
      account: { email: "extra@example.com", plan: "Max" },
    });
    installBridge({ instances: [DEFAULT_INSTANCE, WORK_INSTANCE, extra] });
    renderPanel();

    expect(await screen.findByText("Accounts · 3")).toBeTruthy();
    const row = screen.getByRole("group", { name: "extra@example.com account" });
    expect(within(row).getByText("No usage yet")).toBeTruthy();
  });

  it("names the host's throttle instead of saying No usage yet", async () => {
    const throttled = snapshot();
    // The throttled account has no windows — that is why it has no numbers —
    // and the host recorded why. The healthy sibling keeps its meters.
    throttled.windows = throttled.windows.filter((window) => window.accountId !== "claude:claude");
    throttled.accounts = [
      {
        id: "claude:claude",
        provider: "claude",
        instanceId: "claude",
        machines: [],
        notice: { message: "Rate-limited", nextRetryAt: "2026-09-18T10:05:00.000Z" },
      },
      { id: "claude:claude-work", provider: "claude", instanceId: "claude-work", machines: [] },
    ];
    installBridge({ usage: throttled });
    renderPanel();

    const personal = await screen.findByRole("group", { name: "arul@gmail.com account" });
    expect(within(personal).getByText("Rate-limited — retrying")).toBeTruthy();
    expect(within(personal).queryByText("No usage yet")).toBeNull();

    // The healthy sibling is not named as throttled.
    const work = screen.getByRole("group", { name: "arul@acme.com account" });
    expect(within(work).queryByText("Rate-limited — retrying")).toBeNull();
  });

  it("offers a sign-in for an account whose config home has no login", async () => {
    installBridge({
      instances: [instance({ id: "claude", label: "Personal", isDefault: true, signedIn: false })],
    });
    renderPanel();

    // Before sign-in an account has no email, so that is what it is called.
    const row = await screen.findByRole("group", { name: "Not signed in account" });
    expect(within(row).getAllByText("Not signed in").length).toBeGreaterThan(0);
    expect(within(row).getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("hides smart balance until there are two accounts to balance", async () => {
    installBridge({ instances: [DEFAULT_INSTANCE] });
    renderPanel();

    expect(await screen.findByText("Accounts · 1")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Smart balance" })).toBeNull();
    // A five-hour window is still reported, so its switch stays.
    expect(screen.getByRole("switch", { name: "Auto-start 5-hour windows" })).toBeTruthy();
  });

  it("hides the auto-start switch when the provider reports no five-hour window", async () => {
    installBridge({ usage: snapshot({ fiveHour: false }) });
    renderPanel();

    expect(await screen.findByRole("switch", { name: "Smart balance" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Auto-start 5-hour windows" })).toBeNull();
  });

  it("writes the provider's settings when a header switch is flipped", async () => {
    const harness = installBridge();
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: "Smart balance" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(harness.providerInstances.setSettings).toHaveBeenCalledWith({
        provider: "claude",
        settings: { smartBalance: true },
      });
    });
  });

  it("selects an account when its row is clicked, turning smart balance off first", async () => {
    const harness = installBridge({ smartBalance: true });
    renderPanel();

    const work = await screen.findByRole("group", { name: "arul@acme.com account" });
    fireEvent.click(work);

    await waitFor(() => {
      expect(harness.providerInstances.setSettings).toHaveBeenCalledWith({
        provider: "claude",
        settings: { smartBalance: false },
      });
    });
    await waitFor(() => {
      expect(harness.providerInstances.setDefault).toHaveBeenCalledWith({ id: "claude-work" });
    });
  });

  it("cannot select an account whose saved login stopped working", async () => {
    const broken = instance({
      id: "claude-broken",
      label: "Broken",
      signedIn: false,
      loginBroken: true,
      account: { email: "arul@old.com" },
    });
    const harness = installBridge({ instances: [DEFAULT_INSTANCE, broken] });
    renderPanel();

    const row = await screen.findByRole("group", { name: "arul@old.com account" });
    expect(within(row).getByText("arul@old.com")).toBeTruthy();
    expect(within(row).getAllByText("Not signed in").length).toBeGreaterThan(0);
    expect(within(row).getByRole("button", { name: "Sign in" })).toBeTruthy();

    fireEvent.click(row);
    expect(harness.providerInstances.setDefault).not.toHaveBeenCalled();
    expect(harness.providerInstances.setSettings).not.toHaveBeenCalled();
  });

  it("dismisses a row menu on Escape and on a click elsewhere, and never stacks two", async () => {
    installBridge();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "arul@gmail.com account actions" }));
    expect(screen.getAllByRole("menu")).toHaveLength(1);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "arul@gmail.com account actions" }));
    expect(screen.getAllByRole("menu")).toHaveLength(1);

    // A second row's menu must replace the first, not sit on top of it.
    fireEvent.mouseDown(screen.getByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("button", { name: "arul@acme.com account actions" }));
    await waitFor(() => {
      expect(screen.getAllByRole("menu")).toHaveLength(1);
    });
    expect(screen.getByRole("menu", { name: "arul@acme.com account actions" })).toBeTruthy();

    fireEvent.mouseDown(document.body);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("shows the store's sentence without the Electron IPC wrapper around it", async () => {
    const harness = installBridge();
    harness.providerInstances.remove.mockRejectedValue(
      new Error(
        "Error invoking remote method 'ade.localRuntime.callAction': Error: The last account cannot be removed.",
      ),
    );
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "REMOVE" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The last account cannot be removed.");
    expect(alert.textContent).not.toContain("invoking remote method");
  });

  it.each([
    { name: "shows the new choice once the computer saved it", saved: true },
    // An older ADE on the target computer accepts a setting it does not know and saves nothing.
    { name: "says so when the computer did not save it", saved: false },
  ])("sets one account's main chat cache and $name", async ({ saved }) => {
    const harness = installBridge();
    if (saved) {
      harness.providerInstances.setSettings.mockImplementation(async (args: { settings: Record<string, unknown> }) => {
        harness.providerInstances.list.mockResolvedValue([DEFAULT_INSTANCE, { ...WORK_INSTANCE, ...args.settings }]);
        return { smartBalance: false, autoStartWindows: false };
      });
    }
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Main chat cache/ }));
    // Automatic is the default: ADE states no lifetime and Claude decides.
    expect(screen.getByRole("menuitemradio", { name: /^Automatic/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^1 hour/ }));

    await waitFor(() => {
      expect(harness.providerInstances.setSettings).toHaveBeenCalledWith(
        { provider: "claude", instanceId: "claude-work", settings: { mainPromptCacheTtl: "1h" } },
      );
    });
    if (saved) {
      fireEvent.click(screen.getByRole("button", { name: "arul@acme.com account actions" }));
      expect((await screen.findByRole("menuitem", { name: /Main chat cache/ })).textContent).toContain("1 hour");
      expect(screen.queryByText(/not saved/i)).toBeNull();
    } else {
      expect(await screen.findByText(/not saved/i)).toBeTruthy();
    }
  });

  it("sets one account's subagent cache and Auto-compact from its row menu", async () => {
    const harness = installBridge();
    const sentSettings = () => harness.providerInstances.setSettings.mock.calls.map((call) => call[0]);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Subagent cache/ }));
    // The page says which choice is active before the user picks.
    expect(screen.getByRole("menuitemradio", { name: /^5 minutes/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^1 hour/ }));

    await waitFor(() => {
      expect(sentSettings()).toContainEqual(
        { provider: "claude", instanceId: "claude-work", settings: { subagentPromptCacheTtl: "1h" } },
      );
    });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Auto-compact/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "Account compaction setting" }), { target: { value: "custom" } });

    await waitFor(() => {
      expect(sentSettings()).toContainEqual(
        { provider: "claude", instanceId: "claude-work", settings: { compaction: {} } },
      );
    });
  });

  it("confirms before removing, removes nothing when cancelled, and says when the sign-out was left undone", async () => {
    const harness = installBridge();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));

    expect(await screen.findByText("Remove account")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(harness.providerInstances.remove).not.toHaveBeenCalled();
    // The host signs a removed account out; it can fail without blocking the removal.
    harness.providerInstances.remove.mockResolvedValue({
      removed: true,
      configHome: "/home/claude-work",
      signOutError: "Sign-out failed: the provider CLI could not run.",
    });

    fireEvent.click(screen.getByRole("button", { name: "arul@acme.com account actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "REMOVE" }));

    await waitFor(() => {
      expect(harness.providerInstances.remove).toHaveBeenCalledWith({ id: "claude-work" });
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("arul@acme.com was removed");
    expect(alert.textContent).toContain("could not run");
  });

  it.each([
    { name: "a second account", id: "claude-work", label: "Work", isDefault: false, signOut: true, remove: true },
    // Its login is the terminal's own; the card stays, but it can be signed out.
    { name: "this computer's own login", id: "claude", label: "Personal", isDefault: false, signOut: true, remove: false },
    // New chats go to it, so it keeps its login until another account is the default.
    { name: "the default account", id: "claude-work", label: "Work", isDefault: true, signOut: false, remove: false },
  ])("offers cleanup actions on $name's card", async ({ id, label, isDefault, signOut, remove }) => {
    const card = instance({ id, label, isDefault, account: { email: `${id}@example.com` } });
    const other = instance({
      id: id === "claude" ? "claude-work" : "claude",
      label: id === "claude" ? "Work" : "Personal",
      isDefault: !isDefault,
      account: { email: "other@example.com" },
    });
    const harness = installBridge({ instances: [card, other] });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: `${id}@example.com account actions` }));
    expect(screen.queryByRole("menuitem", { name: "Remove" }) !== null).toBe(remove);
    const signOutItem = screen.queryByRole("menuitem", { name: "Sign out" });
    expect(signOutItem !== null).toBe(signOut);
    if (!signOutItem) return;

    fireEvent.click(signOutItem);
    fireEvent.click(await screen.findByRole("button", { name: "SIGN OUT" }));
    await waitFor(() => {
      expect(harness.providerInstances.signOut).toHaveBeenCalledWith({ id });
    });
    expect(harness.providerInstances.remove).not.toHaveBeenCalled();
  });

  it("creates the account, runs the host's sign-in, and reports the signed-in email", async () => {
    const harness = installBridge();
    harness.providerInstances.loginStart.mockResolvedValue(
      loginStatus({ state: "succeeded", email: "arul@acme.com" }),
    );
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    const sheet = await screen.findByRole("dialog", { name: "Add a Claude Code account" });
    expect(within(sheet).getByText("Your other accounts stay signed in")).toBeTruthy();

    const start = within(sheet).getByRole("button", { name: "Continue to sign-in" });
    // No name to type: the account shows as its email once signed in.
    expect(start.hasAttribute("disabled")).toBe(false);
    expect(within(sheet).queryByRole("textbox", { name: "Account label" })).toBeNull();
    fireEvent.click(start);

    await waitFor(() => {
      expect(harness.providerInstances.create).toHaveBeenCalledWith({ provider: "claude" });
    });
    await waitFor(() => {
      expect(harness.providerInstances.loginStart).toHaveBeenCalledWith({ id: "claude-new" });
    });

    expect(await screen.findByText("Signed in as arul@acme.com.")).toBeTruthy();
    await waitFor(() => {
      expect(harness.providerInstances.refresh).toHaveBeenCalledWith({
        provider: "claude",
        instanceId: "claude-new",
      });
    });
  });

  it("offers a retry when the host reports the login failed", async () => {
    const harness = installBridge();
    harness.providerInstances.loginStart.mockResolvedValue(
      loginStatus({ state: "failed", message: "The sign-in stopped (exit code 1)." }),
    );
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    const sheet = await screen.findByRole("dialog", { name: "Add a Claude Code account" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Continue to sign-in" }));

    expect(await screen.findByText("Sign-in did not complete.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("restarts the sign-in from the failed sheet without creating a second account", async () => {
    const harness = installBridge();
    harness.providerInstances.loginStart
      .mockResolvedValueOnce(loginStatus({ state: "failed", message: "No login was saved." }))
      .mockResolvedValueOnce(loginStatus({ state: "succeeded", email: "arul@acme.com" }));
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    const sheet = await screen.findByRole("dialog", { name: "Add a Claude Code account" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Continue to sign-in" }));

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(harness.providerInstances.loginStart).toHaveBeenCalledTimes(2);
    });
    expect(harness.providerInstances.loginStart).toHaveBeenLastCalledWith({ id: "claude-new" });
    expect(harness.providerInstances.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "into a copy of it", copyId: "claude-spare", base: false },
    // Re-signing the machine's own login would move the terminal's `claude` too.
    { name: "as a new account when the copy is the machine's own login", copyId: "claude", base: true },
  ])("signs a replaced login back in $name", async ({ copyId, base }) => {
    const owner = instance({
      id: "claude-work",
      label: "Work",
      isDefault: true,
      account: { email: "now@example.com" },
      replacedAccount: { email: "old@example.com", replacedAt: "2026-09-01T00:00:00.000Z" },
    });
    const copy = instance({
      id: copyId,
      label: base ? "Personal" : "Spare",
      account: { email: "now@example.com" },
      sameLoginAs: "claude-work",
    });
    const harness = installBridge({ instances: [copy, owner] });
    renderPanel();

    // The owner and its copy share the login, so both read as its email; the
    // owner is the one offering to sign the replaced login back in.
    const rows = await screen.findAllByRole("group", { name: "now@example.com account" });
    const row = rows.find((group) => within(group).queryByRole("button", { name: "Sign it back in" }));
    expect(row, "the owner card offers the sign-back-in").toBeTruthy();
    fireEvent.click(within(row!).getByRole("button", { name: "Sign it back in" }));

    if (base) {
      const sheet = await screen.findByRole("dialog", { name: "Add a Claude Code account" });
      // No name field any more: the sheet says which login it is for.
      expect(within(sheet).getByText(/Pick old@example\.com there/)).toBeTruthy();
      expect(within(sheet).queryByRole("textbox", { name: "Account label" })).toBeNull();
      expect(harness.providerInstances.loginStart).not.toHaveBeenCalled();
    } else {
      expect(await screen.findByRole("dialog", { name: "Sign in to now@example.com" })).toBeTruthy();
      await waitFor(() => {
        expect(harness.providerInstances.loginStart).toHaveBeenCalledWith({ id: "claude-spare" });
      });
    }
    expect(harness.providerInstances.create).not.toHaveBeenCalled();
  });

  it("reopens sign-in for an existing account without creating a new one", async () => {
    const harness = installBridge({
      instances: [instance({ id: "claude", label: "Personal", isDefault: true, signedIn: false })],
    });
    harness.providerInstances.loginStart.mockResolvedValue(
      loginStatus({ instanceId: "claude", state: "succeeded", email: "arul@gmail.com" }),
    );
    renderPanel();

    const row = await screen.findByRole("group", { name: "Not signed in account" });
    fireEvent.click(within(row).getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("dialog", { name: "Sign in to Claude Code" })).toBeTruthy();
    await waitFor(() => {
      expect(harness.providerInstances.loginStart).toHaveBeenCalledWith({ id: "claude" });
    });
    expect(harness.providerInstances.create).not.toHaveBeenCalled();
    expect(await screen.findByText("Signed in as arul@gmail.com.")).toBeTruthy();
  });

  it("renders nothing when the host has no provider account registry", async () => {
    (globalThis.window as unknown as { ade: unknown }).ade = {
      usage: { getSnapshot: vi.fn().mockResolvedValue(null), onUpdate: vi.fn(() => () => {}) },
      app: { onProjectBindingChanged: vi.fn(() => () => {}) },
    };
    const { container } = renderPanel();
    await waitFor(() => {
      expect(container.querySelector("section")).toBeNull();
    });
  });

  it("never shows 'Sign-in may have ended around...' on a working account, and shows it only on a signed-out account", async () => {
    const nowMs = Date.parse("2026-12-04T16:00:00.000Z");
    const pastIso = "2026-12-03T12:00:00.000Z";
    const futureIso = "2026-12-20T12:00:00.000Z";

    expect(claudeLoginEndText(pastIso, nowMs, false)).toBeNull();
    expect(claudeLoginEndText(futureIso, nowMs, false)).toMatch(/^Sign-in ends around /);
    expect(claudeLoginEndText(pastIso, nowMs, true)).toMatch(/^Sign-in may have ended around /);
    expect(claudeLoginEndText(futureIso, nowMs, true)).toBeNull();

    const workingWithPastDate = instance({
      id: "claude",
      label: "Primary",
      isDefault: true,
      signedIn: true,
      claudeLoginEndsAt: pastIso,
      account: { email: "working@example.com", plan: "Max" },
    });
    const brokenWithPastDate = instance({
      id: "claude-broken",
      label: "Broken",
      signedIn: false,
      loginBroken: true,
      claudeLoginEndsAt: pastIso,
      account: { email: "broken@example.com", plan: "Max" },
    });
    installBridge({ instances: [workingWithPastDate, brokenWithPastDate] });
    renderPanel();

    const workingCard = await screen.findByRole("group", { name: "working@example.com account" });
    const brokenCard = await screen.findByRole("group", { name: "broken@example.com account" });
    expect(within(workingCard).queryByText(/Sign-in may have ended around/)).toBeNull();
    expect(within(brokenCard).getByText(/Sign-in may have ended around/)).toBeTruthy();
  });

  it("shows 'Not signed in' warning and Sign in button even when another computer provides live usage bars", async () => {
    const brokenPrimary = instance({
      id: "claude",
      label: "Primary",
      isDefault: true,
      signedIn: false,
      loginBroken: true,
      account: { email: "primary@example.com", plan: "Max" },
    });
    const usageSnap: UsageSnapshot = {
      windows: [{
        provider: "claude",
        accountId: "claude:claude",
        windowType: "five_hour",
        percentUsed: 32,
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
        resetsInMs: 3_600_000,
      }],
      accounts: [{
        id: "claude:claude",
        provider: "claude",
        instanceId: "claude",
        email: "primary@example.com",
        login: "signed_out",
        machines: [{ label: "Mac Studio" }],
        readingFrom: { machineKey: "studio", label: "Mac Studio" },
      }],
      pacing: {} as UsageSnapshot["pacing"],
      costs: [],
      extraUsage: [],
      lastPolledAt: new Date().toISOString(),
      errors: [],
    };
    installBridge({ instances: [brokenPrimary], usage: usageSnap });
    renderPanel();

    const card = await screen.findByRole("group", { name: "primary@example.com account" });
    expect(within(card).getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(within(card).getByText("Not signed in")).toBeTruthy();
    expect(within(card).getByText("On Mac Studio")).toBeTruthy();
  });

  it("focuses the targeted signed-out account card's Sign in button when opened from the top-bar chip", async () => {
    const broken = instance({
      id: "claude-second",
      label: "Second",
      signedIn: false,
      loginBroken: true,
      account: { email: "second@example.com" },
    });
    installBridge({ instances: [DEFAULT_INSTANCE, broken] });
    const onFocusHandled = vi.fn();

    render(
      <ProviderAccountsPanel
        provider="claude"
        providerLabel="Claude Code"
        focusInstanceId="claude-second"
        onFocusHandled={onFocusHandled}
      />,
    );

    const card = await screen.findByRole("group", { name: "second@example.com account" });
    const signInButton = within(card).getByRole("button", { name: "Sign in" });
    await waitFor(() => {
      expect(onFocusHandled).toHaveBeenCalledTimes(1);
    });
    expect(document.activeElement).toBe(signInButton);
    expect(accountBalanceIssueRoute({
      provider: "claude",
      kind: "signed_out",
      title: "Claude signed out: second@example.com",
      detail: "detail",
      instanceIds: ["claude-second"],
      at: new Date().toISOString(),
    }, "local")).toBe("/settings?tab=agents&machine=local&account=claude-second#ai-provider-claude");
  });

  it("omits a computer with a broken login from the account card's signed-in computer list", () => {
    const macbook: SignInComputer = {
      id: "local",
      name: "MacBook",
      kind: "this",
      online: true,
      lastSeenAt: null,
      machineKey: "mb",
      platform: "mac",
    };
    const studio: SignInComputer = {
      id: "studio",
      name: "Mac Studio",
      kind: "own",
      online: true,
      lastSeenAt: null,
      machineKey: "ms",
      platform: "mac",
    };
    const emptyStatus = {
      thisComputer: { capture: "on" as const, reason: null, message: null, label: null, cloudComputer: false, lastPassAt: null },
      cloud: { enabled: false, inUse: {}, claude: { smartBalance: false } },
      providers: [],
      signIns: [],
      applied: null,
      claudePasses: [],
      offHere: [],
      codexAccounts: [],
    };
    const reads = new Map<string, ComputerRead>([
      ["local", {
        state: "ok",
        status: emptyStatus,
        instances: [
          instance({ id: "claude", isDefault: true, signedIn: false, loginBroken: true, account: { email: "primary@example.com" } }),
          instance({ id: "work", signedIn: false, loginBroken: true, account: { email: "second@example.com" } }),
        ],
      }],
      ["studio", {
        state: "ok",
        status: emptyStatus,
        instances: [
          instance({ id: "claude", isDefault: true, signedIn: true, account: { email: "primary@example.com" } }),
        ],
      }],
    ]);

    const result = providerAccounts({
      provider: "claude",
      computers: [macbook, studio],
      reads,
      account: null,
      names: () => "Mac Studio",
      now: Date.now(),
      live: null,
    });

    const primary = result.accounts.find((entry) => entry.title === "primary@example.com");
    expect(primary?.places.map((p) => p.computer.id)).toEqual(["studio"]);
    expect(result.accounts.find((entry) => entry.title === "second@example.com")).toBeUndefined();
    expect(result.gaps).toEqual([
      expect.objectContaining({
        kind: "ended",
        label: "Needs a new sign-in",
        computers: [expect.objectContaining({ computer: macbook })],
      }),
    ]);
  });

  it("keeps Needs a new sign-in visible when a computer has both a working account and a broken one, without stripping it from providerWhere", () => {
    const macbook: SignInComputer = {
      id: "local",
      kind: "this",
      name: "MacBook Pro",
      online: true,
      lastSeenAt: null,
      machineKey: "mbp",
      platform: "mac",
    };
    const studio: SignInComputer = {
      id: "studio",
      kind: "own",
      name: "Mac Studio",
      online: true,
      lastSeenAt: null,
      machineKey: "ms",
      platform: "mac",
    };
    const emptyStatus = {
      thisComputer: { capture: "on" as const, reason: null, message: null, label: null, cloudComputer: false, lastPassAt: null },
      cloud: { enabled: false, inUse: {}, claude: { smartBalance: false } },
      providers: [],
      signIns: [],
      applied: null,
      claudePasses: [],
      offHere: [],
      codexAccounts: [],
    };
    const reads = new Map<string, ComputerRead>([
      ["local", {
        state: "ok",
        status: emptyStatus,
        instances: [
          instance({ id: "claude", isDefault: true, signedIn: true, account: { email: "working@example.com" } }),
          instance({ id: "work", signedIn: false, loginBroken: true, account: { email: "broken@example.com" } }),
        ],
      }],
      ["studio", {
        state: "ok",
        status: emptyStatus,
        instances: [
          instance({ id: "work", signedIn: true, account: { email: "broken@example.com" } }),
        ],
      }],
    ]);

    const result = providerAccounts({
      provider: "claude",
      computers: [macbook, studio],
      reads,
      account: null,
      names: () => "Mac Studio",
      now: Date.now(),
      live: { signedIn: true, account: "working@example.com" },
    });

    expect(result.accounts.find((entry) => entry.title === "working@example.com")?.places.map((p) => p.computer.id)).toEqual(["local"]);
    expect(result.accounts.find((entry) => entry.title === "broken@example.com")?.places.map((p) => p.computer.id)).toEqual(["studio"]);
    expect(result.gaps).toEqual([
      expect.objectContaining({
        kind: "ended",
        label: "Needs a new sign-in",
        computers: [expect.objectContaining({ computer: macbook })],
      }),
    ]);
    const where = providerWhere(result, [macbook, studio]);
    expect(where.ended).toBe(false);
    expect(where.computers.map((c) => c.id)).toEqual(["local", "studio"]);
  });
});
