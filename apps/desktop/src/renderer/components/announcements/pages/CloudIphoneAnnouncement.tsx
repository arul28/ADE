import { DeviceMobile } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/cloud-iphone.webp";
import { BRAND } from "../../../../shared/brand";

export default function CloudIphoneAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <DeviceMobile size={17} weight="fill" color="#0ea5e9" />, name: BRAND.CLOUD_NAME }}
      headline="An iPhone in the cloud, for any computer."
      sentence="Agents build your iPhone app, open it and tap through it, even from Windows or Linux. You watch it live beside the chat."
      action={{ tipId: "cloud-iphone", label: "Show me where" }}
      picture={{ src: picture, alt: "A chat with the app running on a cloud iPhone Duo beside it" }}
    />
  );
}
