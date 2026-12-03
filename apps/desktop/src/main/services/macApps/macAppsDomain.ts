/**
 * Brain domain `mac_apps`: exposes all 7 "This Mac" native apps (Messages,
 * Contacts, Notes, Reminders, Calendar, Mail, Location) with the shared
 * 3-tier Read / Write / Delete approval card (`CONNECTION_APPROVAL_METADATA_KEY`).
 */

import { AdeExpectedError } from "../../../shared/expectedError";
import {
  COMPOSIO_BACKGROUND_APPROVAL_TTL_MS,
  CONNECTION_APPROVAL_METADATA_KEY,
  CONNECTION_APPROVAL_QUESTION_ID,
  type ComposioApprovalField,
  type ComposioApprovalTrigger,
  type ComposioToolTier,
  type ConnectionApprovalCardMetadata,
} from "../../../shared/composioConnections";
import {
  MAC_APP_IDS,
  MAC_APPS_META,
  type MacAppId,
  type MacAppSettings,
} from "../../../shared/types/macAppsIntegration";
import { cardWasDeclined, type CardRequestChatInput } from "../chat/chatCardRequest";
import type { MacAppsService } from "./macAppsService";

function parseMacAppId(raw: string): MacAppId {
  if ((MAC_APP_IDS as readonly string[]).includes(raw)) {
    return raw as MacAppId;
  }
  throw new AdeExpectedError(`Unknown Mac app '${raw || "(empty)"}'.`, "user");
}

function parseMacAppSettingsPatch(input: Record<string, unknown>): Partial<MacAppSettings> {
  const patch: Partial<MacAppSettings> = {};
  if (typeof input.connected === "boolean") patch.connected = input.connected;
  if (typeof input.readEnabled === "boolean") patch.readEnabled = input.readEnabled;
  if (input.writeMode === "ask" || input.writeMode === "auto" || input.writeMode === "off") {
    patch.writeMode = input.writeMode;
  }
  if (input.deleteMode === "ask" || input.deleteMode === "auto" || input.deleteMode === "off") {
    patch.deleteMode = input.deleteMode;
  }
  return patch;
}

