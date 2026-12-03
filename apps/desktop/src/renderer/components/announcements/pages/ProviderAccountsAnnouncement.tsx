import { UserCircle } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/provider-accounts.webp";

export default function ProviderAccountsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <UserCircle size={17} weight="fill" />, name: "Providers" }}
      headline="Every account, in full detail."
      sentence="Add accounts and check their usage, in Settings › Providers."
      action={{ tipId: "another-account", label: "Open Providers" }}
      picture={{ src: picture, alt: "Two accounts, each with how much of its limits is left" }}
    />
  );
}
