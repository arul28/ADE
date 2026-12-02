/**
 * Browser preview of the session tool-use marks (`shared/sessionToolUse.ts`):
 * the Work rows, the chat header and the CLI header. Fake data only.
 *
 * `?mockToolUse=1` turns it on. Without the flag nothing here runs.
 *  - The first chat runs a turn that uses the browser and runs commands on
 *    "Studio Mac", and it holds the iOS Simulator and the cloud iPhone.
 *  - The second chat holds the Android emulator and an extra simulator and,
 *    in its running turn, used the Mac desktop, App Control, the browser and
 *    "Studio Mac": six marks, so its row and its header fold into "+N".
 *  - The third chat used the browser in a turn that has ended: no mark.
 *  - The fourth chat drives a Windows desktop and works on a Linux machine.
 * `?mockToolUse=phone-free`: the phone is on and no chat holds it, so the
 * top bar shows it.
 * Stop on the phone's sheet ends the phone and drops its mark, as a brain does.
 */

type AnyApi = Record<string, any>;

function scenario(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("mockToolUse");
  } catch {
    return null;
  }
}

function isChatRow(row: any): boolean {
  return typeof row?.toolType === "string" && /-chat$/.test(row.toolType);
}

export function applyBrowserMockToolUse(api: AnyApi, deps: { sessions: any[] }): void {
  const which = scenario();
  if (!which) return;
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const turnStart = iso(now - 120_000);
  const studio = { machineKey: "mk_studio_mac", machineName: "Studio Mac", machinePlatform: "darwin" };
  const chats = deps.sessions.filter(isChatRow).slice(0, 4);
  const [first, second, third, fourth] = chats;
  const phoneHolder = which === "phone-free" ? null : first?.id ?? null;

  const uses = new Map<string, any[]>();
  if (first) {
    uses.set(first.id, [
      { tool: "ios-simulator", target: "iPhone 17 Pro", since: iso(now - 600_000), lastUsedAt: iso(now - 30_000), held: true },
      { tool: "browser", since: iso(now - 90_000), lastUsedAt: iso(now - 20_000), held: false },
      ...(phoneHolder ? [{ tool: "cloud-iphone", since: iso(now - 300_000), lastUsedAt: iso(now - 10_000), held: true }] : []),
      { tool: "machine", ...studio, since: iso(now - 80_000), lastUsedAt: iso(now - 15_000), held: false },
    ]);
    first.remoteWork = [{
      ...studio,
      projectId: "mock-project-studio",
      projectRootPath: "/Users/mock/Projects/ADE",
      terminalIds: [],
      workCopyLaneId: null,
      usesSimulator: false,
      lastStartedAt: iso(now - 15_000),
    }];
  }
  if (second) {
    uses.set(second.id, [
      { tool: "ios-simulator", target: "iPad Air 13-inch", since: iso(now - 950_000), lastUsedAt: iso(now - 450_000), held: true },
      { tool: "android-emulator", target: "Pixel 9 Pro", since: iso(now - 900_000), lastUsedAt: iso(now - 400_000), held: true },
      { tool: "desktop", desktopKind: "mac", since: iso(now - 100_000), lastUsedAt: iso(now - 40_000), held: false },
      { tool: "app-control", since: iso(now - 70_000), lastUsedAt: iso(now - 35_000), held: false },
      { tool: "browser", since: iso(now - 60_000), lastUsedAt: iso(now - 5_000), held: false },
      { tool: "machine", ...studio, since: iso(now - 50_000), lastUsedAt: iso(now - 25_000), held: false },
    ]);
  }
  if (third) {
    // Used in a turn that ended: the row's own state darkens it.
    uses.set(third.id, [{ tool: "browser", since: iso(now - 4_000_000), lastUsedAt: iso(now - 3_900_000), held: false }]);
  }
  if (fourth) {
    uses.set(fourth.id, [
      { tool: "desktop", desktopKind: "windows", since: iso(now - 200_000), lastUsedAt: iso(now - 12_000), held: true },
      { tool: "machine", machineKey: "mk_build_box", machineName: "Build box", machinePlatform: "linux", since: iso(now - 90_000), lastUsedAt: iso(now - 8_000), held: false },
    ]);
  }
  for (const row of chats) {
    row.toolUse = uses.get(row.id) ?? [];
    const runs = row !== third;
    row.status = "running";
    row.endedAt = null;
    row.runtimeState = runs ? "running" : "idle";
    row.currentTurnStartedAt = runs ? turnStart : null;
  }

  // The chat header reads the chat's summary: the same record, and its turn.
  const chat = api.agentChat ?? {};
  const withMarks = (summary: any) => {
    const row = summary ? chats.find((entry) => entry.id === summary.sessionId) : null;
    if (!row) return summary;
    const runs = row.runtimeState === "running";
    return {
      ...summary,
      toolUse: row.toolUse,
      remoteWork: row.remoteWork ?? summary.remoteWork,
      status: runs ? "active" : "idle",
      currentTurnStartedAt: runs ? turnStart : null,
    };
  };
  // Stop pushes the holder's row and header, as a brain's session change and meta update do.
  const sessionListeners = new Set<(event: { sessionId: string; reason: "meta-updated" }) => void>();
  const chatListeners = new Set<(envelope: any) => void>();
  const sessions = api.sessions ?? {};
  api.sessions = {
    ...sessions,
    onChanged: (listener: (event: { sessionId: string; reason: "meta-updated" }) => void, ...rest: unknown[]) => {
      sessionListeners.add(listener);
      const off = sessions.onChanged?.(listener, ...rest);
      return () => {
        sessionListeners.delete(listener);
        off?.();
      };
    },
  };
  api.agentChat = {
    ...chat,
    onEvent: (listener: (envelope: any) => void, ...rest: unknown[]) => {
      chatListeners.add(listener);
      const off = chat.onEvent?.(listener, ...rest);
      return () => {
        chatListeners.delete(listener);
        off?.();
      };
    },
    getSummary: async (args: any) => withMarks(await chat.getSummary?.(args)),
    list: async (args: any) => {
      const listed = await chat.list?.(args);
      return Array.isArray(listed) ? listed.map(withMarks) : listed;
    },
  };

  // The account's cloud iPhone, on for 25 minutes.
  const phone: AnyApi = {
    access: "on",
    minutes: { included: 300, used: 58, left: 242 },
    phone: { id: "mock-phone-1", state: "ready", device: "iphone", readyAt: now - 25 * 60_000, queueUntil: null, endReason: null, stopNotice: null },
    capabilities: [],
    supported: true,
    reason: null,
    lastActivityAt: now - 10_000,
    chatSessionId: phoneHolder,
  };
  const holderRow = phoneHolder ? chats.find((row) => row.id === phoneHolder) ?? null : null;
  api.cloudPhone = {
    ...(api.cloudPhone ?? {}),
    status: async () => ({ ...phone }),
    stop: async () => {
      if (phone.phone?.state === "ended") return { stopped: false };
      phone.phone = { ...phone.phone, state: "ended", endReason: "stopped", stopNotice: null };
      phone.chatSessionId = null;
      phone.lastActivityAt = null;
      if (holderRow) {
        holderRow.toolUse = (holderRow.toolUse ?? []).filter((use: any) => use.tool !== "cloud-iphone");
        for (const listener of sessionListeners) listener({ sessionId: holderRow.id, reason: "meta-updated" });
        const envelope = { sessionId: holderRow.id, timestamp: new Date().toISOString(), event: { type: "session_meta_updated", toolUse: holderRow.toolUse } };
        for (const listener of chatListeners) listener(envelope);
      }
      return { stopped: true };
    },
    keepAlive: async () => ({ ok: phone.phone?.state === "ready" }),
  };
}
