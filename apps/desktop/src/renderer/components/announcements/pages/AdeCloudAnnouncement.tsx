import { LinuxLogo } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/ade-cloud.webp";
import { BRAND } from "../../../../shared/brand";

export default function AdeCloudAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <LinuxLogo size={17} weight="fill" />, name: BRAND.CLOUD_NAME }}
      headline="Unlimited, free Linux in the cloud."
      sentence="Agents keep working there while your computer is off. The Small size is free on every paid plan, and on Free with ads in the US."
      action={{ tipId: "ade-cloud", label: "Try it in a new chat" }}
      picture={{ src: picture, alt: `A new chat on ${BRAND.CLOUD_NAME}, with the Small Linux computer marked unlimited and free` }}
    />
  );
}
