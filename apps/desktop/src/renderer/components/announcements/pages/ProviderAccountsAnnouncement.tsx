import { UserCircle } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/provider-accounts.webp";

export default function ProviderAccountsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <UserCircle size={17} weight="fill" />, name: "Providers" }}
      headline="All your AI accounts, on all your devices."
      sentence="Add as many accounts as you have. See which one is signed in on each computer, and manage them all from here."
      action={{ tipId: "another-account", label: "Manage accounts" }}
      picture={{ src: picture, alt: "Every AI tool with its accounts, and the computers each is signed in on" }}
    />
  );
}
