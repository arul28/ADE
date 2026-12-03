import { DeviceMobile } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/phone-simulator.webp";

/** The simulator, streamed to the iPhone app and driven by touch. */
export default function PhoneSimulatorAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <DeviceMobile size={17} weight="fill" />, name: "iPhone app" }}
      headline="The simulator, on your iPhone."
      sentence="Tap and swipe the simulator from your phone, live."
      action={{ tipId: "phone", label: "Pair your iPhone" }}
      picture={{ src: picture, alt: "The same simulator on a Mac and on an iPhone" }}
    />
  );
}
