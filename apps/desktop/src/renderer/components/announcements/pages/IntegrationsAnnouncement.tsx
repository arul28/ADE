import { PlugsConnected } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/integrations.webp";

/** One Integrations page: the built-in integrations and the MCP catalogue. */
export default function IntegrationsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <PlugsConnected size={17} weight="fill" />, name: "Integrations" }}
      headline="All your integrations, one page."
      sentence="Connect Gmail, Slack, GitHub and dozens more once, and every agent can use them."
      action={{ tipId: "connect-apps", label: "Open Integrations" }}
      picture={{ src: picture, alt: "GitHub and Gmail connected, and a Connect button beside Google Drive, Microsoft Teams and Discord" }}
    />
  );
}
