import * as RadixDialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { NoticeButton, NoticeCloseButton, NoticeIcon, type NoticeAction } from "../notice/NoticeParts";
import type { NoticeTone } from "../notice/noticeTones";
import { PortalContainerContext } from "../portalContainer";
import { Z_LAYERS } from "../zLayers";
import { zoomCompensatedLength, zoomCompensatedSizeStyle } from "../../../lib/webZoom";
import { useProjectPageShown } from "../../../lib/projectPageShown";
import "./dialog.css";

/**
 * ADE's one modal shell. Every centered modal — a confirm, a prompt, a sign-in
 * flow, a preview — renders through this, so there is exactly one scrim, one
 * panel material, one header, one footer and one focus trap (Radix's).
 *
 * Do not hand-roll `fixed inset-0` + `role="dialog"` markup; if this shell is
 * missing something, add a prop here so every dialog gets it.
 *
 * Anatomy: scrim · panel [ header (icon tile · title · description · ×) · body
 * · footer (actions, right-aligned) ]. Pass `hideHeader` for content that draws
 * its own header; the title still names the dialog for assistive tech.
 *
 * On a project page parked behind another project the dialog hides, and state
 * held inside its body is dropped, because the dialog library keeps a dialog
 * that is mounted but closed modal (scroll lock, blocked clicks, the rest of
 * the window hidden from screen readers). Keep a draft, a search text or a
 * step in the component that owns the open flag, so it comes back as it was.
 */

export type DialogSize = "sm" | "md" | "lg";
export type DialogLayer = "dialog" | "nestedDialog" | "dialogOverToasts";
/**
 * `center` is the modal. `right` is a side sheet: full height, docked to the
 * window's right edge, floating over the page rather than pushing it aside, for
 * "peek at this thing" content (an issue) that you read beside the page.
 * `top` is the modal with a fixed top edge: for a flow whose body changes
 * height step by step (a sign-in), so its header does not move each time.
 */
export type DialogPlacement = "center" | "right" | "top";

const SIZE_WIDTH: Record<DialogSize, number> = { sm: 400, md: 520, lg: 720 };

/** The scrim: one tint, one blur, everywhere (the command palette uses it too). */
export const DIALOG_SCRIM_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(6, 5, 10, 0.58)",
  backdropFilter: "blur(6px)",
  WebkitBackdropFilter: "blur(6px)",
};

/** A side sheet keeps the page readable behind it: a lighter tint, no blur. */
const SHEET_SCRIM_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(6, 5, 10, 0.32)",
};

/** Gap between a side sheet and the window edges. */
const SHEET_EDGE_GAP = 8;

/**
 * The top edge of a `top` panel. `--ade-web-zoom-factor` keeps the viewport
 * units right in the hosted web client.
 */
const TOP_PANEL_EDGE = "clamp(16px, calc(10vh / var(--ade-web-zoom-factor, 1)), 80px)";
/** A `top` panel's room: the window under its top edge, less a 16 px gap (the body scrolls inside). */
const TOP_PANEL_MAX_HEIGHT = `calc(100vh / var(--ade-web-zoom-factor, 1) - ${TOP_PANEL_EDGE} - 16px)`;

/** The panel material (the notice card, lifted). */
const DIALOG_PANEL_MATERIAL: CSSProperties = {
  background: "color-mix(in srgb, var(--color-card) 98%, transparent)",
  border: "1px solid color-mix(in srgb, var(--color-border) 88%, var(--color-fg) 12%)",
  borderRadius: 14,
  boxShadow: "var(--shadow-float)",
};

const DIALOG_PANEL_TEXT: CSSProperties = {
  color: "var(--color-fg)",
  fontFamily: "var(--font-sans)",
};

export type DialogAction = NoticeAction & {
  /** Receives focus when the dialog opens (the default action). */
  autoFocus?: boolean;
};

