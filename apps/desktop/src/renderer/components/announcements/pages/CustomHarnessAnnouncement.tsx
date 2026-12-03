import { ArrowsLeftRight } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/custom-harness.webp";

/** Custom providers: any harness on a model you already pay for, in one editor. */
export default function CustomHarnessAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <ArrowsLeftRight size={17} weight="bold" />, name: "Custom providers" }}
      headline="Any agent, on any plan you pay for."
      sentence="Run any model you pay for inside the agent you like, such as Claude Opus in OpenCode. Set it up once in Settings › Providers › Custom."
      action={{ tipId: "custom-provider", label: "Make one" }}
      picture={{ src: picture, alt: "Ready-made pairs: GPT-6.1 Sol in Claude Code, and Claude Sonnet 5.5 in Codex" }}
    />
  );
}
