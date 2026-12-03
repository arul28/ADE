import { Ticket } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/issues.webp";
import { BRAND } from "../../../../shared/brand";

/** Jira, Linear and GitHub issues in one place, and attached to a chat. */
export default function IssuesAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <Ticket size={17} weight="fill" />, name: "Issues" }}
      headline={`Your issues, inside ${BRAND.NAME}.`}
      sentence="Attach a Jira, Linear or GitHub issue to a chat and the agent starts with all of it."
      action={{ tipId: "issues", label: "Connect your tracker" }}
      picture={{ src: picture, alt: "A new Jira issue about saved cards failing, over a list of issues" }}
    />
  );
}
