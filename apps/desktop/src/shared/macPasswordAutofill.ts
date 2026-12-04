/**
 * macOS Sonoma (14) and later add AutoFill → Passwords to a native menu opened
 * over a focused password field. One rule for the preload (whether to offer
 * the card's "From Apple Passwords…") and main (whether to open the menu).
 */
export function supportsMacPasswordAutofill(platform: string, systemVersion: string): boolean {
  return platform === "darwin" && Number.parseInt(systemVersion, 10) >= 14;
}
