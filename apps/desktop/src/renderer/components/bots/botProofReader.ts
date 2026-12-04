import type { ComputerUseArtifactView } from "../../../shared/types";
import type { BotId, BotMachineTarget } from "../../../shared/types/bots";
import { base64ToBytes } from "../../lib/base64";
import { playableVideoMime } from "../../lib/playableMedia";
import type { ChatProofReader } from "../chat/agentChatApi";

type Slice = { totalSize: number; rangeEnd: number; content: string; eof: boolean };

/**
 * The pictures and videos a scout's replies cite, from its home. Its proof is
 * never asked of the tab's computer: a scout's page has no project, and its
 * home may be another machine.
 */
export function createBotProofReader(botId: BotId, target: BotMachineTarget): ChatProofReader {
  return {
    get: async (artifactId) => {
      const rows = await window.ade.bots.call<ComputerUseArtifactView[]>({ botId, method: "chat.listProof", args: { artifactId } }, target);
      return rows.find((row) => row.id === artifactId) ?? null;
    },
    read: async (artifact, stop) => {
      const parts: BlobPart[] = [];
      let offset = 0;
      for (;;) {
        const slice = await window.ade.bots.call<Slice>({ botId, method: "chat.readProof", args: { artifactId: artifact.id, offset } }, target);
        if (stop()) return null;
        parts.push(base64ToBytes(slice.content));
        if (slice.eof || slice.rangeEnd >= slice.totalSize) break;
        if (slice.rangeEnd <= offset) throw new Error("The proof ended early.");
        offset = slice.rangeEnd;
      }
      return new Blob(parts, artifact.mimeType ? { type: playableVideoMime(artifact.mimeType) } : {});
    },
  };
}
