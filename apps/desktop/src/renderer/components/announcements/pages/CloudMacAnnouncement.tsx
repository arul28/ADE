import { Laptop } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/cloud-mac.webp";
import { BRAND } from "../../../../shared/brand";

export default function CloudMacAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <Laptop size={17} weight="fill" color="#0ea5e9" />, name: BRAND.CLOUD_NAME }}
      headline="A Mac, from any computer."
      sentence={`Start a lane on a ${BRAND.CLOUD_NAME} Mac with Xcode, and your agent builds and runs your Apple app there. Your monthly credits cover it.`}
      action={{ tipId: "cloud-mac", label: "Try it in a new chat" }}
      picture={{ src: picture, alt: "A Mac in the cloud picked for a new chat, beside a coffee shop app in the iPhone simulator" }}
    />
  );
}
