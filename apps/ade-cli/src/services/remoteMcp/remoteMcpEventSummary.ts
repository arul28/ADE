import { redactOutgoingChatText } from "../../../../desktop/src/main/utils/redaction";
import type { McpEventName } from "./remoteMcpEventHub";

/**
 * One plain line per event that an app can say to the person as it is, with
 * no other call: "Fix login finished its turn: Opened PR #12." Built when an
 * app reads the event, from the fields the event already carries; at most
 * 200 characters, secrets removed.
 */

const MAX_SUMMARY_CHARS = 200;

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The first sentence or line of a reply, on one line. */
function firstLine(value: string): string {
  const line = value.replace(/```[\s\S]*?(```|$)/g, " ").replace(/\s+/g, " ").trim();
  const sentence = /^(.+?[.!?])(\s|$)/.exec(line)?.[1];
  return sentence && sentence.length >= 12 ? sentence : line;
}

const NEEDS: Record<string, string> = {
  approval: "needs your approval to go on",
  permissions: "needs your approval to go on",
  model_selection: "wants you to pick a model",
  plan_approval: "wants you to approve its plan",
  question: "has a question for you",
  structured_question: "has a question for you",
  cli_prompt: "waits on you in its terminal",
};

const PR_WORDS: Record<string, string> = {
  opened: "was opened",
  reopened: "was reopened",
  closed: "was closed",
  merged: "was merged",
  checks_failing: "has failing checks",
  review_requested: "needs a review",
  changes_requested: "got a request for changes",
  merge_ready: "is ready to merge",
};

function turnSummary(chat: string, data: Record<string, unknown>, reply: string | null | undefined): string {
  const scheduled = data.trigger === "schedule";
  const ran = scheduled ? "ran on schedule" : "finished its turn";
  if (data.outcome === "failed") return `${chat} failed${text(data.error) ? `: ${text(data.error)}` : "."}`;
  if (data.outcome === "interrupted") return `${chat} was stopped before it finished.`;
  if (reply === undefined) return `${chat} ${ran}.`;
  if (reply) return `${chat} ${ran}: ${firstLine(reply)}`;
  if (scheduled) return `${chat} ran on schedule and found nothing to report.`;
  return `${chat} finished its turn with no reply.`;
}

/**
 * `data` is the event's data as an app gets it; `reply` the turn's reply text
 * when it was read (null: it has none), undefined when it was not read.
 */
export function eventSummary(name: McpEventName, data: Record<string, unknown>, reply: string | null | undefined): string {
  const chat = text(data.title) ?? "A chat";
  let line: string;
  switch (name) {
    case "chat.turn_ended":
      line = turnSummary(chat, data, reply);
      break;
    case "chat.needs_input": {
      const what = data.secret === true ? "needs a secret from you" : NEEDS[String(data.kind)] ?? "waits on your answer";
      line = `${chat} ${what}${text(data.description) ? `: ${text(data.description)}` : "."}`;
      break;
    }
    case "chat.input_resolved":
      line = `${chat}: its request was ${data.resolution === "accepted" ? "answered" : data.resolution === "declined" ? "declined" : "cancelled"}.`;
      break;
    case "chat.child_finished": {
      if (data.kind === "background_job") {
        line = `${chat}: a background job it waited on ${data.status === "lost" ? "was lost" : "finished"}.`;
        break;
      }
      const child = text(data.childTitle) ?? "a chat it started";
      const how = data.status === "failed" ? "failed" : data.status === "stopped" ? "was stopped" : "finished its turn";
      line = `${chat}: ${child} ${how}${text(data.childSummary) ? `: ${firstLine(text(data.childSummary)!)}` : "."}`;
      break;
    }
    case "chat.notified":
      line = `${chat} notified you${text(data.notice) ? `: ${text(data.notice)}` : "."}${text(data.body) ? ` ${firstLine(text(data.body)!)}` : ""}`;
      break;
    case "chat.proof": {
      const what = data.kind === "video" ? "a video" : "a picture";
      const more = typeof data.more === "number" && data.more > 0 ? ` (and ${data.more} more)` : "";
      const caption = text(data.caption)?.replace(/[.!?]+$/, "");
      line = `${chat} filed ${what} as proof${caption ? `: ${caption}` : ""}${more}.`;
      break;
    }
    case "chat.usage_limit":
      line = data.state === "resumed"
        ? `${chat} resumed after its usage limit.`
        : `${chat} paused at its usage limit${data.autoResume === true && text(data.resumesAt) ? `; DAEX resumes it at ${text(data.resumesAt)}` : "."}`;
      break;
    case "chat.deleted":
      line = `${chat} was deleted.`;
      break;
    case "pr.changed": {
      const pr = `PR #${String(data.prNumber ?? "?")}${text(data.title) ? ` "${text(data.title)}"` : ""}`;
      const kind = String(data.kind);
      line = PR_WORDS[kind]
        ? `${pr} ${PR_WORDS[kind]}.`
        : kind === "checks_changed" ? `${pr}: checks are now ${String(data.checksStatus)}.`
          : kind === "review_changed" ? `${pr}: review is now ${String(data.reviewStatus)}.`
            : `${pr} is now ${String(data.state)}.`;
      break;
    }
    default: {
      // Every event name has its case: a new one is a type error here. Still a safe line at run time.
      const unhandled: never = name;
      void unhandled;
      line = `${chat} changed.`;
    }
  }
  const clean = redactOutgoingChatText(line).replace(/\s+/g, " ").trim();
  return clean.length > MAX_SUMMARY_CHARS ? `${clean.slice(0, MAX_SUMMARY_CHARS - 1)}…` : clean;
}
