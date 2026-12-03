import React, { useState } from "react";
import { BOT_ANIMALS, BOT_COLORS, type BotAnimal, type BotAvatarState, type BotLook } from "../../../../shared/types/bots";
import { ModernRow } from "../../settings/primitives";
import { BotAvatar } from "./BotAvatar";

/**
 * Picking a scout's look: a live preview that plays each state on request,
 * the twelve animals (pointing at one plays its signature move) and the
 * closed list of colours. Used by the CTO's Settings › Look once the CTO has
 * an animal look, and by the Scouts settings.
 */

const ANIMAL_LABELS: Record<BotAnimal, string> = {
  lion: "Lion",
  dog: "Dog",
  monkey: "Monkey",
  bunny: "Bunny",
  cat: "Cat",
  owl: "Owl",
  fox: "Fox",
  bear: "Bear",
  frog: "Frog",
  deer: "Deer",
  koala: "Koala",
  penguin: "Penguin",
};

export function botAnimalLabel(animal: BotAnimal): string {
  return ANIMAL_LABELS[animal];
}

const PREVIEW_STATES: ReadonlyArray<{ state: BotAvatarState | "offline"; label: string }> = [
  { state: "still", label: "Rest" },
  { state: "idle", label: "Idle" },
  { state: "signature", label: "Signature" },
  { state: "thinking", label: "Thinking" },
  { state: "done", label: "Done" },
  { state: "failed", label: "Failed" },
  { state: "offline", label: "Offline" },
];

const TILE_GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(78px, 1fr))",
  gap: 8,
  marginTop: 10,
};

/**
 * The large preview. `canBeOffline` is false for a scout on DAEX Cloud,
 * which has no offline look, so the button is not offered.
 */
export function BotLookPreview({ look, name, canBeOffline }: { look: BotLook; name: string; canBeOffline: boolean }) {
  const [preview, setPreview] = useState<{ state: BotAvatarState | "offline"; key: number }>({ state: "still", key: 0 });
  const color = BOT_COLORS.find((entry) => entry.id === look.color) ?? BOT_COLORS[0];
  const states = canBeOffline ? PREVIEW_STATES : PREVIEW_STATES.filter((entry) => entry.state !== "offline");
  return (
    <div
      className="flex flex-col items-center gap-4 rounded-[var(--radius-lg)] border border-[var(--kit-panel-edge)] px-4 pb-4 pt-8"
      style={{
        background: `radial-gradient(ellipse 60% 70% at 50% 62%, color-mix(in srgb, var(${color.cssVar}) 13%, transparent), transparent 70%), var(--kit-panel-bg)`,
      }}
    >
      <BotAvatar
        look={look}
        size={132}
        state={preview.state === "offline" ? "still" : preview.state}
        playKey={preview.key}
        offline={preview.state === "offline"}
        hoverPlays
        title={`${name}, ${botAnimalLabel(look.animal)}`}
      />
      <div className="max-w-full truncate text-[15px] font-semibold text-fg">{name}</div>
      <div className="kit-seg max-w-full overflow-x-auto" data-case="sentence" role="group" aria-label="Play a state">
        {states.map((entry) => (
          <button
            key={entry.state}
            type="button"
            aria-pressed={preview.state === entry.state}
            onClick={() => setPreview((current) => ({ state: entry.state, key: current.key + 1 }))}
          >
            {entry.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The Animal and Colour rows. Every tile is a still; pointing at one plays its signature move once. */
export function BotLookRows({ look, onChange }: { look: BotLook; onChange: (next: BotLook) => void }) {
  return (
    <>
      <ModernRow title="Animal">
        <div style={TILE_GRID} role="group" aria-label="Animal">
          {BOT_ANIMALS.map((animal) => {
            const active = look.animal === animal;
            return (
              <button
                key={animal}
                type="button"
                className="ade-ap-choice"
                data-active={active ? "true" : undefined}
                aria-pressed={active}
                onClick={() => onChange({ ...look, animal })}
              >
                <span className="flex items-center justify-center pb-1 pt-3">
                  <BotAvatar look={{ ...look, animal }} size={44} hoverPlays />
                </span>
                <span className="pb-2.5 text-center text-[11.5px] font-medium text-[var(--kit-text-2)]">{botAnimalLabel(animal)}</span>
              </button>
            );
          })}
        </div>
      </ModernRow>
      <ModernRow title="Colour">
        <div className="mt-2.5 flex flex-wrap items-center gap-2.5" role="group" aria-label="Colour">
          {BOT_COLORS.map((color) => {
            const selected = color.id === look.color;
            return (
              <button
                key={color.id}
                type="button"
                title={color.label}
                aria-label={color.label}
                aria-pressed={selected}
                onClick={() => onChange({ ...look, color: color.id })}
                className="h-[26px] w-[26px] rounded-full transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg/60 motion-reduce:transition-none motion-reduce:hover:scale-100"
                style={{
                  background: `var(${color.cssVar})`,
                  boxShadow: selected ? `0 0 0 2px var(--color-bg), 0 0 0 4px var(${color.cssVar})` : undefined,
                }}
              />
            );
          })}
        </div>
      </ModernRow>
    </>
  );
}
