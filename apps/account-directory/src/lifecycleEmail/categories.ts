/**
 * The kinds of lifecycle email a person can stop one at a time ("Stop these"
 * on the unsubscribe page). A closed list: an unsubscribe link names one of
 * these or none. Stopping all tips is `email_opt_outs`.
 */
export const LIFECYCLE_CATEGORIES = ["onboarding", "activity", "winback", "product_news"] as const;

export type LifecycleCategory = (typeof LIFECYCLE_CATEGORIES)[number];

/** What the unsubscribe page calls each kind: "Stop <label>". */
export const CATEGORY_LABELS: Record<LifecycleCategory, string> = {
  onboarding: "getting-started emails",
  activity: "weekly summaries",
  winback: "come-back reminders",
  product_news: "product news",
};

export function lifecycleCategoryOf(value: string | null | undefined): LifecycleCategory | null {
  return (LIFECYCLE_CATEGORIES as readonly string[]).includes(value ?? "") ? (value as LifecycleCategory) : null;
}
