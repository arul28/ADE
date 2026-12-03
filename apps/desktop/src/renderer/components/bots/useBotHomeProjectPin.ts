import { useEffect, useMemo, useState } from "react";
import type { BotSummary } from "../../../shared/types/bots";
import { BOTS_SCOPE_PROJECT_ID, botScreenPin, type BotComputerScreen } from "../../../shared/botScreen";
import type { OpenProjectBinding, RecentProjectSummary } from "../../../shared/types";
import { normalizeGitRemoteIdentity, pickCtoCheckout } from "../../../shared/crossMachineHandoff";
import { remoteProjectBindingKey } from "../../../shared/projectIdentity";
import { useRemoteConnectionSnapshot } from "../../state/projectMachines";
import { resolveThisMachineBindingForOrigin } from "../../state/crossMachineLanes";
import type { BotHomeView } from "./botHome";

/**
 * The home's pin for the scout's project, when its chat runs in that
 * project's runtime there (a project's CTO with a checkout on its home).
 * Other scouts run in their home's scouts space, which no pin addresses yet:
 * null, and the viewer says so rather than use the tab's machine.
 */
export function useBotHomeProjectPin(bot: BotSummary, home: BotHomeView): OpenProjectBinding | null {
  const origin = bot.kind === "cto" ? bot.project?.origin ?? null : null;
  // A renamed repository: its home's checkout may be on any of its addresses.
  const addressKey = (bot.kind === "cto" ? bot.project?.addresses ?? [] : []).join(" ");
  const { snapshot } = useRemoteConnectionSnapshot(Boolean(origin) && home.live && home.kind !== "this");
  const [recent, setRecent] = useState<RecentProjectSummary[] | null>(null);
  useEffect(() => {
    if (!origin || home.kind !== "this") return undefined;
    let cancelled = false;
    void window.ade?.project?.listRecent?.()
      .then((rows) => { if (!cancelled) setRecent(Array.isArray(rows) ? rows : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [home.kind, origin]);
  return useMemo(() => {
    if (!origin || !home.live) return null;
    const origins = [origin, ...addressKey.split(" ").filter(Boolean).map((address) => `https://${address.slice("repo:".length)}`)];
    if (home.kind === "this") {
      const here = (recent ?? []).filter((row) => origins.some((at) => resolveThisMachineBindingForOrigin([row], at)));
      const folder = here.find((row) => row.holdsCto) ?? here.find((row) => row.isMain) ?? here[0];
      return folder ? resolveThisMachineBindingForOrigin([folder], folder.gitOriginUrl) : null;
    }
    const targetId = home.target?.machineId ?? null;
    const connection = targetId ? snapshot?.connections.find((entry) => entry.target.id === targetId) ?? null : null;
    const identities = origins.map(normalizeGitRemoteIdentity);
    const project = pickCtoCheckout((connection?.projects ?? []).filter((entry) =>
      entry.exists !== false && identities.includes(normalizeGitRemoteIdentity(entry.gitOriginUrl))));
    if (!connection || !project) return null;
    return {
      kind: "remote",
      key: remoteProjectBindingKey(connection.target.id, project.projectId),
      targetId: connection.target.id,
      runtimeName: connection.target.name,
      transport: "paired",
      hostname: connection.target.hostname,
      projectId: project.projectId,
      rootPath: project.rootPath,
      displayName: project.displayName,
      gitOriginUrl: project.gitOriginUrl,
    };
  }, [addressKey, home.kind, home.live, home.target?.machineId, origin, recent, snapshot?.connections]);
}

/**
 * The pin a scout's screen is watched through: the home's machine, the
 * runtime that holds the screen (`screen.projectId`). A CTO's lane screen is
 * its project's, so the project pin above when it names that runtime. A
 * scout's own screen is in its home's bots scope (`botScreenPin`): this
 * computer's by its local root, another computer's by its saved connection.
 * Never the tab's machine.
 */
export function useBotScreenPin(
  home: BotHomeView,
  screen: BotComputerScreen | null,
  homeProjectPin: OpenProjectBinding | null,
): OpenProjectBinding | null {
  const ownScreen = screen?.ownerKind === "bot";
  const { snapshot } = useRemoteConnectionSnapshot(ownScreen && home.live && home.kind !== "this");
  return useMemo(() => {
    if (!screen || !home.live) return null;
    if (screen.ownerKind === "lane") {
      if (!homeProjectPin) return null;
      return homeProjectPin.kind === "local" || homeProjectPin.projectId === screen.projectId ? homeProjectPin : null;
    }
    if (screen.projectId !== BOTS_SCOPE_PROJECT_ID) return null;
    if (home.kind === "this") return botScreenPin({ kind: "this", name: home.label });
    const targetId = home.target?.machineId ?? null;
    const connection = targetId ? snapshot?.connections.find((entry) => entry.target.id === targetId) ?? null : null;
    if (!connection) return null;
    return botScreenPin({
      kind: "remote",
      targetId: connection.target.id,
      name: home.label,
      hostname: connection.target.hostname ?? null,
    });
  }, [home.kind, home.label, home.live, home.target?.machineId, homeProjectPin, screen, snapshot?.connections]);
}
