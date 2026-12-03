/* @vitest-environment jsdom */

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AUTO_CREATE_LANE_OPTION_ID, LaneCombobox, type LaneComboboxLane } from "./LaneCombobox";

const LANES: LaneComboboxLane[] = [
  { id: AUTO_CREATE_LANE_OPTION_ID, name: "New lane", detail: "from origin/main" },
  { id: "primary", name: "Primary", laneType: "primary", branchRef: "refs/heads/main" },
  { id: "feature", name: "feature-work", branchRef: "refs/heads/feature-work" },
];

function describeRow(row: { isAutoCreate: boolean; isPrimary: boolean }) {
  if (row.isAutoCreate) return "new";
  return row.isPrimary ? "main checkout" : "existing";
}

afterEach(cleanup);

describe("LaneCombobox", () => {
  it("says what the highlighted row means, following the arrow keys and the pointer", () => {
    render(
      <LaneCombobox lanes={LANES} value={AUTO_CREATE_LANE_OPTION_ID} onChange={() => {}} describeRow={describeRow} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Select lane" }));
    const listbox = screen.getByRole("listbox");
    const definitionOf = () => {
      const highlighted = listbox.querySelector<HTMLElement>("[data-highlighted='true']");
      const id = highlighted?.getAttribute("aria-describedby");
      return id ? document.getElementById(id)?.textContent : null;
    };

    // Opens on the selected row.
    expect(definitionOf()).toBe("new");
    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    expect(definitionOf()).toBe("main checkout");
    fireEvent.mouseEnter(screen.getByRole("option", { name: /feature-work/ }));
    expect(definitionOf()).toBe("existing");
  });

  it("keeps the second zone its own hit target, and lets the footer close the list", () => {
    const onZone = vi.fn();
    render(
      <LaneCombobox
        lanes={LANES}
        value={AUTO_CREATE_LANE_OPTION_ID}
        onChange={() => {}}
        secondaryZone={<button type="button" onClick={onZone}>origin/main</button>}
        footer={(close) => <button type="button" onClick={close}>New lane defaults…</button>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "origin/main" }));
    expect(onZone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Select lane" }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New lane defaults…" }));
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
