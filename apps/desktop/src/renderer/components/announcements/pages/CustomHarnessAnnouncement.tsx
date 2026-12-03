import { ArrowsLeftRight } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/custom-harness.webp";

export default function CustomHarnessAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <ArrowsLeftRight size={17} weight="bold" />, name: "Custom providers" }}
      headline="Make your own harness, with any model."
      sentence="Mix and match: GPT in Claude Code, Claude in Codex, or any model you pay for in any agent you like."
      action={{ tipId: "custom-provider", label: "Make one" }}
      picture={{ src: picture, alt: "Making a harness: Claude Code picked as the agent, with GPT-6.2 Sol as its model" }}
    />
  );
}
