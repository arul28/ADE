/**
 * What an ADE Cloud computer's brain tells ADE Cloud about itself at its idle
 * step (`ade serve`, wired in `runServe`): its lanes' work for the dashboard
 * (unpushed work, the pull request's state), its disk use, the files git
 * ignores that a delete would lose (the idle cleanup's warning lists them),
 * an update when it is idle and behind its channel, that it booted, and hours
 * near full CPU with no chat turn running.
 */

import type { CloudBrainAccess } from "../../../../desktop/src/main/services/adeCloud/cloudBrainAccess";
import type { CloudDiskUsageReport, CloudIgnoredFiles, CloudSustainedCpuReport } from "../../../../desktop/src/shared/adeCloud";
import { readCloudIgnoredFiles } from "./cloudIgnoredFiles";
import type { ProjectScopeRegistry } from "../projects/projectScope";
import type { ProjectRegistry } from "../projects/projectRegistry";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { isAdeCloudMac } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";

/**
 * After a failed update check or start, the idle step waits this long before
 * it asks again: the same wait the server's own automatic retry keeps
 * (`AUTO_RETRY_AFTER_MS` in the account directory).
 */
const UPDATE_RETRY_AFTER_MS = 60 * 60_000;

export function createCloudComputerReports(deps: {
  /** This computer's ADE Cloud id (`ADE_CLOUD_INSTANCE_ID`), read once; empty when unknown. */
  instanceId: string;
  projectRegistry: Pick<ProjectRegistry, "list">;
  /** Read at call time: the registry is made after these reports are. */
  scopeRegistry: () => Pick<ProjectScopeRegistry, "getIfBooted">;
  getCloudBrainAccess: () => Promise<CloudBrainAccess>;
  version: string;
  logger?: { warn(event: string, data?: unknown): void };
}) {
  const { instanceId, projectRegistry, getCloudBrainAccess } = deps;
  let updateRetryAt = 0;
  // Only projects already open: the idle step never boots one to look.
  // `failed` counts projects whose lookup threw: what they hold wasn't read.
  const openRuntimes = async () => {
    const scopeRegistry = deps.scopeRegistry();
    let failed = 0;
    const runtimes = (await Promise.all(projectRegistry.list().map(async (record) =>
      (await scopeRegistry.getIfBooted(record.projectId)?.catch((error: unknown) => {
        failed += 1;
        deps.logger?.warn("cloud.project_lookup_failed", { projectId: record.projectId, error: error instanceof Error ? error.message : String(error) });
        return null;
      }))?.runtime ?? null)))
      .filter((runtime): runtime is NonNullable<typeof runtime> => Boolean(runtime));
    return { runtimes, failed };
  };
  const bootedRuntimes = async () => (await openRuntimes()).runtimes;
  return {
    /**
     * "Work not on GitHub yet": an uncommitted file, or a commit no remote has
     * (`readUnsavedWork`), not commits past the lane's base. A pushed branch
     * is saved, a squash-merged one whose PR head is the branch is saved, and
     * the main checkout's own commits count. A lane git can't read counts as
     * unsaved, so a broken read never reads "all on GitHub". Local refs only,
     * no fetch: a branch deleted on GitHub unmerged reads as saved until the
     * next fetch prunes it. A delete fetches with prune before it reads
     * (`cloudPushWork.ts`), so no work is lost.
     */
    readWork: async () => {
      const runtimes = await bootedRuntimes();
      if (!runtimes.length) return null;
      let unpushed = false;
      let prState: "draft" | "open" | "merged" | "closed" | null = null;
      for (const runtime of runtimes) {
        for (const lane of await runtime.laneService.list({ includeArchived: true, includeStatus: false })) {
          if (lane.laneType !== "primary") prState ??= runtime.prService?.getForLane(lane.id)?.state ?? null;
          if (unpushed) continue;
          try {
            const work = await runtime.laneService.readUnsavedWork(lane.id);
            if (work.dirty) unpushed = true;
            else if (work.unpushedCommits > 0) unpushed = !(await runtime.laneService.getAutoArchiveFacts(lane.id)).mergedPrHasHead;
          } catch (error) {
            unpushed = true;
            deps.logger?.warn("cloud.lane_work_unreadable", { laneId: lane.id, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }
      return { checkedAt: Date.now(), unpushed, prState };
    },
    /**
     * Every lane's files git ignores, archived lanes included (their worktrees
     * go with the computer too), summed up. Marked incomplete when a lane or a
     * project couldn't be read; null with no lane.
     */
    readIgnored: async (): Promise<CloudIgnoredFiles | null> => {
      const lanes = [];
      const { runtimes, failed } = await openRuntimes();
      for (const runtime of runtimes) {
        for (const lane of await runtime.laneService.list({ includeArchived: true, includeStatus: false })) {
          if (lane.worktreePath) lanes.push({ laneName: lane.name, worktreePath: lane.worktreePath });
        }
      }
      return lanes.length ? await readCloudIgnoredFiles(lanes, { logger: deps.logger, incomplete: failed > 0 }) : null;
    },
    send: async (report: CloudDiskUsageReport) => {
      const client = await (await getCloudBrainAccess()).client();
      if (!client?.reportDiskUsage) throw new Error(`no ${BRAND.CLOUD_NAME} access`);
      await client.reportDiskUsage(instanceId, report);
    },
    // Idle and behind its channel's checked image: update now (it restarts), not sleep.
    updateIfBehind: async (stillIdle: () => boolean) => {
      // A Mac's DAEX comes to its channel's newest build at each start (infra/ade-cloud-mac/drive/update.sh); it has no template update.
      if (isAdeCloudMac() || Date.now() < updateRetryAt) return false;
      const client = instanceId ? await (await getCloudBrainAccess()).client() : null;
      if (!client) return false;
      try {
        const check = await client.checkForUpdate(instanceId);
        // An update restarts the computer, and work may have started during that read.
        if (!check.behind || !stillIdle()) return false;
        await client.updateInstance(instanceId, { reason: "idle", computerIdle: true });
        return true;
      } catch (error) {
        updateRetryAt = Date.now() + UPDATE_RETRY_AFTER_MS;
        throw error;
      }
    },
    // Hours near full CPU with no chat turn or agent working (`cloudSustainedCpu.ts`): a line in the owner's daily report.
    reportSustainedCpu: async (report: CloudSustainedCpuReport) => {
      if (!instanceId) return;
      const client = await (await getCloudBrainAccess()).client();
      if (!client?.reportSustainedCpu) throw new Error(`no ${BRAND.CLOUD_NAME} access`);
      await client.reportSustainedCpu(instanceId, report);
    },
    // A DAEX Cloud Mac's busy brain, every few minutes: NoMac's idle stop counts commands, which the server runs (`touchMac`).
    reportBusy: async () => {
      if (!instanceId) return;
      const client = await (await getCloudBrainAccess()).client();
      if (!client?.reportComputerUse) throw new Error(`no ${BRAND.CLOUD_NAME} access`);
      await client.reportComputerUse(instanceId);
    },
    reportBooted: async () => {
      if (!instanceId) return { sleepWhenIdle: false };
      const client = await (await getCloudBrainAccess()).client();
      if (!client) throw new Error(`no ${BRAND.CLOUD_NAME} access`);
      return await client.reportBooted(instanceId, deps.version);
    },
  };
}
