/**
 * A scout's skin: its animal's own art turned round the colour wheel
 * (`BOT_SKINS`, HSL hue in degrees). The owner approved the look from a sheet
 * made with ImageMagick's `-modulate 100,100,<100 + hue / 1.8>`, which turns
 * each pixel's HSL hue and keeps its saturation, lightness and alpha; this
 * does the same per pixel. Never a CSS `hue-rotate()`: that is a linear RGB
 * matrix, not an HSL turn, and does not match.
 *
 * Cost rules:
 * - `natural` (hue 0) never comes here: the shipped file is drawn as it is.
 * - One recolour per (picture, hue), ever, in this window: the result is a
 *   `blob:` URL kept in a cache, and a second ask while one runs waits on the
 *   same work. Nothing runs per render or per frame.
 * - Stills (48 px and 192 px) are kept for the window's life (at most 12
 *   animals x 5 skins x 2 sizes, a few KB each). Sheets are kept for the last
 *   few played, then their URLs are let go.
 */

import { botSkinById, type BotSkinId } from "../../../../shared/types/bots";

/** Sheets kept recoloured at once; an older one is made again if it plays again. */
const SHEET_CACHE_MAX = 8;

const stillCache = new Map<string, string>();
const sheetCache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

/** The skin's hue turn in degrees; 0 for natural or an unknown skin. */
export function botSkinHue(skin: BotSkinId | null | undefined): number {
  return botSkinById(skin).hue;
}

function cacheKey(url: string, hue: number): string {
  return `${hue}|${url}`;
}

/** The recoloured URL when it is made already, else null (no work starts). */
export function peekSkinnedUrl(url: string, hue: number, kind: "still" | "sheet"): string | null {
  if (!url || hue % 360 === 0) return url || null;
  const key = cacheKey(url, hue);
  const hit = (kind === "still" ? stillCache : sheetCache).get(key) ?? null;
  if (hit && kind === "sheet") {
    // Most recently used goes last.
    sheetCache.delete(key);
    sheetCache.set(key, hit);
  }
  return hit;
}

/**
 * The picture at `url` turned `hue` degrees, as a `blob:` URL: made once and
 * kept (see the module notes); a failure is not kept, so a later ask retries.
 */
export function loadSkinnedUrl(url: string, hue: number, kind: "still" | "sheet"): Promise<string> {
  if (!url || hue % 360 === 0) return Promise.resolve(url);
  const hit = peekSkinnedUrl(url, hue, kind);
  if (hit) return Promise.resolve(hit);
  const key = cacheKey(url, hue);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const work = recolour(url, hue)
    .then((skinned) => {
      if (kind === "still") {
        stillCache.set(key, skinned);
      } else {
        sheetCache.set(key, skinned);
        while (sheetCache.size > SHEET_CACHE_MAX) {
          const [oldestKey, oldestUrl] = sheetCache.entries().next().value as [string, string];
          sheetCache.delete(oldestKey);
          // An <img> that already shows it keeps its decoded copy; only a new load would miss.
          URL.revokeObjectURL(oldestUrl);
        }
      }
      return skinned;
    })
    .finally(() => { pending.delete(key); });
  pending.set(key, work);
  return work;
}

async function recolour(url: string, hue: number): Promise<string> {
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  await image.decode();
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!context) throw new Error("No 2D canvas to recolour the scout's skin.");
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height);
  rotateHslHue(pixels.data, hue);
  context.putImageData(pixels, 0, 0);
  // WebP at quality 1 is lossless in Chromium (checked: the shown pixels equal
  // the turned ones) and encodes in about a third of PNG's time at 960 px.
  const blob = canvas instanceof HTMLCanvasElement
    ? await new Promise<Blob>((resolve, reject) => canvas.toBlob((made) => (made ? resolve(made) : reject(new Error("No picture made."))), "image/webp", 1))
    : await canvas.convertToBlob({ type: "image/webp", quality: 1 });
  return URL.createObjectURL(blob);
}

/**
 * Turns every pixel's HSL hue by `hue` degrees in place, keeping saturation,
 * lightness and alpha (ImageMagick's HSL `-modulate`). Grey pixels (no
 * saturation) and clear ones stay as they are.
 */
function rotateHslHue(data: Uint8ClampedArray, hue: number): void {
  const turn = (((hue % 360) + 360) % 360) / 360;
  if (turn === 0) return;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const delta = max - min;
    if (delta === 0) continue;
    const l = (max + min) / 2;
    const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let h: number;
    if (max === r) h = (g - b) / delta + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h = h / 6 + turn;
    if (h >= 1) h -= 1;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    data[i] = Math.round(hueToChannel(p, q, h + 1 / 3) * 255);
    data[i + 1] = Math.round(hueToChannel(p, q, h) * 255);
    data[i + 2] = Math.round(hueToChannel(p, q, h - 1 / 3) * 255);
  }
}

function hueToChannel(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}
