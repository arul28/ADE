import { BOT_COLORS, botSkinById, type BotAnimal, type BotColorId, type BotLook } from "../../../shared/types/bots";

/**
 * Quiet, animal-grounded personality traits shown as subtle subtitles in
 * scout setup and settings. Short, calm, never gimmicky.
 */
const ANIMAL_TRAIT: Record<BotAnimal, string> = {
  lion: "Bold & steady",
  dog: "Loyal & quick",
  monkey: "Curious & clever",
  bunny: "Fast & alert",
  cat: "Independent & sharp",
  owl: "Quiet & observant",
  fox: "Resourceful & quick",
  bear: "Calm & thorough",
  frog: "Nimble & patient",
  deer: "Focused & gentle",
  koala: "Unflappable & clear",
  penguin: "Orderly & dependable",
};

/**
 * Natural dominant accent per animal (in HSL hue degrees, 0-360), used so
 * rotating the animal's skin rotates its ambient UI tint in lockstep.
 */
const ANIMAL_NATURAL_HUE: Record<BotAnimal, number> = {
  lion: 36,     // warm amber
  dog: 32,      // warm tan/amber
  monkey: 28,   // warm orange-brown
  bunny: 348,   // soft rose
  cat: 258,     // periwinkle/violet
  owl: 215,     // cool sky/slate
  fox: 24,      // tangerine
  bear: 30,     // amber-brown
  frog: 152,    // emerald
  deer: 32,     // warm amber
  koala: 210,   // slate-sky
  penguin: 212, // glacier blue
};

const HUE_TO_COLOR_ID: ReadonlyArray<{ maxHue: number; id: BotColorId }> = [
  { maxHue: 18, id: "red" },
  { maxHue: 40, id: "orange" },
  { maxHue: 66, id: "amber" },
  { maxHue: 112, id: "lime" },
  { maxHue: 162, id: "emerald" },
  { maxHue: 190, id: "teal" },
  { maxHue: 222, id: "sky" },
  { maxHue: 255, id: "indigo" },
  { maxHue: 295, id: "violet" },
  { maxHue: 332, id: "pink" },
  { maxHue: 361, id: "rose" },
];

export function botAnimalTrait(animal: BotAnimal): string {
  return ANIMAL_TRAIT[animal] ?? "Ready to help";
}

/**
 * Returns the theme-aware CSS variable (`var(--color-*-400)`) that harmonizes
 * with the scout's rendered animal + skin (falling back cleanly to `look.color`).
 * Because each variable is already tuned for light and dark themes in
 * `foundation.css`, soft tints built from it stay legible in both modes.
 */
export function botLookTintVar(look: BotLook): string {
  const skinHue = botSkinById(look.skin).hue;
  if (skinHue === 0) {
    const base = BOT_COLORS.find((entry) => entry.id === look.color);
    if (base) return `var(${base.cssVar})`;
  }
  const rotated = ((ANIMAL_NATURAL_HUE[look.animal] ?? 230) + skinHue) % 360;
  const matchedId = HUE_TO_COLOR_ID.find((bucket) => rotated < bucket.maxHue)?.id ?? look.color;
  const entry = BOT_COLORS.find((candidate) => candidate.id === matchedId) ?? BOT_COLORS[0];
  return `var(${entry.cssVar})`;
}
