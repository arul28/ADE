/** The theme schedule as one line: "07:00 daex-light, 19:00 daex-dark", or "off". */
export type ScheduleTextSlot = { start: number; theme: string };

const pad = (value: number): string => String(value).padStart(2, "0");

export function formatScheduleText(slots: readonly ScheduleTextSlot[]): string {
  return slots.map(({ start, theme }) => `${pad(Math.floor(start / 60))}:${pad(start % 60)} ${theme}`).join(", ") || "off";
}

/** Null when it is not a schedule. "off" is an empty one. */
export function parseScheduleText(text: string): ScheduleTextSlot[] | null {
  if (text.trim().toLowerCase() === "off") return [];
  const slots: ScheduleTextSlot[] = [];
  for (const part of text.split(",")) {
    const match = /^\s*([01]?\d|2[0-3]):([0-5]\d)\s+(\S+)\s*$/.exec(part);
    const start = match ? Number(match[1]) * 60 + Number(match[2]) : -1;
    if (!match || slots.some((slot) => slot.start === start)) return null;
    slots.push({ start, theme: match[3]! });
  }
  return slots.sort((a, b) => a.start - b.start);
}
