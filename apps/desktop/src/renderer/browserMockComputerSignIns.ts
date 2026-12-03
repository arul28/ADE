/**
 * The browser preview's "where" screens (Settings › Providers › a provider's
 * accounts and the computers each one is on, Settings › Machines › a computer's "On this computer"):
 * the person's own computers, each with its own sign-ins. Fake data only: no
 * real token, email or key.
 *
 * `?mockSignIns=on&mockWhere=1` turns it on (it builds on the sign-ins mock,
 * which gives the account's sign-ins, DAEX Cloud and its Claude passes).
 * Without `mockWhere` nothing here runs.
 *
 * The computers: This computer (Mac Studio), MacBook (online), Work server
 * (online, Windows, its own work account for Codex, Cursor and Claude, and its
 * own GitHub CLI login) and Old PC (offline for 3 days, with an OpenCode
 * sign-in it saved to the account). They replace the preview's other machines.
 * Claude, Codex and Copilot are signed in here, with a few sample models.
 */
import type { ProviderInstance } from "../shared/types/providerInstances";
import type {
  ProviderLoginLocalState,
  ProviderLoginProvider,
  ProviderLoginProviderStatus,
  ProviderLoginSignIn,
  ProviderLoginStatus,
} from "../shared/types/providerLogins";
import type { PasswordItemSummary, PasswordsStatus } from "../shared/types/passwords";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

function flag(name: string): boolean {
  try {
    return new URLSearchParams(window.location.search).get(name) != null;
  } catch {
    return false;
  }
}

type MockComputer = { id: string; name: string; machineKey: string; deviceId: string; arch: string; platform: string; online: boolean; lastSeenAt: number };

const COMPUTERS: readonly MockComputer[] = [
  { id: "mock-macbook", name: "MacBook", machineKey: "mk_macbook", deviceId: "dev_macbook", arch: "darwin-arm64", platform: "darwin", online: true, lastSeenAt: Date.now() - 60_000 },
  { id: "mock-work-server", name: "Work server", machineKey: "mk_work_server", deviceId: "dev_work_server", arch: "win32-x64", platform: "win32", online: true, lastSeenAt: Date.now() - 30_000 },
  { id: "mock-old-pc", name: "Old PC", machineKey: "mk_old_pc", deviceId: "dev_old_pc", arch: "win32-x64", platform: "win32", online: false, lastSeenAt: Date.now() - 3 * DAY },
];

const THIS_KEY = "mk_studio";

/** The base mock's origins carry no machine key; the account's list names them by it. */
const ORIGIN_KEYS: Record<string, string> = { "Mac Studio": THIS_KEY, MacBook: "mk_macbook" };

function extraSignIns(): ProviderLoginSignIn[] {
  const now = Date.now();
  const origin = (computer: MockComputer) => ({ label: computer.name, machineKey: computer.machineKey, platform: computer.platform, thisComputer: false });
  const work = COMPUTERS[1]!;
  const old = COMPUTERS[2]!;
  const base = { class: "renewing" as const, capturedAt: iso(now - 9 * DAY), renewedAt: null, renewedBy: null, expiresAt: null, onForCloud: true, inUseOnCloud: false };
  return [
    { ...base, key: "codex/work-server.default", provider: "codex", slot: "default", origin: origin(work), account: { email: "work@company.example", id: "ws-team" } },
    { ...base, key: "cursor/work-server.default", provider: "cursor", slot: "default", class: "fixed", origin: origin(work), account: { email: "work@company.example", id: null } },
    { ...base, key: "opencode/old-pc.default", provider: "opencode", slot: "default", origin: origin(old), account: { email: "ada@example.com", id: null } },
  ];
}

/** The account's sign-ins as `viewer` sees them: every origin keyed, `thisComputer` from its side. */
function accountSignIns(base: ProviderLoginSignIn[], viewerKey: string): ProviderLoginSignIn[] {
  return [...base, ...extraSignIns()].map((signIn) => {
    const machineKey = signIn.origin.machineKey ?? ORIGIN_KEYS[signIn.origin.label] ?? undefined;
    // The preview's own Codex account (its usage) is dev@example.com.
    const account = signIn.provider === "codex" && machineKey === THIS_KEY ? { email: "dev@example.com", id: null } : signIn.account;
    return { ...signIn, account, origin: { ...signIn.origin, ...(machineKey ? { machineKey } : {}), thisComputer: machineKey === viewerKey } };
  });
}

