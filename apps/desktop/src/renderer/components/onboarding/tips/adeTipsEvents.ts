export const OPEN_ADE_TIPS_EVENT = "ade:open-ade-tips";

/** Opens ADE Tips from anywhere (help menu, home widget, command palette) without loading the dialog upfront. */
export function openAdeTips(focusTipId?: string | null): void {
  window.dispatchEvent(new CustomEvent<string | null>(OPEN_ADE_TIPS_EVENT, { detail: focusTipId ?? null }));
}
