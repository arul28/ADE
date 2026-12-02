import { JsonRpcClient } from "../../lib/jsonRpcClient";

export type UpdateTransitionAnnouncement = {
  kind: "installing" | "cleared";
  targetVersion?: string | null;
  budgetMs: number;
};

type AnnouncementClient = Pick<JsonRpcClient, "request" | "close">;

/**
 * Tells the brain listening on `socketPath` that an install is about to stop
 * it (or that one it was told about was called off), so every device and the
 * account directory say "Updating" instead of "Disconnected".
 *
 * Best effort and bounded: no brain listening, a refusal, or a slow answer
 * all resolve within `budgetMs` (plus a small margin to hang up), and nothing
 * here throws. An update must never fail or wait because of it.
 */
export async function announceUpdateTransitionToLocalBrain(
  socketPath: string,
  announcement: UpdateTransitionAnnouncement,
  connect: (socketPath: string) => Promise<AnnouncementClient> = JsonRpcClient.connect,
): Promise<boolean> {
  const budgetMs = Math.max(250, Math.floor(announcement.budgetMs));
  let client: AnnouncementClient | null = null;
  let closed = false;
  const hangUp = (): void => {
    if (closed) return;
    closed = true;
    try {
      client?.close();
    } catch {
      // Already gone.
    }
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), budgetMs + 250);
    timer.unref?.();
  });
  const attempt = (async (): Promise<boolean> => {
    const connected = await connect(socketPath);
    if (closed) {
      // The deadline already passed: hang up the late connection.
      try {
        connected.close();
      } catch {
        // Already gone.
      }
      return false;
    }
    client = connected;
    await connected.request("ade/initialize", {
      protocolVersion: "2025-06-18",
      clientInfo: { name: "daex-brain-update", version: "1" },
      identity: { callerId: "daex-brain-update", role: "cto" },
    }, { timeoutMs: budgetMs });
    const answer = await connected.request<{ accepted?: boolean }>("machine.reportUpdateTransition", {
      kind: announcement.kind,
      ...(announcement.kind === "installing" ? { targetVersion: announcement.targetVersion ?? null } : {}),
      budgetMs,
    }, { timeoutMs: budgetMs });
    return answer?.accepted === true;
  })().catch(() => false);
  try {
    return await Promise.race([attempt, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
    hangUp();
  }
}
