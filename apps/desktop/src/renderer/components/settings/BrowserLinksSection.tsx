import React, { useEffect, useState } from "react";
import { AppWindow, Check, Globe, type Icon } from "@phosphor-icons/react";

import type { BrowserLinkOpenMode } from "../../../shared/types";
import { modifierKeyLabel } from "../../lib/platform";
import { refreshLinkOpenMode, setLinkOpenMode } from "../../lib/openExternal";
import { ModernSection, SavedFlash, useSavedFlash } from "./primitives";
import { saveProjectLocalConfig } from "../../lib/projectLocalConfig";
import { useThisComputerCopyPin } from "./ProjectCopyScope";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";
import { WhereButton } from "./where/WhereButton";
import { usePlacedSetting } from "./where/usePlacedSetting";

const OPTIONS: ReadonlyArray<{ value: BrowserLinkOpenMode; label: string; hint: string; icon: Icon }> = [
  { value: "in-app", label: `In ${BRAND.NAME}`, hint: `A tab in the ${BRAND.NAME} browser, beside your work.`, icon: AppWindow },
  { value: "external", label: "In system browser", hint: `Your default browser, outside ${BRAND.NAME}.`, icon: Globe },
];

const parseMode = (row: unknown): BrowserLinkOpenMode | undefined =>
  row === "in-app" || row === "external" ? row : undefined;

/**
 * Where links clicked inside ADE open.
 *
 * It starts as this computer's choice for this project, never a teammate's.
 * The "where" button gives the same choice to the person's other computers,
 * or to all their projects.
 */
export function BrowserLinksSection() {
  const pin = useThisComputerCopyPin();
  const [mode, setMode] = useState<BrowserLinkOpenMode>("in-app");
  // The saved choice; `mode` also shows one that is being saved.
  const [saved, setSaved] = useState<BrowserLinkOpenMode | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const flash = useSavedFlash();

  const placed = usePlacedSetting({ setting: "browser.linkOpenMode", value: saved, pin, parse: parseMode, acrossProjects: true });

  // The choice may come from another of the person's computers.
  const [accountChanges, setAccountChanges] = useState(0);
  useEffect(() => window.ade?.accountSettings?.onChanged?.(() => setAccountChanges((count) => count + 1)), []);

  useEffect(() => {
    if (!pin) return undefined;
    let cancelled = false;
    // Optional: the browser-mock and hosted-web renderers reach this component
    // without an Electron config bridge, and an unreadable preference should
    // show the default rather than throw during mount.
    window.ade?.projectConfig
      ?.get(pin)
      .then((snapshot) => {
        if (cancelled) return;
        const current = snapshot.effective.browser?.linkOpenMode ?? "in-app";
        setMode(current);
        setSaved(current);
      })
      .catch(() => {
        // An unreadable config leaves the in-app default showing, which is what
        // the link router falls back to as well — the two stay in agreement.
      });
    return () => {
      cancelled = true;
    };
  }, [pin, accountChanges]);

  const handleChange = async (next: BrowserLinkOpenMode) => {
    const previous = mode;
    setMode(next);
    setBusy(true);
    try {
      await saveProjectLocalConfig((snapshot) => ({
        ...snapshot.local,
        browser: { ...(snapshot.local.browser ?? {}), linkOpenMode: next },
      }), pin);
      // Push it into the link router now rather than waiting for a reload:
      // the next click has to obey the choice that was just made.
      setLinkOpenMode(next);
      void refreshLinkOpenMode(true);
      try {
        if (placed?.others.length) await placed.follow(next, placed.others.map((computer) => computer.id));
        flash.flash();
      } catch {
        flash.fail("Saved here. Your other computers kept their old choice.");
      }
      setSaved(next);
    } catch (error) {
      setMode(previous);
      flash.fail(plainErrorText(error, `${BRAND.NAME} couldn't save the link setting.`));
    } finally {
      setBusy(false);
    }
  };

  const changePlace = async (change: Promise<void>) => {
    setBusy(true);
    try {
      await change;
      flash.flash();
    } catch (error) {
      flash.fail(plainErrorText(error, `${BRAND.NAME} couldn't save where this applies.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModernSection
      group="Links"
      anchor="link-open-mode"
      title="Open links"
      hint={<>Clicks open where you pick below. {modifierKeyLabel}-click: system browser. Shift-click: {BRAND.NAME}.</>}
      actions={(
        <>
          <SavedFlash state={flash.state} />
          {placed && saved ? (
            <WhereButton
              setting="Open links"
              computers={placed.computers}
              on={placed.on}
              locked={[placed.thisComputerId]}
              onToggle={(id, on) => void changePlace(placed.toggle(id, on, saved))}
              project={{
                name: placed.projectName,
                all: placed.allProjects,
                onChange: (all) => void changePlace(placed.setAllProjects(all, saved)),
              }}
              disabled={busy}
            />
          ) : null}
        </>
      )}
    >
      <div role="radiogroup" aria-label="Open links" className="ade-modern-choices" style={{ opacity: busy ? 0.7 : 1 }}>
        {OPTIONS.map((option) => {
          const active = option.value === mode;
          const OptionIcon = option.icon;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={busy || !pin}
              onClick={() => { if (!active) void handleChange(option.value); }}
              className="ade-ap-choice"
              data-active={active}
            >
              <span className="ade-modern-choice-body">
                <span className="ade-modern-choice-title">
                  <OptionIcon size={14} />
                  {option.label}
                  {active ? <Check size={12} weight="bold" className="ade-ap-check" /> : null}
                </span>
                <span className="ade-modern-choice-hint">{option.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
    </ModernSection>
  );
}
