import { UsersThree } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/subagents.webp";

/** `@` a model from any provider, and it runs as a subagent that reports back. */
export default function SubagentsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <UsersThree size={17} weight="fill" />, name: "Subagents" }}
      headline="Orchestrate across all your providers."
      sentence="Type @ in a chat and pick models from any provider. Each one works in this lane and reports back."
      action={{ tipId: "at-menu", label: "Try @" }}
      picture={{ src: picture, alt: "One message that starts three subagents on three models, and their finished work" }}
    />
  );
}
