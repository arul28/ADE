import type { AgentChatSessionSummary, LaneSummary, OpenProjectBinding, PrSummary } from "../../../shared/types";

export type ProjectHomeReport = {
  pin: OpenProjectBinding;
  lanes: LaneSummary[] | null;
  chats: AgentChatSessionSummary[] | null;
  prs: PrSummary[] | null;
  asOf: number;
};

type SourceIssue = {
  key: string;
  label: string;
  title: string;
  url: string | null;
  tracker: string;
  status: string;
  completed: boolean;
  assignee: string | null;
  due?: string | null;
  workspace: string;
  updatedAt: string;
};

type IssueLane = { lane: LaneSummary; pin: OpenProjectBinding; machineId: string; key: string };
export type ProjectHomeIssue = SourceIssue & { lanes: IssueLane[]; prs: PrSummary[] };

function laneIssues(lane: LaneSummary): SourceIssue[] {
  const linear = [...(lane.linearIssue ? [lane.linearIssue] : []), ...(lane.linearIssueLinks ?? []).map(({ issue }) => issue)];
  return [
    ...linear.map((issue) => ({
      key: `linear:${issue.id}`, label: issue.identifier, title: issue.title, url: issue.url, tracker: "Linear", status: issue.stateName,
      completed: issue.stateType === "completed" || issue.stateType === "canceled", assignee: issue.assigneeName,
      due: typeof issue.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(issue.dueDate) ? issue.dueDate : issue.dueDate === null ? null : undefined,
      workspace: `Linear · ${issue.teamName ?? issue.teamKey}${issue.projectName ? ` / ${issue.projectName}` : ""}`,
      updatedAt: issue.updatedAt,
    })),
    ...(lane.githubIssueLinks ?? []).map(({ issue }) => ({
      key: `github:${issue.owner.toLowerCase()}/${issue.repo.toLowerCase()}#${issue.number}`, label: `#${issue.number}`, title: issue.title,
      url: issue.url, tracker: "GitHub", status: issue.state === "open" ? "Open" : "Closed", completed: issue.state === "closed",
      assignee: issue.assignees.join(", ") || null, workspace: `GitHub · ${issue.owner}/${issue.repo}`, updatedAt: issue.updatedAt,
    })),
    ...(lane.jiraIssueLinks ?? []).map(({ issue }) => ({
      key: `jira:${issue.siteUrl}:${issue.id}`, label: issue.key, title: issue.title, url: issue.url, tracker: "Jira", status: issue.statusName,
      completed: issue.statusCategory === "done", assignee: issue.assigneeName,
      workspace: `Jira · ${issue.siteUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")} / ${issue.projectKey}`, updatedAt: issue.updatedAt,
    })),
  ];
}

export function mergeProjectHomeIssues(reports: readonly ProjectHomeReport[], machineFor: (pin: OpenProjectBinding) => string): ProjectHomeIssue[] {
  const rows = new Map<string, { issue: SourceIssue; lanes: Map<string, IssueLane>; prs: Map<string, PrSummary> }>();
  for (const { pin, lanes, prs } of reports) {
    const machineId = machineFor(pin);
    const byLane = new Map<string, PrSummary[]>();
    for (const pr of prs ?? []) {
      const matched = byLane.get(pr.laneId);
      if (matched) matched.push(pr);
      else byLane.set(pr.laneId, [pr]);
    }
    for (const lane of lanes ?? []) {
      const key = `${pin.key}:${lane.id}`;
      for (const issue of laneIssues(lane)) {
        const found = rows.get(issue.key) ?? { issue, lanes: new Map(), prs: new Map() };
        if (issue.updatedAt > found.issue.updatedAt) found.issue = issue;
        found.lanes.set(key, { lane, pin, machineId, key });
        for (const pr of byLane.get(lane.id) ?? []) {
          const previous = found.prs.get(pr.githubUrl);
          if (!previous || pr.updatedAt > previous.updatedAt) found.prs.set(pr.githubUrl, pr);
        }
        rows.set(issue.key, found);
      }
    }
  }
  return [...rows.values()].map(({ issue, lanes, prs }) => ({ ...issue, lanes: [...lanes.values()], prs: [...prs.values()] }))
    .sort((left, right) => Number(left.completed) - Number(right.completed) ||
      (left.due ?? "9999").localeCompare(right.due ?? "9999") || left.label.localeCompare(right.label));
}
