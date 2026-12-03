/**
 * Unified wrappers for DAEX's built-in integrations (GitHub, Linear, Jira)
 * inside Settings › Integrations — zero top-level `ProjectCopyBar`.
 *
 * - **GitHub**: Account GitHub App + an "On each computer" status card (like
 *   Settings › Providers #2897) when the account has 2+ computers; picking a
 *   computer scopes the local CLI/PAT controls underneath to that computer.
 * - **Linear & Jira**: Explicitly project-scoped ("For <Project> · Synced
 *   across your computers"), automatically picking this computer's copy or the
 *   first online copy without forcing a machine switcher on the user.
 */

import React, { useEffect, useMemo, useState } from "react";
import { FolderSimple } from "@phosphor-icons/react";
import type { GitHubStatus } from "../../../../shared/types";
import { BRAND } from "../../../../shared/brand";
import { isWebClientMode } from "../../../lib/webClientMode";
import { useAppStore } from "../../../state/appStore";
import { withMachineTimeout } from "../../../state/projectMachines";
import { accountReadStamp } from "../../../state/accountScopedStorage";
import { isReadStillOwned, useAccountOwnedDropEpoch } from "../../../state/accountOwnedCaches";
import { Banner } from "../../ui/notice";
import { useAutoUpdateSnapshot } from "../../app/useAutoUpdateSnapshot";
import { MachineAvatar, machineFormFactor } from "../../remoteTargets/MachineIdentity";
import { GitHubIntegrationSection } from "../GitHubIntegrationSection";
import type { IntegrationTone } from "./IntegrationChrome";
import { LinearIntegrationSection } from "../LinearIntegrationSection";
import { JiraSection } from "../JiraSection";
import { ProjectCopyScopeProvider, settingsCopyScope, useProjectCopyPage } from "../ProjectCopyScope";
import { SettingsMachineScopeProvider } from "../SettingsMachineScope";
import { settingsMachinePageFor } from "../SettingsMachinesNav";
import { useSettingsMachines } from "../machines/settingsMachinesContext";
import { useMachineFacts } from "../machines/machineFacts";

type ComputerGitHubRead =
  | { phase: "loading" }
  | { phase: "offline" }
  | { phase: "no_copy" }
  | { phase: "error" }
  | { phase: "ok"; status: GitHubStatus };

function describeComputerGitHub(read: ComputerGitHubRead): { tone: IntegrationTone; text: string } {
  if (read.phase === "loading") return { tone: "checking", text: "Checking…" };
  if (read.phase === "offline") return { tone: "neutral", text: "Offline" };
  if (read.phase === "no_copy") return { tone: "neutral", text: "No checkout of this repo" };
  if (read.phase === "error") return { tone: "neutral", text: "Couldn't check" };
  const s = read.status;
  if (s.credentialStoreUnreadable || s.authFailure) return { tone: "warn", text: "Needs attention" };
  if (s.connected) {
    const login = s.userLogin ? ` as ${s.userLogin}` : "";
    const appRead = s.authSource === "account_app" || s.authSource === "app";
    const ghWrite = s.writeAuthSource === "gh";
    if (appRead && ghWrite) return { tone: "ok", text: `App + gh CLI${login}` };
    if (s.authSource === "gh" || ghWrite) return { tone: "ok", text: `gh CLI${login}` };
    if (s.authSource === "pat" || s.writeAuthSource === "pat") return { tone: "ok", text: `Token${login}` };
    if (appRead) return { tone: "ok", text: `GitHub App${login}` };
    return { tone: "ok", text: `Connected${login}` };
  }
  return { tone: "neutral", text: "Not signed in" };
}

