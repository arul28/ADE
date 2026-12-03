/**
 * The 120 sheet URLs, in their own chunk: `botSprites.ts` imports this file
 * only when an avatar first plays, so the first bundle carries none of them.
 * Each URL is a hashed file next to the bundle; nothing here fetches a sheet.
 */

const SHEETS = import.meta.glob<string>("../../../assets/bots/sheets-*/*.webp", {
  query: "?no-inline",
  import: "default",
  eager: true,
});

const BY_KEY = new Map<string, string>();
for (const [path, url] of Object.entries(SHEETS)) {
  const parts = path.split("/");
  const folder = parts[parts.length - 2]!;
  const file = parts[parts.length - 1]!.replace(/\.webp$/, "");
  BY_KEY.set(`${folder}/${file}`, url);
}

/** `sheets-160/lion-sig` style lookup; null for a file the build does not have. */
export function botSheetUrl(folder: string, animal: string, stateFile: string): string | null {
  return BY_KEY.get(`${folder}/${animal}-${stateFile}`) ?? null;
}
