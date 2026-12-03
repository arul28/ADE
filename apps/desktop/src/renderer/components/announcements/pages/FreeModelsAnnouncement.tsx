import { Sparkle } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import shot from "./assets/free-models.webp";
import { BRAND } from "../../../../shared/brand";

export default function FreeModelsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <Sparkle size={17} weight="fill" color="#10b981" />, name: `${BRAND.NAME} Free Models` }}
      headline="Chat for free."
      sentence={"Pick DeepSeek or GLM and start, with no AI account or key. Ads pay for it."}
      action={{ tipId: "free-models", label: "Try it in a new chat" }}
      media={{
        kind: "images",
        width: 1440,
        height: 951,
        images: [{ src: shot, alt: "The Free page of the model picker, with DeepSeek V4.1 Flash picked" }],
      }}
    />
  );
}
