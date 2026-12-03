import { useCallback, useMemo, type MutableRefObject, type ReactNode } from "react";
import {
  DEFAULT_LANE_START,
  isSavableDefaultLaneStart,
  plainLaneStartBranch,
  sameLaneStart,
  type LaneStart,
} from "../../../shared/laneStart";
import type { NewLaneDefaultsSnapshot, OpenProjectBinding } from "../../../shared/types";
import { saveNewLaneDefaults } from "../../lib/newLaneDefaultsCache";
import { describeAutoCreateStart } from "../lanes/laneStartOptions";
import {
  isStartOnlyLaneRecipe,
  laneRecipeName,
  type CreateLanePrefill,
  type NewLaneDraftConfig,
} from "../lanes/CreateLaneDialogHost";
import { MenuSettingsFooter, openSettingsLink, settingsLinkTarget } from "../ui/MenuSettingsFooter";
import { DraftLaneStartPopover, DraftLaneStartText } from "./DraftLaneStartPopover";
import type { ChatNoticeAction } from "./chatNotice";

/**
 * "New lane"'s start in the composer's lane capsule: this draft's own pick
 * (held on the recipe, sent with the launch, never saved), else the project's
 * default. A cloud lane (DAEX Cloud, Cursor Cloud, Devin Cloud) is made from
 * what is pushed, so its start is always the remote copy.
 *
 * Also the New lane dialog's prefill and settings links for the draft. Every
 * call goes to the draft's machine (`executionBinding`, else the tab's).
 */
export function useDraftLaneStart({
  executionBinding,
  projectBinding,
  projectRoot,
  snapshot,
  config,
  configRef,
  applyConfigured,
  clearConfig,
  remoteOnly,
  setNotice,
  setDialogOpen,
  openLinearSettings,
}: {
  /** The machine the draft runs on, when it is not the tab's. */
  executionBinding: OpenProjectBinding | null;
  projectBinding: OpenProjectBinding | null | undefined;
  projectRoot: string | null;
  /** The project's new-lane defaults, read from the draft's machine. */
  snapshot: NewLaneDefaultsSnapshot | null;
  /** The draft's lane recipe, if any (`useNewLaneDraftConfig`). */
  config: NewLaneDraftConfig | null;
  configRef: MutableRefObject<NewLaneDraftConfig | null>;
  applyConfigured: (config: NewLaneDraftConfig) => void;
  clearConfig: () => void;
  /** The lane starts on a cloud computer: it can only check out what is pushed. */
  remoteOnly: boolean;
  setNotice: (action: ChatNoticeAction) => void;
  setDialogOpen: (open: boolean) => void;
  /** Linear's settings when Settings cannot show its card here. */
  openLinearSettings: () => void;
}) {
  const pin = executionBinding ?? projectBinding ?? null;
  const override = config?.mode === "new" ? config.start ?? null : null;
  const start = override ?? snapshot?.defaults.start ?? DEFAULT_LANE_START;
  const overridden = override != null && !(snapshot && sameLaneStart(override, snapshot.defaults.start));
  /** Where this draft's own pick starts, in words, for the "New lane" row; null without a pick. */
  const overrideDetail = override && snapshot
    ? describeAutoCreateStart({ ...snapshot, defaults: { ...snapshot.defaults, start: override } })
    : null;

  const handleChange = useCallback((next: LaneStart) => {
    const current = configRef.current;
    // Rides the recipe, so every send path (here, another machine, a cloud) takes it.
    applyConfigured(current ? { ...current, mode: "new", start: next } : { name: "", mode: "new", start: next });
  }, [applyConfigured, configRef]);

  const handleMakeDefault = useCallback(() => {
    const picked = configRef.current?.start ?? null;
    if (!picked || !isSavableDefaultLaneStart(picked)) return;
    if (!pin) {
      setNotice({ message: "Connect a computer that has this project to save the default.", kind: "status" });
      return;
    }
    void saveNewLaneDefaults({ projectRoot, pin, defaults: { start: picked } })
      .then(() => {
        // The pick is the default now: a recipe that held nothing else goes.
        if (isStartOnlyLaneRecipe(configRef.current)) clearConfig();
      })
      .catch((saveError: unknown) => setNotice({
        message: saveError instanceof Error ? saveError.message : String(saveError),
        kind: "status",
      }));
  }, [clearConfig, configRef, pin, projectRoot, setNotice]);

  // "More options…" and the list's "+" open the New lane dialog on this draft's pick.
  const dialogPrefill = useMemo<CreateLanePrefill | null>(() => {
    const name = laneRecipeName(config);
    const branchVars = config?.mode === "new" && config.branchVars && Object.keys(config.branchVars).length > 0
      ? config.branchVars
      : null;
    if (!name && !override && !branchVars) return null;
    return {
      ...(name ? { name } : {}),
      ...(override ? { start: override } : {}),
      ...(branchVars ? { branchVars } : {}),
    };
  }, [config, override]);
  const openDialog = useCallback(() => setDialogOpen(true), [setDialogOpen]);

  /**
   * The control beside the shelf's lane trigger, only for "New lane": where
   * it starts, one click to change it for this draft (Cursor Cloud and Devin
   * Cloud make their lane here first, so they take a start too). A recipe that
   * opens an existing branch names that branch as plain text. A lane that
   * exists shows nothing more: its name is the whole control.
   */
  const renderStartZone = (targetIsNew: boolean): ReactNode => {
    if (!targetIsNew) return null;
    if (config?.mode === "existing") return <DraftLaneStartText label={plainLaneStartBranch(config.branchRef)} />;
    return (
      <DraftLaneStartPopover
        pin={pin}
        start={start}
        snapshot={snapshot}
        overridden={overridden}
        onChange={handleChange}
        onMakeDefault={handleMakeDefault}
        remoteOnly={remoteOnly}
        onMoreOptions={openDialog}
      />
    );
  };

  const renderMenuFooter = useCallback((close: () => void) => (
    <MenuSettingsFooter
      entryId="lanes-git.new-lane-start"
      label="New lane defaults…"
      pin={pin}
      onBeforeNavigate={close}
    />
  ), [pin]);

  // The New lane dialog's settings links go where Settings shows that card,
  // and close the dialog (Templates closes it itself).
  const templatesLinkAvailable = settingsLinkTarget("lanes-git.lane-templates") != null;
  const openTemplatesSettings = useCallback(() => {
    openSettingsLink("lanes-git.lane-templates", { pin });
  }, [pin]);
  const openDialogLinearSettings = useCallback(() => {
    setDialogOpen(false);
    if (!openSettingsLink("integrations.linear", { pin })) openLinearSettings();
  }, [openLinearSettings, pin, setDialogOpen]);

  return {
    overrideDetail,
    dialogPrefill,
    openDialog,
    renderStartZone,
    renderMenuFooter,
    onNavigateToTemplates: templatesLinkAvailable ? openTemplatesSettings : undefined,
    openDialogLinearSettings,
  };
}
