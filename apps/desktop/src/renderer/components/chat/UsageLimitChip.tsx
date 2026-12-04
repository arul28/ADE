import React from "react";
import { Clock } from "@phosphor-icons/react";

import type { AgentChatUsageLimitResume, OpenProjectBinding } from "../../../shared/types";
import { usageLimitChip } from "../../../shared/usageLimitResumePresentation";
import { showToast } from "../app/toast/toastStore";
import { StatusChip, type StatusChipAction } from "../ui/notice/StatusChip";
import { useAgentChatApi } from "./agentChatApi";
import { withChatPin } from "./chatMachinePin";
import { noteTipMoment } from "../../onboarding/tipMoments";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/**
 * The usage-limit chip in the composer's status row. It sits beside the other
 * chips (lifecycle, branch, compact-first) and works like compact-first: one
 * toggle turns auto-resume off (`Cancel`) and back on (`Resume in 2h`). When
 * another account has room and ADE has not already moved the chat there,
 * `Continue on <account>` sits beside it. A provider that only says "limit
 * reached" gets the bare chip.
 */
export function UsageLimitChip({
  sessionId,
  resume,
  runtimePin = null,
  onAddBackup,
}: {
  sessionId: string;
  resume: AgentChatUsageLimitResume;
  runtimePin?: OpenProjectBinding | null;
  /** Present when the chat has no fallback chain and can take one: opens its editor. */
  onAddBackup?: () => void;
}) {
  const agentChatApi = useAgentChatApi();
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [busy, setBusy] = React.useState(false);
  const model = usageLimitChip(resume, nowMs);

  React.useEffect(() => noteTipMoment("usage-limit"), []);

  // One interval, sized by the model: a minute while the reset is far off, a
  // second inside the last five minutes, none for a static state.
  const refreshMs = model.refreshMs;
  React.useEffect(() => {
    if (refreshMs == null) return undefined;
    const tick = () => {
      if (document.visibilityState === "visible") setNowMs(Date.now());
    };
    const intervalId = window.setInterval(tick, refreshMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refreshMs]);

  // An action belongs to the state and chat it was pressed for. Bumping the run
  // token orphans one still in flight, so its late result neither speaks about
  // a state nobody is looking at nor clears a newer press's `busy`.
  const runTokenRef = React.useRef(0);
  React.useEffect(() => {
    runTokenRef.current += 1;
    setBusy(false);
  }, [resume.state, sessionId]);

  const run = (action: () => Promise<string | null>) => {
    if (busy) return;
    const token = runTokenRef.current;
    setBusy(true);
    void action()
      .then((refusal) => {
        if (token !== runTokenRef.current) return;
        if (refusal) showToast({ tone: "warning", title: "Usage limit", message: refusal });
      })
      .catch((error: unknown) => {
        if (token !== runTokenRef.current) return;
        showToast({ tone: "error", title: "Usage limit", message: plainErrorText(error, `${BRAND.NAME} couldn't change the usage limit.`) });
      })
      .finally(() => {
        if (token === runTokenRef.current) setBusy(false);
      });
  };

  const actions: StatusChipAction[] = [];
  const alternate = resume.alternateAccount;
  if (alternate?.instanceId && alternate.label && resume.state !== "resuming") {
    actions.push({
      label: `Continue on ${alternate.label}`,
      disabled: busy,
      testId: "usage-limit-continue-on-account",
      onClick: () => run(async () => {
        const send = agentChatApi.continueUsageLimitOnAlternate;
        if (typeof send !== "function") return `This ${BRAND.NAME} runtime can't switch accounts yet. Update the app and try again.`;
        const result = await withChatPin(runtimePin, (chatPin) => send({ sessionId }, chatPin));
        return result.ok ? null : result.message;
      }),
    });
  }
  if (onAddBackup && resume.state !== "resuming") {
    actions.push({
      label: "Add a backup",
      title: "Pick backup models. When you save, this chat moves to the first one that can run and continues.",
      disabled: busy,
      testId: "usage-limit-add-backup",
      onClick: onAddBackup,
    });
  }
  if (model.toggle) {
    const { enable } = model.toggle;
    actions.push({
      label: model.toggle.label,
      title: model.toggle.title,
      disabled: busy,
      testId: "usage-limit-auto-resume-toggle",
      onClick: () => run(async () => {
        await withChatPin(runtimePin, (chatPin) => agentChatApi.updateSession({ sessionId, autoContinueAtUsageLimit: enable }, chatPin));
        return null;
      }),
    });
  }

  return (
    <StatusChip
      tone="warning"
      icon={<Clock size={10} weight="bold" />}
      label="Usage limit reached"
      detail={model.detail}
      tooltip={model.tooltip}
      actions={actions}
      testId="usage-limit-chip"
      dataAttributes={{ "data-usage-limit-state": resume.state }}
    />
  );
}
