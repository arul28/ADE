import { AppleLogo } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/iphone-duo.webp";

/** iPhone Duo, the foldable, in ADE's iOS simulator. */
export default function IphoneDuoAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <AppleLogo size={17} weight="fill" />, name: "iOS simulator" }}
      headline="Test on iPhone Duo."
      sentence="Run your app on the foldable in the simulator, then drag the hinge."
      action={{ tipId: "ios-simulator", label: "Open the simulator" }}
      picture={{ src: picture, alt: "A coffee shop on iPhone Duo, closed and open" }}
    />
  );
}
