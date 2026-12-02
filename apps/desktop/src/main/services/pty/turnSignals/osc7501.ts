/**
 * The CLIs that report their own turn over OSC 7501 besides Codex
 * (`codexSignals.ts`): Antigravity, and the vendor CLIs that use the
 * proposal's words with a `kind` on `blocked`. `oscTurnSignalFor` is the one
 * entry point the PTY calls for every report.
 */
import { codexOscTurnSignal } from "./codexSignals";
import type { CliTurnExactSource, CliTurnSignal } from "./turnState";

/** One main-agent OSC 7501 report (`agentCliStateFromChunk`). */
export type OscTurnReport = { state: string; kind: string | null };

/**
 * What an Antigravity (agy) OSC 7501 state means for the turn. agy 1.5.x
 * reports "whether the CLI is working, waiting for your input, done, or
 * failed" over OSC 7501 once its support probe (`ESC ] 7501 ; ?`) is
 * answered, or with `AGY_CLI_OSC7501=on`, which DAEX sets because its PTY
 * does not answer the probe. The words are the OSC 7501 proposal's (idle,
 * working, blocked, done, error), the ones Codex sends; agy's own spelling is
 * not yet checked live, so any other word is ignored and the heuristic stays.
 * A `blocked` report may be a question or an approval, so it names neither.
 */
export function antigravityOscTurnSignal(state: string): CliTurnSignal | null {
  switch (state) {
    case "working":
      return { kind: "working" };
    case "done":
      return { kind: "ended", reason: "stop" };
    case "error":
    case "failed":
      return { kind: "ended", reason: "failure" };
    case "idle":
      return { kind: "ended", reason: "interrupted" };
    case "blocked":
      return { kind: "needs-input", message: "Antigravity is waiting for you" };
    default:
      return null;
  }
}

/**
 * CLIs whose own binary reports the main agent's turn over OSC 7501 with the
 * proposal's words and a `kind` on `blocked` (permission, question, auth),
 * keyed by tool type, with the name a needs-input line uses. Read from the
 * pinned binaries: Muse 1.4.25 (`state=…:app=muse`), Kimi 2.8.1
 * (`app=kimi-code`, pi-tui's `ProgramStatusController`), Grok 1.0.92
 * (`program_status.rs`), Devin 3000.15.14 and Qwen 0.28.7 (`app=qwen-code`).
 * Muse, Kimi and Grok report only
 * after a terminal answers their `ESC ] 7501 ; ?` probe, which the PTY does
 * for these (`OSC_7501_PROBE_REPLY`); Kimi also takes `PI_PROGRAM_STATUS=1`.
 * Grok sends no probe on Windows (it skips its terminal queries there), so the
 * Windows spawn turns its reports on in its `config.toml` instead
 * (`ensureGrokProgramStatus`); a person's own `program_status = "off"` keeps
 * that terminal on the screen guess. Not yet checked in a live turn.
 */
export const VENDOR_OSC_TURN_CLIS: Readonly<Record<string, string>> = {
  muse: "Muse",
  kimi: "Kimi",
  grok: "Grok",
  devin: "Devin",
  // Droid 1.23.0 (`state=…[:kind=question|permission]:app=droid`), only after
  // its startup probe is answered within 150 ms; it has no env switch.
  droid: "Droid",
  // Pi 1.7.0 (pi-tui, docs/terminal-setup.md "Program status"): `blocked`
  // for an extension dialog or login, with `PI_PROGRAM_STATUS=1` set at launch.
  pi: "Pi",
  // Qwen 0.28.7 (`app=qwen-code`, `useProgramStatus`): always reports while
  // stdout is a TTY, with no probe and no switch. `blocked` carries
  // `kind=auth|permission|question`, a cancelled turn reports `idle` and a
  // failed one `error`; the `msg` pair is base64 and not read.
  qwen: "Qwen",
};

/** What a terminal that supports OSC 7501 answers to the `ESC ] 7501 ; ?` probe. */
export const OSC_7501_PROBE_REPLY = "\x1b]7501;?\x1b\\";

/** What one main-agent OSC 7501 report from a `VENDOR_OSC_TURN_CLIS` CLI means for the turn. */
export function vendorOscTurnSignal(report: OscTurnReport, cliName: string): CliTurnSignal | null {
  switch (report.state) {
    case "working":
      return { kind: "working" };
    case "done":
      return { kind: "ended", reason: "stop" };
    case "error":
      return { kind: "ended", reason: "failure" };
    case "idle":
      return { kind: "ended", reason: "interrupted" };
    case "blocked":
      if (report.kind === "permission") return { kind: "needs-input", message: `${cliName} is waiting for your approval`, prompt: "approval" };
      if (report.kind === "question") return { kind: "needs-input", message: `${cliName} is asking you a question`, prompt: "question" };
      if (report.kind === "auth") return { kind: "needs-input", message: `${cliName} needs you to sign in` };
      return { kind: "needs-input", message: `${cliName} is waiting for you` };
    default:
      return null;
  }
}

type OscTurnMapper = {
  source: Extract<CliTurnExactSource, "codex-osc" | "antigravity-osc" | "vendor-osc">;
  map: (report: OscTurnReport, toolType: string) => CliTurnSignal | null;
};

/** The three OSC 7501 readers, by the source each reports as. */
const OSC_TURN_MAPPERS: Readonly<Record<"codex" | "antigravity" | "vendor", OscTurnMapper>> = {
  codex: { source: "codex-osc", map: (report) => codexOscTurnSignal(report.state) },
  antigravity: { source: "antigravity-osc", map: (report) => antigravityOscTurnSignal(report.state) },
  vendor: { source: "vendor-osc", map: (report, toolType) => vendorOscTurnSignal(report, VENDOR_OSC_TURN_CLIS[toolType]!) },
};

function oscTurnMapperFor(toolType: string | null | undefined): OscTurnMapper | null {
  if (!toolType) return null;
  if (toolType === "codex" || toolType === "codex-orchestrated") return OSC_TURN_MAPPERS.codex;
  if (toolType === "antigravity") return OSC_TURN_MAPPERS.antigravity;
  return Object.hasOwn(VENDOR_OSC_TURN_CLIS, toolType) ? OSC_TURN_MAPPERS.vendor : null;
}

/**
 * What one OSC 7501 report means for the turn of a terminal of `toolType`,
 * and the source to apply it as; null for a CLI that reports no turn this
 * way or a report that does not move it.
 */
export function oscTurnSignalFor(
  toolType: string | null | undefined,
  report: OscTurnReport,
): { signal: CliTurnSignal; source: OscTurnMapper["source"] } | null {
  const mapper = oscTurnMapperFor(toolType);
  if (!mapper) return null;
  const signal = mapper.map(report, toolType!);
  return signal ? { signal, source: mapper.source } : null;
}
