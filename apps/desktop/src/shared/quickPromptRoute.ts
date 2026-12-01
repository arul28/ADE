/**
 * The route the quick prompt box's window loads. Its own module, with no
 * imports, so the renderer's entry chunk (`main.tsx`, which picks the box's
 * boot for it) stays as small as it was.
 */
export const QUICK_PROMPT_ROUTE_HASH = "#/quick-prompt";
