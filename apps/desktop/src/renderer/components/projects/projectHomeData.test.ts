import { describe, expect, it } from "vitest";
import type { LaneSummary, OpenProjectBinding } from "../../../shared/types";
import { mergeProjectHomeIssues, type ProjectHomeReport } from "./projectHomeData";

function report(machine: string, status: string, updatedAt: string): ProjectHomeReport {
  const pin = { key: machine } as OpenProjectBinding;
  const lane = {
    id: "lane-1",
    name: `Work on ${machine}`,
    linearIssue: {
      id: "issue-1",
      identifier: "DEMO-12",
      title: "Correct the export flow",
      teamKey: "DEMO",
      stateName: status,
      stateType: "started",
      assigneeName: "Ada",
      dueDate: "2026-12-04",
      updatedAt,
    },
  } as LaneSummary;
  return { pin, lanes: [lane], prs: [], chats: [], asOf: Date.parse(updatedAt) };
}

describe("the project issue report", () => {
  it("keeps one issue and both owning copies with the latest status and its date-only deadline", () => {
    const reports = [report("desk", "In Review", "2026-12-03T12:00:00Z"), report("laptop", "In Progress", "2026-12-02T12:00:00Z")];
    const rows = mergeProjectHomeIssues(reports, (pin) => pin.key);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: "DEMO-12", status: "In Review", due: "2026-12-04" });
    expect(rows[0].lanes.map(({ machineId }) => machineId)).toEqual(["desk", "laptop"]);
  });
});
