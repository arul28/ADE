/**
 * IANA time zones: one cached formatter per zone, shared by the scheduled
 * work clock (`chatScheduledWork.ts`) and the spend cap's days and weeks
 * (`spendCap.ts`). Building an `Intl.DateTimeFormat` is slow, so each zone
 * builds one, once.
 */

const zoneFormatters = new Map<string, Intl.DateTimeFormat | null>();

/** The zone's wall-clock formatter (24-hour, numeric parts), or null for a zone this runtime does not know. */
export function zoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  if (zoneFormatters.has(timeZone)) return zoneFormatters.get(timeZone) ?? null;
  let formatter: Intl.DateTimeFormat | null = null;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    formatter = null;
  }
  zoneFormatters.set(timeZone, formatter);
  return formatter;
}

/** True for an IANA time zone this runtime knows (`America/New_York`, `UTC`). */
export function isKnownTimeZone(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 64 && zoneFormatter(value) != null;
}

/** The wall-clock parts of `ms` in a zone `zoneFormatter` knows. `hour` is 0 to 23. */
export function zonedWallParts(formatter: Intl.DateTimeFormat, ms: number): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: (parts.hour ?? 0) % 24,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}
