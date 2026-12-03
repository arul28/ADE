/**
 * `daex apps …` (Composio app connections + secret-free stdio MCP bridge for
 * all 13 providers) and the 6 new "This Mac" native app CLI commands:
 * `daex contacts`, `daex notes`, `daex reminders`, `daex calendar`, `daex mail`,
 * and `daex location`.
 */

import readline from "node:readline";
import {
  CliUsageError,
  actionStep,
  firstPositional,
  hasHelpFlag,
  readValue,
  type CliPlan,
} from "./cli";

const APPS_HELP = `
  DAEX apps (connected third-party apps via Composio)

    $ daex apps list --text                          List connected apps, labels, Where & tiers
    $ daex apps connect <app> --reason "…"           Ask the person in chat to connect an app
    $ daex apps approvals --text                     List open approval requests
    $ daex apps mcp                                  Secret-free stdio MCP bridge for agents
`;

const VALUE_FLAGS = new Set([
  "--reason", "--session", "--query", "-q", "--limit", "--title", "--body", "--text",
  "--folder", "--id", "--name", "--list", "--due", "--notes", "--start", "--end",
  "--calendar", "--location", "--days", "--to", "--subject",
]);

function extractPositionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("-")) {
      if (!token.includes("=") && VALUE_FLAGS.has(token)) {
        i += 1;
      }
      continue;
    }
    out.push(token);
  }
  return out;
}

export function buildAppsPlan(args: string[]): CliPlan {
  if (hasHelpFlag(args)) return { kind: "help", text: APPS_HELP };
  const positionals = extractPositionals(args);
  const sub = positionals[0] ?? firstPositional(args) ?? "list";
  if (sub === "mcp") {
    return { kind: "apps-mcp-stdio", rest: args };
  }
  if (sub === "list" || sub === "status") {
    return {
      kind: "execute",
      label: "apps list",
      steps: [actionStep("result", "composio_apps", "list", { sync: true })],
    };
  }
  if (sub === "connect") {
    const slug = positionals[1]?.trim().toLowerCase() ?? "";
    const reason = readValue(args, ["--reason"])?.trim() ?? "";
    if (!slug) throw new CliUsageError("daex apps connect needs an app name, e.g. daex apps connect gmail --reason \"…\"");
    return {
      kind: "execute",
      label: `apps connect ${slug}`,
      steps: [actionStep("result", "composio_apps", "requestConnect", {
        toolkitSlug: slug,
        reason,
        chatSessionId: (process.env.ADE_CHAT_SESSION_ID ?? "").trim(),
      })],
      minTimeoutMs: 11 * 60_000,
      progressNotice: `Asked the person to connect ${slug}…`,
    };
  }
  if (sub === "approvals") {
    const chatSessionId = readValue(args, ["--session"])?.trim() || undefined;
    return {
      kind: "execute",
      label: "apps approvals",
      steps: [actionStep("result", "composio_apps", "listApprovals", {
        ...(chatSessionId ? { chatSessionId } : {}),
      })],
    };
  }
  throw new CliUsageError(`Unknown apps command "${sub}". Use list, connect, approvals, or mcp.`);
}

