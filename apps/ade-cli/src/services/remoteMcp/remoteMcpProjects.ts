import os from "node:os";
import path from "node:path";
import { isInsideTempFolder } from "../../../../desktop/src/main/services/shared/pathCompare";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import { samePathOnPlatform } from "../../../../desktop/src/shared/pathContainment";
import { isLocalProjectId, parseAccountProjectSelector, recordMatchesAccountProject, resolveAccountProject } from "../projects/accountProjectSelector";
import { readProjectFolderStates, type ProjectFolderState } from "../projects/projectFolderPresence";
import type { RemoteMcpMachineRouter, RemoteMcpRosterMachine, RemoteMcpToolResult } from "./remoteMcpForward";

/** A project registered on this computer, as ADE MCP sees it. */
export type RemoteMcpProject = {
  projectId: string;
  rootPath: string;
  displayName: string;
  lastOpenedAt: number;
  /** The account project this folder is a copy of, when known. */
  accountProjectId?: string | null;
  gitOriginUrl?: string | null;
};

/** Where a call runs: a project's folder, or the home folder when this computer has no project. */
export type ResolvedProject = { cwd: string; project: RemoteMcpProject | null };

/**
 * Why a project can't be used here. `notHere`: this computer has no copy of
 * it at all (not a gone folder or an unplugged drive), so another computer
 * of the account may have one.
 */
export type ProjectRefusal = { error: string; notHere?: true };

/** The account's copies of the project a call named, as this computer last read the account's projects. */
export type AccountProjectCopies = {
  /** The project's name on the account. */
  name: string;
  /** The machines that hold a copy, each once. */
  machineKeys: string[];
  /**
   * What to send another computer as `project`: the account project id when
   * the call named the project by name (that computer's folder may be called
   * something else), else the call's own words.
   */
  projectForTarget: string;
  /** The account's id for the project, the same on every machine. */
  accountProjectId: string;
};

/** A folder's last name, whatever the separators of the machine that wrote it. */
function folderName(rootPath: string): string {
  return rootPath.split(/[\\/]+/).filter(Boolean).pop() ?? "";
}

/** A path for comparing across machines: forward slashes, no trailing slash, any case. */
function comparablePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * The projects a `project` argument names: by id, account id, name, folder
 * path or folder name. One matcher for every place an app names a project.
 */
export function projectsNamed<T extends Pick<RemoteMcpProject, "projectId" | "accountProjectId" | "displayName" | "rootPath">>(
  projects: readonly T[],
  requested: string,
): T[] {
  const lower = requested.toLowerCase();
  return projects.filter((project) => project.projectId === requested
    || project.accountProjectId === requested
    || project.displayName.toLowerCase() === lower
    || project.rootPath === requested
    || project.rootPath.split(/[\\/]/).pop()?.toLowerCase() === lower);
}

/**
 * Which machines of the account hold a copy of the project `requested`
 * names, from the account's project list as this computer last read it (no
 * network call). Null when the list can't tell: never read, no such
 * project, or a name two projects share.
 */
export function accountCopiesIn(catalog: Readonly<Record<string, AccountProjectView>> | null, requested: string): AccountProjectCopies | null {
  const wanted = requested.trim();
  if (!catalog || !wanted) return null;
  const live = Object.values(catalog).filter((project) => project.removedAt === null && !project.mergedInto);
  const found = (project: AccountProjectView, copies: AccountProjectView["copies"], byName: boolean): AccountProjectCopies | null => {
    const machineKeys = [...new Set(copies.map((copy) => copy.machineKey))];
    if (!machineKeys.length) return null;
    return {
      name: project.name,
      machineKeys,
      // A name may be a folder name only this computer knows; the account id
      // finds the copy anywhere. Ids and paths are the other machine's own.
      projectForTarget: byName ? project.id : wanted,
      accountProjectId: project.id,
    };
  };
  const selector = parseAccountProjectSelector(wanted);
  if (selector) {
    const resolved = resolveAccountProject(selector, catalog);
    return resolved.kind === "found" && resolved.project ? found(resolved.project, resolved.project.copies, false) : null;
  }
  const isPath = path.isAbsolute(wanted) || /^[A-Za-z]:[\\/]/.test(wanted);
  if (isLocalProjectId(wanted) || isPath) {
    // A machine's own registry id or folder: the copy it names, on the machine that holds it.
    const matches = (copy: AccountProjectView["copies"][number]) => (isPath
      ? comparablePath(copy.rootPath) === comparablePath(wanted)
      : copy.checkoutId === wanted);
    const owners = live.filter((project) => project.copies.some(matches));
    return owners.length === 1 ? found(owners[0]!, owners[0]!.copies.filter(matches), false) : null;
  }
  const lower = wanted.toLowerCase();
  const named = live.filter((project) => project.name.toLowerCase() === lower
    || project.copies.some((copy) => folderName(copy.rootPath).toLowerCase() === lower));
  return named.length === 1 ? found(named[0]!, named[0]!.copies, true) : null;
}

