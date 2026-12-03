import { DesktopTower } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/across-computers.webp";

export default function AcrossComputersAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <DesktopTower size={17} weight="fill" />, name: "Your computers" }}
      headline="One chat, every computer you own."
      sentence="Sitting at a Windows PC? Ask your agent to run the Xcode tests on your Mac. It works on any computer you connect."
      action={{ tipId: "other-machine-commands", label: "Try it in a new chat" }}
      picture={{ src: picture, width: 1600, height: 944, alt: "One chat that ran its tests on a Mac, a Linux computer and a Windows PC" }}
    />
  );
}