export function buildMacAppPlan(primary: string, args: string[]): CliPlan {
  const positionals = extractPositionals(args);
  const sub = positionals[0] ?? "list";
  const chatSessionId = (process.env.ADE_CHAT_SESSION_ID ?? "").trim();
  const trigger = (process.env.ADE_TRIGGER_KIND || "person").trim();

  if (primary === "contacts") {
    const query = readValue(args, ["--query", "-q"]) ?? positionals.find((p) => p !== "search" && p !== "list") ?? "";
    const limit = Number(readValue(args, ["--limit"]) ?? 20);
    return {
      kind: "execute",
      label: "contacts search",
      steps: [actionStep("result", "mac_apps", "contactsSearch", { query, limit })],
    };
  }

  if (primary === "notes") {
    if (sub === "create" || sub === "add") {
      const title = readValue(args, ["--title"]) ?? "";
      const body = readValue(args, ["--body", "--text"]) ?? "";
      const folder = readValue(args, ["--folder"]) ?? undefined;
      return {
        kind: "execute",
        label: "notes create",
        steps: [actionStep("result", "mac_apps", "notesCreate", { title, body, folder, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    if (sub === "delete" || sub === "rm") {
      const id = readValue(args, ["--id"]) ?? positionals[1] ?? "";
      return {
        kind: "execute",
        label: "notes delete",
        steps: [actionStep("result", "mac_apps", "notesDelete", { id, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    const query = readValue(args, ["--query", "-q"]) ?? "";
    const limit = Number(readValue(args, ["--limit"]) ?? 20);
    return {
      kind: "execute",
      label: "notes list",
      steps: [actionStep("result", "mac_apps", "notesList", { query, limit })],
    };
  }

  if (primary === "reminders") {
    if (sub === "create" || sub === "add") {
      const name = readValue(args, ["--name", "--title"]) ?? "";
      const list = readValue(args, ["--list"]) ?? undefined;
      const dueDate = readValue(args, ["--due"]) ?? undefined;
      const notes = readValue(args, ["--notes"]) ?? undefined;
      return {
        kind: "execute",
        label: "reminders create",
        steps: [actionStep("result", "mac_apps", "remindersCreate", { name, list, dueDate, notes, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    if (sub === "complete" || sub === "done") {
      const id = readValue(args, ["--id"]) ?? positionals[1] ?? "";
      return {
        kind: "execute",
        label: "reminders complete",
        steps: [actionStep("result", "mac_apps", "remindersComplete", { id, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    if (sub === "delete" || sub === "rm") {
      const id = readValue(args, ["--id"]) ?? positionals[1] ?? "";
      return {
        kind: "execute",
        label: "reminders delete",
        steps: [actionStep("result", "mac_apps", "remindersDelete", { id, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    const list = readValue(args, ["--list"]) ?? undefined;
    const limit = Number(readValue(args, ["--limit"]) ?? 30);
    return {
      kind: "execute",
      label: "reminders list",
      steps: [actionStep("result", "mac_apps", "remindersList", { list, limit })],
    };
  }

  if (primary === "calendar") {
    if (sub === "create" || sub === "add") {
      const title = readValue(args, ["--title"]) ?? "";
      const startDate = readValue(args, ["--start"]) ?? "";
      const endDate = readValue(args, ["--end"]) ?? "";
      const calendar = readValue(args, ["--calendar"]) ?? undefined;
      const location = readValue(args, ["--location"]) ?? undefined;
      const notes = readValue(args, ["--notes"]) ?? undefined;
      return {
        kind: "execute",
        label: "calendar create",
        steps: [actionStep("result", "mac_apps", "calendarCreate", { title, startDate, endDate, calendar, location, notes, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    if (sub === "delete" || sub === "rm") {
      const id = readValue(args, ["--id"]) ?? positionals[1] ?? "";
      return {
        kind: "execute",
        label: "calendar delete",
        steps: [actionStep("result", "mac_apps", "calendarDelete", { id, chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    const daysAhead = Number(readValue(args, ["--days"]) ?? 7);
    const limit = Number(readValue(args, ["--limit"]) ?? 30);
    return {
      kind: "execute",
      label: "calendar list",
      steps: [actionStep("result", "mac_apps", "calendarList", { daysAhead, limit })],
    };
  }

  if (primary === "mail") {
    if (sub === "draft" || sub === "send") {
      const to = readValue(args, ["--to"]) ?? "";
      const subject = readValue(args, ["--subject"]) ?? "";
      const body = readValue(args, ["--body", "--text"]) ?? "";
      return {
        kind: "execute",
        label: `mail ${sub}`,
        steps: [actionStep("result", "mac_apps", "mailCompose", { to, subject, body, send: sub === "send", chatSessionId, trigger })],
        minTimeoutMs: 31 * 60_000,
      };
    }
    const query = readValue(args, ["--query", "-q"]) ?? "";
    const limit = Number(readValue(args, ["--limit"]) ?? 20);
    return {
      kind: "execute",
      label: "mail list",
      steps: [actionStep("result", "mac_apps", "mailList", { query, limit })],
    };
  }

  if (primary === "location") {
    return {
      kind: "execute",
      label: "location get",
      steps: [actionStep("result", "mac_apps", "locationGet", {})],
    };
  }

  throw new CliUsageError(`Unknown command "${primary}".`);
}

/**
 * Secret-free stdio JSON-RPC 2.0 MCP bridge (`daex apps mcp`).
 *
 * Reads newline-delimited JSON-RPC messages from stdin, forwards each to the
 * local DAEX brain's `composio_apps.mcpCall` action (which attaches a fresh
 * Clerk token + machine key and handles the 45-second bounded approval card),
 * and writes JSON-RPC responses back to stdout.
 */
export async function runAppsMcpStdio(
  callBrainAction: (action: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  // Canonical ADE_* names: envAliasesInit folds any DAEX_* vars into ADE_* at startup.
  const chatSessionId = (process.env.ADE_CHAT_SESSION_ID ?? "").trim();
  const subjectId = (process.env.ADE_BOT_SUBJECT_ID || process.env.ADE_SUBJECT_ID || "").trim();
  const trigger = (process.env.ADE_TRIGGER_KIND || "person").trim();
  const rawProjectKeys = (process.env.DAEX_PROJECT_REPO_KEYS || process.env.ADE_PROJECT_REPO_KEYS || "").trim();
  const projectKeys = rawProjectKeys
    ? rawProjectKeys.split(",").map((k) => k.trim()).filter(Boolean)
    : [];
  const isPersonalChat = (process.env.DAEX_IS_PERSONAL_CHAT || process.env.ADE_IS_PERSONAL_CHAT || "").trim() === "1";

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const writeLine = (payload: unknown) => {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const id = msg.id;
    const method = typeof msg.method === "string" ? msg.method : "";
    // Notifications (no id) require no JSON-RPC response.
    if (id === undefined) continue;

    if (method === "ping") {
      writeLine({ jsonrpc: "2.0", id, result: {} });
      continue;
    }

    try {
      const response = await callBrainAction("mcpCall", {
        rpcBody: msg,
        chatSessionId,
        ...(subjectId ? { subjectId } : {}),
        ...(projectKeys.length ? { projectKeys } : {}),
        ...(isPersonalChat ? { isPersonalChat: true } : {}),
        trigger,
      });
      if (response && typeof response === "object" && "jsonrpc" in response) {
        writeLine({ ...(response as Record<string, unknown>), id });
      } else {
        writeLine({ jsonrpc: "2.0", id, result: response });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeLine({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `DAEX apps error: ${message}` }],
          isError: true,
        },
      });
    }
  }
}
