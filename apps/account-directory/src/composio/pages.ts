/**
 * Branded browser return page after a user finishes connecting an app through
 * Composio (`GET /composio/callback`). Uses DAEX's shared glass-card look
 * (`brandDocument`) with strict CSP and no third-party resources.
 */

import { BRAND_IMG_SRC, brandDocument, escapeHtml } from "../brandPage";

const PAGE_CSP = `default-src 'none'; style-src 'unsafe-inline'; ${BRAND_IMG_SRC}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function composioCallbackPage(input: {
  appName: string;
  ok: boolean;
  returnUrl?: string | null;
}): Response {
  const app = escapeHtml(input.appName || "Your app");
  const openHref = input.returnUrl && (input.returnUrl.startsWith("daex://") || input.returnUrl.startsWith("ade://") || input.returnUrl.startsWith("https://"))
    ? input.returnUrl
    : "daex://settings/integrations";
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
