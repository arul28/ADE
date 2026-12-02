import { z } from "zod";
import { laneDisplayName } from "../../../../shared/laneDisplayName";
import { CTO_FOLLOW_GROUPS, CTO_FOLLOWS_CAP, type CtoFollowView } from "../../cto/ctoChatFollows";
import { getErrorMessage } from "../../shared/utils";
import type { ExecutableTool } from "./executableTool";

/**
 * `followChat`: the CTO follows chats it did not start, on this machine
 * (`cto/ctoChatFollows.ts`). Registered in the core pack by
 * `ctoOperatorTools.ts`, so every provider gets it the way it gets the other
 * operator tools.
 */

/** What the tool needs from the chat service, bound to the calling CTO thread. */
export type CtoFollowChatsDeps = {
  follow: (args: {
    sessionId: string | null;
    laneId: string | null;
    label: string | null;
    what: readonly string[] | null;
    includeQuiet: boolean;
  }) => { follow: CtoFollowView; replaced: boolean; evicted: CtoFollowView[] };
  stop: (args: { sessionId: string | null; laneId: string | null }) => CtoFollowView | null;
  list: () => CtoFollowView[];
  /** A chat of this project on this machine (a chat or a tracked provider CLI), or null. */
  chatHere: (sessionId: string) => { title: string | null; isCto: boolean } | null;
  /** The machine a chat this CTO started elsewhere runs on (its record of remote launches), or null. */
  remoteChildMachine: (sessionId: string) => string | null;
};

const NOT_HERE = "Following a chat on another machine is not supported: this machine hears only its own chats. "
  + "A chat you started there still reports back through its check-in; to look now, use getChatStatus with machine.";

export function createFollowChatTool(args: {
  follows: CtoFollowChatsDeps | null;
  listLanes: () => Promise<Array<{ id: string; name: string; laneType?: string | null }>>;
  /** Null for this machine; the named machine otherwise (throws when it can't be resolved). */
  remoteMachine: (machine: string | undefined) => Promise<{ name: string } | null>;
}): ExecutableTool {
  const groups = CTO_FOLLOW_GROUPS as [string, ...string[]];
  return {
    description:
      "Follow chats you did not start: one chat (sessionId), one lane (laneId), or with neither, every chat in this project. "
      + "DAEX wakes you with one short line per event, batched: turns ended (with the reply), questions, chats it started "
      + "finishing, notices, proof, usage limits, PR changes (what; default all). Chats you started already report to you, "
      + "so their turns and questions are not repeated. This machine only. stop ends one; list shows them.",
    inputSchema: z.object({
      sessionId: z.string().trim().min(1).optional().describe("The chat to follow."),
      laneId: z.string().trim().min(1).optional().describe("Every chat in this lane."),
      what: z.array(z.enum(groups)).min(1).optional().describe("Default all."),
      includeQuiet: z.boolean().optional().describe("Also turns that end with no reply on purpose."),
      machine: z.string().trim().min(1).optional().describe("Omit: only this machine's chats can be followed."),
      stop: z.boolean().optional(),
      list: z.boolean().optional(),
    }),
    execute: async (input: {
      sessionId?: string;
      laneId?: string;
      what?: string[];
      includeQuiet?: boolean;
      machine?: string;
      stop?: boolean;
      list?: boolean;
    }) => {
      const follows = args.follows;
      if (!follows) return { success: false, error: "Following chats is not available on this runtime." };
      try {
        if (input.list) return { success: true, follows: follows.list() };
        const target = await args.remoteMachine(input.machine);
        if (target) return { success: false, supported: false, error: `${NOT_HERE} (${target.name} is another machine.)` };
        if (input.sessionId && input.laneId) return { success: false, error: "Pass sessionId or laneId, not both." };
        const sessionId = input.sessionId ?? null;
        const laneId = input.laneId ?? null;
        if (input.stop) {
          const stopped = follows.stop({ sessionId, laneId });
          if (!stopped) {
            const now = follows.list().map((follow) => follow.following);
            return { success: false, error: `Nothing follows that. ${now.length ? `You follow: ${now.join("; ")}.` : "You follow nothing."}` };
          }
          return { success: true, stopped: stopped.following };
        }
        let label: string | null = null;
        if (sessionId) {
          const chat = follows.chatHere(sessionId);
          if (!chat) {
            const elsewhere = follows.remoteChildMachine(sessionId);
            return {
              success: false,
              supported: false,
              error: elsewhere ? `Chat '${sessionId}' runs on ${elsewhere}. ${NOT_HERE}` : `Chat '${sessionId}' is not on this machine. ${NOT_HERE}`,
            };
          }
          if (chat.isCto) return { success: false, error: "That is your own thread." };
          label = chat.title;
        } else if (laneId) {
          const lane = (await args.listLanes()).find((row) => row.id === laneId);
          if (!lane) return { success: false, error: `Lane not found on this machine: ${laneId}.` };
          label = laneDisplayName(lane);
        }
        const { follow, replaced, evicted } = follows.follow({
          sessionId,
          laneId,
          label,
          what: input.what ?? null,
          includeQuiet: input.includeQuiet === true,
        });
        return {
          success: true,
          following: follow.following,
          what: follow.what,
          ...(follow.includeQuiet ? { includeQuiet: true } : {}),
          ...(replaced ? { replaced: true } : {}),
          ...(evicted.length
            ? { stopped: evicted.map((old) => `Stopped following ${old.following}: the limit is ${CTO_FOLLOWS_CAP}.`) }
            : {}),
          next: "Updates wake you as a short list. Stop with followChat stop and the same sessionId or laneId.",
        };
      } catch (error) {
        return { success: false, error: getErrorMessage(error) };
      }
    },
  } as ExecutableTool;
}
