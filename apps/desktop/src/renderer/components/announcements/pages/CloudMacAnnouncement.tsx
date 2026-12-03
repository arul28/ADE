import { AppleLogo } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/cloud-mac.webp";
import { BRAND } from "../../../../shared/brand";

export default function CloudMacAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <AppleLogo size={17} weight="fill" />, name: BRAND.CLOUD_NAME }}
      headline="Your own cloud Mac."
      sentence="Build and test Apple apps with Xcode from any computer. Your agent keeps working on it when you close your laptop."
      action={{ tipId: "cloud-mac", label: "Try it in a new chat" }}
      picture={{ src: picture, width: 1600, height: 843, alt: "A chat that built an iPhone app, with the Mac's screen live beside it" }}
    />
  );
}