export type DialogProps = {
  open: boolean;
  /** Called with `false` on Esc, scrim click and the close button. */
  onOpenChange: (open: boolean) => void;
  /** Sentence case. Always required: it names the dialog for assistive tech. */
  title: ReactNode;
  description?: ReactNode;
  /** Optional visible title content while `title` continues to name the dialog. */
  titleContent?: ReactNode;
  /** Optional content below the title block and before the body. */
  headerExtra?: ReactNode;
  /** Tone of the icon tile and of the footer's primary action. */
  tone?: NoticeTone;
  /** Icon tile: `true` for the tone default, a node for a custom glyph. Omitted: no tile. */
  icon?: ReactNode | boolean;
  size?: DialogSize;
  /** Where the panel sits. Default `center`. */
  placement?: DialogPlacement;
  /** Exact width (px number or CSS length); overrides `size`. */
  width?: number | string;
  /** Exact height (CSS length) for dialogs whose body fills the panel. */
  height?: number | string;
  maxHeight?: number | string;
  /** Draw no header; `title` is still rendered for screen readers. */
  hideHeader?: boolean;
  /**
   * With `hideHeader`: the body draws the title itself, in a `DialogTitle`
   * (a visible heading), so the dialog renders no hidden copy of it and the
   * heading names the dialog.
   */
  titleInBody?: boolean;
  /** Hide the × close button. */
  hideClose?: boolean;
  closeLabel?: string;
  /** Footer actions, right-aligned. First action defaults to `solid`, the rest to `secondary`. */
  actions?: DialogAction[];
  /** Custom footer content; replaces `actions`. */
  footer?: ReactNode;
  /** Content left of the footer actions (a hint, a checkbox). */
  footerStart?: ReactNode;
  /** Pad the body (default true). */
  bodyPadding?: boolean;
  /** Let the body scroll when it overflows (default true). */
  scrollBody?: boolean;
  bodyStyle?: CSSProperties;
  panelStyle?: CSSProperties;
  panelClassName?: string;
  /** When false, Esc and scrim clicks do nothing (e.g. while busy). Default true. */
  dismissible?: boolean;
  /** When false, scrim clicks do nothing but Esc still closes. Default true. */
  closeOnScrimClick?: boolean;
  /**
   * Runs before the dialog handles Escape. The dialog stops the key from
   * propagating past it; `preventDefault()` instead keeps the dialog open and
   * lets the key through to an inner handler (an open picker inside).
   */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Element to focus on open. Default: the autoFocus action, else the first focusable. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * For a dialog that swaps its content in place (a form, then its result).
   * When this changes while open, focus moves as it does on open: to
   * `initialFocusRef`, else the autoFocus action, else the panel.
   */
  focusKey?: string;
  /** Skip focusing anything on open. */
  preventAutoFocus?: boolean;
  /** Return focus to what was focused before opening. Default true. */
  returnFocus?: boolean;
  /** Override the default return-focus behavior on close. */
  onCloseAutoFocus?: (event: Event) => void;
  /**
   * `nestedDialog` for a dialog raised from inside another dialog.
   * `dialogOverToasts` for a dialog that raises no toasts of its own and must
   * not be covered by them (the report dialog, opened from an error toast).
   */
  layer?: DialogLayer;
  /** Aria role. `alertdialog` for confirmations. */
  role?: "dialog" | "alertdialog";
  testId?: string;
  /**
   * Stop clicks inside the dialog from bubbling to its React ancestors (React
   * bubbles through portals) — for dialogs mounted inside a clickable row/tab.
   */
  stopClickPropagation?: boolean;
  /**
   * Where the dialog portals. Default `document.body`. A full-window surface
   * that is not itself a Radix dialog (first-run setup's gate) passes its root
   * so the dialog draws over it and inherits its tokens.
   */
  container?: HTMLElement | null;
  /**
   * The panel's look: `card` (default) is the dialog's own material; `none`
   * leaves background, border, radius and shadow to `panelClassName` (a
   * surface with its own glass, like first-run setup's).
   */
  material?: "card" | "none";
  children?: ReactNode;
};

