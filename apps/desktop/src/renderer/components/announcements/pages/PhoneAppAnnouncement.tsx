import { DeviceMobile } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/phone-app.webp";
import { BRAND } from "../../../../shared/brand";

export default function PhoneAppAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <DeviceMobile size={17} weight="fill" />, name: "iPhone app" }}
      headline={`All of ${BRAND.NAME}, in your pocket.`}
      sentence="Start chats and answer your agents, review pull requests, drive the simulator, and launch cloud computers."
      action={{ tipId: "phone", label: "Pair your iPhone" }}
      picture={{ src: picture, width: 1800, height: 1271, alt: "Three screens of the iPhone app: the work list, a pull request and a new cloud computer" }}
    />
  );
}
