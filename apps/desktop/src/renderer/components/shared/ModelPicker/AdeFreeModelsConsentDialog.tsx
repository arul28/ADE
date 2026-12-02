import { BRAND } from "../../../../shared/brand";
import { useState, type ReactNode } from "react";
import { ChatsCircle, GlobeHemisphereWest, Megaphone, ShareNetwork } from "@phosphor-icons/react";
import type { CloudSponsoredConsent } from "../../../../shared/adeCloud";
import { setCloudFreeModelsConsent } from "../../../state/cloudAccountStore";
import { ipcErrorMessage } from "../../../lib/format";
import { showToast } from "../../app/toast/toastStore";
import { Dialog, DialogTitle, openDialog } from "../../ui/dialog";
import { NoticeCloseButton } from "../../ui/notice/NoticeParts";
import { DaexRoundMark } from "../ProviderLogos";
import "./adeFreeModelsConsent.css";

/**
 * The one-time sheet before a person's first ADE Free Models chat
 * (`shared/adeFreeModels.ts`): these models are free because their chats show
 * ads, and what Gravity, who hosts them, receives. The answer is saved on the
 * account server, so it holds on every machine, the web and the phone.
 * The owner chose a filled Agree; "Not now" stays the same size and fully visible.
 *
 * Each point is a short lead and one plain detail. Every fact here is part of
 * what the person agrees to (`CLOUD_FREE_MODELS_TERMS_VERSION` on the
 * server): shorten the words, never drop or soften a fact.
 */

/**
 * The version of the terms this sheet's text states, sent with every answer
 * it saves. Its own number, not the server's newest: bump it only with a
 * change to the text below that the server's terms version matches.
 */
export const ADE_FREE_MODELS_SHEET_TERMS_VERSION = 2;

type Fact = { tone: "ads" | "data" | "open" | "region"; icon: typeof Megaphone; lead: string; detail: ReactNode };

/**
 * What these chats send Gravity, one chip each. Another model provider that
 * runs one (through OpenRouter) gets the first three, never the IP address or
 * the hashed email.
 */
const SENT = ["Your messages", "The agent's replies", "Files and tool output it reads", "Your IP address", "Your account email, hashed"];

const FACTS: readonly Fact[] = [
  {
    tone: "ads",
    icon: Megaphone,
    lead: "An ad after each finished reply",
    detail: "In every chat that uses them, on any computer and any plan.",
  },
  {
    tone: "data",
    icon: ShareNetwork,
    lead: "Gravity, who hosts them, and other model providers get everything these chats send the model",
    detail: (
      <>
        <span className="ade-fmc-chips">
          {SENT.map((item) => <span key={item} className="ade-fmc-chip">{item}</span>)}
        </span>
        Gravity keeps a license to use what is sent.
      </>
    ),
  },
  {
    tone: "open",
    icon: ChatsCircle,
    lead: "They answer only while the chat is open",
    detail: "So automations and the CLI can't use them.",
  },
  {
    tone: "region",
    icon: GlobeHemisphereWest,
    lead: "US and Canada only",
    detail: "Ads are for people 18 or older.",
  },
];

function AdeFreeModelsConsentDialog({ onDone }: { onDone: (answer: CloudSponsoredConsent | null) => void }) {
  const [busy, setBusy] = useState<CloudSponsoredConsent | null>(null);
  const answer = (consent: CloudSponsoredConsent) => {
    setBusy(consent);
    void setCloudFreeModelsConsent(consent, ADE_FREE_MODELS_SHEET_TERMS_VERSION).then(
      () => onDone(consent),
      (error: unknown) => {
        setBusy(null);
        showToast({ tone: "error", title: "Couldn't save your answer", message: ipcErrorMessage(error) || "Try again in a moment." });
      },
    );
  };
  const title = `Use ${BRAND.NAME} Free Models?`;
  const lead = "These models are free because ads pay for them.";
  return (
    <Dialog
      open
      size="md"
      hideHeader
      titleInBody
      title={title}
      description={lead}
      tone="accent"
      panelClassName="ade-fmc-panel"
      bodyPadding={false}
      dismissible={busy === null}
      onOpenChange={(open) => {
        if (!open && busy === null) onDone(null);
      }}
      actions={[
        { label: "Not now", variant: "secondary", busy: busy === "declined", disabled: busy !== null, onClick: () => answer("declined") },
        { label: "Agree", variant: "solid", busy: busy === "granted", disabled: busy !== null, onClick: () => answer("granted") },
      ]}
      testId="ade-free-models-consent"
    >
      <div className="ade-fmc" data-ph-unmask="">
        <header className="ade-fmc-head">
          <DaexRoundMark size={44} className="ade-fmc-mark" />
          <div className="ade-fmc-titles">
            <DialogTitle className="ade-fmc-title">{title}</DialogTitle>
            <p className="ade-fmc-lead">{lead}</p>
          </div>
          <NoticeCloseButton
            onClick={() => {
              if (busy === null) onDone(null);
            }}
            label={`Close ${title}`}
            title="Close"
            disabled={busy !== null}
            size={26}
          />
        </header>
        <ul className="ade-fmc-facts">
          {FACTS.map(({ tone, icon: Icon, lead: factLead, detail }) => (
            <li key={factLead} className="ade-fmc-fact" data-tone={tone}>
              <span className="ade-fmc-icon" aria-hidden>
                <Icon size={15} weight="duotone" />
              </span>
              <div className="ade-fmc-text">
                <p className="ade-fmc-fact-lead">{factLead}</p>
                <p className="ade-fmc-fact-detail">{detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

let asking: Promise<CloudSponsoredConsent | null> | null = null;

/**
 * Opens the sheet and resolves with the answer once the account saved it:
 * "granted", "declined" (the person is asked again on their next pick), or
 * null when it was closed with no answer (nothing saved). A failed save keeps
 * the sheet open with its toast. One sheet at a time: a second ask gets the
 * open one's answer.
 */
export function askAdeFreeModelsConsentAnswer(): Promise<CloudSponsoredConsent | null> {
  if (asking) return asking;
  asking = new Promise<CloudSponsoredConsent | null>((resolve) => {
    openDialog((close) => (
      <AdeFreeModelsConsentDialog
        onDone={(answer) => {
          asking = null;
          resolve(answer);
          close();
        }}
      />
    ), { key: "ade-free-models-consent" });
  });
  return asking;
}

/** `askAdeFreeModelsConsentAnswer`, true only for a saved yes. */
export function askAdeFreeModelsConsent(): Promise<boolean> {
  return askAdeFreeModelsConsentAnswer().then((answer) => answer === "granted");
}
