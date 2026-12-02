// ---------------------------------------------------------------------------
// Codex Daybreak: OpenAI's broader access for authorized cybersecurity work.
//
// Mirrors Codex 0.167's own client (codex-rs/tui/src/daybreak.rs and
// protocol/src/openai_models/access_programs.rs at rust-v0.167.0):
//
// - `model/list` reports, per model and per signed-in account, the access
//   programs that account may ask for: `availableAccessPrograms.cyber`.
//   Missing or empty metadata never implies access.
// - With Daybreak on, a turn asks for `cyberAccessProgram`: Daybreak Blue
//   when offered, else Daybreak Red. The server still enforces access.
// - With it off, ADE sends nothing, so OpenAI keeps its automatic treatment
//   (what every ADE chat got before this switch existed).
// - The choice is also saved on the Codex thread
//   (`thread/metadata/update { daybreakEnabled }`), the same place Codex's own
//   app keeps it.
// ---------------------------------------------------------------------------

export type CodexDaybreakProgram = "daybreakBlue" | "daybreakRed";
/** The access programs Codex 0.167 knows, in the app-server's camelCase names. */
export type CodexAccessProgram = "standard" | CodexDaybreakProgram;

const PROGRAM_ALIASES: Record<string, CodexAccessProgram> = {
  standard: "standard",
  daybreakblue: "daybreakBlue",
  daybreak_blue: "daybreakBlue",
  daybreakred: "daybreakRed",
  daybreak_red: "daybreakRed",
};

/**
 * The programs a `model/list` row offers, normalized to the app-server's
 * camelCase names. Unknown programs are dropped, as Codex itself does.
 * Undefined when the row carries no program metadata at all.
 */
export function readCodexCyberAccessPrograms(row: unknown): CodexAccessProgram[] | undefined {
  const record = row && typeof row === "object" ? row as Record<string, unknown> : null;
  const programs = record?.availableAccessPrograms;
  const cyber = programs && typeof programs === "object"
    ? (programs as { cyber?: unknown }).cyber
    : undefined;
  if (!Array.isArray(cyber)) return undefined;
  const normalized = cyber.flatMap((entry) => {
    if (typeof entry !== "string") return [];
    const name = PROGRAM_ALIASES[entry.trim().toLowerCase()];
    return name ? [name] : [];
  });
  return [...new Set(normalized)];
}

/** The Daybreak program a turn asks for, or null when the model offers none. */
export function codexDaybreakProgram(programs: readonly CodexAccessProgram[] | null | undefined): CodexDaybreakProgram | null {
  if (!programs?.length) return null;
  if (programs.includes("daybreakBlue")) return "daybreakBlue";
  if (programs.includes("daybreakRed")) return "daybreakRed";
  return null;
}

/**
 * Codex 0.172's per-model enrollment state (`availableAccessPrograms
 * .daybreakAvailability`, #62499): `available` and `default` need nothing;
 * `enrollmentRequired` means the account must join OpenAI's Trusted Access
 * for Cyber program first; `unavailableForModel` means this model has none.
 */
export type CodexDaybreakAvailability = "available" | "enrollmentRequired" | "unavailableForModel" | "default";

/** Where Codex's own TUI sends a person to get authorized for security work. */
export const CODEX_DAYBREAK_ENROLL_URL = "https://chatgpt.com/cyber";

const AVAILABILITY_ALIASES: Record<string, CodexDaybreakAvailability> = {
  available: "available",
  enrollmentrequired: "enrollmentRequired",
  enrollment_required: "enrollmentRequired",
  unavailableformodel: "unavailableForModel",
  unavailable_for_model: "unavailableForModel",
  default: "default",
};

/** A `model/list` row's Daybreak availability, or undefined when the row says nothing (pre-0.172). */
export function readCodexDaybreakAvailability(row: unknown): CodexDaybreakAvailability | undefined {
  const record = row && typeof row === "object" ? row as Record<string, unknown> : null;
  const programs = record?.availableAccessPrograms;
  const raw = programs && typeof programs === "object"
    ? (programs as { daybreakAvailability?: unknown; daybreak_availability?: unknown }).daybreakAvailability
      ?? (programs as { daybreak_availability?: unknown }).daybreak_availability
    : undefined;
  return typeof raw === "string" ? AVAILABILITY_ALIASES[raw.trim().toLowerCase()] : undefined;
}

/** Why the Daybreak switch shows but can't be turned on, or null when nothing blocks it. */
export function codexDaybreakBlocked(
  availability: CodexDaybreakAvailability | null | undefined,
): { reason: "enrollmentRequired" | "unavailableForModel"; enrollUrl: string | null } | null {
  if (availability === "enrollmentRequired") return { reason: "enrollmentRequired", enrollUrl: CODEX_DAYBREAK_ENROLL_URL };
  if (availability === "unavailableForModel") return { reason: "unavailableForModel", enrollUrl: null };
  return null;
}