type Local = { state: ProviderLoginLocalState; key: string | null };

const LOCALS: Record<string, Partial<Record<ProviderLoginProvider, Local>>> = {
  [THIS_KEY]: {
    cursor: { state: "from_account", key: "cursor/macbook.default" },
    kimi: { state: "from_account", key: "kimi/macbook.default" },
    devin: { state: "from_account", key: "devin/macbook.default" },
    opencode: { state: "from_account", key: "opencode/old-pc.default" },
    antigravity: { state: "os_store", key: null },
  },
  mk_macbook: {
    grok: { state: "captured", key: "grok/macbook.default" },
    cursor: { state: "captured", key: "cursor/macbook.default" },
    kimi: { state: "captured", key: "kimi/macbook.default" },
    devin: { state: "captured", key: "devin/macbook.default" },
    qwen: { state: "captured", key: "qwen/macbook.default" },
    pi: { state: "captured", key: "pi/macbook.xai" },
    codex: { state: "from_account", key: "codex/mac-studio.default" },
    opencode: { state: "from_account", key: "opencode/old-pc.default" },
    droid: { state: "not_signed_in", key: null },
    copilot: { state: "not_checked", key: null },
    antigravity: { state: "not_signed_in", key: null },
  },
  mk_work_server: {
    codex: { state: "captured", key: "codex/work-server.default" },
    cursor: { state: "captured", key: "cursor/work-server.default" },
    grok: { state: "from_account", key: "grok/mac-studio.default" },
    kimi: { state: "from_account", key: "kimi/macbook.default" },
    qwen: { state: "from_account", key: "qwen/macbook.default" },
    devin: { state: "not_signed_in", key: null },
    droid: { state: "not_signed_in", key: null },
    pi: { state: "not_signed_in", key: null },
    opencode: { state: "not_signed_in", key: null },
    copilot: { state: "not_checked", key: null },
    antigravity: { state: "os_store", key: null },
  },
};

function rowsFor(base: ProviderLoginProviderStatus[], machineKey: string): ProviderLoginProviderStatus[] {
  const locals = LOCALS[machineKey] ?? {};
  return base.map((row) => {
    // As the brain answers: a provider it never copies (Muse) is not looked at.
    const local: Local | undefined = row.carry === "carried" ? locals[row.provider] : { state: "not_checked", key: null };
    const next: ProviderLoginProviderStatus = local ? { ...row, local: { ...local } } : row;
    if (row.provider !== "copilot" || machineKey === THIS_KEY) return next;
    // MacBook has no GitHub CLI login; Work server has one, never turned on there.
    return machineKey === "mk_work_server"
      ? { ...next, ghCli: { present: true, user: "ada-work", allowed: false, canAllow: true } }
      : { ...next, ghCli: { present: false, user: null, allowed: false, canAllow: true } };
  });
}

function targetOf(pin: unknown): MockComputer | null {
  if (!pin || typeof pin !== "object") return null;
  const targetId = (pin as { kind?: string; targetId?: string }).kind === "remote" ? (pin as { targetId?: string }).targetId : null;
  return COMPUTERS.find((computer) => computer.id === targetId) ?? null;
}

function target(computer: MockComputer) {
  return {
    id: computer.id,
    name: computer.name,
    hostname: `${computer.id}.local`,
    transport: "paired" as const,
    pairedMachine: { hostIdentity: computer.id, machineKey: computer.machineKey },
    sshUser: null,
    port: null,
    sshKeyPath: null,
    lastSeenArch: computer.arch,
    runtimeBinaryVersion: "0.0.0-browser",
    lastConnectedAt: computer.lastSeenAt,
  };
}

