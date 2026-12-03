import { ShareNetwork } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/daex-mcp.webp";
import { BRAND } from "../../../../shared/brand";

export default function DaexMcpAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <ShareNetwork size={17} weight="fill" color="#8b5cf6" />, name: `${BRAND.NAME} MCP` }}
      headline={`Use ${BRAND.NAME} from ChatGPT and Claude.`}
      sentence="Connect them once, and they can start chats on your computers and follow the work, from anywhere you use them."
      action={{ tipId: "ade-mcp", label: "Connect an app" }}
      picture={{ src: picture, alt: `${BRAND.NAME} MCP in Settings, with claude.ai, ChatGPT and Claude Code connected` }}
    />
  );
}
