import { useEffect, useMemo, useState } from "react";
import { isSameProject } from "../../../shared/botRegistry";
import type { RecentProjectSummary } from "../../../shared/types";
import type { BotProjectNote } from "../../../shared/types/bots";
import { useBotsById } from "../../state/botsStore";

export type BotProjectOption = { key: string; note: NonNullable<BotProjectNote> };

/**
 * The projects a scout can have: the one it has, then this computer's recent
 * ones. A repository is listed once, whatever the spelling of its address and
 * by any address it had before a rename.
 */
export function useBotProjectOptions(localDeviceId: string | null, current: BotProjectNote = null): BotProjectOption[] {
  const [recent, setRecent] = useState<RecentProjectSummary[]>([]);
  useEffect(() => {
    let cancelled = false;
    void window.ade?.project?.listRecent?.()
      .then((rows) => { if (!cancelled) setRecent(Array.isArray(rows) ? rows : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const bots = useBotsById();
  return useMemo(() => {
    const renamed = [...bots.values()].flatMap((bot) => (bot.project?.addresses ? [bot.project] : []));
    const options: BotProjectOption[] = [];
    const add = (note: NonNullable<BotProjectNote>) => {
      const known = renamed.find((project) => isSameProject(project, note)) ?? note;
      if (options.some((option) => isSameProject(option.note, known))) return;
      options.push({ key: note.origin ? `origin:${note.origin.toLowerCase()}` : `local:${note.name}`, note });
    };
    if (current) add(current);
    for (const project of recent) {
      const origin = project.gitOriginUrl?.trim() || null;
      // A project with no origin exists on one machine only: this one.
      if (project.exists === false || (!origin && (!localDeviceId || project.kind === "remote"))) continue;
      add({ origin, name: project.displayName, ...(origin ? {} : { localDeviceId }) });
    }
    return options;
  }, [bots, current, localDeviceId, recent]);
}
