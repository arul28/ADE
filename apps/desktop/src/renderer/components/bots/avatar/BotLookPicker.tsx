import React, { useEffect, useRef, useState } from "react";
import { BOT_ANIMALS, BOT_SKINS, type BotAnimal, type BotLook, type BotSkinId } from "../../../../shared/types/bots";
import { botAnimalTrait, botLookTintVar } from "../botTheme";
import { BotAvatar } from "./BotAvatar";
import "./botLookPicker.css";

/**
 * Picking a scout's look, the same design as the iPhone's Look screen (owner,
 * 2026-12-03): the animal first, then its colour.
 *
 * - Hero: the animal large, in its skin, on the scout page's soft glow (no
 *   disc, no ring). It plays its signature move once when the animal or the
 *   skin changes (never under reduced motion). Under it, the name as an
 *   inline-editable title and the animal's name, muted.
 * - Animal: the twelve animals as drawn, no boxes and no labels (the name is
 *   the tooltip and the accessible name). The picked one sits a little larger
 *   on a soft accent glow that springs to it.
 * - Colour: one row of six round swatches, each the picked animal's head in
 *   that skin, the picked one ringed in the accent. No names: "Natural", then
 *   "Skin 2" to "Skin 6".
 *
 * Each grid is one Tab stop; the arrow keys move and pick inside it. A
 * scout's `color` is kept in its record but shown and picked nowhere.
 * Used by a scout's Settings › Look (and the CTO's, once it has an animal)
 * and by the new-scout sheet.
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

/** Skins have no names (owner, 2026-12-03): "Natural", then "Skin 2" to "Skin 6". */
function skinLabel(index: number): string {
  return index === 0 ? "Natural" : `Skin ${index + 1}`;
}

const ANIMAL_COLUMNS = 6;

export type BotLookEditorProps = {
  look: BotLook;
  onChange: (next: BotLook) => void;
  name: string;
  onNameChange: (next: string) => void;
  /** Enter in the name (the new-scout sheet makes the scout). */
  onNameSubmit?: () => void;
  namePlaceholder?: string;
  nameMaxLength: number;
  nameInputId?: string;
  autoFocusName?: boolean;
  /** The hero's size: smaller in the new-scout sheet. */
  heroSize?: number;
  /** Compact studio layout used inside the two-column New Scout dialog. */
  compact?: boolean;
};

