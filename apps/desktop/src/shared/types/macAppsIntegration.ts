/**
 * Shared contract for all 7 "This Mac" native integrations:
 * Messages, Contacts, Notes, Reminders, Calendar, Mail, and Location.
 *
 * Each app carries the same 3-tier Read / Write / Delete controls where
 * applicable (Location and Contacts are read-only). On Windows and Linux,
 * every entry reports `supported: false` cleanly.
 */

import type { SystemSettingsPaneId } from "./systemSettings";

export type MacAppId =
  | "messages"
  | "contacts"
  | "notes"
  | "reminders"
  | "calendar"
  | "mail"
  | "location";

export const MAC_APP_IDS: readonly MacAppId[] = [
  "messages",
  "contacts",
  "notes",
  "reminders",
  "calendar",
  "mail",
  "location",
];

export type MacAppAccessState =
  | "ok"
  | "needs_permission"
  | "needs_full_disk_access"
  | "no_database"
  | "unsupported"
  | "error";

export type MacAppWriteMode = "ask" | "auto" | "off";

export type MacAppSettings = {
  connected: boolean;
  readEnabled: boolean;
  writeMode: MacAppWriteMode;
  deleteMode: MacAppWriteMode;
};

export type MacAppStatus = MacAppSettings & {
  id: MacAppId;
  supported: boolean;
  access: MacAppAccessState;
  detail?: string;
};

/** True when a connected Mac app needs macOS privacy/database attention to work. */
export function macAppNeedsAttention(status: Pick<MacAppStatus, "access"> | null | undefined): boolean {
  return status?.access === "needs_full_disk_access" || status?.access === "needs_permission" || status?.access === "no_database";
}

export type MacAppMeta = {
  id: MacAppId;
  name: string;
  description: string;
  accent: string;
  supportsWrite: boolean;
  supportsDelete: boolean;
  permissionPane?: SystemSettingsPaneId;
  permissionHint: string;
};

export const MAC_APPS_META: Record<MacAppId, MacAppMeta> = {
  messages: {
    id: "messages",
    name: "Messages",
    description: "Read and reply to texts",
    accent: "#34C759",
    supportsWrite: true,
    supportsDelete: false,
    permissionPane: "macos-full-disk-access",
    permissionHint: "Reads your Mac Messages database (Full Disk Access) and sends through Messages.",
  },
  contacts: {
    id: "contacts",
    name: "Contacts",
    description: "Look up the people you ask about",
    accent: "#8E8E93",
    supportsWrite: false,
    supportsDelete: false,
    permissionPane: "macos-contacts",
    permissionHint: "Lets agents resolve names, phone numbers, and emails — including for Messages.",
  },
  notes: {
    id: "notes",
    name: "Notes",
    description: "Find and save notes",
    accent: "#FFCC00",
    supportsWrite: true,
    supportsDelete: true,
    permissionPane: "macos-automation",
    permissionHint: "Search, read, create, and update Apple Notes on this Mac.",
  },
  reminders: {
    id: "reminders",
    name: "Reminders",
    description: "Set and check reminders",
    accent: "#FF9500",
    supportsWrite: true,
    supportsDelete: true,
    permissionPane: "macos-reminders",
    permissionHint: "List, create, and complete reminders in Apple Reminders on this Mac.",
  },
  calendar: {
    id: "calendar",
    name: "Calendar",
    description: "See your day and add events",
    accent: "#FF3B30",
    supportsWrite: true,
    supportsDelete: true,
    permissionPane: "macos-calendars",
    permissionHint: "Read upcoming events and create or update events in Apple Calendar.",
  },
  mail: {
    id: "mail",
    name: "Mail",
    description: "Search mail and draft replies",
    accent: "#007AFF",
    supportsWrite: true,
    supportsDelete: false,
    permissionPane: "macos-automation",
    permissionHint: "Search Apple Mail, read messages, and draft or send replies on this Mac.",
  },
  location: {
    id: "location",
    name: "Location",
    description: "Find places near you",
    accent: "#007AFF",
    supportsWrite: false,
    supportsDelete: false,
    permissionPane: "macos-location",
    permissionHint: "Provides this Mac's current location when an agent needs local context.",
  },
};

export type MacContactRecord = {
  id: string;
  name: string;
  phones: string[];
  emails: string[];
};

export type MacNoteRecord = {
  id: string;
  name: string;
  folder: string;
  snippet: string;
  body?: string;
  modifiedAt: string | null;
};

export type MacReminderRecord = {
  id: string;
  name: string;
  list: string;
  completed: boolean;
  dueDate: string | null;
  notes: string | null;
};

export type MacCalendarEventRecord = {
  id: string;
  title: string;
  calendar: string;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  notes: string | null;
};

export type MacMailMessageRecord = {
  id: string;
  subject: string;
  sender: string;
  mailbox: string;
  dateReceived: string | null;
  read: boolean;
  snippet: string;
};

export type MacLocationRecord = {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  city: string | null;
  region: string | null;
  country: string | null;
  timestamp: string;
};
