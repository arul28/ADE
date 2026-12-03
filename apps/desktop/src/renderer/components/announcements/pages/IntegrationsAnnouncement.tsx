import { PlugsConnected } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/integrations.webp";

export default function IntegrationsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <PlugsConnected size={17} weight="fill" />, name: "Integrations" }}
      headline="200+ apps for your agents."
      sentence="Connect Gmail, Slack, GitHub, Google Drive and more once, and every agent can read and act in them."
      action={{ tipId: "connect-apps", label: "Connect your apps" }}
      picture={{ src: picture, alt: "Settings, Integrations: GitHub, Linear, Gmail and Slack connected, with many more to connect" }}
    />
  );
}
