import React from "react";
import { COLORS, SANS_FONT, cardStyle } from "./shellTokens";
import { BRAND } from "../../../shared/brand";

/**
 * Wordmark image for pre-app boot screens. Reads the document's `data-theme`
 * directly instead of importing `appearanceStore` + the full theme library
 * (~75 KB) into the entry bundle before the sign-in card or workspace loads.
 */
function shellWordmarkSrc(): string {
  const isLight = typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "light";
  return `${import.meta.env.BASE_URL}${isLight ? "logo-light.png" : "logo.png"}`;
}

/**
 * Full-viewport surface for the pre-app screens (sign-in, machine +
 * project pickers). The ADE logo is pinned to the page's top-left; a soft accent
 * glow sits behind a centered glass card, matching ADE's onboarding feel.
 */
export function ScreenShell({
  title,
  subtitle,
  children,
  footer,
  width = 560,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}) {
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        display: "grid",
        placeItems: "center",
        padding: 24,
        background: "var(--color-bg)",
        overflow: "auto",
      }}
    >
      {/* Page logo, pinned top-left. */}
      <img
        alt={BRAND.NAME}
        src={shellWordmarkSrc()}
        draggable={false}
        style={{ position: "fixed", top: 24, left: 28, height: 38, width: "auto", objectFit: "contain", pointerEvents: "none" }}
      />

      <div
        aria-hidden
        style={{
          position: "absolute",
          top: "42%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: "60vw",
          maxWidth: 720,
          height: "60vw",
          maxHeight: 720,
          borderRadius: "50%",
          background: "var(--color-accent)",
          opacity: 0.12,
          filter: "blur(140px)",
          pointerEvents: "none",
        }}
      />
      <div style={{ position: "relative", width: "100%", maxWidth: width, display: "grid", gap: 22 }}>
        <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
          <h1 style={{ margin: 0, color: COLORS.textPrimary, fontFamily: SANS_FONT, fontSize: 30, fontWeight: 700, letterSpacing: "-0.02em" }}>
            {title}
          </h1>
          {subtitle ? (
            <p style={{ margin: 0, color: COLORS.textSecondary, fontFamily: SANS_FONT, fontSize: 15, lineHeight: 1.6 }}>
              {subtitle}
            </p>
          ) : null}
        </div>
        {children ? <div style={cardStyle({ display: "grid", gap: 18, padding: 22 })}>{children}</div> : null}
        {footer ? <div style={{ justifySelf: "start" }}>{footer}</div> : null}
      </div>
    </div>
  );
}

export function ProgressScreen({ title, message, done = [] }: { title: string; message: string; done?: readonly string[] }) {
  const row: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 10,
    fontFamily: SANS_FONT,
    fontSize: 13,
    lineHeight: 1.4,
  };
  return (
    <ScreenShell title={title}>
      <div role="status" aria-live="polite" style={{ display: "grid", gap: 12 }}>
        {done.map((step, index) => (
          // The list only grows, so the position is a stable key.
          <div key={index} style={{ ...row, color: COLORS.textMuted }}>
            <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
              <path d="M3 7.4l2.6 2.6L11 4.4" stroke={COLORS.success} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {step}
          </div>
        ))}
        <div style={{ ...row, color: COLORS.textPrimary }}>
          <span
            aria-hidden
            style={{
              flexShrink: 0,
              width: 14,
              height: 14,
              boxSizing: "border-box",
              borderRadius: "50%",
              border: "2px solid color-mix(in srgb, var(--color-fg) 20%, transparent)",
              borderTopColor: "var(--color-accent)",
              animation: "ade-web-spin 0.8s steps(24) infinite",
            }}
          />
          {message}
        </div>
        <style>{"@keyframes ade-web-spin { to { transform: rotate(360deg); } }"}</style>
      </div>
    </ScreenShell>
  );
}
