import { ChatsCircle } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/side-chat.webp";

/** `/side`: a read-only side chat that knows the conversation. */
export default function SideChatsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <ChatsCircle size={17} weight="fill" />, name: "Chat" }}
      headline="Ask aside, without derailing the chat."
      sentence="Type /side and a question. The side chat knows the conversation and changes nothing."
      action={{ tipId: "side-chats", label: "Try /side" }}
      picture={{ src: picture, alt: "A side chat answering a question, and sending a note to the main chat" }}
    />
  );
}
