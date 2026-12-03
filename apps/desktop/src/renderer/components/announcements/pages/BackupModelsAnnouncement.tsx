import { LinkSimple } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import shot from "./assets/backup-models.webp";

export default function BackupModelsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <LinkSimple size={17} weight="fill" />, name: "Work" }}
      headline="A limit no longer stops a chat."
      sentence={"Give a chat backup models. When one runs out, the chat moves to the next and keeps going."}
      action={{ tipId: "backup-models", label: "Show me where" }}
      media={{
        kind: "images",
        width: 1228,
        height: 848,
        images: [{ src: shot, alt: "A chat on Claude Sonnet with GPT and Claude Haiku as its backups" }],
      }}
    />
  );
}
