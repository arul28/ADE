import { Flask } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/beta-track.webp";
import { BRAND } from "../../../../shared/brand";

/** The Beta update track: builds from main every few hours, chosen per machine. */
export default function BetaAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <Flask size={17} weight="fill" color="#f59e0b" />, name: BRAND.BETA_NAME }}
      headline="Get new features first."
      sentence="Switch to Beta in Settings › General for a new build every few hours. Same projects, same chats."
      action={{ tipId: "beta-track", label: "Switch to Beta" }}
      picture={{ src: picture, width: 1464, height: 656, alt: "The version number, and the Update track set to Beta" }}
    />
  );
}
