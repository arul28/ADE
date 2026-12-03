import { Link } from "react-router-dom";
import { CLOUD_BACKUP_ABOUT_SENTENCES } from "../../../../account-directory/src/cloud/contract";
import { Container } from "../../components/Container";
import { Page } from "../../components/Page";
import { Reveal } from "../../components/Reveal";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { CONTACT_EMAIL } from "./PrivacyPage";

/**
 * How DAEX protects secrets and code, and where that protection ends. Every
 * sentence must be true of the code: the vault (`docs/features/passwords`),
 * lane backups (`CLOUD_BACKUP_ABOUT_SENTENCES`, the same words as Settings ›
 * DAEX Cloud) and the relay (`docs/features/remote-runtime`). Say a limit
 * plainly; never promise future work.
 */
type Section = {
  title: string;
  /** The section's anchor (`/security#<id>`). */
  id: string;
  body: Array<string | { list: string[] }>;
};

const sections: Section[] = [
  {
    id: "vault",
    title: "Passwords & Secrets: one vault for your account",
    body: [
      "Passwords & Secrets keeps your logins, passkeys and secrets (such as API keys). Each item is sealed on your device with AES-256-GCM, under your account's vault key, before it is synced. It syncs to every computer you sign in to DAEX on (you can turn it off on any one computer), to your DAEX Cloud computers, and to the DAEX app for iPhone. A secret you save with “Keep on this computer only” never syncs: only that computer has it.",
      "DAEX's servers store only sealed items and a wrapped copy of your vault key. A separate key service wraps that key, so a copy of the database alone opens nothing. Items travel sealed, over TLS.",
      "This is encryption at rest and in transit, not end-to-end encryption. DAEX's servers can unlock your vault key, because they hand it to your signed-in devices and your DAEX Cloud computers. So a person at DAEX with access to the server keys could read your items. DAEX records every release of your vault key.",
    ],
  },
  {
    id: "agents",
    title: "How agents use your secrets",
    body: [
      "DAEX lets agents use your logins and secrets without showing them the values. An agent signs in to a site with a saved login, and DAEX types the password. It runs a command with your secrets through daex secrets exec: the values go only into that command's environment, and DAEX masks them in the command's output.",
      "DAEX's commands for agents do not return a saved password or secret value, do not edit or delete saved logins, and cannot turn Passwords & Secrets on or off. An agent that makes an account for you can save its new login.",
      "This keeps values out of chats and agents' normal work. It is not a wall around an agent: an agent on your computer runs with your own user's permissions, so it can reach what you can reach there. Give full access only to agents you trust.",
      "Masking is best effort. DAEX masks each value as it is, and its base64 and URL-encoded forms. A value shorter than 8 characters is not masked, and neither is a value the command changes in any other way. That is why DAEX never puts your secrets in an agent's own environment.",
    ],
  },
  {
    id: "web",
    title: "DAEX on the web",
    body: [
      "DAEX on the web never receives your vault or its key: DAEX's servers refuse browsers on the vault's routes. To see your items, use the desktop app or the iPhone app; to change them, use the desktop app. Agents on your computers and on DAEX Cloud still use them.",
    ],
  },
  {
    id: "cloud",
    title: "DAEX Cloud computers",
    body: [
      "On a DAEX Cloud computer, the vault key is kept in memory only, never saved to its disk.",
      "One switch for your whole account stops every DAEX Cloud computer from using the vault: “DAEX Cloud computers can use it”, in the ⋯ menu of Settings › Passwords & Secrets. DAEX checks it before every use.",
    ],
  },
  {
    id: "lane-backups",
    title: "DAEX Cloud lane backups",
    body: [
      ...CLOUD_BACKUP_ABOUT_SENTENCES,
      "Settings › DAEX Cloud explains this too. There you can download saved work, and delete it once its computer is gone.",
    ],
  },
  {
    id: "connections",
    title: "Connections between your machines",
    body: [
      "Your phone, DAEX on the web and your other computers reach a computer directly, over your local network or a tailnet, when they can. A direct connection does not pass through DAEX's servers.",
      "When they cannot, they connect through DAEX's relay. That connection is protected by TLS up to the relay, but it is not end-to-end encrypted: the relay can read what passes through it, including the chats, files and terminal output you open on another device.",
    ],
  },
  {
    id: "report",
    title: "Reporting a security problem",
    body: [
      `If you find a security problem in DAEX, email ${CONTACT_EMAIL} with what you found and how to reproduce it. Please do not post it publicly first.`,
    ],
  },
];

export function SecurityPage() {
  useDocumentTitle("DAEX Security");

  return (
    <Page>
      <section className="py-16 sm:py-20">
        <Container>
          <Reveal>
            <h1 className="text-4xl font-semibold tracking-tight text-fg sm:text-5xl">Security</h1>
            <p className="mt-6 max-w-2xl text-sm leading-relaxed text-muted-fg">
              How DAEX protects the secrets and code you give it, and where that protection ends. It covers the desktop app,
              the daex command line, DAEX on the web, DAEX Cloud and the iPhone app. For everything DAEX collects and where it
              goes, see the{" "}
              <Link className="focus-ring rounded-md text-fg underline underline-offset-2" to="/privacy">
                Privacy Policy
              </Link>
              .
            </p>
          </Reveal>

          <div className="mt-10 grid gap-6">
            {sections.map((section, index) => (
              <Reveal key={section.id} delay={Math.min(index * 0.04, 0.2)} amount="some">
                <div id={section.id} className="scroll-mt-24 rounded-[22px] border border-border bg-card/60 p-6 shadow-glass-sm">
                  <h2 className="text-sm font-semibold text-fg">{section.title}</h2>
                  <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted-fg">
                    {section.body.map((block, i) =>
                      typeof block === "string" ? (
                        <p key={i}>{block}</p>
                      ) : (
                        <ul key={i} className="list-disc space-y-1.5 pl-5">
                          {block.list.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      )
                    )}
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </Container>
      </section>
    </Page>
  );
}
