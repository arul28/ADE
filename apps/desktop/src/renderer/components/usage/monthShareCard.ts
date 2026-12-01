import { BRAND } from "../../../shared/brand";
import type { MonthRecap } from "./usageMonthModel";

/**
 * Draws "your month in DAEX" as a 1200×675 PNG in the Shipped card's look
 * (night gradient, mono eyebrows, one accent per figure): the active days and
 * streak, four counts, the month as a calendar of activity, and how the
 * tokens split across providers. Canvas 2D only; nothing leaves the machine.
 */

export type MonthShareData = {
  recap: MonthRecap;
  userName: string | null;
  /** Provider id → display name and colour (the dark-theme brand colour). */
  providers: Array<{ name: string; color: string; share: number }>;
};

const WIDTH = 1200;
const HEIGHT = 675;
/** Activity levels 1–4, violet from faint to bright; 0 is the empty cell. */
const LEVEL_FILL = ["rgba(255,255,255,0.05)", "rgba(137,87,229,0.32)", "rgba(137,87,229,0.55)", "rgba(163,113,247,0.8)", "#c09bff"];

function compact(value: number): string {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(value >= 10_000_000_000 ? 0 : 1)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function spaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, tracking: number) {
  let cursor = x;
  for (const char of text) {
    ctx.fillText(char, cursor, y);
    cursor += ctx.measureText(char).width + tracking;
  }
}

