import { DeviceMobile } from "@phosphor-icons/react";
import type { AnnouncementPageProps } from "../announcementPages";
import { WhatsNewFeature } from "./WhatsNewFeature";
import picture from "./assets/phone-pull-requests.webp";
import { BRAND } from "../../../../shared/brand";

/** Pull requests in the iPhone app: reactions, comments, live checks. */
export default function PhonePullRequestsAnnouncement({ close }: AnnouncementPageProps) {
  return (
    <WhatsNewFeature
      close={close}
      place={{ icon: <DeviceMobile size={17} weight="fill" />, name: "iPhone app" }}
      headline="Review PRs from your phone."
      sentence={`Read, comment and watch checks in the ${BRAND.NAME} iPhone app.`}
      action={{ tipId: "phone", label: "Pair your iPhone" }}
      picture={{ src: picture, alt: "A pull request on iPhone, with a comment waiting for a reply" }}
    />
  );
}
