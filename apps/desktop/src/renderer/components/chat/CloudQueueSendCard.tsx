import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { CloudLaunchRecord } from "../../../shared/accountCloudLaunches";
import { captureError } from "../../../shared/sentry/capture";
import { openExternalUrl } from "../../lib/openExternal";
import { Banner } from "../ui/notice";
import { CloudSignInCodeField } from "./launch/CloudSignInCodeField";
import { cloudSignInStepWords } from "../../../shared/cloudSignInStep";
import { BRAND } from "../../../shared/brand";

/** A message this pane queued for an ADE Cloud chat whose computer was asleep, gone, or moving or changing size. */
export type CloudQueueSend = {
  chatId: string;
  /** `moving`: the server holds it while a move of the computer runs (`CloudWakeOutcome`). */
  wake: "awake" | "waking" | "launching" | "moving";
  /** With `launching`: the launch that continues this chat on a new computer. */
  launchId: string | null;
  text: string;
};

/** The card's title once the message is queued, by what the computer does for it. */
const SENT_TITLE: Record<CloudQueueSend["wake"], string> = {
  moving: `Sent. ${BRAND.CLOUD_NAME} keeps your message while this lane moves, and the agent gets it on the new computer.`,
  waking: `Sent. Your ${BRAND.CLOUD_NAME} computer is waking, and the agent gets your message when it is up.`,
  awake: `Sent to your ${BRAND.CLOUD_NAME} computer.`,
  // A launch with no id to follow.
  launching: `Sent to your ${BRAND.CLOUD_NAME} computer.`,
};

/** The step a continue launch is at, in the chat's words. */
function launchTitle(record: CloudLaunchRecord | null): string {
  switch (record?.state) {
    case "failed":
      return record.error?.trim() || `${BRAND.CLOUD_NAME} couldn't continue this chat on a new computer.`;
    case "cancelled":
      return "The new computer for this chat was cancelled. Your message wasn't sent.";
    case "waiting_for_sign_in":
      return record.signIn?.reason?.trim() || `Sign in to ${record.signIn?.label ?? "the agent"} so the chat goes on.`;
    case "needs_approval":
      return "Confirm the new computer's sign-in to your account.";
    case "joining":
    case "joined":
      return `Setting up this lane's new ${BRAND.CLOUD_NAME} computer…`;
    case "running":
    case "done":
      return `The chat goes on on this lane's new ${BRAND.CLOUD_NAME} computer.`;
    default:
      return `Making a new ${BRAND.CLOUD_NAME} computer for this lane…`;
  }
}

/**
 * The chat's own card after a message went to the account's queue: the
 * computer wakes, or (its computer gone) a new one continues this same chat
 * and the card follows that launch. The launch is read when the card opens,
 * when ADE Cloud's status changes, when the window takes focus, and when its
 * message leaves the account's queue (`queued`: the pane's queue reads follow
 * the wait, `useAdeCloudChatQueue`), delivered, failed or cancelled. No timer
 * of its own. Account level, by the launch id: no pin.
 */
export function CloudQueueSendCard({
  send,
  queued,
  style,
  onDone,
  onRestore,
}: {
  send: CloudQueueSend;
  /** The account's queue still holds the launch's message; its change reads the launch again. */
  queued: boolean;
  style?: CSSProperties;
  onDone: () => void;
  /** Puts a message that wasn't sent back in the box. */
  onRestore: (text: string) => void;
}) {
  const [record, setRecord] = useState<CloudLaunchRecord | null>(null);
  const launchId = send.wake === "launching" ? send.launchId : null;
  const seqRef = useRef(0);
  const read = useCallback(() => {
    const status = window.ade?.cloud?.serverLaunchStatus;
    if (!launchId || !status) return;
    const seq = ++seqRef.current;
    void status(launchId).then(
      (next) => {
        if (seq === seqRef.current && next) setRecord(next);
      },
      // The card keeps its last record; the next focus or status change reads again.
      (error: unknown) => {
        captureError(error, { level: "warning", handled: true, fingerprint: ["ade-cloud", "queue-send-launch-status"] });
      },
    );
  }, [launchId]);
  useEffect(() => {
    if (!launchId) return undefined;
    read();
    window.addEventListener("focus", read);
    const off = window.ade?.cloud?.onStatusChanged?.(read) ?? null;
    return () => {
      window.removeEventListener("focus", read);
      off?.();
    };
  }, [launchId, read]);
  // The message left the queue: the launch ended (or failed, or was cancelled), so its step is read now.
  const queuedBefore = useRef(queued);
  useEffect(() => {
    if (queuedBefore.current === queued) return;
    queuedBefore.current = queued;
    if (!queued) read();
  }, [queued, read]);

  if (!launchId) {
    return (
      <Banner
        layout="inline"
        style={style}
        model={{
          id: "chat-cloud-queued",
          tone: "info",
          busy: send.wake === "waking" || send.wake === "moving",
          title: SENT_TITLE[send.wake],
          detail: "You can leave this chat.",
          dismiss: { onDismiss: onDone },
        }}
      />
    );
  }

  const failed = record?.state === "failed" || record?.state === "cancelled";
  const started = record?.state === "running" || record?.state === "done";
  const signIn = record?.state === "waiting_for_sign_in" ? record.signIn ?? null : null;
  const approval = record?.state === "needs_approval" ? record.approval : null;
  // The step's words, as on a launch card (no free-model move: this chat keeps its provider). Worked out on each render.
  const words = signIn ? cloudSignInStepWords(signIn, Date.now()) : null;
  const signInLine = words ? [signIn?.kind === "api_key" || signIn?.kind === "desktop" ? null : words.instruction, words.timeLeft, words.charge].filter(Boolean).join(" ") : "";
  const actions = [
    ...(failed ? [{ label: "Put back", onClick: () => { onRestore(send.text); onDone(); } }] : []),
    ...(signIn?.url ? [{ label: "Open sign-in", onClick: () => openExternalUrl(signIn.url!) }] : []),
    ...(approval ? [{ label: "Confirm", onClick: () => openExternalUrl(approval.url) }] : []),
  ];
  return (
    <Banner
      layout="inline"
      style={style}
      model={{
        id: "chat-cloud-continue",
        tone: failed ? "error" : signIn || approval ? "warning" : started ? "success" : "info",
        busy: !failed && !started && !signIn && !approval,
        title: launchTitle(record),
        detail: failed
          ? "Your message wasn't sent. Put it back in the box to send it again."
          : started
            ? null
            : signInLine || "Your message goes to the agent once the computer is up. You can leave this chat.",
        report: failed ? false : undefined,
        actions,
        extra: signIn?.userCode
          ? <span className="ade-signin-code" aria-label="Sign-in code">{signIn.userCode}</span>
          : signIn?.jobId && (signIn.needsPastedCode || signIn.kind === "url_paste")
            ? <CloudSignInCodeField key={`${signIn.jobId}:${signIn.url ?? ""}`} jobId={signIn.jobId} instanceId={record?.instanceId ?? null} className="text-[12px]" onSent={read} />
            : undefined,
        dismiss: failed || started ? { onDismiss: onDone } : undefined,
      }}
    />
  );
}