export function BotLookEditor({
  look,
  onChange,
  name,
  onNameChange,
  onNameSubmit,
  namePlaceholder,
  nameMaxLength,
  nameInputId,
  autoFocusName,
  heroSize = 120,
  compact = false,
}: BotLookEditorProps) {
  const skin: BotSkinId = look.skin ?? "natural";
  const lookKey = `${look.animal}:${skin}`;
  const accent = botLookTintVar(look);
  // The signature plays on a change, never on the first draw.
  const firstKeyRef = useRef(lookKey);
  const [playKey, setPlayKey] = useState<string | null>(null);
  useEffect(() => {
    if (lookKey !== firstKeyRef.current || playKey) setPlayKey(lookKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the look only
  }, [lookKey]);

  const animalIndex = Math.max(0, BOT_ANIMALS.indexOf(look.animal));
  const skinIndex = Math.max(0, BOT_SKINS.findIndex((entry) => entry.id === skin));

  return (
    <div
      className={compact ? "ade-look ade-look--compact" : "ade-look"}
      style={{ "--look-accent": accent } as React.CSSProperties}
    >
      <div className="ade-look-hero">
        <span className="ade-look-halo" aria-hidden style={{ width: heroSize * 1.85, height: heroSize * 1.5 }} />
        <BotAvatar
          look={{ ...look, skin }}
          size={heroSize}
          state={playKey ? "signature" : "still"}
          playKey={playKey ?? undefined}
          hoverPlays
          playbackGroup="bot-look"
          title={`${name.trim() || namePlaceholder || ""}, ${botAnimalLabel(look.animal)}`.replace(/^, /, "")}
        />
        <input
          id={nameInputId}
          className="ade-look-name"
          value={name}
          maxLength={nameMaxLength}
          placeholder={namePlaceholder}
          aria-label="Name"
          spellCheck={false}
          autoComplete="off"
          autoFocus={autoFocusName}
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && onNameSubmit) onNameSubmit();
          }}
        />
        <div className="ade-look-kind">
          <span>{botAnimalLabel(look.animal)}</span>
          <span className="ade-look-kind-sep" aria-hidden>·</span>
          <span>{botAnimalTrait(look.animal)}</span>
        </div>
      </div>

      <section className="ade-look-section" aria-labelledby="ade-look-animal-title">
        <h3 id="ade-look-animal-title" className="ade-look-title">Animal</h3>
        <RovingGrid
          label="Animal"
          className="ade-look-animals"
          count={BOT_ANIMALS.length}
          columns={ANIMAL_COLUMNS}
          selected={animalIndex}
          onSelect={(index) => onChange({ ...look, animal: BOT_ANIMALS[index]! })}
          style={{ "--col": animalIndex % ANIMAL_COLUMNS, "--row": Math.floor(animalIndex / ANIMAL_COLUMNS) } as React.CSSProperties}
          before={<span className="ade-look-animal-glow" aria-hidden />}
          renderItem={(index, selected) => {
            const animal = BOT_ANIMALS[index]!;
            return {
              label: botAnimalLabel(animal),
              className: "ade-look-animal",
              content: (
                <span className="ade-look-animal-art" data-selected={selected ? "true" : undefined}>
                  <BotAvatar look={{ ...look, animal, skin: "natural" }} size={compact ? 34 : 40} hoverPlays />
                </span>
              ),
            };
          }}
        />
      </section>

      <section className="ade-look-section" aria-labelledby="ade-look-colour-title">
        <h3 id="ade-look-colour-title" className="ade-look-title">Colour</h3>
        <RovingGrid
          label="Colour"
          className="ade-look-skins"
          count={BOT_SKINS.length}
          columns={BOT_SKINS.length}
          selected={skinIndex}
          onSelect={(index) => onChange({ ...look, skin: BOT_SKINS[index]!.id })}
          renderItem={(index) => ({
            label: skinLabel(index),
            className: "ade-look-skin",
            content: <BotAvatar look={{ ...look, skin: BOT_SKINS[index]!.id }} size={compact ? 26 : 30} />,
          })}
        />
      </section>
    </div>
  );
}

/**
 * A radio group that is one Tab stop: the picked item takes focus, the arrow
 * keys move (up and down by a row), Home and End go to the ends, and moving
 * picks, as radio buttons do.
 */
function RovingGrid({
  label,
  className,
  count,
  columns,
  selected,
  onSelect,
  renderItem,
  before,
  style,
}: {
  label: string;
  className: string;
  count: number;
  columns: number;
  selected: number;
  onSelect: (index: number) => void;
  renderItem: (index: number, selected: boolean) => { label: string; className: string; content: React.ReactNode };
  before?: React.ReactNode;
  style?: React.CSSProperties;
}) {
  const itemsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    let next: number | null = null;
    if (event.key in moves) {
      const target = selected + moves[event.key]!;
      // Left and right wrap; up and down stop at the edge.
      next = Math.abs(moves[event.key]!) === 1 ? (target + count) % count : target >= 0 && target < count ? target : selected;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = count - 1;
    }
    if (next == null) return;
    event.preventDefault();
    if (next !== selected) onSelect(next);
    itemsRef.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={className} style={style} onKeyDown={onKeyDown}>
      {before}
      {Array.from({ length: count }, (_, index) => {
        const isSelected = index === selected;
        const item = renderItem(index, isSelected);
        return (
          <button
            key={index}
            ref={(element) => { itemsRef.current[index] = element; }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-label={item.label}
            title={item.label}
            tabIndex={isSelected ? 0 : -1}
            className={item.className}
            data-selected={isSelected ? "true" : undefined}
            onClick={() => onSelect(index)}
          >
            {item.content}
          </button>
        );
      })}
    </div>
  );
}
