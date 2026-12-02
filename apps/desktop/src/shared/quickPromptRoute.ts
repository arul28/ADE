/**
 * The route the quick prompt pop-up's window loads. Its own module, with no
 * imports, so the renderer's entry chunk (`main.tsx`, which picks the pop-up's
 * boot for it) stays as small as it was.
 */
export const QUICK_PROMPT_ROUTE_HASH = "#/quick-prompt";
