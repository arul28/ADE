/**
 * First-run questions a CLI's vendor asks on screen before its prompt is
 * usable, which no hook or OSC 7501 state reports: Claude Code's hooks have
 * no event for its "Claude in Chrome extension detected" dialog (the row read
 * Ready), and Grok's "Help improve Grok [Opt out] [Opt in]" consent shows
 * while its OSC 7501 state says done (the row read Done). DAEX never answers
 * them (the owner's rule: a vendor's consent is the person's to give); the row
 * says the CLI waits on the person. Each entry needs every phrase on screen,
 * so a reply that only mentions one does not match. Phrases seen on the live
 * pass-10 screens and read back from the pinned binaries: Claude Code 0.3.332's
 * `ChromeAutoEnableDialog` (title "Claude in Chrome extension detected", body
 * "Turn browser tools off for future sessions with /chrome", Esc "keep browser
 * tools off") and Grok 1.0.92's "Help improve Grok" with "[Opt out]" "[Opt in]".
 * Keep the list to prompts seen there.
 */
const VENDOR_FIRST_RUN_PROMPTS: Readonly<Record<string, ReadonlyArray<{ phrases: readonly string[]; message: string }>>> = {
  claude: [{
    phrases: ["claude in chrome extension detected", "browser tools"],
    message: "Claude is asking about its Chrome extension. Answer it in the terminal.",
  }],
  grok: [{
    phrases: ["help improve grok", "opt out", "opt in"],
    message: "Grok is asking whether to share data to help improve Grok. Answer it in the terminal.",
  }],
};

/** Whether `provider` has a first-run prompt DAEX looks for (`vendorFirstRunPromptOnScreen`). */
export function hasVendorFirstRunPrompts(provider: string | null | undefined): boolean {
  return Boolean(provider && VENDOR_FIRST_RUN_PROMPTS[provider]);
}

/**
 * The Work row's message for a vendor first-run prompt on `screen`, or null.
 * Case and line wrapping do not matter: a TUI wraps its dialog to the width.
 */
export function vendorFirstRunPromptOnScreen(provider: string | null | undefined, screen: string): string | null {
  const prompts = provider ? VENDOR_FIRST_RUN_PROMPTS[provider] : undefined;
  if (!prompts) return null;
  const text = screen.toLowerCase().replace(/\s+/gu, " ");
  return prompts.find((prompt) => prompt.phrases.every((phrase) => text.includes(phrase)))?.message ?? null;
}
