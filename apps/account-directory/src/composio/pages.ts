/**
 * Branded browser return page after a user finishes connecting an app through
 * Composio (`GET /composio/callback`). Uses DAEX's shared glass-card look
 * (`brandDocument`) with strict CSP and no third-party resources.
 */

import { BRAND_IMG_SRC, brandDocument, escapeHtml } from "../brandPage";

const PAGE_CSP = `default-src 'none'; style-src 'unsafe-inline'; ${BRAND_IMG_SRC}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function safeComposioReturnUrl(
  raw: string | null | undefined,
  allowedHttpsOrigin: string | null,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("daex://") || trimmed.startsWith("ade://")) {
    return trimmed;
  }
  if (!allowedHttpsOrigin) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && parsed.origin === allowedHttpsOrigin) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function composioCallbackPage(input: {
  appName: string;
  ok: boolean;
  returnUrl?: string | null;
  allowedHttpsOrigin?: string | null;
}): Response {
  const app = escapeHtml(input.appName || "Your app");
  const openHref = safeComposioReturnUrl(input.returnUrl, input.allowedHttpsOrigin ?? null)
    ?? "daex://settings/integrations";
  const card = input.ok
    ? `
      <p class="lead">${app} is ready across DAEX. You can close this tab and return to DAEX.</p>
      <div class="actions">
        <a class="btn primary" href="${escapeHtml(openHref)}">Return to DAEX</a>
      </div>
    `
    : `
      <p class="lead">${app} was not connected. Return to DAEX and try again if you still want to connect it.</p>
      <div class="actions">
        <a class="btn primary" href="${escapeHtml(openHref)}">Return to DAEX</a>
      </div>
    `;
  const html = brandDocument({
    title: input.ok ? `${input.appName || "App"} connected — DAEX` : "Connection did not finish — DAEX",
    heading: input.ok ? `${input.appName || "App"} connected` : "Connection did not finish",
    card,
  });
  return new Response(html, {
    status: 200,
    headers: {
      "cache-control": "no-store",
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": PAGE_CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
