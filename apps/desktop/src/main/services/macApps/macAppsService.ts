/**
 * Native macOS integrations service for all 7 "This Mac" apps:
 * Messages (delegated to existing MessagesIntegrationService), Contacts,
 * Notes, Reminders, Calendar, Mail, and Location.
 *
 * Security & cross-platform rules:
 * - On Windows and Linux, every app reports `supported: false` cleanly and no
 *   macOS command is ever spawned.
 * - Every JXA (`osascript -l JavaScript`) invocation passes user inputs strictly
 *   through environment variables (`DAEX_MAC_APP_INPUT`), never string-spliced
 *   into script source.
 * - Settings live in `<userDataDir>/mac-apps-integration.json` (`0o600`), with
 *   Messages synchronized seamlessly with `MessagesIntegrationService`.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { AdeExpectedError } from "../../../shared/expectedError";
import {
  MAC_APP_IDS,
  MAC_APPS_META,
  type MacAppId,
  type MacAppSettings,
  type MacAppStatus,
  type MacCalendarEventRecord,
  type MacContactRecord,
  type MacLocationRecord,
  type MacMailMessageRecord,
  type MacNoteRecord,
  type MacReminderRecord,
} from "../../../shared/types/macAppsIntegration";
import type {
  MessagesIntegrationSettings,
  MessagesIntegrationStatus,
} from "../../../shared/types/messagesIntegration";

export type MacAppsMessagesBridge = {
  status: () => Promise<MessagesIntegrationStatus>;
  setSettings: (patch: Partial<MessagesIntegrationSettings>) => Promise<MessagesIntegrationStatus>;
};

const execFileAsync = promisify(execFile);
const JXA_TIMEOUT_MS = 15_000;
const JXA_MAX_BUFFER = 4 * 1024 * 1024;

function defaultSettingsFor(id: MacAppId): MacAppSettings {
  const meta = MAC_APPS_META[id];
  return {
    connected: false,
    readEnabled: true,
    writeMode: meta.supportsWrite ? "ask" : "off",
    deleteMode: meta.supportsDelete ? "ask" : "off",
  };
}

function isMac(): boolean {
  return process.platform === "darwin";
}

async function runJxa<T>(script: string, input: Record<string, unknown> = {}): Promise<T> {
  if (!isMac()) {
    throw new AdeExpectedError("This integration is available on macOS only.", "user");
  }
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script],
      {
        timeout: JXA_TIMEOUT_MS,
        maxBuffer: JXA_MAX_BUFFER,
        env: {
          ...process.env,
          DAEX_MAC_APP_INPUT: JSON.stringify(input),
        },
      },
    );
    const trimmed = stdout.trim();
    return (trimmed ? JSON.parse(trimmed) : null) as T;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/not authorized|not permitted|-1743|privacy|tcc/i.test(msg)) {
      throw new AdeExpectedError(
        "macOS blocked access to this app. Allow DAEX in System Settings › Privacy & Security and try again.",
        "user",
      );
    }
    throw new AdeExpectedError(`macOS app command failed: ${msg.slice(0, 220)}`, "user");
  }
}

export function createMacAppsService(args: {
  userDataDir: string;
  messagesBridge?: MacAppsMessagesBridge | null;
}) {
  const settingsPath = path.join(args.userDataDir, "mac-apps-integration.json");

  const readAllSettings = (): Record<MacAppId, MacAppSettings> => {
    let parsed: Partial<Record<MacAppId, Partial<MacAppSettings>>> = {};
    try {
      parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Partial<Record<MacAppId, Partial<MacAppSettings>>>;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code && code !== "ENOENT") {
        console.warn("[mac-apps] failed to read settings:", error instanceof Error ? error.message : String(error));
      }
      parsed = {};
    }
    const out = {} as Record<MacAppId, MacAppSettings>;
    for (const id of MAC_APP_IDS) {
      const def = defaultSettingsFor(id);
      const saved = parsed[id];
      out[id] = {
        connected: saved?.connected === true,
        readEnabled: saved?.readEnabled !== false,
        writeMode: saved?.writeMode === "auto" || saved?.writeMode === "off" || saved?.writeMode === "ask"
          ? saved.writeMode
          : def.writeMode,
        deleteMode: saved?.deleteMode === "auto" || saved?.deleteMode === "off" || saved?.deleteMode === "ask"
          ? saved.deleteMode
          : def.deleteMode,
      };
    }
    return out;
  };

  const writeAllSettings = (next: Record<MacAppId, MacAppSettings>) => {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2), { mode: 0o600 });
  };

  function mapMessagesStatus(ms: MessagesIntegrationStatus): MacAppStatus {
    return {
      id: "messages",
      supported: ms.supported,
      connected: ms.connected,
      readEnabled: ms.readTexts,
      writeMode: !ms.sendTexts ? "off" : ms.sendWithoutAsking ? "auto" : "ask",
      deleteMode: "off",
      access: ms.access,
    };
  }

  async function statusOf(id: MacAppId): Promise<MacAppStatus> {
    if (id === "messages" && args.messagesBridge) {
      return mapMessagesStatus(await args.messagesBridge.status());
    }
    const all = readAllSettings();
    const s = all[id];
    if (!isMac()) {
      return { id, ...s, supported: false, access: "unsupported" };
    }
    return {
      id,
      ...s,
      supported: true,
      access: "ok",
    };
  }

  function assertEnabled(id: MacAppId, op: "read" | "write" | "delete"): MacAppSettings {
    if (!isMac()) {
      throw new AdeExpectedError(`${MAC_APPS_META[id].name} is available on macOS only.`, "user");
    }
    const s = readAllSettings()[id];
    if (!s.connected) {
      throw new AdeExpectedError(`${MAC_APPS_META[id].name} is not connected on this Mac. Connect it in Settings › Integrations.`, "user");
    }
    if (op === "read" && !s.readEnabled) {
      throw new AdeExpectedError(`Reading ${MAC_APPS_META[id].name} is turned off in Settings › Integrations.`, "user");
    }
    if (op === "write" && s.writeMode === "off") {
      throw new AdeExpectedError(`Writing to ${MAC_APPS_META[id].name} is turned off in Settings › Integrations.`, "user");
    }
    if (op === "delete" && s.deleteMode === "off") {
      throw new AdeExpectedError(`Deleting in ${MAC_APPS_META[id].name} is turned off in Settings › Integrations.`, "user");
    }
    return s;
  }

  return {
    async listStatuses(): Promise<MacAppStatus[]> {
      return Promise.all(MAC_APP_IDS.map((id) => statusOf(id)));
    },

    async getStatus(id: MacAppId): Promise<MacAppStatus> {
      return statusOf(id);
    },

    async setSettings(id: MacAppId, patch: Partial<MacAppSettings>): Promise<MacAppStatus> {
      if (id === "messages" && args.messagesBridge) {
        const mapped: Partial<MessagesIntegrationSettings> = {};
        if (typeof patch.connected === "boolean") mapped.connected = patch.connected;
        if (typeof patch.readEnabled === "boolean") mapped.readTexts = patch.readEnabled;
        if (patch.writeMode === "off") {
          mapped.sendTexts = false;
          mapped.sendWithoutAsking = false;
        } else if (patch.writeMode === "ask") {
          mapped.sendTexts = true;
          mapped.sendWithoutAsking = false;
        } else if (patch.writeMode === "auto") {
          mapped.sendTexts = true;
          mapped.sendWithoutAsking = true;
        }
        return mapMessagesStatus(await args.messagesBridge.setSettings(mapped));
      }
      if (!isMac()) {
        throw new AdeExpectedError(`${MAC_APPS_META[id].name} is available on macOS only.`, "user");
      }
      const all = readAllSettings();
      const cur = all[id];
      const meta = MAC_APPS_META[id];
      all[id] = {
        connected: typeof patch.connected === "boolean" ? patch.connected : cur.connected,
        readEnabled: typeof patch.readEnabled === "boolean" ? patch.readEnabled : cur.readEnabled,
        writeMode: meta.supportsWrite && (patch.writeMode === "ask" || patch.writeMode === "auto" || patch.writeMode === "off")
          ? patch.writeMode
          : cur.writeMode,
        deleteMode: meta.supportsDelete && (patch.deleteMode === "ask" || patch.deleteMode === "auto" || patch.deleteMode === "off")
          ? patch.deleteMode
          : cur.deleteMode,
      };
      writeAllSettings(all);
      return statusOf(id);
    },

    /* ---- Contacts ---- */
    async searchContacts(query: string, limit = 20): Promise<MacContactRecord[]> {
      assertEnabled("contacts", "read");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const q = String(input.query || '').trim().toLowerCase();
        const max = Math.min(Math.max(Number(input.limit || 20), 1), 50);
        const app = Application('Contacts');
        const people = app.people();
        const out = [];
        for (let i = 0; i < people.length && out.length < max; i++) {
          const p = people[i];
          const name = String(p.name() || '').trim();
          const phones = p.phones().map(ph => String(ph.value() || '').trim()).filter(Boolean);
          const emails = p.emails().map(em => String(em.value() || '').trim()).filter(Boolean);
          if (!q || name.toLowerCase().includes(q) || phones.some(x => x.toLowerCase().includes(q)) || emails.some(x => x.toLowerCase().includes(q))) {
            out.push({ id: String(p.id()), name, phones, emails });
          }
        }
        JSON.stringify(out);
      `;
      return runJxa<MacContactRecord[]>(script, { query, limit });
    },

    /** Non-throwing helper used by Messages to resolve a contact name like "kira" to handles. */
    async resolveContactHandlesIfConnected(nameQuery: string): Promise<Array<{ name: string; handles: string[] }>> {
      if (!isMac()) return [];
      const s = readAllSettings().contacts;
      if (!s.connected || !s.readEnabled) return [];
      try {
        const hits = await this.searchContacts(nameQuery, 10);
        return hits.map((c) => ({
          name: c.name,
          handles: [...c.phones, ...c.emails],
        }));
      } catch (error) {
        console.warn("[mac-apps] contact handle lookup failed:", error instanceof Error ? error.message : String(error));
        return [];
      }
    },

    /* ---- Notes ---- */
    async listNotes(input: { query?: string; limit?: number }): Promise<MacNoteRecord[]> {
      assertEnabled("notes", "read");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const q = String(input.query || '').trim().toLowerCase();
        const max = Math.min(Math.max(Number(input.limit || 20), 1), 50);
        const app = Application('Notes');
        const notes = app.notes();
        const out = [];
        for (let i = 0; i < notes.length && out.length < max; i++) {
          const n = notes[i];
          const name = String(n.name() || '');
          const plain = String(n.plaintext ? n.plaintext() : (n.body() || '').replace(/<[^>]+>/g, ' '));
          if (!q || name.toLowerCase().includes(q) || plain.toLowerCase().includes(q)) {
            let folder = 'Notes';
            try { folder = String(n.container().name() || 'Notes'); } catch {}
            let mod = null;
            try { mod = n.modificationDate().toISOString(); } catch {}
            out.push({ id: String(n.id()), name, folder, snippet: plain.slice(0, 240).trim(), modifiedAt: mod });
          }
        }
        JSON.stringify(out);
      `;
      return runJxa<MacNoteRecord[]>(script, { query: input.query ?? "", limit: input.limit ?? 20 });
    },

    async createNote(input: { title: string; body: string; folder?: string }): Promise<{ id: string; title: string }> {
      assertEnabled("notes", "write");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Notes');
        const html = '<h1>' + String(input.title || '').replace(/</g, '&lt;') + '</h1><div>' + String(input.body || '').replace(/</g, '&lt;').replace(/\\n/g, '<br>') + '</div>';
        const target = input.folder ? app.folders.whose({ name: input.folder })[0] : app.defaultAccount().defaultFolder();
        const note = app.Note({ body: html });
        target.notes.push(note);
        JSON.stringify({ id: String(note.id()), title: String(input.title || '') });
      `;
      return runJxa<{ id: string; title: string }>(script, input);
    },

    async deleteNote(input: { id: string }): Promise<{ deleted: true; id: string }> {
      assertEnabled("notes", "delete");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Notes');
        const found = app.notes.whose({ id: input.id })[0];
        found.delete();
        JSON.stringify({ deleted: true, id: String(input.id) });
      `;
      return runJxa<{ deleted: true; id: string }>(script, input);
    },

    /* ---- Reminders ---- */
    async listReminders(input: { list?: string; includeCompleted?: boolean; limit?: number }): Promise<MacReminderRecord[]> {
      assertEnabled("reminders", "read");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const max = Math.min(Math.max(Number(input.limit || 30), 1), 100);
        const includeCompleted = input.includeCompleted === true;
        const app = Application('Reminders');
        const lists = input.list ? app.lists.whose({ name: input.list })() : app.lists();
        const out = [];
        for (const l of lists) {
          const listName = String(l.name() || '');
          const items = includeCompleted ? l.reminders() : l.reminders.whose({ completed: false })();
          for (const r of items) {
            if (out.length >= max) break;
            let due = null;
            try { const d = r.dueDate(); if (d) due = d.toISOString(); } catch {}
            out.push({
              id: String(r.id()),
              name: String(r.name() || ''),
              list: listName,
              completed: Boolean(r.completed()),
              dueDate: due,
              notes: r.body() ? String(r.body()) : null,
            });
          }
        }
        JSON.stringify(out);
      `;
      return runJxa<MacReminderRecord[]>(script, input);
    },

    async createReminder(input: { name: string; list?: string; notes?: string; dueDate?: string }): Promise<{ id: string; name: string }> {
      assertEnabled("reminders", "write");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Reminders');
        const target = input.list ? app.lists.whose({ name: input.list })[0] : app.defaultList();
        const props = { name: String(input.name || '') };
        if (input.notes) props.body = String(input.notes);
        if (input.dueDate) props.dueDate = new Date(String(input.dueDate));
        const rem = app.Reminder(props);
        target.reminders.push(rem);
        JSON.stringify({ id: String(rem.id()), name: String(props.name) });
      `;
      return runJxa<{ id: string; name: string }>(script, input);
    },

    async completeReminder(input: { id: string }): Promise<{ completed: true; id: string }> {
      assertEnabled("reminders", "write");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Reminders');
        const rem = app.reminders.whose({ id: input.id })[0];
        rem.completed = true;
        JSON.stringify({ completed: true, id: String(input.id) });
      `;
      return runJxa<{ completed: true; id: string }>(script, input);
    },

    async deleteReminder(input: { id: string }): Promise<{ deleted: true; id: string }> {
      assertEnabled("reminders", "delete");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Reminders');
        const rem = app.reminders.whose({ id: input.id })[0];
        rem.delete();
        JSON.stringify({ deleted: true, id: String(input.id) });
      `;
      return runJxa<{ deleted: true; id: string }>(script, input);
    },

    /* ---- Calendar ---- */
    async listCalendarEvents(input: { daysAhead?: number; limit?: number }): Promise<MacCalendarEventRecord[]> {
      assertEnabled("calendar", "read");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const days = Math.min(Math.max(Number(input.daysAhead || 7), 1), 60);
        const max = Math.min(Math.max(Number(input.limit || 30), 1), 100);
        const start = new Date();
        const end = new Date(start.getTime() + days * 86400000);
        const app = Application('Calendar');
        const out = [];
        for (const cal of app.calendars()) {
          const calName = String(cal.name() || '');
          let events = [];
          try { events = cal.events.whose({ _and: [{ startDate: { _greaterThanEquals: start } }, { startDate: { _lessThanEquals: end } }] })(); } catch { continue; }
          for (const ev of events) {
            if (out.length >= max) break;
            out.push({
              id: String(ev.uid ? ev.uid() : ev.id()),
              title: String(ev.summary() || ''),
              calendar: calName,
              startDate: ev.startDate() ? ev.startDate().toISOString() : null,
              endDate: ev.endDate() ? ev.endDate().toISOString() : null,
              location: ev.location() ? String(ev.location()) : null,
              notes: ev.description() ? String(ev.description()) : null,
            });
          }
        }
        out.sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
        JSON.stringify(out.slice(0, max));
      `;
      return runJxa<MacCalendarEventRecord[]>(script, input);
    },

    async createCalendarEvent(input: {
      title: string;
      startDate: string;
      endDate: string;
      calendar?: string;
      location?: string;
      notes?: string;
    }): Promise<{ id: string; title: string }> {
      assertEnabled("calendar", "write");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Calendar');
        const cal = input.calendar ? app.calendars.whose({ name: input.calendar })[0] : app.calendars()[0];
        const props = {
          summary: String(input.title || ''),
          startDate: new Date(String(input.startDate)),
          endDate: new Date(String(input.endDate)),
        };
        if (input.location) props.location = String(input.location);
        if (input.notes) props.description = String(input.notes);
        const ev = app.Event(props);
        cal.events.push(ev);
        JSON.stringify({ id: String(ev.uid ? ev.uid() : ev.id()), title: String(props.summary) });
      `;
      return runJxa<{ id: string; title: string }>(script, input);
    },

    async deleteCalendarEvent(input: { id: string }): Promise<{ deleted: true; id: string }> {
      assertEnabled("calendar", "delete");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Calendar');
        let deleted = false;
        for (const cal of app.calendars()) {
          const hits = cal.events.whose({ uid: input.id })();
          if (hits.length) { hits[0].delete(); deleted = true; break; }
        }
        JSON.stringify({ deleted, id: String(input.id) });
      `;
      const result = await runJxa<{ deleted: boolean; id: string }>(script, input);
      if (!result?.deleted) {
        throw new AdeExpectedError(`Calendar event '${input.id}' was not found.`, "user");
      }
      return { deleted: true, id: result.id };
    },

    /* ---- Mail ---- */
    async listMailMessages(input: { query?: string; limit?: number }): Promise<MacMailMessageRecord[]> {
      assertEnabled("mail", "read");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const q = String(input.query || '').trim().toLowerCase();
        const max = Math.min(Math.max(Number(input.limit || 20), 1), 50);
        const app = Application('Mail');
        const inbox = app.inbox;
        const msgs = inbox.messages();
        const out = [];
        for (let i = 0; i < msgs.length && out.length < max; i++) {
          const m = msgs[i];
          const subject = String(m.subject() || '');
          const sender = String(m.sender() || '');
          if (!q || subject.toLowerCase().includes(q) || sender.toLowerCase().includes(q)) {
            let content = '';
            try { content = String(m.content() || '').slice(0, 240).trim(); } catch {}
            out.push({
              id: String(m.id()),
              subject,
              sender,
              mailbox: 'INBOX',
              dateReceived: m.dateReceived() ? m.dateReceived().toISOString() : null,
              read: Boolean(m.readStatus()),
              snippet: content,
            });
          }
        }
        JSON.stringify(out);
      `;
      return runJxa<MacMailMessageRecord[]>(script, { query: input.query ?? "", limit: input.limit ?? 20 });
    },

    async draftMailMessage(input: { to: string; subject: string; body: string; send?: boolean }): Promise<{ ok: true; sent: boolean; to: string }> {
      assertEnabled("mail", "write");
      const script = `
        ObjC.import('stdlib');
        const input = JSON.parse($.getenv('DAEX_MAC_APP_INPUT') || '{}');
        const app = Application('Mail');
        const msg = app.OutgoingMessage({
          subject: String(input.subject || ''),
          content: String(input.body || ''),
          visible: !input.send,
        });
        app.outgoingMessages.push(msg);
        msg.toRecipients.push(app.Recipient({ address: String(input.to || '') }));
        if (input.send) msg.send();
        JSON.stringify({ ok: true, sent: Boolean(input.send), to: String(input.to || '') });
      `;
      return runJxa<{ ok: true; sent: boolean; to: string }>(script, input);
    },

    /* ---- Location ---- */
    async getLocation(): Promise<MacLocationRecord> {
      assertEnabled("location", "read");
      const script = `
        ObjC.import('CoreLocation');
        ObjC.import('Foundation');
        const mgr = $.CLLocationManager.alloc.init;
        const status = $.CLLocationManager.authorizationStatus;
        if (status === 1 || status === 2) { throw new Error('not authorized'); }
        mgr.startUpdatingLocation;
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(1.5));
        const loc = mgr.location;
        mgr.stopUpdatingLocation;
        if (!loc || loc.isNil()) { throw new Error('Location unavailable on this Mac. Enable Location Services for DAEX in System Settings.'); }
        const coord = loc.coordinate;
        JSON.stringify({
          latitude: coord.latitude,
          longitude: coord.longitude,
          accuracyMeters: loc.horizontalAccuracy,
          city: null,
          region: null,
          country: null,
          timestamp: new Date().toISOString(),
        });
      `;
      return runJxa<MacLocationRecord>(script);
    },
  };
}

export type MacAppsService = ReturnType<typeof createMacAppsService>;