export function UnifiedGitHubPage() {
  const isWeb = isWebClientMode();
  const { machines, machineNames } = useSettingsMachines();
  const updateSnapshot = useAutoUpdateSnapshot();
  const facts = useMachineFacts(machines, updateSnapshot.currentVersion || null, !isWeb);
  const dropEpoch = useAccountOwnedDropEpoch();
  const copy = useProjectCopyPage(settingsCopyScope("integrations"));

  const [pickedMachineId, setPickedMachineId] = useState<string | null>(null);
  const [reads, setReads] = useState<Record<string, ComputerGitHubRead>>({});

  const machineList = useMemo(() => {
    return machines.map((machine) => {
      const page = settingsMachinePageFor(machine);
      const name = machineNames.get(machine.machineId) ?? machine.machineName;
      const fact = facts.get(machine.machineId);
      const pin = machine.isThisMachine
        ? (machine.pin ?? machine.binding ?? (copy.page?.isThisMachine ? copy.page.pin : null))
        : (machine.pin ?? machine.binding ?? null);
      return {
        machine,
        page,
        name,
        colorKey: fact?.colorKey ?? machine.machineId,
        platform: fact?.platform ?? "unknown",
        pin,
      };
    });
  }, [copy.page, facts, machineNames, machines]);

  const machineListKey = useMemo(
    () => machineList.map((m) => `${m.machine.machineId}:${m.page.online ? "1" : "0"}:${m.pin?.key ?? "local"}`).join("|"),
    [machineList],
  );

  useEffect(() => {
    if (isWeb || machineList.length < 2) return undefined;
    let cancelled = false;
    const stamp = accountReadStamp();
    for (const entry of machineList) {
      if (!entry.machine.isThisMachine && !entry.page.online) {
        setReads((prev) => ({ ...prev, [entry.machine.machineId]: { phase: "offline" } }));
        continue;
      }
      if (!entry.pin) {
        setReads((prev) => ({ ...prev, [entry.machine.machineId]: { phase: "no_copy" } }));
        continue;
      }
      setReads((prev) => ({ ...prev, [entry.machine.machineId]: prev[entry.machine.machineId] ?? { phase: "loading" } }));
      const cacheKey = entry.pin.key;
      const call = entry.machine.isThisMachine
        ? window.ade.github.getStatus(undefined, entry.pin)
        : withMachineTimeout(window.ade.github.getStatus(undefined, entry.pin), entry.name);
      void call.then(
        (status) => {
          if (cancelled || !isReadStillOwned(cacheKey, stamp)) return;
          setReads((prev) => ({ ...prev, [entry.machine.machineId]: { phase: "ok", status } }));
        },
        () => {
          if (cancelled || !isReadStillOwned(cacheKey, stamp)) return;
          setReads((prev) => ({ ...prev, [entry.machine.machineId]: { phase: "error" } }));
        },
      );
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropEpoch, isWeb, machineListKey]);

  const activeEntry = useMemo(() => {
    if (pickedMachineId) {
      const found = machineList.find((m) => m.machine.machineId === pickedMachineId);
      if (found) return found;
    }
    return machineList.find((m) => m.machine.isThisMachine && m.pin != null)
      ?? machineList.find((m) => m.pin != null && (m.machine.isThisMachine || m.page.online))
      ?? machineList.find((m) => m.machine.isThisMachine)
      ?? machineList[0]
      ?? null;
  }, [machineList, pickedMachineId]);

  const activeScope = useMemo(() => {
    if (!activeEntry || !activeEntry.pin) return null;
    if (activeEntry.machine.isThisMachine && copy.page?.isThisMachine) return copy.page;
    return activeEntry.page;
  }, [activeEntry, copy.page]);

  return (
    <div className="ade-ig-unified-builtin">
      {!isWeb && machineList.length >= 2 && activeEntry ? (
        <div className="ade-ig-project-context">
          <MachineAvatar
            colorKey={activeEntry.colorKey}
            name={activeEntry.name}
            platform={activeEntry.platform}
            formFactor={machineFormFactor({ name: activeEntry.name })}
            size={16}
          />
          <span>
            Showing GitHub on <strong>{activeEntry.name}</strong>
            {activeEntry.machine.isThisMachine ? " (this computer)" : ""}.
          </span>
        </div>
      ) : null}

      {activeScope ? (
        <SettingsMachineScopeProvider key={activeScope.pin?.key ?? activeScope.machineId} scope={activeScope}>
          <GitHubIntegrationSection />
        </SettingsMachineScopeProvider>
      ) : (
        <GitHubIntegrationSection />
      )}

      {!isWeb && machineList.length >= 2 ? (
        <section className="kit-card ade-gh-computers">
          <header className="kit-card-head">
            <span>On each computer</span>
            <span className="kit-card-head-count">{machineList.length}</span>
          </header>
          <div className="kit-card-body" data-flush="true">
            {machineList.map((entry) => {
              const read = reads[entry.machine.machineId] ?? { phase: "loading" };
              const summary = describeComputerGitHub(read);
              const selected = activeEntry?.machine.machineId === entry.machine.machineId;
              const disabled = !entry.pin || (!entry.machine.isThisMachine && !entry.page.online);
              const disabledTitle = !entry.machine.isThisMachine && !entry.page.online
                ? `${entry.name} is offline`
                : !entry.pin
                  ? `${entry.name} doesn't have a checkout of this repository`
                  : undefined;
              return (
                <button
                  key={entry.machine.machineId}
                  type="button"
                  className="kit-row ade-gh-computer-row"
                  data-selected={selected ? "true" : undefined}
                  aria-current={selected ? "true" : undefined}
                  disabled={disabled}
                  title={disabled ? disabledTitle : `Show GitHub settings on ${entry.name}`}
                  onClick={() => setPickedMachineId(entry.machine.machineId)}
                >
                  <MachineAvatar
                    colorKey={entry.colorKey}
                    name={entry.name}
                    platform={entry.platform}
                    formFactor={machineFormFactor({ name: entry.name })}
                    size={20}
                  />
                  <span className="ade-gh-computer-name">
                    {entry.name}
                    {entry.machine.isThisMachine ? <span className="ade-scope-sub">This computer</span> : null}
                  </span>
                  <span className="ade-gh-computer-status">
                    {selected ? <span className="kit-tag ade-scope-badge">Viewing</span> : null}
                    <i className="ade-ig-dot" data-tone={summary.tone} aria-hidden />
                    {summary.text}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function UnifiedProjectTrackerPage({
  kind,
  standalone,
}: {
  kind: "linear" | "jira";
  standalone: boolean;
}) {
  const label = kind === "linear" ? "Linear" : "Jira";
  const projectName = useAppStore((s) => s.project?.displayName?.trim() || null);
  const copy = useProjectCopyPage(settingsCopyScope("integrations"), !standalone);

  if (standalone || !projectName) {
    return (
      <Banner
        layout="inline"
        model={{
          id: `tracker-standalone-${kind}`,
          tone: "neutral",
          title: `Open a project to manage ${label}.`,
          detail: `${label} connects per project and syncs to every computer that opens it.`,
        }}
      />
    );
  }

  if (!copy.page) {
    return (
      <Banner
        layout="inline"
        model={{
          id: `tracker-offline-${kind}`,
          tone: "neutral",
          title: `No computer with ${projectName} is online.`,
          detail: `${label} settings for ${projectName} return as soon as one of its computers reconnects.`,
        }}
      />
    );
  }

  return (
    <div className="ade-ig-unified-builtin">
      <div className="ade-ig-project-context">
        <FolderSimple size={14} weight="bold" aria-hidden />
        <span>
          Settings for <strong>{projectName}</strong> · synced across your computers and {BRAND.CLOUD_NAME}.
        </span>
      </div>
      <ProjectCopyScopeProvider page={copy.page}>
        {kind === "linear" ? <LinearIntegrationSection /> : <JiraSection />}
      </ProjectCopyScopeProvider>
    </div>
  );
}
