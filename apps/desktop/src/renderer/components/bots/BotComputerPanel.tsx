import React, { useEffect, useState } from "react";
import { Monitor } from "@phosphor-icons/react";
import type { BotSummary } from "../../../shared/types/bots";
import { compareSessionToolUse, type SessionToolUse } from "../../../shared/sessionToolUse";
import { relativeWhen } from "../../lib/format";
import { sessionToolUseLabel, ToolGlyph } from "../terminals/SessionToolUseMarks";
import { CtoEmptyLine } from "../cto/ctoSettingsUi";
import type { BotHomeView } from "./botHome";

/** What `bots.call({ method: "computerView" })` answers. */
type BotComputerView = { botId: string; sessionId: string | null; laneId: string | null; toolUse: SessionToolUse[] };

/**
 * The Computer tab: a viewer of what the scout already has open (a browser,
 * a simulator, a desktop, another machine), read from its home. It starts
 * nothing and opens nothing; with nothing open it says so. Read when the tab
 * opens and when one of the scout's turns ends, never while a cloud home rests.
 */
export function BotComputerPanel({ bot, home, turnsFinished }: { bot: BotSummary; home: BotHomeView; turnsFinished: number }) {
  const [view, setView] = useState<BotComputerView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const target = home.live ? home.target : null;

  useEffect(() => {
    setView(null);
    setError(null);
    if (!target) return undefined;
    let cancelled = false;
    void window.ade.bots.call<BotComputerView>({ botId: bot.id, method: "computerView" }, target)
      .then((next) => { if (!cancelled) setView(next ?? null); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    return () => { cancelled = true; };
    // Keyed on the home's key: a rebuilt target for the same home reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, home.key, turnsFinished]);

  if (home.offline) return <CtoEmptyLine icon={<Monitor size={14} />}>{home.label} is offline.</CtoEmptyLine>;
  if (error) return <CtoEmptyLine icon={<Monitor size={14} />} tone="crit" hint={error}>Couldn't read what it has open</CtoEmptyLine>;
  const uses = [...(Array.isArray(view?.toolUse) ? view!.toolUse : [])].sort(compareSessionToolUse);
  if (uses.length === 0) {
    return <CtoEmptyLine icon={<Monitor size={14} />}>{target && !view ? "Loading…" : "Nothing open"}</CtoEmptyLine>;
  }
  return (
    <section className="ade-cto-section" aria-label="Open now" data-testid="bot-computer-panel">
      <h3 className="ade-cto-section-title">Open now</h3>
      <ul className="ade-cto-list">
        {uses.map((use) => (
          <li key={`${use.tool}:${use.machineKey ?? ""}`}>
            <div className="ade-cto-row" title={sessionToolUseLabel(use)}>
              <span className="ade-cto-row-icon"><ToolGlyph use={use} size={13} plain={false} /></span>
              <span className="ade-cto-row-body">
                <span className="ade-cto-row-title">{sessionToolUseLabel(use)}</span>
                <span className="ade-cto-row-detail">{use.held ? "Held now" : `Used ${relativeWhen(use.lastUsedAt)}`}</span>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
