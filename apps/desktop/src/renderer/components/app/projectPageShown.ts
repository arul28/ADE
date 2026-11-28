import { createContext, useContext } from "react";

/**
 * True while the project page around a component is the one on screen.
 *
 * A project's current page can stay mounted while another project is in front
 * (`keepPage` in `App.tsx`), the way Work does. A kept page must be inert while
 * it is parked: no call, timer, poll, subscription or key handler. Pages get an
 * `active` prop for their own effects; this context reaches the components deep
 * in a page that only need to know whether to listen (a key handler, a poll).
 * Defaults to true so a component mounted outside a project page (the Work
 * tools pane, a test) behaves as before.
 */
export const ProjectPageShownContext = createContext(true);

export function useProjectPageShown(): boolean {
  return useContext(ProjectPageShownContext);
}

/**
 * How long data read by a kept page stays current. A page shown again inside
 * this window repeats no read: what it has is what a read would return. Past
 * it, the page revalidates in the background with its old view on screen.
 */
export const PARKED_PAGE_FRESH_MS = 5_000;
