import { LinkSimple } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/backup-models.webp";

export default function BackupModelsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <LinkSimple size={17} weight="fill" />, name: "Work" }}
      headline="A limit no longer stops a chat."
      sentence="Line up backup models. When one runs out, the chat moves to the next, then goes back when the first one resets."
      action={{ tipId: "backup-models", label: "Show me where" }}
      picture={{ src: picture, alt: "A fallback chain: Claude Sonnet first, then GPT and Claude Haiku as backups" }}
    />
  );
}