export function buildMacAppsDomain(deps: {
  service: MacAppsService;
  requestChatInput: CardRequestChatInput | null;
}) {
  async function guardWriteOrDelete(input: {
    appId: MacAppId;
    tier: Exclude<ComposioToolTier, "read">;
    actionTitle: string;
    toolSlug: string;
    fields: ComposioApprovalField[];
    chatSessionId: string;
    trigger?: ComposioApprovalTrigger;
  }): Promise<boolean> {
    const status = await deps.service.getStatus(input.appId);
    if (!status.supported) {
      throw new AdeExpectedError(`${MAC_APPS_META[input.appId].name} is available on macOS only.`, "user");
    }
    if (!status.connected) {
      throw new AdeExpectedError(
        `${MAC_APPS_META[input.appId].name} is not connected on this Mac. Connect it in Settings › Integrations.`,
        "user",
      );
    }
    const mode = input.tier === "delete" ? status.deleteMode : status.writeMode;
    if (mode === "off") {
      throw new AdeExpectedError(
        `${MAC_APPS_META[input.appId].name} has ${input.tier} actions turned off in Settings › Integrations.`,
        "user",
      );
    }
    if (mode === "auto") return true;
    if (!input.chatSessionId || !deps.requestChatInput) {
      throw new AdeExpectedError(
        `${MAC_APPS_META[input.appId].name} requires your approval in a DAEX chat for ${input.actionTitle.toLowerCase()}.`,
        "user",
      );
    }

    const trigger = input.trigger ?? "person";
    const expiresAt = trigger === "person" ? null : Date.now() + COMPOSIO_BACKGROUND_APPROVAL_TTL_MS;
    const requestId = `mac_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const cardMeta: ConnectionApprovalCardMetadata = {
      requestId,
      source: "mac_app",
      askedBy: null,
      trigger,
      expiresAt,
      actions: [{
        connectionId: `mac:${input.appId}`,
        toolkitSlug: input.appId,
        accountLabel: `${MAC_APPS_META[input.appId].name} (This Mac)`,
        toolSlug: input.toolSlug,
        actionTitle: input.actionTitle,
        tier: input.tier,
        fields: input.fields,
      }],
    };

    const summary = input.fields.map((f) => `${f.label}: ${f.value}`).join("\n");
    const response = await deps.requestChatInput({
      chatSessionId: input.chatSessionId,
      title: `${MAC_APPS_META[input.appId].name}: ${input.actionTitle}?`,
      body: summary,
      timeoutMs: trigger === "person" ? 24 * 60 * 60_000 : COMPOSIO_BACKGROUND_APPROVAL_TTL_MS,
      allowsFreeform: false,
      eventDescription: `${MAC_APPS_META[input.appId].name}: ${input.actionTitle}`,
      providerMetadata: { [CONNECTION_APPROVAL_METADATA_KEY]: cardMeta },
      questions: [{
        id: CONNECTION_APPROVAL_QUESTION_ID,
        header: MAC_APPS_META[input.appId].name,
        question: `${input.actionTitle}?\n\n${summary}`,
        allowsFreeform: false,
        options: [
          { label: "Allow once", value: "allow_once", recommended: input.tier !== "delete" },
          { label: "Deny", value: "deny", recommended: input.tier === "delete" },
        ],
      }],
    });
    return !(response.timedOut || cardWasDeclined(response) || response.answers[CONNECTION_APPROVAL_QUESTION_ID]?.[0] !== "allow_once");
  }

  const str = (obj: Record<string, unknown>, key: string) =>
    typeof obj[key] === "string" ? (obj[key] as string).trim() : "";

  const parseTrigger = (raw: unknown): ComposioApprovalTrigger =>
    raw === "routine" || raw === "webhook" || raw === "bot" ? raw : "person";

  return {
    listStatuses: () => deps.service.listStatuses(),
    getStatus: (args?: unknown) => {
      const id = parseMacAppId(str((args ?? {}) as Record<string, unknown>, "id"));
      return deps.service.getStatus(id);
    },
    setSettings: (args?: unknown) => {
      const input = (args ?? {}) as Record<string, unknown>;
      const id = parseMacAppId(str(input, "id"));
      const rawPatch = input.patch && typeof input.patch === "object"
        ? input.patch as Record<string, unknown>
        : input;
      return deps.service.setSettings(id, parseMacAppSettingsPatch(rawPatch));
    },

    contactsSearch: (args?: unknown) => {
      const input = (args ?? {}) as Record<string, unknown>;
      return deps.service.searchContacts(str(input, "query"), typeof input.limit === "number" ? input.limit : 20);
    },

    notesList: (args?: unknown) => {
      const input = (args ?? {}) as Record<string, unknown>;
      return deps.service.listNotes({ query: str(input, "query"), limit: typeof input.limit === "number" ? input.limit : 20 });
    },
    async notesCreate(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const title = str(input, "title");
      const body = str(input, "body");
      const folder = str(input, "folder") || undefined;
      if (!title && !body) throw new AdeExpectedError("Provide a title or body for the note.", "user");
      const allowed = await guardWriteOrDelete({
        appId: "notes",
        tier: "write",
        actionTitle: "Create note",
        toolSlug: "MAC_NOTES_CREATE",
        fields: [
          ...(title ? [{ label: "Title", value: title }] : []),
          ...(folder ? [{ label: "Folder", value: folder }] : []),
          ...(body ? [{ label: "Content", value: body.slice(0, 300) }] : []),
        ],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { created: false, declined: true };
      return deps.service.createNote({ title, body, folder });
    },
    async notesDelete(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const id = str(input, "id");
      if (!id) throw new AdeExpectedError("Note id is required.", "user");
      const allowed = await guardWriteOrDelete({
        appId: "notes",
        tier: "delete",
        actionTitle: "Delete note",
        toolSlug: "MAC_NOTES_DELETE",
        fields: [{ label: "Note", value: str(input, "title") || id }],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { deleted: false, declined: true };
      return deps.service.deleteNote({ id });
    },

    remindersList: (args?: unknown) => {
      const input = (args ?? {}) as Record<string, unknown>;
      return deps.service.listReminders({
        list: str(input, "list") || undefined,
        includeCompleted: input.includeCompleted === true,
        limit: typeof input.limit === "number" ? input.limit : 30,
      });
    },
    async remindersCreate(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const name = str(input, "name");
      if (!name) throw new AdeExpectedError("Reminder name is required.", "user");
      const list = str(input, "list") || undefined;
      const dueDate = str(input, "dueDate") || undefined;
      const notes = str(input, "notes") || undefined;
      const allowed = await guardWriteOrDelete({
        appId: "reminders",
        tier: "write",
        actionTitle: "Create reminder",
        toolSlug: "MAC_REMINDERS_CREATE",
        fields: [
          { label: "Reminder", value: name },
          ...(list ? [{ label: "List", value: list }] : []),
          ...(dueDate ? [{ label: "Due", value: dueDate }] : []),
        ],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { created: false, declined: true };
      return deps.service.createReminder({ name, list, notes, dueDate });
    },
    async remindersComplete(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const id = str(input, "id");
      if (!id) throw new AdeExpectedError("Reminder id is required.", "user");
      const allowed = await guardWriteOrDelete({
        appId: "reminders",
        tier: "write",
        actionTitle: "Complete reminder",
        toolSlug: "MAC_REMINDERS_COMPLETE",
        fields: [{ label: "Reminder", value: str(input, "name") || id }],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { completed: false, declined: true };
      return deps.service.completeReminder({ id });
    },
    async remindersDelete(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const id = str(input, "id");
      if (!id) throw new AdeExpectedError("Reminder id is required.", "user");
      const allowed = await guardWriteOrDelete({
        appId: "reminders",
        tier: "delete",
        actionTitle: "Delete reminder",
        toolSlug: "MAC_REMINDERS_DELETE",
        fields: [{ label: "Reminder", value: str(input, "name") || id }],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { deleted: false, declined: true };
      return deps.service.deleteReminder({ id });
    },

    calendarList: (args?: unknown) => {
      const input = (args ?? {}) as Record<string, unknown>;
      return deps.service.listCalendarEvents({
        daysAhead: typeof input.daysAhead === "number" ? input.daysAhead : 7,
        limit: typeof input.limit === "number" ? input.limit : 30,
      });
    },
    async calendarCreate(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const title = str(input, "title");
      const startDate = str(input, "startDate");
      const endDate = str(input, "endDate");
      if (!title || !startDate || !endDate) {
        throw new AdeExpectedError("Calendar event requires title, startDate, and endDate.", "user");
      }
      const allowed = await guardWriteOrDelete({
        appId: "calendar",
        tier: "write",
        actionTitle: "Create calendar event",
        toolSlug: "MAC_CALENDAR_CREATE",
        fields: [
          { label: "Title", value: title },
          { label: "Starts", value: startDate },
          { label: "Ends", value: endDate },
          ...(str(input, "location") ? [{ label: "Location", value: str(input, "location") }] : []),
        ],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { created: false, declined: true };
      return deps.service.createCalendarEvent({
        title,
        startDate,
        endDate,
        calendar: str(input, "calendar") || undefined,
        location: str(input, "location") || undefined,
        notes: str(input, "notes") || undefined,
      });
    },
    async calendarDelete(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const id = str(input, "id");
      if (!id) throw new AdeExpectedError("Event id is required.", "user");
      const allowed = await guardWriteOrDelete({
        appId: "calendar",
        tier: "delete",
        actionTitle: "Delete calendar event",
        toolSlug: "MAC_CALENDAR_DELETE",
        fields: [{ label: "Event", value: str(input, "title") || id }],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { deleted: false, declined: true };
      return deps.service.deleteCalendarEvent({ id });
    },

    mailList: (args?: unknown) => {
      const input = (args ?? {}) as Record<string, unknown>;
      return deps.service.listMailMessages({
        query: str(input, "query"),
        limit: typeof input.limit === "number" ? input.limit : 20,
      });
    },
    async mailCompose(args?: unknown) {
      const input = (args ?? {}) as Record<string, unknown>;
      const to = str(input, "to");
      const subject = str(input, "subject");
      const body = str(input, "body");
      const send = input.send === true;
      if (!to || !subject) throw new AdeExpectedError("Mail requires to and subject.", "user");
      const allowed = await guardWriteOrDelete({
        appId: "mail",
        tier: "write",
        actionTitle: send ? "Send email" : "Create email draft",
        toolSlug: send ? "MAC_MAIL_SEND" : "MAC_MAIL_DRAFT",
        fields: [
          { label: "To", value: to },
          { label: "Subject", value: subject },
          ...(body ? [{ label: "Message", value: body.slice(0, 300) }] : []),
        ],
        chatSessionId: str(input, "chatSessionId"),
        trigger: parseTrigger(input.trigger),
      });
      if (!allowed) return { ok: false, declined: true };
      return deps.service.draftMailMessage({ to, subject, body, send });
    },

    locationGet: () => deps.service.getLocation(),
  };
}

export type MacAppsDomain = ReturnType<typeof buildMacAppsDomain>;
