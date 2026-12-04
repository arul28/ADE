import type { AdeRuntime } from "../../../../../ade-cli/src/bootstrap";
import { WORK_PATH_ID } from "../../../shared/workPathEngine";
import { WORK_PATH_APPROVAL_NOT_APPLICABLE_ACTION, type WorkPathAction, type WorkPathActor, type WorkPathRequest, type WorkPathSource } from "../../../shared/workPaths";
import { workPathServiceFor } from "./workPathService";

/** Only the host's authenticated dispatch can stamp this field. */
export const WORK_PATH_CALLER = Symbol("workPathCaller");
export type WorkPathCaller = { kind: "person" } | { kind: "agent"; sessionId?: string; parentSessionId?: string };
type ActionName = typeof WORK_PATH_APPROVAL_NOT_APPLICABLE_ACTION | "definitions" | "runs" | "start" | WorkPathAction["type"];

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function required(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required.`);
  return value;
}

function optional(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${name} must be a string.`);
  return value;
}

function identifier(value: unknown, name: string): string {
  const id = required(value, name);
  if (!WORK_PATH_ID.test(id)) throw new Error(`Invalid ${name}.`);
  return id;
}

function parseAction(type: WorkPathAction["type"], input: Record<string, unknown>): WorkPathAction {
  if (type === "cancel") return { type };
  if (type === "setDocument") {
    if (input.name !== "scope" && input.name !== "design") throw new Error("Choose a scope or design document.");
    if (typeof input.text !== "string" || Buffer.byteLength(input.text) > 1_048_576) {
      throw new Error("A Path document must be text of at most 1 MiB.");
    }
    return { type, name: input.name, text: input.text };
  }
  const stepId = identifier(input.stepId, "step id");
  if (type === "recheck" && input.checkId === undefined) return { type, stepId };
  const checkId = identifier(input.checkId, "check id");
  switch (type) {
    case "report": {
      const { outcome } = input;
      if (outcome !== "passed" && outcome !== "failed") throw new Error("Choose passed or failed.");
      const evidence = input.evidence === undefined ? undefined : (() => {
        if (!Array.isArray(input.evidence)) throw new Error("Evidence must be a list of proof ids or links.");
        return input.evidence.map((item) => required(item, "evidence"));
      })();
      return { type, stepId, checkId, outcome, note: optional(input.note, "note"), evidence };
    }
    case "approve":
    case "reject":
      return { type, stepId, checkId, note: optional(input.note, "note") };
    case "waive":
    case "notApplicable":
      return { type, stepId, checkId, reason: required(input.reason, "reason") };
    case "recheck":
      return { type, stepId, checkId };
  }
}

export function parseWorkPathRequest(action: ActionName, raw: unknown): WorkPathRequest {
  const input = record(raw ?? {}, "Path request");
  const chatSessionId = optional(input.chatSessionId, "chat session id");
  switch (action) {
    case "definitions": return { action, chatSessionId };
    case "runs":
      if (input.scope !== undefined && input.scope !== "bindable") throw new Error("Unknown Path run scope.");
      return { action, chatSessionId, runId: optional(input.runId, "run id"), scope: input.scope };
    case "start": {
      const digest = required(input.digest, "Path digest");
      const sources: WorkPathSource[] = ["project", "user", "bundled", "marketplace"];
      const source = sources.find((source) => source === input.source);
      if (!source) throw new Error("Choose the reviewed Path source.");
      return {
        action, chatSessionId: required(chatSessionId, "chat session id"), pathId: identifier(input.pathId, "Path id"), digest, source,
        ...(input.bindings === undefined ? {} : {
          bindings: Object.fromEntries(Object.entries(record(input.bindings, "Path bindings")).map(([pathId, runId]) =>
            [identifier(pathId, "Path id"), identifier(runId, "run id")])),
        }),
      };
    }
    default:
      return {
        action: "act", chatSessionId, runId: identifier(input.runId, "run id"),
        act: parseAction(action === WORK_PATH_APPROVAL_NOT_APPLICABLE_ACTION ? "notApplicable" : action, input),
      };
  }
}

export function buildWorkPathActionDomain(runtime: AdeRuntime) {
  const service = workPathServiceFor(runtime);
  if (!service) return null;
  const call = (name: ActionName) => (input?: unknown) => {
    const request = parseWorkPathRequest(name, input);
    const caller = (input as { [WORK_PATH_CALLER]?: WorkPathCaller } | undefined)?.[WORK_PATH_CALLER];
    const actor: WorkPathActor = caller?.kind === "person" ? { kind: "person" } : { kind: "agent", sessionId: caller?.sessionId };
    if (actor.kind === "agent" && (request.action === "act" || request.action === "start") && !actor.sessionId) {
      throw new Error("Path changes from an agent need its authenticated DAEX chat or tracked CLI session.");
    }
    return service.request(request, actor, caller?.kind === "agent" ? caller.parentSessionId : undefined);
  };
  return {
    definitions: call("definitions"),
    runs: call("runs"),
    start: call("start"),
    report: call("report"),
    notApplicable: call("notApplicable"),
    setDocument: call("setDocument"),
    cancel: call("cancel"),
    recheck: call("recheck"),
    // These separately named actions are gated by ADE_ACTION_USER_ONLY.
    approve: call("approve"),
    reject: call("reject"),
    waive: call("waive"),
    [WORK_PATH_APPROVAL_NOT_APPLICABLE_ACTION]: call(WORK_PATH_APPROVAL_NOT_APPLICABLE_ACTION),
  };
}
