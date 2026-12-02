/* @vitest-environment jsdom */

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProjectCopiesMenu, type CopiesMenuRow } from "./ProjectCopiesMenu";

afterEach(() => {
  cleanup();
});

function renderMenu(rows: readonly CopiesMenuRow[], overrides?: Partial<React.ComponentProps<typeof ProjectCopiesMenu>>) {
  const onAddCopy = vi.fn();
  const onClose = vi.fn();
  render(
    <ProjectCopiesMenu
      menu={{ x: 100, y: 100 }}
      projectName="ADE"
      repoKey="github.com/arul28/ADE"
      rows={rows}
      onlyOneMachine={null}
      canAddCopies
      onAddCopy={onAddCopy}
      onPublish={null}
      onRemove={null}
      onClose={onClose}
      {...overrides}
    />,
  );
  return { onAddCopy, onClose };
}

describe("ProjectCopiesMenu", () => {
  it("does not count hidden offline computers in the 'not connected' dropdown", () => {
    renderMenu([
      {
        machine: { machineId: "local", name: "This computer", targetId: null, isLocal: true, online: true },
        copy: { rootPath: "/Volumes/Dev/ADE", bindingKey: "/Volumes/Dev/ADE" },
        inUse: true,
      },
      {
        machine: { machineId: "t-offline-1", name: "Sleeping Mini", targetId: "t-offline-1", isLocal: false, online: false },
        copy: null,
        inUse: false,
      },
      {
        machine: { machineId: "t-offline-2", name: "Old Laptop", targetId: "t-offline-2", isLocal: false, online: false },
        copy: null,
        inUse: false,
      },
    ]);

    expect(screen.queryByRole("menuitem", { name: /not connected/i })).toBeNull();
  });

  it("expands genuine 'not connected' computers when clicked and offers Add a copy on connected machines without one", () => {
    const { onAddCopy } = renderMenu([
      {
        machine: { machineId: "local", name: "This computer", targetId: null, isLocal: true, online: true },
        copy: { rootPath: "/Volumes/Dev/ADE", bindingKey: "/Volumes/Dev/ADE" },
        inUse: true,
      },
      {
        machine: { machineId: "t-online", name: "Studio Mac", targetId: "t-online", isLocal: false, online: true },
        copy: null,
        inUse: false,
      },
      {
        machine: { machineId: "t-offline", name: "Sleeping Mini", targetId: "t-offline", isLocal: false, online: false },
        copy: null,
        inUse: false,
      },
      {
        machine: {
          machineId: "t-disconnected",
          name: "Work Laptop",
          targetId: "t-disconnected",
          isLocal: false,
          online: false,
          userDisconnected: true,
        },
        copy: null,
        inUse: false,
      },
    ]);

    const addButton = screen.getByRole("menuitem", { name: "Add a copy on Studio Mac" });
    fireEvent.click(addButton);
    expect(onAddCopy).toHaveBeenCalledWith(expect.objectContaining({ machineId: "t-online", name: "Studio Mac" }));

    // Only the genuinely disconnected machine counts; the offline one is hidden.
    const toggle = screen.getByRole("menuitem", { name: "1 computer not connected" });
    expect(screen.queryByText("Work Laptop")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("Work Laptop")).toBeTruthy();
    expect(screen.queryByText("Sleeping Mini")).toBeNull();
  });
});
