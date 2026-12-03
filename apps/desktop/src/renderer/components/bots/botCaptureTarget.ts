import type { BotId } from "../../../shared/types/bots";

/**
 * The scout page on screen, for the global capture gesture: a shot taken while
 * a scout's page is open goes to that scout's composer instead of the
 * project's CTO. Staging goes through the page's own chat API, so the file
 * lands on the scout's home (`bots.call`), never on the tab's machine.
 */
export type BotCaptureTarget = {
  botId: BotId;
  sessionId: string;
  saveTempAttachment: (args: { data: string; filename: string }) => Promise<{ path: string }>;
};

let current: BotCaptureTarget | null = null;

/** The open scout page's live chat; returns the release. */
export function registerBotCaptureTarget(target: BotCaptureTarget): () => void {
  current = target;
  return () => {
    if (current === target) current = null;
  };
}

/** The scout page on screen, when its chat is live and can take a file. */
export function currentBotCaptureTarget(): BotCaptureTarget | null {
  return current;
}
