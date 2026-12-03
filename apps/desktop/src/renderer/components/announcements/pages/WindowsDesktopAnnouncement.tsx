import { WindowsLogo } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/windows-desktop.webp";

/** Agents drive a private Windows or Linux desktop from any computer and send proof back. */
export default function WindowsDesktopAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <WindowsLogo size={17} weight="fill" color="#0078d4" />, name: "Windows and Linux" }}
      headline="Agents can use Windows and Linux."
      sentence="From any computer, an agent drives its own Windows or Linux desktop and sends back proof."
      action={{ tipId: "private-desktop", label: "See where" }}
      picture={{ src: picture, alt: "The same app open on a Windows desktop and a Linux desktop" }}
    />
  );
}
