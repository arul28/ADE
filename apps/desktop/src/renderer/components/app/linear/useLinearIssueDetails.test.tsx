/* @vitest-environment jsdom */

import React, { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinearIssueDisplayFields, NormalizedLinearIssue, OpenProjectBinding } from "../../../../shared/types";
import { INTENT_DWELL_MS, useIntentTarget } from "../../../hooks/useIntentTarget";
import { LinearBrowserIssueRow, type LinearRowLayout } from "../LinearIssueBrowserRows";
import type { LinearListIssueRow } from "./linearListModel";
import { useLinearIssueDetails } from "./useLinearIssueDetails";
import { getBrowserCacheEntry } from "./linearIssueBrowserData";

// Resting on a Linear row reads its detail into the cache the selection reads,
// through the reader machine: a sweep reads nothing, a 250 ms rest reads once,
// and the click joins that read (or finds it cached) instead of sending its
// own. The rows, the hook and the details cache are real; only the
// `window.ade` bridge is faked. The harness wires them the way
// LinearIssueBrowser does: `onIntent` from `useIntentTarget`, and a selection
// that reads the detail.

function issue(id: string, title: string): NormalizedLinearIssue {
  return {
    id,
    identifier: id.toUpperCase(),
    title,
    description: "",
    url: `https://linear.app/ade/issue/${id}`,
    stateType: "unstarted",
    stateName: "Todo",
    priority: 0,
    priorityLabel: "none",
    labels: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    raw: {},
  } as unknown as NormalizedLinearIssue;
}

const ISSUES = [issue("lin-1", "First"), issue("lin-2", "Second"), issue("lin-3", "Third")];
const LAYOUT: LinearRowLayout = {
  fields: {} as LinearIssueDisplayFields,
  identifierChars: 5,
  showCheckbox: false,
  compactLabels: false,
  projectLook: () => null,
};
const noop = () => undefined;

function Harness({ cacheKey, pin }: { cacheKey: string; pin: OpenProjectBinding }) {
  const [selected, setSelected] = useState<string | null>(null);
  const details = useLinearIssueDetails({
    cacheKey,
    pin,
    catalog: { projects: [], users: [], states: [], labels: [] },
    patchIssue: () => null,
    listedIssues: ISSUES,
    onOpened: noop,
    onEdited: noop,
  });
  const setRowIntent = useIntentTarget(details.prefetchIssueDetail);
  const { fetchIssueDetail } = details;
  useEffect(() => {
    if (selected) void fetchIssueDetail(selected).catch(noop);
  }, [fetchIssueDetail, selected]);
  return (
    <>
      {ISSUES.map((entry) => {
        const row: LinearListIssueRow = {
          kind: "issue", key: entry.id, issue: entry, groupPath: "", depth: 0,
          guides: [], last: true, childCount: 0, childrenCollapsed: false, parentHint: null,
        };
        return (
          <LinearBrowserIssueRow
            key={entry.id}
            row={row}
            layout={LAYOUT}
            active={selected === entry.id}
            checked={false}
            anyChecked={false}
            adeStatus={null}
            onToggleCheck={noop}
            onToggleChildren={noop}
            onSelect={setSelected}
            onIntent={setRowIntent}
          />
        );
      })}
      <button type="button" onClick={details.refreshDetails}>refresh</button>
      <button type="button" onClick={() => void details.editIssue(ISSUES[0]!, { title: "Edited" }).catch(noop)}>edit</button>
      <output data-testid="detail">{selected ? details.detailIssues.get(selected)?.title ?? "" : ""}</output>
    </>
  );
}

type Deferred = { promise: Promise<NormalizedLinearIssue | null>; resolve: (value: NormalizedLinearIssue) => void; reject: (error: Error) => void };
let replies: Deferred[];
let getLinearIssue: ReturnType<typeof vi.fn>;
let pin: OpenProjectBinding;

