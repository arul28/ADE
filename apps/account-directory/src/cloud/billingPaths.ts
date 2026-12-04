/**
 * Cloud billing route paths and Stripe return outcomes.
 *
 * Kept in its own tiny module (and re-exported from `./contract`) so startup
 * modules (`webclient/account/client.ts`, `webclient/shell/cloudPlanLink.ts`)
 * do not pull the full cloud API contract into the signed-out bundle.
 */
export const CLOUD_ACCESS_PATH = "/cloud/access" as const;
export const CLOUD_ACCOUNT_PATH = "/cloud/account" as const;

export const CLOUD_BILLING_PATHS = {
  billingCheckout: "/cloud/billing/checkout",
  billingPortal: "/cloud/billing/portal",
  billingExtraHours: "/cloud/billing/extra-hours",
  /** `POST` `{ planId, push, instanceIds }`: free the picked computers to fit a cheaper plan (`CloudPlanCleanupPick`). */
  billingPlanCleanup: "/cloud/billing/plan-cleanup",
  /** `POST {}`: save a card with no charge to start the free hours of a GitHub account younger than 30 days (`CloudFreeUnlockResult`). */
  billingFreeUnlock: "/cloud/billing/free-unlock",
} as const;

/** The query parameter the web client reads when Stripe sends the person back to it. */
export const CLOUD_WEB_BILLING_RETURN_PARAM = "cloudReturn";

/** How a Stripe page ended: a plan bought or left, the billing portal closed, a card saved or left. */
export const CLOUD_BILLING_RETURN_OUTCOMES = ["done", "cancelled", "portal", "card", "card_cancelled"] as const;
export type CloudBillingReturnOutcome = (typeof CLOUD_BILLING_RETURN_OUTCOMES)[number];

export function isCloudBillingReturnOutcome(value: unknown): value is CloudBillingReturnOutcome {
  return (CLOUD_BILLING_RETURN_OUTCOMES as readonly unknown[]).includes(value);
}

/** Older builds know only some of these: each reads an id it doesn't know as a paid plan (`plan: "paid"`). */
export type CloudPlanId = "free" | "plus" | "pro" | "max";
