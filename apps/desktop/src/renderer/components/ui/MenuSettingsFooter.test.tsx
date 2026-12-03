/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenProjectBinding } from "../../../shared/types/core";
import { ADE_NAVIGATE_TARGET_EVENT } from "../../lib/openExternal";
import { MenuSettingsFooter } from "./MenuSettingsFooter";

const REMOTE_PIN: OpenProjectBinding = {
  kind: "remote",
  key: "remote:target-1:project-1",
  targetId: "target-1",
  runtimeName: "Remote",
  projectId: "project-1",
  rootPath: "/remote/project",
  displayName: "Project",
};

function captureNavigation(): { targets: unknown[]; stop: () => void } {
  const targets: unknown[] = [];
  const handler = (event: Event) => targets.push((event as CustomEvent<{ target: unknown }>).detail.target);
  window.addEventListener(ADE_NAVIGATE_TARGET_EVENT, handler);
  return { targets, stop: () => window.removeEventListener(ADE_NAVIGATE_TARGET_EVENT, handler) };
}

afterEach(() => {
  cleanup();
  delete window.__adeWebClient;
});

describe("MenuSettingsFooter", () => {
  it.each([
    {
      name: "a project page names no machine, even with a pin",
      props: { entryId: "account.computers", label: "Manage computers…", pin: REMOTE_PIN },
      text: "Manage computers…",
      target: { kind: "settings", entryId: "account.computers" },
    },
    {
      name: "a Computer page opens on the pin's machine",
      props: { entryId: "agents.providers", label: "Providers & accounts…", pin: REMOTE_PIN },
      text: "Providers & accounts…",
      target: { kind: "settings", entryId: "agents.providers", machineId: "target-1" },
    },
    {
      name: "an explicit machine id wins over the pin",
      props: { entryId: "agents.providers", pin: REMOTE_PIN, machineId: "studio" },
      text: "AI connections…",
      target: { kind: "settings", entryId: "agents.providers", machineId: "studio" },
    },
  ])("$name", ({ props, text, target }) => {
    const onBeforeNavigate = vi.fn();
    const { targets, stop } = captureNavigation();
    render(<MenuSettingsFooter {...props} onBeforeNavigate={onBeforeNavigate} />);

    fireEvent.click(screen.getByRole("button", { name: text }));
    stop();

    expect(onBeforeNavigate).toHaveBeenCalledTimes(1);
    expect(targets).toEqual([target]);
  });

  it("shows no link for a setting this window cannot open, or its fallback text", () => {
    window.__adeWebClient = true;
    const { container, rerender } = render(<MenuSettingsFooter entryId="mcp.servers" label="Manage MCP servers…" />);
    expect(container.textContent).toBe("");

    rerender(<MenuSettingsFooter variant="inline" entryId="mcp.servers" label="MCP servers" fallback="Settings › MCP" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.textContent).toBe("Settings › MCP");
  });

  it("renders nothing for an unknown entry", () => {
    const { container } = render(<MenuSettingsFooter entryId="no.such.entry" />);
    expect(container.textContent).toBe("");
  });
});
