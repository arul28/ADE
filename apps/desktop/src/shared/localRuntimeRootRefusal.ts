/**
 * What main answers when a window asks for a local folder it may not reach:
 * not one it shows, and not the same repository as its tab
 * (`resolveAuthorizedLocalRuntimeRootPath`). A refusal, not a failure: asking
 * again gets the same answer until the folder or the tab changes.
 */
export const LOCAL_RUNTIME_ROOT_REFUSED_MESSAGE = "Local runtime project is not available for this window.";

/** True for main's refusal of a local folder, also inside Electron's "Error invoking remote method" wrapper. */
export function isLocalRuntimeRootRefusal(message: string | null | undefined): boolean {
  return typeof message === "string" && message.includes(LOCAL_RUNTIME_ROOT_REFUSED_MESSAGE);
}