function readsOf(id: string): unknown[][] {
  return getLinearIssue.mock.calls.filter(([args]) => (args as { issueId: string }).issueId === id);
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-linear-issue-row="${id}"]`)!;
function rest(id: string, ms: number) {
  fireEvent.pointerEnter(row(id));
  act(() => { vi.advanceTimersByTime(ms); });
}

beforeEach(() => {
  pin = { kind: "local", key: `local:reader-${Math.random()}`, rootPath: "/repo", displayName: "repo" };
  replies = [];
  getLinearIssue = vi.fn(() => {
    let resolve!: Deferred["resolve"];
    let reject!: Deferred["reject"];
    const promise = new Promise<NormalizedLinearIssue | null>((res, rej) => { resolve = res; reject = rej; });
    replies.push({ promise, resolve, reject });
    return promise;
  });
  (window as any).ade = { cto: { getLinearIssue } };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  delete (window as any).ade;
});

describe("Linear row hover prefetch", () => {
  it("reads nothing for a sweep or a short rest, once for a long rest, and the click joins that read", async () => {
    render(<Harness cacheKey={`cache-${Math.random()}`} pin={pin} />);

    for (const id of ["lin-1", "lin-2"]) {
      rest(id, 40);
      fireEvent.pointerLeave(row(id));
    }
    rest("lin-3", INTENT_DWELL_MS - 1);
    fireEvent.pointerLeave(row("lin-3"));
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(getLinearIssue).not.toHaveBeenCalled();

    rest("lin-3", INTENT_DWELL_MS);
    expect(readsOf("lin-3")).toEqual([[{ issueId: "lin-3" }, pin]]);

    // Clicked while the read is in flight: the selection shares it.
    fireEvent.click(row("lin-3"));
    await act(async () => { replies[0]!.resolve(issue("lin-3", "Third (full)")); });
    expect(screen.getByTestId("detail").textContent).toBe("Third (full)");
    expect(readsOf("lin-3")).toHaveLength(1);

    // Held fresh now: resting again reads nothing.
    fireEvent.pointerLeave(row("lin-3"));
    rest("lin-3", INTENT_DWELL_MS * 2);
    expect(readsOf("lin-3")).toHaveLength(1);
  });

  it("a finished prefetch serves the click, and a failed one is not retried by resting", async () => {
    render(<Harness cacheKey={`cache-${Math.random()}`} pin={pin} />);

    rest("lin-2", INTENT_DWELL_MS);
    await act(async () => { replies[0]!.resolve(issue("lin-2", "Second (full)")); });
    fireEvent.pointerLeave(row("lin-2"));
    fireEvent.click(row("lin-2"));
    await act(async () => {});
    expect(screen.getByTestId("detail").textContent).toBe("Second (full)");
    expect(readsOf("lin-2")).toHaveLength(1);

    rest("lin-1", INTENT_DWELL_MS);
    await act(async () => { replies[1]!.reject(new Error("rate limited")); });
    fireEvent.pointerLeave(row("lin-1"));
    rest("lin-1", INTENT_DWELL_MS * 2);
    expect(readsOf("lin-1")).toHaveLength(1);
    // The click still reads it.
    fireEvent.click(row("lin-1"));
    await act(async () => {});
    expect(readsOf("lin-1")).toHaveLength(2);
  });

  it("a read in flight when an edit starts never writes its older copy over the edit", async () => {
    const cacheKey = `cache-${Math.random()}`;
    let landEdit!: (value: NormalizedLinearIssue) => void;
    (window as any).ade.cto.updateLinearIssue = vi.fn(() => new Promise((resolve) => { landEdit = resolve; }));
    render(<Harness cacheKey={cacheKey} pin={pin} />);

    rest("lin-1", INTENT_DWELL_MS);
    expect(readsOf("lin-1")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "edit" }));
    await act(async () => { landEdit(issue("lin-1", "Edited")); });
    await act(async () => { replies[0]!.resolve(issue("lin-1", "Before the edit")); });

    expect(getBrowserCacheEntry(cacheKey).details.get("lin-1")?.issue.title).toBe("Edited");
  });

  it("a read from before Refresh is not reused, cached or shown after it", async () => {
    const cacheKey = `cache-${Math.random()}`;
    render(<Harness cacheKey={cacheKey} pin={pin} />);

    rest("lin-2", INTENT_DWELL_MS);
    fireEvent.click(screen.getByRole("button", { name: "refresh" }));
    // The selection after Refresh sends its own read instead of joining the old one.
    fireEvent.click(row("lin-2"));
    await act(async () => {});
    expect(readsOf("lin-2")).toHaveLength(2);

    await act(async () => { replies[0]!.resolve(issue("lin-2", "Before refresh")); });
    expect(getBrowserCacheEntry(cacheKey).details.has("lin-2")).toBe(false);
    expect(screen.getByTestId("detail").textContent).toBe("");

    await act(async () => { replies[1]!.resolve(issue("lin-2", "After refresh")); });
    expect(getBrowserCacheEntry(cacheKey).details.get("lin-2")?.issue.title).toBe("After refresh");
    expect(screen.getByTestId("detail").textContent).toBe("After refresh");
  });

  it("reads nothing while the browser is offline", () => {
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    render(<Harness cacheKey={`cache-${Math.random()}`} pin={pin} />);
    rest("lin-1", INTENT_DWELL_MS * 2);
    expect(getLinearIssue).not.toHaveBeenCalled();
    onLine.mockRestore();
  });
});
