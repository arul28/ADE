/** False when the browser knows it is offline; a background prefetch then reads nothing. */
export function browserIsOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}
