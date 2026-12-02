import { randomUUID } from "node:crypto";
import type { AdeDb } from "../state/kvDb";
import type { ListOperationsArgs, OperationRecord } from "../../../shared/types";
import { isRecord, nowIso, safeJsonParse } from "../shared/utils";

type OperationStatus = "running" | "succeeded" | "failed" | "canceled";

type OperationMetadata = Record<string, unknown>;
type HeadChangeOperationRecord = OperationRecord & { preHeadSha: string; postHeadSha: string };

const OPERATION_COLUMNS = `
  o.id as id,
  o.lane_id as laneId,
  l.name as laneName,
  l.lane_type as laneType,
  o.kind as kind,
  o.started_at as startedAt,
  o.ended_at as endedAt,
  o.status as status,
  o.pre_head_sha as preHeadSha,
  o.post_head_sha as postHeadSha,
  o.metadata_json as metadataJson
`;

function safeParseMetadata(raw: string | null | undefined): OperationMetadata {
  const parsed = safeJsonParse(raw, null);
  return isRecord(parsed) ? parsed : {};
}

function toJson(value: OperationMetadata): string {
  return JSON.stringify(value);
}

export function createOperationService({
  db,
  projectId
}: {
  db: AdeDb;
  projectId: string;
}) {
  const start = (args: {
    laneId?: string | null;
    kind: string;
    preHeadSha?: string | null;
    metadata?: OperationMetadata;
  }): { operationId: string; startedAt: string } => {
    const operationId = randomUUID();
    const startedAt = nowIso();
    const metadata = args.metadata ?? {};

    db.run(
      `
        insert into operations(
          id,
          project_id,
          lane_id,
          kind,
          started_at,
          ended_at,
          status,
          pre_head_sha,
          post_head_sha,
          metadata_json
        ) values(?, ?, ?, ?, ?, null, 'running', ?, null, ?)
      `,
      [operationId, projectId, args.laneId ?? null, args.kind, startedAt, args.preHeadSha ?? null, toJson(metadata)]
    );

    return { operationId, startedAt };
  };

  const finish = (args: {
    operationId: string;
    status: Exclude<OperationStatus, "running">;
    postHeadSha?: string | null;
    metadataPatch?: OperationMetadata;
  }): void => {
    const endedAt = nowIso();

    const existing = db.get<{ metadata_json: string | null }>(
      "select metadata_json from operations where id = ? and project_id = ? limit 1",
      [args.operationId, projectId]
    );

    const mergedMetadata = {
      ...safeParseMetadata(existing?.metadata_json),
      ...(args.metadataPatch ?? {})
    };

    db.run(
      `
        update operations
        set ended_at = ?,
            status = ?,
            post_head_sha = ?,
            metadata_json = ?
        where id = ? and project_id = ?
      `,
      [endedAt, args.status, args.postHeadSha ?? null, toJson(mergedMetadata), args.operationId, projectId]
    );
  };

  return {
    start,
    finish,

    pruneOld(opts?: { maxAgeDays?: number; maxRows?: number }): { deleted: number } {
      // Clamp to finite, non-negative integers so a bad caller can't produce a
      // future cutoff or an ineffective row cap.
      const rawMaxAgeDays = opts?.maxAgeDays;
      const rawMaxRows = opts?.maxRows;
      const maxAgeDays = typeof rawMaxAgeDays === "number" && Number.isFinite(rawMaxAgeDays)
        ? Math.max(0, Math.floor(rawMaxAgeDays))
        : 60;
      const maxRows = typeof rawMaxRows === "number" && Number.isFinite(rawMaxRows)
        ? Math.max(0, Math.floor(rawMaxRows))
        : 5000;
      const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString();

      const countMatching = (sql: string, params: Array<string | number>): number => {
        const row = db.get<{ n: number }>(sql, params);
        const value = row?.n;
        return typeof value === "number" ? value : 0;
      };

      // Age cap: drop finished (non-running) ops older than the cutoff for this project.
      const ageWhere = "where project_id = ? and status != 'running' and started_at < ?";
      const ageParams: Array<string | number> = [projectId, cutoff];
      const ageDeleted = countMatching(`select count(*) as n from operations ${ageWhere}`, ageParams);
      db.run(`delete from operations ${ageWhere}`, ageParams);

      // Count cap: keep only the newest maxRows FINISHED operations per project.
      // The inner subquery is scoped to finished rows too, so newer in-flight
      // ('running') ops can't occupy protected slots and shrink the retained
      // finished history below maxRows. Running rows are never evicted.
      const countWhere = `
          where project_id = ?
            and status != 'running'
            and id not in (
              select id from operations
              where project_id = ?
                and status != 'running'
              order by started_at desc
              limit ?
            )
        `;
      const countParams: Array<string | number> = [projectId, projectId, maxRows];
      const countDeleted = countMatching(`select count(*) as n from operations ${countWhere}`, countParams);
      db.run(`delete from operations ${countWhere}`, countParams);

      return { deleted: ageDeleted + countDeleted };
    },

    get(args: { operationId?: string; id?: string } | string): OperationRecord | null {
      const operationId =
        typeof args === "string" ? args : (args.operationId ?? args.id ?? "");
      if (!operationId.trim()) return null;
      const row = db.get<OperationRecord>(
        `
          select ${OPERATION_COLUMNS}
          from operations o
          left join lanes l on l.id = o.lane_id
          where o.project_id = ? and o.id = ?
          limit 1
        `,
        [projectId, operationId.trim()]
      );
      return row ?? null;
    },

    recordCompleted(args: {
      laneId?: string | null;
      kind: string;
      preHeadSha?: string | null;
      postHeadSha?: string | null;
      status?: Exclude<OperationStatus, "running">;
      metadata?: OperationMetadata;
    }): { operationId: string } {
      const started = start({
        laneId: args.laneId,
        kind: args.kind,
        preHeadSha: args.preHeadSha,
        metadata: args.metadata
      });
      finish({
        operationId: started.operationId,
        status: args.status ?? "succeeded",
        postHeadSha: args.postHeadSha,
        metadataPatch: args.metadata
      });
      return { operationId: started.operationId };
    },

    listHeadChanges(args: { laneId: string; limit?: number }): HeadChangeOperationRecord[] {
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(1000, Math.floor(args.limit))) : 100;
      return db.all<HeadChangeOperationRecord>(
        `
          select ${OPERATION_COLUMNS}
          from operations o
          left join lanes l on l.id = o.lane_id
          where o.project_id = ?
            and o.lane_id = ?
            and o.status = 'succeeded'
            and substr(o.kind, 1, 4) in ('git_', 'git.')
            and o.pre_head_sha is not null
            and o.pre_head_sha != ''
            and o.post_head_sha is not null
            and o.post_head_sha != ''
            and o.pre_head_sha != o.post_head_sha
          order by o.started_at desc
          limit ?
        `,
        [projectId, args.laneId, limit]
      );
    },

    list(args: ListOperationsArgs = {}): OperationRecord[] {
      const where = ["o.project_id = ?"];
      const params: Array<string | number> = [projectId];

      if (args.laneId) {
        where.push("o.lane_id = ?");
        params.push(args.laneId);
      }

      if (args.kind) {
        where.push("o.kind = ?");
        params.push(args.kind);
      }

      if (args.status) {
        where.push("o.status = ?");
        params.push(args.status);
      }

      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(1000, Math.floor(args.limit))) : 300;
      params.push(limit);

      const rows = db.all<OperationRecord>(
        `
          select ${OPERATION_COLUMNS}
          from operations o
          left join lanes l on l.id = o.lane_id
          where ${where.join(" and ")}
          order by o.started_at desc
          limit ?
        `,
        params
      );

      return rows;
    }
  };
}
