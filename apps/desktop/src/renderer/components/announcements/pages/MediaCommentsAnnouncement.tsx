import { ChatCenteredText } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/media-comments.webp";

/** Comments on the images and videos in a reply, and Add to chat. */
export default function MediaCommentsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <ChatCenteredText size={17} weight="fill" />, name: "Chat" }}
      headline="Comment on screenshots and videos."
      sentence="Hover an image or video in a reply to comment on it, or add it to your next message."
      action={{ tipId: "comments", label: "Try it" }}
      picture={{ src: picture, alt: "A screenshot of a checkout page with a comment on it: Make the yellow button green" }}
    />
  );
}
