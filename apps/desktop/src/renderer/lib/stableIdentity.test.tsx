/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import {
  isStructurallyEqual,
  keepEmptySet,
  memoWithLatestHandlers,
  reuseStructurallyEqualArray,
  reuseStructurallyEqualValue,
  useLatestCallback,
  useStateSkippingSameValue,
} from "./stableIdentity";

afterEach(() => cleanup());

describe("memoWithLatestHandlers", () => {
  it("skips a render when only handlers change, calls the latest one, and keeps an absent handler absent", () => {
    let renders = 0;
    const Card = memoWithLatestHandlers(function Card({ label, onPick }: { label: string; onPick?: (label: string) => void }) {
      renders += 1;
      return (
        <div>
          <span>{label}</span>
          {onPick ? <button type="button" onClick={() => onPick(label)}>pick</button> : null}
        </div>
      );
    });
    const first = vi.fn();
    const latest = vi.fn();

    const view = render(<Card label="chat-a" onPick={first} />);
    expect(renders).toBe(1);

    // A parent re-render with a fresh inline handler and the same data.
    view.rerender(<Card label="chat-a" onPick={latest} />);
    expect(renders).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "pick" }));
    expect(latest).toHaveBeenCalledWith("chat-a");
    expect(first).not.toHaveBeenCalled();

    // The handler going away is a real change: the control it gates goes too.
    view.rerender(<Card label="chat-a" />);
    expect(renders).toBe(2);
    expect(screen.queryByRole("button", { name: "pick" })).toBeNull();

    view.rerender(<Card label="chat-b" onPick={latest} />);
    expect(renders).toBe(3);
    expect(screen.getByText("chat-b")).toBeTruthy();
  });
});

describe("useLatestCallback", () => {
  it("keeps one identity, always calls the latest function, and is undefined while the function is", () => {
    const first = vi.fn((value: number) => value + 1);
    const latest = vi.fn((value: number) => value * 10);
    const { result, rerender } = renderHook(
      ({ fn }: { fn?: (value: number) => number }) => useLatestCallback(fn),
      { initialProps: { fn: first as ((value: number) => number) | undefined } },
    );
    const stable = result.current;
    expect(stable?.(1)).toBe(2);

    rerender({ fn: latest });
    expect(result.current).toBe(stable);
    expect(result.current?.(2)).toBe(20);
    expect(first).toHaveBeenCalledTimes(1);

    rerender({ fn: undefined });
    expect(result.current).toBeUndefined();
    rerender({ fn: first });
    expect(result.current).toBe(stable);
  });
});

describe("useStateSkippingSameValue", () => {
  it("applies every real change, including a plain write queued behind a functional update", () => {
    const hook = renderHook(() => useStateSkippingSameValue<string | null>("chat-a"));
    const set = (next: Parameters<(typeof hook.result.current)[1]>[0]) => hook.result.current[1](next);
    expect(hook.result.current[0]).toBe("chat-a");

    act(() => set("chat-a"));
    expect(hook.result.current[0]).toBe("chat-a");
    act(() => set("chat-b"));
    expect(hook.result.current[0]).toBe("chat-b");

    // In one batch a functional update moves the value away, then a plain
    // write names the value the hook held before. That write is a real change.
    act(() => {
      set(() => "chat-a");
      set("chat-b");
    });
    expect(hook.result.current[0]).toBe("chat-b");

    act(() => set((current) => (current === "chat-b" ? null : current)));
    expect(hook.result.current[0]).toBeNull();
    act(() => set("chat-b"));
    expect(hook.result.current[0]).toBe("chat-b");
  });
});

describe("structural identity helpers", () => {
  it("compares plain IPC payloads without dropping nested field changes and preserves empty set identity", () => {
    const prev = { id: "s1", meta: { a: 1, b: [2, 3] }, optional: undefined };
    const equalReordered = { meta: { b: [2, 3], a: 1 }, id: "s1" };
    const changed = { id: "s1", meta: { a: 1, b: [2, 4] } };

    expect(isStructurallyEqual(prev, equalReordered)).toBe(true);
    expect(reuseStructurallyEqualValue(equalReordered, prev)).toBe(prev);
    expect(isStructurallyEqual(prev, changed)).toBe(false);
    expect(reuseStructurallyEqualValue(changed, prev)).toBe(changed);

    const prevList = [prev];
    expect(reuseStructurallyEqualArray([equalReordered], prevList)).toBe(prevList);
    expect(reuseStructurallyEqualArray([changed], prevList)).not.toBe(prevList);

    const empty = new Set<string>();
    expect(keepEmptySet(empty)).toBe(empty);
    const cleared = keepEmptySet(new Set(["a"]));
    expect(cleared.size).toBe(0);
  });
});
