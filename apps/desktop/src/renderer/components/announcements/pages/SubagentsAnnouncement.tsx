import { UsersThree } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import still from "./assets/subagents-still.webp";

/** `@` a model from any provider, and it runs as a subagent that reports back. */
export default function SubagentsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <UsersThree size={17} weight="fill" />, name: "Subagents" }}
      headline="Any model can be your subagent."
      sentence="Type @ in a chat and pick models from any provider. Each one works in this lane and reports back."
      action={{ tipId: "at-menu", label: "Try @" }}
      media={{
        kind: "images",
        images: [{
          src: still,
          alt: "A message that adds GPT-6 Luna, Claude Haiku 5.5 and DeepSeek V4.1 Flash with @ starts three subagents that show in the chat and its Subagents panel",
        }],
        width: 1110,
        height: 930,
      }}
    />
  );
}
