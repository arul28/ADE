/* @vitest-environment jsdom */

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectPageScope, useGatedReadEffect } from "./pageReadGate";
import { PARKED_FRESH_MS } from "../../lib/parkedFreshness";

/**
 * A project page kept mounted behind another project reads through its own
 * machine. Parked, it reads nothing; shown again, it reads only when what it
 * holds may have changed. Every read here is a call to a machine (a parked
 * ADE Cloud lane's computer included), so a read that runs while parked, or
 * one missing on a show, is the failure.
 */
type Step = { shown?: boolean; input?: string; when?: boolean; laterMs?: number };

function Reader({ input, when, reads }: { input: string; when: boolean; reads: string[] }) {
  useGatedReadEffect(() => { reads.push(input); }, [input], true, when);
  return null;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("kept page read gate", () => {
  it.each<{ name: string; mount: Step; steps: Step[]; reads: string[] }>([
    { name: "a page mounted on screen reads once", mount: { shown: true }, steps: [], reads: ["one"] },
    {
      name: "a show inside the fresh window reads nothing",
      mount: { shown: true },
      steps: [{ shown: false }, { laterMs: PARKED_FRESH_MS - 1_000, shown: true }],
      reads: ["one"],
    },
    {
      name: "a later show reads once more",
      mount: { shown: true },
      steps: [{ shown: false }, { laterMs: PARKED_FRESH_MS + 1_000, shown: true }],
      reads: ["one", "one"],
    },
    {
      name: "a read due while parked waits, then runs on the next show",
      mount: { shown: true },
      steps: [{ shown: false }, { input: "two" }, { laterMs: 1_000 }, { shown: true }],
      reads: ["one", "two"],
    },
    {
      name: "a page mounted parked reads on its first show",
      mount: { shown: false },
      steps: [{ laterMs: 1_000 }, { shown: true }],
      reads: ["one"],
    },
    {
      name: "nothing to read is not a read that stood down, and the read runs when there is",
      mount: { shown: true, when: false },
      steps: [{ when: true }, { shown: false }, { laterMs: 1_000, shown: true }],
      reads: ["one"],
    },
  ])("$name", ({ mount, steps, reads: expected }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const reads: string[] = [];
    let state = { shown: true, input: "one", when: true, ...mount };
    const page = () => (
      <ProjectPageScope shown={state.shown}>
        <Reader input={state.input} when={state.when} reads={reads} />
      </ProjectPageScope>
    );
    const view = render(page());
    for (const { laterMs, ...change } of steps) {
      if (laterMs) vi.setSystemTime(Date.now() + laterMs);
      state = { ...state, ...change };
      const before = reads.length;
      view.rerender(page());
      // Parked, a page reads nothing, whatever changed.
      if (!state.shown) expect(reads.length).toBe(before);
    }
    expect(reads).toEqual(expected);
  });
});
