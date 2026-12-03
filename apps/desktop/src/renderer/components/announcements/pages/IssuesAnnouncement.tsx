import { Ticket } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import video from "./assets/issues-attach.mp4";
import still from "./assets/issues-attach-still.webp";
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
      recording={{
        video,
        still,
        width: 1600,
        height: 1004,
        alt: "Attaching a GitHub issue to a chat from the composer's menu, then opening the issue",
      }}
    />
  );
}
