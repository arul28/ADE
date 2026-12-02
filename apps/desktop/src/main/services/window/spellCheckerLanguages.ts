import { app } from "electron";
import { logMachineEvent } from "../logging/machineLogger";

/**
 * Electron seeds every session's spellchecker with en-US on Windows and Linux,
 * whatever the OS language, so "colour" and every non-English word get
 * underlined. macOS uses its own checker, which already follows the system.
 */
const ELECTRON_DEFAULT_LANGUAGE = "en-US";

/** `en_GB.UTF-8@euro` -> `en-gb`. */
function normalizeLanguageTag(tag: string): string {
  return (tag.split(/[.@]/)[0] ?? "").trim().replace(/_/g, "-").toLowerCase();
}

function baseLanguage(tag: string): string {
  return tag.toLowerCase().split("-")[0] ?? "";
}

function findBaseLanguage(base: string, available: readonly string[]): string | undefined {
  return available.find((language) => language.toLowerCase() === base)
    ?? available.find((language) => language.toLowerCase().startsWith(`${base}-`));
}

/**
 * The dictionaries for the OS's preferred languages, in order, or null when
 * none matches or the answer is Electron's own en-US default (nothing to do).
 * An exact tag wins; otherwise the base language (`fr-CA` -> `fr`). A tag with
 * no region (GLib follows `en_GB` with a generated `en`) is only a fallback and
 * adds nothing for a language an exact tag already covers.
 */
export function resolveSpellCheckerLanguages(
  preferredLanguages: readonly string[],
  availableLanguages: readonly string[],
): string[] | null {
  const tags = preferredLanguages.map(normalizeLanguageTag).filter((tag) => tag.length > 0);
  const exactMatches = tags.map((tag) =>
    tag.includes("-") ? availableLanguages.find((language) => language.toLowerCase() === tag) : undefined);
  const coveredBases = new Set(exactMatches.flatMap((match) => (match ? [baseLanguage(match)] : [])));
  const languages: string[] = [];
  tags.forEach((tag, index) => {
    let match = exactMatches[index];
    if (!match) {
      const base = baseLanguage(tag);
      if (coveredBases.has(base)) return;
      match = findBaseLanguage(base, availableLanguages);
      if (match) coveredBases.add(base);
    }
    if (match && !languages.includes(match)) languages.push(match);
  });
  if (languages.length === 0) return null;
  if (languages.length === 1 && languages[0] === ELECTRON_DEFAULT_LANGUAGE) return null;
  return languages;
}

/** The part of an Electron `Session` this needs. */
export type SpellCheckerSession = {
  readonly availableSpellCheckerLanguages: readonly string[];
  getSpellCheckerLanguages(): string[];
  setSpellCheckerLanguages(languages: string[]): void;
};

/**
 * Points a session's spellchecker at the OS languages, off macOS. Only
 * Electron's untouched en-US default is replaced: a list someone already
 * changed is kept. Never throws; a failure is logged and the default stays.
 */
export function applyOsSpellCheckerLanguages(
  targetSession: SpellCheckerSession,
  options: { platform?: NodeJS.Platform; preferredLanguages?: readonly string[] } = {},
): void {
  if ((options.platform ?? process.platform) === "darwin") return;
  if (
    typeof targetSession?.getSpellCheckerLanguages !== "function"
    || typeof targetSession?.setSpellCheckerLanguages !== "function"
    || !Array.isArray(targetSession.availableSpellCheckerLanguages)
  ) return;
  try {
    const current = targetSession.getSpellCheckerLanguages();
    if (current.length > 1 || (current[0] ?? ELECTRON_DEFAULT_LANGUAGE) !== ELECTRON_DEFAULT_LANGUAGE) return;
    const resolved = resolveSpellCheckerLanguages(
      options.preferredLanguages ?? app.getPreferredSystemLanguages(),
      targetSession.availableSpellCheckerLanguages,
    );
    if (resolved) targetSession.setSpellCheckerLanguages(resolved);
  } catch (error) {
    logMachineEvent("warn", "spellcheck.os_languages_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