function connection(computer: MockComputer, repo: { rootPath: string; displayName: string; gitOriginUrl: string } | null) {
  return {
    target: target(computer),
    state: computer.online ? "connected" : "idle",
    arch: computer.arch,
    version: "0.0.0-browser",
    route: computer.online ? { kind: "tailnet", endpoint: "100.64.0.9" } : null,
    capabilities: computer.online ? { projects: true } : null,
    projects: repo ? [{ projectId: `mock-project-${computer.id}`, addedAt: Date.now() - 30 * DAY, lastOpenedAt: Date.now() - DAY, ...repo }] : [],
    lastError: null,
    lastAttemptedAt: computer.lastSeenAt,
    connectedAt: computer.online ? Date.now() - 3_600_000 : null,
  };
}

function accountOf(provider: "claude" | "codex", email: string, plan: string): ProviderInstance {
  return { id: provider, provider, label: email, configHome: `~/.${provider}`, isDefault: true, createdAt: iso(Date.now() - 60 * DAY), account: { email, plan }, signedIn: true };
}

const SAMPLE_MODELS: Record<string, Array<{ id: string; label: string }>> = {
  claude: [["claude-opus-5-5", "Claude Opus 5.5"], ["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-haiku-5-5", "Claude Haiku 5.5"]].map(([id, label]) => ({ id: id!, label: label! })),
  codex: [["gpt-6.2-sol", "GPT-6.2 Sol"], ["gpt-6.2-astra", "GPT-6.2 Astra"], ["gpt-6-luna", "GPT-6 Luna"]].map(([id, label]) => ({ id: id!, label: label! })),
  copilot: [["gpt-6.2-sol", "GPT-6.2 Sol"], ["claude-sonnet-5-5", "Claude Sonnet 5.5"]].map(([id, label]) => ({ id: id!, label: label! })),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyBrowserMockComputerSignIns(ade: any): void {
  if (!flag("mockWhere") || !ade?.providerLogins?.status) return;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const baseStatus = ade.providerLogins.status;
  ade.providerLogins.status = async (args: unknown, pin?: unknown): Promise<ProviderLoginStatus> => {
    const computer = targetOf(pin);
    const status: ProviderLoginStatus = await baseStatus(args, computer ? null : pin);
    if (status.thisComputer.cloudComputer) return status;
    if (!computer) return { ...status, signIns: accountSignIns(status.signIns, THIS_KEY), providers: rowsFor(status.providers, THIS_KEY) };
    if (!computer.online) throw new Error(`${computer.name} is offline`);
    await wait(computer.id === "mock-work-server" ? 900 : 400);
    return {
      ...status,
      thisComputer: { ...status.thisComputer, label: computer.name },
      signIns: accountSignIns(status.signIns, computer.machineKey),
      providers: rowsFor(status.providers, computer.machineKey),
      claudePasses: status.claudePasses,
    };
  };

  const instances = ade.providerInstances;
  if (instances?.list) {
    const baseList = instances.list;
    instances.list = async (args?: { provider?: string }, pin?: unknown) => {
      const computer = targetOf(pin);
      if (!computer) return baseList(args, pin);
      await wait(300);
      const work = computer.id === "mock-work-server";
      return [
        accountOf("claude", work ? "work@company.example" : "ada@example.com", "max"),
        accountOf("codex", work ? "work@company.example" : "dev@example.com", "pro"),
      ].filter((account) => !args?.provider || account.provider === args.provider);
    };
  }

  if (ade.ai?.getStatus) {
    const baseAi = ade.ai.getStatus;
    ade.ai.getStatus = async (...args: unknown[]) => {
      const status = await baseAi(...args);
      const signedIn = { authAvailable: true, runtimeAvailable: true, runtimeDetected: true, signInState: "signed-in" };
      return {
        ...status,
        availableProviders: {
          ...status.availableProviders,
          claude: { ...status.availableProviders?.claude, auth: { ready: true, mode: "subscription", detail: "Claude Max" } },
          codex: true,
          copilot: true,
        },
        providerConnections: {
          ...status.providerConnections,
          codex: { ...status.providerConnections?.codex, ...signedIn, blocker: null },
          claude: { ...status.providerConnections?.claude, ...signedIn, blocker: null },
          copilot: { ...status.providerConnections?.copilot, ...signedIn, blocker: null },
        },
        models: { ...status.models, ...SAMPLE_MODELS },
      };
    };
  }

  const passwords = ade.passwords;
  if (passwords?.list && passwords?.status) {
    const baseList = passwords.list;
    const baseStatusRead = passwords.status;
    passwords.status = async (args?: unknown, pin?: unknown): Promise<PasswordsStatus> => {
      const computer = targetOf(pin);
      const status: PasswordsStatus = await baseStatusRead(args);
      // MacBook keeps Passwords off.
      return computer?.id === "mock-macbook" ? { ...status, enabled: false, itemCount: null } : status;
    };
    passwords.list = async (args?: unknown, pin?: unknown): Promise<PasswordItemSummary[]> => {
      const computer = targetOf(pin);
      const items: PasswordItemSummary[] = await baseList(args);
      if (!computer) return items;
      if (computer.id === "mock-macbook") return [];
      return [
        ...items.filter((item) => !item.deviceOnly),
        { id: "pw-secret-work-internal", kind: "secret", title: "INTERNAL_API_TOKEN", sites: [], username: null, hasPassword: true, hasTotp: false, projectScope: null, deviceOnly: true, updatedAt: iso(Date.now() - 2 * DAY) },
      ];
    };
  }

  // The account's MCP servers (one switched off for everyone), unless the preview saved its own.
  const settings = ade.accountSettings;
  if (settings?.get) {
    const baseGet = settings.get;
    settings.get = async (args: { scope: string; key: string }) => {
      const row = await baseGet(args);
      if (args.scope !== "all" || args.key !== "mcp.servers" || row?.value !== undefined) return row;
      return {
        ok: true as const,
        value: [
          { name: "github", transport: "http", url: "https://api.githubcopilot.com/mcp/", headerNames: ["Authorization"], enabled: true },
          { name: "linear", transport: "sse", url: "https://mcp.linear.app/sse", enabled: true },
          { name: "filesystem", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"], enabled: true },
          { name: "old-search", transport: "stdio", command: "old-search-mcp", enabled: false },
        ],
      };
    };
  }

  // The account's computers, for "last seen" and the key match.
  const account = ade.account;
  if (account?.listMachines) {
    const baseMachines = account.listMachines;
    account.listMachines = async (...rest: unknown[]) => {
      const result = await baseMachines(...rest);
      if (result?.state !== "ok") return result;
      const mine = COMPUTERS.map((computer) => ({
        machineKey: computer.machineKey,
        deviceId: computer.deviceId,
        name: computer.name,
        platform: computer.platform,
        deviceType: "desktop",
        reachableEndpoints: [],
        lastSeenAt: computer.lastSeenAt,
        online: computer.online,
      }));
      return { ...result, machines: [...result.machines.filter((machine: { machineKey: string }) => machine.machineKey === THIS_KEY), ...mine] };
    };
  }

  // These computers replace the preview's other machines; the sign-ins mock's
  // cloud computers (`mock-cloud-*`) stay.
  const remote = ade.remoteRuntime;
  if (remote) {
    const repo = { rootPath: "/home/ade/ADE", displayName: "ADE", gitOriginUrl: "git@github.com:acme-labs/acme-shop.git" };
    const isCloud = (id: unknown) => typeof id === "string" && id.startsWith("mock-cloud");
    const baseTargets = remote.listTargets;
    remote.listTargets = async () => [
      ...COMPUTERS.map(target),
      ...((await baseTargets?.()) ?? []).filter((entry: { id?: string }) => isCloud(entry.id)),
    ];
    const baseSnapshot = remote.getConnectionSnapshot;
    remote.getConnectionSnapshot = async () => {
      const snapshot = (await baseSnapshot?.()) ?? { connections: [], connectedCount: 0, updatedAt: Date.now() };
      const cloud = snapshot.connections.filter((entry: { target?: { id?: string } }) => isCloud(entry.target?.id));
      const connections = [...COMPUTERS.map((computer) => connection(computer, repo)), ...cloud];
      return {
        ...snapshot,
        connections,
        connectedCount: connections.filter((entry: { state?: string }) => entry.state === "connected").length,
      };
    };
  }
}