/** An every-project sweep reads the projects opened in this window, newest first, at most this many. */
const EVERY_PROJECT_WINDOW_MS = 30 * 24 * 60 * 60_000;
const EVERY_PROJECT_MAX = 6;

/** Which project an ADE MCP call means, and what to say when its folder is gone. */
export function createRemoteMcpProjects(deps: {
  machineName: () => string;
  listProjects: () => RemoteMcpProject[];
  /** The account's projects as this computer last read them, or null when signed out or never read. */
  accountProjects?: () => Readonly<Record<string, AccountProjectView>> | null;
  /** The account's computers, for which others hold a project. */
  machines?: Pick<RemoteMcpMachineRouter, "roster" | "thisMachine" | "unavailableReason">;
}) {
  /**
   * The registered projects with their folder's state, newest first. A
   * registry keeps projects whose folder was deleted (test projects in a temp
   * folder) or sits on a drive that is not plugged in; neither may win a name
   * or a default.
   */
  const projectsByState = async (projects: readonly RemoteMcpProject[]) => {
    const states = await readProjectFolderStates(projects);
    const stateOf = new Map<RemoteMcpProject, ProjectFolderState>(projects.map((project, index) => [project, states[index]!]));
    return { stateOf, ordered: byLastOpened([...projects]) };
  };
  /**
   * The projects a call may run in, newest first: those whose folder is
   * confirmed there, or, only when none is, those that could not be checked
   * in time (a hung network mount). Never a deleted folder or an unplugged drive.
   */
  const usableProjects = (ordered: readonly RemoteMcpProject[], stateOf: ReadonlyMap<RemoteMcpProject, ProjectFolderState>): RemoteMcpProject[] => {
    const present = ordered.filter((project) => stateOf.get(project) === "present");
    return present.length ? present : ordered.filter((project) => stateOf.get(project) === "unknown");
  };
  const byLastOpened = (projects: RemoteMcpProject[]): RemoteMcpProject[] =>
    projects.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);

  /** The projects an every-project sweep reads: opened in the last 30 days, at most six. */
  const recentProjects = async (): Promise<RemoteMcpProject[]> => {
    const { stateOf, ordered } = await projectsByState(deps.listProjects());
    const projects = usableProjects(ordered, stateOf);
    const cutoff = Date.now() - EVERY_PROJECT_WINDOW_MS;
    const recent = projects.filter((project) => project.lastOpenedAt >= cutoff);
    return (recent.length ? recent : projects.slice(0, 1)).slice(0, EVERY_PROJECT_MAX);
  };

  const describeCandidate = (project: RemoteMcpProject): string => `${project.displayName} (id ${project.projectId}, ${project.rootPath})`;
  const driveNotConnected = (project: RemoteMcpProject): string =>
    `${project.displayName}'s drive isn't connected on ${deps.machineName()} (${project.rootPath}). `
    + "Connect it, or pick another project.";
  const folderGone = (project: RemoteMcpProject): string =>
    `${project.displayName}'s folder is gone (${project.rootPath}). Clone it again with projects_clone, `
    + "or remove the stale entry with [\"projects\",\"prune\"].";
  /**
   * What a run says when its folder vanished between the pick and the start,
   * from a fresh look at the folder: a deleted folder on a drive that is
   * plugged in is gone, not disconnected.
   */
  const missingFolderMessage = async (project: RemoteMcpProject | null, cwd: string): Promise<string> => {
    if (!project) return `The folder ${cwd} isn't on ${deps.machineName()}.`;
    const [state] = await readProjectFolderStates([project], { fresh: true });
    if (state === "driveMissing") return driveNotConnected(project);
    if (state === "gone") return folderGone(project);
    return `${project.displayName}'s folder (${project.rootPath}) can't be read on ${deps.machineName()} right now. Try again shortly.`;
  };

  /**
   * The project a call runs in. Without `project`, the most recently opened
   * one whose folder is there, which changes when the person opens another:
   * every result names it, so a call never lands in a different repo
   * unnoticed. An id or path picks exactly; a name picks among the projects
   * whose folder is there, and two with the same name are refused with both.
   */
  const resolveProject = async (requested: unknown): Promise<ResolvedProject | ProjectRefusal> => {
    const all = deps.listProjects();
    const { stateOf, ordered } = await projectsByState(all);
    const found = (project: RemoteMcpProject): ResolvedProject => ({ cwd: project.rootPath, project });
    const refusal = (project: RemoteMcpProject) => ({
      error: stateOf.get(project) === "driveMissing" ? driveNotConnected(project) : folderGone(project),
    });
    const usable = usableProjects(ordered, stateOf);
    if (typeof requested !== "string" || !requested.trim()) {
      // A throwaway test project must not become where an app's call lands.
      const recent = usable.find((project) => !isInsideTempFolder(project.rootPath)) ?? usable[0];
      // No project at all: machine-wide commands (`projects list`, `doctor`) still work.
      return recent ? found(recent) : { cwd: os.homedir(), project: null };
    }
    const wanted = requested.trim();
    const lower = wanted.toLowerCase();
    // Asked for by id or path: run there unless it is known to be unreachable.
    const reachable = (project: RemoteMcpProject) => {
      const state = stateOf.get(project);
      return state === "present" || state === "unknown";
    };
    const exact = all.filter((project) =>
      project.projectId === wanted
      || (path.isAbsolute(wanted) && samePathOnPlatform(project.rootPath, wanted)));
    if (exact.length === 1) return reachable(exact[0]!) ? found(exact[0]!) : refusal(exact[0]!);
    const named = ordered.filter((project) =>
      project.displayName.toLowerCase() === lower || path.basename(project.rootPath).toLowerCase() === lower);
    const namedPresent = named.filter((project) => stateOf.get(project) === "present");
    const liveNamed = namedPresent.length ? namedPresent : named.filter((project) => stateOf.get(project) === "unknown");
    if (liveNamed.length === 1) return found(liveNamed[0]!);
    if (liveNamed.length > 1) {
      return {
        error: `More than one project is called "${wanted}": ${liveNamed.map(describeCandidate).join("; ")}. Pass its id or path as \`project\`.`,
      };
    }
    if (named.length > 0) return refusal(named.find((project) => stateOf.get(project) === "driveMissing") ?? named[0]!);
    // An account project id (`ap_…`) or a GitHub `owner/name` (L30).
    const selector = parseAccountProjectSelector(wanted);
    if (selector) {
      const resolvedAccount = resolveAccountProject(selector, deps.accountProjects?.() ?? {});
      if (resolvedAccount.kind === "removed") {
        return { error: `${resolvedAccount.name} was removed from the DAEX account. Add it again from DAEX to use it.` };
      }
      if (resolvedAccount.kind === "found") {
        const copies = usable.filter((project) => recordMatchesAccountProject(project, resolvedAccount));
        if (copies.length > 0) return found(copies[0]!);
        return {
          error: `${resolvedAccount.name} has no copy on ${deps.machineName()}. `
            + "Run on a machine that has one, or add one here with projects_clone.",
          notHere: true,
        };
      }
      if (selector.kind === "id") {
        return { error: `The DAEX account has no project ${wanted}, or ${deps.machineName()} has not read the account's projects yet.`, notHere: true };
      }
    }
    const known = usable.map((project) => project.displayName).join(", ") || "none";
    return { error: `No project "${wanted}" on this machine. Projects: ${known}. A new repository can be added with projects_clone.`, notHere: true };
  };

  const accountCopiesOf = (requested: string): AccountProjectCopies | null => accountCopiesIn(deps.accountProjects?.() ?? null, requested);

  /**
   * The account's copies of `requested`, and the other included machines that
   * hold one. Null when the account's list can't tell. Reads no network but
   * the roster (reused 15 s).
   */
  const holdersOf = async (requested: string): Promise<{ copies: AccountProjectCopies; machines: RemoteMcpRosterMachine[] } | null> => {
    const copies = accountCopiesOf(requested);
    if (!copies || !deps.machines) return null;
    const machines = (await deps.machines.roster())
      .filter((machine) => !machine.isThisMachine && machine.included && copies.machineKeys.includes(machine.machineKey));
    return { copies, machines };
  };

  /**
   * The other included machines of the account with a copy of `requested`,
   * as "name (key)", so a call that creates something runs here with no
   * `machine` when this is the only one. Null when the account's list can't tell.
   */
  const otherHoldersOf = async (requested: string): Promise<string[] | null> => {
    const holders = await holdersOf(requested);
    return holders ? holders.machines.map((machine) => `${machine.name} (${machine.machineKey})`) : null;
  };

  /** The machines online and serving now, as one sentence for a refusal. */
  const onlineMachinesSentence = async (): Promise<string> => {
    const online = deps.machines ? (await deps.machines.roster()).filter((machine) => machine.online === true && machine.serving && machine.included) : [];
    return online.length
      ? `Online now: ${online.map((machine) => `${machine.name} (${machine.machineKey})`).join(", ")}.`
      : "No machine is online and serving right now.";
  };

  /**
   * A call that names a `project` and no `machine`, when this computer has no
   * copy of that project: the account's project list says which computers
   * have one, and the call goes there. A read goes to the first that can take
   * it (online and serving first, then by name, then key); a write goes only
   * when exactly one has it, and is refused with their names when several do.
   * Null when this computer has the project or the list can't tell: the call
   * runs here as before. Costs no network call but the roster's directory
   * read (reused 15 s), and only for a project that is not here.
   */
  const routeToProjectHolder = async (args: {
    requested: string;
    name: string;
    writes: boolean;
    refuse: (reason: string) => RemoteMcpToolResult;
    /** Sends the call to `target`, with `project` as that machine should read it. */
    forward: (target: RemoteMcpRosterMachine, project: string) => Promise<RemoteMcpToolResult>;
  }): Promise<RemoteMcpToolResult | null> => {
    const here = await resolveProject(args.requested);
    if (!("error" in here) || !here.notHere) return null;
    const holders = await holdersOf(args.requested);
    if (!holders?.machines.length || !deps.machines) return null;
    const { copies } = holders;
    const router = deps.machines;
    const self = router.thisMachine();
    const usable = (machine: RemoteMcpRosterMachine) => router.unavailableReason(machine) === null;
    const ranked = [...holders.machines].sort((left, right) =>
      Number(usable(right)) - Number(usable(left))
      || Number(right.online === true) - Number(left.online === true)
      || left.name.localeCompare(right.name)
      || left.machineKey.localeCompare(right.machineKey));
    const named = (machines: readonly RemoteMcpRosterMachine[]) => machines.map((machine) => `${machine.name} (${machine.machineKey})`).join(", ");
    if (args.writes && ranked.length > 1) {
      return args.refuse(
        `${self.name} has no copy of ${copies.name}, and more than one machine has: ${named(ranked)}. `
          + `Pass one of them as \`machine\` for ${args.name}.`,
      );
    }
    const target = ranked[0]!;
    const reason = router.unavailableReason(target);
    if (reason) {
      return args.refuse(`${self.name} has no copy of ${copies.name}; ${named(ranked)} ${ranked.length === 1 ? "has" : "have"} one. ${reason} ${await onlineMachinesSentence()}`);
    }
    const result = await args.forward(target, copies.projectForTarget);
    const others = ranked.slice(1);
    const note = `[${self.name} has no copy of ${copies.name}, so ${target.name} answered${others.length ? `; also on ${others.map((machine) => machine.name).join(", ")}` : ""}]`;
    const content = result.content.map((item, index) => (index === 0 && item.type === "text" && typeof item.text === "string"
      ? { ...item, text: item.text.replace(/^(\[machine: [^\]\n]*\])/, (label) => `${label}\n${note}`) }
      : item));
    const projectRoute = { project: copies.name, from: self.name, to: target.name, ...(others.length ? { alsoOn: others.map((machine) => machine.name) } : {}) };
    return {
      ...result,
      content,
      ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, projectRoute } } : {}),
    };
  };

  /** The projects to pick from, last opened first. */
  const projectChoices = async (): Promise<RemoteMcpProject[]> => {
    const { stateOf, ordered } = await projectsByState(deps.listProjects());
    return usableProjects(ordered, stateOf).slice(0, 8);
  };

  return { resolveProject, recentProjects, missingFolderMessage, projectChoices, otherHoldersOf, onlineMachinesSentence, routeToProjectHolder };
}
