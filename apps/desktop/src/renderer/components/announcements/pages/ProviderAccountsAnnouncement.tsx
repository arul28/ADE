import { UserCircle } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/provider-accounts.webp";

export default function ProviderAccountsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <UserCircle size={17} weight="fill" />, name: "Providers" }}
      headline="Your AI accounts, on every computer."
      sentence="See which account is signed in where, and how much each has left."
      action={{ tipId: "another-account", label: "Open Providers" }}
      picture={{ src: picture, alt: "AI tools, each with the computers it is signed in on" }}
    />
  );
}
