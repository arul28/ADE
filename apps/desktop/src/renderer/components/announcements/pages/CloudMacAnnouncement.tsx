import { Laptop } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import shot from "./assets/cloud-mac.webp";
import { BRAND } from "../../../../shared/brand";

export default function CloudMacAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <Laptop size={17} weight="fill" color="#0ea5e9" />, name: BRAND.CLOUD_NAME }}
      headline="A Mac, from any computer."
      sentence={`Start a lane on a ${BRAND.CLOUD_NAME} Mac with Xcode, and your agent builds and runs your Apple app there. Your monthly credits cover it.`}
      action={{ tipId: "cloud-mac", label: "Try it in a new chat" }}
      media={{
        kind: "images",
        width: 1440,
        height: 933,
        images: [{ src: shot, alt: "A new chat set to run on a Mac in the cloud, with its price in credits" }],
      }}
    />
  );
}
