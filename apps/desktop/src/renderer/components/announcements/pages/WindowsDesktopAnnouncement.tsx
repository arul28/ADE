import { AppleLogo, LinuxLogo, WindowsLogo } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import video from "./assets/windows-desktop.mp4";
import still from "./assets/windows-desktop-still.webp";

/** Agents drive a private Mac, Windows or Linux screen and send proof back. */
export default function WindowsDesktopAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <><AppleLogo size={17} weight="fill" /><WindowsLogo size={17} weight="fill" color="#0078d4" /><LinuxLogo size={17} weight="fill" /></>, name: "Mac, Windows and Linux" }}
      headline="Agents use a screen behind the scenes."
      sentence="They open apps, click and type on their own Mac, Windows or Linux screen. Yours stays free, and they send back proof."
      action={{ tipId: "private-desktop", label: "See where" }}
      recording={{
        video,
        still,
        width: 1600,
        height: 1004,
        alt: "From a Mac, an agent takes a screenshot of its private Windows desktop and posts it in the chat",
      }}
    />
  );
}
