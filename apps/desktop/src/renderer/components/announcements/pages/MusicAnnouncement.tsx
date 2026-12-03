import { MusicNotes } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/music.webp";
import { BRAND } from "../../../../shared/brand";

/** Apple Music and Spotify in the Music tab. */
export default function MusicAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <MusicNotes size={17} weight="fill" />, name: "Music" }}
      headline={`Your music, without leaving ${BRAND.NAME}.`}
      sentence="Play Apple Music or Spotify from the Music tab or the top bar."
      action={{ tipId: "music", label: "Open Music" }}
      picture={{ src: picture, alt: "Albums in the Music tab, with a song playing beside them" }}
    />
  );
}
