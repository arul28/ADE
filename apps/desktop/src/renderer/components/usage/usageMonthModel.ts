import type { AdeUsageDailyPoint, AdeUsageStats } from "../../../shared/types/usage";
import { bucketActivityIntensity, dayHasActivity, scoreActivityDays, type ActivityLevel } from "./activityIntensity";
import { localDayKey } from "./ActivityHeatmap";

/**
 * One calendar month of the account's work, from the account-wide daily
 * series (`getAdeStats` with `scope: "account"`): every machine, deduped by
 * the host. The month on show is this one, except in its first three days,
 * when last month's recap is still the news.
 *
 * Counts are what the series carries account-wide: chats, commits and PRs
 * DAEX saw land, and tokens from the providers whose logs DAEX reads. Lines
 * changed and active minutes are only this computer's, so they are not here.
 */

export type MonthDay = {
  date: string;
  /** Day of the month, 1-based. */
  day: number;
  /** Sunday 0 … Saturday 6. */
  weekday: number;
  level: ActivityLevel;
  active: boolean;
  /** After today: drawn as an empty slot. */
  future: boolean;
  /** The provider with the most tokens that day, if any reported. */
  topProvider: string | null;
};

export type MonthRecap = {
  /** "November". */
  monthName: string;
  /** "November 2026". */
  label: string;
  /** `YYYY-MM`. */
  key: string;
  /** True while the month is still running. */
  current: boolean;
  days: MonthDay[];
  activeDays: number;
  /** Days so far (the whole month once it is over). */
  elapsedDays: number;
  /** Consecutive active days ending today (or yesterday, when today is still quiet). Only for the running month. */
  currentStreak: number;
  /** The longest run of active days inside the month. */
  longestStreak: number;
  chats: number;
  chatsPartial: boolean;
  commits: number;
  prs: number;
  tokens: number;
  busiest: { date: string; day: number } | null;
  /** Providers by tokens this month, most first. */
  providers: Array<{ id: string; tokens: number; share: number }>;
};

const MONTH_NAME = new Intl.DateTimeFormat(undefined, { month: "long" });

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The month to show on `now`: this one, or last month during the first three days. */
export function recapMonth(now: Date): { year: number; month: number; current: boolean } {
  if (now.getDate() <= 3) {
    const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return { year: previous.getFullYear(), month: previous.getMonth(), current: false };
  }
  return { year: now.getFullYear(), month: now.getMonth(), current: true };
}

function topProviderOf(point: AdeUsageDailyPoint | undefined): string | null {
  let best: string | null = null;
  let bestTokens = 0;
  for (const [id, entry] of Object.entries(point?.byProvider ?? {})) {
    const tokens = entry?.totalTokens ?? 0;
    if (tokens > bestTokens) {
      best = id;
      bestTokens = tokens;
    }
  }
  return best;
}

export function buildMonthRecap(stats: AdeUsageStats, now = new Date()): MonthRecap {
  const { year, month, current } = recapMonth(now);
  const today = localDayKey(now);
  const byDate = new Map(stats.daily.map((point) => [point.date, point]));
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const points: Array<AdeUsageDailyPoint | undefined> = [];
  const dates: string[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${year}-${pad(month + 1)}-${pad(day)}`;
    dates.push(date);
    points.push(byDate.get(date));
  }
  const present = points.map((point, index) => point ?? emptyPoint(dates[index]!));
  const levels = bucketActivityIntensity(scoreActivityDays(present));

  const days: MonthDay[] = present.map((point, index) => {
    const date = dates[index]!;
    return {
      date,
      day: index + 1,
      weekday: new Date(year, month, index + 1).getDay(),
      level: levels[index] ?? 0,
      active: dayHasActivity(point),
      future: date > today,
      topProvider: topProviderOf(points[index]),
    };
  });

  let longestStreak = 0;
  let run = 0;
  for (const day of days) {
    run = day.active ? run + 1 : 0;
    longestStreak = Math.max(longestStreak, run);
  }

  let currentStreak = 0;
  if (current) {
    // Today still quiet does not break a streak that ran through yesterday.
    const series = [...stats.daily].sort((a, b) => a.date.localeCompare(b.date)).filter((point) => point.date <= today);
    let index = series.length - 1;
    if (index >= 0 && series[index]!.date === today && !dayHasActivity(series[index]!)) index -= 1;
    let expected = index >= 0 ? series[index]!.date : null;
    for (; index >= 0; index -= 1) {
      const point = series[index]!;
      if (point.date !== expected || !dayHasActivity(point)) break;
      currentStreak += 1;
      expected = previousDay(point.date);
    }
    // The host's count reaches back past the chart's first day; keep the two
    // the same as the Active days tile beside it.
    currentStreak = Math.max(currentStreak, stats.summary.currentStreakDays ?? 0);
  }

  const sum = (of: (point: AdeUsageDailyPoint) => number) => present.reduce((total, point) => total + of(point), 0);
  const providerTotals = new Map<string, number>();
  for (const point of points) {
    for (const [id, entry] of Object.entries(point?.byProvider ?? {})) {
      providerTotals.set(id, (providerTotals.get(id) ?? 0) + (entry?.totalTokens ?? 0));
    }
  }
  const tokens = sum((point) => point.totalTokens);
  const providerSum = [...providerTotals.values()].reduce((a, b) => a + b, 0) || 1;
  const providers = [...providerTotals.entries()]
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([id, value]) => ({ id, tokens: value, share: value / providerSum }));

  const scores = scoreActivityDays(present);
  let busiest: MonthRecap["busiest"] = null;
  let best = 0;
  scores.forEach((score, index) => {
    if (score > best) {
      best = score;
      busiest = { date: dates[index]!, day: index + 1 };
    }
  });

  const monthName = MONTH_NAME.format(new Date(year, month, 1));
  return {
    monthName,
    label: `${monthName} ${year}`,
    key: `${year}-${pad(month + 1)}`,
    current,
    days,
    activeDays: days.filter((day) => day.active).length,
    elapsedDays: current ? now.getDate() : daysInMonth,
    currentStreak,
    longestStreak,
    chats: sum((point) => point.sessions),
    chatsPartial: stats.summary.sessionCountsPartial === true,
    commits: sum((point) => point.commits),
    prs: sum((point) => point.prs),
    tokens,
    busiest,
    providers,
  };
}

function previousDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return localDayKey(new Date(y, m - 1, d - 1));
}

function emptyPoint(date: string): AdeUsageDailyPoint {
  return {
    date,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    commits: 0,
    prs: 0,
    insertions: 0,
    deletions: 0,
    filesChanged: 0,
    sessions: 0,
  };
}