export async function drawMonthShareCard(data: MonthShareData): Promise<string> {
  await document.fonts?.ready.catch(() => undefined);
  const style = getComputedStyle(document.documentElement);
  const sans = style.getPropertyValue("--font-sans").trim() || "Inter, system-ui, sans-serif";
  const mono = style.getPropertyValue("--font-mono").trim() || "ui-monospace, monospace";
  const serif = `ui-serif, "New York", "Iowan Old Style", Georgia, serif`;
  const { recap } = data;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * scale;
  canvas.height = HEIGHT * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable.");
  ctx.scale(scale, scale);

  const base = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  base.addColorStop(0, "#120f24");
  base.addColorStop(0.55, "#1a1534");
  base.addColorStop(1, "#0d1a2e");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const glow = (x: number, y: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  };
  glow(160, 30, 520, "rgba(163,113,247,0.32)");
  glow(1100, 660, 560, "rgba(56,139,253,0.2)");

  const pad = 56;
  roundRect(ctx, pad, pad, WIDTH - pad * 2, HEIGHT - pad * 2, 28);
  ctx.fillStyle = "rgba(255,255,255,0.045)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const left = pad + 48;
  const right = WIDTH - pad - 48;
  const gap = 14;
  const tileW = 214;
  ctx.textBaseline = "alphabetic";

  // Eyebrow and headline.
  let y = pad + 60;
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = `600 15px ${mono}`;
  spaced(ctx, `${recap.current ? "SO FAR IN" : "YOUR"} ${recap.label.toUpperCase()}`, left, y, 2.2);
  y += 70;
  ctx.fillStyle = "#ffffff";
  ctx.font = `italic 400 64px ${serif}`;
  const days = String(recap.activeDays);
  ctx.fillText(days, left, y);
  const daysW = ctx.measureText(days).width;
  ctx.font = `600 34px ${sans}`;
  ctx.fillText(` active day${recap.activeDays === 1 ? "" : "s"}`, left + daysW + 4, y);
  y += 36;
  const subParts = [
    recap.longestStreak > 1 ? `${recap.longestStreak}-day streak` : null,
    recap.busiest ? `busiest on the ${ordinal(recap.busiest.day)}` : null,
    data.userName ? `by ${data.userName}` : null,
  ].filter(Boolean);
  if (subParts.length) {
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.font = `400 19px ${sans}`;
    ctx.fillText(fitText(ctx, subParts.join("  ·  "), tileW * 2 + gap + 40), left, y);
  }

  // Four counts, two by two, under the headline.
  const tiles: Array<{ label: string; value: string; color: string }> = [
    { label: "Chats", value: `${compact(recap.chats)}${recap.chatsPartial ? "+" : ""}`, color: "#ffffff" },
    { label: "PRs landed", value: compact(recap.prs), color: "#c09bff" },
    { label: "Commits", value: compact(recap.commits), color: "#ffffff" },
    { label: "Tokens", value: recap.tokens > 0 ? compact(recap.tokens) : "—", color: "#7cc4ff" },
  ];
  const tileTop = pad + 196;
  const tileH = 96;
  tiles.forEach((tile, index) => {
    const tx = left + (index % 2) * (tileW + gap);
    const ty = tileTop + Math.floor(index / 2) * (tileH + gap);
    roundRect(ctx, tx, ty, tileW, tileH, 16);
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fill();
    ctx.fillStyle = tile.color;
    ctx.font = `600 40px ${sans}`;
    ctx.fillText(tile.value, tx + 20, ty + 52);
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.font = `500 12px ${mono}`;
    ctx.fillText(tile.label.toUpperCase(), tx + 20, ty + 78);
  });

  // The month as a calendar, Monday first, flush with the right edge.
  const cell = 46;
  const cellGap = 8;
  const calLeft = right - (7 * cell + 6 * cellGap);
  const calTop = pad + 110;
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.font = `500 12px ${mono}`;
  ctx.textAlign = "center";
  "MTWTFSS".split("").forEach((letter, index) => {
    ctx.fillText(letter, calLeft + index * (cell + cellGap) + cell / 2, calTop - 12);
  });
  const offset = ((recap.days[0]?.weekday ?? 1) + 6) % 7;
  recap.days.forEach((day, index) => {
    const slot = index + offset;
    const cx = calLeft + (slot % 7) * (cell + cellGap);
    const cy = calTop + Math.floor(slot / 7) * (cell + cellGap);
    roundRect(ctx, cx, cy, cell, cell, 10);
    ctx.fillStyle = day.future ? "rgba(255,255,255,0.025)" : LEVEL_FILL[day.level]!;
    ctx.fill();
    ctx.fillStyle = day.level >= 3 ? "rgba(20,12,40,0.85)" : day.future ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.55)";
    ctx.font = `600 13px ${sans}`;
    ctx.fillText(String(day.day), cx + cell / 2, cy + cell / 2 + 5);
  });
  ctx.textAlign = "left";

  // How the tokens split, across the bottom.
  const barTop = HEIGHT - pad - 104;
  const barW = right - left;
  if (data.providers.length) {
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.font = `600 13px ${mono}`;
    ctx.fillText("TOKENS BY PROVIDER", left, barTop - 14);
    let bx = left;
    data.providers.forEach((provider, index) => {
      const w = Math.max(index === data.providers.length - 1 ? left + barW - bx : barW * provider.share, 4);
      roundRect(ctx, bx, barTop, Math.max(w - 3, 2), 12, 6);
      ctx.fillStyle = provider.color;
      ctx.fill();
      bx += w;
    });
    let lx = left;
    ctx.font = `500 15px ${sans}`;
    for (const provider of data.providers) {
      const label = `${provider.name} ${Math.round(provider.share * 100)}%`;
      ctx.fillStyle = provider.color;
      ctx.beginPath();
      ctx.arc(lx + 5, barTop + 39, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.78)";
      ctx.fillText(label, lx + 16, barTop + 45);
      lx += ctx.measureText(label).width + 40;
      if (lx > right - 220) break;
    }
  }

  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.font = `800 22px ${sans}`;
  ctx.textAlign = "right";
  ctx.fillText(BRAND.NAME, right, HEIGHT - pad - 34);
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.font = `400 14px ${sans}`;
  ctx.fillText(`Made in ${BRAND.NAME}`, right, HEIGHT - pad - 14);
  ctx.textAlign = "left";

  return canvas.toDataURL("image/png");
}

/** `text`, cut with an ellipsis to fit `maxWidth` in the current font. */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}
