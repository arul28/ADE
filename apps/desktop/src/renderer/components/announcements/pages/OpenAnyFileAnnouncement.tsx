import { FileText } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/open-any-file.webp";
import { BRAND } from "../../../../shared/brand";

/** Native previews for Word docs, spreadsheets, decks and diagrams. */
export default function OpenAnyFileAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <FileText size={17} weight="fill" />, name: "Files" }}
      headline={`Docs, sheets and decks open in ${BRAND.NAME}.`}
      sentence="Word, Excel, PowerPoint and diagrams open in Files the way they look."
      action={{ tipId: "files", label: "Open Files" }}
      picture={{ src: picture, width: 1060, height: 922, alt: "A Word launch plan open in Files" }}
    />
  );
}
