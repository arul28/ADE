/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../state/appStore";
import type { OpenProjectBinding } from "../../../shared/types";
import { INTENT_DWELL_MS } from "../../hooks/useIntentTarget";
import { GitHubIssuesPane } from "./GitHubIssuesPane";

// Resting on an issue row reads the whole issue ahead of the click, inside
// GitHub's request budget: a sweep across rows reads nothing, and only a list
// row (a partial copy) is read, once, under the key and machine the viewer
// reads. Only the `window.ade` bridge is faked.

const rawIssue = (number: number, title: string) => ({
  number,
  title,
  html_url: `https://github.com/acme/ade/issues/${number}`,
  state: "open",
  labels: [],
  assignees: [],
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
});

let getIssue: ReturnType<typeof vi.fn>;
let pin: OpenProjectBinding;

function readsOf(number: number): unknown[][] {
  return getIssue.mock.calls.filter(([ref]) => (ref as { number: number }).number === number);
}

async function renderPane() {
  render(<GitHubIssuesPane repo={{ owner: "acme", name: "ade" }} refreshKey={0} />);
  // The list read primes every row as a partial copy.
  await screen.findByText("Third issue");
  const row = (title: string) => screen.getByText(title).closest("button")!;
  return { row };
}

beforeEach(() => {
  // A fresh project root per test, so the module caches never share entries.
  const root = `/root/${Math.random()}`;
  pin = { kind: "local", key: `local:${root}`, rootPath: root, displayName: "ADE" };
  useAppStore.setState({ project: { rootPath: root, displayName: "ADE" }, projectBinding: pin } as never);
  getIssue = vi.fn(async (ref: { number: number }) => rawIssue(ref.number, `Issue ${ref.number} (full)`));
  (window as any).ade = {
    github: {
      getIssue,
      listRepoIssueList: vi.fn(async () => [rawIssue(1, "First issue"), rawIssue(2, "Second issue"), rawIssue(3, "Third issue")]),
      listIssueComments: vi.fn(async () => []),
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  delete (window as any).ade;
});

describe("GitHub issue row hover prefetch", () => {
  it("reads nothing for a sweep or a short rest, once for a long rest, and the click reuses that read", async () => {
    const { row } = await renderPane();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    // A sweep: each row entered and left well inside the dwell.
    for (const title of ["Second issue", "Third issue"]) {
      fireEvent.pointerEnter(row(title));
      act(() => { vi.advanceTimersByTime(40); });
      fireEvent.pointerLeave(row(title));
    }
    // A rest just short of the dwell.
    fireEvent.pointerEnter(row("Third issue"));
    act(() => { vi.advanceTimersByTime(INTENT_DWELL_MS - 1); });
    fireEvent.pointerLeave(row("Third issue"));
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(readsOf(2)).toHaveLength(0);
    expect(readsOf(3)).toHaveLength(0);

    // A full rest reads the row's issue once, through the pane's machine.
    fireEvent.pointerEnter(row("Third issue"));
    act(() => { vi.advanceTimersByTime(INTENT_DWELL_MS); });
    expect(readsOf(3)).toEqual([[{ owner: "acme", name: "ade", number: 3 }, pin]]);
    vi.useRealTimers();
    await act(async () => { await getIssue.mock.results.at(-1)!.value; });

    // The click opens the viewer, which reads the same key: no second read.
    fireEvent.click(row("Third issue"));
    expect(await screen.findByText("Issue 3 (full)")).toBeTruthy();
    expect(readsOf(3)).toHaveLength(1);

    // A whole copy is never read again by a rest, even once it is stale.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.now() + 10 * 60_000);
    fireEvent.pointerLeave(row("Third issue"));
    fireEvent.pointerEnter(row("Third issue"));
    act(() => { vi.advanceTimersByTime(INTENT_DWELL_MS * 2); });
    expect(readsOf(3)).toHaveLength(1);
  });

  it("keyboard focus counts as a rest, and unmounting cancels a pending one", async () => {
    const { row } = await renderPane();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.focus(row("Second issue"));
    act(() => { vi.advanceTimersByTime(INTENT_DWELL_MS); });
    expect(readsOf(2)).toHaveLength(1);

    fireEvent.pointerEnter(row("Third issue"));
    cleanup();
    act(() => { vi.advanceTimersByTime(INTENT_DWELL_MS * 2); });
    expect(readsOf(3)).toHaveLength(0);
  });
});