/**
 * The toast viewport stacks above an open dialog (Z_LAYERS.toast), so pressing
 * a toast's action is not an outside click on the dialog.
 */
const ABOVE_DIALOG_SURFACES = "[data-ade-toast-viewport]";

function isAboveDialogSurface(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ABOVE_DIALOG_SURFACES) !== null;
}

// Viewport units in a caller's length go through the hosted-web zoom
// compensation too, so an explicit `100dvh` cannot outgrow the window there.
function cssLength(value: number | string | undefined): string | undefined {
  if (value == null) return undefined;
  return typeof value === "number" ? `${value}px` : zoomCompensatedLength(value);
}

export function Dialog({
  open: openRequested,
  onOpenChange,
  title,
  description,
  titleContent,
  headerExtra,
  tone = "neutral",
  icon,
  size = "md",
  placement = "center",
  width,
  height,
  maxHeight,
  hideHeader = false,
  titleInBody = false,
  hideClose = false,
  closeLabel = "Close",
  actions,
  footer,
  footerStart,
  bodyPadding = true,
  scrollBody = true,
  bodyStyle,
  panelStyle,
  panelClassName,
  dismissible = true,
  closeOnScrimClick = true,
  onEscapeKeyDown,
  initialFocusRef,
  focusKey,
  preventAutoFocus = false,
  returnFocus = true,
  onCloseAutoFocus,
  layer = "dialog",
  role = "dialog",
  testId,
  stopClickPropagation = false,
  container,
  material = "card",
  children,
}: DialogProps): JSX.Element {
  // A dialog of a project page kept mounted behind another project hides while
  // that page is parked and comes back, still open, when it is shown again.
  // Outside a project page the context reads shown, so nothing changes there.
  const pageShown = useProjectPageShown();
  const pageShownRef = useRef(pageShown);
  pageShownRef.current = pageShown;
  const open = openRequested && pageShown;
  const zIndex = Z_LAYERS[layer];
  const panelRef = useRef<HTMLDivElement | null>(null);
  // Popovers opened inside a modal dialog must portal into it: Radix blocks
  // pointer events and focus everywhere outside the content.
  const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);
  const setPanel = useCallback((node: HTMLDivElement | null) => {
    panelRef.current = node;
    setPanelEl(node);
  }, []);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  if (open && openerRef.current === null && typeof document !== "undefined") {
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }

  /** Focuses `initialFocusRef` or the autoFocus action; false when neither can take it. */
  const focusInitial = useCallback((): boolean => {
    const explicit = initialFocusRef?.current;
    if (explicit) {
      explicit.focus();
      return true;
    }
    const index = actions?.findIndex((action) => action.autoFocus) ?? -1;
    if (index < 0) return false;
    const button = footerRef.current?.querySelectorAll<HTMLButtonElement>("button")[index];
    if (!button || button.disabled) return false;
    button.focus();
    return true;
  }, [actions, initialFocusRef]);

  const handleOpenAutoFocus = useCallback(
    (event: Event) => {
      if (preventAutoFocus) {
        event.preventDefault();
        panelRef.current?.focus();
        return;
      }
      if (focusInitial()) event.preventDefault();
    },
    [focusInitial, preventAutoFocus],
  );

  // Opening is handled by Radix above; this covers a content swap while open.
  const shownFocusKey = useRef(focusKey);
  useEffect(() => {
    if (shownFocusKey.current === focusKey) return;
    shownFocusKey.current = focusKey;
    if (!open || preventAutoFocus) return;
    if (!focusInitial()) panelRef.current?.focus();
  }, [focusInitial, focusKey, open, preventAutoFocus]);

  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      // Hidden because its page was parked: focus stays with the page in
      // front, and the opener is kept for when the dialog is really closed.
      if (!pageShownRef.current) {
        event.preventDefault();
        return;
      }
      const opener = openerRef.current;
      openerRef.current = null;
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      if (!returnFocus) {
        event.preventDefault();
        return;
      }
      // Radix returns focus to a Trigger; these dialogs are opened
      // programmatically, so return it to whatever held it before.
      event.preventDefault();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    },
    [onCloseAutoFocus, returnFocus],
  );

  const resolvedWidth = cssLength(width) ?? `${SIZE_WIDTH[size]}px`;
  const hasFooter = Boolean(footer || footerStart || (actions && actions.length > 0));
  const titleIsText = typeof title === "string";

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal container={container ?? undefined}>
        <RadixDialog.Overlay
          className="ade-dialog-scrim"
          style={{ ...(placement === "right" ? SHEET_SCRIM_STYLE : DIALOG_SCRIM_STYLE), zIndex }}
        />
        <RadixDialog.Content
          ref={setPanel}
          role={role}
          aria-modal="true"
          {...(description ? {} : { "aria-describedby": undefined })}
          data-testid={testId}
          className={panelClassName ? `ade-dialog-panel ${panelClassName}` : "ade-dialog-panel"}
          data-placement={placement}
          tabIndex={-1}
          style={{
            ...(material === "card" ? DIALOG_PANEL_MATERIAL : null),
            ...DIALOG_PANEL_TEXT,
            // Centered the way a UA <dialog> is — inset 0 + auto margins — not
            // with a transform: a transformed panel would become the containing
            // block for the `position: fixed` popovers that portal into it. The
            // side sheet is placed with insets for the same reason.
            position: "fixed",
            ...(placement === "right"
              ? {
                // Fully opaque: a sheet sits over live page content, and the
                // modal's 98% material lets that content ghost through.
                ...(material === "card" ? { background: "var(--color-card)" } : null),
                top: SHEET_EDGE_GAP,
                right: SHEET_EDGE_GAP,
                bottom: SHEET_EDGE_GAP,
                left: "auto",
                margin: 0,
              }
              : placement === "top"
                ? { inset: 0, margin: "auto", top: TOP_PANEL_EDGE, bottom: "auto", marginTop: 0, marginBottom: 0 }
                : { inset: 0, margin: "auto" }),
            zIndex,
            // Viewport units ignore the hosted web client's body zoom
            // (`webZoom.ts`); dividing by its factor keeps a wide dialog inside
            // the window there. Electron's page zoom needs nothing (factor 1).
            width: `min(${resolvedWidth}, calc((100vw - ${placement === "right" ? SHEET_EDGE_GAP * 2 : 32}px) / var(--ade-web-zoom-factor, 1)))`,
            height: placement === "right" ? "auto" : cssLength(height) ?? "fit-content",
            maxHeight: placement === "right"
              ? "none"
              : cssLength(maxHeight) ?? (placement === "top" ? TOP_PANEL_MAX_HEIGHT : "calc((100vh - 48px) / var(--ade-web-zoom-factor, 1))"),
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            outline: "none",
            ...zoomCompensatedSizeStyle(panelStyle),
          }}
          onClick={stopClickPropagation ? (event) => event.stopPropagation() : undefined}
          onOpenAutoFocus={handleOpenAutoFocus}
          onCloseAutoFocus={handleCloseAutoFocus}
          onEscapeKeyDown={(event) => {
            onEscapeKeyDown?.(event);
            // Radix sees Escape in the document's capture phase, before anyone
            // else. The topmost dialog owns this keypress: stop it before it
            // reaches a HeaderSheet focus trap under it (React bubbles through
            // portals) or a page's window keydown listener, which would close
            // those too. A caller that prevented default is handing the key to
            // something inside the dialog (an open picker), so let it through.
            if (!event.defaultPrevented) event.stopPropagation();
            if (!dismissible) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (!dismissible || !closeOnScrimClick || isAboveDialogSurface(event.target)) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (!dismissible || !closeOnScrimClick || isAboveDialogSurface(event.target)) event.preventDefault();
          }}
        >
          <PortalContainerContext.Provider value={panelEl}>
            {hideHeader ? (
              titleInBody ? null : <RadixDialog.Title className="ade-dialog-sr-only">{title}</RadixDialog.Title>
            ) : (
              <div
                // Session replay shows the title and description (ADE's words,
                // scrubbed); custom title content and header extras stay masked.
                data-ph-unmask=""
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 12,
                  padding: "18px 18px 0 20px",
                  flexShrink: 0,
                }}
              >
                {icon ? <NoticeIcon tone={tone} icon={icon === true ? undefined : icon} size="lg" /> : null}
                <div style={{ minWidth: 0, flex: 1, paddingTop: icon ? 1 : 2 }}>
                  {titleContent != null ? (
                    <>
                      <RadixDialog.Title className="ade-dialog-sr-only">{title}</RadixDialog.Title>
                      <div data-ph-mask="" style={{ minWidth: 0, flex: 1 }}>{titleContent}</div>
                    </>
                  ) : (
                    <RadixDialog.Title
                      style={{
                        margin: 0,
                        fontSize: 14,
                        fontWeight: 600,
                        lineHeight: "20px",
                        color: "var(--color-fg)",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {title}
                    </RadixDialog.Title>
                  )}
                  {headerExtra ? <div data-ph-mask="" style={{ minWidth: 0, marginTop: 12 }}>{headerExtra}</div> : null}
                  {description ? (
                    <RadixDialog.Description
                      style={{
                        margin: "3px 0 0",
                        fontSize: 12.5,
                        lineHeight: 1.5,
                        color: "var(--color-muted-fg)",
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {description}
                    </RadixDialog.Description>
                  ) : null}
                </div>
                {!hideClose ? (
                  <NoticeCloseButton
                    onClick={() => {
                      if (dismissible) onOpenChange(false);
                    }}
                    label={titleIsText ? `${closeLabel} ${title}` : closeLabel}
                    title={closeLabel}
                    disabled={!dismissible}
                    size={26}
                  />
                ) : null}
              </div>
            )}
            {hideHeader && description ? (
              <RadixDialog.Description className="ade-dialog-sr-only">{description}</RadixDialog.Description>
            ) : null}
            {children != null ? (
              <div
                className="ade-dialog-body"
                data-scroll-lock-scrollable=""
                style={{
                  flex: height != null ? 1 : "0 1 auto",
                  minHeight: 0,
                  overflowY: scrollBody ? "auto" : "hidden",
                  overflowX: "hidden",
                  padding: bodyPadding ? (hideHeader ? "18px 20px" : "14px 20px 4px") : 0,
                  fontSize: 12.5,
                  lineHeight: 1.5,
                  color: "var(--color-secondary-fg, var(--color-fg))",
                  ...zoomCompensatedSizeStyle(bodyStyle),
                }}
              >
                {children}
              </div>
            ) : null}
            {hasFooter ? (
              <div
                ref={footerRef}
                // The built-in action buttons are ADE's labels; a custom footer stays masked.
                data-ph-unmask={footer ? undefined : ""}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  flexWrap: "wrap",
                  gap: 8,
                  padding: "14px 20px 18px",
                  flexShrink: 0,
                }}
              >
                {footerStart ? <div data-ph-mask="" style={{ marginRight: "auto", minWidth: 0 }}>{footerStart}</div> : null}
                {footer ??
                  actions?.map((action, index) => (
                    <NoticeButton
                      key={`${action.label}-${index}`}
                      action={action}
                      tone={tone}
                      size="md"
                      fallbackVariant={index === 0 ? "solid" : "secondary"}
                    />
                  ))}
              </div>
            ) : !children && !hideHeader ? (
              <div style={{ height: 18, flexShrink: 0 }} />
            ) : null}
          </PortalContainerContext.Provider>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/**
 * The dialog's title, drawn by the body of a `Dialog` with `hideHeader` and
 * `titleInBody`. It names the dialog (`aria-labelledby`).
 */
export const DialogTitle = RadixDialog.Title;
