import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { describeMachineUpdatingDetail, type MachineUpdatingVerdict } from "../../../shared/machineUpdating";
import { machineUpdatingVerdictForTargetNow } from "../remoteTargets/useMachineUpdatingState";
import { useAgentChatApi, useChatPaneScope } from "./agentChatApi";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import type { ComposerDraftStore } from "./chatLiveEvents";
import { ISSUE_CONTEXT_DND_MIME, readIssueContextDrag } from "../../lib/issueDrag";
import { openIssueRef } from "../../lib/issueNavigation";
import { isImeComposing } from "../../lib/imeComposition";
import { ipcErrorMessage, isConnectionTroubleText } from "../../lib/format";
import { jiraIssueRef, linearIssueRef } from "../../../shared/issueRefs";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES, maxBase64EncodedLength } from "../../../shared/chatAttachmentLimits";
import { stripElectronErrorWrapper } from "../../../shared/codedError";
import { memoWithLatestHandlers, useLatestCallback, useStateSkippingSameValue } from "../../lib/stableIdentity";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { POPOVER_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { Z_LAYERS } from "../ui/zLayers";
import { toneText } from "../lanes/laneDesignTokens";
import { ArrowBendDownRight, ArrowUp, At, Bug, CaretDown, Check, CircleNotch, Clock, CloudArrowUp, Desktop, DesktopTower, DeviceMobile, DotsSixVertical, DotsThree, GithubLogo, Globe, Image, Lightning, LockKey, MagnifyingGlass, MicrophoneSlash, Paperclip, PencilSimple, Plus, RocketLaunch, Square, SquareSplitHorizontal, Trash, UserCircle, X } from "@phosphor-icons/react";
import { BorderBeam } from "border-beam";
import {
  inferAttachmentType,
  PARALLEL_CHAT_MAX_ATTACHMENTS,
  type AgentChatApprovalDecision,
  type AgentChatContextAttachment,
  type AgentChatClaudePermissionMode,
  type AgentChatCursorConfigOption,
  type AgentChatCursorModeSnapshot,
  type AgentChatDroidPermissionMode,
  type AgentChatDevinPermissionMode,
  type AgentChatMusePermissionMode,
  type AgentChatCodexApprovalPolicy,
  type AgentChatCodexConfigSource,
  type AgentChatCodexSandbox,
  type AgentChatExecutionMode,
  type AgentChatFileRef,
  type AgentChatInteractionMode,
  type AgentChatOpenCodePermissionMode,
  type AgentChatSlashCommand,
  type AgentChatStopMode,
  type ComputerUseOwnerSnapshot,
  type ChatSurfaceMode,
  type ChatSurfaceProfile,
  type AppControlContextItem,
  type BuiltInBrowserContextItem,
  type IosElementContextItem,
  type LaneLinearIssue,
  type OpenProjectBinding,
  type PendingInputRequest,
  type DraftEntry,
  type DraftScheduleInput,
  ANDROID_CONTEXT_SURFACE,
} from "../../../shared/types";
import {
  AGENT_CHAT_STOP_MODES,
  chatStopModeCopy,
  DEFAULT_AGENT_CHAT_STOP_MODE,
  parseAgentChatStopMode,
  providerStopModeSupport,
  providerSupportsStopModeChoice,
  stopModeAvailable,
  stopModeClearsQueue,
  stopModeStopsChildren,
} from "../../../shared/chatStopModes";
import { CLOUD_LANE_LABELS, type CloudLaneProvider } from "../../../shared/cloudLanes";
import {
  buildChatContextAttachmentPrompt,
  chatContextAttachmentKey,
  makeGitHubIssueContextAttachment,
  makeJiraIssueContextAttachment,
  makeLinearIssueContextAttachment,
} from "../../../shared/chatContextAttachments";
import { jiraIssueToLaneIssue } from "../../../shared/laneJiraIssue";
import type { LaneJiraIssue } from "../../../shared/types/jira";
import {
  isProviderInstanceProvider,
  providerAccountCanTakeChats,
  providerAccountDisplayName,
  type ProviderInstance,
  type ProviderInstanceProvider,
} from "../../../shared/types/providerInstances";
import { pinnedProviderInstances } from "../settings/providers/accounts/useProviderInstances";
import {
  getModelById,
  modelSupportsFastMode,
  resolveOpenCodeFastEffortSelection,
  resolveProviderGroupForModel,
  type ProviderFamily,
  type FastTier,
} from "../../../shared/modelRegistry";
import { codexDaybreakBlocked, codexDaybreakProgram } from "../../../shared/codexDaybreak";
import { claudeApprovalOptionsOfferSession } from "../../../shared/claudePermissionDialog";
import {
  composerTriggerForSelection,
  composerTriggerHasConfirmedPrefix,
  composerTriggerSpansWholeDraft,
  detectComposerTrigger,
  findConfirmedComposerTokens,
  isComposerTriggerDismissed,
  replaceComposerTriggerSpan,
  type ComposerTrigger,
  type ComposerTriggerDismissal,
} from "../../../shared/composerTriggers";
import { codexUserShellChipRange } from "../../../shared/codexComposerCommands";
import {
  formatChatMentionToken,
  CHAT_MENTION_DND_MIME,
  parseChatMentionDragPayload,
  isChatMentionTokenBody,
  parseChatMentions,
  chatMentionKindFromToken,
} from "../../../shared/chatMentions";
import type { ChatMentionSuggestion } from "../../../shared/types/chatMentions";
import {
  buildComposerClipboardPayload,
  COMPOSER_CLIPBOARD_MIME,
  parseComposerClipboard,
  serializeComposerClipboard,
} from "../../../shared/composerClipboard";
import {
  isPastedTextAttachmentFile,
  pastedTextAttachmentFile,
  shouldFoldPastedText,
} from "../../../shared/composerPasteFolding";
import { chipDisplayLabel, chipFromPath, chipFromSmartLink, chipGlyph } from "../../../shared/chips";
import { composerCursorOffsetAt, composerPointAtCursorOffset, serializeComposerDom, serializedComposerOffsetAt } from "./composerChipDom";
import {
  composerModelInfo,
  composerModelSuggestionsFor,
  createModelChipNode,
  initialModelMention,
  modelChipOptions,
  modelChipSegments,
  renderModelChip,
  type ComposerModelInfo,
  type ModelChipSegment,
} from "./composerModelChip";
import { ModelChipSegmentMenu } from "./ModelChipSegmentMenu";
import { ComposerModelHintChip } from "./ComposerModelHintChip";
import { useComposerModelHint } from "./useComposerModelHint";
import { useQuickSlotComposerTarget } from "../../quickSlots/useQuickSlotComposerTarget";
import { formatModelMentionToken, parseModelMentionToken, parseModelMentions } from "../../../shared/modelMentions";
import {
  activeTurnDispatchModes,
  activeTurnInlineAttachmentBlock,
  activeTurnInterruptContinues,
  defaultActiveTurnDispatchMode,
  hasPastedTextPromptAttachment,
  type HeicConversionErrorCode,
  isImageAttachmentPath,
  isHeicAttachment,
  type ActiveTurnSendMode,
  type AgentChatCopilotContextTier,
  type AgentChatCopilotAutoTier,
} from "../../../shared/types/chat";
import { cn } from "../ui/cn";
import { PendingInputStack, type PendingInputStackEntry } from "./PendingInputStack";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import {
  PermissionModePicker,
  type PermissionModePickerOption,
} from "../shared/PermissionModePicker";
import { ModelPicker } from "../shared/ModelPicker/ModelPicker";
import type { AuthStatus } from "../shared/ModelPicker/ModelPickerRail";
import { ensureRuntimeCatalogDescriptors, resolveModelDescriptorWithRuntimeCatalog } from "../shared/ModelPicker/modelCatalog";
import { fetchSharedRuntimeCatalog, refreshRuntimeCatalogScope } from "../shared/ModelPicker/sharedCatalogFetch";
import { getSharedRuntimeCatalog, runtimeCatalogScopeNeedsRefresh } from "../shared/ModelPicker/runtimeCatalogCache";
import { useRuntimeCatalogVersion } from "../shared/ModelPicker/useRuntimeCatalogVersion";
import { DEFAULT_RUNTIME_CATALOG_SCOPE } from "../shared/ModelPicker/runtimeCatalogCache";
import { ReasoningEffortPicker } from "../shared/ModelPicker/ReasoningEffortPicker";
import {
  addUltrathinkKeyword,
  hasUltrathinkKeyword,
  hasUltrathinkKeywordInEditableText,
  paintUltrathinkHighlights,
  providerReadsUltrathink,
  removeUltrathinkKeyword,
  resolveComposerEffortFrame,
  ultrathinkKeywordRanges,
  ULTRATHINK_LETTER_COLORS,
} from "./composerEffortFrame";
import { useModelRecents } from "../shared/ModelPicker/useModelRecents";
import type { CursorCloudServiceTier } from "../../../shared/types/config";
import { ContextUsageDial } from "./usage/ContextUsageDial";
import { resolveContextCompactControl } from "../../../shared/contextCompaction";
import type { ContextUsageViewModel } from "./usage/contextUsageModel";
import {
  ChatAttachmentPreviewDialog,
  ChatAttachmentTray,
  CHAT_IMAGE_ATTACHMENT_FOCUS_SELECTOR,
  type ChatAttachmentPendingImage,
} from "./ChatAttachmentTray";
import { AttachmentPeekCard, useAttachmentThumbnail } from "./AttachmentChipPeek";
import {
  isImageAttachmentRef,
  labelAttachments,
  parseAttachmentTokens,
  resolveAttachmentToken,
  type AttachmentLabel,
} from "../../../shared/attachmentLabels";
import { basenameCrossPlatform } from "../../../shared/pathDisplay";
import {
  pastedTextChipLabel,
  pastedTextLineCount,
} from "../../../shared/pastedTextAttachment";
import {
  draftAttachmentImageMimeType,
  draftAttachmentPastedLines,
  draftAttachmentSource,
  attachmentMachine,
  rememberAttachmentMachine,
  rememberDraftAttachmentSource,
} from "./draftAttachmentSources";
import { holdAttachmentBytes, isHeldAttachmentPath, releaseHeldAttachments } from "./heldChatAttachments";
import { ChatComposerShell } from "./ChatComposerShell";
import { ComposerSmartLinkMenu } from "./ComposerSmartLinkMenu";
import { smartLinkChipMarkSvg } from "./smartLinkChipMark";
import {
  COMPOSER_MENTION_CHIP_CLASS,
  COMPOSER_TOKEN_CHIP_ICON_CLASS,
  mentionChipMarkSvg,
  type ComposerAtChipKind,
} from "./mentionChipMark";
import {
  collectPendingAttachmentChipIds,
  COMPOSER_ATTACHMENT_THUMB_CLASS,
  COMPOSER_IMAGE_CHIP_GLYPH_SVG,
  COMPOSER_PENDING_ATTACHMENT_CHIP_SELECTOR,
  createPendingAttachmentChipNode,
  findPendingAttachmentChip,
  hasPendingAttachmentToken,
  parsePendingAttachmentTokens,
  removeChipWithTrailingSpace,
  updatePendingAttachmentChipNode,
} from "./composerPendingAttachmentChip";
import {
  annotationCallbacksFor,
  type ChatAttachmentAnnotateCallbacks,
  type ChatAttachmentAnnotationHandlers,
} from "./chatAttachmentAnnotationTypes";
import { ComposerMachineChipPopover } from "./MachineChipCard";
import { ADE_CLOUD_NAME, CloudMark } from "../remoteTargets/cloudBrand";
import { AdeCloudMachineChip, useComposerAdeCloudLane, type ComposerAdeCloudLane } from "./AdeCloudComposerParts";
import { LaneMoveControl } from "../laneMove/LaneMoveControl";
import type { LaneMoveSource } from "../laneMove/laneMoveModel";
const GitHubIssueSelectModal = React.lazy(() =>
  import("../app/GitHubIssueSelectModal").then((m) => ({ default: m.GitHubIssueSelectModal })),
);
const LinearIssueSelectModal = React.lazy(() =>
  import("../app/LinearIssueSelectModal").then((m) => ({ default: m.LinearIssueSelectModal })),
);
import { GITHUB_BRAND } from "../lanes/githubBrand";
import { JiraMark, JiraStatusIcon, JIRA_BRAND } from "../lanes/jiraBrand";
import { LinearMark, LINEAR_BRAND } from "../lanes/linearBrand";
import { LinearPaneModal } from "../app/LinearPaneModal";
import { Banner } from "../ui/notice";
import { AskQuestionComposer } from "./AskQuestionComposer";
import { showToast } from "../app/toast/toastStore";
import {
  AddProjectSecretDialog,
  ProjectSecretRequestComposer,
  projectSecretKeepAnswers,
  projectSecretSaveAnswers,
} from "./ProjectSecretCard";
import {
  PROJECT_SECRET_DELIVERY_QUESTION_ID,
  projectSecretComposerNote,
} from "../../../shared/projectSecretRequest";
import { IntegrationConnectComposer } from "./IntegrationConnectCard";
import { CloudLaneApprovalComposer } from "./CloudLaneApprovalCard";
import { ComposioConnectComposer, ConnectionApprovalComposer } from "./ConnectionApprovalCard";
import { McpServerRequestComposer } from "./LazyMcpServerCard";
import { MachineRemovalComposer } from "./MachineRemovalCard";
import { readNativeInputCard } from "../../../shared/nativeInputCards";
import { PasswordLoginRequestComposer, passwordLoginSelfAnswers } from "./PasswordLoginCard";
import {
  isAskQuestionRequest,
  isRedirectablePendingRequest,
  pendingInputRedirectPlaceholder,
} from "../../../shared/pendingInputAnswers";
import { approvalDescriptionText, approvalDetailIsRedundant, approvalRequestDetail } from "./approvalRequestDetail";
import { ApprovalText } from "./ApprovalText";
import { formatCursorModeLabel } from "../../../shared/cursorModes";
import { ChatProposedPlanCard } from "./ChatProposedPlanCard";
import { ChatCommandMenu, type ChatCommandMenuItem, type ChatCommandMenuHandle, type ComposerPrSuggestion } from "./ChatCommandMenu";
import { isMacPlatform, modifierKeyLabel } from "../../lib/platform";
import { eventKeyCandidates, type LayoutKeyEvent } from "../../lib/keybindings";
import { canOpenInAdeBrowser, openUrlInAdeBrowser, openLinkFromUi } from "../../lib/openExternal";
import { isWebClientMode } from "../../lib/webClientMode";
import { fixedMenuAboveAnchorStyle } from "../../lib/fixedMenuPlacement";
import {
  deriveSmartLinkPreview,
  findSmartLinks,
  shouldReconcileSmartLinkDraft,
  type SmartLinkPreview,
} from "../../../shared/smartLinks";
import { hasChatOutputContext } from "../../../shared/chatOutputContext";
import { hydrateChatOutputContextChipsInEditor } from "./composerChatOutputContext";
import { hasBrowserTabMention, parseBrowserTabMentions } from "../../../shared/browserTabMention";
import { hydrateBrowserTabChipsInEditor, insertBrowserTabChip } from "./composerBrowserTabChip";
import type { ChatThreadComment } from "../../../shared/threadComments";
import { ComposerThreadCommentsButton } from "./ThreadCommentControls";
import { countCommentsForNextSend } from "./threadCommentsStore";
import { PaneTooltip } from "../ui/PaneTooltip";
import { SmartTooltip } from "../ui/SmartTooltip";
import { ViewportOverlayPortal } from "../ui/ViewportOverlayHost";
import { VoiceDictationButton } from "./VoiceDictationButton";
import { CodexVoiceBar, CodexVoiceButton, useCodexVoice } from "./CodexVoice";
import { useProviderAuthStatus } from "../shared/ModelPicker/useProviderAuthStatus";
import { ProviderLogo, DevinLogo } from "../shared/ProviderLogos";
import { bodyLogoFamily } from "../settings/harnesses/presetFacts";
import {
  colorToRgba,
  NEUTRAL_CHAT_ACCENT,
  providerChatAccent,
} from "./chatSurfaceTheme";
import { pendingInputHeaderLabel, providerDisplayLabel } from "../../../shared/pendingInputLabels";
import { useAppStore, useRootAppStore, rootAppStoreApi } from "../../state/appStore";
import { reasoningModelIdForLaunchTarget, resolveHarnessLaunchTarget } from "../settings/harnesses/harnessLaunchTarget";
import { harnessBodyLabel, harnessEffortTiers, type HarnessPresetBody } from "../../../shared/harnessPresets";
import type { ModelPickerSelection } from "../shared/ModelPicker/ModelPickerContent";
import { useVoiceModelInstalled } from "../../hooks/useVoiceModelInstalled";
import {
  ComposerDrafts,
  type ComposerDraftsHandle,
} from "./ComposerDrafts";
import {
  DraftSchedulePopover,
  type DraftScheduleConfig,
  type DraftScheduleTargets,
} from "./DraftSchedulePopover";
import { settingsRouteFor } from "../settings/settingsManifest";
import { isPromptSearchShortcut, type AgentChatPromptHistoryEntry } from "./chatPromptHistory";
import { PromptHistorySearch } from "./PromptHistorySearch";
import type { ContextWindowChoice } from "./modelHint";
import { PENDING_STEER_DND_MIME, usePendingSteerReorder, type PendingSteerReorder } from "./usePendingSteerReorder";
import { ChatAttachmentDropOverlay } from "./ChatAttachmentDropOverlay";
import type { AgentChatAttachmentDropTarget } from "./chatAttachmentDropTarget";
import {
  AttachmentConversionError,
  attachmentPlanRejection,
  normalizeImageAttachmentFilename,
  planAttachmentStaging,
  readAttachmentStagingMode,
  stageAttachmentBytesFromFile,
  type StagedAttachment,
} from "./chatAttachmentStaging";
import {
  CLAUDE_MODE_OPTIONS,
  CODEX_PERMISSION_OPTIONS,
  COPILOT_PERMISSION_OPTIONS,
  cursorPermissionPickerOption,
  DEVIN_CHAT_PERMISSION_OPTIONS,
  DEVIN_CLI_PERMISSION_OPTIONS,
  DROID_PERMISSION_OPTIONS,
  MUSE_PERMISSION_OPTIONS,
  openCodePermissionOptionsFor,
  PI_PERMISSION_OPTIONS,
  type CodexPermissionPreset,
  type MusePermissionPickerValue,
} from "../shared/permissionModePickerOptions";
import {
  codexPolicyForPreset,
  codexPresetFromControls,
  devinModeFromControls,
  openCodeModeForProvider,
  openCodePermissionModeForDevin,
  openCodePermissionModeForPi,
  piPermissionModeFromControls,
} from "../../lib/nativeLaunchControls";
import { devinChatPermissionMode, type PiPermissionMode } from "../../../shared/modelPermissions";
import { chatApiPin, requireChatPin, withChatPin } from "./chatMachinePin";

/** The Devin modes a parallel slot's OpenCode word carries without loss. */
const DEVIN_PARALLEL_SLOT_MODES: ReadonlySet<AgentChatDevinPermissionMode> = new Set(["plan", "accept-edits", "bypass"]);
import { BRAND } from "../../../shared/brand";

export type ComposerDraftEditIntent = {
  previousText: string;
  selectionStart: number;
  selectionEnd: number;
};

// The textarea token overlay mirrors the full draft into a second layout tree.
// At measured lengths above this limit, one ultrathink token makes every key
// pay that full-draft layout cost. Large drafts keep the native textarea text.
const MAX_PLAIN_ULTRATHINK_OVERLAY_CHARS = 2_048;

// Attachment ceilings are not a renderer constant any more: they depend on the
// leg the bytes take, which depends on the machine that owns the chat. See
// `chatAttachmentStaging.ts` and `shared/chatAttachmentLimits.ts`.
const CLIPBOARD_IMAGE_PASTE_FALLBACK_DELAY_MS = 80;
/** The plain composer sizes itself with CSS; older web-client browsers measure instead. */
const TEXTAREA_FIELD_SIZING_SUPPORTED =
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

const EMPTY_THREAD_COMMENTS: readonly ChatThreadComment[] = [];
const ISSUE_CONTEXT_MENU_WIDTH = 180;
const ISSUE_CONTEXT_MENU_GAP = 8;
const EMPTY_PROVIDER_INSTANCES: readonly ProviderInstance[] = [];


/**
 * Shown when cloud mode is on but the draft's model is not one Cursor Cloud runs.
 * The send is blocked, never rerouted to the local runtime.
 */
export const CURSOR_CLOUD_MODEL_BLOCKED_MESSAGE = "Choose a Cursor Cloud model first";
/**
 * Shown when cloud mode is on and this machine reports NO model Cursor Cloud can
 * run. Asking the user to choose a different model would point at an empty list,
 * so it names the real cause: opening the model picker is what loads the catalog.
 */
export const CURSOR_CLOUD_MODELS_NOT_LOADED_MESSAGE =
  "Cursor's model list has not loaded yet. Open the model picker to load it, then try again.";
export const CURSOR_CLOUD_SEND_EMPTY_CONTENT_MESSAGE = "Add a message or issue context";

export type CloudSendBlock = {
  reason: string;
  notify: boolean;
};

/**
 * The cloud run the composer's next send can target (Cursor Cloud or Devin
 * Cloud). Null when no cloud target applies.
 * - `canLaunch`: this chat can still start a cloud run. Only true for fresh
 *   chats with no events and no existing cloud agent — once a chat has turns,
 *   the cloud toggle goes disabled rather than disappearing, so the affordance
 *   does not move around under the cursor.
 * - `modelReady`: the draft's model is one the cloud can run. Read only while
 *   cloud mode is active. It is separate from `canLaunch` on purpose: cloud
 *   mode must stay on with an ineligible model so the send is BLOCKED with a
 *   reason, never silently rerouted to the local runtime. Folding it into
 *   `canLaunch` would also drop cloud mode before the pane's auto-switch could
 *   move the draft onto an eligible model.
 * - `hasEligibleModels`: this machine reports at least one model the cloud can
 *   run. It only chooses which blocked message the user reads — the send is
 *   refused either way.
 * - `active`: cloud mode — the next send goes to the hosted cloud runtime
 *   instead of the local runtime. Set by picking a cloud row in the launch
 *   shelf's machine picker.
 * The provider names the send button ("Send to Devin Cloud") and decides
 * whether file attachments ride a launch (Devin uploads them; Cursor does not).
 */
export type ComposerCloudLaunch = {
  provider: CloudLaneProvider;
  canLaunch: boolean;
  modelReady: boolean;
  hasEligibleModels: boolean;
  active: boolean;
};

/**
 * One answer for cloud submit, send-enabled, and the send button title, so those
 * three cannot drift. `notify` is true when Enter should surface the reason;
 * empty content only disables the button.
 */
export function resolveCloudSendBlock(input: {
  hasEligibleModels: boolean;
  modelReady: boolean;
  hasContent: boolean;
}): CloudSendBlock | null {
  if (!input.hasEligibleModels) {
    return { reason: CURSOR_CLOUD_MODELS_NOT_LOADED_MESSAGE, notify: true };
  }
  if (!input.modelReady) {
    return { reason: CURSOR_CLOUD_MODEL_BLOCKED_MESSAGE, notify: true };
  }
  if (!input.hasContent) {
    return { reason: CURSOR_CLOUD_SEND_EMPTY_CONTENT_MESSAGE, notify: false };
  }
  return null;
}
export const HEIC_CONVERSION_UNAVAILABLE_MESSAGE =
  "HEIC photos can't be converted on this computer. Convert the photo to JPEG before attaching it.";
export const HEIC_CONVERSION_FAILED_MESSAGE =
  "This HEIC photo couldn't be converted to JPEG. It may be corrupt or unsupported.";
const HEIC_CONVERSION_MESSAGES: Record<HeicConversionErrorCode, string> = {
  unavailable: HEIC_CONVERSION_UNAVAILABLE_MESSAGE,
  failed: HEIC_CONVERSION_FAILED_MESSAGE,
};

/** Why an attachment failed, as a person reads it, and whether the link to its machine dropped. */
type AttachmentError = { text: string; connection: boolean };

/** The machine a file was going to, when it reads as installing an update. */
type AttachmentMachineUpdating = { machineName: string; verdict: Extract<MachineUpdatingVerdict, { updating: true }> } | null;

/** Read when an attachment fails, so the composer does not re-render on every connection change. */
function attachmentMachineUpdatingNow(
  binding: OpenProjectBinding | null | undefined,
  machineLabel: string | null | undefined,
): AttachmentMachineUpdating {
  if (binding?.kind !== "remote") return null;
  const verdict = machineUpdatingVerdictForTargetNow(binding.targetId);
  if (!verdict.updating) return null;
  return { machineName: machineLabel?.trim() || binding.runtimeName || "That machine", verdict };
}

/**
 * A dropped or slow link to the machine the file was going to is worth one
 * more try, and nothing to report. A machine installing an update says so
 * instead of "the connection dropped".
 */
function attachmentErrorMessage(error: unknown, filename: string, updating: AttachmentMachineUpdating = null): AttachmentError {
  if (error instanceof AttachmentConversionError) {
    return { text: HEIC_CONVERSION_MESSAGES[error.code], connection: false };
  }
  const reason = ipcErrorMessage(error) || (typeof error === "string" ? stripElectronErrorWrapper(error) : "");
  const name = filename || "the file";
  // "Connection was interrupted before ADE could confirm…" is ambiguous, but a
  // retry stages a fresh copy: the worst a landed first try leaves is an
  // unused file on that machine, never a second attachment.
  if (isConnectionTroubleText(reason)) {
    if (updating) {
      return { text: `Couldn't attach ${name} — ${describeMachineUpdatingDetail(updating.machineName, updating.verdict)}`, connection: true };
    }
    return { text: `Couldn't attach ${name} — the connection dropped. Try again.`, connection: true };
  }
  return { text: `Couldn't attach ${name}.${reason ? ` ${reason}` : " Try again."}`, connection: false };
}

// Every rich-composer chip carries `data-composer-chip`. Chips are
// contentEditable="false", so the browser skips them when painting the native
// selection and a drag across one looks like the highlight breaks in half; we
// mirror the selection onto them with `data-composer-chip-selected`, which
// index.css paints as an ::after overlay in the platform selection color.
const COMPOSER_CHIP_SELECTOR = "[data-composer-chip]";
const COMPOSER_CHIP_SELECTED_ATTR = "data-composer-chip-selected";
const COMPOSER_CHIP_SELECTED_SELECTOR = `[${COMPOSER_CHIP_SELECTED_ATTR}]`;

// Icon slot styling for smart-link chips. Real brand marks / favicons render as
// a clean square glyph; only the text-monogram fallback keeps the tiled badge.
const SMART_LINK_ICON_MARK_CLASS =
  "inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center opacity-85";
const SMART_LINK_ICON_GLYPH_CLASS =
  "inline-flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-[3px] bg-[color:color-mix(in_srgb,currentColor_12%,transparent)] px-0.5 font-mono text-[7px] font-bold opacity-80";
const COMPOSER_TOKEN_CHIP_CLASS = "ade-chip max-w-[280px]";

// Inline attachment chips: `[Image #k]` / `[File #k: name]` in the draft, a
// pill keyed to its attachment's stable draft id in the editor
// (`data-composer-attachment-id`; the path when no id is known). The id, not
// the token, is the chip's identity, so removing Image 1 renumbers the old
// Image 2 chip in place instead of orphaning it, and a path change (a machine
// switch, a saved annotation) updates the chip instead of deleting it.
// `data-composer-attachment-path` follows the attachment's current path, for
// hover, click and removal.
const COMPOSER_ATTACHMENT_CHIP_SELECTOR = "[data-composer-chip='attachment']";
/** Linked-hover and armed-for-delete ring, in the chat accent the tray glow uses. */
const COMPOSER_ATTACHMENT_RING_CLASSES = [
  "ring-1",
  "ring-[color:color-mix(in_srgb,var(--chat-accent)_60%,transparent)]",
];
/**
 * How long a queued chip waits for its attachment to land in the tray. A chip
 * that replaces an upload's token waits as long as that token is in the editor.
 */
const ATTACHMENT_CHIP_QUEUE_TTL_MS = 60_000;

/** The ids chips are keyed by: the draft ids when they match the list, else each path. */
function attachmentChipIds(
  attachments: readonly AgentChatFileRef[],
  draftIds: readonly string[] | undefined,
): readonly string[] {
  return draftIds && draftIds.length === attachments.length
    ? draftIds
    : attachments.map((attachment) => `path:${attachment.path}`);
}

/**
 * Where a not-yet-staged attachment's chip goes once the attachment lands.
 * Offsets are in serialized draft text (chips count as their token), which is
 * the one coordinate that survives a textarea → rich-editor switch.
 */
type AttachmentChipPlacement =
  | { kind: "offset"; offset: number; refocus: boolean }
  | { kind: "afterChip"; path: string; fallback: AttachmentChipPlacement }
  /** Replace the uploading token for this pending record; none if the user deleted it. */
  | { kind: "pending"; pendingId: string; fallback: AttachmentChipPlacement }
  | { kind: "end" };

function collectAttachmentChipPaths(editor: HTMLElement): Set<string> {
  const paths = new Set<string>();
  editor.querySelectorAll<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR).forEach((chip) => {
    const path = chip.dataset.composerAttachmentPath;
    if (path) paths.add(path);
  });
  return paths;
}

function findAttachmentChip(editor: HTMLElement, path: string): HTMLElement | null {
  for (const chip of Array.from(editor.querySelectorAll<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR))) {
    if (chip.dataset.composerAttachmentPath === path) return chip;
  }
  return null;
}

function setAttachmentChipRing(chip: HTMLElement, lit: boolean): void {
  for (const name of COMPOSER_ATTACHMENT_RING_CLASSES) chip.classList.toggle(name, lit);
}

/**
 * A collapsed range at an offset in the composer's caret space, the same space
 * `getRichCursorTextOffset` reads: raw text, each chip as its token, one for a
 * line break or a block edge, and nothing for a context card. The two are
 * inverses, so an offset read there lands back in the same spot.
 */
function rangeAtComposerTextOffset(editor: HTMLElement, requestedOffset: number): Range {
  const point = composerPointAtCursorOffset(editor, requestedOffset);
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  return range;
}

/** The character just before a collapsed range, when it sits inside a text node. */
function characterBeforeRange(range: Range): string | null {
  const container = range.startContainer;
  if (container.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    return container.textContent?.charAt(range.startOffset - 1) ?? null;
  }
  const previous = container.childNodes[range.startOffset - 1] ?? null;
  if (previous?.nodeType === Node.TEXT_NODE) {
    const text = previous.textContent ?? "";
    return text ? text.charAt(text.length - 1) : null;
  }
  return null;
}

const voiceShimmerStyleId = "ade-voice-shimmer-effects";

/** Inject the dictation insert-shimmer keyframes once; reduce-motion disables it. */
function ensureVoiceShimmerStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(voiceShimmerStyleId)) return;
  const sheet = document.createElement("style");
  sheet.id = voiceShimmerStyleId;
  sheet.textContent = `
    @keyframes ade-voice-shimmer-sweep {
      0% { background-position: -150% 0; }
      100% { background-position: 250% 0; }
    }
    .ade-voice-shimmer::after {
      content: "";
      position: absolute;
      inset: 0;
      pointer-events: none;
      border-radius: inherit;
      background: linear-gradient(100deg, transparent 30%, color-mix(in srgb, var(--chat-accent) 22%, transparent) 50%, transparent 70%);
      background-size: 200% 100%;
      animation: ade-voice-shimmer-sweep 1s ease-out 1;
    }
    @media (prefers-reduced-motion: reduce) {
      .ade-voice-shimmer::after { animation: none; background: none; }
    }
  `;
  document.head.appendChild(sheet);
}

function isHttpAuthorizationUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

type PasteShortcutEvent = LayoutKeyEvent & {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

/**
 * Deliberately macOS-only, and deliberately not `mod = isMac ? meta : ctrl`.
 *
 * This arms an 80ms timer that reads the native clipboard if no usable paste
 * event has landed by then. It is insurance against a macOS-specific hole:
 * Chromium translates only some NSPasteboard image flavors, so a screenshot or
 * a Preview copy can produce a paste event carrying neither files nor an
 * `image/*` item — nothing `handlePaste` can act on. On Windows the clipboard
 * bitmap formats (CF_DIB/CF_BITMAP) always surface as an `image/png` item, and
 * `handlePaste`'s `hasImageItem` branch already routes those to the same native
 * read. Arming this on Ctrl+V would add a timer race to every Windows paste,
 * text included, to cover a case that cannot occur there.
 */
function isMacPasteShortcut(event: PasteShortcutEvent): boolean {
  return (
    isMacPlatform()
    // `eventKeyCandidates`: Cmd+V on a Russian or Hebrew layout types `м` or `ה`.
    && eventKeyCandidates(event).includes("v")
    && event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.shiftKey
  );
}

/**
 * Returns the normalized image URL only when `value` is *exactly* a URL with no
 * other text around it (whitespace ok). We never want a paste to be silently
 * swallowed if the user actually intended to paste a paragraph of text that
 * happens to start with a URL.
 */
function normalizeImageAttachmentUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  // Reject if there are any embedded newlines or whitespace — must be a single token.
  if (/\s/.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isImageAttachmentPath(parsed.pathname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

type ExecutionModeOption = {
  value: AgentChatExecutionMode;
  label: string;
  summary: string;
  helper: string;
  accent: string;
};

type SlashCommandEntry = {
  command: string;
  label: string;
  description: string;
  argumentHint?: string;
  source: "sdk" | "local";
  kind?: "command" | "skill" | "mcp";
  origin?: "project" | "user" | "plugin" | "provider";
  server?: string;
};

type CommandMenuAnchor = { top: number; left: number; bottom: number };

function getCommandMenuAnchor(element: HTMLElement | null): CommandMenuAnchor | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left + 16,
  };
}

function iosMetadataRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function iosMetadataArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.map(iosMetadataRecord).filter((item): item is Record<string, unknown> => Boolean(item)) : [];
}

function iosContextDisplayLabel(item: IosElementContextItem): string {
  const metadata = item.metadata ?? {};
  for (const value of [metadata.label, metadata.value, item.componentId, metadata.role, metadata.elementType]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return metadata.contextSurface === ANDROID_CONTEXT_SURFACE ? "Android element" : "iOS element";
}

function iosContextSourceDescription(item: IosElementContextItem): string {
  if (item.sourceFile) {
    return `${item.sourceFile.split("/").pop()}${item.sourceLine ? `:${item.sourceLine}` : ""}`;
  }
  const confidence = typeof item.metadata.sourceConfidence === "string" ? item.metadata.sourceConfidence : null;
  const candidates = iosMetadataArray(item.metadata.sourceCandidates ?? item.metadata.sourceMatches);
  if (confidence === "candidate" || candidates.length) return `${candidates.length || "Candidate"} source ${candidates.length === 1 ? "guess" : "guesses"}`;
  return typeof item.metadata.screenElementSource === "string" ? item.metadata.screenElementSource : "No source match";
}

function iosFrameLabel(item: IosElementContextItem): string | null {
  if (!item.frame) return null;
  return `x ${Math.round(item.frame.x)}, y ${Math.round(item.frame.y)}, w ${Math.round(item.frame.width)}, h ${Math.round(item.frame.height)}`;
}

function appControlContextDisplayLabel(item: AppControlContextItem): string {
  const metadata = item.metadata ?? {};
  for (const value of [metadata.label, metadata.value, item.componentId, metadata.role, metadata.tagName]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "App element";
}

function appControlContextSourceDescription(item: AppControlContextItem): string {
  if (item.sourceFile) {
    // Split on both separators: unlike the iOS twin above, this path is not
    // macOS-gated, so `sourceFile` can arrive as a Windows path and a
    // "/"-only split would print the whole thing instead of the basename.
    return `${item.sourceFile.split(/[\\/]/).pop()}${item.sourceLine ? `:${item.sourceLine}` : ""}`;
  }
  const candidates = iosMetadataArray(item.metadata.sourceCandidates);
  if (candidates.length) return `${candidates.length} source ${candidates.length === 1 ? "guess" : "guesses"}`;
  if (item.provider === "coordinate-fallback") return "Coordinate selection";
  return typeof item.metadata.provider === "string" ? item.metadata.provider : item.provider;
}

function appControlContextRoleHint(item: AppControlContextItem): string | null {
  const metadata = item.metadata ?? {};
  const role = typeof metadata.role === "string" ? metadata.role.trim() : null;
  if (role) return role;
  const tag = typeof metadata.tagName === "string" ? metadata.tagName.trim() : null;
  return tag ? tag.toLowerCase() : null;
}

function appControlContextFrameHint(item: AppControlContextItem): string | null {
  if (!item.frame) return null;
  return `${Math.round(item.frame.width)}×${Math.round(item.frame.height)} @ ${Math.round(item.frame.x)},${Math.round(item.frame.y)}`;
}

function builtInBrowserContextDisplayLabel(item: BuiltInBrowserContextItem): string {
  const metadata = item.metadata ?? {};
  for (const value of [metadata.label, metadata.text, metadata.value, item.componentId, metadata.selector, metadata.role, metadata.tagName]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "Browser element";
}

function builtInBrowserContextSourceDescription(item: BuiltInBrowserContextItem): string {
  const url = typeof item.url === "string" && item.url.trim()
    ? item.url
    : typeof item.metadata.url === "string" ? item.metadata.url : null;
  if (!url) return "Global browser";
  try {
    const parsed = new URL(url);
    return parsed.hostname || "Global browser";
  } catch {
    return url;
  }
}

function builtInBrowserContextRoleHint(item: BuiltInBrowserContextItem): string | null {
  const metadata = item.metadata ?? {};
  const role = typeof metadata.role === "string" ? metadata.role.trim() : null;
  if (role) return role;
  const tag = typeof metadata.tagName === "string" ? metadata.tagName.trim() : null;
  return tag ? tag.toLowerCase() : null;
}

function builtInBrowserContextFrameHint(item: BuiltInBrowserContextItem): string | null {
  if (!item.frame) return null;
  return `${Math.round(item.frame.width)}×${Math.round(item.frame.height)} @ ${Math.round(item.frame.x)},${Math.round(item.frame.y)}`;
}

/** When set, permission/runtime controls bind to this slot (parallel model row configuration). */
export type ParallelComposerControlSlot = {
  sessionProvider: string;
  interactionMode: AgentChatInteractionMode;
  claudePermissionMode: AgentChatClaudePermissionMode;
  codexApprovalPolicy: AgentChatCodexApprovalPolicy;
  codexSandbox: AgentChatCodexSandbox;
  codexConfigSource: AgentChatCodexConfigSource;
  opencodePermissionMode: AgentChatOpenCodePermissionMode;
  droidPermissionMode: AgentChatDroidPermissionMode;
  musePermissionMode: AgentChatMusePermissionMode;
  cursorModeSnapshot: AgentChatCursorModeSnapshot | null;
  onInteractionModeChange: (mode: AgentChatInteractionMode) => void;
  onClaudeModeChange: (mode: AgentChatClaudePermissionMode) => void;
  onClaudePermissionModeChange: (mode: AgentChatClaudePermissionMode) => void;
  onCodexPresetChange: (next: {
    codexApprovalPolicy: AgentChatCodexApprovalPolicy;
    codexSandbox: AgentChatCodexSandbox;
    codexConfigSource: AgentChatCodexConfigSource;
  }) => void;
  onCodexApprovalPolicyChange: (policy: AgentChatCodexApprovalPolicy) => void;
  onCodexSandboxChange: (sandbox: AgentChatCodexSandbox) => void;
  onCodexConfigSourceChange: (source: AgentChatCodexConfigSource) => void;
  onOpenCodePermissionModeChange: (mode: AgentChatOpenCodePermissionMode) => void;
  onDroidPermissionModeChange: (mode: AgentChatDroidPermissionMode) => void;
  onMusePermissionModeChange: (mode: AgentChatMusePermissionMode) => void;
  onCursorModeChange: (modeId: string) => void;
  /** `null` hands the option back to Cursor's default. */
};

/**
 * The command (or path) an approval is about, under the card's prose.
 *
 * Renders nothing when the prose already spells it out — a card that says
 * "Run command: npm test" does not need "npm test" again underneath.
 */
function PendingApprovalDetail({
  request,
  description,
}: {
  request: PendingInputRequest;
  description: string | null;
}) {
  const detail = approvalRequestDetail(request);
  if (approvalDetailIsRedundant(detail, description) || !detail) return null;
  return (
    <div className="mb-2 overflow-hidden rounded-[var(--chat-radius-md,8px)] border border-fg/[0.07] bg-black/25">
      <div className="border-b border-fg/[0.05] px-2 py-1 font-mono text-[length:calc(var(--chat-font-size)*8/14)] uppercase tracking-widest text-fg/35">
        {detail.kind === "command" ? "Command" : "Path"}
      </div>
      <ApprovalText
        text={detail.text}
        label={detail.kind === "command" ? "Command" : "Path"}
        className="max-h-24 overflow-auto break-words px-2 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*11/14)] leading-relaxed text-fg/80"
      />
    </div>
  );
}

/**
 * The card's prose, masked, with each character a screen would not draw named.
 */
function PendingInputProse({ request }: { request: PendingInputRequest }) {
  return (
    <div className="mb-2 font-mono text-[length:calc(var(--chat-font-size)*11/14)] leading-relaxed text-fg/68">
      <ApprovalText
        as="div"
        text={approvalDescriptionText(request.description ?? request.questions[0]?.question) ?? "The agent is waiting for input."}
        className="max-h-40 overflow-auto"
      />
    </div>
  );
}

/**
 * Drafts set aside while a question card holds the editor, by chat. Module
 * state on purpose: it has to outlive a switch to another chat, and it is only
 * ever a handful of short strings.
 */
const draftsSetAsideForQuestion = new Map<string, string>();
function rememberDraftSetAside(sessionId: string, text: string): void {
  // Bounded: a chat deleted with a card still open would otherwise stay here.
  if (draftsSetAsideForQuestion.size >= 32) {
    const oldest = draftsSetAsideForQuestion.keys().next().value;
    if (oldest !== undefined) draftsSetAsideForQuestion.delete(oldest);
  }
  draftsSetAsideForQuestion.set(sessionId, text);
}

function getComposerInputLockMessage(pendingInput: PendingInputRequest | null | undefined): string | null {
  if (!pendingInput) return null;
  // B13: the card IS the composer now, so there is nothing "above" to answer.
  if (isAskQuestionRequest(pendingInput)) {
    return "Answer the question in the composer, or decline it.";
  }
  // The composer stays open for these: sending declines and redirects.
  if (isRedirectablePendingRequest(pendingInput)) return null;
  return "Resolve the pending request above before sending another message.";
}

function getAttachBlockedReason(args: {
  composerInputLocked: boolean;
  composerInputLockMessage: string | null;
  parallelChatMode: boolean;
  attachmentCount: number;
}): string | null {
  if (args.parallelChatMode && args.attachmentCount >= PARALLEL_CHAT_MAX_ATTACHMENTS) {
    return `Maximum ${PARALLEL_CHAT_MAX_ATTACHMENTS} attachments for parallel launch`;
  }
  if (args.composerInputLocked) return args.composerInputLockMessage ?? "Chat input is locked";
  return null;
}

function normalizeComposerLabelText(value: string): string {
  return value.trim().replace(/\s*\.\.\.$/, "").trim();
}

function iosSourceResolutionLabel(resolution: string): string {
  switch (resolution) {
    case "ade-inspector":
      return "Source from ADEInspector";
    case "swift-exact-search":
      return "Exact Swift source match";
    case "swift-candidate-search":
      return "Ranked Swift source candidates";
    default:
      return "No source match";
  }
}

/** Local-only commands that are always available regardless of provider. */
const LOCAL_SLASH_COMMANDS: SlashCommandEntry[] = [
  { command: "/clear", label: "Clear", description: "Clear chat history", source: "local" },
];

/** Build the effective slash command list by merging SDK-provided commands with local ones. */
function buildSlashCommands(
  sdkCommands: AgentChatSlashCommand[],
  options: { includeLocalClear: boolean },
): SlashCommandEntry[] {
  const result: SlashCommandEntry[] = [];
  const seen = new Set<string>();

  // SDK commands first -- they take priority
  for (const cmd of sdkCommands) {
    const name = cmd.name.startsWith("/") ? cmd.name : `/${cmd.name}`;
    if (seen.has(name)) continue;
    seen.add(name);
    result.push({
      command: name,
      label: name.slice(1).charAt(0).toUpperCase() + name.slice(2),
      description: cmd.description || `Run ${name}`,
      argumentHint: cmd.argumentHint,
      source: cmd.source,
      kind: cmd.kind,
      origin: cmd.origin,
      server: cmd.server,
    });
  }

  // Local commands that aren't already provided by SDK. Skip /clear when no
  // handler is wired up — otherwise selecting it falls through to the generic
  // draft path and sends literal "/clear" text to the model.
  for (const cmd of LOCAL_SLASH_COMMANDS) {
    if (cmd.command === "/clear" && !options.includeLocalClear) continue;
    if (!seen.has(cmd.command)) {
      result.push(cmd);
    }
  }

  return result;
}

// Clipped when it gives up width, so its label never runs over the next chip.
const COMPOSER_TOOLBAR_PICKER_TRIGGER = "max-w-[min(9.5rem,34vw)] shrink min-w-0 overflow-hidden";
// Its width limit follows the width of the prompt box (`.ade-chat-composer-model-trigger` in `index.css`).
const COMPOSER_MODEL_TRIGGER = "ade-chat-composer-model-trigger shrink min-w-[4.5rem]";

/**
 * Which machine this chat is executing on, next to the model and thinking-level
 * pills.
 *
 * Read-only by design. A chat is pinned to the machine that owns its lane, so
 * there is nothing here to pick — moving it is a real operation with real
 * consequences for the worktree and the transcript, and it already has a home
 * in the session menu: Hand off… → Another machine. The tooltip points
 * there rather than pretending this label is a control.
 *
 * Shown for LOCAL chats too, which is a deliberate departure from the sidebar,
 * where absence of a badge means "this is here". That reading only works in a
 * list, where badged and unbadged rows sit next to each other. A composer is one
 * row with nothing to contrast against, so a missing label reads as missing
 * rather than as an answer — and "where is this actually running" is a question
 * worth answering while you are typing into it.
 */
/**
 * Lets a host surface turn the read-only machine chip into its own control.
 *
 * The CTO page uses it: the CTO lives on one home machine, and the chip that
 * already says where this chat runs is the natural place to change that.
 */
export type ComposerMachineChipAction = {
  onClick: () => void;
  /** Full tooltip text, e.g. "Runs on Mac Studio. Click to change." */
  tooltip: string;
  /** The machine is unreachable; the chip reads dimmed with an offline dot. */
  offline?: boolean;
  /** One quiet line beside the chip (an update hint, for one). */
  note?: string | null;
};

/**
 * The machine chip gives up width first in a narrow composer (a dock): its
 * name truncates down to the icon instead of crowding the pickers beside it.
 */
// Clips the label as the chip shrinks; the button draws an inset focus ring
// so the clip cannot cut it off.
const MACHINE_CHIP_WRAPPER = "min-w-[1.5rem] shrink-[8] overflow-hidden";
/** A machine chip that does something when pressed: its action, or "Move this lane to". */
const PRESSABLE_MACHINE_CHIP = cn(
  "inline-flex h-6 min-w-0 max-w-full items-center gap-1 overflow-hidden rounded-md px-1 transition-colors",
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60",
  "font-sans text-[9px] font-medium text-muted-fg/60 hover:bg-fg/[0.05] hover:text-fg/85",
);

function ComposerMachineChip({
  machineName,
  cloud = false,
  adeCloudLane = null,
  action = null,
  laneMove = null,
}: {
  machineName: string;
  cloud?: boolean;
  /** Set for a chat on an ADE Cloud lane: the chip wears the cloud mark and names the lane. */
  adeCloudLane?: ComposerAdeCloudLane | null;
  action?: ComposerMachineChipAction | null;
  /** The chat's lane: the chip opens "Move this lane to". */
  laneMove?: LaneMoveSource | null;
}) {
  if (adeCloudLane) {
    return <AdeCloudMachineChip machineName={machineName} lane={adeCloudLane} laneMove={laneMove} wrapperClassName={MACHINE_CHIP_WRAPPER} />;
  }
  // An ADE Cloud launch still being set up: no lane computer to name yet, but the cloud mark already.
  const onAdeCloud = !cloud && machineName === ADE_CLOUD_NAME;
  if (action) {
    return (
      <>
        <SmartTooltip forceEnabled wrapperClassName={MACHINE_CHIP_WRAPPER} content={{ label: machineName, description: action.tooltip }}>
          <button
            type="button"
            data-chat-composer-machine-chip="action"
            aria-label={action.tooltip}
            onClick={action.onClick}
            className={cn(
              PRESSABLE_MACHINE_CHIP,
              action.offline && "opacity-60",
            )}
            style={{ whiteSpace: "nowrap" }}
          >
            <DesktopTower size={11} weight="duotone" className="shrink-0 text-amber-400/85" aria-hidden />
            <span className="min-w-0 max-w-24 truncate">{machineName}</span>
            {action.offline ? (
              <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-fg/40" />
            ) : null}
          </button>
        </SmartTooltip>
        {action.note ? (
          <span
            data-chat-composer-machine-note
            title={action.note}
            className="min-w-0 max-w-[260px] truncate font-sans text-[9px] text-muted-fg/50"
          >
            {action.note}
          </span>
        ) : null}
      </>
    );
  }
  if (laneMove && !cloud && !onAdeCloud) {
    return (
      <LaneMoveControl source={laneMove}>
        {(trigger) => (
          <SmartTooltip
            forceEnabled
            wrapperClassName={MACHINE_CHIP_WRAPPER}
            content={{ label: machineName, description: "This chat runs on the machine that owns its lane. Click to move the lane to another computer." }}
          >
            <button
              ref={trigger.ref}
              type="button"
              data-chat-composer-machine-chip="lane-move"
              aria-haspopup="menu"
              aria-expanded={trigger.open}
              aria-label={`Running on ${machineName}. Move this lane to another computer`}
              onClick={trigger.onClick}
              className={cn(
                PRESSABLE_MACHINE_CHIP,
                trigger.open && "bg-fg/[0.05] text-fg/85",
              )}
              style={{ whiteSpace: "nowrap" }}
            >
              <DesktopTower size={11} weight="duotone" className="shrink-0 text-amber-400/85" aria-hidden />
              <span className="min-w-0 max-w-24 truncate">{machineName}</span>
            </button>
          </SmartTooltip>
        )}
      </LaneMoveControl>
    );
  }
  return (
    <SmartTooltip
      forceEnabled
      wrapperClassName={MACHINE_CHIP_WRAPPER}
      content={{
        label: machineName,
        description: cloud
          ? "This chat is a live view of a Cursor Cloud agent. Replies run in cloud."
          : onAdeCloud
            ? `This chat runs on its lane's own ${BRAND.CLOUD_NAME} computer, which is being set up.`
            : "This chat runs on the machine that owns its lane. To move it, open the session menu and choose Hand off… → Another machine.",
      }}
    >
      <span
        data-chat-composer-machine-chip="readonly"
        aria-label={`Running on ${machineName}`}
        className={cn(
          "inline-flex h-6 min-w-0 max-w-full items-center gap-1 overflow-hidden px-1",
          "font-sans text-[9px] font-medium text-muted-fg/60",
        )}
        style={{ whiteSpace: "nowrap" }}
      >
        {cloud ? (
          <CloudArrowUp size={11} weight="fill" className="shrink-0 text-violet-300/85" aria-hidden />
        ) : onAdeCloud ? (
          <CloudMark size={11} brand />
        ) : (
          <DesktopTower size={11} weight="duotone" className="shrink-0 text-amber-400/85" aria-hidden />
        )}
        <span className="min-w-0 max-w-24 truncate">{machineName}</span>
      </span>
    </SmartTooltip>
  );
}

/**
 * Which harness the prompt is about to run in, when a Custom provider or an
 * ad-hoc route is the choice.
 *
 * The model trigger already names the Custom provider ("Cheap DeepSeek"), but a
 * preset's name is the user's own words — it does not have to say which program
 * runs it, and the same preset can be duplicated across two harnesses. The
 * transcript already paints each harness in its own colour; this puts the same
 * mark and the same colour in the box the prompt is typed into, so "which
 * harness am I about to talk to" is answerable without opening the picker.
 */
function ComposerHarnessChip({ harness }: { harness: HarnessPresetBody }) {
  const label = harnessBodyLabel(harness);
  const accent = providerChatAccent(harness) ?? NEUTRAL_CHAT_ACCENT;
  return (
    <span
      data-chat-composer-harness-chip={harness}
      aria-label={`Runs in ${label}`}
      title={`Runs in ${label}`}
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1 font-sans text-[9px] font-medium"
      style={{ borderColor: colorToRgba(accent, 0.3), color: toneText(accent), whiteSpace: "nowrap" }}
    >
      <ProviderLogo family={bodyLogoFamily(harness)} size={11} />
      <span className="max-w-24 truncate">{label}</span>
    </span>
  );
}

const COMPOSER_PERMISSION_TRIGGER_CLASS = cn(
  "ade-chat-composer-permission-trigger",
  "inline-flex h-6 min-w-0 shrink-0 items-center justify-start gap-1 rounded-md border px-1.5",
  "font-sans text-[length:calc(var(--chat-font-size)*9/14)] leading-none transition-colors duration-150",
  "border-fg/[0.06] bg-fg/[0.03] text-fg/80",
  "hover:border-violet-400/20 hover:bg-violet-500/[0.06] hover:text-fg",
);

const COMPOSER_COMPACT_MENU_WIDTH = 240;

function enabledMenuItems(menu: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled), [role="menuitemradio"]:not(:disabled)',
    ),
  );
}

function handlePortalMenuKeyDown(
  event: React.KeyboardEvent<HTMLElement>,
  onEscape: () => void,
) {
  const items = enabledMenuItems(event.currentTarget);
  if (event.key === "Escape") {
    event.preventDefault();
    onEscape();
    return;
  }
  if (items.length === 0) return;
  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  let nextIndex: number | null = null;
  if (event.key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
  if (event.key === "ArrowUp") nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
  if (event.key === "Home") nextIndex = 0;
  if (event.key === "End") nextIndex = items.length - 1;
  if (nextIndex != null) {
    event.preventDefault();
    items[nextIndex]?.focus();
    return;
  }
  if ((event.key === "Enter" || event.key === " ") && document.activeElement instanceof HTMLButtonElement) {
    event.preventDefault();
    document.activeElement.click();
  }
}

/**
 * The composer's two anchored menus (issue context and account) share one
 * portal, frame, dismissal and keyboard/focus behaviour. The rows own their
 * contents; this owns the overlay mechanics.
 */
function ComposerAnchorMenu({
  open,
  anchorRef,
  ariaLabel,
  onClose,
  onCloseWithFocus,
  remeasureKey,
  children,
}: {
  open: boolean;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  ariaLabel: string;
  /** Dismiss without moving focus (outside click, scroll, resize). */
  onClose: () => void;
  /** Keyboard/row close: return focus to the trigger. */
  onCloseWithFocus?: () => void;
  remeasureKey?: unknown;
  children: React.ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  // The portal lives at the end of <body>; put the keyboard on the current
  // choice instead of making the person Tab across the whole app to reach it.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const checked = menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
      const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      (checked ?? first)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (!open || !anchorRef.current) return null;
  const closeFromKeyboard = onCloseWithFocus ?? onClose;
  return (
    <AnchoredMenu
      open={open}
      anchorRef={anchorRef}
      onClose={onClose}
      remeasureKey={remeasureKey}
      placement="top-end"
      offset={ISSUE_CONTEXT_MENU_GAP}
      zIndex={Z_LAYERS.contextMenu}
      role="menu"
      aria-label={ariaLabel}
      className={cn("overflow-hidden", POPOVER_SURFACE_CLASS)}
      style={{ width: ISSUE_CONTEXT_MENU_WIDTH }}
      onKeyDown={(event) => {
        // A menu owns Tab. Close and return to the trigger instead of walking
        // out of the portal at the end of <body> with the menu still open.
        if (event.key === "Tab") {
          event.preventDefault();
          closeFromKeyboard();
          return;
        }
        handlePortalMenuKeyDown(event, closeFromKeyboard);
      }}
    >
      <div ref={menuRef} role="presentation">{children}</div>
    </AnchoredMenu>
  );
}

/**
 * Idle-state Send, as one split control rather than two buttons.
 *
 * Background launch used to be a second filled circle immediately right of Send
 * — two adjacent round buttons, both carrying an arrow, both meaning "go". It
 * read as one control accidentally duplicated, and the extra circle overflowed
 * the composer's padding and clipped against its rounded edge.
 *
 * This is deliberately the same shape as `ActiveTurnSendButton` above: one
 * `rounded-full` body, the primary action on the left, a hairline divider, and
 * a caret sharing the same fill. The composer now uses one send idiom whether a
 * turn is running or not, and the caret cannot be mistaken for a second arrow.
 */
function ComposerIdleSendButton({
  label,
  description,
  effect,
  icon,
  sendEnabled,
  sendPressableWhenOff = false,
  sendAriaLabel,
  backgroundLabel,
  backgroundEnabled,
  backgroundBusy,
  onSend,
  onSendInBackground,
  onSchedule,
  scheduleEnabled = sendEnabled,
  launchBlockedReason = null,
}: {
  label: string;
  description: string;
  effect?: string | undefined;
  icon: React.ReactNode;
  sendEnabled: boolean;
  /** Send looks off but still takes the press (the composer explains why on it). */
  sendPressableWhenOff?: boolean;
  /** The Send part's accessible name; it carries the reason while Send is off. */
  sendAriaLabel?: string;
  backgroundLabel: string;
  backgroundEnabled: boolean;
  backgroundBusy: boolean;
  onSend: () => void;
  onSendInBackground: () => void;
  /** Absent hides the Scheduled send row entirely. */
  onSchedule?: (() => void) | undefined;
  /** Defaults to `sendEnabled`. */
  scheduleEnabled?: boolean;
  /** Why the background and scheduled rows are off; shown as their detail. */
  launchBlockedReason?: string | null;
}) {
  const { caretRef, menuOpen, setMenuOpen } = useComposerSplitMenu("[data-idle-send-menu]");
  useEffect(() => {
    if (!menuOpen) return;
    const first = document.querySelector<HTMLElement>("[data-idle-send-menu]")
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?? null;
    (first ?? caretRef.current)?.focus();
  }, [caretRef, menuOpen]);

  const rows = [
    {
      id: "send",
      label,
      detail: description,
      icon: <ArrowUp size={13} weight="bold" />,
      enabled: sendEnabled,
      onSelect: onSend,
    },
    {
      id: "background",
      label: backgroundBusy ? "Launching…" : backgroundLabel,
      detail: launchBlockedReason ?? "Start this chat without leaving the new chat pane.",
      icon: <RocketLaunch size={13} weight="fill" />,
      enabled: backgroundEnabled,
      onSelect: onSendInBackground,
    },
    ...(onSchedule
      ? [{
        id: "schedule",
        label: "Scheduled send…",
        detail: launchBlockedReason ?? "Send this prompt later, with the settings it has now.",
        icon: <Clock size={13} weight="bold" />,
        enabled: scheduleEnabled,
        onSelect: onSchedule,
      }]
      : []),
  ];

  return (
    <div className="relative inline-flex items-center">
      <div data-composer-idle-send-control data-send-control="" className="inline-flex shrink-0 items-center overflow-hidden rounded-full">
        <SmartTooltip forceEnabled content={{ label, description, ...(effect ? { effect } : {}) }}>
          <button
            data-send-part=""
            type="button"
            disabled={!sendEnabled && !sendPressableWhenOff}
            aria-disabled={sendEnabled ? undefined : true}
            onClick={onSend}
            aria-label={sendAriaLabel ?? label}
            className={cn(
              "inline-flex h-7 items-center justify-center rounded-l-full pl-2.5 pr-2 transition-all",
              sendEnabled
                ? "bg-white/90 text-zinc-900 hover:bg-white"
                : "cursor-not-allowed bg-fg/[0.06] text-muted-fg/20",
            )}
          >
            {icon}
          </button>
        </SmartTooltip>
        <SmartTooltip
          forceEnabled
          content={{
            label: "Send options",
            description: "Choose whether to open this chat or start it in the background.",
          }}
        >
          <button
            data-send-part=""
            ref={caretRef}
            type="button"
            data-testid="composer-send-mode-button"
            data-onboarding-anchor="composer-send-menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Send options"
            onClick={() => setMenuOpen((current) => !current)}
            className={cn(
              "inline-flex h-7 items-center justify-center border-l pl-1 pr-1.5 transition-all",
              sendEnabled || backgroundEnabled
                ? "border-zinc-900/15 bg-white/90 text-zinc-900 hover:bg-white"
                : "border-fg/[0.06] bg-fg/[0.06] text-muted-fg/20",
            )}
          >
            <CaretDown
              size={11}
              weight="bold"
              className={cn("transition-transform duration-150", menuOpen && "rotate-180")}
            />
          </button>
        </SmartTooltip>
      </div>
      {menuOpen && caretRef.current
        ? (
          <ViewportOverlayPortal layer="popover">
            <ComposerFixedMenu
              data-idle-send-menu
              role="menu"
              aria-label="Send options"
              onKeyDown={(event) => handlePortalMenuKeyDown(event, () => {
                setMenuOpen(false);
                requestAnimationFrame(() => caretRef.current?.focus());
              })}
              className={cn("pointer-events-auto absolute overflow-hidden", POPOVER_SURFACE_CLASS)}
              anchor={caretRef.current}
            >
              {rows.map((row, index) => (
                <button
                  key={row.id}
                  type="button"
                  role="menuitem"
                  disabled={!row.enabled}
                  onClick={() => {
                    setMenuOpen(false);
                    row.onSelect();
                    requestAnimationFrame(() => caretRef.current?.focus());
                  }}
                  className={cn(
                    "flex w-full items-start gap-2 px-2.5 py-2 text-left transition-colors",
                    index > 0 && "border-t border-fg/[0.05]",
                    row.enabled ? "hover:bg-fg/[0.05]" : "cursor-not-allowed opacity-40",
                  )}
                >
                  <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-fg/45">
                    {row.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[length:calc(var(--chat-font-size)*10/14)] font-medium text-fg/85">
                      {row.label}
                    </span>
                    <span className="mt-0.5 block text-[length:calc(var(--chat-font-size)*8/14)] leading-[1.25] text-fg/40">
                      {row.detail}
                    </span>
                  </span>
                </button>
              ))}
            </ComposerFixedMenu>
          </ViewportOverlayPortal>
          )
        : null}
    </div>
  );
}

/** One row in the composer's overflow menu. */
export type ComposerOverflowItem = {
  id: string;
  label: string;
  icon: React.ReactNode;
  /** Reflected as `aria-checked`; toggles read as on/off rather than commands. */
  active?: boolean;
  disabled?: boolean;
  /** Count shown beside the label, and on the inline button when collapsed. */
  badge?: number | undefined;
  /** The row opens a portal of its own (Account, Issue context). */
  opensMenu?: boolean;
  expanded?: boolean;
  restoreFocus?: boolean;
  onSelect: () => void;
};

/**
 * Secondary composer toggles, folded behind one control.
 *
 * These are real features, but they are opened rarely and each one was carrying
 * its own bordered, tinted button in the toolbar — so the row spent most of its
 * width on controls nobody was reaching for, and the send button had to compete
 * with four other coloured affordances to read as the primary action. Behind a
 * single glyph they cost one slot instead of four and keep their labels, which
 * icon-only buttons never had.
 *
 * Items that would not have rendered before are simply not passed in; with none
 * left the trigger itself disappears rather than opening an empty menu.
 */
function ComposerOverflowMenu({
  items,
  triggerRef,
  submenuOpen = false,
  onCloseSubmenus,
}: {
  items: ComposerOverflowItem[];
  /** A row's own portal is open, which this trigger also controls. */
  submenuOpen?: boolean;
  /** Close any row-opened portal when the trigger is clicked again. */
  onCloseSubmenus?: () => void;
  /**
   * Anchor for popovers owned by a row rather than by the menu (issue context
   * opens its own portal). Those popovers position against a live element, and
   * the row that opened them unmounts with the menu — so they anchor to the
   * trigger, which is always mounted.
   */
  triggerRef?: React.MutableRefObject<HTMLButtonElement | null>;
}) {
  // The composer shell clips its overflow, so an inline-absolute menu is cut off
  // at the prompt box edge and simply cannot be read. Every other composer
  // popover portals to the body for this reason; this one now does too.
  const { caretRef, menuOpen: open, setMenuOpen: setOpen } = useComposerSplitMenu("[data-composer-overflow-menu]");
  useEffect(() => {
    if (!open) return;
    const menu = document.querySelector<HTMLElement>("[data-composer-overflow-menu]");
    const preferred = menu?.querySelector<HTMLButtonElement>(
      '[role="menuitemcheckbox"][aria-checked="true"]:not(:disabled)',
    );
    (preferred ?? (menu ? enabledMenuItems(menu)[0] : null))?.focus();
  }, [open]);

  // A fresh inline ref detaches the node on every render; the anchored menu is
  // placed in the same commit's layout phase and would see a null anchor. Keep
  // the callback stable so the trigger is never briefly detached.
  const setTriggerNode = useCallback((node: HTMLButtonElement | null) => {
    caretRef.current = node;
    if (triggerRef) triggerRef.current = node;
  }, [caretRef, triggerRef]);

  if (items.length === 0) return null;

  // A "⋯" that opens onto a single row is a menu pretending to be a button.
  // Surfaces gate these entries independently, so how many survive is
  // contextual — when only one does, show it directly instead.
  const [only] = items;
  if (items.length === 1 && only) {
    return (
      <SmartTooltip forceEnabled content={{ label: only.label, description: "" }}>
        <button
          ref={triggerRef}
          type="button"
          data-testid="composer-overflow-menu-button"
          aria-label={only.label}
          aria-pressed={only.active ?? false}
          aria-haspopup={only.opensMenu ? "menu" : undefined}
          aria-expanded={only.opensMenu ? Boolean(only.expanded) : undefined}
          disabled={only.disabled}
          onClick={only.onSelect}
          className={cn(
            "relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors",
            only.active ? "bg-fg/[0.06] text-fg/70" : "text-muted-fg/35 hover:bg-fg/[0.05] hover:text-fg/60",
            only.disabled && "cursor-not-allowed opacity-40",
          )}
        >
          {only.icon}
          {only.badge ? (
            <span className="absolute -right-1 -top-1 inline-flex min-w-[14px] items-center justify-center rounded-full border border-violet-200/30 bg-violet-500 px-1 font-mono text-[8px] leading-[14px] text-white">
              {only.badge}
            </span>
          ) : null}
        </button>
      </SmartTooltip>
    );
  }

  const activeCount = items.filter((item) => item.active).length;

  return (
    <div className="relative inline-flex">
      <SmartTooltip
        forceEnabled
        content={{
          label: "More controls",
          description: "Parallel models and the lane tool drawers.",
        }}
      >
        <button
          ref={setTriggerNode}
          type="button"
          data-onboarding-anchor="composer-more"
          data-testid="composer-overflow-menu-button"
          aria-haspopup="menu"
          aria-expanded={open || submenuOpen}
          aria-label="More composer controls"
          onClick={() => {
            if (submenuOpen) {
              setOpen(false);
              onCloseSubmenus?.();
              return;
            }
            setOpen((current) => !current);
          }}
          className={cn(
            "relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors",
            open ? "bg-fg/[0.06] text-fg/70" : "text-muted-fg/35 hover:bg-fg/[0.05] hover:text-fg/60",
          )}
        >
          <DotsThree size={16} weight="bold" />
          {activeCount ? (
            // Something in here is switched on; the collapsed trigger has to say
            // so, or folding these away would hide active state.
            <span className="absolute right-1 top-1 h-1 w-1 rounded-full bg-[var(--chat-accent)]" aria-hidden />
          ) : null}
        </button>
      </SmartTooltip>
      {open && caretRef.current
        ? (
          <ViewportOverlayPortal layer="popover">
            <ComposerFixedMenu
              data-composer-overflow-menu
              role="menu"
              aria-label="More composer controls"
              onKeyDown={(event) => handlePortalMenuKeyDown(event, () => {
                setOpen(false);
                requestAnimationFrame(() => caretRef.current?.focus());
              })}
              className={cn("pointer-events-auto absolute flex flex-col overflow-hidden", POPOVER_SURFACE_CLASS, "p-1")}
              anchor={caretRef.current}
            >
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={Boolean(item.active)}
                    aria-haspopup={item.opensMenu ? "menu" : undefined}
                    aria-expanded={item.opensMenu ? Boolean(item.expanded) : undefined}
                    disabled={item.disabled}
                    onClick={() => {
                      setOpen(false);
                      item.onSelect();
                      if (item.restoreFocus !== false) requestAnimationFrame(() => caretRef.current?.focus());
                    }}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] transition-colors",
                      item.active ? "text-fg/90" : "text-fg/65",
                      item.disabled ? "cursor-not-allowed opacity-40" : "hover:bg-fg/[0.06] hover:text-fg/90",
                    )}
                  >
                    <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="min-w-0 truncate">{item.label}</span>
                    {item.badge ? (
                      <span className="ml-auto shrink-0 rounded-full bg-violet-500/80 px-1.5 font-mono text-[9px] leading-[15px] text-white">
                        {item.badge}
                      </span>
                    ) : item.active ? (
                      <Check size={11} weight="bold" className="ml-auto shrink-0" aria-hidden />
                    ) : null}
                  </button>
                ))}
            </ComposerFixedMenu>
          </ViewportOverlayPortal>
          )
        : null}
    </div>
  );
}



function resolveCursorModeOption(snapshot: AgentChatCursorModeSnapshot | null | undefined): AgentChatCursorConfigOption | null {
  if (!snapshot?.configOptions?.length) return null;
  return snapshot.configOptions.find((option) => option.id === snapshot.modeConfigId || option.category === "mode") ?? null;
}

/** Inline display of a single pending (queued) steer message with cancel and edit controls. */
function PendingSteerItem({
  steer,
  capability,
  onCancel,
  onEdit,
  onSendNow,
  onInterrupt,
  reorder,
  attachmentTray,
  statusLabel,
  statusHint,
}: {
  steer: {
    steerId: string;
    text: string;
    attachments: AgentChatFileRef[];
    contextAttachments: AgentChatContextAttachment[];
  };
  capability: ActiveTurnSendCapability;
  onCancel: () => void;
  onEdit: () => void;
  onSendNow?: () => void;
  onInterrupt?: () => void;
  /** Present only when the queue can be reordered and holds more than one row. */
  reorder?: PendingSteerReorder;
  /** The message's files and context, as the composer's own tray draws them. */
  attachmentTray?: React.ReactNode;
  /** Where the message stands in the queue ("Sends next", "Queued"). */
  statusLabel: string;
  /** What the user can do with it, and why it waits; shown on the status tag. */
  statusHint: string;
}) {
  const interruptCopy = activeTurnSendCopy("interrupt", capability);
  const rowRef = useRef<HTMLDivElement | null>(null);
  return (
    <div
      ref={rowRef}
      role="listitem"
      // The hint tooltip opens on pointer hover only; assistive tech reads it here.
      aria-description={statusHint}
      data-testid="pending-steer-item"
      className={cn(
        "group relative flex items-center gap-2 rounded-[10px] bg-fg/[0.035] px-2.5 py-1.5 transition-[background-color,opacity] hover:bg-fg/[0.055] focus-within:bg-fg/[0.055]",
        reorder?.dragging && "opacity-40",
        reorder?.dropEdge === "before" && "shadow-[inset_0_2px_0_var(--chat-accent)]",
        reorder?.dropEdge === "after" && "shadow-[inset_0_-2px_0_var(--chat-accent)]",
      )}
      onDragOver={reorder ? (event) => {
        if (!event.dataTransfer.types.includes(PENDING_STEER_DND_MIME)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = event.currentTarget.getBoundingClientRect();
        reorder.onDragOverRow(event.clientY < rect.top + rect.height / 2 ? "before" : "after");
      } : undefined}
      onDrop={reorder ? (event) => {
        if (!event.dataTransfer.types.includes(PENDING_STEER_DND_MIME)) return;
        event.preventDefault();
        reorder.onDrop();
      } : undefined}
    >
      {reorder ? (
        <SmartTooltip forceEnabled side="left" content={{ label: "Reorder", description: "Drag to change when this message is sent, or focus and use the arrow keys." }}>
          <button
            type="button"
            ref={reorder.handleRef}
            draggable
            data-testid="pending-steer-reorder-handle"
            aria-label={`Reorder queued message, position ${reorder.index + 1} of ${reorder.count}`}
            aria-keyshortcuts="ArrowUp ArrowDown Home End"
            className="-ml-1 inline-flex h-4 w-3.5 shrink-0 cursor-grab items-center justify-center rounded text-fg/30 hover:text-fg/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--chat-accent)]/40 active:cursor-grabbing"
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(PENDING_STEER_DND_MIME, steer.steerId);
              if (rowRef.current) event.dataTransfer.setDragImage(rowRef.current, 12, 12);
              reorder.onDragStart();
            }}
            onDragEnd={reorder.onDragEnd}
            onKeyDown={(event) => {
              const target = event.key === "ArrowUp" ? reorder.index - 1
                : event.key === "ArrowDown" ? reorder.index + 1
                  : event.key === "Home" ? 0
                    : event.key === "End" ? reorder.count - 1
                      : null;
              if (target == null) return;
              event.preventDefault();
              if (target < 0 || target >= reorder.count || target === reorder.index) return;
              reorder.onMove(target);
            }}
          >
            <DotsSixVertical size={11} weight="bold" />
          </button>
        </SmartTooltip>
      ) : (
        <Clock size={12} weight="bold" className="shrink-0 text-fg/30" aria-hidden />
      )}
      <div className="flex-1 min-w-0">
        {/* The hint sits on the text: the status tag hides under the actions on hover. */}
        <SmartTooltip forceEnabled content={{ label: statusLabel, description: statusHint }} wrapperStyle={{ display: "flex", minWidth: 0 }}>
          <div className="min-w-0 flex-1 truncate text-[length:calc(var(--chat-font-size)*12.5/14)] leading-[1.5] text-fg/80">
            {steer.text}
          </div>
        </SmartTooltip>
        {attachmentTray}
      </div>
      <span
        data-testid="pending-steer-status"
        className="shrink-0 rounded-full bg-fg/[0.05] px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/45 [@media(hover:hover)]:group-hover:hidden [@media(hover:hover)]:group-focus-within:hidden"
      >
        {statusLabel}
      </span>
      {/* Hidden until hover ONLY where hovering exists. A touch pointer never
          hovers, so gating on `opacity-0` alone left every queued-message
          control invisible on mobile and ADE Web. Both rules sit inside the
          same media query and `group-hover` outranks the base class on
          specificity, so the reveal never depends on stylesheet order. With a
          pointer the actions sit over the status tag, which hides on hover, so
          every tag lines up at the row's right edge. */}
      <div
        data-testid="pending-steer-actions"
        className="flex shrink-0 items-center gap-0.5 transition-opacity [@media(hover:hover)]:absolute [@media(hover:hover)]:right-2 [@media(hover:hover)]:top-1/2 [@media(hover:hover)]:-translate-y-1/2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100"
      >
          {onSendNow ? (
            <SmartTooltip forceEnabled content={{ label: "Send during turn", description: `${capability.agentLabel} picks this up after the current tool step, before continuing.` }}>
              <button
                type="button"
                onClick={onSendNow}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-fg/30 hover:bg-[var(--chat-accent)]/12 hover:text-[var(--chat-accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--chat-accent)]/40"
                aria-label="Send during turn"
              >
                <ArrowBendDownRight size={11} weight="bold" />
              </button>
            </SmartTooltip>
          ) : null}
          {onInterrupt ? (
            <SmartTooltip
              forceEnabled
              content={{
                label: interruptCopy.label,
                description: capability.interruptContinues
                  ? `Stop the current ${capability.agentLabel} turn and continue this thread with this message.`
                  : `Stop ${capability.agentLabel}'s current model step and redirect it to this message now.`,
              }}
            >
              <button
                type="button"
                onClick={onInterrupt}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-fg/30 hover:bg-amber-500/12 hover:text-amber-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400/40"
                aria-label={interruptCopy.label}
              >
                <Lightning size={11} weight="fill" />
              </button>
            </SmartTooltip>
          ) : null}
          <SmartTooltip forceEnabled content={{ label: "Edit queued message", description: "Move this message back to the composer so you can edit it and choose how to send it again." }}>
            <button
              type="button"
              onClick={onEdit}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-fg/30 hover:bg-fg/[0.06] hover:text-fg/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--chat-accent)]/40"
              aria-label="Edit queued message"
            >
              <PencilSimple size={11} />
            </button>
          </SmartTooltip>
          <SmartTooltip forceEnabled content={{ label: "Remove queued message", description: "Remove this steer message from the queue without interrupting the active turn." }}>
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-fg/30 hover:bg-red-500/10 hover:text-red-400/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--chat-accent)]/40"
              aria-label="Remove queued message"
            >
              <X size={11} weight="bold" />
            </button>
          </SmartTooltip>
      </div>
    </div>
  );
}

/**
 * Active-turn send affordance modeled on Claude Code: the caret selects the
 * delivery mode, while the primary button and Enter execute that mode. All
 * controls carry force-enabled tooltips so hover explains the action.
 */
export type ActiveTurnSendCapability = {
  /** Modes this provider can honor, in menu order. */
  modes: readonly ActiveTurnSendMode[];
  /** Pre-selected mode for a fresh session on this provider. */
  defaultMode: ActiveTurnSendMode;
  /** Agent name used in the mode descriptions. */
  agentLabel: string;
  /**
   * True when interrupting continues the same thread rather than injecting
   * into the live turn — the label says "continue" instead of "send".
   */
  interruptContinues: boolean;
};

/**
 * The copy layer over the canonical `ACTIVE_TURN_DISPATCH_MODES` table in
 * `shared/types/chat.ts`. Modes and default come from there; only the labels
 * are decided here. Cursor's interrupt continues the same thread (cancel +
 * resend on the same agent) rather than injecting into the live run, so its
 * button says "continue".
 *
 * `liveRedirectOnly` is the CTO identity session: the host rewrites a queued
 * delivery on that session into the provider's first non-queue mode, so
 * offering "queue" here would promise a wait the backend never honors. Hiding
 * it is presentation only — the table itself is untouched.
 */
export function activeTurnSendModesForProvider(
  provider: string | undefined,
  options?: { liveRedirectOnly?: boolean },
): ActiveTurnSendCapability {
  const providerModes = activeTurnDispatchModes(provider);
  const liveRedirectModes = providerModes.filter((mode) => mode !== "queue");
  // Every CTO-eligible provider has at least one live-redirect mode, so the
  // filtered list is never empty there. If some other provider ever reaches
  // this path queue-only, keep its real menu rather than render nothing.
  const modes = options?.liveRedirectOnly && liveRedirectModes.length > 0
    ? liveRedirectModes
    : providerModes;
  const providerDefault = defaultActiveTurnDispatchMode(provider);
  return {
    modes,
    defaultMode: modes.includes(providerDefault) ? providerDefault : modes[0] ?? providerDefault,
    agentLabel: providerDisplayLabel(provider, "the agent"),
    interruptContinues: activeTurnInterruptContinues(provider),
  };
}

/**
 * What the staged-message strip offers, plus — when the provider has no
 * active-turn delivery at all — why waiting is the only option. The unsupported
 * half reads `capability.modes` (the shared per-provider table) rather than the
 * wired handlers, so a Droid chat says Droid cannot take a message mid-turn
 * while a Claude or Codex chat whose handler is merely unwired makes no such
 * claim.
 *
 * Never mentions hovering: the controls are always visible on a touch pointer,
 * where an instruction to hover is simply wrong.
 */
function stagedSteerHint(args: {
  capability: ActiveTurnSendCapability;
  canSendNow: boolean;
  canInterrupt: boolean;
  canReorder?: boolean;
  /** Why some staged messages cannot be sent during the turn, when any cannot. */
  inlineBlockedReason?: string | null;
}): string {
  const actions = [
    ...(args.canSendNow ? ["send during the turn"] : []),
    ...(args.canInterrupt ? ["interrupt with this message"] : []),
    ...(args.canReorder ? ["drag to reorder"] : []),
    "edit",
    "remove",
  ];
  const list = `${actions.slice(0, -1).join(", ")} or ${actions[actions.length - 1]}`;
  const sentence = `${list.charAt(0).toUpperCase()}${list.slice(1)}.`;
  if (args.inlineBlockedReason) return `${sentence} ${args.inlineBlockedReason}`;
  if (args.capability.modes.some((mode) => mode !== "queue")) return sentence;
  return `${sentence} ${args.capability.agentLabel} cannot take a message mid-turn, so this one waits for the turn to end.`;
}

function activeTurnSendCopy(
  mode: ActiveTurnSendMode,
  capability: ActiveTurnSendCapability,
): { label: string; description: string } {
  if (mode === "inline") {
    return { label: "Send during turn", description: "After the current tool step." };
  }
  if (mode === "queue") {
    return { label: "Send after turn", description: "When this turn finishes." };
  }
  // Cursor's interrupt cancels the run; Claude's keeps slow tools running.
  return capability.interruptContinues
    ? { label: "Interrupt & continue", description: `Stop and redirect ${capability.agentLabel} now.` }
    : { label: "Interrupt & send", description: `Redirect ${capability.agentLabel} now.` };
}

function ActiveTurnSendIcon({ mode, size = 14 }: { mode: ActiveTurnSendMode; size?: number }) {
  if (mode === "interrupt") return <Lightning size={size} weight="fill" />;
  if (mode === "queue") return <Clock size={size} weight="bold" />;
  return <ArrowBendDownRight size={size} weight="bold" />;
}

function useComposerSplitMenu(menuSelector: string) {
  const [menuOpen, setMenuOpen] = useState(false);
  const caretRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const handleDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (caretRef.current?.contains(target as Node)) return;
      if (target?.closest?.(menuSelector)) return;
      setMenuOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", handleDown);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleDown);
      window.removeEventListener("keydown", handleKey);
    };
  }, [menuOpen, menuSelector]);
  return { caretRef, menuOpen, setMenuOpen };
}

/** A composer menu whose top edge would land closer than this to the window's top opens below its anchor instead. */
const COMPOSER_MENU_VIEWPORT_PAD = 8;
/** `fixedMenuAboveAnchorStyle`'s gap between the anchor and the menu. */
const COMPOSER_MENU_GAP = 8;

/**
 * One of the composer's own menus (More controls, Send and Stop options,
 * scheduling), fixed to its trigger. It opens above, and below instead when
 * its top would be cut off by the window and there is more room below (the
 * quick prompt pop-up puts the box at the top of its window). The side is
 * worked out again from the anchor and the menu's height at every placement
 * (each render, and a window resize), after layout and before paint, as
 * `PermissionModePicker` and `AnchoredMenu` do, so a box low in a DAEX window
 * keeps its menus above and a menu flipped below goes back once there is room.
 */
function ComposerFixedMenu({ anchor, style, children, ...rest }: React.HTMLAttributes<HTMLDivElement> & { anchor: HTMLElement }) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [below, setBelow] = useState(false);
  const [placement, setPlacement] = useState(0);
  useEffect(() => {
    const onResize = () => setPlacement((count) => count + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // At each placement (its content drawn again, a resize) the anchor and the
  // menu's height are read where they are now.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = anchor.getBoundingClientRect();
    const topIfAbove = rect.top - COMPOSER_MENU_GAP - menu.getBoundingClientRect().height;
    setBelow(topIfAbove < COMPOSER_MENU_VIEWPORT_PAD && window.innerHeight - rect.bottom > rect.top);
  }, [anchor, children, placement]);
  return (
    <div
      ref={menuRef}
      {...rest}
      style={{
        ...fixedMenuAboveAnchorStyle(anchor.getBoundingClientRect(), { width: COMPOSER_COMPACT_MENU_WIDTH, align: "end", gap: COMPOSER_MENU_GAP, below }),
        ...style,
      }}
    >
      {children}
    </div>
  );
}


function ActiveTurnSendButton({
  enabled,
  mode,
  capability,
  allowInline,
  allowInterrupt,
  inlineBlockedReason,
  onModeChange,
  onSend,
}: {
  enabled: boolean;
  mode: ActiveTurnSendMode;
  capability: ActiveTurnSendCapability;
  allowInline: boolean;
  allowInterrupt: boolean;
  /** Why "Send during turn" is withheld for this draft, shown in the menu. */
  inlineBlockedReason?: string | null;
  onModeChange: (mode: ActiveTurnSendMode) => void;
  onSend: () => void;
}) {
  const { caretRef, menuOpen, setMenuOpen } = useComposerSplitMenu("[data-active-send-menu]");
  const selectedCopy = activeTurnSendCopy(mode, capability);
  // The table says what the provider can do; the wired handlers say what this
  // pane can dispatch right now (they follow the *session's* provider, which
  // differs from `capability` while a model for another provider is picked
  // mid-turn). Only offer a mode both agree on, so the menu can never select a
  // dispatch that has nowhere to go.
  const offeredModes = capability.modes.filter((option) => (
    (option !== "interrupt" || allowInterrupt) && (option !== "inline" || allowInline)
  ));

  return (
    <div className="relative inline-flex items-center">
      <div data-send-control="" className="inline-flex items-center overflow-hidden rounded-full">
        <SmartTooltip
          forceEnabled
          content={{
            label: selectedCopy.label,
            description: selectedCopy.description,
            ...(inlineBlockedReason ? { effect: inlineBlockedReason } : {}),
          }}
        >
          <button
            data-send-part=""
            type="button"
            disabled={!enabled}
            onClick={onSend}
            aria-label={selectedCopy.label}
            className={cn(
              "inline-flex h-7 items-center justify-center gap-1 rounded-l-full pl-2.5 pr-2 transition-all",
              enabled
                ? "bg-white/90 text-zinc-900 hover:bg-white"
                : "cursor-not-allowed bg-fg/[0.06] text-muted-fg/20",
            )}
          >
            <ActiveTurnSendIcon mode={mode} />
          </button>
        </SmartTooltip>
        <SmartTooltip
          forceEnabled
          content={{
            label: "More send options",
            description: `Choose how the next message should reach ${capability.agentLabel} during this turn.`,
          }}
        >
          <button
            data-send-part=""
            ref={caretRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="More send options"
            onClick={() => setMenuOpen((current) => !current)}
            className={cn(
              "inline-flex h-7 items-center justify-center border-l pl-1 pr-1.5 transition-all",
              // With nothing to send the caret matches its dim send half: a
              // bright white dropdown would outshine Stop, the one live action.
              enabled
                ? "border-zinc-900/15 bg-white/90 text-zinc-900 hover:bg-white"
                : "border-fg/[0.06] bg-fg/[0.06] text-muted-fg/55 hover:bg-fg/[0.10] hover:text-fg/80",
            )}
          >
            <CaretDown
              size={11}
              weight="bold"
              className={cn("transition-transform duration-150", menuOpen && "rotate-180")}
            />
          </button>
        </SmartTooltip>
      </div>
      {menuOpen && caretRef.current
        ? (
          <ViewportOverlayPortal layer="popover">
            <ComposerFixedMenu
              data-active-send-menu
              role="menu"
              aria-label="Send options"
              className={cn("pointer-events-auto absolute overflow-hidden", POPOVER_SURFACE_CLASS)}
              anchor={caretRef.current}
            >
              {offeredModes.map((option, index) => {
                const copy = activeTurnSendCopy(option, capability);
                const selected = option === mode;
                return (
                  <button
                    key={option}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => {
                      onModeChange(option);
                      setMenuOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-start gap-2 px-2.5 py-2 text-left transition-colors hover:bg-fg/[0.05]",
                      index > 0 && "border-t border-fg/[0.05]",
                      option === "interrupt" && "hover:bg-amber-500/[0.08]",
                    )}
                  >
                    <span className={cn(
                      "mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-fg/45",
                      option === "interrupt" && "text-amber-400/80",
                    )}>
                      <ActiveTurnSendIcon mode={option} size={13} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[length:calc(var(--chat-font-size)*10/14)] font-medium text-fg/85">
                        {copy.label}
                      </span>
                      <span className="mt-0.5 block text-[length:calc(var(--chat-font-size)*8/14)] leading-[1.25] text-fg/40">
                        {copy.description}
                      </span>
                    </span>
                    <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--chat-accent)]">
                      {selected ? <Check size={11} weight="bold" /> : null}
                    </span>
                  </button>
                );
              })}
              {inlineBlockedReason ? (
                <div className="border-t border-fg/[0.05] px-2.5 py-2 text-[length:calc(var(--chat-font-size)*8/14)] leading-[1.25] text-fg/40">
                  {inlineBlockedReason}
                </div>
              ) : null}
            </ComposerFixedMenu>
          </ViewportOverlayPortal>
          )
        : null}
    </div>
  );
}

const ACTIVE_TURN_STOP_MODES = AGENT_CHAT_STOP_MODES;

function ActiveTurnStopButton({
  mode,
  allowQueueChoice,
  backgroundJobCount,
  childChatCount = 0,
  provider = null,
  onModeChange,
  onStop,
}: {
  mode: AgentChatStopMode;
  allowQueueChoice: boolean;
  backgroundJobCount: number;
  /** Spawned chats of this chat that are working right now. */
  childChatCount?: number;
  provider?: string | null;
  onModeChange: (mode: AgentChatStopMode) => void;
  onStop: () => void;
}) {
  const { caretRef, menuOpen, setMenuOpen } = useComposerSplitMenu("[data-active-stop-menu]");
  const selectedCopy = chatStopModeCopy(mode, backgroundJobCount, childChatCount);
  // The child-chat choices only appear while there is a child chat to stop.
  const visibleModes = ACTIVE_TURN_STOP_MODES.filter((option) => childChatCount > 0 || !stopModeStopsChildren(option));

  if (!allowQueueChoice) {
    return (
      <SmartTooltip forceEnabled content={{ label: "Stop active turn", description: "Interrupt only the current model turn for this chat.", shortcut: `${modifierKeyLabel}+.` }}>
        <button
          type="button"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-red-500/25 bg-red-500/[0.08] text-red-400/80 transition-all hover:border-red-500/40 hover:bg-red-500/[0.14] hover:text-red-400"
          aria-label="Stop active turn"
          onClick={onStop}
        >
          <Square size={9} weight="fill" />
        </button>
      </SmartTooltip>
    );
  }

  return (
    <div className="relative inline-flex items-center">
      <div className="inline-flex items-center overflow-hidden rounded-lg border border-red-500/25 bg-red-500/[0.08]">
        <SmartTooltip forceEnabled content={{ label: selectedCopy.label, description: selectedCopy.description, shortcut: `${modifierKeyLabel}+.` }}>
          <button
            type="button"
            className="inline-flex h-7 items-center justify-center px-2 text-red-400/80 transition-all hover:bg-red-500/[0.12] hover:text-red-400"
            aria-label="Stop active turn"
            aria-description={selectedCopy.label}
            onClick={onStop}
          >
            <Square size={9} weight="fill" />
          </button>
        </SmartTooltip>
        {/* Off while the menu is open: it would sit on top of the menu's last rows. */}
        <SmartTooltip forceEnabled={!menuOpen} content={{ label: "More stop options", description: "Choose what else stops with the turn: queued messages, background jobs, child chats." }}>
          <button
            ref={caretRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="More stop options"
            onClick={() => setMenuOpen((current) => !current)}
            className="inline-flex h-7 items-center justify-center border-l border-red-500/20 pl-1 pr-1.5 text-red-400/70 transition-all hover:bg-red-500/[0.12] hover:text-red-400"
          >
            <CaretDown size={10} weight="bold" className={cn("transition-transform duration-150", menuOpen && "rotate-180")} />
          </button>
        </SmartTooltip>
      </div>
      {menuOpen && caretRef.current
        ? (
          <ViewportOverlayPortal layer="popover">
            <ComposerFixedMenu
              data-active-stop-menu
              role="menu"
              aria-label="Stop options"
              className={cn("pointer-events-auto absolute overflow-hidden", POPOVER_SURFACE_CLASS)}
              anchor={caretRef.current}
            >
              {visibleModes.map((option, index) => {
                const copy = chatStopModeCopy(option, backgroundJobCount, childChatCount);
                const selected = option === mode;
                const support = providerStopModeSupport(provider, option);
                return (
                  <button
                    key={option}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    aria-disabled={!support.supported}
                    disabled={!support.supported}
                    title={support.supported ? undefined : support.reason}
                    onClick={() => {
                      if (!support.supported) return;
                      onModeChange(option);
                      setMenuOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-start gap-2 px-2.5 py-2 text-left transition-colors",
                      support.supported ? "hover:bg-red-500/[0.08]" : "cursor-not-allowed opacity-45",
                      index > 0 && "border-t border-fg/[0.05]",
                    )}
                  >
                    <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-red-400/75">
                      {stopModeClearsQueue(option) ? <Trash size={12} weight="bold" /> : <Square size={9} weight="fill" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[length:calc(var(--chat-font-size)*10/14)] font-medium text-fg/85">{copy.label}</span>
                      <span className="mt-0.5 block text-[length:calc(var(--chat-font-size)*8/14)] leading-[1.25] text-fg/40">
                        {support.supported ? copy.description : support.reason}
                      </span>
                    </span>
                    <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-red-400">
                      {selected ? <Check size={11} weight="bold" /> : null}
                    </span>
                  </button>
                );
              })}
            </ComposerFixedMenu>
          </ViewportOverlayPortal>
          )
        : null}
    </div>
  );
}

function JiraIssueSelectModal({
  open,
  pin,
  selectedIssue,
  onOpenChange,
  onSelectIssue,
  onRemoveIssue,
}: {
  open: boolean;
  pin: OpenProjectBinding | null;
  selectedIssue: LaneJiraIssue | null;
  onOpenChange: (open: boolean) => void;
  onSelectIssue: (issue: LaneJiraIssue) => void;
  onRemoveIssue: (issue: LaneJiraIssue) => void;
}) {
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [issues, setIssues] = useState<LaneJiraIssue[]>([]);
  const [siteLabel, setSiteLabel] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const jira = window.ade?.jira;
          if (!jira?.getConnectionStatus || !jira.listIssues) {
            throw new Error(`Jira is not available in this ${BRAND.NAME} window.`);
          }
          const status = await jira.getConnectionStatus(pinRef.current);
          if (!status.connected || !status.siteUrl) {
            throw new Error(status.error?.message ?? "Connect Jira in Settings to attach an issue.");
          }
          const page = await withChatPin(pinRef.current, (chatPin) => jira.listIssues({
            state: "all",
            query: query || undefined,
            limit: 50,
          }, chatPin));
          if (cancelled) return;
          setSiteLabel(new URL(status.siteUrl).host);
          setIssues(page.issues
            .map((issue) => jiraIssueToLaneIssue(issue, status.siteUrl!))
            .filter((issue): issue is LaneJiraIssue => issue != null));
        } catch (cause) {
          if (cancelled) return;
          setError(cause instanceof Error ? cause.message : "Jira request failed.");
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, query ? 250 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, pinKey, query, refreshKey]);

  return (
    <LinearPaneModal
      open={open}
      ariaLabel="Attach Jira issue"
      loading={loading}
      brand={{
        surface: JIRA_BRAND.surface,
        surfaceHover: JIRA_BRAND.surfaceHover,
        accent: JIRA_BRAND.primaryBright,
        border: JIRA_BRAND.border,
      }}
      mark={<JiraMark size={14} />}
      headerTitle="Jira"
      headerSubtitle={siteLabel ?? "Select an issue"}
      refreshTitle="Refresh Jira issues"
      closeTitle="Close Jira issues"
      onRefresh={() => setRefreshKey((value) => value + 1)}
      onClose={() => onOpenChange(false)}
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0 border-b border-[color:var(--kit-rule)] p-3">
          <label className="kit-input flex items-center gap-2 px-2">
            <MagnifyingGlass size={13} className="shrink-0 text-[color:var(--kit-text-3)]" />
            <input
              aria-label="Search Jira issues"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none placeholder:text-[color:var(--kit-text-3)]"
              placeholder="Search Jira issues…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {error ? (
            <Banner layout="inline" model={{
              id: "chat-jira-issue-picker-error",
              tone: "error",
              title: "Couldn't load Jira issues",
              detail: error,
              actions: [{ label: "Retry", onClick: () => setRefreshKey((value) => value + 1) }],
            }} />
          ) : loading && issues.length === 0 ? (
            <div className="flex items-center gap-2 p-3 text-[12px] text-[color:var(--kit-text-3)]">
              <CircleNotch size={13} className="animate-spin" /> Loading Jira issues…
            </div>
          ) : issues.length === 0 ? (
            <p className="p-3 text-[12px] text-[color:var(--kit-text-3)]">No Jira issues match.</p>
          ) : (
            issues.map((issue) => {
              const attached = selectedIssue?.id === issue.id;
              return (
                <div key={issue.id} className="kit-row flex items-center gap-2 !items-start !py-2">
                  <span className="mt-[2px]"><JiraStatusIcon category={issue.statusCategory} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block line-clamp-2 text-[12.5px] leading-snug text-fg/90">{issue.title}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[color:var(--kit-text-3)]">
                      <span className="kit-num">{issue.key}</span>
                      <span>·</span>
                      <span>{issue.statusName}</span>
                    </span>
                  </span>
                  <button
                    type="button"
                    className="kit-btn kit-btn-ghost shrink-0"
                    aria-label={`${attached ? "Detach" : "Attach"} ${issue.key}`}
                    onClick={() => {
                      if (attached) onRemoveIssue(issue);
                      else {
                        onSelectIssue(issue);
                        onOpenChange(false);
                      }
                    }}
                  >
                    {attached ? "Detach" : "Attach"}
                  </button>
                </div>
              );
            })
          )}
        </div>
        {loading && issues.length > 0 ? (
          <div className="flex shrink-0 items-center gap-2 border-t border-[color:var(--kit-rule)] px-3 py-1.5 text-[11px] text-[color:var(--kit-text-3)]">
            <CircleNotch size={12} className="animate-spin" /> Updating Jira issues…
          </div>
        ) : null}
      </div>
    </LinearPaneModal>
  );
}

/**
 * The next-prompt suggestion in the empty composer: one line, cut with an
 * ellipsis, so a long suggestion never makes the prompt box taller.
 */
function PromptSuggestionHint({ text }: { text: string }) {
  return (
    <div
      className="pointer-events-none absolute inset-x-4 top-2.5 flex min-w-0 items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.6] text-muted-fg/40"
      data-chat-prompt-suggestion=""
    >
      <span className="min-w-0 truncate">{text}</span>
      <kbd className="shrink-0 rounded-[4px] border border-border/60 px-1 font-sans text-[10px] leading-[1.5] text-muted-fg/45">Tab</kbd>
    </div>
  );
}

/** Scripts written without spaces between words. */
const UNSPACED_SCRIPT = "[\\p{Script_Extensions=Han}\\p{Script_Extensions=Hiragana}\\p{Script_Extensions=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}]";
const ENDS_UNSPACED = new RegExp(`${UNSPACED_SCRIPT}$`, "u");
const STARTS_UNSPACED = new RegExp(`^${UNSPACED_SCRIPT}`, "u");

/** Dictated text with the spaces its neighbors need: none beside whitespace, or between characters of an unspaced script. */
function spaceDictatedText(before: string, insertion: string, after: string): string {
  const leading = before.length > 0 && !/\s$/.test(before) && !(ENDS_UNSPACED.test(before) && STARTS_UNSPACED.test(insertion));
  const trailing = after.length > 0 && !/^\s/.test(after) && !(ENDS_UNSPACED.test(insertion) && STARTS_UNSPACED.test(after));
  return `${leading ? " " : ""}${insertion}${trailing ? " " : ""}`;
}

/** Normalizes Windows/legacy clipboard newlines to `\n` before DOM or textarea insertion. */
function normalizeComposerNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function AgentChatComposerImpl({
  surfaceMode = "standard",
  surfaceProfile = "standard",
  layoutVariant = "standard",
  composerMaxHeightPx = null,
  isActive = false,
  shouldAutofocus = isActive,
  caretToEndRequest = 0,
  focusRequest = 0,
  browserTabInsertRequest = null,
  threadComments = EMPTY_THREAD_COMMENTS,
  threadCommentsSessionId = null,
  threadCommentsPin = null,
  onJumpToThreadComment,
  sdkSlashCommands = [],
  modelId,
  modelEmptyLabel,
  activeHarnessPresetId = null,
  launchAccountId = null,
  launchAccountDisabled = false,
  onLaunchAccountChange,
  availableModelIds,
  mentionModelIds,
  constrainModelSelection = false,
  skipRuntimeCatalogFilter = false,
  cursorAvailabilityMode,
  modelUnavailableMessage,
  providerAuthStatus,
  providerRuntimeMissing,
  allowCliOnlyModels = false,
  offersAdeFreeModels = false,
  adeFreeModelsBlockedInChat = false,
  openCodeAssumed = false,
  listsHarnessPresets = true,
  onOpenHarnessSettings,
  reasoningEffort,
  effectiveReasoningEffort,
  fastMode = false,
  fastTier = null,
  codexDaybreak = false,
  onCodexDaybreakChange,
  /** False locks Fast for this account: no Fast selection; a try calls `onFastModeLocked`. */
  fastModeAllowed = true,
  onFastModeLocked,
  effectiveFastTier = null,
  cursorCloudServiceTier = null,
  usageViewModel = null,
  compactionPulse = false,
  onCompactContext,
  compactSessionProvider,
  draft,
  draftStore,
  promptHistory = [],
  onPromptHistoryNavigate,
  attachments,
  attachmentDraftIds,
  annotationHandlers,
  composerMachineBinding = null,
  composerMachineLabel = null,
  scheduledSendContext = null,
  machineChipAction = null,
  laneMove = null,
  cursorRuntime = null,
  modelRuntimePin = null,
  catalogScopeKey,
  attachmentPersistenceUnavailableReason = null,
  onUseThisComputer,
  contextAttachments = [],
  allowAttachmentOnlySubmit = false,
  pinnedLinearIssue = null,
  pendingInput,
  pendingInputQueue,
  onSelectPendingInput,
  approvalResponding,
  pendingInputError,
  turnActive,
  sendOnEnter,
  busy,
  sessionProvider,
  interactionMode,
  claudePermissionMode,
  codexApprovalPolicy,
  codexSandbox,
  codexConfigSource,
  opencodePermissionMode,
  droidPermissionMode,
  copilotPermissionMode = "ask",
  onCopilotPermissionModeChange,
  copilotContextTier = "default",
  onCopilotContextTierChange,
  copilotAutoTier = null,
  copilotAutoTierPending = false,
  onCopilotAutoTierChange,
  devinPermissionMode,
  devinPermissionSurface = "chat",
  onDevinPermissionModeChange,
  musePermissionMode,
  cursorModeSnapshot,
  iosElementContextItems = [],
  appControlContextItems = [],
  builtInBrowserContextItems = [],
  modelSelectionLocked = false,
  effortSelectionLocked,
  modelPickerOpenRequestKey,
  onModelPickerOpenRequestHandled,
  onOpenModelPickerRequest,
  permissionModeLocked = false,
  permissionModeLockReason = null,
  hideNativeControls = false,
  hideModelControls = false,
  messagePlaceholder,
  inputLockMessage,
  onModelChange,
  onReasoningEffortChange,
  onFastModeChange,
  onCursorCloudServiceTierChange,
  onDraftChange,
  mentionLabels,
  onMentionLabelChange,
  onClearDraft,
  onSubmit,
  onSubmitBlocked,
  onSubmitInBackground,
  backgroundLaunchBusy = false,
  backgroundLaunchLabel = "Background",
  onInterrupt,
  backgroundJobCount = 0,
  childChatCount = 0,
  onApproval,
  onImplementPlanInNewChat,
  planHandoffResponding,
  onAddAttachment,
  onRegisterDropTarget,
  onRemoveAttachment,
  onAddContextAttachment,
  onRemoveContextAttachment,
  onSearchAttachments,
  onSearchMentions,
  onSearchPullRequests,
  onInteractionModeChange,
  onClaudeModeChange,
  onClaudePermissionModeChange,
  onCodexPresetChange,
  onCodexApprovalPolicyChange,
  onCodexSandboxChange,
  onCodexConfigSourceChange,
  onOpenCodePermissionModeChange,
  onDroidPermissionModeChange,
  onMusePermissionModeChange,
  onCursorModeChange,
  onRemoveIosElementContext,
  onRemoveAppControlContext,
  onRemoveBuiltInBrowserContext,
  onClearEvents,
  promptSuggestion,
  onDismissPromptSuggestion,
  pendingSteers = [],
  onCancelSteer,
  onEditSteer,
  onDispatchSteerInline,
  onDispatchSteerInterrupt,
  onMoveSteer,
  onSendSteerNow,
  onSendSteerInterrupt,
  onOpenAiSettings,
  aboveComposerSlot,
  sendBlockedReason = null,
  onSendBlocked,
  sendBlockExempt,
  onOpenLinearSettings,
  launchPromptClipboardEnabled = false,
  launchPromptClipboardNoticeEnabled = true,
  onOpenLaunchPromptClipboardSettings,
  sessionId,
  sessionLaneId = null,
  parallelChatMode = false,
  onParallelChatModeChange,
  parallelModelSlots = [],
  parallelConfiguringIndex = null,
  onParallelConfiguringIndexChange,
  onParallelAddModel,
  onParallelRemoveModel,
  onParallelSlotModelChange,
  onParallelSlotReasoningChange,
  onParallelSlotFastModeChange,
  parallelLaunchBusy = false,
  parallelLaunchStatus = null,
  parallelControlSlot = null,
  parallelSlotExecutionModeOptions = [],
  parallelSlotExecutionMode = null,
  onParallelSlotExecutionModeChange,
  showParallelChatToggle = false,
  showIosSimulatorToggle = false,
  iosSimulatorOpen = false,
  onToggleIosSimulator,
  cloudLaunch = null,
  cloudSessionLinked = false,
  onSubmitToCloud,
  cursorCloudPanelAvailable = false,
  onToggleCursorCloudPanel,
  devinCloudPanelAvailable = false,
  onToggleDevinCloudPanel,
  devinCloudHandoffAvailable = false,
  onHandoffToDevinCloud,
  fixedModelLabel = null,
  modelAccessory = null,
  showAppControlToggle = false,
  appControlOpen = false,
  onToggleAppControl,
  chatHasMessages = false,
}: {
  surfaceMode?: ChatSurfaceMode;
  /**
   * Which chat surface this composer belongs to. `persistent_identity` is the
   * CTO: a steer-only session whose host redirects a queued delivery into the
   * live turn, so the composer must not offer "queue" as a choice.
   */
  surfaceProfile?: ChatSurfaceProfile;
  layoutVariant?: "standard" | "grid-tile";
  composerMaxHeightPx?: number | null;
  isActive?: boolean;
  shouldAutofocus?: boolean;
  /**
   * Bumped when something outside the composer adds to the draft for the user
   * to keep typing after (an "Add to chat" quote). Each new value focuses the
   * editor with the caret at the very end, after the added chip.
   */
  caretToEndRequest?: number;
  /** Each new value focuses the composer, leaving its draft and caret alone. */
  focusRequest?: number;
  /**
   * A browser tab attached from the Browser panel ("Attach to chat"). Each new
   * `id` inserts the tab's `<ade-browser-tab>` token as a chip at the caret the
   * user last left in the composer, then focuses it after the chip.
   */
  browserTabInsertRequest?: { id: number; token: string } | null;
  /** The chat's pending thread comments; the ones marked for send go with the next message. */
  threadComments?: readonly ChatThreadComment[];
  threadCommentsSessionId?: string | null;
  threadCommentsPin?: OpenProjectBinding | null;
  onJumpToThreadComment?: (comment: ChatThreadComment) => void;
  sdkSlashCommands?: AgentChatSlashCommand[];
  modelId: string;
  /** The model picker's label while `modelId` is empty (see `ModelPicker.emptyLabel`). */
  modelEmptyLabel?: string;
  /**
   * The saved harness preset this chat launched from, when there is one. The
   * model trigger then shows the preset's logo and name instead of the model's
   * — the preset is what the user chose, and it names the model, the effort and
   * the permission mode at once. The model id stays in the trigger's tooltip.
   */
  activeHarnessPresetId?: string | null;
  /**
   * The provider account the next launch runs on (Claude and Codex only),
   * chosen from the composer's ⋯ menu. Absent/null means the machine picks its
   * default, exactly what every launch did before the choice existed.
   */
  launchAccountId?: string | null;
  /**
   * The launch already carries its own sign-in (a stored key, or a surface
   * that cannot send an account). Hide the choice and clear any old pick.
   */
  launchAccountDisabled?: boolean;
  /** Sets that account. Absent on surfaces that never choose one (a running chat). */
  onLaunchAccountChange?: (instanceId: string | null) => void;
  availableModelIds?: string[];
  /**
   * Every model a new chat could start on, for `@` model chips. Wider than
   * `availableModelIds`, which a running chat narrows to what it can switch to.
   */
  mentionModelIds?: string[];
  constrainModelSelection?: boolean;
  /** Passed to ModelPicker when the constrained allow-list belongs to a cloud catalog. */
  skipRuntimeCatalogFilter?: boolean;
  /** Overrides ModelPicker's Cursor mode filter (e.g. `"all"` for DAEX Cloud's `cursor/auto`). */
  cursorAvailabilityMode?: "chat" | "cli" | "all";
  modelUnavailableMessage?: string;
  providerAuthStatus?: Partial<Record<ProviderFamily, AuthStatus>>;
  /** Passed to the model pickers with `providerAuthStatus` (see ModelPicker). */
  providerRuntimeMissing?: Partial<Record<ProviderFamily, true>>;
  allowCliOnlyModels?: boolean;
  /** The model picker may offer ADE Free Models (a chat a person watches; see ModelPicker). */
  offersAdeFreeModels?: boolean;
  /** The chat reports to its parent: its picker shows ADE Free Models as unavailable (see ModelPicker). */
  adeFreeModelsBlockedInChat?: boolean;
  /** The chat runs where OpenCode is always there (a new chat on ADE Cloud; see ModelPicker). */
  openCodeAssumed?: boolean;
  /** False on a tracked-CLI launch, where a preset would be dropped anyway. */
  listsHarnessPresets?: boolean;
  /** Opens Settings › Providers › Custom from the Custom empty state. */
  onOpenHarnessSettings?: () => void;
  reasoningEffort: string | null;
  /**
   * The effort the reasoning control shows and a launch sends: the explicit
   * effort, else the one remembered for the model's family. The Fast chip
   * reads it, so it agrees with what a launch sends. Defaults to
   * `reasoningEffort`.
   */
  effectiveReasoningEffort?: string | null;
  fastMode?: boolean;
  /**
   * Whether this ADE account allows Fast at all. False never turns Fast on:
   * pressing a Fast chip in the picker calls `onFastModeLocked` instead.
   * Absent on older surfaces means allowed.
   */
  fastModeAllowed?: boolean;
  /** Ask to open Settings → Chat → Fast mode, with the "show me" ring on that row. */
  onFastModeLocked?: () => void;
  /** Fast's tier for the selected model ("ultrafast" on Codex models that offer it). */
  fastTier?: FastTier | null;
  /**
   * The tier the server last reported for this chat's Fast, when it has
   * reported one. Reaches the picker's selected row so a declined request is
   * visible; see `ModelListRow`.
   */
  effectiveFastTier?: string | null;
  cursorCloudServiceTier?: CursorCloudServiceTier | null;
  usageViewModel?: ContextUsageViewModel | null;
  compactionPulse?: boolean;
  /** Sends `/compact` without replacing the unsent draft. */
  onCompactContext?: () => void;
  /**
   * Provider of the open session. Compact must follow the live session, not the
   * model picker, so a Droid chat does not grow a compact control just because
   * Claude is selected for the next turn.
   */
  compactSessionProvider?: string | null;
  draft: string;
  /** Optional external draft store from `LiveDraftComposer` so children like `ComposerDrafts` can read/subscribe without taking raw `draft` as a prop. */
  draftStore?: Pick<ComposerDraftStore, "get" | "subscribe">;
  /** Chronological prompts from the selected chat, oldest first. */
  promptHistory?: readonly AgentChatPromptHistoryEntry[];
  /** Called when keyboard history selects a prompt so the transcript can follow it. */
  onPromptHistoryNavigate?: (entry: AgentChatPromptHistoryEntry | null) => void;
  attachments: AgentChatFileRef[];
  /**
   * Stable draft id of each attachment, parallel to `attachments`. An inline
   * chip is keyed by it, so a path change (a machine switch, a saved
   * annotation) updates the chip in place instead of deleting it. Missing or
   * out of step: chips fall back to the path.
   */
  attachmentDraftIds?: readonly string[];
  /**
   * Save an annotated image over the same attachment (same id, same spot),
   * and put it back to the picture it had before any annotation.
   */
  annotationHandlers?: ChatAttachmentAnnotationHandlers | null;
  /** Effective runtime owning this composer and its prompt stashes. */
  composerMachineBinding?: OpenProjectBinding | null;
  /**
   * Where the chat runs when its binding cannot say yet: an ADE Cloud launch
   * still being set up runs on its new computer, not on the tab's machine.
   */
  composerMachineLabel?: string | null;
  /** Makes the machine chip a host-owned control (the CTO's home machine). */
  machineChipAction?: ComposerMachineChipAction | null;
  /** The open chat's lane, which the machine chip can move to another computer. */
  laneMove?: LaneMoveSource | null;
  /** Cloud chats run on Cursor Cloud, not on this computer or a paired machine. */
  cursorRuntime?: "local" | "cloud" | null;
  /**
   * Machine whose model catalog this composer should show. Work always passes
   * the prompt-box / chat machine, including when it equals the global project
   * tab. `null` is only for surfaces with no composer machine.
   */
  modelRuntimePin?: OpenProjectBinding | null;
  /**
   * The machine bucket the model LIST was built from. Resolution must use the
   * same bucket: a draft whose runtime pin differs from the list's scope looked
   * up the static descriptor and lost the model's runtime reasoning tiers.
   */
  catalogScopeKey?: string;
  /** Fail-closed reason shown when the selected runtime cannot own new attachments. */
  attachmentPersistenceUnavailableReason?: string | null;
  /** Clears an unavailable draft machine without changing the project tab. */
  onUseThisComputer?: () => void;
  contextAttachments?: AgentChatContextAttachment[];
  allowAttachmentOnlySubmit?: boolean;
  pinnedLinearIssue?: LaneLinearIssue | null;
  pendingInput: PendingInputRequest | null;
  /**
   * Every blocking card waiting in this chat, in order. With more than one,
   * the composer lists them (who asks, what) and `onSelectPendingInput` opens
   * another; `pendingInput` is the open one.
   */
  pendingInputQueue?: readonly PendingInputStackEntry[];
  onSelectPendingInput?: (itemId: string) => void;
  approvalResponding?: boolean;
  /**
   * Why the open card's last answer did not go through, when the card shows
   * it itself (the connect and MCP server cards) instead of the chat's banner.
   */
  pendingInputError?: string | null;
  turnActive: boolean;
  sendOnEnter: boolean;
  busy: boolean;
  sessionProvider?: string;
  interactionMode?: AgentChatInteractionMode | null;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: "plan" | "ask" | "assisted" | "auto-edit" | "full-auto";
  onCopilotPermissionModeChange?: (mode: "plan" | "ask" | "assisted" | "auto-edit" | "full-auto") => void;
  copilotContextTier?: AgentChatCopilotContextTier;
  onCopilotContextTierChange?: (modelId: string, tier: AgentChatCopilotContextTier) => void;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  copilotAutoTierPending?: boolean;
  onCopilotAutoTierChange?: (tier: AgentChatCopilotAutoTier) => void;
  musePermissionMode?: AgentChatMusePermissionMode;
  /** Devin's own mode; the picker lists Devin's chat modes, or its terminal modes when `devinPermissionSurface` is "cli". */
  devinPermissionMode?: AgentChatDevinPermissionMode;
  devinPermissionSurface?: "chat" | "cli";
  onDevinPermissionModeChange?: (mode: AgentChatDevinPermissionMode) => void;
  cursorModeSnapshot?: AgentChatCursorModeSnapshot | null;
  executionMode?: AgentChatExecutionMode | null;
  computerUseSnapshot?: ComputerUseOwnerSnapshot | null;
  iosElementContextItems?: IosElementContextItem[];
  appControlContextItems?: AppControlContextItem[];
  builtInBrowserContextItems?: BuiltInBrowserContextItem[];
  executionModeOptions?: ExecutionModeOption[];
  modelSelectionLocked?: boolean;
  /** Effort's own lock; defaults to the model lock. A running turn locks the model, not effort. */
  effortSelectionLocked?: boolean;
  modelPickerOpenRequestKey?: number;
  onModelPickerOpenRequestHandled?: () => void;
  /** Open the model picker from outside the control (a quick slot). */
  onOpenModelPickerRequest?: () => void;
  permissionModeLocked?: boolean;
  /** Why the mode cannot change, shown on the locked control (a shared lane's rights). */
  permissionModeLockReason?: string | null;
  hideNativeControls?: boolean;
  /** Hide model, reasoning, and fast-mode controls when the host surface owns them. */
  hideModelControls?: boolean;
  messagePlaceholder?: string;
  inputLockMessage?: string | null;
  /** The lane this chat runs in. Lane quick slots follow it, not the sidebar. */
  sessionLaneId?: string | null;
  /**
   * `options` is the picker's own selection shape: fast mode, a Cursor Cloud
   * service tier, and — when the row came from the harnesses tab or from a
   * stored key's declared models — the brain that row names.
   * False when the pick is refused; `"pending"` while a question about it is
   * open (the pick then applies, or not, on the answer). `onApplied` runs
   * only when a `"pending"` pick is later applied after that answer.
   */
  onModelChange: (
    modelId: string,
    options?: ModelPickerSelection,
    onApplied?: () => void,
  ) => boolean | void | "pending";
  onReasoningEffortChange: (reasoningEffort: string | null) => void;
  onFastModeChange?: (enabled: boolean, tier?: FastTier) => void;
  /** Codex Daybreak for this chat (or draft): see `shared/codexDaybreak.ts`. */
  codexDaybreak?: boolean;
  /** Absent hides the Daybreak switch. */
  onCodexDaybreakChange?: (enabled: boolean) => void;
  onCursorCloudServiceTierChange?: (tier: CursorCloudServiceTier | null) => void;
  onDraftChange: (value: string, editIntent?: ComposerDraftEditIntent) => void;
  /** Persisted display labels keyed by their canonical mention token. */
  mentionLabels?: Record<string, string>;
  onMentionLabelChange?: (token: string, title: string) => void;
  onClearDraft?: () => void;
  onSubmit: () => void;
  onSubmitBlocked?: (message: string) => void;
  onSubmitInBackground?: () => void;
  backgroundLaunchBusy?: boolean;
  backgroundLaunchLabel?: string;
  onInterrupt: (mode?: AgentChatStopMode) => void;
  /** Live background job count for stop-menu labels. */
  backgroundJobCount?: number;
  /** This chat's spawned chats that are working now, for the Stop menu's child-chat choices. */
  childChatCount?: number;
  /**
   * Resolves `false` when the response could not be delivered. The answer card
   * stays open in that case, so a caller that cleared a draft to send it has to
   * be able to put it back.
   */
  onApproval: (
    decision: AgentChatApprovalDecision,
    responseText?: string | null,
    answers?: Record<string, string | string[]>,
  ) => void | Promise<boolean>;
  onImplementPlanInNewChat?: () => void;
  planHandoffResponding?: boolean;
  onAddAttachment: (attachment: AgentChatFileRef) => void;
  /** Register this composer's attachment pipeline with its larger chat shell. */
  onRegisterDropTarget?: (target: AgentChatAttachmentDropTarget | null) => void;
  onRemoveAttachment: (path: string) => void;
  onAddContextAttachment?: (attachment: AgentChatContextAttachment) => void;
  onRemoveContextAttachment?: (key: string) => void;
  onSearchAttachments: (query: string) => Promise<AgentChatFileRef[]>;
  /**
   * Entity @-mention suggestions (chats / lanes / terminals in the active
   * project). Omitted when the session has no bound runtime to ask.
   */
  onSearchMentions?: (query: string) => Promise<ChatMentionSuggestion[]>;
  onSearchPullRequests?: (query: string) => Promise<ComposerPrSuggestion[]>;
  onExecutionModeChange?: (mode: AgentChatExecutionMode) => void;
  onInteractionModeChange?: (mode: AgentChatInteractionMode) => void;
  onClaudeModeChange?: (mode: AgentChatClaudePermissionMode) => void;
  onClaudePermissionModeChange?: (mode: AgentChatClaudePermissionMode) => void;
  onCodexPresetChange?: (next: {
    codexApprovalPolicy: AgentChatCodexApprovalPolicy;
    codexSandbox: AgentChatCodexSandbox;
    codexConfigSource: AgentChatCodexConfigSource;
  }) => void;
  onCodexApprovalPolicyChange?: (policy: AgentChatCodexApprovalPolicy) => void;
  onCodexSandboxChange?: (sandbox: AgentChatCodexSandbox) => void;
  onCodexConfigSourceChange?: (source: AgentChatCodexConfigSource) => void;
  onOpenCodePermissionModeChange?: (mode: AgentChatOpenCodePermissionMode) => void;
  onDroidPermissionModeChange?: (mode: AgentChatDroidPermissionMode) => void;
  /** Muse's plan rung is an interaction mode plus `denyUnmatched`, so both travel in one change. */
  onMusePermissionModeChange?: (mode: AgentChatMusePermissionMode, interactionMode: AgentChatInteractionMode) => void;
  onCursorModeChange?: (modeId: string) => void;
  /** `null` hands the option back to Cursor's default. */
  onComputerUsePolicyChange?: (policy: unknown) => void;
  onRemoveIosElementContext?: (id: string) => void;
  onRemoveAppControlContext?: (id: string) => void;
  onRemoveBuiltInBrowserContext?: (id: string) => void;
  onClearEvents?: () => void;
  promptSuggestion?: string | null;
  /** Esc in the empty composer hides the suggestion until the next one. */
  onDismissPromptSuggestion?: () => void;
  chatHasMessages?: boolean;
  pendingSteers?: Array<{
    steerId: string;
    text: string;
    attachments: AgentChatFileRef[];
    contextAttachments: AgentChatContextAttachment[];
  }>;
  onCancelSteer?: (steerId: string) => void;
  onEditSteer?: (
    steerId: string,
    text: string,
    attachments: AgentChatFileRef[],
    contextAttachments: AgentChatContextAttachment[],
  ) => void;
  onDispatchSteerInline?: (steerId: string) => void;
  onDispatchSteerInterrupt?: (steerId: string) => void;
  /**
   * Moves a staged message to `toIndex`. Absent when the provider keeps its own
   * queue (see `queuedSteersCanReorder`). Rejects when the host refused, which
   * drops the optimistic order.
   */
  onMoveSteer?: (steerId: string, toIndex: number) => Promise<void>;
  /**
   * Active-turn split-button primary: submit the current draft and immediately
   * fold it into the running turn (Claude Code parity). Only supplied for
   * providers whose runtime can dispatch a queued steer into a live turn.
   */
  onSendSteerNow?: () => void;
  /**
   * Active-turn split-button option: submit the draft, then stop the current
   * turn and run it. On Cursor this is the default mode — the SDK has no
   * mid-run message API, so stopping and resending on the same thread is the
   * only way to redirect a live turn.
   */
  onSendSteerInterrupt?: () => void;
  onOpenAiSettings?: (family?: ProviderFamily) => void;
  /**
   * Shown above the prompt box while the box stays mounted and usable: the
   * sign-in strip or card for a provider signed out on the composer's machine.
   * It never hides what the person typed.
   */
  aboveComposerSlot?: React.ReactNode;
  /**
   * Send is off for this reason (the target can't take the message now, e.g.
   * its provider is not signed in). The typed text stays; Enter does nothing
   * and the Send button's tooltip says why. The reason itself shows above the
   * box.
   */
  sendBlockedReason?: string | null;
  /**
   * Called when the person presses Send or Enter while `sendBlockedReason`
   * holds Send off. Given, the Send button stays pressable (it still looks
   * off), so the press can bring back what explains the reason.
   */
  onSendBlocked?: () => void;
  /**
   * A draft this returns true for still sends while `sendBlockedReason` is
   * set: a local command that needs no provider (`/usage`, `/context`).
   */
  sendBlockExempt?: (text: string) => boolean;
  onOpenLinearSettings?: () => void;
  launchPromptClipboardEnabled?: boolean;
  launchPromptClipboardNoticeEnabled?: boolean;
  onOpenLaunchPromptClipboardSettings?: () => void;
  sessionId?: string | null;
  /**
   * Enables the "Scheduled send" row in the send menu. Carries the lane this
   * composer belongs to plus the lanes a new-chat schedule may start in;
   * absent (personal chats, embedders, a pane with no lane context) leaves the
   * row out entirely rather than offering a send that cannot be aimed.
   */
  scheduledSendContext?: {
    laneId: string | null;
    laneName: string | null;
    lanes: Array<{ id: string; name: string }>;
    machineName: string | null;
  } | null;
  parallelChatMode?: boolean;
  onParallelChatModeChange?: (enabled: boolean) => void;
  parallelModelSlots?: Array<{ modelId: string; reasoningEffort: string | null; fastMode?: boolean; fastTier?: FastTier | null }>;
  parallelConfiguringIndex?: number | null;
  onParallelConfiguringIndexChange?: (index: number | null) => void;
  onParallelAddModel?: () => void;
  onParallelRemoveModel?: (index: number) => void;
  onParallelSlotModelChange?: (
    index: number,
    modelId: string,
    options?: { fastMode: boolean },
  ) => void;
  onParallelSlotReasoningChange?: (index: number, effort: string | null) => void;
  onParallelSlotFastModeChange?: (index: number, enabled: boolean, tier?: FastTier) => void;
  parallelLaunchBusy?: boolean;
  parallelLaunchStatus?: string | null;
  parallelControlSlot?: ParallelComposerControlSlot | null;
  parallelSlotExecutionModeOptions?: ExecutionModeOption[];
  parallelSlotExecutionMode?: AgentChatExecutionMode | null;
  onParallelSlotExecutionModeChange?: (mode: AgentChatExecutionMode) => void;
  showParallelChatToggle?: boolean;
  showIosSimulatorToggle?: boolean;
  iosSimulatorOpen?: boolean;
  onToggleIosSimulator?: () => void;
  /** The cloud run the next send can target; see `ComposerCloudLaunch`. */
  cloudLaunch?: ComposerCloudLaunch | null;
  /**
   * Whether this chat is already bound to a cloud session (its agent is a
   * cloud session id, not the launchable-draft state). Linked replies ride
   * the ordinary submit path — they are not launches — so `cloudLaunch.canLaunch`
   * stays false; this prop exists only so send gating does not fall back to
   * the local-model readiness check, which a cloud-bound chat never needs.
   */
  cloudSessionLinked?: boolean;
  onSubmitToCloud?: (promptText: string) => Promise<boolean> | boolean;
  /** Whether the Cursor Cloud all-agents panel can be opened for this lane. */
  cursorCloudPanelAvailable?: boolean;
  onToggleCursorCloudPanel?: () => void;
  /** Whether the Devin Cloud sessions panel can be opened for this lane. */
  devinCloudPanelAvailable?: boolean;
  onToggleDevinCloudPanel?: () => void;
  devinCloudHandoffAvailable?: boolean;
  onHandoffToDevinCloud?: () => void;
  /**
   * The chat's model is fixed by where it runs (a Devin Cloud session keeps the
   * version it started with), so show it as a label instead of the picker.
   */
  fixedModelLabel?: string | null;
  /**
   * A small mark after the model and thinking-level controls (the chat's
   * fallback chain). The pane hands a stable element.
   */
  modelAccessory?: React.ReactNode;
  showAppControlToggle?: boolean;
  appControlOpen?: boolean;
  onToggleAppControl?: () => void;
}) {
  // The pane's chat API: the project chat domain, or the personal-chat adapter.
  const agentChatApi = useAgentChatApi();
  const agentChatApiRef = useRef(agentChatApi);
  agentChatApiRef.current = agentChatApi;
  // A chat with no project runs in ask mode or with full permission; planning
  // modes are a project-work affordance and are not offered there.
  const chatPaneScope = useChatPaneScope();
  const projectChatPane = chatPaneScope == null;
  const planningAllowed = projectChatPane;
  // Prompt stashes and Codex voice live in the project runtime; a scoped
  // (personal) pane has neither, so their controls and shortcuts are hidden.
  const draftsAvailable = projectChatPane;
  const withoutPlanning = useCallback(<T extends { icon?: string }>(options: T[]): T[] => (
    planningAllowed ? options : options.filter((option) => option.icon !== "plan")
  ), [planningAllowed]);
  const cloudCanLaunch = cloudLaunch?.canLaunch ?? false;
  const cloudModelReady = cloudLaunch?.modelReady ?? false;
  const cloudHasEligibleModels = cloudLaunch?.hasEligibleModels ?? true;
  const cloudModeActive = cloudLaunch?.active ?? false;
  const cloudTargetLabel = cloudLaunch ? CLOUD_LANE_LABELS[cloudLaunch.provider] : "the cloud";
  const cloudFileAttachmentsDelivered = cloudLaunch?.provider === "devin";
  // Cursor-only controls (the service-tier picker) key off this, so a Devin
  // cloud chat must not turn it on.
  const cursorCloudSessionActive = (cloudModeActive || cursorRuntime === "cloud") && cloudLaunch?.provider !== "devin";
  const draftsRef = useRef<ComposerDraftsHandle>(null);
  const draftsButtonEnabled = useRootAppStore((state) => state.draftsButtonEnabled);
  const [scheduleRequest, setScheduleRequest] = useState<
    { mode: "composer" } | { mode: "draft"; entry: DraftEntry } | null
  >(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [attachmentPickerOpen, setAttachmentPickerOpen] = useState(false);
  const [attachmentQuery, setAttachmentQuery] = useState("");
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [attachmentResults, setAttachmentResults] = useState<AgentChatFileRef[]>([]);
  /** The sentence of a file search that failed (a lane at rest needs its computer), shown instead of "No matching files". */
  const [attachmentSearchError, setAttachmentSearchError] = useState<string | null>(null);
  const [attachmentCursor, setAttachmentCursor] = useState(0);
  const [attachErrorState, setAttachErrorState] = useState<AttachmentError | null>(null);
  const attachError = attachErrorState?.text ?? null;
  /** Plain copy is never connection trouble; `attachmentErrorMessage` results say whether they are. */
  const setAttachError = useCallback((value: string | AttachmentError | null) => {
    setAttachErrorState(typeof value === "string" ? { text: value, connection: false } : value);
  }, []);
  // Files whose staging failed for a reason a second attempt could fix — a
  // dropped connection, a host that was mid-restart. Holding the `File` handles
  // is what makes the retry real rather than a message telling the user to
  // drag it in again. Size rejections deliberately do NOT land here: retrying
  // a too-large file cannot succeed, so offering it would be a lie.
  const [attachRetryFiles, setAttachRetryFiles] = useState<File[] | null>(null);
  const [attachNotice, setAttachNotice] = useState<{ message: string; undoPath: string } | null>(null);
  const [pendingImageAttachments, setPendingImageAttachments] = useState<ChatAttachmentPendingImage[]>([]);
  const [imagePreviewUrls, setImagePreviewUrls] = useState<Record<string, string>>({});
  const [attachmentSizes, setAttachmentSizes] = useState<Record<string, number>>({});
  // Inline attachment chips. Latest-value refs because the chip DOM is driven
  // from the layout effect and from event handlers, not from render.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const chipIds = useMemo(() => attachmentChipIds(attachments, attachmentDraftIds), [attachmentDraftIds, attachments]);
  const attachmentChipIdsRef = useRef(chipIds);
  attachmentChipIdsRef.current = chipIds;
  const imagePreviewUrlsRef = useRef(imagePreviewUrls);
  imagePreviewUrlsRef.current = imagePreviewUrls;
  const queuedAttachmentChipsRef = useRef<Array<{ path: string; placement: AttachmentChipPlacement; queuedAt: number }>>([]);
  // Chip paths present after the last reconcile; an edit that drops one
  // removes that attachment.
  const attachmentChipPathsRef = useRef<Set<string>>(new Set());
  // Uploading tokens (`COMPOSER_PENDING_ATTACHMENT_CHIP_SELECTOR`). The ids put
  // in the editor: one missing when its upload lands was deleted, and gets no chip.
  const pendingAttachmentChipIdsRef = useRef<Set<string>>(new Set());
  // Tokens to put in once a textarea composer has become the rich editor.
  const queuedPendingAttachmentChipsRef = useRef<Array<{ pendingId: string; offset: number | null }>>([]);
  const pendingImageAttachmentsRef = useRef(pendingImageAttachments);
  pendingImageAttachmentsRef.current = pendingImageAttachments;
  // What "Retry" runs for each failed pending image: the same bytes, the same
  // token, in the chat it was attached in (`epoch`).
  const pendingImageRetriesRef = useRef<Map<string, { retry: () => void; epoch: number }>>(new Map());
  // The composer stays mounted when the user switches chats. Each switch bumps
  // this, and an upload started under an older value is dropped silently, so
  // an image (or its failure, or its Retry) never lands in another chat.
  // Moving from a new chat's draft (no session yet) to the session its own
  // send created is the same chat, so that is not a switch. Opening another
  // chat from the draft is one: the draft's upload must not land there.
  const attachmentSessionRef = useRef(sessionId ?? null);
  const attachmentSessionEpochRef = useRef(0);
  // Set when this draft hands its text to a send that opens a new chat; the
  // next session the composer shows is then that chat.
  const draftSendOpensSessionRef = useRef(false);
  // In a layout effect, not during render (a render React throws away must not
  // bump it), and ahead of every other effect here, including the cleanup
  // below. A commit and its layout effects run in one task, so an upload that
  // settles right after a switch already sees the new epoch.
  useLayoutEffect(() => {
    if ((sessionId ?? null) === attachmentSessionRef.current) return;
    const draftBecameItsChat = attachmentSessionRef.current === null && draftSendOpensSessionRef.current;
    if (!draftBecameItsChat) attachmentSessionEpochRef.current += 1;
    draftSendOpensSessionRef.current = false;
    attachmentSessionRef.current = sessionId ?? null;
  }, [sessionId]);
  const handledAttachmentSessionEpochRef = useRef(0);
  // An upload still out when the composer goes away belongs to nothing on
  // screen: the bump makes it drop its result instead of reaching the pane.
  useEffect(() => {
    const epoch = attachmentSessionEpochRef;
    return () => {
      epoch.current += 1;
    };
  }, []);
  const pastedTextLineCountsRef = useRef<Map<string, number>>(new Map());
  const pastedTextFilesRef = useRef<WeakMap<File, number>>(new WeakMap());
  const armedAttachmentChipRef = useRef<HTMLElement | null>(null);
  const [hoveredAttachmentPath, setHoveredAttachmentPath] = useState<string | null>(null);
  const hoveredAttachmentPathRef = useRef(hoveredAttachmentPath);
  hoveredAttachmentPathRef.current = hoveredAttachmentPath;
  const [attachmentChipPeek, setAttachmentChipPeek] = useState<{ anchor: HTMLElement; path: string } | null>(null);
  const [attachmentChipPreview, setAttachmentChipPreview] = useState<{
    /** The attachment's chip id, so a saved annotation (a new path) keeps the preview on it. */
    id: string | null;
    path: string;
    title: string;
    fallbackImageDataUrl: string | null;
  } | null>(null);
  // Hover peek for an image chip: the tray's preview when it has one, else one
  // read through the machine that owns the attachment.
  const peekAttachment = attachmentChipPeek
    ? attachments.find((entry) => entry.path === attachmentChipPeek.path && isImageAttachmentRef(entry)) ?? null
    : null;
  const peekThumbnail = useAttachmentThumbnail(
    peekAttachment,
    (peekAttachment && attachmentMachine(peekAttachment.path)) ?? composerMachineBinding ?? null,
    peekAttachment ? imagePreviewUrls[peekAttachment.path] ?? null : null,
  );

  useEffect(() => {
    if (!attachNotice) return;
    const timer = window.setTimeout(() => setAttachNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [attachNotice]);
  const [issueContextMenuOpen, setIssueContextMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [addSecretOpen, setAddSecretOpen] = useState(false);
  const [linearIssuePickerOpen, setLinearIssuePickerOpen] = useState(false);
  const [githubIssuePickerOpen, setGitHubIssuePickerOpen] = useState(false);
  const [jiraIssuePickerOpen, setJiraIssuePickerOpen] = useState(false);
  const [githubRepo, setGitHubRepo] = useState<{ owner: string; name: string } | null>(null);
  // The repository is read on the chat's machine; none known means no repo.
  const githubRepoPin = useChatRuntimeScope().pin;
  const githubRepoPinRef = useRef(githubRepoPin);
  githubRepoPinRef.current = githubRepoPin;
  const githubRepoPinKey = githubRepoPin?.key ?? null;

  useEffect(() => {
    let cancelled = false;
    const pin = githubRepoPinRef.current;
    if (!pin) {
      setGitHubRepo(null);
      return undefined;
    }
    void window.ade?.github?.detectRepo?.(pin)
      .then((repo) => {
        if (!cancelled) setGitHubRepo(repo);
      })
      .catch(() => {
        if (!cancelled) setGitHubRepo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [githubRepoPinKey]);
  const [selectedIosContextId, setSelectedIosContextId] = useState<string | null>(null);
  const [selectedAppControlContextId, setSelectedAppControlContextId] = useState<string | null>(null);
  const [selectedBuiltInBrowserContextId, setSelectedBuiltInBrowserContextId] = useState<string | null>(null);
  const [smartLinkEditorEnabled, setSmartLinkEditorEnabled] = useState(
    () => findSmartLinks(draft).length > 0
      || hasChatOutputContext(draft)
      || hasBrowserTabMention(draft)
      || parseChatMentions(draft).length > 0
      || parseModelMentions(draft).length > 0,
  );
  const [selectedSmartLinkNode, setSelectedSmartLinkNode] = useState<HTMLElement | null>(null);
  /**
   * Put an inline chip for `path` at `placement` once the attachment is in the
   * tray. Chips are only ever created for an attachment that exists, so the
   * number on a chip is always the number the agent will see.
   *
   * A textarea composer switches to the rich editor here, the same way a
   * pasted link promotes it; the queued offset survives the switch.
   */
  const queueAttachmentChip = useCallback((path: string, placement: AttachmentChipPlacement) => {
    queuedAttachmentChipsRef.current = [
      ...queuedAttachmentChipsRef.current.filter((entry) => entry.path !== path),
      { path, placement, queuedAt: Date.now() },
    ];
    // Typing in the textarea while this uploaded: the rich editor keeps the caret there.
    const textarea = textareaRef.current;
    if (textarea && document.activeElement === textarea && richPromotionCaretRef.current == null) {
      richPromotionCaretRef.current = textarea.selectionEnd ?? textarea.value.length;
    }
    setSmartLinkEditorEnabled(true);
  }, []);
  // The CTO identity session cannot queue: the host turns a queued delivery
  // into an inline (or interrupt) one, so the menu must not offer the wait.
  const liveRedirectOnlyDispatch = surfaceProfile === "persistent_identity";
  const activeTurnSendCapability = useMemo(
    () => activeTurnSendModesForProvider(sessionProvider, { liveRedirectOnly: liveRedirectOnlyDispatch }),
    [liveRedirectOnlyDispatch, sessionProvider],
  );
  // Only the user's explicit pick is state; the effective mode is derived, so
  // it is never stale for a render. A pick the current provider cannot honor
  // (any queue-only provider, or a mode whose handler is withheld) reads back as
  // that provider's default, and until the user picks anything the mode simply
  // follows the provider.
  const [activeTurnSendModePick, setActiveTurnSendMode] = useState<ActiveTurnSendMode | null>(null);
  const [activeTurnStopMode, setActiveTurnStopMode] = useState<AgentChatStopMode>("stop_and_clear");
  const selectedActiveTurnSendMode = activeTurnSendModePick
    && activeTurnSendCapability.modes.includes(activeTurnSendModePick)
    ? activeTurnSendModePick
    : activeTurnSendCapability.defaultMode;
  // A dispatch mode with no wired handler downgrades rather than dead-ending:
  // it falls through to the next offered mode this pane can actually dispatch,
  // in menu order, and to queueing when none can. Reachable whenever the picked
  // model's provider (which drives `activeTurnSendCapability`) differs from the
  // live session's provider (which drives the handlers). On the CTO, where
  // queue is not offered, that keeps the primary button inside the same menu
  // the caret shows instead of silently labelling itself "send after turn".
  const draftInlineBlockedReason = activeTurnInlineAttachmentBlock(sessionProvider, {
    attachments,
    contextAttachmentCount: contextAttachments.length
      + iosElementContextItems.length
      + appControlContextItems.length
      + builtInBrowserContextItems.length,
  });
  const {
    orderedSteers: orderedPendingSteers,
    canReorder: canReorderSteers,
    reorderPropsFor: steerReorderPropsFor,
  } = usePendingSteerReorder(pendingSteers, onMoveSteer);

  const stagedSteerInlineBlock = (steer: {
    attachments: AgentChatFileRef[];
    contextAttachments: AgentChatContextAttachment[];
  }): string | null => activeTurnInlineAttachmentBlock(sessionProvider, {
    attachments: steer.attachments,
    contextAttachmentCount: steer.contextAttachments.length,
  });
  // A draft the live turn cannot take is not offered "Send during turn"; the
  // fallback below then lands on "Send after turn", with interrupt still in
  // the menu.
  const draftInlineSteerHandler = draftInlineBlockedReason ? undefined : onSendSteerNow;
  const activeTurnSendModeDispatchable = (mode: ActiveTurnSendMode): boolean => (
    mode === "inline"
      ? Boolean(draftInlineSteerHandler)
      : mode === "interrupt"
        ? Boolean(onSendSteerInterrupt)
        : activeTurnSendCapability.modes.includes("queue")
  );
  const effectiveActiveTurnSendMode: ActiveTurnSendMode =
    activeTurnSendModeDispatchable(selectedActiveTurnSendMode)
      ? selectedActiveTurnSendMode
      // Menu order decides the fallback, and that is load-bearing: "queue"
      // precedes "interrupt" for every provider that has both, so an unwired
      // inline handler degrades to queue rather than promoting the user into a
      // cancel they did not pick. A Cursor cloud session lands here. Reordering
      // a provider's modes so interrupt comes first would silently change that.
      //
      // One exception, by design: the CTO composer filters "queue" out of
      // `modes` entirely, so interrupt is the only target left there — the CTO
      // thread cannot stage a message for later.
      : activeTurnSendCapability.modes.find(activeTurnSendModeDispatchable) ?? "queue";
  // A provider that can only stage the next turn (its profile's steer row)
  // does not promise a steer.
  const activeTurnPlaceholder = effectiveActiveTurnSendMode === "queue"
    ? "Queue a message for the next turn..."
    : "Steer the active turn...";
  // The split send affordance appears for any provider with at least one wired
  // atomic active-turn delivery handler. Everything else keeps the single queue
  // button.
  const activeTurnSendMenuEnabled = Boolean(onSendSteerNow || onSendSteerInterrupt);

  useEffect(() => {
    if (!sessionId) {
      setActiveTurnStopMode("stop_and_clear");
      return;
    }
    const stored = window.localStorage.getItem(`ade.chat.stopMode.${sessionId}`);
    setActiveTurnStopMode(parseAgentChatStopMode(stored));
  }, [sessionId]);
  // A remembered choice this chat cannot honour right now (a provider without
  // background stop, a child-chat stop with no child chats) stops the default way.
  const effectiveStopMode: AgentChatStopMode = stopModeAvailable(sessionProvider, activeTurnStopMode, childChatCount)
    ? activeTurnStopMode
    : DEFAULT_AGENT_CHAT_STOP_MODE;

  const updateActiveTurnStopMode = useCallback((mode: AgentChatStopMode) => {
    setActiveTurnStopMode(mode);
    if (sessionId) {
      window.localStorage.setItem(`ade.chat.stopMode.${sessionId}`, mode);
    }
  }, [sessionId]);

  const issueContextButtonRef = useRef<HTMLButtonElement | null>(null);
  // One close-and-return-to-trigger path for a submenu, shared by Escape, Tab,
  // outside clicks, and the rows that select a value.
  const closeIssueContextMenu = useCallback(() => {
    setIssueContextMenuOpen(false);
    requestAnimationFrame(() => issueContextButtonRef.current?.focus());
  }, []);
  const closeAccountMenu = useCallback(() => {
    setAccountMenuOpen(false);
    requestAnimationFrame(() => issueContextButtonRef.current?.focus());
  }, []);
  const [dragActive, setDragActive] = useState<false | "files" | "reference">(false);
  // Each keystroke without a trigger closes the menu twice (change, then
  // select). A plain `useState` rendered the composer again for that
  // same-value write.
  const [commandMenuTrigger, setCommandMenuTrigger] = useStateSkippingSameValue<ComposerTrigger | null>(null);
  const [commandMenuAnchor, setCommandMenuAnchor] = useState<CommandMenuAnchor | null>(null);
  const commandMenuRef = useRef<ChatCommandMenuHandle | null>(null);
  // The last trigger the user dismissed (Escape) or that died on a no-match
  // query. Held in a ref because it only gates the next open, never a render.
  const dismissedTriggerRef = useRef<ComposerTriggerDismissal | null>(null);
  /** Close the menu and forget any dismissal — the trigger is resolved. */
  const closeCommandMenu = useCallback(() => {
    dismissedTriggerRef.current = null;
    setCommandMenuTrigger(null);
  }, [setCommandMenuTrigger]);
  /**
   * Close the menu and leave any existing dismissal untouched.
   *
   * The third close semantic, and the one that is easy to write by accident:
   * this trigger cannot open a menu right now (it is already a confirmed
   * token, or it is still covered by a dismissal the user made earlier), but
   * nothing about it is *resolved* and nothing new was *dismissed*. Clearing
   * the dismissal here would re-open the menu the user just escaped; recording
   * one would suppress the menu for a trigger the user never dismissed.
   */
  const closeCommandMenuKeepingDismissal = useCallback(() => {
    setCommandMenuTrigger(null);
  }, [setCommandMenuTrigger]);
  /** Close the menu and keep it closed while the user extends this query. */
  const dismissCommandMenu = useCallback((trigger: ComposerTrigger | null, noMatch = false) => {
    dismissedTriggerRef.current = trigger
      ? { type: trigger.type, start: trigger.start, query: trigger.query, ...(noMatch ? { noMatch: true } : {}) }
      : null;
    setCommandMenuTrigger(null);
  }, [setCommandMenuTrigger]);
  const dismissCommandMenuNoMatch = useCallback(
    (trigger: ComposerTrigger | null) => dismissCommandMenu(trigger, true),
    [dismissCommandMenu],
  );
  /**
   * True when this trigger may open the menu. A trigger that is no longer
   * covered by the dismissal clears it, so the next dead query starts fresh.
   */
  const allowCommandMenuTrigger = useCallback((trigger: ComposerTrigger): boolean => {
    if (isComposerTriggerDismissed(trigger, dismissedTriggerRef.current)) return false;
    dismissedTriggerRef.current = null;
    return true;
  }, []);

  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentTrayRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const richEditorRef = useRef<HTMLDivElement | null>(null);
  // Closes on every draft change; a plain `useState` rendered the composer a
  // second time per keystroke for that same-value write.
  const [machineChipPopover, setMachineChipPopover] = useStateSkippingSameValue<{ machineKey: string; anchor: HTMLElement } | null>(null);
  useEffect(() => {
    setMachineChipPopover(null);
  }, [draft, setMachineChipPopover]);
  const richSelectionRef = useRef<Range | null>(null);
  const richInitializedRef = useRef(false);
  // Which DOM node the editor was last seeded into. The editor has two homes —
  // the prompt box and the question card — and moving between them is a real
  // unmount/remount: the new node starts empty while the draft still holds the
  // text, so seeding has to be re-armed whenever the node identity changes.
  const richEditorNodeRef = useRef<HTMLDivElement | null>(null);
  // Plain textarea chips are painted by an overlay, while the serialized
  // draft intentionally stores only the opaque mention pointer. Keep the
  // selected row's title separately so the visible chip stays user-facing.
  // This is a presentation cache only; send-time parsing still uses the
  // canonical @chat:<id> token in `draft`.
  const mentionLabelsRef = useRef<Map<string, string>>(new Map(Object.entries(mentionLabels ?? {})));
  useLayoutEffect(() => {
    mentionLabelsRef.current = new Map(Object.entries(mentionLabels ?? {}));
  }, [mentionLabels]);
  const lastSerializedDraftRef = useRef<string>("");
  // Local drafts emitted by the rich editor that React's controlled `draft` prop
  // has not committed yet. Keeps fast typing right after a paste from making
  // `useLayoutEffect` mistake an older local render for an external draft
  // change (which would assign `editor.textContent = draft`, drop keystrokes,
  // and reset Blink's caret to offset 0).
  const unackedLocalDraftsRef = useRef<string[]>([]);
  // Suppresses the synthetic `input` event fired synchronously inside
  // `document.execCommand("insertText")` so paste tokenizes links before
  // emitting a single draft update.
  const suppressRichInputSyncRef = useRef(false);
  // Set when a `<textarea>` paste carries a smart link so `onChange` promotes
  // synchronously on the same paste instead of waiting for `requestAnimationFrame`.
  const pendingSmartLinkPasteRef = useRef(false);
  const lastPlainSelectionRef = useRef<number | null>(null);
  // Switching from the textarea to the rich editor unmounts the node that holds
  // the caret. When the user was typing, keep the caret's draft offset here so
  // the rich editor can take focus and put the caret back at the same place.
  const richPromotionCaretRef = useRef<number | null>(null);
  const promoteToRichEditor = () => {
    const textarea = textareaRef.current;
    if (!smartLinkEditorEnabled && textarea && document.activeElement === textarea) {
      richPromotionCaretRef.current = lastPlainSelectionRef.current ?? textarea.selectionStart ?? textarea.value.length;
    }
    setSmartLinkEditorEnabled(true);
  };
  const draftNeedsRichEditor = () => (
    hasChatOutputContext(draft)
    || hasBrowserTabMention(draft)
    || parseChatMentions(draft).length > 0
    || parseModelMentions(draft).length > 0
    // A restored `[Image #k]` / `[File #k: name]` whose attachment exists is
    // a chip, and chips live in the rich editor.
    || parseAttachmentTokens(draft).some((token) => resolveAttachmentToken(attachments, token) != null)
    // An upload's placeholder is an uploading token (or, once its upload
    // is gone, nothing); either way the rich editor turns it from text.
    || hasPendingAttachmentToken(draft)
  );
  useEffect(() => {
    // Already rich: the five parses would only confirm it, per keystroke.
    if (smartLinkEditorEnabled) return;
    if (draftNeedsRichEditor()) promoteToRichEditor();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- promotion follows the draft and its attachments
  }, [draft, attachments]);
  const pendingDraftEditIntentRef = useRef<ComposerDraftEditIntent | null>(null);
  const fileAddInProgressRef = useRef(false);
  const addFileAttachmentsRef = useRef<(
    files: FileList | File[] | null | undefined,
    options?: { chipPlacement?: AttachmentChipPlacement; retryPending?: ChatAttachmentPendingImage },
  ) => Promise<void> | void>(() => {});
  const chatRuntimeScope = useChatRuntimeScope();
  // The chat's ADE Cloud computer rests: what the box writes before a send
  // stays on this device, so it never wakes the computer. A pasted, dropped
  // or picked file is kept here until the send copies it there
  // (`heldChatAttachments.ts`); Up-arrow history skips its stash on the machine.
  const holdWritesOnDevice = chatRuntimeScope.machineRests && Boolean(sessionId);
  const attachmentMachineBinding = composerMachineBinding ?? (projectChatPane ? chatRuntimeScope.binding : null);
  const latestComposerMachineBindingRef = useRef(attachmentMachineBinding);
  latestComposerMachineBindingRef.current = attachmentMachineBinding;
  // Read when an attachment fails: "<machine> is updating" instead of "the
  // connection dropped" while that machine installs an update.
  const composerMachineLabelRef = useRef(composerMachineLabel);
  composerMachineLabelRef.current = composerMachineLabel;
  // Catalog bucket for every model-derived control in this composer (picker
  // rows, availability, thinking levels). Empty only when no machine is known.
  const modelCatalogScopeKey = catalogScopeKey ?? modelRuntimePin?.key ?? DEFAULT_RUNTIME_CATALOG_SCOPE;
  const describeChipModel = useCallback((modelId: string): ComposerModelInfo | null => {
    // Warm the scope's runtime descriptors first: without this the chip fell
    // back to the static descriptor and lost an OpenCode model's reasoning tiers.
    ensureRuntimeCatalogDescriptors(modelCatalogScopeKey);
    return composerModelInfo(resolveModelDescriptorWithRuntimeCatalog(modelId, modelCatalogScopeKey) ?? getModelById(modelId));
  }, [modelCatalogScopeKey]);
  // The runtime catalog (OpenCode/DeepSeek reasoning tiers, aliases) is loaded by
  // the model picker on open. The `@model` menu and chip read it without the
  // picker ever opening, so fetch it here once per scope. The tick is the
  // bucket's shared version: it moves on ANY load or invalidation of this
  // machine's catalog (the picker, Settings › Providers, the "@" refresh
  // below), and re-renders the menu and any existing chips when it does.
  const runtimeCatalogTick = useRuntimeCatalogVersion(modelCatalogScopeKey);
  const modelRuntimePinRef = useRef(modelRuntimePin);
  modelRuntimePinRef.current = modelRuntimePin;
  useEffect(() => {
    if (getSharedRuntimeCatalog(modelCatalogScopeKey)) return;
    const pin = modelRuntimePinRef.current;
    void fetchSharedRuntimeCatalog({
      scopeKey: modelCatalogScopeKey,
      mode: "cached",
      ...(pin ? { pin } : {}),
    });
  }, [modelCatalogScopeKey]);
  // DOM callbacks (chip hydration) read the latest lookup without re-binding.
  const describeChipModelRef = useRef(describeChipModel);
  describeChipModelRef.current = describeChipModel;
  // The model picker's synced recents (desktop, iOS); the `@` menu leads with them.
  const { recents: modelRecents, recordUsage: recordModelRecent } = useModelRecents();
  const modelMentionOptions = useMemo(() => {
    ensureRuntimeCatalogDescriptors(modelCatalogScopeKey, true);
    return composerModelSuggestionsFor(mentionModelIds ?? availableModelIds ?? [], modelCatalogScopeKey);
    // runtimeCatalogTick is not read here: it changes when the runtime catalog
    // loads, which the descriptor lookups above read from module state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableModelIds, mentionModelIds, modelCatalogScopeKey, runtimeCatalogTick]);
  // "@" lists this machine's models. When its catalog was never read (an
  // asleep computer, a cold start) or something on the machine changed since
  // (a provider set up), read it again while the menu is open and say so in a
  // quiet row. A read only: it never wakes a sleeping computer.
  const modelMentionMenuOpen = commandMenuTrigger?.type === "at";
  const [modelMentionsLoading, setModelMentionsLoading] = useState(false);
  useEffect(() => {
    if (!modelMentionMenuOpen || !runtimeCatalogScopeNeedsRefresh(modelCatalogScopeKey)) return;
    let cancelled = false;
    const pin = modelRuntimePinRef.current;
    setModelMentionsLoading(true);
    void refreshRuntimeCatalogScope({
      scopeKey: modelCatalogScopeKey,
      ...(pin ? { pin } : {}),
    }).finally(() => {
      if (!cancelled) setModelMentionsLoading(false);
    });
    return () => {
      cancelled = true;
      setModelMentionsLoading(false);
    };
  }, [modelCatalogScopeKey, modelMentionMenuOpen]);
  // A model chip being edited: which chip, which part, which option is lit.
  const [modelChipEdit, setModelChipEdit] = useState<{
    chip: HTMLElement;
    segment: ModelChipSegment;
    index: number;
  } | null>(null);
  // Mirror of `modelChipEdit` for the catalog-refresh effect, so re-rendering a
  // chip the user is actively editing does not clobber its active segment.
  const modelChipEditRef = useRef<HTMLElement | null>(null);
  modelChipEditRef.current = modelChipEdit?.chip ?? null;
  // A model chip is built once with whatever the catalog knew at that moment.
  // The runtime catalog (which carries reasoning tiers) usually arrives after
  // the chip, so without this the chip showed no thinking level while the
  // footer — which reads the catalog live — did. Re-render existing chips when
  // the catalog scope or its model list changes.
  useEffect(() => {
    const editor = richEditorRef.current;
    if (!editor) return;
    editor.querySelectorAll<HTMLElement>("[data-composer-chip='model']").forEach((chip) => {
      if (modelChipEditRef.current === chip) return;
      const mention = parseModelMentionToken(chip.dataset.composerChipText ?? "");
      if (mention) renderModelChip(chip, mention, describeChipModelRef.current(mention.modelId), null);
    });
  }, [modelMentionOptions, modelCatalogScopeKey]);
  // Set when a model is picked in the plain textarea: the chip only exists
  // after the switch to the rich editor, which then opens its first part.
  const pendingModelChipTokenRef = useRef<string | null>(null);
  const objectPreviewUrlsRef = useRef<Set<string>>(new Set());
  const cancelledPendingImageAttachmentsRef = useRef<Set<string>>(new Set());
  const pendingImageAttachmentSequenceRef = useRef(0);
  const previousImagePreviewUrlsRef = useRef<Record<string, string>>({});
  const previousPendingImageAttachmentsRef = useRef<ChatAttachmentPendingImage[]>([]);
  const previousAttachmentPathsRef = useRef<Set<string>>(new Set());
  const smartLinkPreviewCacheRef = useRef<Map<string, Promise<SmartLinkPreview | null>>>(new Map());
  const clipboardImagePasteHandledRef = useRef(0);
  const clipboardImagePasteFallbackTimerRef = useRef<number | null>(null);
  // Set when the keydown-driven fallback path actually attaches a clipboard
  // image. handlePaste consults this to avoid attaching the same image twice
  // when the real paste event lands after the 80ms fallback has already fired.
  const clipboardImagePasteFallbackAttachedRef = useRef(false);
  // IME composition guard: while composing we keep updating the draft but
  // freeze trigger/menu re-evaluation so half-composed text can't open or
  // retarget the command menu; detection re-runs once on compositionend.
  const imeComposingRef = useRef(false);
  const promptHistoryIndexRef = useRef<number | null>(null);
  const promptHistorySelectedKeyRef = useRef<string | null>(null);
  const promptHistoryStashRef = useRef<{
    promise: Promise<DraftEntry | null>;
    consume: ComposerDraftsHandle["consume"];
  } | null>(null);
  const promptHistoryDraftBeforeRef = useRef<string | null>(null);
  const promptHistoryAppliedDraftRef = useRef<string | null>(null);
  const promptHistoryObservedDraftRef = useRef(draft);
  const [promptSearchOpen, setPromptSearchOpen] = useState(false);
  const clearPromptHistory = useCallback(() => {
    const wasNavigating = promptHistoryIndexRef.current !== null;
    promptHistoryIndexRef.current = null;
    promptHistorySelectedKeyRef.current = null;
    if (wasNavigating) {
      const pendingStash = promptHistoryStashRef.current;
      promptHistoryStashRef.current = null;
      if (pendingStash) {
        void pendingStash.promise.then((entry) => {
          if (entry) void pendingStash.consume(entry);
        });
      }
    }
    promptHistoryDraftBeforeRef.current = null;
    promptHistoryAppliedDraftRef.current = null;
    if (wasNavigating) onPromptHistoryNavigate?.(null);
  }, [onPromptHistoryNavigate]);

  useEffect(() => {
    clearPromptHistory();
    setPromptSearchOpen(false);
  }, [clearPromptHistory, sessionId]);

  useEffect(() => () => {
    const pendingStash = promptHistoryStashRef.current;
    promptHistoryStashRef.current = null;
    if (pendingStash) {
      void pendingStash.promise.then((entry) => {
        if (entry) void pendingStash.consume(entry);
      });
    }
  }, []);

  useEffect(() => {
    const previousDraft = promptHistoryObservedDraftRef.current;
    promptHistoryObservedDraftRef.current = draft;
    if (
      promptHistoryIndexRef.current !== null
      && draft !== previousDraft
      && draft !== promptHistoryAppliedDraftRef.current
    ) {
      clearPromptHistory();
    }
  }, [clearPromptHistory, draft]);

  useLayoutEffect(() => {
    const selectedKey = promptHistorySelectedKeyRef.current;
    if (promptHistoryIndexRef.current === null || selectedKey === null) return;
    const nextIndex = promptHistory.findIndex((entry) => entry.eventKey === selectedKey);
    if (nextIndex < 0) {
      clearPromptHistory();
      return;
    }
    promptHistoryIndexRef.current = nextIndex;
  }, [clearPromptHistory, promptHistory]);

  /**
   * A question gate takes the composer over completely: the card replaces the
   * prompt box inside the same frame, and the model / permission / effort row
   * is hidden until it resolves.
   *
   * Computed up here, ahead of `composerInputLocked`, because it is the one
   * blocking request that does NOT lock the input. The answer field IS this
   * composer's editor, re-homed inside the card — locking it would lock the
   * thing the user is being asked to type into. Approvals leave the input open
   * too, for a different reason (see `pendingRedirectActive`). For a question
   * the send path stays closed: `submitComposerDraft` returns on
   * `pendingInput.blocking`, and the footer that owns Send is not rendered.
   */
  const askQuestionActive = Boolean(
    pendingInput
    && isAskQuestionRequest(pendingInput)
    && pendingInput.questions.length > 0,
  );
  // Answer mode is rich mode, always: the whole point is that the answer gets
  // chips, mentions and smart links, and the plain textarea has none of them.
  const useRichComposer = smartLinkEditorEnabled
    || askQuestionActive
    || iosElementContextItems.length > 0
    || appControlContextItems.length > 0
    || builtInBrowserContextItems.length > 0;
  /**
   * An approval (or plan, permissions, model choice) is waiting, and the
   * composer stays open anyway: sending declines every waiting card, then
   * delivers the message like any mid-turn send. The decline itself lives in
   * the host's send path, right before dispatch, so only a real send declines.
   */
  const pendingRedirectActive = !askQuestionActive && isRedirectablePendingRequest(pendingInput);
  const externalInputLockMessage = normalizeComposerLabelText(inputLockMessage ?? "");
  const composerInputLocked = (Boolean(pendingInput?.blocking) && !askQuestionActive && !pendingRedirectActive)
    || Boolean(externalInputLockMessage);
  const pendingRedirectPlaceholder = pendingRedirectActive && !externalInputLockMessage
    ? pendingInputRedirectPlaceholder(pendingInput?.kind)
    : null;
  const composerInputLockMessage = externalInputLockMessage || getComposerInputLockMessage(pendingInput);
  /** The next-prompt suggestion, while the empty composer would show it. */
  const offeredPromptSuggestion = !turnActive && !composerInputLockMessage && !pendingRedirectPlaceholder && !draft.length
    ? promptSuggestion?.trim() || null
    : null;
  const composerInputContextLabel = normalizeComposerLabelText(messagePlaceholder ?? "") || "Chat message";
  const composerInputAccessibleLabel = composerInputLockMessage
    ? `Chat input locked: ${composerInputLockMessage}`
    : turnActive
      ? `Steer active turn: ${composerInputContextLabel}`
      : composerInputContextLabel;
  const attachmentSlotsUsed = attachments.length + pendingImageAttachments.length;
  // A pending question locks TEXT, not files.
  //
  // Attaching was disabled whenever a question was on screen, so the one moment
  // you most want to hand the agent a screenshot — it just asked you which of
  // two designs to use — was the one moment you could not. No provider adapter
  // carries a file inside an answer, so the files stay staged and ride the next
  // turn; that is a delivery detail, not a reason to refuse the drop.
  //
  // The exemption belongs in `composerInputLocked` itself (which already
  // excludes `askQuestionActive`), NOT here. Dropping the whole lock term also
  // unlocked attachments during a genuine hard lock — a blocking approval that
  // is not a question, or an external `inputLockMessage` — letting files be
  // staged into a composer that refuses text and sending, to ride some later
  // turn the user never connected them to.
  const canAttach = !attachmentPersistenceUnavailableReason
    && !composerInputLocked
    && (!parallelChatMode || attachmentSlotsUsed < PARALLEL_CHAT_MAX_ATTACHMENTS);
  const attachBlockedReason = attachmentPersistenceUnavailableReason ?? getAttachBlockedReason({
    composerInputLocked,
    composerInputLockMessage,
    parallelChatMode,
    attachmentCount: attachmentSlotsUsed,
  });
  const contextAttachmentCount = contextAttachments.length;
  const canAttachIssueContext = !composerInputLocked && typeof onAddContextAttachment === "function";
  const showLaunchClipboardNotice =
    launchPromptClipboardEnabled
    && launchPromptClipboardNoticeEnabled
    && !composerInputLocked
    && draft.trim().length > 0;

  // ── Voice dictation ──────────────────────────────────────────────────────
  const voiceInputEnabled = useAppStore((s) => s.voiceInputEnabled);
  const voiceModelInstalled = useVoiceModelInstalled(voiceInputEnabled);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  // Codex voice: a voice layer on any chat, carried by the user's Codex
  // (ChatGPT) sign-in. Shown when enabled in Settings and Codex is signed in;
  // the full composer only, not grid tiles or parallel launches. Desktop only
  // for now: the web client has no path to the brain's voice host.
  const codexVoicePreferences = useAppStore((s) => s.codexVoice);
  // Voice runs on the chat machine's brain and Codex sign-in, not this window's.
  // The chat-scope pin is null when the chat is on the tab's machine, which
  // keeps the unpinned route (transition guard + local fallback) there.
  const chatRuntimePin = chatRuntimeScope.pin;
  // Bumped per effort picked by hand; the hint chip stands down for that prompt.
  const [effortPickedByHand, setEffortPickedByHand] = useState(0);
  const handleReasoningEffortPickerChange = useCallback((effort: string | null) => {
    setEffortPickedByHand((count) => count + 1);
    onReasoningEffortChange(effort);
  }, [onReasoningEffortChange]);
  const chatRuntimePinRef = useRef(chatRuntimePin);
  chatRuntimePinRef.current = chatRuntimePin;
  const chatRuntimePinKey = chatRuntimePin?.key ?? null;
  const codexAuth = useProviderAuthStatus({ runtimePin: chatRuntimePin }).status.openai;
  const codexVoiceOffered = Boolean(
    sessionId
    && projectChatPane
    && !isWebClientMode()
    && codexVoicePreferences.enabled
    && codexAuth === "ok"
    && !parallelChatMode
    && layoutVariant !== "grid-tile",
  );
  const codexVoice = useCodexVoice({
    sessionId: codexVoiceOffered ? sessionId ?? null : null,
    runtimePin: chatRuntimePin,
    preferences: codexVoicePreferences,
    onError: setVoiceError,
  });
  const [voiceShimmer, setVoiceShimmer] = useState(false);

  const textareaMaxHeightPx = layoutVariant === "grid-tile" ? (composerMaxHeightPx ?? 200) : 200;
  const resizeTextarea = useCallback(() => {
    // Where `field-sizing: content` works (Electron's Chromium) the textarea
    // grows in the browser's own layout pass. Measuring it here set the height
    // to 0 and read scrollHeight on every keystroke, twice: two forced layouts
    // of the whole window per key.
    if (useRichComposer || TEXTAREA_FIELD_SIZING_SUPPORTED) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    const next = Math.min(Math.max(el.scrollHeight, 28), textareaMaxHeightPx);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > textareaMaxHeightPx ? "auto" : "hidden";
  }, [textareaMaxHeightPx, useRichComposer]);
  useEffect(() => {
    resizeTextarea();
    if (!shouldAutofocus) return;
    if (useRichComposer) {
      richEditorRef.current?.focus({ preventScroll: true });
      return;
    }
    textareaRef.current?.focus({ preventScroll: true });
  }, [resizeTextarea, shouldAutofocus, useRichComposer]);
  useEffect(() => {
    const objectPreviewUrls = objectPreviewUrlsRef.current;
    return () => {
      if (clipboardImagePasteFallbackTimerRef.current != null) {
        window.clearTimeout(clipboardImagePasteFallbackTimerRef.current);
        clipboardImagePasteFallbackTimerRef.current = null;
      }
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        for (const url of objectPreviewUrls) URL.revokeObjectURL(url);
      }
      objectPreviewUrls.clear();
    };
  }, []);
  useEffect(() => {
    if (!composerInputLocked) return;
    setAttachmentPickerOpen(false);
    setIssueContextMenuOpen(false);
    setLinearIssuePickerOpen(false);
    closeCommandMenu();
    setDragActive(false);
    if (clipboardImagePasteFallbackTimerRef.current != null) {
      window.clearTimeout(clipboardImagePasteFallbackTimerRef.current);
      clipboardImagePasteFallbackTimerRef.current = null;
    }
    clipboardImagePasteFallbackAttachedRef.current = false;
    // Staged attachments are deliberately NOT discarded here. A pending
    // question locks the composer, and throwing away an image the user already
    // dropped means their work disappears because the agent happened to ask
    // something. The files stay staged and ride the next turn, which is also
    // how a file reaches an answer: no provider adapter accepts one inline.
  }, [closeCommandMenu, composerInputLocked]);
  useLayoutEffect(() => {
    resizeTextarea();
  }, [draft, resizeTextarea]);

  const attachedPaths = useMemo(() => new Set(attachments.map((a) => a.path)), [attachments]);
  const effectiveSlashCommands = useMemo(
    () => buildSlashCommands(sdkSlashCommands, { includeLocalClear: typeof onClearEvents === "function" }),
    [sdkSlashCommands, onClearEvents],
  );

  // Confirmed chip tokens in the plain-textarea draft: `@path` tokens whose
  // path is actually attached and `/name` tokens matching a known command.
  // Rendered by a backdrop overlay behind the (then transparent-text)
  // textarea; derived purely from draft + attachments + commands so it
  // survives draft persistence/restore without extra state.
  const knownSlashCommandNames = useMemo(
    () => new Set(effectiveSlashCommands.map((cmd) => cmd.command.replace(/^\//, "").toLowerCase())),
    [effectiveSlashCommands],
  );
  const plainComposerTokens = useMemo(() => {
    if (useRichComposer || !draft) return [];
    return findConfirmedComposerTokens(draft, {
      isFile: (body) => attachedPaths.has(body),
      isCommand: (body) => knownSlashCommandNames.has(body.toLowerCase()),
      isMention: isChatMentionTokenBody,
    });
  }, [attachedPaths, draft, knownSlashCommandNames, useRichComposer]);
  const userShellChipRange = sessionProvider === "codex" || sessionProvider === "muse"
    ? codexUserShellChipRange(draft)
    : null;
  const plainUserShellChipRange = useRichComposer ? null : userShellChipRange;
  // Root store: the preset list is an account-scoped preference the project
  // store only ever holds a stale seed copy of (see `useHarnessPresets`).
  const harnessPresets = useRootAppStore((state) => state.harnessPresets);
  // An ad-hoc route id (a Run-in pick) is not in the saved list; it decodes to
  // "DeepSeek V4.1 Flash · Claude Code" with the harness's mark.
  const activeHarnessTarget = useMemo(
    () => resolveHarnessLaunchTarget(activeHarnessPresetId, harnessPresets, modelCatalogScopeKey),
    [activeHarnessPresetId, harnessPresets, modelCatalogScopeKey],
  );
  const activeHarnessPreset = useMemo(
    () => activeHarnessTarget
      ? {
        name: activeHarnessTarget.name,
        logo: activeHarnessTarget.logo,
        accentColor: activeHarnessTarget.accentColor,
        harness: activeHarnessTarget.harness,
      }
      : null,
    [activeHarnessTarget],
  );
  /**
   * The account a new launch can run on. Claude and Codex keep one config home
   * per login, so they are the only providers with a real choice; every other
   * provider has exactly one identity and gets no menu. A Custom pick brings its
   * own sign-in, and a running chat changes account from Chat Info.
   */
  const launchAccountProvider = useMemo<ProviderInstanceProvider | null>(() => {
    if (sessionId || !onLaunchAccountChange || activeHarnessPreset) return null;
    // The descriptor's `family` is the model vendor (anthropic, openai); the
    // provider group is what a launch runs (claude, codex, opencode...).
    const descriptor = resolveModelDescriptorWithRuntimeCatalog(modelId, modelCatalogScopeKey);
    const provider = descriptor ? resolveProviderGroupForModel(descriptor) : null;
    return provider && isProviderInstanceProvider(provider) ? provider : null;
  }, [activeHarnessPreset, modelCatalogScopeKey, modelId, onLaunchAccountChange, sessionId]);
  const [launchAccountRows, setLaunchAccountRows] = useState<readonly ProviderInstance[]>(EMPTY_PROVIDER_INSTANCES);
  const [launchAccountsLoadedFor, setLaunchAccountsLoadedFor] = useState<ProviderInstanceProvider | null>(null);
  const [launchAccountsError, setLaunchAccountsError] = useState(false);
  const [launchAccountsReloadKey, setLaunchAccountsReloadKey] = useState(0);
  const launchAccountsScopeRef = useRef<string | null>(null);
  const launchAccountPinRef = useRef(modelRuntimePin?.key ?? null);
  const launchAccountProviderRef = useRef(launchAccountProvider);
  const launchAccountsPinKey = modelRuntimePin?.key ?? null;
  const launchAccountsScopeKey = `${launchAccountsPinKey ?? "local"}|${launchAccountProvider ?? "none"}`;
  // An account id names a login on one machine. A pin change is a different
  // machine (or a different project's runtime), so the old pick is never valid.
  useEffect(() => {
    if (launchAccountPinRef.current === launchAccountsPinKey) return;
    launchAccountPinRef.current = launchAccountsPinKey;
    if (launchAccountId && onLaunchAccountChange) onLaunchAccountChange(null);
  }, [launchAccountId, launchAccountsPinKey, onLaunchAccountChange]);
  // An account id also names one provider's login. Clear it before the new
  // provider's read, so a failed read cannot send a stale id to the host.
  useEffect(() => {
    if (launchAccountProviderRef.current === launchAccountProvider) return;
    launchAccountProviderRef.current = launchAccountProvider;
    if (launchAccountId && onLaunchAccountChange) onLaunchAccountChange(null);
  }, [launchAccountId, launchAccountProvider, onLaunchAccountChange]);
  // The machine that owns the model read owns the accounts: an id from this
  // computer does not resolve on another one.
  useEffect(() => {
    if (!launchAccountProvider) {
      launchAccountsScopeRef.current = null;
      setLaunchAccountRows(EMPTY_PROVIDER_INSTANCES);
      setLaunchAccountsLoadedFor(null);
      setLaunchAccountsError(false);
      return;
    }
    // A new provider or machine must never show the previous scope's rows while
    // its own read is in flight.
    if (launchAccountsScopeRef.current !== launchAccountsScopeKey) {
      launchAccountsScopeRef.current = launchAccountsScopeKey;
      setLaunchAccountRows(EMPTY_PROVIDER_INSTANCES);
      setLaunchAccountsLoadedFor(null);
    }
    setLaunchAccountsError(false);
    const api = pinnedProviderInstances(modelRuntimePinRef.current ?? null);
    if (!api) {
      setLaunchAccountsError(true);
      return;
    }
    let alive = true;
    void api.list({ provider: launchAccountProvider }).then(
      (rows) => {
        if (!alive) return;
        setLaunchAccountRows(rows);
        setLaunchAccountsLoadedFor(launchAccountProvider);
      },
      () => {
        if (!alive) return;
        // A failed read is not a machine with no accounts. Keep the pick and
        // surface the error with a retry; clearing it would silently launch on
        // a different account.
        setLaunchAccountsError(true);
      },
    );
    return () => { alive = false; };
  }, [launchAccountProvider, launchAccountsPinKey, launchAccountsReloadKey, launchAccountsScopeKey]);
  const launchAccountChoices = useMemo(
    () => launchAccountRows.filter(providerAccountCanTakeChats),
    [launchAccountRows],
  );
  const selectedLaunchAccount = launchAccountChoices.find((row) => row.id === launchAccountId) ?? null;
  const showLaunchAccountMenu = Boolean(
    onLaunchAccountChange
    && launchAccountProvider
    // The pick is kept while these hide the row, so turning Parallel off or
    // clearing a stored key brings the same account back; the launch payload
    // already declines to send it while the key/preset owns the sign-in.
    && !launchAccountDisabled
    && !parallelChatMode
    && (
      launchAccountsError
      || launchAccountChoices.length > 1
      // One working login is still a choice when the machine default is not
      // usable; otherwise the default would be unavoidable.
      || (launchAccountChoices.length === 1 && launchAccountChoices.some((row) => !row.isDefault))
    ),
  );
  // A hidden row must not leave a portal open behind the trigger, nor report an
  // expanded submenu after it returns.
  useEffect(() => {
    if (!showLaunchAccountMenu) setAccountMenuOpen(false);
  }, [showLaunchAccountMenu]);
  // A pick that no longer names an account here (the provider changed, a preset
  // took over, or the account was removed) goes back to "the machine picks",
  // never a stale id. Waits for this provider's read so a remount keeps a pick,
  // and leaves a pick alone when the read failed.
  useEffect(() => {
    if (!launchAccountId || !onLaunchAccountChange || launchAccountsError) return;
    if (!launchAccountProvider) {
      onLaunchAccountChange(null);
      return;
    }
    if (launchAccountsLoadedFor !== launchAccountProvider) return;
    if (launchAccountChoices.some((row) => row.id === launchAccountId)) return;
    onLaunchAccountChange(null);
  }, [launchAccountChoices, launchAccountId, launchAccountProvider, launchAccountsError, launchAccountsLoadedFor, onLaunchAccountChange]);
  // A Custom pick runs another source's model (DeepSeek in Claude Code), so the
  // effort ladder belongs to the source model, not to the harness's own rows.
  const reasoningModelId = activeHarnessTarget
    ? reasoningModelIdForLaunchTarget(activeHarnessTarget)
    : modelId;
  const reasoningTiers = activeHarnessTarget?.reasoningTiers;
  const reasoningDescriptor = useMemo(
    () => resolveModelDescriptorWithRuntimeCatalog(reasoningModelId, modelCatalogScopeKey)
      ?? getModelById(reasoningModelId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision is the catalog's arrival
    [modelCatalogScopeKey, reasoningModelId, runtimeCatalogTick],
  );
  // Ultrathink belongs to a Claude MODEL, not to the Claude Code harness: a
  // DeepSeek model in Claude Code must not keep a switch it has no way to use.
  // Test the source model id, not the catalog id: an OpenCode source can be
  // named `claude` (opencode/claude/deepseek-v4) without being Claude.
  const sourceModelIdForUltrathink = activeHarnessTarget?.model?.trim() || reasoningModelId;
  const sourceReadsUltrathink = !activeHarnessTarget
    || reasoningDescriptor?.family === "anthropic"
    || /(?:^|[\/\s_-])claude(?:$|[\/\s_.-])/i.test(sourceModelIdForUltrathink);
  const plainUltrathinkExcludedRanges = useMemo(() => [
    ...plainComposerTokens.map(({ start, end }) => ({ start, end })),
    ...(plainUserShellChipRange ? [plainUserShellChipRange] : []),
  ], [plainComposerTokens, plainUserShellChipRange]);
  const plainUltrathinkExcludedRangesRef = useRef(plainUltrathinkExcludedRanges);
  useLayoutEffect(() => {
    plainUltrathinkExcludedRangesRef.current = plainUltrathinkExcludedRanges;
  }, [plainUltrathinkExcludedRanges]);
  // "ultrathink" painted in colour over the plain textarea, where Claude reads
  // it. A word inside a chip token stays part of that chip. Keep ordinary
  // drafts letter-colored, but avoid mirroring a large draft into the overlay:
  // layout cost grows with the whole draft on every keystroke.
  const plainUltrathinkTokens = useMemo(() => {
    if (
      useRichComposer
      || !draft
      || draft.length > MAX_PLAIN_ULTRATHINK_OVERLAY_CHARS
      || !providerReadsUltrathink(sessionProvider)
      || !sourceReadsUltrathink
      || parallelChatMode
    ) return [];
    return ultrathinkKeywordRanges(draft)
      .filter((range) => !plainUltrathinkExcludedRanges.some((token) => range.start < token.end && token.start < range.end))
      .map((range) => ({ ...range, kind: "ultrathink" as const }));
  }, [draft, parallelChatMode, plainUltrathinkExcludedRanges, sessionProvider, sourceReadsUltrathink, useRichComposer]);
  const plainOverlayTokenCount = plainComposerTokens.length + plainUltrathinkTokens.length;
  const [plainOverlayScrollTop, setPlainOverlayScrollTop] = useState(0);
  useLayoutEffect(() => {
    if (!plainOverlayTokenCount && !plainUserShellChipRange) return;
    setPlainOverlayScrollTop(textareaRef.current?.scrollTop ?? 0);
  }, [draft, plainOverlayTokenCount, plainUserShellChipRange]);
  const plainOverlayContent = useMemo(() => {
    if (!plainOverlayTokenCount && !plainUserShellChipRange) return null;
    const segments: React.ReactNode[] = [];
    let pos = 0;
    const tokens: Array<{ start: number; end: number; kind: "file" | "command" | "mention" | "shell" | "ultrathink" }> = [
      ...plainComposerTokens,
      ...plainUltrathinkTokens,
    ];
    if (plainUserShellChipRange) {
      tokens.push({
        start: plainUserShellChipRange.start,
        end: plainUserShellChipRange.end,
        kind: "shell" as const,
      });
    }
    tokens.sort((left, right) => left.start - right.start);
    tokens.forEach((token, index) => {
      if (token.start < pos) return;
      if (token.start > pos) segments.push(draft.slice(pos, token.start));
      const tokenText = draft.slice(token.start, token.end);
      if (token.kind === "ultrathink") {
        segments.push(
          <span key={`chip-${index}-${token.start}`} data-composer-ultrathink-word>
            {Array.from(tokenText, (letter, letterIndex) => (
              <span key={letterIndex} className={`ade-ultrathink-letter-${letterIndex % ULTRATHINK_LETTER_COLORS.length}`}>
                {letter}
              </span>
            ))}
          </span>,
        );
        pos = token.end;
        return;
      }
      if (token.kind === "shell") {
        segments.push(
          <span
            key={`chip-${index}-${token.start}`}
            className="rounded-[4px] bg-cyan-500/16 px-0.5 text-cyan-100/92 shadow-[inset_0_0_0_1px_rgba(103,232,249,0.28)]"
            title="User shell · unsandboxed"
          >
            <span className="relative inline-block align-baseline">
              <span className="invisible whitespace-pre">{tokenText}</span>
              <span className="absolute inset-0 overflow-hidden text-ellipsis whitespace-nowrap">$</span>
            </span>
          </span>,
        );
        pos = token.end;
        return;
      }
      const displayText = token.kind === "mention"
        ? mentionLabels?.[tokenText]?.trim() || mentionLabelsRef.current.get(tokenText)?.trim() || tokenText
        : tokenText;
      const isLabeledMention = token.kind === "mention" && displayText !== tokenText;
      const mentionKind = token.kind === "mention" ? chatMentionKindFromToken(tokenText) : null;
      segments.push(
        <span
          key={`chip-${index}-${token.start}`}
          className={isLabeledMention
            ? undefined
            : "rounded-[4px] bg-violet-500/14 text-violet-100/92 shadow-[inset_0_0_0_1px_rgba(167,139,250,0.18)]"}
        >
          {isLabeledMention ? (
            // Size the overlay to the title, not the `@chat:<uuid>` token, so
            // the painted chip stays compact even before the rich editor mounts.
            <span className="relative inline-block max-w-[10.5rem] align-baseline" title={displayText}>
              <span className="invisible whitespace-pre" data-composer-mention-layout>
                {displayText}
              </span>
              <span
                className="absolute left-0 top-1/2 inline-flex max-w-full -translate-y-1/2 items-center gap-0.5 overflow-hidden rounded bg-violet-500/14 px-1 py-px text-violet-100/92 shadow-[inset_0_0_0_1px_rgba(167,139,250,0.18)]"
                data-composer-mention-display
              >
                {mentionKind ? (
                  <span
                    className="inline-flex h-3 w-3 shrink-0"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{ __html: mentionChipMarkSvg(mentionKind) }}
                  />
                ) : null}
                <span className="truncate">{displayText}</span>
              </span>
            </span>
          ) : displayText}
        </span>,
      );
      pos = token.end;
    });
    segments.push(draft.slice(pos));
    // Zero-width terminator keeps a trailing newline's final (empty) line
    // measurable so the overlay height matches the textarea's scrollHeight.
    segments.push("​");
    return segments;
  }, [draft, mentionLabels, plainComposerTokens, plainOverlayTokenCount, plainUltrathinkTokens, plainUserShellChipRange]);

  // Pre-warm the lane's quick-open file index as soon as the composer is
  // bound to a session so the first "@" query is served from a warm index.
  // The empty-query fileSearch is a cheap warm ping: it returns [] right away
  // and kicks the name-index build in the background.
  useEffect(() => {
    if (!sessionId) return;
    try {
      const warmPin = requireChatPin(chatApiPin(chatRuntimePinRef.current, !projectChatPane));
      void agentChatApiRef.current?.fileSearch?.({ sessionId, query: "" }, warmPin)?.catch?.(() => {});
    } catch {
      // warming is best-effort
    }
  }, [projectChatPane, chatRuntimePinKey, sessionId]);

  const revokePreviewUrl = useCallback((url: string | null | undefined) => {
    if (!url || !objectPreviewUrlsRef.current.has(url)) return;
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
    objectPreviewUrlsRef.current.delete(url);
  }, []);

  const rememberPreviewUrl = useCallback((path: string, url: string | null | undefined) => {
    if (!url) return;
    setImagePreviewUrls((current) => {
      const previous = current[path];
      if (previous === url) return current;
      return { ...current, [path]: url };
    });
  }, []);

  /**
   * Byte size of a file this composer staged, keyed by its staged path. Only
   * the composer can know this without a round trip — it held the `File`.
   * Kept alongside the preview URLs and dropped with them.
   */
  const rememberAttachmentSize = useCallback((path: string, size: number) => {
    if (!Number.isFinite(size) || size < 0) return;
    setAttachmentSizes((current) => (
      current[path] === size ? current : { ...current, [path]: size }
    ));
  }, []);

  /**
   * Forget everything this composer remembers about a staged path.
   *
   * Preview URL and byte size are two halves of one record — both are keyed by
   * the staged path and both are only knowable here — so they are dropped
   * together. Clearing only the preview left the size map growing for the
   * lifetime of the composer, one entry per file the user ever attached and
   * then removed.
   */
  const clearPreviewForPath = useCallback((path: string) => {
    setImagePreviewUrls((current) => {
      if (!current[path]) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
    setAttachmentSizes((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  }, []);

  const createObjectPreviewUrl = useCallback((file: File): string | null => {
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
    try {
      const url = URL.createObjectURL(file);
      objectPreviewUrlsRef.current.add(url);
      return url;
    } catch {
      return null;
    }
  }, []);

  const addPendingImageAttachment = useCallback((name: string, previewUrl: string | null): ChatAttachmentPendingImage => {
    const pending = {
      id: `pending-image-${Date.now()}-${++pendingImageAttachmentSequenceRef.current}`,
      name,
      previewUrl,
    };
    setPendingImageAttachments((current) => [...current, pending]);
    return pending;
  }, []);

  const dropPendingImageAttachment = useCallback((
    id: string,
    options: { markCancelled?: boolean } = {},
  ) => {
    if (options.markCancelled) cancelledPendingImageAttachmentsRef.current.add(id);
    pendingImageRetriesRef.current.delete(id);
    setPendingImageAttachments((current) => {
      return current.filter((entry) => entry.id !== id);
    });
  }, []);

  /** Remove (or cancel) a pending image: its tile and its token in the prompt go together. */
  const removePendingImageAttachment = useCallback((id: string) => {
    dropPendingImageAttachment(id, { markCancelled: true });
  }, [dropPendingImageAttachment]);

  /**
   * A pending image whose save failed stays, tile and token, marked failed,
   * until the user retries or removes it. `retry` runs the same upload again
   * for the same record.
   */
  const failPendingImageAttachment = useCallback((id: string, error: string | AttachmentError, retry: () => void) => {
    pendingImageRetriesRef.current.set(id, { retry, epoch: attachmentSessionEpochRef.current });
    const { text, connection } = typeof error === "string" ? { text: error, connection: false } : error;
    setPendingImageAttachments((current) => current.map((entry) => (
      entry.id === id ? { ...entry, error: text, connectionTrouble: connection } : entry
    )));
  }, []);

  const retryPendingImageAttachment = useCallback((id: string) => {
    const entry = pendingImageRetriesRef.current.get(id);
    if (!entry) return;
    pendingImageRetriesRef.current.delete(id);
    if (entry.epoch !== attachmentSessionEpochRef.current) return;
    setPendingImageAttachments((current) => current.map((record) => (record.id === id ? { ...record, error: null, connectionTrouble: false } : record)));
    entry.retry();
  }, []);

  // A chat switch takes the previous chat's uploading and failed images with
  // it: tiles, tokens (a draft saved with one keeps only a placeholder, which
  // the editor drops once its record is gone and every send strips), the
  // Retry closures, and the attach error. Their uploads see the new epoch and
  // drop their results.
  useEffect(() => {
    if (handledAttachmentSessionEpochRef.current === attachmentSessionEpochRef.current) return;
    handledAttachmentSessionEpochRef.current = attachmentSessionEpochRef.current;
    pendingImageRetriesRef.current.clear();
    cancelledPendingImageAttachmentsRef.current.clear();
    pendingAttachmentChipIdsRef.current.clear();
    queuedPendingAttachmentChipsRef.current = [];
    queuedAttachmentChipsRef.current = [];
    fileAddInProgressRef.current = false;
    setPendingImageAttachments((current) => (current.length ? [] : current));
    setAttachErrorState(null);
    setAttachRetryFiles(null);
  }, [sessionId]);

  const handleRemoveAttachment = useCallback((path: string) => {
    clearPreviewForPath(path);
    // A file kept on this device and taken out of the box: its bytes go.
    if (isHeldAttachmentPath(path)) releaseHeldAttachments([path]);
    onRemoveAttachment(path);
  }, [clearPreviewForPath, onRemoveAttachment]);

  const focusComposerInput = useCallback(() => {
    const target = useRichComposer ? richEditorRef.current : textareaRef.current;
    target?.focus({ preventScroll: true });
  }, [useRichComposer]);

  const focusLastImageAttachment = useCallback((): boolean => {
    const targets = Array.from(
      attachmentTrayRef.current?.querySelectorAll<HTMLElement>(CHAT_IMAGE_ATTACHMENT_FOCUS_SELECTOR) ?? [],
    );
    const target = targets.at(-1);
    if (!target) return false;
    target.focus({ preventScroll: true });
    return true;
  }, []);

  useEffect(() => {
    const previous = previousImagePreviewUrlsRef.current;
    // A preview that moved to an attachment's new path is still shown.
    const live = new Set(Object.values(imagePreviewUrls));
    for (const [path, previousUrl] of Object.entries(previous)) {
      if (imagePreviewUrls[path] !== previousUrl && !live.has(previousUrl)) {
        revokePreviewUrl(previousUrl);
      }
    }
    previousImagePreviewUrlsRef.current = imagePreviewUrls;
  }, [imagePreviewUrls, revokePreviewUrl]);

  useEffect(() => {
    const currentPendingIds = new Set(pendingImageAttachments.map((attachment) => attachment.id));
    const storedPreviewUrls = new Set(Object.values(imagePreviewUrls));
    for (const attachment of previousPendingImageAttachmentsRef.current) {
      const pendingPreviewUrl = attachment.previewUrl ?? null;
      if (!currentPendingIds.has(attachment.id) && (!pendingPreviewUrl || !storedPreviewUrls.has(pendingPreviewUrl))) {
        revokePreviewUrl(attachment.previewUrl);
      }
    }
    previousPendingImageAttachmentsRef.current = pendingImageAttachments;
  }, [imagePreviewUrls, pendingImageAttachments, revokePreviewUrl]);

  // Attachments the parent dropped (a send, a reset, a removal that did not
  // come through `handleRemoveAttachment`) take their per-path composer state
  // with them. Previews and sizes are pruned by the same rule so the two maps
  // cannot disagree about which paths this composer still knows.
  //
  // An attachment that kept its id but moved to a new path (a machine switch,
  // a saved annotation) keeps its record under the new path: the preview is
  // drawn from the bytes this window holds for the new path when it has them
  // (an annotation's new picture), else the old preview moves over (the same
  // bytes, copied).
  const previousChipPathByIdRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const currentPaths = new Set(attachments.map((attachment) => attachment.path));
    const previousPaths = previousAttachmentPathsRef.current;
    const previousPathById = previousChipPathByIdRef.current;
    const nextPathById = new Map<string, string>();
    const moved: Array<{ from: string; to: string; image: boolean }> = [];
    attachments.forEach((attachment, index) => {
      const id = chipIds[index];
      if (!id) return;
      nextPathById.set(id, attachment.path);
      const from = previousPathById.get(id);
      if (from && from !== attachment.path && !currentPaths.has(from)) {
        moved.push({ from, to: attachment.path, image: attachment.type === "image" });
      }
    });
    previousChipPathByIdRef.current = nextPathById;
    const isStale = (path: string): boolean => previousPaths.has(path) && !currentPaths.has(path);
    const carryAndPrune = <T,>(current: Record<string, T>, carried: (move: (typeof moved)[number], value: T | undefined) => T | undefined): Record<string, T> => {
      let next = current;
      for (const move of moved) {
        const value = carried(move, current[move.from]);
        if (value === undefined || next[move.to] !== undefined) continue;
        if (next === current) next = { ...current };
        next[move.to] = value;
      }
      for (const path of Object.keys(current)) {
        if (!isStale(path)) continue;
        if (next === current) next = { ...current };
        delete next[path];
      }
      return next;
    };
    setImagePreviewUrls((current) => carryAndPrune(current, (move, previousUrl) => {
      if (!move.image) return previousUrl;
      const source = draftAttachmentSource(move.to);
      if (source?.kind === "bytes") return `data:${draftAttachmentImageMimeType(source.filename)};base64,${source.data}`;
      return previousUrl;
    }));
    setAttachmentSizes((current) => carryAndPrune(current, (move, previousSize) => {
      const source = draftAttachmentSource(move.to);
      return source?.kind === "bytes" ? Math.floor((source.data.length * 3) / 4) : previousSize;
    }));
    previousAttachmentPathsRef.current = currentPaths;
  }, [attachments, chipIds]);

  /* ── Attachment picker effects ── */
  useEffect(() => {
    if (!attachmentPickerOpen) {
      setAttachmentBusy(false);
      setAttachmentQuery("");
      setAttachmentResults([]);
      setAttachmentCursor(0);
      return;
    }
    const timeout = window.setTimeout(() => attachmentInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timeout);
  }, [attachmentPickerOpen]);

  useEffect(() => {
    setAttachmentCursor((c) => Math.min(c, Math.max(attachmentResults.length - 1, 0)));
  }, [attachmentResults.length]);

  useEffect(() => {
    if (!attachmentPickerOpen) return;
    const query = attachmentQuery.trim();
    if (!query.length) {
      setAttachmentBusy(false);
      setAttachmentResults([]);
      setAttachmentSearchError(null);
      setAttachmentCursor(0);
      return;
    }
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      setAttachmentBusy(true);
      onSearchAttachments(query)
        .then((results) => {
          if (cancelled) return;
          setAttachmentSearchError(null);
          setAttachmentResults(results.filter((r) => !attachedPaths.has(r.path)));
          setAttachmentCursor(0);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setAttachmentResults([]);
          setAttachmentSearchError(ipcErrorMessage(error) || `${BRAND.NAME} couldn't search the files. Try again.`);
        })
        .finally(() => { if (!cancelled) setAttachmentBusy(false); });
    }, 120);
    return () => { cancelled = true; window.clearTimeout(timeout); };
  }, [attachmentPickerOpen, attachmentQuery, attachedPaths, onSearchAttachments]);

  const selectAttachment = (attachment: AgentChatFileRef) => {
    setAttachError(null);
    if (parallelChatMode && attachmentSlotsUsed >= PARALLEL_CHAT_MAX_ATTACHMENTS) {
      setAttachError(`You can attach up to ${PARALLEL_CHAT_MAX_ATTACHMENTS} files for parallel launch.`);
      return;
    }
    onAddAttachment(attachment);
    // A picked attachment has no caret position to belong to: its chip goes
    // at the end of the prompt.
    if (!attachedPaths.has(attachment.path)) queueAttachmentChip(attachment.path, { kind: "end" });
    setAttachmentPickerOpen(false);
  };

  /**
   * Stage files and hand them to the parent. `chipPlacement` is where their
   * inline chips go — the caret for a paste or a drop, the end for the picker.
   * A batch keeps its order: each later chip goes right after the one before.
   */
  const addFileAttachments = async (
    files: FileList | File[] | null | undefined,
    options: {
      chipPlacement?: AttachmentChipPlacement;
      /** Retry of this failed pending image (one file): same tile, same token. */
      retryPending?: ChatAttachmentPendingImage;
    } = {},
  ) => {
    const retryPending = options.retryPending ?? null;
    const ownerEpoch = attachmentSessionEpochRef.current;
    const sessionSwitched = () => attachmentSessionEpochRef.current !== ownerEpoch;
    // A retry that cannot start stays failed, with the reason, rather than "Saving" forever.
    const failRetry = (message: string | AttachmentError) => {
      if (sessionSwitched()) return;
      if (retryPending) failPendingImageAttachment(retryPending.id, message, () => void addFileAttachmentsRef.current(files, options));
    };
    if (attachmentPersistenceUnavailableReason) {
      setAttachError(attachmentPersistenceUnavailableReason);
      failRetry(attachmentPersistenceUnavailableReason);
      return;
    }
    if (!canAttach) {
      setAttachError(attachBlockedReason ?? "Attachments are unavailable right now.");
      failRetry(attachBlockedReason ?? "Attachments are unavailable right now.");
      return;
    }
    if (!files?.length) return;
    // A retry already holds its slot, and runs beside a batch still in flight.
    if (!retryPending) {
      if (parallelChatMode && attachmentSlotsUsed >= PARALLEL_CHAT_MAX_ATTACHMENTS) return;
      if (fileAddInProgressRef.current) return;
      fileAddInProgressRef.current = true;
      setAttachError(null);
      setAttachRetryFiles(null);
    }
    const retryable: File[] = [];
    let chipPlacement: AttachmentChipPlacement = options.chipPlacement ?? { kind: "end" };
    const attachmentOwnerBinding = attachmentMachineBinding;
    const attachmentApi = agentChatApiRef.current;
    // A personal pane's adapter knows its computer; it has no binding when no project is open.
    const attachmentApiPin = chatApiPin(attachmentOwnerBinding, !projectChatPane);
    try {
      let addedInBatch = 0;
      const initialSlotCount = attachmentSlotsUsed;
      // One probe per batch, not per file: the answer is a property of the
      // machine, and asking again mid-batch would only widen the window in
      // which half the files were staged under a different contract.
      const stagingMode = await readAttachmentStagingMode(attachmentApiPin, attachmentApi);
      for (const file of Array.from(files)) {
        if (sessionSwitched()) break;
        if (latestComposerMachineBindingRef.current?.key !== attachmentOwnerBinding?.key) {
          setAttachError("Files were not attached because the selected project or machine changed. Attach them again.");
          if (retryPending) dropPendingImageAttachment(retryPending.id);
          break;
        }
        if (!retryPending && parallelChatMode && initialSlotCount + addedInBatch >= PARALLEL_CHAT_MAX_ATTACHMENTS) {
          setAttachError(`You can attach up to ${PARALLEL_CHAT_MAX_ATTACHMENTS} files for parallel launch.`);
          break;
        }
        const sourceAttachmentName = file.name || "clipboard.png";
        const isHeicUpload = isHeicAttachment(sourceAttachmentName, file.type);
        const isImageAttachment = inferAttachmentType(sourceAttachmentName, file.type) === "image";
        const plan = planAttachmentStaging({
          mode: stagingMode,
          sourcePath: window.ade?.project?.getDroppedPath?.(file) ?? null,
          requiresByteConversion: isHeicUpload,
        });

        const rejection = attachmentPlanRejection(
          plan,
          file.name || "clipboard",
          file.size,
        );
        if (rejection) {
          setAttachError(rejection);
          if (retryPending) dropPendingImageAttachment(retryPending.id);
          continue;
        }

        // An image gets its tile and its token in the prompt at once, with the
        // local picture, and both follow the upload: done, or failed with Retry.
        const pendingImage = isImageAttachment
          ? retryPending ?? addPendingImageAttachment(sourceAttachmentName, isHeicUpload ? null : createObjectPreviewUrl(file))
          : null;
        const fileChipPlacement = pendingImage && !retryPending
          ? placePendingAttachmentChip(pendingImage, chipPlacement)
          : chipPlacement;
        try {
          // The two transports differ only in HOW the bytes reach the host.
          // Each yields the same three facts, and everything after — the
          // binding-changed guard, the cancelled-pending guard, the preview and
          // size bookkeeping, the hand-off to the parent — is identical, so it
          // is written once below. Duplicating it is how the two branches drift.
          let staged: StagedAttachment;
          if (plan.transport === "path") {
            const { path: stagedPath } = await withChatPin(attachmentApiPin, (chatPin) => attachmentApi.stageFileAttachment(
              {
                sourcePath: plan.sourcePath,
                filename: normalizeImageAttachmentFilename(sourceAttachmentName, file.type),
              },
              chatPin,
            ));
            staged = { path: stagedPath, mimeType: file.type || null, previewDataUrl: null };
            rememberDraftAttachmentSource(stagedPath, {
              kind: "local",
              // Staged on this computer, the copy is a snapshot: a later edit
              // or delete of the original cannot change what moves.
              sourcePath: attachmentOwnerBinding?.kind === "local" ? stagedPath : plan.sourcePath,
              filename: normalizeImageAttachmentFilename(sourceAttachmentName, file.type),
            });
          } else {
            staged = await stageAttachmentBytesFromFile({
              api: attachmentApi,
              file,
              filename: sourceAttachmentName,
              requiresHeicConversion: isHeicUpload,
              pin: attachmentApiPin,
              // The chat's computer rests: the bytes wait here for the send.
              holdOnDevice: holdWritesOnDevice,
            });
          }

          // Not attached after all: bytes held for it may go.
          const notAttached = () => {
            if (isHeldAttachmentPath(staged.path)) releaseHeldAttachments([staged.path]);
          };
          if (sessionSwitched()) {
            notAttached();
            break;
          }
          if (latestComposerMachineBindingRef.current?.key !== attachmentOwnerBinding?.key) {
            notAttached();
            if (pendingImage) dropPendingImageAttachment(pendingImage.id);
            setAttachError(`"${sourceAttachmentName}" was not attached because the selected machine changed. Attach it again.`);
            break;
          }
          if (pendingImage && cancelledPendingImageAttachmentsRef.current.has(pendingImage.id)) {
            notAttached();
            cancelledPendingImageAttachmentsRef.current.delete(pendingImage.id);
            continue;
          }
          const attachmentType = inferAttachmentType(staged.path, staged.mimeType);
          if (attachmentType === "image") {
            // A converted JPEG's data URL wins over the object URL for the
            // original: the HEIC the browser could not decode has no preview.
            rememberPreviewUrl(staged.path, staged.previewDataUrl ?? pendingImage?.previewUrl);
          }
          rememberAttachmentSize(staged.path, file.size);
          // Saved where the call went: a send to a chat elsewhere copies it there first.
          if (!isHeldAttachmentPath(staged.path)) rememberAttachmentMachine(staged.path, attachmentApiPin);
          const pastedLineCount = pastedTextFilesRef.current.get(file);
          if (pastedLineCount != null) {
            pastedTextLineCountsRef.current.set(staged.path, pastedLineCount);
            // The line count rides with the bytes, so the chip still reads
            // "Pasted · N lines" after the draft moves to another machine.
            const source = draftAttachmentSource(staged.path);
            if (source?.kind === "bytes") {
              rememberDraftAttachmentSource(staged.path, { ...source, pastedLines: pastedLineCount });
            }
          }
          onAddAttachment({
            path: staged.path,
            type: attachmentType,
            ...(isPastedTextAttachmentFile(file) ? { intent: "user_prompt" as const } : {}),
          });
          queueAttachmentChip(staged.path, fileChipPlacement);
          chipPlacement = { kind: "afterChip", path: staged.path, fallback: chipPlacement };
          if (pendingImage) dropPendingImageAttachment(pendingImage.id);
          addedInBatch += 1;
        } catch (error) {
          if (sessionSwitched()) break;
          const message = attachmentErrorMessage(error, sourceAttachmentName, attachmentMachineUpdatingNow(latestComposerMachineBindingRef.current, composerMachineLabelRef.current));
          if (pendingImage && cancelledPendingImageAttachmentsRef.current.has(pendingImage.id)) {
            cancelledPendingImageAttachmentsRef.current.delete(pendingImage.id);
            continue;
          }
          // A pending image never stays "Saving" after a failure: it turns
          // failed (tile and token) with Retry, which stages the same bytes
          // again. A HEIC that cannot convert never will, so it goes.
          if (pendingImage && !(error instanceof AttachmentConversionError)) {
            failPendingImageAttachment(
              pendingImage.id,
              message,
              () => void addFileAttachmentsRef.current([file], { chipPlacement: fileChipPlacement, retryPending: pendingImage }),
            );
            continue;
          }
          if (pendingImage) dropPendingImageAttachment(pendingImage.id);
          setAttachError(message);
          if (!(error instanceof AttachmentConversionError)) retryable.push(file);
        }
      }
    } catch (error) {
      // Only a retry has a tile to mark; a batch's probe failing reads as before.
      if (sessionSwitched()) return;
      if (!retryPending) throw error;
      failRetry(attachmentErrorMessage(error, retryPending.name, attachmentMachineUpdatingNow(latestComposerMachineBindingRef.current, composerMachineLabelRef.current)));
    } finally {
      // After a switch the flag and the retry list belong to the new chat.
      if (!retryPending && !sessionSwitched()) {
        fileAddInProgressRef.current = false;
        setAttachRetryFiles(retryable.length ? retryable : null);
      }
    }
  };
  addFileAttachmentsRef.current = addFileAttachments;

  /**
   * Attach the clipboard's image through the host, which fits an oversized one
   * under the ceiling. `fallbackFiles` are what the paste event carried: when
   * the clipboard holds no bitmap after all (a file copied in Finder, say),
   * they go through the normal path, which says why it refuses one.
   */
  const addNativeClipboardImageAttachment = async (
    chipPlacement: AttachmentChipPlacement = { kind: "end" },
    fallbackFiles?: File[],
  ) => {
    if (attachmentPersistenceUnavailableReason) {
      setAttachError(attachmentPersistenceUnavailableReason);
      return;
    }
    if (!canAttach) {
      // The normal path is the one that says why attaching is blocked.
      if (fallbackFiles?.length) void addFileAttachments(fallbackFiles);
      return;
    }
    if (parallelChatMode && attachmentSlotsUsed >= PARALLEL_CHAT_MAX_ATTACHMENTS) return;
    if (fileAddInProgressRef.current) return;
    fileAddInProgressRef.current = true;
    setAttachError(null);
    // The paste event's own copy of the picture, when it carried one, shows at
    // once; otherwise the clipboard read below fills it in a moment later.
    const [eventImage] = fallbackFiles ?? [];
    const pendingImage = addPendingImageAttachment(
      "clipboard.png",
      eventImage?.type.startsWith("image/") && !isHeicAttachment(eventImage.name, eventImage.type) ? createObjectPreviewUrl(eventImage) : null,
    );
    const pendingChipPlacement = placePendingAttachmentChip(pendingImage, chipPlacement);
    let clipboardWasEmpty = false;
    const ownerEpoch = attachmentSessionEpochRef.current;
    try {
      const image = await window.ade.app.readClipboardImage();
      if (attachmentSessionEpochRef.current !== ownerEpoch) return;
      if (!image) {
        dropPendingImageAttachment(pendingImage.id);
        clipboardWasEmpty = true;
        return;
      }
      // The picture shows at once. On a slow link to the chat's machine the
      // upload below can take a while, and an empty tile reads as "nothing
      // happened".
      const localPreview = `data:${image.mimeType};base64,${image.data}`;
      setPendingImageAttachments((current) => current.map((entry) => (
        entry.id === pendingImage.id ? { ...entry, previewUrl: localPreview } : entry
      )));
      await uploadClipboardImage(image, localPreview, pendingImage, pendingChipPlacement);
    } catch (error) {
      if (attachmentSessionEpochRef.current !== ownerEpoch) return;
      // Reading this computer's clipboard failed: nothing to retry with.
      dropPendingImageAttachment(pendingImage.id);
      setAttachError(attachmentErrorMessage(error, "the clipboard image", attachmentMachineUpdatingNow(latestComposerMachineBindingRef.current, composerMachineLabelRef.current)));
    } finally {
      if (attachmentSessionEpochRef.current === ownerEpoch) fileAddInProgressRef.current = false;
      if (clipboardWasEmpty && fallbackFiles?.length) void addFileAttachments(fallbackFiles);
    }
  };

  /**
   * Save clipboard bytes on the chat's machine and hand the file to the
   * parent. A failure leaves the pending image failed, tile and token, with a
   * Retry that saves the same bytes again (a fresh temp file: a first save
   * that landed unseen is never attached twice).
   */
  const uploadClipboardImage = async (
    image: { data: string; mimeType: string; filename?: string | null },
    localPreview: string,
    pendingImage: ChatAttachmentPendingImage,
    pendingChipPlacement: AttachmentChipPlacement,
  ) => {
    const attachmentOwnerBinding = attachmentMachineBinding;
    const attachmentApi = agentChatApiRef.current;
    const attachmentApiPin = chatApiPin(attachmentOwnerBinding, !projectChatPane);
    const filename = image.filename || "clipboard.png";
    const ownerEpoch = attachmentSessionEpochRef.current;
    const retry = () => void uploadClipboardImageRef.current(image, localPreview, pendingImage, pendingChipPlacement);
    // A Retry runs this directly: when attachments can't be saved now (or the
    // composer is locked), it stays failed with the reason, and nothing is
    // saved. Not `canAttach`: this image already holds its attachment slot.
    const blockedReason = attachmentPersistenceUnavailableReason
      ?? (composerInputLocked ? composerInputLockMessage ?? "Chat input is locked" : null);
    if (blockedReason) {
      setAttachError(blockedReason);
      failPendingImageAttachment(pendingImage.id, blockedReason, retry);
      return;
    }
    try {
      // The chat's computer rests: the picture waits here for the send, up to
      // the ceiling a copy to a resting computer has (the larger one is copied
      // at once, as before, and refused or fitted there).
      const heldPath = holdWritesOnDevice && image.data.length <= maxBase64EncodedLength(LEGACY_MAX_CHAT_ATTACHMENT_BYTES)
        ? holdAttachmentBytes({ data: image.data, filename, mimeType: image.mimeType || null })
        : null;
      const { path: tempPath } = heldPath
        ? { path: heldPath }
        : await withChatPin(attachmentApiPin, (chatPin) => attachmentApi.saveTempAttachment({
          data: image.data,
          filename,
        }, chatPin));
      // Not attached after all: bytes held for it may go.
      const notAttached = () => {
        if (heldPath) releaseHeldAttachments([heldPath]);
      };
      if (attachmentSessionEpochRef.current !== ownerEpoch) return notAttached();
      if (latestComposerMachineBindingRef.current?.key !== attachmentOwnerBinding?.key) {
        notAttached();
        dropPendingImageAttachment(pendingImage.id);
        setAttachError("Clipboard image was not attached because the selected machine changed. Paste it again.");
        return;
      }
      if (cancelledPendingImageAttachmentsRef.current.has(pendingImage.id)) {
        notAttached();
        cancelledPendingImageAttachmentsRef.current.delete(pendingImage.id);
        return;
      }
      rememberPreviewUrl(tempPath, localPreview);
      if (!heldPath) rememberAttachmentMachine(tempPath, attachmentApiPin);
      onAddAttachment({ path: tempPath, type: inferAttachmentType(tempPath, image.mimeType) });
      queueAttachmentChip(tempPath, pendingChipPlacement);
      dropPendingImageAttachment(pendingImage.id);
    } catch (error) {
      if (attachmentSessionEpochRef.current !== ownerEpoch) return;
      if (cancelledPendingImageAttachmentsRef.current.has(pendingImage.id)) {
        cancelledPendingImageAttachmentsRef.current.delete(pendingImage.id);
        return;
      }
      failPendingImageAttachment(pendingImage.id, attachmentErrorMessage(error, filename, attachmentMachineUpdatingNow(latestComposerMachineBindingRef.current, composerMachineLabelRef.current)), retry);
    }
  };
  const uploadClipboardImageRef = useRef(uploadClipboardImage);
  uploadClipboardImageRef.current = uploadClipboardImage;

  const addImageUrlAttachment = useCallback((url: string): boolean => {
    if (!canAttach) return false;
    if (parallelChatMode && attachmentSlotsUsed >= PARALLEL_CHAT_MAX_ATTACHMENTS) {
      setAttachError(`You can attach up to ${PARALLEL_CHAT_MAX_ATTACHMENTS} files for parallel launch.`);
      return false;
    }
    setAttachError(null);
    onAddAttachment({ path: url, type: "image-url", url });
    return true;
  }, [attachmentSlotsUsed, canAttach, onAddAttachment, parallelChatMode, setAttachError]);

  const addImageUrlFromTransfer = useCallback((
    data: DataTransfer | React.ClipboardEvent<HTMLElement>["clipboardData"],
    options?: { showNotice?: boolean; chipPlacement?: AttachmentChipPlacement },
  ): boolean => {
    const url = normalizeImageAttachmentUrl(data.getData("text/uri-list"))
      ?? normalizeImageAttachmentUrl(data.getData("text/plain"));
    if (!url) return false;
    const alreadyAttached = attachmentsRef.current.some((attachment) => attachment.path === url);
    const attached = addImageUrlAttachment(url);
    if (attached && !alreadyAttached) queueAttachmentChip(url, options?.chipPlacement ?? { kind: "end" });
    if (attached && options?.showNotice) {
      setAttachNotice({ message: "Image URL attached", undoPath: url });
    }
    return attached;
  }, [addImageUrlAttachment, queueAttachmentChip]);

  const canAttachRef = useRef(canAttach);
  canAttachRef.current = canAttach;
  const addImageUrlFromTransferRef = useRef(addImageUrlFromTransfer);
  addImageUrlFromTransferRef.current = addImageUrlFromTransfer;
  const attachmentDropTarget = useMemo<AgentChatAttachmentDropTarget>(() => ({
    canHandle: (dataTransfer) => canAttachRef.current
      && (
        dataTransfer.files.length > 0
        || dataTransfer.types.includes("Files")
        || dataTransfer.types.includes("text/uri-list")
    ),
    handle: (dataTransfer) => {
      if (!canAttachRef.current) return;
      if (dataTransfer.files.length > 0) {
        void addFileAttachmentsRef.current(dataTransfer.files);
        return;
      }
      addImageUrlFromTransferRef.current(dataTransfer);
    },
  }), []);

  useEffect(() => {
    onRegisterDropTarget?.(attachmentDropTarget);
    return () => onRegisterDropTarget?.(null);
  }, [attachmentDropTarget, onRegisterDropTarget]);

  const captureRichSelection = useCallback(() => {
    const editor = richEditorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;
    richSelectionRef.current = range.cloneRange();
  }, []);

  const serializeRichEditor = useCallback((): string => {
    const editor = richEditorRef.current;
    if (!editor) return draft;
    return serializeComposerDom(editor).text;
  }, [draft]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const captureTextareaEdit = () => {
      if (!textarea) return;
      pendingDraftEditIntentRef.current = {
        previousText: textarea.value,
        selectionStart: textarea.selectionStart ?? textarea.value.length,
        selectionEnd: textarea.selectionEnd ?? textarea.value.length,
      };
    };
    textarea?.addEventListener("beforeinput", captureTextareaEdit);

    const editor = richEditorRef.current;
    const captureRichEdit = () => {
      if (!editor) return;
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (
        !range
        || !(range.startContainer === editor || editor.contains(range.startContainer))
        || !(range.endContainer === editor || editor.contains(range.endContainer))
      ) {
        pendingDraftEditIntentRef.current = null;
        return;
      }
      const previousText = serializeComposerDom(editor).text;
      pendingDraftEditIntentRef.current = {
        previousText,
        selectionStart: serializedComposerOffsetAt(
          editor,
          range.startContainer,
          range.startOffset,
          previousText,
        ),
        selectionEnd: serializedComposerOffsetAt(
          editor,
          range.endContainer,
          range.endOffset,
          previousText,
        ),
      };
    };
    editor?.addEventListener("beforeinput", captureRichEdit);
    return () => {
      textarea?.removeEventListener("beforeinput", captureTextareaEdit);
      editor?.removeEventListener("beforeinput", captureRichEdit);
    };
  }, [useRichComposer]);

  const emitRichDraft = useCallback((value: string, editIntent?: ComposerDraftEditIntent) => {
    lastSerializedDraftRef.current = value;
    const pending = unackedLocalDraftsRef.current;
    if (pending[pending.length - 1] !== value) {
      pending.push(value);
      if (pending.length > 32) pending.shift();
    }
    onDraftChange(value, editIntent);
  }, [onDraftChange]);

  const syncRichDraft = useCallback(() => {
    if (!useRichComposer) return;
    const editor = richEditorRef.current;
    if (!editor) return;
    emitRichDraft(serializeRichEditor());
    captureRichSelection();
  }, [captureRichSelection, emitRichDraft, serializeRichEditor, useRichComposer]);

  // "ultrathink" is a word in the message, so the draft is its only state: the
  // switch adds or removes the word, typing it turns the switch on, and sending
  // clears it with the draft. It works the same on any machine.
  const ultrathinkReadable = providerReadsUltrathink(sessionProvider)
    && sourceReadsUltrathink
    && !parallelChatMode;
  const [richUltrathinkActive, setRichUltrathinkActive] = useState(false);
  useLayoutEffect(() => {
    if (useRichComposer && ultrathinkReadable) {
      setRichUltrathinkActive(hasUltrathinkKeywordInEditableText(richEditorRef.current));
    }
  }, [draft, ultrathinkReadable, useRichComposer]);
  const ultrathinkActive = ultrathinkReadable && (useRichComposer
    ? richUltrathinkActive
    : hasUltrathinkKeyword(draft, plainUltrathinkExcludedRanges));
  const ultrathinkDraftRef = useRef(draft);
  useLayoutEffect(() => {
    ultrathinkDraftRef.current = draft;
  }, [draft]);
  const setUltrathinkKeyword = useCallback((enabled: boolean) => {
    if (!useRichComposer) {
      const currentDraft = ultrathinkDraftRef.current;
      onDraftChange(enabled
        ? addUltrathinkKeyword(currentDraft, plainUltrathinkExcludedRangesRef.current)
        : removeUltrathinkKeyword(currentDraft, plainUltrathinkExcludedRangesRef.current));
      return;
    }
    const editor = richEditorRef.current;
    if (!editor) return;
    // Edit the editor's text nodes in place so chips and links survive.
    if (enabled) {
      const text = serializeRichEditor();
      if (hasUltrathinkKeywordInEditableText(editor)) return;
      if (text.trimStart().startsWith("/")) {
        editor.append(document.createTextNode(/\s$/.test(text) || !text ? "ultrathink" : " ultrathink"));
      } else {
        editor.insertBefore(document.createTextNode("ultrathink "), editor.firstChild);
      }
    } else {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const textNode = node as Text;
        if (textNode.parentElement?.closest("[contenteditable='false']")) continue;
        const next = removeUltrathinkKeyword(textNode.data);
        if (next !== textNode.data) textNode.data = next;
      }
    }
    syncRichDraft();
  }, [onDraftChange, serializeRichEditor, syncRichDraft, useRichComposer]);
  // `setUltrathinkKeyword` changes with every draft (it serializes the editor);
  // the effort picker gets a stable handle that calls the latest one, so it
  // re-renders only when the switch itself moves.
  const setUltrathinkKeywordLatest = useLatestCallback(setUltrathinkKeyword);
  const ultrathinkControl = useMemo(
    () => (ultrathinkReadable ? { active: ultrathinkActive, onChange: setUltrathinkKeywordLatest } : null),
    [setUltrathinkKeywordLatest, ultrathinkActive, ultrathinkReadable],
  );
  // The rich editor's text changes outside React (typing, chips, a quote
  // promoting the textarea), so repaint the colours on its own mutations.
  const ultrathinkHighlightOwner = useId();
  useEffect(() => {
    const editor = useRichComposer && ultrathinkReadable ? richEditorRef.current : null;
    paintUltrathinkHighlights(ultrathinkHighlightOwner, editor);
    if (!editor) return;
    const observer = new MutationObserver((records) => {
      const nodeContainsKeyword = (node: Node): boolean => {
        if (node instanceof Element && node.closest("[contenteditable='false']")) return false;
        return hasUltrathinkKeyword(node.textContent ?? "");
      };
      const needsRepaint = records.some((record) => {
        if (record.type === "characterData") {
          const text = record.target as Text;
          if (text.parentElement?.closest("[contenteditable='false']")) return false;
          // Repaint only when the edited node used to contain, or now contains,
          // a keyword. This catches edits inside, beside, and across the word;
          // unrelated text mutations leave CSS Ranges alone.
          return hasUltrathinkKeyword(record.oldValue ?? "") || hasUltrathinkKeyword(text.data);
        }
        return [...record.addedNodes, ...record.removedNodes].some(nodeContainsKeyword);
      });
      if (needsRepaint) paintUltrathinkHighlights(ultrathinkHighlightOwner, editor);
    });
    observer.observe(editor, { childList: true, characterData: true, characterDataOldValue: true, subtree: true });
    return () => {
      observer.disconnect();
      paintUltrathinkHighlights(ultrathinkHighlightOwner, null);
    };
  }, [ultrathinkHighlightOwner, ultrathinkReadable, useRichComposer]);

  // Applied on the first commit where the editor that will hold the text
  // exists: a quote promotes the plain textarea to the rich editor one render
  // later, and focusing the textarea in between would put the caret in an
  // element that is about to unmount.
  const appliedFocusRequestRef = useRef(focusRequest);
  useEffect(() => {
    if (focusRequest === appliedFocusRequestRef.current) return;
    appliedFocusRequestRef.current = focusRequest;
    focusComposerInput();
  }, [focusComposerInput, focusRequest]);
  const appliedCaretToEndRequestRef = useRef(caretToEndRequest);
  useEffect(() => {
    if (caretToEndRequest === appliedCaretToEndRequestRef.current) return;
    // The plain box is about to become the rich one: the caret goes there.
    if (!useRichComposer && draftNeedsRichEditor()) return;
    appliedCaretToEndRequestRef.current = caretToEndRequest;
    if (useRichComposer) {
      const editor = richEditorRef.current;
      if (!editor) return;
      let tail = editor.lastChild;
      if (!(tail instanceof Text) || !/[ \u00a0]$/.test(tail.textContent ?? "")) {
        tail = document.createTextNode(" ");
        editor.appendChild(tail);
        // Keep the draft equal to the editor, or the next render would
        // treat the space as an outside edit and reset the editor.
        syncRichDraft();
      }
      const range = document.createRange();
      range.setStart(tail, (tail.textContent ?? "").length);
      range.collapse(true);
      editor.focus({ preventScroll: true });
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      richSelectionRef.current = range.cloneRange();
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  });
  const getRichCursorTextOffset = useCallback((): number => {
    const editor = richEditorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.rangeCount) return serializeRichEditor().length;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return serializeRichEditor().length;
    // The same caret space `restoreRichCaretAtTextOffset` and
    // `rangeAtComposerTextOffset` resolve, so reading the caret and putting it
    // back is one round trip and never drifts by a chip or a collapsed space.
    return composerCursorOffsetAt(editor, range.startContainer, range.startOffset);
  }, [serializeRichEditor]);

  /**
   * The caret as an offset in the serialized draft text, for the checks that
   * compare against `serializeRichEditor()` (prompt-history line breaks). A
   * line break counts there but the caret space resolves it to the next line,
   * and a context card counts as one space, so the two are not interchangeable.
   */
  const getRichDraftCursorOffset = useCallback((): number => {
    const editor = richEditorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.rangeCount) return serializeRichEditor().length;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return serializeRichEditor().length;
    return serializedComposerOffsetAt(editor, range.startContainer, range.startOffset);
  }, [serializeRichEditor]);

  /**
   * Where a chip for an attachment arriving now should go: the caret, as a
   * serialized-text offset. Read at the moment of the paste or drop, because
   * staging is async and the chip lands after the bytes do.
   */
  const captureAttachmentChipPlacement = (): AttachmentChipPlacement => {
    if (useRichComposer) {
      const editor = richEditorRef.current;
      const selection = window.getSelection();
      const live = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const range = live && editor?.contains(live.startContainer) ? live : richSelectionRef.current;
      if (!editor || !range || !editor.contains(range.startContainer)) return { kind: "end" };
      return { kind: "offset", offset: getRichCursorTextOffset(), refocus: document.activeElement === editor };
    }
    const textarea = textareaRef.current;
    if (textarea && document.activeElement === textarea) {
      return { kind: "offset", offset: textarea.selectionEnd ?? textarea.value.length, refocus: true };
    }
    const lastCaret = lastPlainSelectionRef.current;
    return lastCaret != null ? { kind: "offset", offset: lastCaret, refocus: false } : { kind: "end" };
  };

  const updateSmartLinkChipNode = useCallback((chip: HTMLElement, preview: SmartLinkPreview) => {
    // Label and glyph come from the shared chip model, not from smartLinks'
    // own helpers. Without this the composer and the transcript disagree about
    // the SAME url: the composer drew "ADE · pr/arul28/ade/1237" while the sent
    // message drew "#1237", because only the transcript had been migrated.
    const chipModel = chipFromSmartLink(preview);
    const chipLabel = chipDisplayLabel(chipModel);
    chip.dataset.chipKind = chipModel.kind;
    const label = chip.querySelector<HTMLElement>("[data-smart-link-label]");
    if (label) label.textContent = chipLabel;
    chip.dataset.smartLinkTitle = preview.title ?? "";
    chip.title = preview.title ? `${preview.title}\n${preview.url}` : preview.url;
    chip.setAttribute("aria-label", `Link: ${chipLabel}. ${preview.url}`);

    const icon = chip.querySelector<HTMLElement>("[data-smart-link-icon]");
    if (!icon) return;
    icon.replaceChildren();
    if (preview.iconDataUrl) {
      icon.className = SMART_LINK_ICON_MARK_CLASS;
      const image = document.createElement("img");
      image.src = preview.iconDataUrl;
      image.alt = "";
      image.draggable = false;
      image.className = "h-full w-full rounded-[2px] object-contain";
      icon.appendChild(image);
      return;
    }
    // Catalogued providers (GitHub, Linear, ADE) and the generic web fallback
    // render their real brand mark; only an unknown provider drops to the
    // text monogram.
    const markSvg = smartLinkChipMarkSvg(preview.provider);
    if (markSvg) {
      icon.className = SMART_LINK_ICON_MARK_CLASS;
      icon.innerHTML = markSvg;
      return;
    }
    icon.className = SMART_LINK_ICON_GLYPH_CLASS;
    icon.textContent = chipGlyph(chipModel.kind);
  }, []);

  const createSmartLinkChipNode = useCallback((initial: SmartLinkPreview): HTMLElement => {
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.tabIndex = 0;
    chip.role = "button";
    chip.dataset.smartLinkUrl = initial.url;
    chip.dataset.composerChip = "smart-link";
    chip.dataset.composerChipText = initial.url;
    chip.className = "ade-chip cursor-default";

    const icon = document.createElement("span");
    icon.dataset.smartLinkIcon = "true";
    icon.className = SMART_LINK_ICON_GLYPH_CLASS;
    chip.appendChild(icon);

    const label = document.createElement("span");
    label.dataset.smartLinkLabel = "true";
    label.className = "max-w-[238px] truncate";
    chip.appendChild(label);
    updateSmartLinkChipNode(chip, initial);

    const cacheable = initial.provider === "generic" || initial.provider === "ade";
    let request = cacheable ? smartLinkPreviewCacheRef.current.get(initial.url) : undefined;
    if (!request) {
      request = window.ade.agentChat.resolveSmartLinkPreview({ url: initial.url }).catch(() => initial);
      if (cacheable) smartLinkPreviewCacheRef.current.set(initial.url, request);
    }
    void request.then((resolved) => {
      if (!resolved || !chip.isConnected || chip.dataset.smartLinkUrl !== resolved.url) return;
      updateSmartLinkChipNode(chip, resolved);
    });
    return chip;
  }, [updateSmartLinkChipNode]);

  const restoreRichCaretAtTextOffset = useCallback((editor: HTMLElement, requestedOffset: number) => {
    const selection = window.getSelection();
    if (!selection) return;
    const point = composerPointAtCursorOffset(editor, requestedOffset);
    const range = document.createRange();
    range.setStart(point.node, point.offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    richSelectionRef.current = range.cloneRange();
  }, []);

  const tokenizeSmartLinksInEditor = useCallback((options?: { preserveCaret?: boolean; skipSync?: boolean }) => {
    const editor = richEditorRef.current;
    if (!editor || imeComposingRef.current) return false;
    const selection = window.getSelection();
    const hasSelectionInEditor = Boolean(
      selection
      && selection.rangeCount > 0
      && editor.contains(selection.getRangeAt(0).startContainer),
    );
    const shouldPreserveCaret = options?.preserveCaret !== false && (document.activeElement === editor || hasSelectionInEditor);
    const cursorOffset = shouldPreserveCaret ? getRichCursorTextOffset() : null;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || parent.closest("[data-composer-chip], [data-ios-context-id], [data-app-control-context-id], [data-built-in-browser-context-id]")) {
          return NodeFilter.FILTER_REJECT;
        }
        return findSmartLinks(node.textContent ?? "").length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const nodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      nodes.push(current as Text);
      current = walker.nextNode();
    }
    if (!nodes.length) return false;
    for (const node of nodes) {
      const text = node.textContent ?? "";
      const links = findSmartLinks(text);
      if (!links.length) continue;
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const link of links) {
        if (link.start > offset) fragment.append(document.createTextNode(text.slice(offset, link.start)));
        fragment.append(createSmartLinkChipNode(link));
        offset = link.end;
      }
      if (offset < text.length) fragment.append(document.createTextNode(text.slice(offset)));
      node.replaceWith(fragment);
    }
    if (cursorOffset !== null) restoreRichCaretAtTextOffset(editor, cursorOffset);
    if (!options?.skipSync) syncRichDraft();
    return true;
  }, [createSmartLinkChipNode, getRichCursorTextOffset, restoreRichCaretAtTextOffset, syncRichDraft]);

  const removeSmartLinkNode = useCallback((node: HTMLElement) => {
    const editor = richEditorRef.current;
    if (!editor || !editor.contains(node)) return;
    const parent = node.parentNode;
    const index = parent ? Array.prototype.indexOf.call(parent.childNodes, node) as number : -1;
    const next = node.nextSibling;
    node.remove();
    if (next?.nodeType === Node.TEXT_NODE && next.textContent?.startsWith(" ")) {
      next.textContent = next.textContent.slice(1);
    }
    setSelectedSmartLinkNode(null);
    editor.focus({ preventScroll: true });
    if (parent?.isConnected && index >= 0) {
      const range = document.createRange();
      range.setStart(parent, Math.min(index, parent.childNodes.length));
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      richSelectionRef.current = range.cloneRange();
    }
    syncRichDraft();
  }, [syncRichDraft]);

  /** The element right before (or after) a collapsed caret in the editor, if any. */
  const findAdjacentEditorElement = useCallback((direction: "backward" | "forward"): HTMLElement | null => {
    const editor = richEditorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !editor.contains(range.startContainer)) return null;
    let candidate: Node | null = null;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const text = range.startContainer.textContent ?? "";
      if (direction === "backward" && range.startOffset === 0) candidate = range.startContainer.previousSibling;
      if (direction === "forward" && range.startOffset === text.length) candidate = range.startContainer.nextSibling;
    } else {
      candidate = range.startContainer.childNodes[direction === "backward" ? range.startOffset - 1 : range.startOffset] ?? null;
    }
    return candidate instanceof HTMLElement ? candidate : null;
  }, []);

  const removeAdjacentSmartLink = useCallback((direction: "backward" | "forward"): boolean => {
    const candidate = findAdjacentEditorElement(direction);
    if (!candidate) return false;
    if (!candidate.dataset.smartLinkUrl && candidate.dataset.composerChip !== "chat-context") return false;
    removeSmartLinkNode(candidate);
    return true;
  }, [findAdjacentEditorElement, removeSmartLinkNode]);

  const setRichEditorText = useCallback((text: string) => {
    const editor = richEditorRef.current;
    if (!editor) return;
    editor.textContent = text;
    lastSerializedDraftRef.current = text;
    unackedLocalDraftsRef.current = [];
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    richSelectionRef.current = range.cloneRange();
  }, []);

  // Re-evaluate the plain-textarea trigger at the given caret. Typing paths
  // pass openIfNew=true; caret-move paths pass false so cursor movement can
  // close or retarget an open menu but never open one.
  const evaluatePlainTrigger = useCallback((node: HTMLTextAreaElement, caret: number, openIfNew: boolean) => {
    const trigger = detectComposerTrigger(node.value, caret);
    if (!trigger) {
      closeCommandMenu();
      return;
    }
    if (composerTriggerHasConfirmedPrefix(node.value, trigger, {
      isFile: (body) => attachedPaths.has(body),
      isMention: isChatMentionTokenBody,
    })) {
      closeCommandMenuKeepingDismissal();
      return;
    }
    if (!allowCommandMenuTrigger(trigger)) {
      closeCommandMenuKeepingDismissal();
      return;
    }
    if (!openIfNew) {
      setCommandMenuTrigger((current) => {
        if (!current) return current;
        return trigger.type !== current.type || trigger.start !== current.start || trigger.query !== current.query
          ? trigger
          : current;
      });
      return;
    }
    setCommandMenuTrigger(trigger);
    const anchor = getCommandMenuAnchor(node);
    if (anchor) setCommandMenuAnchor(anchor);
  }, [allowCommandMenuTrigger, attachedPaths, closeCommandMenu, closeCommandMenuKeepingDismissal, setCommandMenuTrigger]);

  const restoreTextareaCaret = useCallback((caret: number) => {
    lastPlainSelectionRef.current = caret;
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus({ preventScroll: true });
      try {
        node.setSelectionRange(caret, caret);
      } catch {
        // selection may not apply if the node is detached; ignore
      }
      resizeTextarea();
    });
  }, [resizeTextarea]);

  const createComposerTokenChipNode = useCallback((
    kind: "file" | "command" | "mention",
    text: string,
    // Mentions serialize to an opaque `@chat:<id>` pointer, so the chip shows a
    // human label instead. Files/commands keep label === serialized text.
    displayLabel?: string,
  ): HTMLElement => {
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.composerChip = kind;
    chip.dataset.composerChipText = text;
    const mentionKind = kind === "mention" ? chatMentionKindFromToken(text) : null;
    const iconKind: ComposerAtChipKind | null = kind === "file" ? "file" : mentionKind;
    chip.className = iconKind && kind !== "command" ? COMPOSER_MENTION_CHIP_CLASS : COMPOSER_TOKEN_CHIP_CLASS;
    if (iconKind) chip.dataset.composerChipKind = iconKind;
    const chipKind = kind === "command" ? "skill" : kind === "file" ? "file" : mentionKind;
    if (chipKind) chip.dataset.chipKind = chipKind;
    // An untitled entity can produce an empty displayLabel; fall back to the
    // serialized token so a chip is never visually blank.
    const chipLabel = displayLabel?.trim() || null;
    chip.title = chipLabel && chipLabel !== text ? `${chipLabel} — ${text}` : text;
    if (iconKind) {
      const icon = document.createElement("span");
      icon.dataset.composerChipIcon = "true";
      icon.className = COMPOSER_TOKEN_CHIP_ICON_CLASS;
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = mentionChipMarkSvg(iconKind);
      chip.appendChild(icon);
    }
    const label = document.createElement("span");
    label.dataset.composerChipLabel = "true";
    label.className = "truncate";
    label.textContent = chipLabel ?? text;
    chip.appendChild(label);
    return chip;
  }, []);

  /**
   * Bring one attachment chip in line with its attachment's current label:
   * token, visible text, and icon (the thumbnail once a preview URL exists).
   */
  const updateAttachmentChipNode = useCallback((
    chip: HTMLElement,
    attachment: AgentChatFileRef,
    label: AttachmentLabel,
    id: string,
  ) => {
    chip.dataset.composerChipText = label.token;
    if (chip.dataset.composerAttachmentId !== id) chip.dataset.composerAttachmentId = id;
    if (chip.dataset.composerAttachmentPath !== attachment.path) {
      // The same attachment at a new path (a machine switch, a saved
      // annotation): its thumbnail is redrawn from the new path's preview.
      chip.dataset.composerAttachmentPath = attachment.path;
      const staleIcon = chip.querySelector<HTMLElement>("[data-composer-chip-icon]");
      if (staleIcon) delete staleIcon.dataset.composerAttachmentGlyph;
    }
    const pastedLines = label.kind === "file"
      ? pastedTextLineCountsRef.current.get(attachment.path) ?? draftAttachmentPastedLines(attachment.path) ?? undefined
      : undefined;
    const display = pastedLines != null
      ? pastedTextChipLabel(pastedLines)
      : `${label.kind === "image" ? "Image" : "File"} ${label.ordinal}`;
    const labelNode = chip.querySelector<HTMLElement>("[data-composer-chip-label]");
    if (labelNode && labelNode.textContent !== display) labelNode.textContent = display;
    const title = `${label.token} — ${label.name}`;
    if (chip.title !== title) chip.title = title;
    chip.setAttribute("aria-label", `${display}: ${label.name}`);

    const icon = chip.querySelector<HTMLElement>("[data-composer-chip-icon]");
    if (!icon) return;
    const thumbnail = label.kind !== "image"
      ? null
      : attachment.type === "image-url"
        ? attachment.url
        : imagePreviewUrlsRef.current[attachment.path] ?? null;
    if (thumbnail) {
      if (icon.querySelector("img")?.getAttribute("src") === thumbnail) return;
      icon.className = COMPOSER_ATTACHMENT_THUMB_CLASS;
      const image = document.createElement("img");
      image.src = thumbnail;
      image.alt = "";
      image.draggable = false;
      image.className = "h-full w-full object-cover";
      icon.replaceChildren(image);
      return;
    }
    const glyphKind = label.kind === "image" ? "image" : "file";
    if (icon.dataset.composerAttachmentGlyph === glyphKind) return;
    icon.dataset.composerAttachmentGlyph = glyphKind;
    icon.className = COMPOSER_TOKEN_CHIP_ICON_CLASS;
    icon.innerHTML = glyphKind === "image" ? COMPOSER_IMAGE_CHIP_GLYPH_SVG : mentionChipMarkSvg("file");
  }, []);

  const createAttachmentChipNode = useCallback((attachment: AgentChatFileRef, label: AttachmentLabel, id: string): HTMLElement => {
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.composerChip = "attachment";
    chip.dataset.composerAttachmentId = id;
    chip.dataset.composerAttachmentPath = attachment.path;
    chip.dataset.chipKind = "attachment";
    chip.className = `${COMPOSER_MENTION_CHIP_CLASS} cursor-pointer transition-shadow`;
    const icon = document.createElement("span");
    icon.dataset.composerChipIcon = "true";
    icon.setAttribute("aria-hidden", "true");
    const labelNode = document.createElement("span");
    labelNode.dataset.composerChipLabel = "true";
    labelNode.className = "truncate";
    chip.append(icon, labelNode);
    updateAttachmentChipNode(chip, attachment, label, id);
    return chip;
  }, [updateAttachmentChipNode]);


  /**
   * Insert a chip at a placement, with a space after it so typing continues
   * outside the pill, and a space before it when it would otherwise glue onto
   * a word. A chip for an upload replaces that upload's token in place, and
   * none goes in when the user deleted the token.
   *
   * The caret moves past the chip only when it sits where the chip goes (or
   * `caret: "after"`, a paste putting its own token at the caret). A chip that
   * lands while the user types elsewhere never moves the caret; one landing
   * while the user is outside the editor never takes focus, unless the paste
   * came from the editor (`refocus`) and nothing else will put the caret back.
   */
  const insertAttachmentChipAt = useCallback((
    editor: HTMLElement,
    chip: HTMLElement,
    placement: AttachmentChipPlacement,
    options: { caret?: "after" } = {},
  ): boolean => {
    let range: Range | null = null;
    let refocus = false;
    let target: AttachmentChipPlacement | null = placement;
    while (target && !range) {
      if (target.kind === "pending") {
        const placeholder = findPendingAttachmentChip(editor, target.pendingId);
        const wasPlaced = pendingAttachmentChipIdsRef.current.delete(target.pendingId);
        if (placeholder) {
          placeholder.replaceWith(chip);
          return true;
        }
        // The user deleted the token: the attachment stays in the tray only.
        if (wasPlaced) return false;
        target = target.fallback;
      } else if (target.kind === "afterChip") {
        const previous = findAttachmentChip(editor, target.path);
        if (previous) {
          range = document.createRange();
          const next = previous.nextSibling;
          if (next?.nodeType === Node.TEXT_NODE && next.textContent?.startsWith(" ")) range.setStart(next, 1);
          else range.setStartAfter(previous);
          range.collapse(true);
          target = null;
        } else {
          target = target.fallback;
        }
      } else if (target.kind === "offset") {
        range = rangeAtComposerTextOffset(editor, target.offset);
        refocus = target.refocus;
        target = null;
      } else {
        target = null;
      }
    }
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    const focused = document.activeElement === editor;
    const selection = window.getSelection();
    const live = focused && selection?.rangeCount ? selection.getRangeAt(0) : null;
    const textBefore = live || richPromotionCaretRef.current != null ? serializeComposerDom(editor).text : "";
    const insertOffset = textBefore ? serializedComposerOffsetAt(editor, range.startContainer, range.startOffset, textBefore) : 0;
    const caretAtInsertPoint = Boolean(
      live
      && live.collapsed
      && editor.contains(live.startContainer)
      && serializedComposerOffsetAt(editor, live.startContainer, live.startOffset, textBefore) === insertOffset,
    );
    const fragment = document.createDocumentFragment();
    const before = characterBeforeRange(range);
    if (before && !/\s/.test(before)) fragment.append(document.createTextNode(" "));
    fragment.append(chip);
    const after = document.createTextNode(" ");
    fragment.append(after);
    range.insertNode(fragment);
    // A textarea that just became the rich editor puts its caret back at a
    // text offset after this; text put in before that offset moves it along.
    const promotionCaret = richPromotionCaretRef.current;
    if (promotionCaret != null && insertOffset <= promotionCaret) {
      richPromotionCaretRef.current = promotionCaret + serializeComposerDom(editor).text.length - textBefore.length;
    }
    const takeFocus = !focused && refocus && promotionCaret == null;
    if ((focused && (options.caret === "after" || caretAtInsertPoint)) || takeFocus) {
      if (!focused) editor.focus({ preventScroll: true });
      const caret = document.createRange();
      caret.setStart(after, 1);
      caret.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(caret);
      richSelectionRef.current = caret.cloneRange();
    }
    return true;
  }, []);

  /**
   * Put an upload's token where its chip will go: at the caret for a paste or
   * a drop, now. A textarea composer becomes the rich editor first, and the
   * token goes in once it has (the layout effect drains the queue). Returns
   * the placement the finished chip uses: replace this token.
   */
  const placePendingAttachmentChip = (
    pending: ChatAttachmentPendingImage,
    placement: AttachmentChipPlacement,
  ): AttachmentChipPlacement => {
    const wrapped: AttachmentChipPlacement = { kind: "pending", pendingId: pending.id, fallback: placement };
    const editor = richEditorRef.current;
    if (useRichComposer && editor) {
      const focused = document.activeElement === editor;
      if (!insertAttachmentChipAt(editor, createPendingAttachmentChipNode(pending), placement, focused && placement.kind === "offset" ? { caret: "after" } : {})) {
        return placement;
      }
      pendingAttachmentChipIdsRef.current.add(pending.id);
      emitRichDraft(serializeComposerDom(editor).text);
      return wrapped;
    }
    queuedPendingAttachmentChipsRef.current.push({
      pendingId: pending.id,
      offset: placement.kind === "offset" ? placement.offset : null,
    });
    promoteToRichEditor();
    return wrapped;
  };

  /**
   * Step 1 alone: each attachment chip follows its attachment by id (its path
   * when it has no id), taking the current number, path and thumbnail; a chip
   * whose attachment left goes. Returns true when the serialized draft changed.
   */
  const syncAttachmentChipNodes = useCallback((editor: HTMLElement): boolean => {
    const current = attachmentsRef.current;
    const ids = attachmentChipIdsRef.current;
    const labels = labelAttachments(current);
    const indexById = new Map(ids.map((id, index) => [id, index]));
    const indexByPath = new Map(current.map((attachment, index) => [attachment.path, index]));
    let changed = false;
    editor.querySelectorAll<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR).forEach((chip) => {
      const chipId = chip.dataset.composerAttachmentId;
      const index = (chipId ? indexById.get(chipId) : undefined)
        ?? indexByPath.get(chip.dataset.composerAttachmentPath ?? "");
      if (index == null) {
        removeChipWithTrailingSpace(chip);
        if (armedAttachmentChipRef.current === chip) armedAttachmentChipRef.current = null;
        changed = true;
        return;
      }
      const previousToken = chip.dataset.composerChipText;
      updateAttachmentChipNode(chip, current[index]!, labels[index]!, ids[index]!);
      if (chip.dataset.composerChipText !== previousToken) changed = true;
    });
    return changed;
  }, [updateAttachmentChipNode]);

  /**
   * Keep the editor's attachment chips in step with the tray. Returns true when
   * the serialized draft may have changed.
   *
   *  1. A chip whose attachment left the tray leaves with it; every other chip
   *     takes its attachment's current number (removing Image 1 renumbers the
   *     old Image 2 chip in place).
   *  2. A plain-text token whose attachment exists becomes a chip — a restored
   *     draft, a pasted token. One with no such attachment stays text.
   *  3. Queued chips whose attachment has landed are inserted.
   *  4. Uploading tokens take their pending record's state; one whose record
   *     is gone (removed, cancelled) leaves, unless its chip is still queued.
   *     A placeholder in the text (a draft rebuilt mid-upload) becomes the
   *     uploading token again while its record lives or its chip is still
   *     queued, and goes otherwise.
   */
  const reconcileAttachmentChipsInEditor = useCallback((editor: HTMLElement): boolean => {
    const current = attachmentsRef.current;
    const ids = attachmentChipIdsRef.current;
    const labels = labelAttachments(current);
    const indexByPath = new Map(current.map((attachment, index) => [attachment.path, index]));
    let changed = syncAttachmentChipNodes(editor);
    const pendingRecords = new Map(pendingImageAttachmentsRef.current.map((entry) => [entry.id, entry]));
    // Uploads whose record is done but whose chip still waits for the
    // attachment to reach the tray: their placeholder is where that chip goes.
    const queuedPendingIds = new Set(queuedAttachmentChipsRef.current.flatMap((entry) => (
      entry.placement.kind === "pending" ? [entry.placement.pendingId] : []
    )));

    if (current.length || hasPendingAttachmentToken(editor.textContent ?? "")) {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent || parent.closest("[data-composer-chip], [data-ios-context-id], [data-app-control-context-id], [data-built-in-browser-context-id]")) {
            return NodeFilter.FILTER_REJECT;
          }
          return (node.textContent ?? "").includes("[") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        },
      });
      const nodes: Text[] = [];
      let node = walker.nextNode();
      while (node) {
        nodes.push(node as Text);
        node = walker.nextNode();
      }
      // Hydrating a token the user just finished typing replaces the text node
      // under the caret; put the caret back where it was in the draft.
      let caretOffset: number | null = null;
      const hydratedPendingIds = new Set<string>();
      for (const textNode of nodes) {
        const text = textNode.textContent ?? "";
        // Each segment is replaced by its chip, or by nothing (`node: null`):
        // a placeholder whose upload is gone, or one already in the editor.
        const segments: Array<{ start: number; end: number; node: HTMLElement | null }> = [];
        for (const token of parseAttachmentTokens(text)) {
          const attachment = resolveAttachmentToken(current, token);
          const index = attachment ? indexByPath.get(attachment.path) : undefined;
          if (index != null) {
            segments.push({ start: token.start, end: token.end, node: createAttachmentChipNode(current[index]!, labels[index]!, ids[index]!) });
          }
        }
        for (const placeholder of parsePendingAttachmentTokens(text)) {
          const id = placeholder.pendingId;
          // The record, or (its upload finished, the chip still queued) a
          // stand-in that keeps the spot until the attachment lands.
          const record = pendingRecords.get(id) ?? (queuedPendingIds.has(id) ? { id, name: "image" } : undefined);
          const live = record && !hydratedPendingIds.has(id) && !findPendingAttachmentChip(editor, id);
          if (live) hydratedPendingIds.add(id);
          const end = text[placeholder.end] === " " ? placeholder.end + 1 : placeholder.end;
          segments.push({ start: placeholder.start, end: live ? placeholder.end : end, node: live ? createPendingAttachmentChipNode(record) : null });
        }
        if (!segments.length) continue;
        segments.sort((a, b) => a.start - b.start);
        if (caretOffset == null && document.activeElement === editor) caretOffset = getRichCursorTextOffset();
        const fragment = document.createDocumentFragment();
        let offset = 0;
        for (const segment of segments) {
          if (segment.start < offset) continue;
          if (segment.start > offset) fragment.append(document.createTextNode(text.slice(offset, segment.start)));
          if (segment.node) fragment.append(segment.node);
          offset = segment.end;
        }
        if (offset < text.length) fragment.append(document.createTextNode(text.slice(offset)));
        textNode.replaceWith(fragment);
        changed = true;
      }
      for (const id of hydratedPendingIds) pendingAttachmentChipIdsRef.current.add(id);
      if (caretOffset != null) restoreRichCaretAtTextOffset(editor, caretOffset);
    }

    const now = Date.now();
    const pending: typeof queuedAttachmentChipsRef.current = [];
    for (const entry of queuedAttachmentChipsRef.current) {
      const index = indexByPath.get(entry.path);
      if (index == null) {
        // A chip that replaces an upload's token waits while that upload's
        // record lives, however long it takes; otherwise up to the TTL.
        const uploadActive = entry.placement.kind === "pending" && pendingRecords.has(entry.placement.pendingId);
        if (uploadActive || now - entry.queuedAt < ATTACHMENT_CHIP_QUEUE_TTL_MS) pending.push(entry);
        continue;
      }
      if (findAttachmentChip(editor, entry.path)) continue;
      if (insertAttachmentChipAt(editor, createAttachmentChipNode(current[index]!, labels[index]!, ids[index]!), entry.placement)) changed = true;
    }
    queuedAttachmentChipsRef.current = pending;

    const stillQueued = new Set(pending.flatMap((entry) => (entry.placement.kind === "pending" ? [entry.placement.pendingId] : [])));
    editor.querySelectorAll<HTMLElement>(COMPOSER_PENDING_ATTACHMENT_CHIP_SELECTOR).forEach((chip) => {
      const id = chip.dataset.composerPendingId ?? "";
      const record = pendingRecords.get(id);
      if (record) {
        updatePendingAttachmentChipNode(chip, record);
        return;
      }
      if (stillQueued.has(id)) return;
      removeChipWithTrailingSpace(chip);
      pendingAttachmentChipIdsRef.current.delete(id);
      changed = true;
    });
    attachmentChipPathsRef.current = collectAttachmentChipPaths(editor);
    return changed;
  }, [createAttachmentChipNode, getRichCursorTextOffset, insertAttachmentChipAt, restoreRichCaretAtTextOffset, syncAttachmentChipNodes]);

  const disarmAttachmentChip = useCallback(() => {
    const armed = armedAttachmentChipRef.current;
    if (!armed) return;
    armedAttachmentChipRef.current = null;
    delete armed.dataset.composerChipArmed;
    setAttachmentChipRing(armed, armed.dataset.composerAttachmentPath === hoveredAttachmentPathRef.current);
  }, []);

  const armAttachmentChip = useCallback((chip: HTMLElement) => {
    disarmAttachmentChip();
    armedAttachmentChipRef.current = chip;
    chip.dataset.composerChipArmed = "true";
    setAttachmentChipRing(chip, true);
  }, [disarmAttachmentChip]);

  /** Delete a chip AND its attachment — the second Backspace of a safe delete. */
  const removeAttachmentChipNode = useCallback((chip: HTMLElement) => {
    const editor = richEditorRef.current;
    const path = chip.dataset.composerAttachmentPath;
    if (armedAttachmentChipRef.current === chip) armedAttachmentChipRef.current = null;
    removeSmartLinkNode(chip);
    if (!editor) return;
    attachmentChipPathsRef.current = collectAttachmentChipPaths(editor);
    // Another chip for the same attachment (a token typed twice) keeps it.
    if (path && !attachmentChipPathsRef.current.has(path)) handleRemoveAttachment(path);
  }, [handleRemoveAttachment, removeSmartLinkNode]);

  /**
   * A user edit that deleted an attachment chip deletes its attachment, so the
   * tray and the prompt cannot disagree. A cut or a drag only moves the token
   * (it comes back as a chip on paste/drop), so those keep the attachment.
   */
  const removeAttachmentsForDeletedChips = useCallback((editor: HTMLElement, inputType: string) => {
    const previous = attachmentChipPathsRef.current;
    const present = collectAttachmentChipPaths(editor);
    attachmentChipPathsRef.current = present;
    if (armedAttachmentChipRef.current && !armedAttachmentChipRef.current.isConnected) {
      armedAttachmentChipRef.current = null;
    }
    if (inputType === "deleteByCut" || inputType === "deleteByDrag" || inputType === "insertFromDrop") return;
    for (const path of previous) {
      if (!present.has(path)) handleRemoveAttachment(path);
    }
    // Deleting an uploading token cancels that upload (or drops a failed one), tile and all.
    const pendingPresent = collectPendingAttachmentChipIds(editor);
    for (const id of pendingAttachmentChipIdsRef.current) {
      if (pendingPresent.has(id)) continue;
      pendingAttachmentChipIdsRef.current.delete(id);
      removePendingImageAttachment(id);
    }
  }, [handleRemoveAttachment, removePendingImageAttachment]);

  /**
   * Inserts normalized plain text into the contentEditable editor while
   * suppressing the synthetic `input` event from `execCommand("insertText")`,
   * preserving attachment-chip deletion cleanup and committing one synced draft.
   */
  const insertRichTextQuietly = useCallback((
    text: string,
    options: {
      inputType: string;
      restoreSelection?: boolean;
      requireEditor?: boolean;
      after?: (normalized: string) => void;
    },
  ) => {
    const editor = richEditorRef.current;
    if (options.requireEditor && !editor) return;
    const normalized = normalizeComposerNewlines(text);
    if (!normalized) return;
    if (options.restoreSelection && editor) {
      editor.focus({ preventScroll: true });
      const selection = window.getSelection();
      const range = richSelectionRef.current?.cloneRange();
      if (range && editor.contains(range.commonAncestorContainer)) {
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    }
    clearPromptHistory();
    disarmAttachmentChip();
    suppressRichInputSyncRef.current = true;
    try {
      document.execCommand("insertText", false, normalized);
      if (editor) removeAttachmentsForDeletedChips(editor, options.inputType);
      options.after?.(normalized);
    } finally {
      suppressRichInputSyncRef.current = false;
    }
    syncRichDraft();
  }, [clearPromptHistory, disarmAttachmentChip, removeAttachmentsForDeletedChips, syncRichDraft]);

  const insertTextIntoRichEditor = useCallback((text: string) => {
    insertRichTextQuietly(text, {
      inputType: "insertText",
      restoreSelection: true,
      requireEditor: true,
    });
  }, [insertRichTextQuietly]);

  const openAttachmentChipPreview = useCallback((path: string) => {
    const index = attachmentsRef.current.findIndex((entry) => entry.path === path);
    const attachment = index >= 0 ? attachmentsRef.current[index] : null;
    if (!attachment) return;
    const directUrl = attachment.type === "image-url" ? attachment.url : null;
    setAttachmentChipPreview({
      id: attachmentChipIdsRef.current[index] ?? null,
      path,
      title: basenameCrossPlatform(directUrl ?? path) || path,
      fallbackImageDataUrl: directUrl ?? imagePreviewUrlsRef.current[path] ?? null,
    });
  }, []);

  const hydrateMentionChipsInEditor = useCallback((): boolean => {
    const editor = richEditorRef.current;
    const labels = mentionLabelsRef.current;
    if (!editor) return false;

    let changed = false;
    editor.querySelectorAll<HTMLElement>("[data-composer-chip='mention']").forEach((chip) => {
      const token = chip.dataset.composerChipText;
      if (!token) return;
      const label = labels.get(token)?.trim() || token;
      const labelNode = chip.querySelector<HTMLElement>("[data-composer-chip-label]")
        ?? chip.lastElementChild;
      if (labelNode && labelNode.textContent !== label) {
        labelNode.textContent = label;
        changed = true;
      }
      const title = label === token ? token : `${label} — ${token}`;
      if (chip.title !== title) {
        chip.title = title;
        changed = true;
      }
      const mentionKind = chatMentionKindFromToken(token);
      if (mentionKind && chip.dataset.composerChipKind !== mentionKind) {
        chip.dataset.composerChipKind = mentionKind;
        chip.className = COMPOSER_MENTION_CHIP_CLASS;
        chip.dataset.chipKind = mentionKind;
        changed = true;
      }
      if (mentionKind && !chip.querySelector("[data-composer-chip-icon]")) {
        const icon = document.createElement("span");
        icon.dataset.composerChipIcon = "true";
        icon.className = COMPOSER_TOKEN_CHIP_ICON_CLASS;
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML = mentionChipMarkSvg(mentionKind);
        chip.insertBefore(icon, chip.firstChild);
        changed = true;
      }
    });

    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || parent.closest("[data-composer-chip], [data-ios-context-id], [data-app-control-context-id], [data-built-in-browser-context-id]")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      nodes.push(current as Text);
      current = walker.nextNode();
    }
    let caretOffset: number | null = null;
    for (const node of nodes) {
      const text = node.textContent ?? "";
      const mentions: Array<{ start: number; end: number; build: () => HTMLElement }> = [
        ...parseChatMentions(text)
          .filter((mention) => labels.has(mention.token))
          .map((mention) => ({
            start: mention.start,
            end: mention.end,
            build: () => createComposerTokenChipNode("mention", mention.token, labels.get(mention.token)),
          })),
        // A model token needs no label table: the catalog names it. An unknown
        // model still becomes a chip, drawn as unavailable.
        ...parseModelMentions(text).map((mention) => ({
          start: mention.start,
          end: mention.end,
          build: () => createModelChipNode(mention, describeChipModelRef.current(mention.modelId)),
        })),
      ].sort((a, b) => a.start - b.start);
      if (!mentions.length) continue;
      if (caretOffset == null && document.activeElement === editor) caretOffset = getRichCursorTextOffset();
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const mention of mentions) {
        if (mention.start < offset) continue;
        if (mention.start > offset) fragment.append(document.createTextNode(text.slice(offset, mention.start)));
        fragment.append(mention.build());
        offset = mention.end;
      }
      if (offset < text.length) fragment.append(document.createTextNode(text.slice(offset)));
      node.replaceWith(fragment);
      changed = true;
    }
    if (caretOffset != null) restoreRichCaretAtTextOffset(editor, caretOffset);
    return changed;
  }, [createComposerTokenChipNode, getRichCursorTextOffset, restoreRichCaretAtTextOffset]);

  // Finds the in-progress /command or @file token that ends at the caret in
  // the rich contenteditable. Works on the DOM text run around the caret
  // instead of serialized-draft offsets: serialization collapses whitespace
  // and flattens chips, so serialized indices cannot be mapped back onto DOM
  // positions. Chips, <br>, and block edges terminate the run and act as
  // word boundaries.
  const getRichTriggerContext = useCallback((queryOverride?: string): { trigger: ComposerTrigger; range: Range } | null => {
    const editor = richEditorRef.current;
    if (!editor) return null;
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return null;
    const caret = selection.getRangeAt(0);
    if (!caret.collapsed || !editor.contains(caret.startContainer)) return null;

    let caretNode: Text;
    let caretOffset = caret.startOffset;
    if (caret.startContainer.nodeType === Node.TEXT_NODE) {
      caretNode = caret.startContainer as Text;
    } else {
      const prev = caret.startContainer.childNodes[caret.startOffset - 1];
      if (!prev || prev.nodeType !== Node.TEXT_NODE) return null;
      caretNode = prev as Text;
      caretOffset = (caretNode.textContent ?? "").length;
    }

    const runNodes: Text[] = [caretNode];
    let runText = (caretNode.textContent ?? "").slice(0, caretOffset);
    let walker: Node | null = caretNode.previousSibling;
    while (walker && walker.nodeType === Node.TEXT_NODE) {
      runNodes.unshift(walker as Text);
      runText = (walker.textContent ?? "") + runText;
      walker = walker.previousSibling;
    }

    const detectedTrigger = detectComposerTrigger(runText, runText.length);
    if (!detectedTrigger) return null;
    const trigger = queryOverride == null
      ? detectedTrigger
      : { ...detectedTrigger, query: queryOverride };

    let remaining = trigger.start;
    let startNode: Text = caretNode;
    let startOffset = caretOffset;
    for (const node of runNodes) {
      const length = node === caretNode ? caretOffset : (node.textContent ?? "").length;
      if (remaining <= length && (node !== caretNode || remaining < caretOffset)) {
        startNode = node;
        startOffset = remaining;
        break;
      }
      remaining -= length;
    }

    let endRemaining = trigger.start + 1 + trigger.query.length;
    let endNode: Text = caretNode;
    let endOffset = caretOffset;
    for (const node of runNodes) {
      const length = node === caretNode ? caretOffset : (node.textContent ?? "").length;
      if (endRemaining <= length) {
        endNode = node;
        endOffset = endRemaining;
        break;
      }
      endRemaining -= length;
    }

    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return { trigger, range };
  }, []);

  // Replaces the active trigger span in the rich editor with either plain
  // text or a non-editable chip node followed by a space. Returns false when
  // no trigger span can be located (caller falls back to caret insertion).
  const replaceRichTriggerWith = useCallback((insertion:
    | { text: string }
    | { chipKind: "file" | "command" | "mention"; chipText: string; chipLabel?: string; triggerLabel?: string }
    | { node: HTMLElement; triggerLabel: string }
  ): boolean => {
    const editor = richEditorRef.current;
    if (!editor) return false;
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    const saved = richSelectionRef.current?.cloneRange();
    if (saved && editor.contains(saved.commonAncestorContainer)) {
      selection?.removeAllRanges();
      selection?.addRange(saved);
    }
    const detectedContext = getRichTriggerContext();
    if (!detectedContext) return false;
    const trigger = "triggerLabel" in insertion
      ? composerTriggerForSelection(
        detectedContext.trigger,
        insertion.triggerLabel ?? "",
        "chipKind" in insertion && insertion.chipKind === "file" ? "file" : "mention",
      )
      : detectedContext.trigger;
    const context = trigger.query === detectedContext.trigger.query
      ? detectedContext
      : getRichTriggerContext(trigger.query);
    if (!context) return false;
    selection?.removeAllRanges();
    selection?.addRange(context.range);
    if ("text" in insertion) {
      document.execCommand("insertText", false, insertion.text);
      captureRichSelection();
      syncRichDraft();
      return true;
    }
    context.range.deleteContents();
    const chip = "node" in insertion
      ? insertion.node
      : createComposerTokenChipNode(insertion.chipKind, insertion.chipText, insertion.chipLabel);
    context.range.insertNode(chip);
    const space = document.createTextNode(" ");
    chip.after(space);
    const caretRange = document.createRange();
    caretRange.setStart(space, 1);
    caretRange.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(caretRange);
    richSelectionRef.current = caretRange.cloneRange();
    syncRichDraft();
    return true;
  }, [captureRichSelection, createComposerTokenChipNode, getRichTriggerContext, syncRichDraft]);

  /** Put the caret in the text just after `chip`, adding a space when none follows. */
  const placeCaretAfterChip = useCallback((chip: HTMLElement) => {
    const editor = richEditorRef.current;
    if (!editor || !editor.contains(chip)) return;
    let next = chip.nextSibling;
    if (!(next instanceof Text) || !/^[ \u00a0]/.test(next.textContent ?? "")) {
      next = document.createTextNode(" ");
      chip.after(next);
    }
    const range = document.createRange();
    range.setStart(next, 1);
    range.collapse(true);
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    richSelectionRef.current = range.cloneRange();
  }, []);

  // Insert an attached browser tab at the caret the user last left here. The
  // rich editor takes the chip directly, so the context chips around it keep
  // their places; the plain textarea splices the token into the draft and lets
  // promotion draw the chip, with the caret restored just after it.
  const appliedBrowserTabInsertIdRef = useRef(browserTabInsertRequest?.id ?? 0);
  useEffect(() => {
    const request = browserTabInsertRequest;
    if (!request || request.id === appliedBrowserTabInsertIdRef.current) return;
    const match = parseBrowserTabMentions(request.token)[0];
    if (!match) {
      appliedBrowserTabInsertIdRef.current = request.id;
      return;
    }
    if (useRichComposer) {
      const editor = richEditorRef.current;
      if (!editor) return;
      appliedBrowserTabInsertIdRef.current = request.id;
      placeCaretAfterChip(insertBrowserTabChip(editor, richSelectionRef.current, match));
      syncRichDraft();
      return;
    }
    appliedBrowserTabInsertIdRef.current = request.id;
    const caret = Math.min(Math.max(0, lastPlainSelectionRef.current ?? draft.length), draft.length);
    const head = draft.slice(0, caret);
    const tail = draft.slice(caret);
    const inserted = `${head && !/\s$/.test(head) ? " " : ""}${request.token}${/^\s/.test(tail) ? "" : " "}`;
    richPromotionCaretRef.current = head.length + inserted.length;
    onDraftChange(`${head}${inserted}${tail}`);
  }, [browserTabInsertRequest, draft, onDraftChange, placeCaretAfterChip, syncRichDraft, useRichComposer]);

  /** Light up one part of a model chip and open its list. */
  const openModelChipSegment = useCallback((chip: HTMLElement, segment: ModelChipSegment) => {
    const mention = parseModelMentionToken(chip.dataset.composerChipText ?? "");
    if (!mention) return;
    const info = describeChipModelRef.current(mention.modelId);
    const options = modelChipOptions(segment, info);
    const current = segment === "effort" ? mention.effort : mention.permission;
    const index = Math.max(0, options.findIndex((option) => option.value === current));
    renderModelChip(chip, mention, info, segment);
    placeCaretAfterChip(chip);
    setModelChipEdit({ chip, segment, index });
  }, [placeCaretAfterChip]);

  /** Write one option into the chip's token and redraw it. */
  const applyModelChipOption = useCallback((
    chip: HTMLElement,
    segment: ModelChipSegment,
    index: number,
    active: ModelChipSegment | null,
  ) => {
    const mention = parseModelMentionToken(chip.dataset.composerChipText ?? "");
    if (!mention) return;
    const info = describeChipModelRef.current(mention.modelId);
    const option = modelChipOptions(segment, info)[index];
    const next = option
      ? { ...mention, ...(segment === "effort" ? { effort: option.value } : { permission: option.value }) }
      : mention;
    renderModelChip(chip, next, info, active);
    syncRichDraft();
  }, [syncRichDraft]);

  const closeModelChipEdit = useCallback(() => {
    setModelChipEdit((current) => {
      if (current) {
        const mention = parseModelMentionToken(current.chip.dataset.composerChipText ?? "");
        if (mention) renderModelChip(current.chip, mention, describeChipModelRef.current(mention.modelId), null);
      }
      return null;
    });
  }, []);

  /**
   * Step to the next (or previous) part of the chip, or out of it. Leaving the
   * last part puts the caret after the chip so typing just continues.
   */
  const stepModelChipEdit = useCallback((direction: 1 | -1) => {
    if (!modelChipEdit) return;
    const { chip, segment } = modelChipEdit;
    const mention = parseModelMentionToken(chip.dataset.composerChipText ?? "");
    const segments = modelChipSegments(mention ? describeChipModelRef.current(mention.modelId) : null);
    const next = segments[segments.indexOf(segment) + direction];
    if (next) {
      openModelChipSegment(chip, next);
      return;
    }
    closeModelChipEdit();
    placeCaretAfterChip(chip);
  }, [closeModelChipEdit, modelChipEdit, openModelChipSegment, placeCaretAfterChip]);

  /** Keys while a chip part is open. Returns true when the key was used. */
  const handleModelChipEditKey = (event: React.KeyboardEvent<HTMLElement>): boolean => {
    if (!modelChipEdit) return false;
    const { chip, segment, index } = modelChipEdit;
    if (!richEditorRef.current?.contains(chip)) {
      setModelChipEdit(null);
      return false;
    }
    const mention = parseModelMentionToken(chip.dataset.composerChipText ?? "");
    const options = modelChipOptions(segment, mention ? describeChipModelRef.current(mention.modelId) : null);
    const move = (nextIndex: number) => {
      const wrapped = (nextIndex + options.length) % options.length;
      applyModelChipOption(chip, segment, wrapped, segment);
      setModelChipEdit({ chip, segment, index: wrapped });
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length) move(index + (event.key === "ArrowDown" ? 1 : -1));
      return true;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      stepModelChipEdit(event.shiftKey ? -1 : 1);
      return true;
    }
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      closeModelChipEdit();
      placeCaretAfterChip(chip);
      return true;
    }
    // A letter jumps to the next option that starts with it ("f" → Full access).
    if (event.key.length === 1 && /[a-z]/i.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const letter = event.key.toLowerCase();
      for (let step = 1; step <= options.length; step += 1) {
        const candidate = (index + step) % options.length;
        if (options[candidate]!.label.toLowerCase().startsWith(letter)) {
          event.preventDefault();
          move(candidate);
          return true;
        }
      }
    }
    // Anything else ends the edit and is typed as usual after the chip.
    closeModelChipEdit();
    return false;
  };

  // Brief shimmer over the composer (CSS honors prefers-reduced-motion). Fired
  // both on the optimistic mic-down (recording start) and on transcript insert.
  const voiceShimmerTimerRef = useRef<number | null>(null);
  const triggerVoiceShimmer = useCallback(() => {
    ensureVoiceShimmerStyles();
    setVoiceShimmer(false);
    // Re-arm on the next frame so a back-to-back trigger restarts the sweep.
    requestAnimationFrame(() => {
      setVoiceShimmer(true);
      if (voiceShimmerTimerRef.current != null) {
        window.clearTimeout(voiceShimmerTimerRef.current);
      }
      voiceShimmerTimerRef.current = window.setTimeout(() => setVoiceShimmer(false), 1000);
    });
  }, []);
  useEffect(() => () => {
    if (voiceShimmerTimerRef.current != null) {
      window.clearTimeout(voiceShimmerTimerRef.current);
    }
  }, []);

  // Insert dictated text at the current caret without destroying existing text.
  // Handles both the plain textarea and the contenteditable rich editor.
  const insertDictatedText = useCallback((text: string) => {
    const insertion = text.trim();
    if (!insertion) return;
    setVoiceError(null);
    if (useRichComposer) {
      // Rich editor: insert at the saved selection range (or end), then sync draft.
      const editor = richEditorRef.current;
      const caret = richSelectionRef.current;
      const text = editor ? serializeComposerDom(editor).text : "";
      const atCaret = editor && caret && editor.contains(caret.commonAncestorContainer);
      const before = atCaret ? text.slice(0, serializedComposerOffsetAt(editor, caret.startContainer, caret.startOffset, text)) : text;
      const after = atCaret ? text.slice(serializedComposerOffsetAt(editor, caret.endContainer, caret.endOffset, text)) : "";
      insertTextIntoRichEditor(spaceDictatedText(before, insertion, after));
    } else {
      const current = draft;
      const caret = lastPlainSelectionRef.current ?? current.length;
      const start = Math.max(0, Math.min(caret, current.length));
      const before = current.slice(0, start);
      const after = current.slice(start);
      const piece = spaceDictatedText(before, insertion, after);
      const next = `${before}${piece}${after}`;
      onDraftChange(next);
      const nextCaret = before.length + piece.length;
      lastPlainSelectionRef.current = nextCaret;
      // Restore focus + caret after React applies the new value.
      requestAnimationFrame(() => {
        const node = textareaRef.current;
        if (!node) return;
        node.focus({ preventScroll: true });
        try {
          node.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // selection may not apply if the node is detached; ignore
        }
        resizeTextarea();
      });
    }
    // Brief shimmer over the insert (CSS honors prefers-reduced-motion).
    triggerVoiceShimmer();
  }, [draft, insertTextIntoRichEditor, onDraftChange, resizeTextarea, triggerVoiceShimmer, useRichComposer]);

  // ── App-global dictation target registration ─────────────────────────────
  // Register this composer as the active dictation target so the app-global
  // recorder (which writes to the ROOT store and survives this component
  // unmounting / navigation) inserts the cleaned transcript here. We keep the
  // registered functions in refs so a single stable target object can be
  // (re)registered on focus without re-running on every callback identity change.
  const dictationTargetId = useId();
  const insertDictatedTextRef = useRef(insertDictatedText);
  const focusComposerInputRef = useRef(focusComposerInput);
  insertDictatedTextRef.current = insertDictatedText;
  focusComposerInputRef.current = focusComposerInput;
  const registerAsDictationTarget = useCallback(() => {
    rootAppStoreApi.getState().registerDictationTarget({
      id: dictationTargetId,
      insertText: (text: string) => insertDictatedTextRef.current(text),
      focus: () => focusComposerInputRef.current(),
    });
  }, [dictationTargetId]);
  useEffect(() => {
    // Claim the target on mount (and whenever the composer becomes active), and
    // release it on unmount ONLY if we're still the registered target — a newer
    // composer that focused after us must not be clobbered by our teardown.
    if (isActive) registerAsDictationTarget();
    return () => {
      rootAppStoreApi.getState().unregisterDictationTarget(dictationTargetId);
    };
  }, [dictationTargetId, isActive, registerAsDictationTarget]);

  const insertNodeAtTextOffset = useCallback((editor: HTMLElement, node: Node, offset: number) => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    let remaining = Math.max(0, offset);
    while (current) {
      const length = current.textContent?.length ?? 0;
      if (remaining <= length) {
        const range = document.createRange();
        range.setStart(current, remaining);
        range.collapse(true);
        range.insertNode(node);
        return;
      }
      remaining -= length;
      current = walker.nextNode();
    }
    editor.appendChild(node);
  }, []);

  const createIosContextChipNode = useCallback((item: IosElementContextItem): HTMLElement => {
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.composerChip = "ios-context";
    chip.dataset.iosContextId = item.id;
    chip.className = "mx-0.5 inline-flex max-w-[260px] translate-y-[1px] items-center gap-1.5 rounded-md border border-cyan-300/22 bg-cyan-500/12 px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] leading-5 text-cyan-50/85 align-baseline";
    chip.title = item.sourceFile ? `${iosContextDisplayLabel(item)} - ${item.sourceFile}${item.sourceLine ? `:${item.sourceLine}` : ""}` : iosContextDisplayLabel(item);

    const label = document.createElement("span");
    label.className = "max-w-[150px] truncate";
    label.textContent = iosContextDisplayLabel(item);
    chip.appendChild(label);

    const source = document.createElement("span");
    // Cut the start, not the end, so the line number of `File.kt:80` stays.
    source.className = "max-w-[90px] truncate text-left text-cyan-100/45 [direction:rtl]";
    source.textContent = iosContextSourceDescription(item);
    chip.appendChild(source);

    const remove = document.createElement("span");
    remove.className = "rounded px-0.5 text-cyan-100/45";
    remove.textContent = "x";
    remove.dataset.iosRemove = "true";
    chip.appendChild(remove);
    return chip;
  }, []);

  const createAppControlContextChipNode = useCallback((item: AppControlContextItem): HTMLElement => {
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.composerChip = "app-control-context";
    chip.dataset.appControlContextId = item.id;
    chip.className = "mx-0.5 inline-flex max-w-[260px] translate-y-[1px] items-center gap-1.5 rounded-md border border-sky-300/22 bg-sky-500/12 px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] leading-5 text-sky-50/85 align-baseline";
    chip.title = item.sourceFile
      ? `${appControlContextDisplayLabel(item)} - ${item.sourceFile}${item.sourceLine ? `:${item.sourceLine}` : ""}`
      : appControlContextDisplayLabel(item);

    const label = document.createElement("span");
    label.className = "max-w-[150px] truncate";
    label.textContent = appControlContextDisplayLabel(item);
    chip.appendChild(label);

    const source = document.createElement("span");
    source.className = "max-w-[90px] truncate text-sky-100/45";
    source.textContent = appControlContextSourceDescription(item);
    chip.appendChild(source);

    const remove = document.createElement("span");
    remove.className = "rounded px-0.5 text-sky-100/45";
    remove.textContent = "x";
    remove.dataset.appControlRemove = "true";
    chip.appendChild(remove);
    return chip;
  }, []);

  const createBuiltInBrowserContextChipNode = useCallback((item: BuiltInBrowserContextItem): HTMLElement => {
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.composerChip = "built-in-browser-context";
    chip.dataset.builtInBrowserContextId = item.id;
    chip.className = "mx-0.5 inline-flex max-w-[260px] translate-y-[1px] items-center gap-1.5 rounded-md border border-teal-300/22 bg-teal-500/12 px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] leading-5 text-teal-50/85 align-baseline";
    chip.title = `${builtInBrowserContextDisplayLabel(item)} - ${builtInBrowserContextSourceDescription(item)}`;

    const label = document.createElement("span");
    label.className = "max-w-[150px] truncate";
    label.textContent = builtInBrowserContextDisplayLabel(item);
    chip.appendChild(label);

    const source = document.createElement("span");
    source.className = "max-w-[90px] truncate text-teal-100/45";
    source.textContent = builtInBrowserContextSourceDescription(item);
    chip.appendChild(source);

    const remove = document.createElement("span");
    remove.className = "rounded px-0.5 text-teal-100/45";
    remove.textContent = "x";
    remove.dataset.builtInBrowserRemove = "true";
    chip.appendChild(remove);
    return chip;
  }, []);

  useLayoutEffect(() => {
    const editor = richEditorRef.current;
    if (!useRichComposer || !editor) {
      richInitializedRef.current = false;
      richEditorNodeRef.current = null;
      unackedLocalDraftsRef.current = [];
      return;
    }
    if (richEditorNodeRef.current !== editor) {
      richEditorNodeRef.current = editor;
      richInitializedRef.current = false;
    }
    let rebuiltFromExternalDraft = false;
    if (!richInitializedRef.current) {
      editor.textContent = draft;
      richInitializedRef.current = true;
      lastSerializedDraftRef.current = draft;
      unackedLocalDraftsRef.current = [];
    } else {
      // The pane renumbers a draft's tokens with its attachment list (a
      // removal from the tray, a machine switch). Bring the chips in step
      // first, so that draft reads as the editor's own text and the editor
      // keeps its nodes and caret instead of being rebuilt from text.
      syncAttachmentChipNodes(editor);
      const currentText = serializeRichEditor();
      let isStaleLocalDraft = false;
      if (draft === currentText) {
        unackedLocalDraftsRef.current = [];
      } else {
        const ackIndex = unackedLocalDraftsRef.current.indexOf(draft);
        if (ackIndex >= 0) {
          unackedLocalDraftsRef.current.splice(0, ackIndex + 1);
          isStaleLocalDraft = true;
        }
      }
      const externalDraftChange = !isStaleLocalDraft
        && shouldReconcileSmartLinkDraft(draft, currentText, lastSerializedDraftRef.current);
      if (externalDraftChange) {
        editor.textContent = draft;
        richSelectionRef.current = null;
        setSelectedSmartLinkNode(null);
        unackedLocalDraftsRef.current = [];
        rebuiltFromExternalDraft = true;
      }
    }

    const isFocusedInsideEditor = document.activeElement === editor;
    const preserveHydrationCaret = isFocusedInsideEditor
      && !rebuiltFromExternalDraft
      && richPromotionCaretRef.current === null;
    const caretBeforeHydration = preserveHydrationCaret ? getRichCursorTextOffset() : null;
    // First, so a title inside an attached tab's block never chips on its own.
    const hydratedBrowserTabs = hydrateBrowserTabChipsInEditor(editor);
    const hydratedMentions = hydrateMentionChipsInEditor();
    const hydratedChatOutput = hydrateChatOutputContextChipsInEditor(editor);
    if (caretBeforeHydration !== null && (hydratedBrowserTabs || hydratedMentions || hydratedChatOutput)) {
      restoreRichCaretAtTextOffset(editor, caretBeforeHydration);
    }
    reconcileAttachmentChipsInEditor(editor);
    const insertChipFragment = (chip: HTMLElement) => {
      const before = document.createTextNode(" ");
      const after = document.createTextNode(" ");
      const fragment = document.createDocumentFragment();
      fragment.append(before, chip, after);
      const savedRange = richSelectionRef.current;
      // Prefer cursor insertion only when the user is actually typing in the
      // editor — otherwise (chips arriving from an external panel like
      // App Control or iOS sim) just append to the end, which makes
      // multi-chip ordering deterministic.
      if (isFocusedInsideEditor && savedRange && editor.contains(savedRange.commonAncestorContainer)) {
        const range = savedRange.cloneRange();
        range.deleteContents();
        range.insertNode(fragment);
        range.setStartAfter(after);
        range.collapse(true);
        richSelectionRef.current = range.cloneRange();
        return;
      }
      editor.appendChild(fragment);
      const range = document.createRange();
      range.setStartAfter(after);
      range.collapse(true);
      richSelectionRef.current = range.cloneRange();
    };

    const iosIds = new Set(iosElementContextItems.map((item) => item.id));
    editor.querySelectorAll<HTMLElement>("[data-ios-context-id]").forEach((node) => {
      const id = node.dataset.iosContextId;
      if (!id || !iosIds.has(id)) node.remove();
    });
    const existingIosIds = new Set(Array.from(editor.querySelectorAll<HTMLElement>("[data-ios-context-id]")).map((node) => node.dataset.iosContextId).filter(Boolean));
    for (const item of iosElementContextItems) {
      if (existingIosIds.has(item.id)) continue;
      insertChipFragment(createIosContextChipNode(item));
      existingIosIds.add(item.id);
    }

    const appControlIds = new Set(appControlContextItems.map((item) => item.id));
    editor.querySelectorAll<HTMLElement>("[data-app-control-context-id]").forEach((node) => {
      const id = node.dataset.appControlContextId;
      if (!id || !appControlIds.has(id)) node.remove();
    });
    const existingAppControlIds = new Set(
      Array.from(editor.querySelectorAll<HTMLElement>("[data-app-control-context-id]"))
        .map((node) => node.dataset.appControlContextId)
        .filter(Boolean),
    );
    for (const item of appControlContextItems) {
      if (existingAppControlIds.has(item.id)) continue;
      insertChipFragment(createAppControlContextChipNode(item));
      existingAppControlIds.add(item.id);
    }

    const builtInBrowserIds = new Set(builtInBrowserContextItems.map((item) => item.id));
    editor.querySelectorAll<HTMLElement>("[data-built-in-browser-context-id]").forEach((node) => {
      const id = node.dataset.builtInBrowserContextId;
      if (!id || !builtInBrowserIds.has(id)) node.remove();
    });
    const existingBuiltInBrowserIds = new Set(
      Array.from(editor.querySelectorAll<HTMLElement>("[data-built-in-browser-context-id]"))
        .map((node) => node.dataset.builtInBrowserContextId)
        .filter(Boolean),
    );
    for (const item of builtInBrowserContextItems) {
      if (existingBuiltInBrowserIds.has(item.id)) continue;
      insertChipFragment(createBuiltInBrowserContextChipNode(item));
      existingBuiltInBrowserIds.add(item.id);
    }

    tokenizeSmartLinksInEditor({
      preserveCaret: !rebuiltFromExternalDraft && richPromotionCaretRef.current === null,
      skipSync: true,
    });

    const promotionCaret = richPromotionCaretRef.current;
    if (promotionCaret !== null) {
      richPromotionCaretRef.current = null;
      const point = composerPointAtCursorOffset(editor, promotionCaret);
      const range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      editor.focus({ preventScroll: true });
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      richSelectionRef.current = range.cloneRange();
    } else if (rebuiltFromExternalDraft && isFocusedInsideEditor) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      richSelectionRef.current = range.cloneRange();
    }

    // Uploading tokens for images pasted while this was a textarea, at the
    // offsets the caret had then (the caret just came back to the same place).
    const queuedPendingChips = queuedPendingAttachmentChipsRef.current;
    if (queuedPendingChips.length) {
      queuedPendingAttachmentChipsRef.current = [];
      for (const entry of queuedPendingChips) {
        const record = pendingImageAttachmentsRef.current.find((candidate) => candidate.id === entry.pendingId);
        if (!record || findPendingAttachmentChip(editor, record.id)) continue;
        const placement: AttachmentChipPlacement = entry.offset == null
          ? { kind: "end" }
          : { kind: "offset", offset: entry.offset, refocus: false };
        if (insertAttachmentChipAt(editor, createPendingAttachmentChipNode(record), placement)) {
          pendingAttachmentChipIdsRef.current.add(record.id);
        }
      }
    }

    const pendingModelToken = pendingModelChipTokenRef.current;
    if (pendingModelToken) {
      pendingModelChipTokenRef.current = null;
      const chips = Array.from(editor.querySelectorAll<HTMLElement>("[data-composer-chip='model']"))
        .filter((chip) => chip.dataset.composerChipText === pendingModelToken);
      const chip = chips[chips.length - 1];
      const first = chip ? modelChipSegments(describeChipModelRef.current(chip.dataset.modelId ?? ""))[0] : null;
      if (chip && first) openModelChipSegment(chip, first);
    }

    const next = serializeRichEditor();
    if (next === lastSerializedDraftRef.current) return;
    emitRichDraft(next);
  }, [appControlContextItems, askQuestionActive, attachments, builtInBrowserContextItems, chipIds, createAppControlContextChipNode, createBuiltInBrowserContextChipNode, createIosContextChipNode, draft, emitRichDraft, getRichCursorTextOffset, hydrateMentionChipsInEditor, imagePreviewUrls, insertAttachmentChipAt, insertNodeAtTextOffset, iosElementContextItems, mentionLabels, openModelChipSegment, pendingImageAttachments, reconcileAttachmentChipsInEditor, restoreRichCaretAtTextOffset, serializeRichEditor, syncAttachmentChipNodes, tokenizeSmartLinksInEditor, useRichComposer]);

  // Linked hover glow, composer side: the chip(s) of the hovered tray item
  // light up. An armed chip (first Backspace of a safe delete) keeps its ring.
  useEffect(() => {
    const editor = richEditorRef.current;
    if (!editor) return;
    editor.querySelectorAll<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR).forEach((chip) => {
      const lit = chip.dataset.composerChipArmed === "true"
        || (hoveredAttachmentPath != null && chip.dataset.composerAttachmentPath === hoveredAttachmentPath);
      setAttachmentChipRing(chip, lit);
    });
  }, [attachments, draft, hoveredAttachmentPath, useRichComposer]);

  // ── Chip selection highlight ─────────────────────────────────────────────
  // The native selection is not painted over contentEditable="false" chips, so
  // a drag across one renders as two disconnected highlight runs. Mark the
  // chips the selection intersects and let index.css overlay them.
  //
  // PERF: `selectionchange` fires on every caret move on the Work tab's hottest
  // input path. The document listener therefore exists only while the editor is
  // focused AND holds a chip, a plain caret costs one boolean, every DOM write
  // is coalesced into a single rAF, and all queries are scoped to the editor.
  useEffect(() => {
    const editor = useRichComposer ? richEditorRef.current : null;
    if (!editor) return;

    let frame: number | null = null;
    let listening = false;
    let marked = false;

    const clearMarks = () => {
      if (!marked) return;
      editor.querySelectorAll(COMPOSER_CHIP_SELECTED_SELECTOR).forEach((chip) => {
        chip.removeAttribute(COMPOSER_CHIP_SELECTED_ATTR);
      });
      marked = false;
    };

    const paintSelectedChips = () => {
      frame = null;
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 && !selection.isCollapsed
        ? selection.getRangeAt(0)
        : null;
      // `getRangeAt` is already start-before-end, so backwards drags need no
      // special casing; anything outside the editor just drops the marks.
      if (!range || !editor.contains(range.commonAncestorContainer) || typeof range.intersectsNode !== "function") {
        clearMarks();
        return;
      }
      let anySelected = false;
      editor.querySelectorAll(COMPOSER_CHIP_SELECTOR).forEach((chip) => {
        let selected = false;
        try {
          selected = range.intersectsNode(chip);
        } catch {
          selected = false;
        }
        if (selected) {
          anySelected = true;
          if (!chip.hasAttribute(COMPOSER_CHIP_SELECTED_ATTR)) chip.setAttribute(COMPOSER_CHIP_SELECTED_ATTR, "true");
        } else if (chip.hasAttribute(COMPOSER_CHIP_SELECTED_ATTR)) {
          chip.removeAttribute(COMPOSER_CHIP_SELECTED_ATTR);
        }
      });
      marked = anySelected;
    };

    const handleSelectionChange = () => {
      const selection = window.getSelection();
      // A collapsed caret is the overwhelmingly common case and only needs a
      // frame when an earlier selection left highlights behind.
      if (!marked && (!selection || selection.isCollapsed)) return;
      if (frame != null) return;
      frame = window.requestAnimationFrame(paintSelectedChips);
    };

    const stopListening = () => {
      if (frame != null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
      if (listening) {
        document.removeEventListener("selectionchange", handleSelectionChange);
        listening = false;
      }
      clearMarks();
    };

    const syncListener = () => {
      const shouldListen = document.activeElement === editor && editor.querySelector(COMPOSER_CHIP_SELECTOR) != null;
      if (shouldListen === listening) return;
      if (!shouldListen) {
        stopListening();
        return;
      }
      document.addEventListener("selectionchange", handleSelectionChange);
      listening = true;
      handleSelectionChange();
    };

    // Chips are inserted/removed by direct DOM writes rather than React
    // renders, so watch the editor's structure — never its character data —
    // and only while it is focused.
    const chipObserver = new MutationObserver(syncListener);
    const handleFocus = () => {
      chipObserver.observe(editor, { childList: true, subtree: true });
      syncListener();
    };
    const handleBlur = () => {
      chipObserver.disconnect();
      stopListening();
    };

    editor.addEventListener("focus", handleFocus);
    editor.addEventListener("blur", handleBlur);
    if (document.activeElement === editor) handleFocus();

    return () => {
      editor.removeEventListener("focus", handleFocus);
      editor.removeEventListener("blur", handleBlur);
      chipObserver.disconnect();
      stopListening();
    };
  }, [useRichComposer]);

  const handleSlashSelect = useCallback((cmd: SlashCommandEntry) => {
    // Local-only commands handled client-side
    if (cmd.command === "/clear" && cmd.source === "local" && onClearEvents) { onClearEvents(); onDraftChange(""); return; }
    // SDK and all other commands: set as draft text to be sent to the agent
    const suffix = cmd.argumentHint ? ` ${cmd.argumentHint}` : "";
    const next = `${cmd.command}${suffix} `;
    if (useRichComposer) setRichEditorText(next);
    onDraftChange(next);
  }, [onClearEvents, onDraftChange, setRichEditorText, useRichComposer]);

  const hasPendingInput = Boolean(pendingInput);
  const compactControl = useMemo(
    () => resolveContextCompactControl({
      provider: compactSessionProvider === undefined ? sessionProvider : compactSessionProvider,
      state: usageViewModel?.state ?? "unknown",
      enabled: Boolean(onCompactContext && usageViewModel),
      compactAvailableOnChat: sdkSlashCommands.some((command) => command.name.replace(/^\//, "") === "compact"),
      turnActive,
      busy,
      pendingInput: hasPendingInput,
      inputLocked: Boolean(externalInputLockMessage),
    }),
    [
      busy,
      compactSessionProvider,
      sdkSlashCommands,
      externalInputLockMessage,
      hasPendingInput,
      onCompactContext,
      sessionProvider,
      turnActive,
      usageViewModel,
    ],
  );

  const nativeControlsDisabled = permissionModeLocked;
  // A mode locked with a reason (a shared lane's rights) says why on the picker.
  const nativeLockTitle = permissionModeLocked && permissionModeLockReason ? permissionModeLockReason : undefined;
  const slot = parallelControlSlot;
  const sp = slot?.sessionProvider ?? sessionProvider ?? "opencode";
  const im = slot?.interactionMode ?? interactionMode ?? "default";
  const cpmUse = slot?.claudePermissionMode ?? claudePermissionMode;
  const capUse = slot?.codexApprovalPolicy ?? codexApprovalPolicy;
  const csUse = slot?.codexSandbox ?? codexSandbox;
  const ccsUse = slot?.codexConfigSource ?? codexConfigSource;
  const opmUse = slot?.opencodePermissionMode ?? opencodePermissionMode;
  const dpmUse = slot?.droidPermissionMode ?? droidPermissionMode ?? "auto-low";
  const mpmUse = slot?.musePermissionMode ?? musePermissionMode ?? "onRequest";
  // A parallel slot holds only the OpenCode word, so it reads (and offers) the
  // Devin modes that word can carry; this chat holds Devin's own mode.
  const devinSurface = slot ? "chat" : devinPermissionSurface;
  const devinPicked: AgentChatDevinPermissionMode = slot
    ? devinModeFromControls({ opencodePermissionMode: slot.opencodePermissionMode ?? "edit" }, "chat")
    : devinPermissionMode ?? devinModeFromControls({ opencodePermissionMode: opencodePermissionMode ?? "edit" }, devinSurface);
  // A chat has no Normal; it starts as Ask, so the chip says Ask.
  const devinUse = devinSurface === "chat" ? devinChatPermissionMode(devinPicked) : devinPicked;
  const cmsUse = slot?.cursorModeSnapshot ?? cursorModeSnapshot;
  const fastModeModelId =
    parallelChatMode && parallelConfiguringIndex != null
      ? (parallelModelSlots[parallelConfiguringIndex]?.modelId ?? "")
      : (modelId ?? "");
  const fastModeDescriptor =
    resolveModelDescriptorWithRuntimeCatalog(fastModeModelId, modelCatalogScopeKey) ?? getModelById(fastModeModelId);
  const fastModeSupported = modelSupportsFastMode(fastModeDescriptor);
  const fastModeActive =
    parallelChatMode && parallelConfiguringIndex != null
      ? parallelModelSlots[parallelConfiguringIndex]?.fastMode === true
      : fastMode === true;
  const fastModeEffort =
    parallelChatMode && parallelConfiguringIndex != null
      ? parallelModelSlots[parallelConfiguringIndex]?.reasoningEffort ?? null
      : effectiveReasoningEffort !== undefined ? effectiveReasoningEffort : reasoningEffort;
  // OpenCode sends Fast and the effort in one `variant`, so some pairs cannot
  // run together. The prompt path reads the same resolver.
  const fastModeUnavailableReason = fastModeSupported && fastModeDescriptor?.providerRoute === "opencode"
    ? resolveOpenCodeFastEffortSelection(fastModeDescriptor, { fastMode: true, reasoningEffort: fastModeEffort })
      .fastUnavailableReason ?? null
    : null;
  // Only a Codex catalog lists access programs, and only for the signed-in
  // account, so the switch appears where Daybreak can apply. Once on, it stays
  // visible on any Codex model so it can always be turned off again.
  // Codex 0.172 also says when the account must enroll first, or when the
  // model has no Daybreak: the switch then shows, off and locked, and says why.
  const daybreakBlock = codexDaybreak === true ? null : codexDaybreakBlocked(fastModeDescriptor?.daybreakAvailability);
  const daybreakBlockReason = daybreakBlock?.reason ?? null;
  const daybreakOffered = !parallelChatMode && Boolean(onCodexDaybreakChange)
    && (codexDaybreakProgram(fastModeDescriptor?.cyberAccessPrograms) != null
      || daybreakBlockReason != null
      || (codexDaybreak === true && fastModeDescriptor?.family === "openai" && sessionProvider === "codex"));
  const daybreakControl = useMemo(
    () => (daybreakOffered && onCodexDaybreakChange
      ? {
          active: codexDaybreak === true,
          onChange: onCodexDaybreakChange,
          ...(daybreakBlockReason ? { blocked: codexDaybreakBlocked(daybreakBlockReason) } : {}),
        }
      : null),
    [codexDaybreak, daybreakBlockReason, daybreakOffered, onCodexDaybreakChange],
  );

  /* Where this chat executes.

     Running chats only. A draft has no machine yet — it has a CHOICE of one, and
     the launch shelf's machine picker owns that; a label there would either
     duplicate the picker or state a default the user is about to change.

     `composerMachineBinding` is the same binding attachments and the prompt
     stash are pinned to, so this label can never disagree with where a file you
     drop actually lands. Its absence is meaningful rather than unknown: a chat
     with no remote binding is running on this Mac. */
  // A chat on an ADE Cloud lane says "ADE Cloud", not its computer's name, also once its lane has no computer.
  const adeCloudLane = useComposerAdeCloudLane(composerMachineBinding, Boolean(sessionId) && cursorRuntime !== "cloud");
  const composerMachineName = sessionId
    ? cursorRuntime === "cloud"
      ? cloudTargetLabel
      : adeCloudLane
        ? ADE_CLOUD_NAME
        : composerMachineLabel
        ?? chatPaneScope?.machineName
        ?? (composerMachineBinding?.kind === "remote"
          ? composerMachineBinding.runtimeName
          : THIS_MACHINE_NAME)
    : null;

  const claudeSelectionMode = cpmUse === "plan" || im === "plan"
    ? "plan"
    : cpmUse ?? "default";
  const codexPreset = codexPresetFromControls({
    codexApprovalPolicy: capUse,
    codexSandbox: csUse,
    codexConfigSource: ccsUse,
  });
  const applyCodexPreset = useCallback((preset: Exclude<CodexPermissionPreset, "custom">) => {
    const next = codexPolicyForPreset(preset, {
      codexApprovalPolicy: codexApprovalPolicy ?? "on-request",
      codexSandbox: codexSandbox ?? "workspace-write",
    });

    if (parallelControlSlot) {
      parallelControlSlot.onCodexPresetChange(next);
      return;
    }
    if (onCodexPresetChange) {
      onCodexPresetChange(next);
      return;
    }
    onCodexConfigSourceChange?.(next.codexConfigSource);
    onCodexApprovalPolicyChange?.(next.codexApprovalPolicy);
    onCodexSandboxChange?.(next.codexSandbox);
  }, [
    codexApprovalPolicy,
    codexSandbox,
    onCodexApprovalPolicyChange,
    onCodexConfigSourceChange,
    onCodexPresetChange,
    onCodexSandboxChange,
    parallelControlSlot,
  ]);
  const codexCustomSummary = useMemo(() => {
    if (sp !== "codex" || codexPreset !== "custom") return null;
    if (ccsUse === "config-toml") {
      return "Custom Codex mode: config.toml controls approval and sandbox.";
    }
    const approvalLabel = {
      "untrusted": "Untrusted",
      "on-request": "On request",
      "on-failure": "On failure (legacy)",
      "auto-review": "Auto review",
      "never": "Never",
    }[capUse ?? "on-request"];
    const sandboxLabel = {
      "read-only": "Read only",
      "workspace-write": "Workspace write",
      "danger-full-access": "Danger full access",
    }[csUse ?? "workspace-write"];
    return `Custom Codex mode: ${ccsUse === "flags" ? `${BRAND.NAME} flags` : "config.toml"} - ${approvalLabel} - ${sandboxLabel}`;
  }, [capUse, ccsUse, codexPreset, csUse, sp]);
  /**
   * How each harness's permission picker applies a choice: to the parallel
   * slot being configured when there is one, else to this chat. The pickers
   * and the Quick slot permission cycle both go through these, so a slot can
   * never show a mode the picker would not have set.
   */
  const permissionAppliers = useMemo(() => ({
    claude: (mode: AgentChatClaudePermissionMode) => {
      if (parallelControlSlot) {
        parallelControlSlot.onInteractionModeChange(mode === "plan" ? "plan" : "default");
        parallelControlSlot.onClaudePermissionModeChange(mode);
        return;
      }
      if (onClaudeModeChange) {
        onClaudeModeChange(mode);
        return;
      }
      onInteractionModeChange?.(mode === "plan" ? "plan" : "default");
      onClaudePermissionModeChange?.(mode);
    },
    muse: (value: MusePermissionPickerValue) => {
      const interaction: AgentChatInteractionMode = value === "plan" ? "plan" : "default";
      const mode: AgentChatMusePermissionMode = value === "plan" ? "denyUnmatched" : value;
      if (parallelControlSlot) {
        parallelControlSlot.onInteractionModeChange(interaction);
        parallelControlSlot.onMusePermissionModeChange(mode);
        return;
      }
      onMusePermissionModeChange?.(mode, interaction);
    },
    droid: (value: AgentChatDroidPermissionMode) => {
      if (parallelControlSlot) parallelControlSlot.onDroidPermissionModeChange(value);
      else onDroidPermissionModeChange?.(value);
    },
    opencode: (value: AgentChatOpenCodePermissionMode) => {
      if (parallelControlSlot) parallelControlSlot.onOpenCodePermissionModeChange(value);
      else onOpenCodePermissionModeChange?.(value);
    },
    // Pi's tier rides in the OpenCode word (`piPermissionModeFromControls`).
    pi: (mode: PiPermissionMode) => {
      const value = openCodePermissionModeForPi(mode);
      if (parallelControlSlot) parallelControlSlot.onOpenCodePermissionModeChange(value);
      else onOpenCodePermissionModeChange?.(value);
    },
    cursor: (value: string) => {
      if (parallelControlSlot) parallelControlSlot.onCursorModeChange(value);
      else onCursorModeChange?.(value);
    },
    copilot: (mode: NonNullable<typeof copilotPermissionMode>) => onCopilotPermissionModeChange?.(mode),
    devin: (mode: AgentChatDevinPermissionMode) => {
      if (parallelControlSlot) parallelControlSlot.onOpenCodePermissionModeChange(openCodePermissionModeForDevin(mode));
      else onDevinPermissionModeChange?.(mode);
    },
  }), [
    onDevinPermissionModeChange,
    parallelControlSlot,
    onClaudeModeChange,
    onClaudePermissionModeChange,
    onInteractionModeChange,
    onMusePermissionModeChange,
    onDroidPermissionModeChange,
    onOpenCodePermissionModeChange,
    onCursorModeChange,
    onCopilotPermissionModeChange,
  ]);
  const nativeControlPanel = useMemo(() => {
    if (hideNativeControls) {
      return null;
    }
    const effectiveModelId =
      parallelChatMode && parallelConfiguringIndex != null
        ? (parallelModelSlots[parallelConfiguringIndex]?.modelId ?? "")
        : (modelId ?? "");
    if (!effectiveModelId.trim()) {
      return null;
    }
    const plainComposerToolbarChrome = !parallelChatMode;

    if (sp === "claude") {
      const selectedOption =
        CLAUDE_MODE_OPTIONS.find((option) => option.value === claudeSelectionMode) ?? CLAUDE_MODE_OPTIONS[0];
      return (
        <div className={cn("flex flex-wrap gap-2", plainComposerToolbarChrome ? "items-center" : "items-start")}>
          <PermissionModePicker
            ariaLabel="Claude permission mode"
            selectedValue={selectedOption.value}
            options={withoutPlanning(CLAUDE_MODE_OPTIONS)}
            title={nativeLockTitle} disabled={nativeControlsDisabled}
            onSelect={permissionAppliers.claude}
          />
        </div>
      );
    }

    if (sp === "codex") {
      const codexModeOptions = CODEX_PERMISSION_OPTIONS;
      const codexCustomOption: PermissionModePickerOption<CodexPermissionPreset> = {
        value: "custom",
        label: "Custom",
        detail: codexCustomSummary ?? "Custom Codex approval/sandbox combination.",
        tone: "slate",
        icon: "config",
      };
      const pickerOptions: Array<PermissionModePickerOption<CodexPermissionPreset>> = codexPreset === "custom"
        ? [...codexModeOptions, codexCustomOption]
        : codexModeOptions;
      return (
        <PermissionModePicker
          ariaLabel="Codex permission mode"
          selectedValue={codexPreset}
          options={withoutPlanning(pickerOptions)}
          disabled={nativeControlsDisabled}
          onSelect={(preset) => {
            if (preset === "custom") return;
            applyCodexPreset(preset);
          }}
          title={nativeLockTitle ?? pickerOptions.find((option) => option.value === codexPreset)?.detail ?? codexCustomSummary ?? "Codex permission mode"}
        />
      );
    }

    if (sp === "droid") {
      return (
        <PermissionModePicker
          ariaLabel="Droid autonomy mode"
          selectedValue={dpmUse}
          options={withoutPlanning(DROID_PERMISSION_OPTIONS)}
          title={nativeLockTitle} disabled={nativeControlsDisabled || (!onDroidPermissionModeChange && !parallelControlSlot)}
          onSelect={permissionAppliers.droid}
        />
      );
    }

    if (sp === "copilot") {
      return <PermissionModePicker ariaLabel="Copilot permission mode" selectedValue={copilotPermissionMode} options={COPILOT_PERMISSION_OPTIONS} title={nativeLockTitle} disabled={nativeControlsDisabled || !onCopilotPermissionModeChange} onSelect={permissionAppliers.copilot} />;
    }

    if (sp === "muse") {
      return (
        <PermissionModePicker
          ariaLabel="Muse approval mode"
          selectedValue={im === "plan" ? "plan" : mpmUse}
          options={withoutPlanning(MUSE_PERMISSION_OPTIONS)}
          title={nativeLockTitle} disabled={nativeControlsDisabled || (!onMusePermissionModeChange && !parallelControlSlot)}
          onSelect={permissionAppliers.muse}
        />
      );
    }

    if (sp === "devin") {
      const devinOptions = parallelControlSlot
        ? DEVIN_CHAT_PERMISSION_OPTIONS.filter((option) => DEVIN_PARALLEL_SLOT_MODES.has(option.value))
        : devinSurface === "cli" ? DEVIN_CLI_PERMISSION_OPTIONS : DEVIN_CHAT_PERMISSION_OPTIONS;
      return (
        <PermissionModePicker
          ariaLabel="Devin mode"
          selectedValue={devinUse}
          options={withoutPlanning(devinOptions)}
          title={nativeLockTitle} disabled={nativeControlsDisabled || (!onDevinPermissionModeChange && !parallelControlSlot)}
          onSelect={permissionAppliers.devin}
        />
      );
    }

    const cursorModeOption = resolveCursorModeOption(cmsUse);
    if (sp === "cursor" && (cmsUse?.availableModeIds?.length || cursorModeOption)) {
      const modeValue = typeof cursorModeOption?.currentValue === "string"
        ? cursorModeOption.currentValue
        : cmsUse?.currentModeId ?? "";
      const modeChoices = cursorModeOption?.options?.length
        ? cursorModeOption.options.map((option) => ({ value: option.value, label: option.label }))
        : (cmsUse?.availableModeIds ?? []).map((modeId) => ({
            value: modeId,
            label: formatCursorModeLabel(modeId),
          }));
      const cursorModeOptions = modeChoices.map((option) => cursorPermissionPickerOption(option.value, option.label));
      // Only the mode lives in the prompt box. Cursor's Fast is the model
      // picker's Fast chip, and its other model options keep Cursor's default.
      if (!modeChoices.length) return null;
      return (
        <PermissionModePicker
          ariaLabel="Cursor mode"
          selectedValue={modeValue || cursorModeOptions[0]?.value || ""}
          options={withoutPlanning(cursorModeOptions)}
          title={nativeLockTitle} disabled={nativeControlsDisabled || (!onCursorModeChange && !parallelControlSlot)}
          onSelect={permissionAppliers.cursor}
        />
      );
    }

    // Pi's "plan" tier is only its read-only tool set, not a planning mode,
    // so a personal pane keeps it (no `withoutPlanning`).
    if (sp === "pi") {
      return (
        <PermissionModePicker
          ariaLabel="Pi permission mode"
          selectedValue={piPermissionModeFromControls({ opencodePermissionMode: opmUse ?? "edit" })}
          options={PI_PERMISSION_OPTIONS}
          title={nativeLockTitle} disabled={nativeControlsDisabled || (!onOpenCodePermissionModeChange && !parallelControlSlot)}
          onSelect={permissionAppliers.pi}
        />
      );
    }

    // Every other provider on OpenCode's permission words (Qwen, Kimi, Grok,
    // Antigravity, ...) is named as itself.
    return (
      <PermissionModePicker
        ariaLabel={`${providerDisplayLabel(sp, "OpenCode")} permission mode`}
        selectedValue={openCodeModeForProvider(sp, opmUse ?? "edit")}
        options={withoutPlanning(openCodePermissionOptionsFor(sp))}
        title={nativeLockTitle} disabled={nativeControlsDisabled || (!onOpenCodePermissionModeChange && !parallelControlSlot)}
        onSelect={permissionAppliers.opencode}
      />
    );
  }, [
    claudeSelectionMode,
    applyCodexPreset,
    codexPreset,
    codexCustomSummary,
    nativeControlsDisabled,
    nativeLockTitle,
    hideNativeControls,
    onCursorModeChange,
    onDroidPermissionModeChange,
    copilotPermissionMode,
    onCopilotPermissionModeChange,
    onMusePermissionModeChange,
    onOpenCodePermissionModeChange,
    permissionAppliers,
    cmsUse,
    dpmUse,
    mpmUse,
    devinUse,
    devinSurface,
    onDevinPermissionModeChange,
    im,
    sp,
    opmUse,
    parallelControlSlot,
    modelId,
    parallelChatMode,
    parallelConfiguringIndex,
    parallelModelSlots,
    withoutPlanning,
  ]);

  // The composer Quick slots act on while this tile is on screen.
  useQuickSlotComposerTarget(Boolean(isActive), {
    sessionId: sessionId ?? null,
    laneId: sessionLaneId,
    provider: sp,
    modelId,
    reasoningEffort,
    fastMode: Boolean(fastMode),
    fastModeSupported,
    turnActive,
    modelSelectionLocked: Boolean(modelSelectionLocked),
    permissionModeLocked,
    catalogScopeKey: modelCatalogScopeKey,
    // What the pickers show (the parallel slot being configured, else this
    // chat), and the same appliers they use.
    interactionMode: im,
    claudePermissionMode: cpmUse,
    opencodePermissionMode: opmUse,
    droidPermissionMode: dpmUse,
    copilotPermissionMode,
    musePermissionMode: mpmUse,
    devinPermissionMode: devinUse,
    devinPermissionSurface: devinSurface,
    cursorModeSnapshot: cmsUse,
    cursorModeOption: resolveCursorModeOption(cmsUse),
    codexPreset,
    onModelChange,
    onReasoningEffortChange,
    onFastModeChange,
    onOpenModelPickerRequest,
    onInterrupt,
    applyClaudeMode: permissionAppliers.claude,
    applyOpenCodeMode: permissionAppliers.opencode,
    applyDroidMode: permissionAppliers.droid,
    applyCopilotMode: permissionAppliers.copilot,
    applyMuseMode: permissionAppliers.muse,
    applyDevinMode: permissionAppliers.devin,
    applyCursorMode: permissionAppliers.cursor,
    applyCodexPreset,
  }, {
    anchorElement: () => {
      const editor = richEditorRef.current;
      const textarea = textareaRef.current;
      return editor?.closest<HTMLElement>("[data-chat-composer-dock]")
        ?? textarea?.closest<HTMLElement>("[data-chat-composer-dock]")
        ?? editor?.closest<HTMLElement>("[data-chat-composer-wrapper]")
        ?? textarea?.closest<HTMLElement>("[data-chat-composer-wrapper]")
        ?? null;
    },
    hasCaret: () => {
      const active = document.activeElement;
      return Boolean(active && (richEditorRef.current?.contains(active) || active === textareaRef.current));
    },
    focus: () => focusComposerInputRef.current(),
    insertText: (text) => insertDictatedTextRef.current(text),
  });

  // Clean composer: no provider-tinted glow border (that produced the bright
  // "highlighted" outline).
  const composerGlowColor = null;
  // Parallel mode runs several models at once, so no one level owns the frame.
  // A Custom pick's frame follows the same source ladder as its picker.
  const effortFrameTiers = useMemo(
    () => (parallelChatMode
      ? null
      : harnessEffortTiers(activeHarnessTarget?.harness, reasoningTiers)
        ?? reasoningDescriptor?.reasoningTiers
        ?? fastModeDescriptor?.reasoningTiers),
    [
      activeHarnessTarget?.harness,
      fastModeDescriptor?.reasoningTiers,
      parallelChatMode,
      reasoningDescriptor?.reasoningTiers,
      reasoningTiers,
    ],
  );
  const composerEffortFrame = useMemo(() => resolveComposerEffortFrame({
    ultrathink: ultrathinkActive,
    effort: parallelChatMode ? null : fastModeEffort,
    tiers: effortFrameTiers,
  }), [effortFrameTiers, fastModeEffort, parallelChatMode, ultrathinkActive]);

  const applyPromptHistoryEntry = useCallback((
    entry: AgentChatPromptHistoryEntry,
    index: number,
    currentText: string,
  ) => {
    if (promptHistoryIndexRef.current === null) {
      promptHistoryDraftBeforeRef.current = currentText;
    }
    promptHistoryIndexRef.current = index;
    promptHistorySelectedKeyRef.current = entry.eventKey;
    promptHistoryAppliedDraftRef.current = entry.text;
    if (useRichComposer) {
      setRichEditorText(entry.text);
      onDraftChange(entry.text);
      requestAnimationFrame(() => richEditorRef.current?.focus({ preventScroll: true }));
    } else {
      onDraftChange(entry.text);
      restoreTextareaCaret(entry.text.length);
    }
    onPromptHistoryNavigate?.(entry);
  }, [onDraftChange, onPromptHistoryNavigate, restoreTextareaCaret, setRichEditorText, useRichComposer]);

  const stashDraftBeforeHistory = useCallback((currentText: string) => {
    if (!currentText.trim() && attachments.length === 0) return;
    promptHistoryDraftBeforeRef.current = currentText;
    // The stash is a saved draft on the chat's machine, deleted when the
    // browse ends: a write that would wake a resting computer. The text is
    // kept here either way.
    if (!holdWritesOnDevice && typeof agentChatApiRef.current?.drafts?.create === "function") {
      const stashHandle = draftsRef.current;
      if (stashHandle) {
        promptHistoryStashRef.current = {
          promise: stashHandle.activatePreservingDraft(),
          consume: stashHandle.consume,
        };
      }
    }
  }, [attachments.length, holdWritesOnDevice]);

  const restorePromptHistoryDraft = useCallback(() => {
    const promptHistoryStash = promptHistoryStashRef.current;
    promptHistoryStashRef.current = null;
    const text = promptHistoryDraftBeforeRef.current ?? "";
    promptHistoryIndexRef.current = null;
    promptHistorySelectedKeyRef.current = null;
    promptHistoryDraftBeforeRef.current = null;
    promptHistoryAppliedDraftRef.current = null;
    if (useRichComposer) {
      setRichEditorText(text);
      onDraftChange(text);
      requestAnimationFrame(() => richEditorRef.current?.focus({ preventScroll: true }));
    } else {
      onDraftChange(text);
      restoreTextareaCaret(text.length);
    }
    onPromptHistoryNavigate?.(null);
    if (promptHistoryStash) {
      void promptHistoryStash.promise.then((entry) => {
        if (entry) void promptHistoryStash.consume(entry);
      });
    }
  }, [onDraftChange, onPromptHistoryNavigate, restoreTextareaCaret, setRichEditorText, useRichComposer]);

  const handlePromptHistoryNavigation = useCallback((event: React.KeyboardEvent<HTMLElement>): boolean => {
    if (!promptHistory.length || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return false;
    const target = event.currentTarget;
    const currentText = target instanceof HTMLTextAreaElement ? target.value : serializeRichEditor();
    const currentIndex = promptHistoryIndexRef.current;
    const selection = target instanceof HTMLTextAreaElement ? null : window.getSelection();
    const selectionCollapsed = target instanceof HTMLTextAreaElement
      ? target.selectionStart === target.selectionEnd
      : !selection || !selection.rangeCount || selection.getRangeAt(0).collapsed;
    if (!selectionCollapsed) return false;

    const cursorOffset = target instanceof HTMLTextAreaElement
      ? target.selectionStart ?? currentText.length
      : getRichDraftCursorOffset();
    const atFirstLine = cursorOffset <= 0 || currentText.lastIndexOf("\n", cursorOffset - 1) < 0;
    const atLastLine = currentText.indexOf("\n", cursorOffset) < 0;

    if (currentIndex === null) {
      // Up from a new draft is the history gesture. Preserve the draft in the
      // existing per-chat stash flow before replacing it with the latest sent
      // prompt. Down from a new draft remains native textarea behavior.
      if (event.key !== "ArrowUp" || !atFirstLine) return false;
      const latestIndex = promptHistory.length - 1;
      const entry = promptHistory[latestIndex];
      if (!entry) return false;
      event.preventDefault();
      stashDraftBeforeHistory(currentText);
      applyPromptHistoryEntry(entry, latestIndex, currentText);
      return true;
    }

    // A recalled prompt nobody has edited is still history, as in the Claude
    // Code and Codex prompts: with the caret at its start or end (where a
    // recall leaves it), each arrow keeps walking, however long the prompt
    // and however long the pause. Inside the text, or once it is edited, the
    // arrows move the caret until it reaches the first or last line.
    const unedited = currentText.trim() === (promptHistoryAppliedDraftRef.current ?? "").trim();
    const caretAtEdge = !currentText.slice(0, cursorOffset).trim() || !currentText.slice(cursorOffset).trim();
    const keepsWalking = unedited && caretAtEdge;
    if (!keepsWalking && (event.key === "ArrowUp" ? !atFirstLine : !atLastLine)) return false;

    event.preventDefault();
    const nextIndex = event.key === "ArrowUp" ? currentIndex - 1 : currentIndex + 1;
    if (nextIndex < 0) {
      // There is no history before the oldest prompt. Do not wrap or move the
      // caret when the user keeps pressing ArrowUp at the top.
      return true;
    }
    if (nextIndex >= promptHistory.length) {
      restorePromptHistoryDraft();
      return true;
    }
    const entry = promptHistory[nextIndex];
    if (!entry) return true;
    applyPromptHistoryEntry(entry, nextIndex, currentText);
    return true;
  }, [applyPromptHistoryEntry, getRichDraftCursorOffset, promptHistory, restorePromptHistoryDraft, serializeRichEditor, stashDraftBeforeHistory]);

  /** A search pick lands as ↑ would: ↓ past the newest still restores the draft. */
  const pickPromptFromSearch = useCallback((entry: AgentChatPromptHistoryEntry, index: number) => {
    setPromptSearchOpen(false);
    const currentText = useRichComposer ? serializeRichEditor() : draft;
    if (promptHistoryIndexRef.current === null) stashDraftBeforeHistory(currentText);
    applyPromptHistoryEntry(entry, index, currentText);
  }, [applyPromptHistoryEntry, draft, serializeRichEditor, stashDraftBeforeHistory, useRichComposer]);
  const closePromptSearch = useCallback((restoreFocus = true) => {
    setPromptSearchOpen(false);
    if (restoreFocus) focusComposerInputRef.current();
  }, []);

  /* ── Keyboard handler for composer input ── */
  /**
   * Tab fills the suggestion in with the caret after it, so typing continues
   * the text. Replacing the editor's text alone leaves the caret at the start.
   */
  const acceptPromptSuggestion = (text: string) => {
    if (!useRichComposer) {
      onDraftChange(text);
      restoreTextareaCaret(text.length);
      return;
    }
    setRichEditorText(text);
    onDraftChange(text);
    requestAnimationFrame(() => {
      const editor = richEditorRef.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      richSelectionRef.current = range.cloneRange();
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    // While an IME composes, Enter confirms a candidate, arrows move through
    // candidates and Escape cancels: none of them is a send, a menu pick or a
    // draft clear. Cmd/Ctrl shortcuts (drafts, stop the turn) still work.
    if (isImeComposing(event) && !event.metaKey && !event.ctrlKey) return;
    if (handleModelChipEditKey(event)) return;
    const commandModified = event.metaKey || event.ctrlKey;
    if (isPromptSearchShortcut(event, isMacPlatform()) && !composerInputLocked && !askQuestionActive) {
      event.preventDefault();
      setPromptSearchOpen(true);
      return;
    }
    if (
      event.key.toLowerCase() === "s"
      && commandModified
      && !event.altKey
      && !event.shiftKey
      && draftsAvailable
    ) {
      event.preventDefault();
      draftsRef.current?.activate();
      return;
    }
    if (draftsRef.current?.handleMenuKeyDown(event)) {
      event.preventDefault();
      return;
    }
    if (composerInputLocked) {
      if (event.key === "Escape" && pendingInput) {
        event.preventDefault();
        onApproval("cancel");
      }
      return;
    }

    if (event.currentTarget instanceof HTMLDivElement) {
      const focusedChip = document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>("[data-smart-link-url], [data-composer-chip='chat-context']")
        : null;
      if (focusedChip && event.currentTarget.contains(focusedChip)) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setSelectedSmartLinkNode(focusedChip);
          return;
        }
        if (event.key === "Backspace" || event.key === "Delete") {
          event.preventDefault();
          removeSmartLinkNode(focusedChip);
          return;
        }
      }
      // Safe delete for attachment chips: deleting one also drops the
      // attachment, so the first Backspace (or Delete) only arms the chip with
      // a ring, and the second removes chip and attachment together.
      if (event.key === "Backspace" || event.key === "Delete") {
        const armed = armedAttachmentChipRef.current;
        if (armed?.isConnected && event.currentTarget.contains(armed)) {
          event.preventDefault();
          removeAttachmentChipNode(armed);
          return;
        }
        const adjacent = findAdjacentEditorElement(event.key === "Backspace" ? "backward" : "forward");
        if (adjacent?.dataset.composerChip === "attachment") {
          event.preventDefault();
          armAttachmentChip(adjacent);
          return;
        }
      } else if (!["Shift", "Meta", "Control", "Alt"].includes(event.key)) {
        disarmAttachmentChip();
      }
      if (event.key === "Backspace" && removeAdjacentSmartLink("backward")) {
        event.preventDefault();
        return;
      }
      if (event.key === "Delete" && removeAdjacentSmartLink("forward")) {
        event.preventDefault();
        return;
      }
    }
    // The fallback reads the clipboard on a timer, which in a browser lands
    // after the user activation has lapsed — Safari answers that with a "Paste"
    // permission callout over the composer. A browser always fires the paste
    // event this is insuring against, so on web the insurance is pure cost.
    if (isMacPasteShortcut(event) && !isWebClientMode()) {
      const handledPasteGeneration = clipboardImagePasteHandledRef.current;
      // The caret at Cmd+V, not wherever it is when the timer fires.
      const fallbackChipPlacement = captureAttachmentChipPlacement();
      if (clipboardImagePasteFallbackTimerRef.current != null) {
        window.clearTimeout(clipboardImagePasteFallbackTimerRef.current);
      }
      clipboardImagePasteFallbackAttachedRef.current = false;
      clipboardImagePasteFallbackTimerRef.current = window.setTimeout(() => {
        clipboardImagePasteFallbackTimerRef.current = null;
        if (clipboardImagePasteHandledRef.current !== handledPasteGeneration) return;
        // Claim the generation before attaching so a real paste event landing
        // after this fallback fires short-circuits in handlePaste instead of
        // attaching the same clipboard image a second time.
        clipboardImagePasteHandledRef.current += 1;
        clipboardImagePasteFallbackAttachedRef.current = true;
        void addNativeClipboardImageAttachment(fallbackChipPlacement);
      }, CLIPBOARD_IMAGE_PASTE_FALLBACK_DELAY_MS);
    }

    /* Command menu keyboard navigation */
    if (commandMenuTrigger) {
      // Escape is an explicit dismissal: typing the rest of this token must not
      // bring the menu back.
      if (event.key === "Escape") { event.preventDefault(); dismissCommandMenu(commandMenuTrigger); return; }
      if (event.key === "ArrowDown") { event.preventDefault(); commandMenuRef.current?.moveDown(); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); commandMenuRef.current?.moveUp(); return; }
      if (event.key === "Enter" || event.key === "Tab") {
        if (commandMenuRef.current?.selectCurrent()) { event.preventDefault(); return; }
        // No matching row (e.g. "check /tmp"): close the menu and let
        // Enter/Tab fall through to their normal send/suggestion behavior.
        dismissCommandMenu(commandMenuTrigger);
      }
    }

    if (event.key === "ArrowUp" && !commandModified && !event.shiftKey && !event.altKey) {
      const target = event.currentTarget;
      const atPromptStart = target instanceof HTMLTextAreaElement
        ? target.selectionStart === 0 && target.selectionEnd === 0
        : getRichCursorTextOffset() === 0;
      if (atPromptStart && focusLastImageAttachment()) {
        event.preventDefault();
        return;
      }
      // Terminal-style recall: ArrowUp on the first line enters prompt
      // history (this chat's, then every chat's on this computer) while
      // multiline drafts keep normal text editing.
      if (handlePromptHistoryNavigation(event)) return;
    }

    if (
      event.key === "ArrowDown"
      && !commandModified
      && !event.shiftKey
      && !event.altKey
      && handlePromptHistoryNavigation(event)
    ) {
      return;
    }

    if (event.key === "@" && !commandModified && !event.altKey) {
      if (!canAttach) return;
      // Let @ be typed into textarea; onChange will detect the trigger
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      if (attachmentPickerOpen) { setAttachmentPickerOpen(false); return; }
      // While a card waits under an open composer, Escape clears a typed
      // redirect first; only an empty composer cancels the card.
      if (pendingInput && !(pendingRedirectActive && draft.length)) { onApproval("cancel"); return; }
      if (draft.length) { onDraftChange(""); return; }
      if (offeredPromptSuggestion) onDismissPromptSuggestion?.();
      return;
    }

    if (event.key === "." && commandModified && turnActive) { event.preventDefault(); onInterrupt(effectiveStopMode); return; }

    /* Tab to accept prompt suggestion */
    if (event.key === "Tab" && !event.shiftKey && !event.altKey && !commandModified && offeredPromptSuggestion) {
      event.preventDefault();
      acceptPromptSuggestion(offeredPromptSuggestion);
      return;
    }

    if (event.key !== "Enter" || event.shiftKey) return;
    // Enter that confirms an IME candidate is part of typing, not a send.
    if (imeComposingRef.current) return;
    const commandEnter = commandModified;
    const shouldSend = sendOnEnter ? !commandEnter : commandEnter;
    if (!shouldSend) return;
    event.preventDefault();
    // During a Claude or Cursor turn, Enter follows the delivery mode selected
    // from the split send button. Other providers keep queue-on-Enter.
    if (turnActive && activeTurnSendMenuEnabled) {
      if (activeSteerEnabled) submitActiveTurnDraft();
      return;
    }
    submitComposerDraft();
  };

  const openUploadPicker = () => {
    if (!canAttach) return;
    uploadInputRef.current?.click();
  };

  /**
   * Programmatic writes to the answer while the editor lives in the question
   * card: the draft and the contentEditable have to move together, because the
   * card pages between questions and the editor is not a controlled input.
   * Typing never comes through here — it flows editor → draft as usual.
   */
  const writeAnswerDraft = useCallback((text: string) => {
    onDraftChange(text);
    setRichEditorText(text);
  }, [onDraftChange, setRichEditorText]);
  const clearAnswerDraft = useCallback(() => {
    writeAnswerDraft("");
  }, [writeAnswerDraft]);

  /**
   * What the user had typed before a question card took the editor over.
   *
   * The card re-homes this composer's editor as its answer field, and the
   * answer is cleared once it is sent or declined. A message the user was in
   * the middle of writing would become the "answer" and then be thrown away,
   * so it is set aside when the card opens and put back when it closes.
   *
   * Kept per chat and outside the component (`draftsSetAsideForQuestion`): one
   * composer serves every chat in the pane, so a switch away while the card is
   * up must leave the text waiting for that chat, not drop it.
   */
  const latestDraftRef = useRef(draft);
  latestDraftRef.current = draft;
  const getComposerDraft = useCallback(() => (
    draftStore ? draftStore.get() : latestDraftRef.current
  ), [draftStore]);
  const hasDraftText = draft.trim().length > 0;
  const stableHandleRemoveAttachment = useLatestCallback(handleRemoveAttachment);
  const stableOnDraftChange = useLatestCallback(onDraftChange);
  const stableOnAddAttachment = useLatestCallback(onAddAttachment);
  const questionOwnerId = sessionId ?? null;
  const questionOwnerSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!questionOwnerId) return;
    // The first pass for a chat that just came into this composer: the pane
    // may still be showing the previous chat's draft, so nothing is captured
    // from it. A card that was already up when the chat was opened keeps the
    // old behaviour for that one visit.
    const cameIntoView = questionOwnerSeenRef.current !== questionOwnerId;
    questionOwnerSeenRef.current = questionOwnerId;
    if (askQuestionActive) {
      // Several questions in a row keep the first set-aside text.
      if (draftsSetAsideForQuestion.has(questionOwnerId)) return;
      if (cameIntoView) {
        draftsSetAsideForQuestion.set(questionOwnerId, "");
        return;
      }
      rememberDraftSetAside(questionOwnerId, latestDraftRef.current);
      if (latestDraftRef.current.length) writeAnswerDraft("");
      return;
    }
    const saved = draftsSetAsideForQuestion.get(questionOwnerId);
    if (saved === undefined) return;
    draftsSetAsideForQuestion.delete(questionOwnerId);
    // Never over text that is there now (an answer whose delivery failed, or
    // something new). The space around a selected element's chip is not text.
    if (saved.length && !latestDraftRef.current.trim().length) writeAnswerDraft(saved);
  }, [askQuestionActive, questionOwnerId, writeAnswerDraft]);

  /**
   * Keyboard for the editor in its question-card home.
   *
   * Enter sends the ANSWER. It cannot fall through to `handleKeyDown`'s send:
   * that path ends in `submitComposerDraft`, which refuses while a blocking
   * request is open, so Enter would simply do nothing. Escape and the history
   * arrows are intercepted for the same class of reason — `handleKeyDown`
   * answers Escape by cancelling the pending request, which would then decline
   * a second time as the event bubbled to the card. Everything else (chip
   * deletion, the `@` menu's arrows, Cmd+., the paste fallback) is the prompt
   * box's handler unchanged.
   */
  const answerEditorKeyDown = (answer: { placeholder: string; onSubmitAnswer: () => void }) => (
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        // Closes the open menu and nothing else. With no menu open the event is
        // left to bubble to the card, which declines.
        if (commandMenuTrigger) {
          event.preventDefault();
          event.stopPropagation();
          dismissCommandMenu(commandMenuTrigger);
        }
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        // Enter that confirms an IME candidate is part of typing, not a submit.
        if (imeComposingRef.current) return;
        if (commandMenuTrigger) {
          if (commandMenuRef.current?.selectCurrent()) {
            event.preventDefault();
            return;
          }
          dismissCommandMenu(commandMenuTrigger);
        }
        // A FOCUSED CHIP owns Enter — it opens that chip's menu. Chips are
        // `tabIndex = 0`, so they are reachable by keyboard inside an answer
        // exactly as they are in the prompt box, and submitting the whole
        // answer instead would make the same keystroke mean two different
        // things in the two places the SAME editor is used. `handleKeyDown`
        // already implements this; delegate rather than restate it.
        const focusedChip = document.activeElement instanceof HTMLElement
          ? document.activeElement.closest<HTMLElement>("[data-smart-link-url], [data-composer-chip='chat-context']")
          : null;
        if (focusedChip && event.currentTarget.contains(focusedChip)) {
          handleKeyDown(event);
          return;
        }
        event.preventDefault();
        answer.onSubmitAnswer();
        return;
      }
      if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !commandMenuTrigger) {
        // Prompt-history recall belongs to the prompt box. Inside an answer the
        // same keystroke replaces what the user is typing with an unrelated
        // earlier message.
        return;
      }
      handleKeyDown(event);
    }
  );

  /**
   * Write the selection as canonical tokens plus a chip payload. Without this a
   * native copy takes the DOM text, which is the chip LABEL, so a PR chip
   * becomes "owner/repo#123" with no URL and a mention becomes a bare title.
   */
  const writeComposerSelectionToClipboard = useCallback((
    clipboard: DataTransfer | null,
  ): boolean => {
    const editor = richEditorRef.current;
    const selection = window.getSelection();
    if (!clipboard || !editor || !selection || selection.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return false;

    const { text, labels } = serializeComposerDom(range.cloneContents());
    if (!text) return false;

    clipboard.setData("text/plain", text);
    try {
      clipboard.setData(
        COMPOSER_CLIPBOARD_MIME,
        serializeComposerClipboard(buildComposerClipboardPayload(text, labels)),
      );
    } catch {
      // A platform that refuses the custom MIME type still gets canonical
      // tokens on text/plain, which is the half that must never be lost.
    }
    return true;
  }, []);

  const handleCopy = (event: React.ClipboardEvent<HTMLElement>) => {
    if (!useRichComposer) return;
    if (writeComposerSelectionToClipboard(event.clipboardData)) event.preventDefault();
  };

  const handleCut = (event: React.ClipboardEvent<HTMLElement>) => {
    if (!useRichComposer) return;
    if (composerInputLocked) return;
    if (!writeComposerSelectionToClipboard(event.clipboardData)) return;
    event.preventDefault();
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
      selection.deleteFromDocument();
      syncRichDraft();
    }
  };

  /**
   * Restore chips from an ADE clipboard payload. Registering the labels first
   * is what makes a cross-chat paste work: the rebuild filter only promotes a
   * mention token it has a label for, and a new chat's registry starts empty.
   */
  const pasteComposerChipPayload = (event: React.ClipboardEvent<HTMLElement>): boolean => {
    const payload = parseComposerClipboard(event.clipboardData.getData(COMPOSER_CLIPBOARD_MIME));
    if (!payload || !payload.text) return false;

    for (const chip of payload.chips) {
      mentionLabelsRef.current.set(chip.token, chip.label);
      onMentionLabelChange?.(chip.token, chip.label);
    }

    event.preventDefault();
    if (useRichComposer) {
      insertRichTextQuietly(payload.text, {
        inputType: "insertFromPaste",
        restoreSelection: true,
        after: () => {
          hydrateMentionChipsInEditor();
          tokenizeSmartLinksInEditor({ skipSync: true });
        },
      });
      return true;
    }

    const node = event.currentTarget instanceof HTMLTextAreaElement ? event.currentTarget : null;
    if (!node) return true;
    const start = node.selectionStart ?? draft.length;
    const end = node.selectionEnd ?? start;
    const normalized = normalizeComposerNewlines(payload.text);
    const next = `${draft.slice(0, start)}${normalized}${draft.slice(end)}`;
    const nextCaret = start + normalized.length;
    onDraftChange(next);
    lastPlainSelectionRef.current = nextCaret;
    richPromotionCaretRef.current = nextCaret;
    restoreTextareaCaret(nextCaret);
    promoteToRichEditor();
    return true;
  };

  /**
   * Text pasted into the rich editor goes in as plain text, so it
   * takes the prompt box's own font and colour. Left to the browser, a
   * contenteditable keeps the source's HTML: a copy from a web page or a chat
   * transcript would carry its size, weight and white background along.
   */
  const insertPlainTextIntoRichEditor = (text: string) => {
    insertRichTextQuietly(text, {
      inputType: "insertFromPaste",
      after: (normalized) => {
        if (!imeComposingRef.current && findSmartLinks(normalized).length > 0) {
          tokenizeSmartLinksInEditor({ skipSync: true });
        }
      },
    });
  };

  const pasteAsPlainTextIntoRichEditor = (event: React.ClipboardEvent<HTMLElement>) => {
    if (event.currentTarget instanceof HTMLTextAreaElement) return;
    const text = event.clipboardData.getData("text/plain");
    // An HTML-only clipboard carries no text/plain. Leave the browser's own
    // paste alone rather than cancelling it and inserting nothing.
    if (!text) return;
    event.preventDefault();
    if (composerInputLocked) return;
    insertPlainTextIntoRichEditor(text);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLElement>) => {
    // Runs before the attachment gate: pasting a chip is text, not an upload,
    // so a composer that cannot accept files can still accept chips.
    if (!composerInputLocked && pasteComposerChipPayload(event)) return;
    if (!canAttach) {
      pasteAsPlainTextIntoRichEditor(event);
      return;
    }
    // If the keydown fallback already attached the clipboard image (timeout
    // fired before this paste event landed), bail out so we don't double-attach.
    const fallbackAlreadyAttached = clipboardImagePasteFallbackAttachedRef.current;
    clipboardImagePasteFallbackAttachedRef.current = false;
    const collected: File[] = [];
    let hasImageItem = false;
    if (event.clipboardData.files.length) {
      for (const file of Array.from(event.clipboardData.files)) collected.push(file);
    }
    if (!collected.length && event.clipboardData.items?.length) {
      for (const item of Array.from(event.clipboardData.items)) {
        if (item.type.startsWith("image/")) hasImageItem = true;
        if (item.kind !== "file") continue;
        const file = item.getAsFile();
        if (file) collected.push(file);
      }
    }
    // Pasted attachments get an inline chip where the caret was.
    const chipPlacement = captureAttachmentChipPlacement();
    if (!collected.length) {
      if (hasImageItem) {
        event.preventDefault();
        if (fallbackAlreadyAttached) return;
        clipboardImagePasteHandledRef.current += 1;
        void addNativeClipboardImageAttachment(chipPlacement);
        return;
      }
      if (addImageUrlFromTransfer(event.clipboardData, { showNotice: true, chipPlacement })) {
        event.preventDefault();
        return;
      }
      const pastedText = event.clipboardData.getData("text/plain");
      // A big paste becomes a file attachment with a "Pasted · N lines" chip,
      // instead of burying the prompt. Only when it can actually be staged;
      // otherwise the text pastes as it always did. A small paste keeps the
      // native selection-replace and undo path.
      if (
        pastedText
        && shouldFoldPastedText(pastedText)
        && !composerInputLocked
        && !attachmentPersistenceUnavailableReason
        && !fileAddInProgressRef.current
        && !(parallelChatMode && attachmentSlotsUsed >= PARALLEL_CHAT_MAX_ATTACHMENTS)
      ) {
        event.preventDefault();
        const file = pastedTextAttachmentFile(pastedText);
        pastedTextFilesRef.current.set(file, pastedTextLineCount(pastedText));
        void addFileAttachments([file], { chipPlacement });
        return;
      }
      if (!(event.currentTarget instanceof HTMLTextAreaElement)) {
        pasteAsPlainTextIntoRichEditor(event);
        return;
      }
      if (pastedText && findSmartLinks(pastedText).length > 0) {
        const node = event.currentTarget;
        // Let the browser perform the canonical textarea paste so clipboard
        // text keeps native selection, undo, and input-event semantics. The
        // textarea's own `onChange` consumes this flag to promote synchronously
        // during Chromium's paste task; a macrotask fallback (never a microtask,
        // which runs before Chromium inserts pasted text) handles tests or
        // platforms where paste mutates `node.value` without firing `onChange`.
        pendingSmartLinkPasteRef.current = true;
        window.setTimeout(() => {
          if (!pendingSmartLinkPasteRef.current) return;
          pendingSmartLinkPasteRef.current = false;
          if (!node.isConnected) return;
          const nextVal = node.value;
          if (findSmartLinks(nextVal).length === 0) return;
          const cursorPos = node.selectionStart ?? nextVal.length;
          onDraftChange(nextVal);
          lastPlainSelectionRef.current = cursorPos;
          richPromotionCaretRef.current = cursorPos;
          setSmartLinkEditorEnabled(true);
        }, 0);
      }
      return;
    }
    event.preventDefault();
    if (fallbackAlreadyAttached) return;
    clipboardImagePasteHandledRef.current += 1;
    // A photo copied out of Messages or Photos arrives as a PNG the browser
    // re-encoded from the bitmap, often 3–10x the file that was sent, and over
    // the pasted-bytes ceiling. The desktop clipboard reader fits it under the
    // ceiling instead of refusing it, so an oversized pasted image goes there.
    // The web adapter's reader does no fitting, so the web keeps the old path.
    const [onlyFile] = collected;
    // A file copied in Finder has a path on disk, which the normal path
    // streams at the full ceiling; only an in-memory bitmap needs fitting.
    const oversizedClipboardImage = collected.length === 1
      && onlyFile != null
      && onlyFile.type.startsWith("image/")
      && onlyFile.size > LEGACY_MAX_CHAT_ATTACHMENT_BYTES
      && !window.ade?.project?.getDroppedPath?.(onlyFile)
      && !isWebClientMode()
      && typeof window.ade?.app?.readClipboardImage === "function";
    if (oversizedClipboardImage) {
      void addNativeClipboardImageAttachment(chipPlacement, collected);
      return;
    }
    void addFileAttachments(collected, { chipPlacement });
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.dataTransfer.types.includes(ISSUE_CONTEXT_DND_MIME)) {
      if (!canAttachIssueContext) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragActive("reference");
      return;
    }
    if (event.dataTransfer.types.includes(CHAT_MENTION_DND_MIME)) {
      if (composerInputLocked) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragActive("reference");
      return;
    }
    const hasImageUrl = event.dataTransfer.types.includes("text/uri-list");
    const hasFiles = event.dataTransfer.files.length > 0 || event.dataTransfer.types.includes("Files");
    if (!canAttach || (!hasFiles && !hasImageUrl)) return;
    event.preventDefault();
    setDragActive("files");
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragActive(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.stopPropagation();
    setDragActive(false);
    if (event.dataTransfer.types.includes(ISSUE_CONTEXT_DND_MIME)) {
      event.preventDefault();
      const issueContext = readIssueContextDrag(event.dataTransfer);
      if (issueContext && canAttachIssueContext) onAddContextAttachment?.(issueContext);
      return;
    }
    const mention = event.dataTransfer.types.includes(CHAT_MENTION_DND_MIME)
      ? parseChatMentionDragPayload(event.dataTransfer.getData(CHAT_MENTION_DND_MIME))
      : null;
    if (mention) {
      event.preventDefault();
      if (composerInputLocked || mention.id === sessionId) return;
      const token = formatChatMentionToken(mention.kind, mention.id);
      mentionLabelsRef.current.set(token, mention.title);
      onMentionLabelChange?.(token, mention.title);
      if (useRichComposer) {
        insertTextIntoRichEditor(`${token} `);
      } else {
        const separator = draft.length && !/\s$/.test(draft) ? " " : "";
        onDraftChange(`${draft}${separator}${token} `);
      }
      return;
    }
    const hasFiles = event.dataTransfer.files.length > 0;
    const hasUriList = event.dataTransfer.types.includes("text/uri-list");
    if (!canAttach || (!hasFiles && !hasUriList)) return;
    event.preventDefault();
    // A drop onto the prompt puts its chips at the caret, like a paste.
    const chipPlacement = captureAttachmentChipPlacement();
    if (!hasFiles && !addImageUrlFromTransfer(event.dataTransfer, { chipPlacement })) return;
    if (hasFiles) {
      void addFileAttachments(event.dataTransfer.files, { chipPlacement });
    }
  };

  const handleCommandMenuSelect = useCallback((item: ChatCommandMenuItem) => {
    if (composerInputLocked) {
      closeCommandMenu();
      return;
    }
    if (item.type === "file" && commandMenuTrigger) {
      // A folder has no bytes to upload, so the attachment gate does not apply
      // to it: it is inserted as a pointer chip and nothing is attached.
      const isDirectory = item.isDirectory === true;
      if (!isDirectory && !canAttach) {
        setAttachError(attachBlockedReason ?? "Attachments are unavailable right now.");
        closeCommandMenu();
        return;
      }
      // One token for the selection, whichever composer mode inserts it. The
      // rich chip, its plain-text fallback, and the textarea path used to
      // disagree about the trailing slash on a folder.
      const pathChip = chipFromPath(item.path, { isDirectory });
      const insertPath = pathChip.token;
      const insertToken = `@${insertPath}`;
      if (useRichComposer) {
        if (!replaceRichTriggerWith({
          chipKind: "file",
          chipText: insertToken,
          triggerLabel: insertPath,
        })) {
          insertTextIntoRichEditor(`${insertToken} `);
        }
      } else {
        const trigger = composerTriggerForSelection(commandMenuTrigger, item.path, "file");
        const next = replaceComposerTriggerSpan(draft, trigger, `${insertToken} `);
        onDraftChange(next.text);
        restoreTextareaCaret(next.caret);
      }
      if (!isDirectory) onAddAttachment({ path: item.path, type: inferAttachmentType(item.path) });
    } else if (item.type === "pr" && commandMenuTrigger) {
      // The chip's serialized form is the PR url, so it survives copy, paste,
      // and a send into the transcript as the same typed pill everywhere.
      const token = item.pr.url;
      const label = item.pr.repo ? `${item.pr.repo}#${item.pr.number}` : `#${item.pr.number}`;
      mentionLabelsRef.current.set(token, label);
      onMentionLabelChange?.(token, label);
      if (useRichComposer) {
        if (!replaceRichTriggerWith({
          chipKind: "mention",
          chipText: token,
          chipLabel: label,
          triggerLabel: label,
        })) {
          insertTextIntoRichEditor(`${token} `);
        }
      } else {
        const trigger = composerTriggerForSelection(commandMenuTrigger, label, "pr");
        const next = replaceComposerTriggerSpan(draft, trigger, `${token} `);
        onDraftChange(next.text);
        restoreTextareaCaret(next.caret);
      }
    } else if (item.type === "model" && commandMenuTrigger) {
      // Shared with the model picker's Recents, so the next `@` leads with it.
      recordModelRecent(item.model.modelId);
      const mention = initialModelMention(item.model);
      const token = formatModelMentionToken(mention);
      if (useRichComposer) {
        const chip = createModelChipNode(mention, describeChipModelRef.current(mention.modelId));
        if (replaceRichTriggerWith({ node: chip, triggerLabel: item.model.title })) {
          const first = modelChipSegments(describeChipModelRef.current(mention.modelId))[0];
          if (first) openModelChipSegment(chip, first);
        } else {
          insertTextIntoRichEditor(`${token} `);
        }
      } else {
        // The rich editor takes over once the draft holds the token; it then
        // opens the chip's first part (see `pendingModelChipTokenRef`).
        pendingModelChipTokenRef.current = token;
        const trigger = composerTriggerForSelection(commandMenuTrigger, item.model.title, "mention");
        const next = replaceComposerTriggerSpan(draft, trigger, `${token} `);
        onDraftChange(next.text);
        restoreTextareaCaret(next.caret);
      }
    } else if (item.type === "mention" && commandMenuTrigger) {
      // A mention is a pointer, not an attachment: nothing is resolved or read
      // now. The token is expanded into an <ade-mention> block at send time.
      const token = formatChatMentionToken(item.mention.kind, item.mention.id);
      mentionLabelsRef.current.set(token, item.mention.title);
      onMentionLabelChange?.(token, item.mention.title);
      // Stay on the plain textarea until `draft` actually contains the token.
      // Enabling the rich editor here remounts it against the still-uncommitted
      // query (`@a b c`) and the hydrate effect writes that query back.
      if (useRichComposer) {
        if (!replaceRichTriggerWith({
          chipKind: "mention",
          chipText: token,
          chipLabel: item.mention.title,
          triggerLabel: item.mention.title,
        })) {
          insertTextIntoRichEditor(`${token} `);
        }
      } else {
        const trigger = composerTriggerForSelection(commandMenuTrigger, item.mention.title, "mention");
        const next = replaceComposerTriggerSpan(draft, trigger, `${token} `);
        onDraftChange(next.text);
        restoreTextareaCaret(next.caret);
      }
    } else if (item.type === "command" && commandMenuTrigger) {
      const selected = effectiveSlashCommands.find((cmd) => cmd.command.replace(/^\//, "") === item.name);
      const wholeDraft = composerTriggerSpansWholeDraft(draft, commandMenuTrigger);
      // A lone command keeps the legacy path (local /clear intercept +
      // argument-hint scaffold). Rich mode only takes it for the local /clear
      // intercept — handleSlashSelect rewrites the whole editor, which would
      // wipe context chips.
      const useLegacySlashSelect = Boolean(selected) && wholeDraft
        && (!useRichComposer || (selected?.command === "/clear" && selected.source === "local"));
      if (selected && useLegacySlashSelect) {
        handleSlashSelect(selected);
      } else if (useRichComposer) {
        if (!replaceRichTriggerWith({ chipKind: "command", chipText: `/${item.name}` })) {
          insertTextIntoRichEditor(`/${item.name} `);
        }
      } else {
        const next = replaceComposerTriggerSpan(draft, commandMenuTrigger, `/${item.name} `);
        onDraftChange(next.text);
        restoreTextareaCaret(next.caret);
      }
    }
    closeCommandMenu();
  }, [attachBlockedReason, canAttach, closeCommandMenu, commandMenuTrigger, composerInputLocked, draft, effectiveSlashCommands, handleSlashSelect, insertTextIntoRichEditor, onAddAttachment, onDraftChange, onMentionLabelChange, openModelChipSegment, recordModelRecent, replaceRichTriggerWith, restoreTextareaCaret, setAttachError, useRichComposer]);

  const handleRichEditorInput = useCallback((event?: React.FormEvent<HTMLDivElement>) => {
    if (suppressRichInputSyncRef.current) return;
    const editor = richEditorRef.current;
    if (!editor) return;
    const editIntent = pendingDraftEditIntentRef.current;
    pendingDraftEditIntentRef.current = null;
    clearPromptHistory();
    const inputType = (event?.nativeEvent as InputEvent | undefined)?.inputType ?? "";
    disarmAttachmentChip();
    removeAttachmentsForDeletedChips(editor, inputType);
    if (!imeComposingRef.current && (inputType === "insertParagraph" || /\s$/.test(editor.textContent ?? ""))) {
      if (tokenizeSmartLinksInEditor()) return;
    }
    const val = serializeRichEditor();
    emitRichDraft(val, editIntent ?? undefined);
    if (imeComposingRef.current) {
      captureRichSelection();
      return;
    }
    const context = getRichTriggerContext();
    if (!context) {
      // No trigger under the caret at all — the trigger is gone, not dismissed.
      closeCommandMenu();
      captureRichSelection();
      return;
    }
    if (!allowCommandMenuTrigger(context.trigger)) {
      closeCommandMenuKeepingDismissal();
      captureRichSelection();
      return;
    }
    setCommandMenuTrigger(context.trigger);
    const anchor = getCommandMenuAnchor(editor);
    if (anchor) setCommandMenuAnchor(anchor);
    captureRichSelection();
  }, [allowCommandMenuTrigger, captureRichSelection, clearPromptHistory, closeCommandMenu, closeCommandMenuKeepingDismissal, disarmAttachmentChip, emitRichDraft, getRichTriggerContext, removeAttachmentsForDeletedChips, serializeRichEditor, setCommandMenuTrigger, tokenizeSmartLinksInEditor]);

  const singleModelBlockedMessage = modelUnavailableMessage?.trim() ? modelUnavailableMessage : null;
  // A running turn already has its model, and the picker is locked mid-turn:
  // steering it must not wait on a model the composer has not loaded yet.
  const singleModelReady = (Boolean(modelId) || turnActive) && !singleModelBlockedMessage;

  const hasIosElementContext = iosElementContextItems.length > 0;
  const hasAppControlContext = appControlContextItems.length > 0;
  const hasBuiltInBrowserContext = builtInBrowserContextItems.length > 0;
  /**
   * Draft text, or any selected visual/issue context. This is the composer's one
   * content test, so the enable predicates and the submit guards cannot disagree.
   * File attachments stay separate because local file-only sends are opt-in and
   * Cursor Cloud validates its own file-delivery path.
   */
  const threadCommentSendCount = threadCommentsSessionId ? countCommentsForNextSend(threadComments) : 0;
  /** Send, merged with the pending-comments pill when the chat has comments. */
  const withThreadComments = useCallback((sendControl: React.ReactNode) => (
    parallelChatMode ? sendControl : (
      <ComposerThreadCommentsButton
        sessionId={threadCommentsSessionId}
        pin={threadCommentsPin}
        comments={threadComments}
        onJumpToComment={onJumpToThreadComment}
      >
        {sendControl}
      </ComposerThreadCommentsButton>
    )
  ), [onJumpToThreadComment, parallelChatMode, threadComments, threadCommentsPin, threadCommentsSessionId]);
  const hasComposerContextContent =
    draft.trim().length > 0
    || threadCommentSendCount > 0
    || hasIosElementContext
    || hasAppControlContext
    || hasBuiltInBrowserContext
    || contextAttachmentCount > 0;
  /**
   * Content that a local send or active-turn steer can deliver. Empty drafts
   * with no supported attachment or context keep the send actions disabled.
   */
  const activeTurnHasContent =
    hasComposerContextContent || (allowAttachmentOnlySubmit && attachments.length > 0);

  /**
   * The permission mode this composer would actually apply. It is per-provider
   * — a Claude chat's "plan" and an OpenCode chat's mode are different
   * vocabularies — so the schedule captures the one that belongs to the
   * provider it captured, and nothing when this provider has no such control.
   */
  const schedulePermissionMode = useMemo((): string | null => {
    switch (sp) {
      // The derived selection, not the raw mode: when the interaction mode is
      // plan the picker shows Plan, and capturing `default` would let the send
      // run without the restriction the user is looking at.
      case "claude": return claudeSelectionMode;
      case "opencode": return opmUse ?? null;
      case "droid": return dpmUse ?? null;
      case "muse": return im === "plan" ? "plan" : mpmUse ?? null;
      // Cursor's control is a whole config snapshot rather than one mode name,
      // so there is no single value to freeze here; the chat keeps its own.
      default: return null;
    }
  }, [claudeSelectionMode, dpmUse, im, mpmUse, opmUse, sp]);

  const scheduleTargets = useMemo((): DraftScheduleTargets => ({
    sessionId: sessionId ?? null,
    laneId: scheduledSendContext?.laneId ?? null,
    laneName: scheduledSendContext?.laneName ?? null,
    // Deliberately no machine key. A project binding's key is
    // `local:<rootPath>` (or a remote target id), which is a different
    // namespace from the account machine key the host matches against — so
    // sending one here would name a machine that never matches and strand the
    // send forever. Untargeted means "whichever runtime is up delivers it",
    // which is right for the machine the composer is already bound to. Only a
    // surface that knows a real account machine key (the phone) targets one.
    machineKey: null,
    machineName: scheduledSendContext?.machineName ?? composerMachineBinding?.displayName ?? null,
    runsHere: composerMachineBinding?.kind !== "remote",
  }), [composerMachineBinding?.displayName, composerMachineBinding?.kind, scheduledSendContext, sessionId]);

  const scheduleConfig = useMemo((): DraftScheduleConfig => ({
    // Not `sp`: that carries the composer's display default ("opencode") when
    // no provider is known, and freezing it would name a provider the user
    // never chose. Null lets the host use its own default.
    provider: slot?.sessionProvider ?? sessionProvider ?? null,
    modelId: modelId ?? null,
    // The runtime-facing model string lives with the launch builder, not here;
    // the popover falls back to the model id, which the host accepts.
    model: null,
    permissionMode: schedulePermissionMode,
    thinking: reasoningEffort ?? null,
  }), [modelId, reasoningEffort, schedulePermissionMode, sessionProvider, slot?.sessionProvider]);

  const openComposerSchedule = useCallback(() => {
    setScheduleError(null);
    setScheduleRequest({ mode: "composer" });
  }, []);

  const openDraftSchedule = useCallback((entry: DraftEntry) => {
    setScheduleError(null);
    setScheduleRequest({ mode: "draft", entry });
  }, []);

  const submitSchedule = useCallback(async (input: DraftScheduleInput) => {
    const request = scheduleRequest;
    if (!request) return;
    setScheduleBusy(true);
    setScheduleError(null);
    try {
      if (request.mode === "draft") {
        const draftsApi = agentChatApiRef.current?.drafts;
        const updated = draftsApi && typeof draftsApi.update === "function"
          ? await withChatPin(composerMachineBinding, (chatPin) => draftsApi.update({ id: request.entry.id, schedule: input }, chatPin))
          : await withChatPin(composerMachineBinding, (chatPin) => window.ade.agentChat.drafts.update(
            { id: request.entry.id, schedule: input },
            chatPin,
          ));
        if (!updated) throw new Error("That draft was taken on another machine.");
      } else {
        const created = await draftsRef.current?.activateScheduled(input);
        if (!created) throw new Error("There was nothing to schedule.");
      }
      draftsRef.current?.reload();
      setScheduleRequest(null);
    } catch (scheduleFailure) {
      setScheduleError(scheduleFailure instanceof Error
        ? scheduleFailure.message
        : "Could not schedule this send.");
    } finally {
      setScheduleBusy(false);
    }
  }, [composerMachineBinding, scheduleRequest]);

  // A model with a context window choice (Copilot's long tier): the hint may
  // suggest the window too. Read from the model, so any provider that lists
  // tiers gets it.
  const hintContextChoice = useMemo<ContextWindowChoice | null>(() => {
    if (!modelId) return null;
    const descriptor = resolveModelDescriptorWithRuntimeCatalog(modelId, modelCatalogScopeKey) ?? getModelById(modelId);
    if (!descriptor?.supportedContextTiers?.includes("long_context")) return null;
    return {
      displayName: descriptor.displayName,
      defaultWindow: descriptor.contextWindow ?? null,
      longWindow: descriptor.longContextWindow ?? null,
    };
    // The tick: the runtime catalog for this machine loaded or changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision is the catalog's arrival
  }, [modelCatalogScopeKey, modelId, runtimeCatalogTick]);
  const modelHint = useComposerModelHint({
    draft,
    attachments,
    laneName: scheduledSendContext?.laneName ?? null,
    chatHasHistory: chatHasMessages,
    modelId,
    reasoningEffort,
    allowedModelIds: constrainModelSelection ? availableModelIds ?? null : null,
    pin: modelRuntimePin,
    ownerBinding: composerMachineBinding,
    // The hint reads Smart decisions and the project's settings, which a
    // personal chat has none of (and with no project open, nothing to ask).
    hidden: turnActive || modelSelectionLocked || !modelId || Boolean(activeHarnessPreset) || !projectChatPane,
    effortPickedByHand,
    contextChoice: hintContextChoice,
    contextTier: copilotContextTier,
    onModelChange,
    onReasoningEffortChange,
    onContextTierChange: onCopilotContextTierChange && modelId
      ? (tier) => onCopilotContextTierChange(modelId, tier)
      : null,
  });
  // Read at send time: the latest advice, without re-creating the submit callback.
  const recordModelHintSendRef = useRef(modelHint.recordSend);
  recordModelHintSendRef.current = modelHint.recordSend;

  // Held off for the pane's reason. A launch elsewhere (background, scheduled)
  // always is; Send and Enter are not for a draft the pane runs without it
  // (`sendBlockExempt`), so the button looks as Enter acts.
  const launchBlocked = Boolean(sendBlockedReason) && !turnActive;
  const sendBlocked = launchBlocked && !sendBlockExempt?.(draft.trim());
  const submitComposerDraft = useCallback(() => {
    if (pendingInput?.blocking && !pendingRedirectActive) {
      return;
    }
    // The reason already shows above the box; a blocked send says nothing more.
    if (sendBlocked) {
      onSendBlocked?.();
      return;
    }
    if (pendingImageAttachments.length > 0) {
      return;
    }
    if (parallelChatMode) {
      if (busy || parallelLaunchBusy) return;
      if (parallelModelSlots.length < 2) return;
      const hasPrompt = draft.trim().length > 0;
      const hasAttachments = attachments.length > 0 || contextAttachmentCount > 0;
      if (!hasPrompt && !hasAttachments) return;
      closeCommandMenu();
      if (attachmentSessionRef.current === null) draftSendOpensSessionRef.current = true;
      onSubmit();
      return;
    }
    // Cloud submit only fires when the chat is fresh enough to launch a new cloud run. Once any
    // turns have been exchanged the cloud target is unavailable, so this branch is gated on
    // `cloudCanLaunch` to defend against a stale `cloudModeActive=true`.
    if (
      cloudCanLaunch
      && cloudModeActive
      && onSubmitToCloud
    ) {
      if (busy || backgroundLaunchBusy || parallelLaunchBusy || composerInputLocked || pendingRedirectActive) return;
      const trimmed = draft.trim();
      const block = resolveCloudSendBlock({
        hasEligibleModels: cloudHasEligibleModels,
        modelReady: cloudModelReady,
        // The launch prompt carries typed text, issue context, and delivered
        // file attachments — visual-context items are not part of it, so a
        // visual-only draft must stay blocked rather than launch with "".
        hasContent: trimmed.length > 0 || contextAttachmentCount > 0
          || (cloudFileAttachmentsDelivered && attachments.length > 0),
      });
      if (block) {
        if (block.notify) onSubmitBlocked?.(block.reason);
        return;
      }
      const issueContextPrompt = buildChatContextAttachmentPrompt(contextAttachments);
      const cloudPrompt = [
        issueContextPrompt || null,
        trimmed || (issueContextPrompt ? "Use the attached issue context." : null),
      ].filter((part): part is string => Boolean(part)).join("\n\n");
      if (attachmentSessionRef.current === null) draftSendOpensSessionRef.current = true;
      const draftSendPending = attachmentSessionRef.current === null;
      const sendFailed = () => {
        // No chat opened: the next session shown is another chat, not this draft's.
        if (draftSendPending && attachmentSessionRef.current === null) draftSendOpensSessionRef.current = false;
      };
      void Promise.resolve(onSubmitToCloud(cloudPrompt)).then((ok) => {
        if (ok) onDraftChange("");
        else sendFailed();
      }, sendFailed);
      return;
    }
    // A linked cloud reply rides this same submit path but never touches the
    // local model — don't let local-model readiness veto it.
    const linkedCloudReply = cloudSessionLinked && cloudModeActive;
    if (busy || (!singleModelReady && !linkedCloudReply) || !activeTurnHasContent) {
      if (!busy && !singleModelReady && !linkedCloudReply) onSubmitBlocked?.(singleModelBlockedMessage ?? "Select a model first");
      return;
    }
    if (!linkedCloudReply) recordModelHintSendRef.current();
    // A send clears the draft from outside the textarea, which never re-runs
    // the trigger check: close an open `/` menu here, or it stays up over an
    // empty composer (Send clicked with the menu open, `/usage`, `/context`).
    closeCommandMenu();
    if (attachmentSessionRef.current === null) draftSendOpensSessionRef.current = true;
    onSubmit();
  }, [sendBlocked, onSendBlocked, activeTurnHasContent, closeCommandMenu, attachments.length, backgroundLaunchBusy, busy, cloudFileAttachmentsDelivered, cloudSessionLinked, composerInputLocked, contextAttachmentCount, contextAttachments, cloudCanLaunch, cloudHasEligibleModels, cloudModeActive, cloudModelReady, draft, onDraftChange, onSubmit, onSubmitBlocked, onSubmitToCloud, pendingImageAttachments.length, pendingInput, pendingRedirectActive, parallelChatMode, parallelLaunchBusy, parallelModelSlots.length, singleModelBlockedMessage, singleModelReady]);

  const submitActiveTurnDraft = useCallback(() => {
    if (effectiveActiveTurnSendMode === "queue") {
      submitComposerDraft();
      return;
    }
    if (effectiveActiveTurnSendMode === "interrupt") {
      if (onSendSteerInterrupt) onSendSteerInterrupt();
      else submitComposerDraft();
      return;
    }
    if (draftInlineSteerHandler) draftInlineSteerHandler();
    else submitComposerDraft();
  }, [draftInlineSteerHandler, effectiveActiveTurnSendMode, onSendSteerInterrupt, submitComposerDraft]);

  /**
   * The request behind `askQuestionActive`, narrowed for the card. There is
   * deliberately no second "answer the card above" banner — that banner sat on
   * a composer `composerInputLocked` had already hard-locked, so the composer
   * was dead and wearing a sign saying so. Now it is not locked at all: the
   * editor moves into the card and stays fully live.
   */
  const askQuestionRequest = askQuestionActive && pendingInput ? pendingInput : null;
  const selectedIosContext = iosElementContextItems.find((item) => item.id === selectedIosContextId) ?? null;
  const selectedAppControlContext = appControlContextItems.find((item) => item.id === selectedAppControlContextId) ?? null;
  const selectedBuiltInBrowserContext = builtInBrowserContextItems.find((item) => item.id === selectedBuiltInBrowserContextId) ?? null;
  const selectedIosCandidates = selectedIosContext
    ? iosMetadataArray(selectedIosContext.metadata.sourceCandidates ?? selectedIosContext.metadata.sourceMatches).slice(0, 3)
    : [];
  const selectedNearbyIosElements = selectedIosContext
    ? iosMetadataArray(selectedIosContext.metadata.nearbyElements).slice(0, 6)
    : [];
  const selectedAppControlCandidates = selectedAppControlContext
    ? iosMetadataArray(selectedAppControlContext.metadata.sourceCandidates).slice(0, 3)
    : [];
  const selectedAppControlNearby = selectedAppControlContext
    ? iosMetadataArray(selectedAppControlContext.metadata.nearbyElements).slice(0, 6)
    : [];
  const selectedAppControlSnippet = typeof selectedAppControlContext?.metadata.sourceSnippet === "string"
    ? selectedAppControlContext.metadata.sourceSnippet
    : null;
  useEffect(() => {
    if (!selectedIosContextId) return;
    if (iosElementContextItems.some((item) => item.id === selectedIosContextId)) return;
    setSelectedIosContextId(null);
  }, [iosElementContextItems, selectedIosContextId]);
  useEffect(() => {
    if (!selectedAppControlContextId) return;
    if (appControlContextItems.some((item) => item.id === selectedAppControlContextId)) return;
    setSelectedAppControlContextId(null);
  }, [appControlContextItems, selectedAppControlContextId]);
  useEffect(() => {
    if (!selectedBuiltInBrowserContextId) return;
    if (builtInBrowserContextItems.some((item) => item.id === selectedBuiltInBrowserContextId)) return;
    setSelectedBuiltInBrowserContextId(null);
  }, [builtInBrowserContextItems, selectedBuiltInBrowserContextId]);
  // Idle composer motion keeps the GPU busy; keep the animated beam to active
  // turns.
  // BorderBeam disabled — the traveling beam around the composer read as
  // distracting chrome.
  const composerBeamActive = false
    && isActive
    && layoutVariant !== "grid-tile"
    && !iosSimulatorOpen
    && turnActive;
  const composerBeamVariant = turnActive ? "ocean" : "colorful";
  const composerBeamDuration = turnActive ? 20 : 5;
  const composerBeamStrength = turnActive ? 0.26 : 0.44;

  const parallelReady =
    parallelChatMode
    && parallelModelSlots.length >= 2
    && (draft.trim().length > 0 || attachments.length > 0 || contextAttachmentCount > 0);
  const singleReady = !parallelChatMode && singleModelReady && activeTurnHasContent;
  const cloudModeActiveForSend = (cloudCanLaunch || cloudSessionLinked) && cloudModeActive && !parallelChatMode;
  const cloudSendBlock = cloudModeActiveForSend
    ? resolveCloudSendBlock({
      hasEligibleModels: cloudHasEligibleModels,
      modelReady: cloudModelReady,
      // Match the predicate of the path the send will actually take: a fresh
      // launch delivers text + issue context + file attachments, while a
      // linked reply rides submit, which accepts composer context and folded
      // pasted prompts, but not ordinary file-only payloads.
      hasContent: cloudCanLaunch
        ? draft.trim().length > 0 || contextAttachmentCount > 0
          || (cloudFileAttachmentsDelivered && attachments.length > 0)
        : hasComposerContextContent || hasPastedTextPromptAttachment(attachments),
    })
    : null;
  const hasPendingImageAttachments = pendingImageAttachments.length > 0;
  const failedPendingImageAttachments = pendingImageAttachments.filter((attachment) => attachment.error);
  // Off for a reason the pane can explain: the button takes the press anyway.
  const sendPressableWhileBlocked = sendBlocked && Boolean(onSendBlocked);
  const sendEnabled = !busy
    && !sendBlocked
    && !backgroundLaunchBusy
    && !parallelLaunchBusy
    && !composerInputLocked
    && !hasPendingImageAttachments
    && (parallelReady || (cloudModeActiveForSend
      ? cloudSendBlock === null
      : singleReady));
  const activeSteerEnabled = !composerInputLocked
    && !hasPendingImageAttachments
    && (cloudModeActiveForSend ? cloudSendBlock === null : activeTurnHasContent);
  const backgroundSendEnabled = Boolean(onSubmitInBackground)
    && !busy
    && !launchBlocked
    && !backgroundLaunchBusy
    && !parallelLaunchBusy
    && !composerInputLocked
    && !hasPendingImageAttachments
    && singleReady;
  const normalizedBackgroundLaunchLabel = backgroundLaunchLabel.trim() || "Background";
  const backgroundLaunchActionLabel = normalizedBackgroundLaunchLabel === "Background"
    ? "Launch in background"
    : `${normalizedBackgroundLaunchLabel} in background`;

  function sendButtonTitle(): string {
    if (composerInputLocked) return composerInputLockMessage ?? "Resolve the pending request before sending.";
    if (sendBlocked && sendBlockedReason) return sendBlockedReason;
    if (failedPendingImageAttachments.length) return "An image didn't attach. Retry or remove it first.";
    if (hasPendingImageAttachments) return "Finish attaching images";
    if (parallelChatMode) {
      if (parallelModelSlots.length < 2) return "Add at least two models";
      if (draft.trim().length === 0 && attachments.length === 0 && contextAttachmentCount === 0) return "Add a message or at least one attachment";
      return "Send to all lanes";
    }
    if (cloudModeActiveForSend) {
      if (cloudSendBlock) return cloudSendBlock.reason;
      return `Send to ${cloudTargetLabel}`;
    }
    if (!modelId && !turnActive) return singleModelBlockedMessage ?? "Select a model first";
    if (singleModelBlockedMessage) return singleModelBlockedMessage;
    if (!draft.trim().length && allowAttachmentOnlySubmit && attachments.length > 0) return "Send attached files";
    if (!draft.trim().length && contextAttachmentCount > 0) return "Send attached issue context";
    if (!draft.trim().length && hasAppControlContext) return "Send selected App Control context";
    if (!draft.trim().length && hasIosElementContext) return "Send selected iOS context";
    if (!draft.trim().length && hasBuiltInBrowserContext) return "Send selected browser context";
    return "Send";
  }

  // The box's side inset. The slot above the box takes the same one, so the two stay one width.
  const composerInsetClassName = layoutVariant === "grid-tile" ? "mx-0" : "mx-3";
  const composerFrameClassName = cn(
    "mb-3 rounded-[var(--chat-radius-shell)]",
    composerInsetClassName,
    layoutVariant === "grid-tile" ? "mb-0" : "",
  );
  const issueContextMenu = issueContextMenuOpen ? (
    <ComposerAnchorMenu
      open={issueContextMenuOpen}
      anchorRef={issueContextButtonRef}
      ariaLabel="Attach issue context"
      onClose={() => setIssueContextMenuOpen(false)}
      onCloseWithFocus={closeIssueContextMenu}
    >
        <div className="border-b border-fg/[0.04] px-3 py-2" role="presentation">
          <div className="font-sans text-[length:calc(var(--chat-font-size)*11/14)] font-semibold text-fg/80">Attach issue context</div>
        </div>
        <div className="p-1" role="presentation">
          <button
            type="button"
            role="menuitem"
            className="ade-chat-drawer-row flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/75"
            disabled={!canAttachIssueContext}
            onClick={() => {
              if (!canAttachIssueContext) return;
              closeIssueContextMenu();
              setLinearIssuePickerOpen(true);
            }}
          >
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded"
              style={{ background: LINEAR_BRAND.surfaceHover, color: LINEAR_BRAND.primaryBright }}
            >
              <LinearMark size={11} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Linear issue</span>
            </span>
          </button>
          {githubRepo ? (
            <button
              type="button"
              role="menuitem"
              className="ade-chat-drawer-row flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/75"
              disabled={!canAttachIssueContext}
              onClick={() => {
                if (!canAttachIssueContext) return;
                closeIssueContextMenu();
                setGitHubIssuePickerOpen(true);
              }}
            >
              <span
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded"
                style={{ background: GITHUB_BRAND.surfaceHover, color: GITHUB_BRAND.primaryBright }}
              >
                <GithubLogo size={13} weight="fill" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">GitHub issue</span>
              </span>
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="ade-chat-drawer-row flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/75"
            disabled={!canAttachIssueContext}
            onClick={() => {
              if (!canAttachIssueContext) return;
              closeIssueContextMenu();
              setJiraIssuePickerOpen(true);
            }}
          >
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded"
              style={{ background: JIRA_BRAND.surfaceHover, color: JIRA_BRAND.primaryBright }}
            >
              <JiraMark size={11} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Jira issue</span>
            </span>
          </button>
        </div>
      </ComposerAnchorMenu>
  ) : null;

  // The account menu. It sits above the same trigger the issue menu uses, and
  // only ever lists accounts this machine can actually launch on — never a
  // provider's own sign-ins dressed up as a choice.
  const accountMenu = showLaunchAccountMenu && onLaunchAccountChange && accountMenuOpen ? (
    <ComposerAnchorMenu
      open={accountMenuOpen}
      anchorRef={issueContextButtonRef}
      ariaLabel="Account for the next launch"
      onClose={() => setAccountMenuOpen(false)}
      onCloseWithFocus={closeAccountMenu}
      remeasureKey={`${launchAccountRows.length}:${launchAccountsError}`}
    >
        <div className="border-b border-fg/[0.04] px-3 py-2" role="presentation">
          <div className="font-sans text-[length:calc(var(--chat-font-size)*11/14)] font-semibold text-fg/80">Account</div>
        </div>
        <div className="p-1" role="presentation">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={launchAccountId == null}
            className="ade-chat-drawer-row flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/75"
            onClick={() => {
              onLaunchAccountChange(null);
              closeAccountMenu();
            }}
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Default (machine picks)</span>
            </span>
            {launchAccountId == null ? <Check className="h-3 w-3 shrink-0" size={12} weight="bold" aria-hidden /> : null}
          </button>
          {launchAccountsError ? (
            <div className="px-3 py-2 font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-muted-fg/70">
              <span className="block">Couldn't load accounts for this machine.</span>
              <button
                type="button"
                role="menuitem"
                className="mt-1 font-medium text-fg/80 underline-offset-2 hover:underline"
                onClick={() => setLaunchAccountsReloadKey((key) => key + 1)}
              >
                Retry
              </button>
            </div>
          ) : null}
          {!launchAccountsError && launchAccountChoices.map((account) => (
            <button
              key={account.id}
              type="button"
              role="menuitemradio"
              aria-checked={launchAccountId === account.id}
              className="ade-chat-drawer-row flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/75"
              onClick={() => {
                onLaunchAccountChange(account.id);
                closeAccountMenu();
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{providerAccountDisplayName(account)}</span>
              </span>
              {launchAccountId === account.id ? <Check className="h-3 w-3 shrink-0" size={12} weight="bold" aria-hidden /> : null}
            </button>
          ))}
        </div>
    </ComposerAnchorMenu>
  ) : null;

  const selectedLinearContextIssue = contextAttachments.find(
    (attachment): attachment is Extract<AgentChatContextAttachment, { type: "linear_issue" }> => (
      attachment.type === "linear_issue"
    ),
  )?.issue ?? null;
  const selectedGitHubContextIssue = contextAttachments.find(
    (attachment): attachment is Extract<AgentChatContextAttachment, { type: "github_issue" }> => (
      attachment.type === "github_issue"
    ),
  )?.issue ?? null;
  const selectedJiraContextIssue = contextAttachments.find(
    (attachment): attachment is Extract<AgentChatContextAttachment, { type: "jira_issue" }> => (
      attachment.type === "jira_issue"
    ),
  )?.issue ?? null;
  const isMcpElicitation = pendingInput?.providerMetadata?.mcpElicitation === true;
  const mcpElicitationSupportsPersistence = pendingInput?.providerMetadata?.persistenceSupported === true;
  // Claude builds its approval options per ask: an elevated ask
  // (`defaultToNo`/`suppressAlwaysAllowRule`) arrives without the
  // session-wide choice, and the card must not offer what the ask refuses.
  // The option list is the contract every client reads; other providers keep
  // their existing controls.
  const approvalOffersSessionChoice = isMcpElicitation
    ? mcpElicitationSupportsPersistence
    : pendingInput?.source !== "claude"
      || claudeApprovalOptionsOfferSession(pendingInput?.questions?.[0]?.options);
  const mcpElicitationUrl = typeof pendingInput?.providerMetadata?.url === "string"
    && isHttpAuthorizationUrl(pendingInput.providerMetadata.url)
    && canOpenInAdeBrowser(pendingInput.providerMetadata.url)
    ? pendingInput.providerMetadata.url
    : null;

  // The composer renders on every keystroke (the draft is a prop). Everything
  // below reads no draft text, or only a fact about it, so each block keeps its
  // element while its inputs hold and React skips the subtree: closed issue
  // pickers, the toolbar and its pickers and tooltips, the voice bar, the
  // command menu, the preview dialog. Handlers that change with the draft reach
  // these through stable handles that call the latest version.
  const draftHasText = draft.trim().length > 0;
  const sendButtonTitleText = sendButtonTitle();
  const openUploadPickerLatest = useLatestCallback(openUploadPicker);
  const submitComposerDraftLatest = useLatestCallback(submitComposerDraft);
  const submitActiveTurnDraftLatest = useLatestCallback(submitActiveTurnDraft);
  const handleCommandMenuSelectLatest = useLatestCallback(handleCommandMenuSelect);
  const handleProjectSecretSaved = useLatestCallback((name: string) => {
    const note = projectSecretComposerNote(name);
    onDraftChange(draft.trim().length ? `${draft.replace(/\s+$/, "")}\n\n${note}` : note);
    showToast({
      tone: "success",
      title: `${name} saved to this project`,
      message: "The value stays hidden. A note naming it is in your draft.",
    });
  });
  const commandMenuSlashCommands = useMemo(() => effectiveSlashCommands.map((c) => ({
    name: c.command.replace(/^\//, ""),
    description: c.description,
    argumentHint: c.argumentHint,
    source: c.source,
    kind: c.kind,
    origin: c.origin,
    server: c.server,
  })), [effectiveSlashCommands]);
  const issuePickerModals = useMemo(() => (
    <>
      {linearIssuePickerOpen ? (
        <React.Suspense fallback={null}>
          <LinearIssueSelectModal
            open
            ariaLabel="Attach Linear issue"
            selectedIssue={selectedLinearContextIssue}
            pinnedIssue={pinnedLinearIssue}
            pinnedIssueLabel={pinnedLinearIssue ? "Linked to this lane" : "Attached to chat"}
            actionLabel="Attach issue"
            actionBusyLabel="Attaching issue"
            actionDisabled={busy || parallelLaunchBusy}
            showBranchPreview={false}
            mode="attach"
            onOpenChange={setLinearIssuePickerOpen}
            onSelectIssue={(laneIssue) => {
              onAddContextAttachment?.(makeLinearIssueContextAttachment(
                laneIssue,
                pinnedLinearIssue?.id === laneIssue.id ? "lane_link" : "manual",
              ));
            }}
            onRemoveIssue={(issue) => {
              const attachment = contextAttachments.find(
                (entry) => entry.type === "linear_issue" && entry.issue.id === issue.id,
              );
              if (attachment) onRemoveContextAttachment?.(chatContextAttachmentKey(attachment));
            }}
            onOpenLinearSettings={onOpenLinearSettings}
          />
        </React.Suspense>
      ) : null}
      {githubIssuePickerOpen ? (
        <React.Suspense fallback={null}>
          <GitHubIssueSelectModal
            open
            ariaLabel="Attach GitHub issue"
            selectedIssue={selectedGitHubContextIssue}
            mode="attach"
            actionLabel="Attach issue"
            actionBusyLabel="Attaching issue"
            actionDisabled={busy || parallelLaunchBusy}
            onOpenChange={setGitHubIssuePickerOpen}
            onSelectIssue={(issue) => {
              onAddContextAttachment?.(makeGitHubIssueContextAttachment(issue));
            }}
            onRemoveIssue={(issue) => {
              const attachment = contextAttachments.find(
                (entry) => entry.type === "github_issue" && entry.issue.id === issue.id,
              );
              if (attachment) onRemoveContextAttachment?.(chatContextAttachmentKey(attachment));
            }}
          />
        </React.Suspense>
      ) : null}
      {jiraIssuePickerOpen ? (
        <JiraIssueSelectModal
          open
          pin={chatRuntimePin}
          selectedIssue={selectedJiraContextIssue}
          onOpenChange={setJiraIssuePickerOpen}
          onSelectIssue={(issue) => {
            onAddContextAttachment?.(makeJiraIssueContextAttachment(issue));
          }}
          onRemoveIssue={(issue) => {
            const attachment = contextAttachments.find(
              (entry) => entry.type === "jira_issue" && entry.issue.id === issue.id,
            );
            if (attachment) onRemoveContextAttachment?.(chatContextAttachmentKey(attachment));
          }}
        />
      ) : null}
    </>
  ), [busy, chatRuntimePin, contextAttachments, githubIssuePickerOpen, jiraIssuePickerOpen, linearIssuePickerOpen, onAddContextAttachment, onOpenLinearSettings, onRemoveContextAttachment, parallelLaunchBusy, pinnedLinearIssue, selectedGitHubContextIssue, selectedJiraContextIssue, selectedLinearContextIssue]);
  const codexVoiceBar = useMemo(() => <CodexVoiceBar voice={codexVoice} />, [codexVoice]);
  const parallelLaunchPanel = useMemo(() => (parallelChatMode ? (

      <div className="rounded-xl border border-[color:color-mix(in_srgb,var(--chat-accent)_22%,transparent)] bg-[color:color-mix(in_srgb,var(--chat-accent)_06%,transparent)] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-sans text-[length:calc(var(--chat-font-size)*12/14)] font-semibold text-fg/88">Parallel launch</div>
            <p className="mt-1 font-sans text-[length:calc(var(--chat-font-size)*11/14)] leading-relaxed text-muted-fg/55">
              Configure each model, then send once. Attachments go to every lane (max {PARALLEL_CHAT_MAX_ATTACHMENTS}).
            </p>
          </div>
          <SmartTooltip content={{ label: "Single model", description: "Turn off parallel launch and return this draft to one chat session." }}>
            <button
              type="button"
              disabled={parallelLaunchBusy}
              className="shrink-0 rounded-lg border border-fg/[0.1] px-2 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-medium text-muted-fg/70 transition-colors hover:bg-fg/[0.06] hover:text-fg/80 disabled:opacity-40"
              onClick={() => {
                onParallelChatModeChange?.(false);
                onParallelConfiguringIndexChange?.(null);
              }}
            >
              Single model
            </button>
          </SmartTooltip>
        </div>
        <div className="mt-3 flex flex-col gap-2">
          {parallelModelSlots.map((slotRow, idx) => {
            const desc = getModelById(slotRow.modelId);
            const configuring = parallelConfiguringIndex === idx;
            return (
              <div
                key={`parallel-slot-${idx}`}
                className={cn(
                  "flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors",
                  configuring
                    ? "border-[color:color-mix(in_srgb,var(--chat-accent)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--chat-accent)_10%,transparent)] shadow-[0_0_0_1px_color-mix(in_srgb,var(--chat-accent)_12%,transparent)]"
                    : "border-fg/[0.07] bg-fg/[0.02]",
                )}
              >
                <span className="flex h-6 min-w-[1.5rem] items-center justify-center rounded-md bg-fg/[0.06] font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-bold text-muted-fg/50">
                  {idx + 1}
                </span>
                <span className="min-w-0 max-w-[min(200px,46%)] truncate font-sans text-[length:calc(var(--chat-font-size)*12/14)] font-medium text-fg/82">
                  {(desc?.displayName ?? slotRow.modelId) || "Pick a model"}
                </span>
                <SmartTooltip content={{ label: configuring ? "Stop configuring" : "Configure model", description: "Edit the model, reasoning, permissions, and launch mode for this parallel lane." }}>
                  <button
                    type="button"
                    className={cn(
                      "rounded-md px-2 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-medium transition-colors",
                      configuring
                        ? "bg-[color:color-mix(in_srgb,var(--chat-accent)_18%,transparent)] text-fg/90"
                        : "text-muted-fg/55 hover:bg-fg/[0.06] hover:text-fg/75",
                    )}
                    disabled={parallelLaunchBusy}
                    onClick={() => onParallelConfiguringIndexChange?.(configuring ? null : idx)}
                  >
                    {configuring ? "Editing" : "Configure"}
                  </button>
                </SmartTooltip>
                {parallelModelSlots.length > 2 ? (
                  <span className="ml-auto inline-flex">
                    <SmartTooltip content={{ label: "Remove model", description: "Remove this model from the parallel launch set." }}>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-red-400/75 transition-colors hover:bg-red-500/10"
                        disabled={parallelLaunchBusy}
                        onClick={() => onParallelRemoveModel?.(idx)}
                      >
                        <Trash size={12} />
                        Remove
                      </button>
                    </SmartTooltip>
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
        <SmartTooltip content={{ label: "Add model", description: "Add another model, with its own lane, to this parallel launch." }}>
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-fg/[0.12] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] font-medium text-muted-fg/65 transition-colors hover:border-fg/[0.2] hover:bg-fg/[0.04] hover:text-fg/75 disabled:opacity-40"
            disabled={parallelLaunchBusy}
            onClick={() => onParallelAddModel?.()}
          >
            <Plus size={14} weight="bold" />
            Add model
          </button>
        </SmartTooltip>
        {parallelLaunchBusy && parallelLaunchStatus ? (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-fg/[0.06] bg-black/20 px-2.5 py-2">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--chat-accent)]" />
            <span className="font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/70">{parallelLaunchStatus}</span>
          </div>
        ) : null}
      </div>

  ) : null), [onParallelAddModel, onParallelChatModeChange, onParallelConfiguringIndexChange, onParallelRemoveModel, parallelChatMode, parallelConfiguringIndex, parallelLaunchBusy, parallelLaunchStatus, parallelModelSlots]);
  const modelControls = useMemo(() => (
    <div
      data-onboarding-anchor="composer-controls"
      data-onboarding-anchor-fit="content"
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {(() => {
        const showNativeControls =
          !parallelChatMode
          || (parallelConfiguringIndex != null && parallelModelSlots[parallelConfiguringIndex]);
        if (!showNativeControls || !nativeControlPanel) return null;
        const wrapForUniformHeight = !parallelChatMode;
        if (!wrapForUniformHeight) return nativeControlPanel;
        return (
          <div
            className={cn(
              "min-w-0 flex min-h-6 items-stretch shrink-0",
              "[&_button]:h-6 [&_button]:max-h-6 [&_button]:min-h-6 [&_button]:shrink-0 [&_button]:py-0",
              "[&_label]:flex [&_label]:h-6 [&_label]:max-h-6 [&_label]:min-h-6 [&_label]:items-center [&_label]:py-0",
              "[&_select]:h-6 [&_select]:max-h-6 [&_select]:min-h-6",
            )}
          >
            {nativeControlPanel}
          </div>
        );
      })()}
      {parallelChatMode && parallelConfiguringIndex != null && parallelSlotExecutionModeOptions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-px rounded-md border border-fg/[0.06] bg-surface-recessed p-0.5">
          {parallelSlotExecutionModeOptions.map((option) => {
            const active = parallelSlotExecutionMode === option.value;
            return (
              <SmartTooltip
                key={option.value}
                content={{
                  label: option.label,
                  description: option.helper,
                  effect: active ? "Currently selected for this parallel lane." : undefined,
                }}
              >
                <button
                  type="button"
                  className={cn(
                    "rounded-[8px] px-2.5 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-bold uppercase tracking-wider transition-colors",
                    active ? "bg-fg/[0.08] text-fg/80" : "text-muted-fg/35 hover:text-muted-fg/60",
                    parallelLaunchBusy ? "cursor-not-allowed opacity-50" : "",
                  )}
                  disabled={parallelLaunchBusy}
                  onClick={() => onParallelSlotExecutionModeChange?.(option.value)}
                  aria-pressed={active}
                >
                  {option.label}
                </button>
              </SmartTooltip>
            );
          })}
        </div>
      ) : null}
      {!hideModelControls && parallelChatMode && parallelConfiguringIndex != null && parallelModelSlots[parallelConfiguringIndex] ? (
        <>
          <ModelPicker
            value={parallelModelSlots[parallelConfiguringIndex]!.modelId}
            onChange={(next, options) =>
              onParallelSlotModelChange?.(parallelConfiguringIndex, next, options)}
            {...(availableModelIds ? { availableModelIds } : {})}
            constrainToAvailableModelIds={constrainModelSelection}
            {...(skipRuntimeCatalogFilter ? { skipRuntimeCatalogFilter: true } : {})}
            {...(cursorAvailabilityMode ? { cursorAvailabilityMode } : {})}
            {...(providerAuthStatus ? { providerAuthStatus } : {})}
            {...(providerRuntimeMissing ? { providerRuntimeMissing } : {})}
            {...(onOpenAiSettings ? { onOpenSignIn: onOpenAiSettings } : {})}
            runtimePin={modelRuntimePin}
            catalogScopeKey={modelCatalogScopeKey}
            allowCliOnlyModels={allowCliOnlyModels}
            // A parallel slot carries a model, not a preset, so a Custom
            // pick here would be silently dropped at launch.
            listsHarnessPresets={false}
            disabled={parallelLaunchBusy}
            compact
            triggerClassName={COMPOSER_MODEL_TRIGGER}
            fastMode={fastModeActive}
            fastModeSupported={fastModeSupported}
            fastModeUnavailableReason={fastModeUnavailableReason}
            fastModeAllowed={fastModeAllowed}
            {...(!fastModeAllowed && onFastModeLocked ? { onFastModeLocked } : {})}
            {...(onParallelSlotFastModeChange
              ? {
                  fastTier: parallelModelSlots[parallelConfiguringIndex]?.fastTier ?? null,
                  onFastModeChange: (next: boolean, tier?: FastTier) =>
                    onParallelSlotFastModeChange(parallelConfiguringIndex, next, tier),
                }
              : {})}
          />
          <ReasoningEffortPicker
            modelId={parallelModelSlots[parallelConfiguringIndex]!.modelId}
            reasoningEffort={parallelModelSlots[parallelConfiguringIndex]!.reasoningEffort}
            onChange={(effort) => onParallelSlotReasoningChange?.(parallelConfiguringIndex, effort)}
            disabled={parallelLaunchBusy}
            compact
            triggerClassName={COMPOSER_TOOLBAR_PICKER_TRIGGER}
            catalogScopeKey={modelCatalogScopeKey}
            catalogRevision={runtimeCatalogTick}
          />
        </>
      ) : null}
      {!hideModelControls && !parallelChatMode && fixedModelLabel ? (
        <SmartTooltip content={{ label: "Model", description: "A cloud session keeps the model it started with. Start a new session to use another." }}>
          <span className={cn("inline-flex h-6 items-center truncate rounded-md px-2 text-[11px] font-medium text-fg/75", COMPOSER_MODEL_TRIGGER)}>
            {fixedModelLabel}
          </span>
        </SmartTooltip>
      ) : null}
      {!hideModelControls && !parallelChatMode && !fixedModelLabel ? (
        <>
          <PaneTooltip
            label="Model is locked while a turn runs"
            side="top"
            disabled={!(modelSelectionLocked && turnActive)}
            className="min-w-0 shrink [&_button:disabled]:pointer-events-none"
          >
          <ModelPicker
            value={modelId}
            emptyLabel={modelEmptyLabel}
            onChange={onModelChange}
            {...(activeHarnessPreset ? { activePreset: activeHarnessPreset } : {})}
            activePresetId={activeHarnessPresetId}
            openRequestKey={modelPickerOpenRequestKey}
            onOpenRequestHandled={onModelPickerOpenRequestHandled}
            {...(availableModelIds ? { availableModelIds } : {})}
            constrainToAvailableModelIds={constrainModelSelection}
            {...(skipRuntimeCatalogFilter ? { skipRuntimeCatalogFilter: true } : {})}
            {...(cursorAvailabilityMode ? { cursorAvailabilityMode } : {})}
            {...(providerAuthStatus ? { providerAuthStatus } : {})}
            {...(providerRuntimeMissing ? { providerRuntimeMissing } : {})}
            {...(onOpenAiSettings ? { onOpenSignIn: onOpenAiSettings } : {})}
            runtimePin={modelRuntimePin}
            catalogScopeKey={modelCatalogScopeKey}
            allowCliOnlyModels={allowCliOnlyModels}
            offersAdeFreeModels={offersAdeFreeModels}
            adeFreeModelsBlockedInChat={adeFreeModelsBlockedInChat}
            openCodeAssumed={openCodeAssumed}
            listsHarnessPresets={listsHarnessPresets}
            {...(onOpenHarnessSettings ? { onOpenHarnessSettings } : {})}
            disabled={modelSelectionLocked}
            compact
            triggerClassName={COMPOSER_MODEL_TRIGGER}
            fastMode={fastModeActive}
            fastTier={fastTier}
            effectiveFastTier={effectiveFastTier}
            fastModeSupported={fastModeSupported}
            fastModeUnavailableReason={fastModeUnavailableReason}
            fastModeAllowed={fastModeAllowed}
            {...(!fastModeAllowed && onFastModeLocked ? { onFastModeLocked } : {})}
            {...(cursorCloudSessionActive ? {
              serviceTierMode: true,
              serviceTier: cursorCloudServiceTier,
              onServiceTierChange: onCursorCloudServiceTierChange,
            } : onFastModeChange ? { onFastModeChange } : {})}
            copilotContextTier={copilotContextTier}
            {...(onCopilotContextTierChange ? { onCopilotContextTierChange } : {})}
          />
          </PaneTooltip>
          <ReasoningEffortPicker
            modelId={reasoningModelId}
            reasoningTiers={reasoningTiers}
            harness={activeHarnessPreset?.harness}
            reasoningEffort={reasoningEffort}
            // An open chat shows its own level: the family's memory is another chat's pick (B14-34).
            showFamilyDefault={!sessionId}
            squeezed={modelHint.chip != null}
            onChange={handleReasoningEffortPickerChange}
            disabled={effortSelectionLocked ?? modelSelectionLocked}
            compact
            triggerClassName={COMPOSER_TOOLBAR_PICKER_TRIGGER}
            catalogScopeKey={modelCatalogScopeKey}
            catalogRevision={runtimeCatalogTick}
            ultrathink={ultrathinkControl}
            daybreak={daybreakControl}
            copilotAutoTier={copilotAutoTier}
            copilotAutoTierPending={copilotAutoTierPending}
            {...(onCopilotAutoTierChange ? { onCopilotAutoTierChange } : {})}
          />
          <ComposerModelHintChip chip={modelHint.chip} />
          {modelAccessory}
        </>
      ) : null}
      {/* A surface that hides model controls (the CTO) still shows the
          chat's fallback chain mark: it says the chat is on a backup. */}
      {hideModelControls ? modelAccessory : null}
      {/* The harness a Custom pick runs in, next to the model it applies
          to. Only a Custom pick gets one: every other model names its own
          provider already, in the trigger beside this. */}
      {activeHarnessPreset ? <ComposerHarnessChip harness={activeHarnessPreset.harness} /> : null}
      {/* Right of the thinking-level selector when controls are present:
          model, then how hard it thinks, then where it runs. It stays
          outside that conditional because host surfaces hide model
          controls without hiding a running chat. */}
      {composerMachineName ? (
        <ComposerMachineChip
          machineName={composerMachineName}
          cloud={cursorRuntime === "cloud"}
          adeCloudLane={adeCloudLane}
          action={cursorRuntime === "cloud" || adeCloudLane ? null : machineChipAction}
          laneMove={cursorRuntime === "cloud" ? null : laneMove}
        />
      ) : null}
    </div>
  ), [activeHarnessPreset, activeHarnessPresetId, adeCloudLane, allowCliOnlyModels, availableModelIds, composerMachineName, constrainModelSelection, copilotAutoTier, copilotAutoTierPending, copilotContextTier, cursorAvailabilityMode, cursorCloudServiceTier, cursorCloudSessionActive, cursorRuntime, daybreakControl, effectiveFastTier, effortSelectionLocked, fastModeActive, fastModeAllowed, fastModeSupported, fastModeUnavailableReason, fastTier, fixedModelLabel, handleReasoningEffortPickerChange, hideModelControls, laneMove, modelAccessory, listsHarnessPresets, machineChipAction, modelCatalogScopeKey, modelEmptyLabel, modelHint.chip, modelId, modelPickerOpenRequestKey, modelRuntimePin, modelSelectionLocked, nativeControlPanel, offersAdeFreeModels, adeFreeModelsBlockedInChat, openCodeAssumed, onCopilotAutoTierChange, onCopilotContextTierChange, onCursorCloudServiceTierChange, onFastModeChange, onFastModeLocked, onModelChange, onModelPickerOpenRequestHandled, onOpenAiSettings, onOpenHarnessSettings, onParallelSlotExecutionModeChange, onParallelSlotFastModeChange, onParallelSlotModelChange, onParallelSlotReasoningChange, parallelChatMode, parallelConfiguringIndex, parallelLaunchBusy, parallelModelSlots, parallelSlotExecutionMode, parallelSlotExecutionModeOptions, providerAuthStatus, providerRuntimeMissing, reasoningEffort, reasoningModelId, reasoningTiers, runtimeCatalogTick, sessionId, skipRuntimeCatalogFilter, turnActive, ultrathinkControl]);
  const contextUsageDial = useMemo(() => (!parallelChatMode && usageViewModel ? (

      <ContextUsageDial
        usage={usageViewModel}
        active={turnActive}
        compactionPulse={compactionPulse}
        modelLabel={resolveModelDescriptorWithRuntimeCatalog(modelId, modelCatalogScopeKey)?.displayName ?? undefined}
        compactControl={compactControl}
        onCompact={onCompactContext}
      />

  // runtimeCatalogTick: the label reads the runtime catalog (module state),
  // which loads after mount and bumps the tick.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ) : null), [compactControl, compactionPulse, modelCatalogScopeKey, modelId, onCompactContext, parallelChatMode, runtimeCatalogTick, turnActive, usageViewModel]);
  const hasPromptHistory = promptHistory.length > 0;
  const attachmentAndToolControls = useMemo(() => (
    <>
      <SmartTooltip
        forceEnabled
        content={{
          label: "Upload file",
          description: parallelChatMode
            ? attachBlockedReason ?? "Upload files from disk and send them to every parallel lane."
            : attachBlockedReason ?? "Upload a file from disk and attach it to this message.",
        }}
      >
        <button
          type="button"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-fg/35 transition-colors hover:bg-violet-500/[0.06] hover:text-violet-300/60"
          disabled={!canAttach}
          onClick={openUploadPickerLatest}
          aria-label="Upload file from disk"
        >
          <Paperclip className="h-3 w-3" size={14} weight="bold" />
        </button>
      </SmartTooltip>
      {/* Secondary toggles, folded behind one glyph. Each entry is still
          gated by exactly the condition that used to gate its button, so
          a control that would not have rendered does not become a row. */}
      <ComposerOverflowMenu
        triggerRef={issueContextButtonRef}
        submenuOpen={issueContextMenuOpen || accountMenuOpen}
        onCloseSubmenus={() => {
          closeIssueContextMenu();
          closeAccountMenu();
        }}
        items={[
          ...(hasPromptHistory && !composerInputLocked ? [{
            id: "prompt-history",
            label: "Search prompt history",
            icon: <Clock size={14} />,
            restoreFocus: false,
            onSelect: () => setPromptSearchOpen(true),
          }] : []),
          ...(showLaunchAccountMenu
            ? [{
                id: "launch-account",
                label: launchAccountsError
                  ? "Account: Couldn't load"
                  : selectedLaunchAccount
                    ? `Account: ${providerAccountDisplayName(selectedLaunchAccount)}`
                    : "Account: Default",
                icon: <UserCircle size={14} weight={launchAccountId ? "fill" : "regular"} />,
                active: Boolean(launchAccountId),
                opensMenu: true,
                expanded: accountMenuOpen,
                onSelect: () => {
                  if (!onLaunchAccountChange) return;
                  setAttachmentPickerOpen(false);
                  setIssueContextMenuOpen(false);
                  setAccountMenuOpen((open) => !open);
                },
              }]
            : []),
          {
            id: "issue-context",
            label: "Issue context",
            icon: <Bug size={14} weight={contextAttachmentCount ? "fill" : "regular"} />,
            // Reads as "on" while issues are attached, so the collapsed
            // trigger's dot reports them without needing its own badge.
            active: contextAttachmentCount > 0,
            disabled: !canAttachIssueContext,
            opensMenu: true,
            expanded: issueContextMenuOpen,
            badge: contextAttachmentCount || undefined,
            onSelect: () => {
              if (!canAttachIssueContext) return;
              setAttachmentPickerOpen(false);
              setAccountMenuOpen(false);
              setIssueContextMenuOpen((open) => !open);
            },
          },
          {
            // The person adds a project secret themselves. The value goes
            // to the project's encrypted secrets; only the name lands in
            // the draft, so the agent learns it exists and nothing more.
            id: "add-secret",
            label: "Add secret…",
            icon: <LockKey size={14} weight="regular" />,
            disabled: composerInputLocked,
            onSelect: () => setAddSecretOpen(true),
          },
          ...(cursorCloudPanelAvailable && onToggleCursorCloudPanel
            ? [{
                id: "cursor-cloud-panel",
                label: "Cursor Cloud agents…",
                icon: <CloudArrowUp size={14} weight="regular" />,
                onSelect: onToggleCursorCloudPanel,
              }]
            : []),
          ...(devinCloudPanelAvailable && onToggleDevinCloudPanel
            ? [{
                id: "devin-cloud-panel",
                label: "Devin Cloud sessions…",
                icon: <DevinLogo size={14} />,
                onSelect: onToggleDevinCloudPanel,
              }]
            : []),
          ...(devinCloudHandoffAvailable && onHandoffToDevinCloud
            ? [{
                id: "devin-cloud-handoff",
                label: "Hand off to Devin Cloud",
                icon: <CloudArrowUp size={14} weight="regular" />,
                onSelect: onHandoffToDevinCloud,
              }]
            : []),
          ...(showParallelChatToggle && !parallelChatMode
            ? [{
                id: "parallel",
                label: "Parallel models",
                icon: <SquareSplitHorizontal size={14} weight="regular" />,
                disabled: turnActive || busy,
                onSelect: () => onParallelChatModeChange?.(true),
              }]
            : []),
          ...(showIosSimulatorToggle && onToggleIosSimulator
            ? [{
                id: "ios-simulator",
                label: iosSimulatorOpen ? "Close iOS simulator" : "Open iOS simulator",
                icon: <DeviceMobile size={14} weight={iosSimulatorOpen ? "fill" : "regular"} />,
                active: iosSimulatorOpen,
                onSelect: onToggleIosSimulator,
              }]
            : []),
          ...(showAppControlToggle && onToggleAppControl
            ? [{
                id: "app-control",
                label: appControlOpen ? "Close App Control" : "Open App Control",
                icon: <Desktop size={14} weight={appControlOpen ? "fill" : "regular"} />,
                active: appControlOpen,
                onSelect: onToggleAppControl,
              }]
            : []),
        ]}
      />

      <AddProjectSecretDialog
        open={addSecretOpen}
        onOpenChange={setAddSecretOpen}
        onSaved={handleProjectSecretSaved}
        pin={chatRuntimePin}
      />

      {/* Codex voice: talk with this chat. */}
      {codexVoiceOffered ? <CodexVoiceButton voice={codexVoice} /> : null}

      {/* Voice dictation — paired just left of the send control. */}
      {voiceInputEnabled && !composerInputLocked && !parallelChatMode ? (
        voiceModelInstalled === false ? (
          <SmartTooltip
            forceEnabled
            content={{
              label: "Voice model not installed",
              description: "Tap to download the on-device voice model in Settings → Chat.",
            }}
          >
            <button
              type="button"
              onClick={() => {
                // HashRouter deep-link to the voice-input card under General.
                window.location.hash = `#${settingsRouteFor("agents.dictation")}`;
              }}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-fg/30 transition-all hover:bg-[color:color-mix(in_srgb,var(--chat-accent)_10%,transparent)] hover:text-[var(--chat-accent)]"
              aria-label="Set up voice input"
            >
              <MicrophoneSlash size={14} weight="regular" />
            </button>
          </SmartTooltip>
        ) : voiceModelInstalled ? (
          <VoiceDictationButton
            onOptimisticStart={() => {
              // This composer is the one being dictated into: claim the
              // target and shimmer immediately, before getUserMedia.
              registerAsDictationTarget();
              triggerVoiceShimmer();
            }}
            onError={(message) => setVoiceError(message)}
          />
        ) : null
      ) : null}
    </>
  ), [accountMenuOpen, addSecretOpen, appControlOpen, attachBlockedReason, busy, canAttach, canAttachIssueContext, closeAccountMenu, closeIssueContextMenu, codexVoice, codexVoiceOffered, composerInputLocked, contextAttachmentCount, cursorCloudPanelAvailable, devinCloudHandoffAvailable, devinCloudPanelAvailable, handleProjectSecretSaved, hasPromptHistory, iosSimulatorOpen, issueContextMenuOpen, launchAccountId, launchAccountsError, onHandoffToDevinCloud, onLaunchAccountChange, onParallelChatModeChange, onToggleAppControl, onToggleCursorCloudPanel, onToggleDevinCloudPanel, onToggleIosSimulator, openUploadPickerLatest, parallelChatMode, registerAsDictationTarget, chatRuntimePin, selectedLaunchAccount, showAppControlToggle, showIosSimulatorToggle, showLaunchAccountMenu, showParallelChatToggle, triggerVoiceShimmer, turnActive, voiceInputEnabled, voiceModelInstalled]);
  const sendControls = useMemo(() => (turnActive ? (

        <>
          {draftHasText && onClearDraft ? (
            <SmartTooltip forceEnabled content={{ label: "Clear draft", description: "Clear the unsent text without interrupting the active turn." }}>
              <button
                type="button"
                className="inline-flex h-6 items-center justify-center rounded-md border border-fg/[0.06] px-1.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/45 transition-all hover:bg-fg/[0.04] hover:text-fg/72"
                onClick={onClearDraft}
              >
                Clear
              </button>
            </SmartTooltip>
          ) : null}
          {!composerInputLocked ? withThreadComments(
            activeTurnSendMenuEnabled ? (
              // Claude Code parity: the caret selects delivery behavior;
              // the primary button and Enter execute that selection.
              <ActiveTurnSendButton
                enabled={activeSteerEnabled}
                mode={effectiveActiveTurnSendMode}
                capability={activeTurnSendCapability}
                allowInline={Boolean(draftInlineSteerHandler)}
                allowInterrupt={Boolean(onSendSteerInterrupt)}
                inlineBlockedReason={onSendSteerNow ? draftInlineBlockedReason : null}
                onModeChange={setActiveTurnSendMode}
                onSend={submitActiveTurnDraftLatest}
              />
            ) : (
              // Providers without inline-steer dispatch keep the single
              // queue affordance; it still explains itself on hover.
              <SmartTooltip forceEnabled content={{ label: "Send steer message", description: "Queue this message and send it to the running chat after the current turn finishes." }}>
                <button
                  data-send-part=""
                  data-send-control=""
                  type="button"
                  disabled={!activeSteerEnabled}
                  className={cn(
                    "inline-flex h-7 w-7 items-center justify-center rounded-full transition-all",
                    activeSteerEnabled
                      ? "bg-white/90 text-zinc-900 hover:bg-white"
                      : "cursor-not-allowed bg-fg/[0.06] text-muted-fg/20",
                  )}
                  onClick={submitComposerDraftLatest}
                  aria-label="Send steer message"
                >
                  <ArrowUp size={14} weight="bold" />
                </button>
              </SmartTooltip>
            ),
          ) : null}
          <ActiveTurnStopButton
            mode={effectiveStopMode}
            allowQueueChoice={providerSupportsStopModeChoice(sessionProvider)}
            backgroundJobCount={backgroundJobCount}
            childChatCount={childChatCount}
            provider={sessionProvider}
            onModeChange={updateActiveTurnStopMode}
            onStop={() => onInterrupt(effectiveStopMode)}
          />
        </>
      ) : (
        (() => {
          // The Send button wears its cloud variant whenever cloud mode is live for this
          // send — a fresh chat with cloud mode on. It stays the cloud variant even when the
          // draft's model is not cloud-capable: the button goes disabled and its tooltip says
          // why, because a local Send affordance here would mean sending to the wrong runtime.
          // Once turns exist the launch path is closed and the standard local Send returns.
          const cloudMode = cloudModeActiveForSend;
          const label = parallelChatMode
            ? "Send to lanes"
            : cloudMode
              ? `Send to ${cloudTargetLabel}`
              : "Send";
          const description = parallelChatMode
            ? "Create a lane for each model from this lane's branch and send this prompt with its attachments to each one."
            : cloudMode
              ? `Launch a ${cloudTargetLabel} session with this prompt and the panel's settings.`
              : "Send this prompt to the selected model.";
          const backgroundAvailable = Boolean(onSubmitInBackground) && !parallelChatMode && !cloudMode;
          const sendIcon = cloudMode
            ? <CloudArrowUp size={14} weight="bold" />
            : <ArrowUp size={14} weight="bold" />;

          // Without a background option this is a plain circular Send.
          if (!backgroundAvailable) {
            return withThreadComments(
              <SmartTooltip
                forceEnabled
                // A block reason is plain text in the body, not the effect
                // line: that line is the success tone, and this is no success.
                content={sendBlocked && sendBlockedReason
                  ? { label, description: sendBlockedReason }
                  : { label, description, effect: sendButtonTitleText }}
              >
                <button
                  data-send-part=""
                  data-send-control=""
                  type="button"
                  className={cn(
                    "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-all",
                    sendEnabled
                      ? "bg-white/90 text-zinc-900 hover:bg-white"
                      : "bg-fg/[0.06] text-muted-fg/20",
                  )}
                  disabled={!sendEnabled && !sendPressableWhileBlocked}
                  aria-disabled={sendEnabled ? undefined : true}
                  onClick={submitComposerDraftLatest}
                  aria-label={sendBlocked && sendBlockedReason ? `${label}. ${sendBlockedReason}` : label}
                >
                  {sendIcon}
                </button>
              </SmartTooltip>,
            );
          }

          return withThreadComments(
            <ComposerIdleSendButton
              label={label}
              description={sendBlocked && sendBlockedReason ? sendBlockedReason : description}
              effect={sendBlocked && sendBlockedReason ? undefined : sendButtonTitleText}
              icon={sendIcon}
              sendEnabled={sendEnabled}
              sendPressableWhenOff={sendPressableWhileBlocked}
              sendAriaLabel={sendBlocked && sendBlockedReason ? `${label}. ${sendBlockedReason}` : label}
              backgroundLabel={backgroundLaunchActionLabel}
              backgroundEnabled={backgroundSendEnabled}
              backgroundBusy={backgroundLaunchBusy}
              onSend={submitComposerDraftLatest}
              onSendInBackground={onSubmitInBackground!}
              onSchedule={scheduledSendContext ? openComposerSchedule : undefined}
              scheduleEnabled={sendEnabled && !launchBlocked}
              launchBlockedReason={launchBlocked ? sendBlockedReason : null}
            />,
          );
        })()

  )), [sendBlocked, launchBlocked, sendBlockedReason, sendPressableWhileBlocked, activeSteerEnabled, activeTurnSendCapability, activeTurnSendMenuEnabled, backgroundJobCount, backgroundLaunchActionLabel, backgroundLaunchBusy, backgroundSendEnabled, childChatCount, cloudModeActiveForSend, cloudTargetLabel, composerInputLocked, draftHasText, draftInlineBlockedReason, draftInlineSteerHandler, effectiveActiveTurnSendMode, effectiveStopMode, onClearDraft, onInterrupt, onSendSteerInterrupt, onSendSteerNow, onSubmitInBackground, openComposerSchedule, parallelChatMode, scheduledSendContext, sendButtonTitleText, sendEnabled, sessionProvider, submitActiveTurnDraftLatest, submitComposerDraftLatest, turnActive, updateActiveTurnStopMode, withThreadComments]);
  const commandMenu = useMemo(() => (
    <ChatCommandMenu
      ref={commandMenuRef}
      trigger={commandMenuTrigger}
      slashCommands={commandMenuSlashCommands}
      onFileSearch={onSearchAttachments}
      onMentionSearch={onSearchMentions}
      onPrSearch={onSearchPullRequests}
      modelOptions={modelMentionOptions}
      modelsLoading={modelMentionsLoading}
      recentModelIds={modelRecents}
      anchor={commandMenuAnchor}
      onSelect={handleCommandMenuSelectLatest}
      onClose={closeCommandMenu}
      onNoMatches={dismissCommandMenuNoMatch}
    />
  ), [closeCommandMenu, commandMenuAnchor, commandMenuSlashCommands, commandMenuTrigger, dismissCommandMenuNoMatch, handleCommandMenuSelectLatest, modelMentionOptions, modelMentionsLoading, modelRecents, onSearchAttachments, onSearchMentions, onSearchPullRequests]);
  // The chip's preview follows its attachment by id: a saved annotation gives
  // it a new path, and the open preview shows the new picture.
  const attachmentPreviewTarget = useMemo(() => {
    if (!attachmentChipPreview) return null;
    const index = attachmentChipPreview.id ? chipIds.indexOf(attachmentChipPreview.id) : -1;
    const attachment = index >= 0 ? attachments[index] : null;
    if (!attachment || attachment.path === attachmentChipPreview.path) return attachmentChipPreview;
    return {
      ...attachmentChipPreview,
      path: attachment.path,
      fallbackImageDataUrl: imagePreviewUrls[attachment.path] ?? null,
    };
  }, [attachmentChipPreview, attachments, chipIds, imagePreviewUrls]);
  const attachmentPreviewAnnotation = useMemo((): ChatAttachmentAnnotateCallbacks | null => {
    if (!attachmentPreviewTarget || !annotationHandlers) return null;
    const attachment = attachments.find((entry) => entry.path === attachmentPreviewTarget.path);
    if (!attachment || attachment.type !== "image") return null;
    return annotationCallbacksFor(annotationHandlers, { id: attachmentPreviewTarget.id, path: attachmentPreviewTarget.path });
  }, [annotationHandlers, attachmentPreviewTarget, attachments]);
  const attachmentPreviewDialog = useMemo(() => (
    <ChatAttachmentPreviewDialog
      target={attachmentPreviewTarget}
      pin={(attachmentPreviewTarget && attachmentMachine(attachmentPreviewTarget.path)) ?? composerMachineBinding}
      annotation={attachmentPreviewAnnotation}
      onClose={() => setAttachmentChipPreview(null)}
    />
  ), [attachmentPreviewAnnotation, attachmentPreviewTarget, composerMachineBinding]);

  return (
    <>
      {issueContextMenu}
      {accountMenu}
      {issuePickerModals}
      {showLaunchClipboardNotice && layoutVariant !== "grid-tile" ? (
        <div className="mx-auto mb-1.5 w-full max-w-[var(--chat-column,52rem)] px-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/45">
          Prompt copies to clipboard on send.{" "}
          <button
            type="button"
            className="text-fg/70 underline decoration-fg/20 underline-offset-2 transition-colors hover:text-fg"
            onClick={onOpenLaunchPromptClipboardSettings}
          >
            Setting
          </button>
        </div>
      ) : null}
      {voiceError ? (
        <div
          role="status"
          className="mx-auto mb-1.5 flex w-full max-w-[var(--chat-column,52rem)] items-center justify-between gap-2 px-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-amber-300/80"
        >
          <span>{voiceError}</span>
          <button
            type="button"
            className="text-amber-200/60 underline decoration-amber-200/20 underline-offset-2 transition-colors hover:text-amber-100"
            onClick={() => setVoiceError(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {/* Always mounted, so a screen reader hears Send turn off for a
          sign-in even when the status lands after the box. It says what the
          Send button does: a command that runs anyway (`sendBlockExempt`)
          clears it. */}
      <div role="status" className="sr-only">
        {sendBlocked && sendBlockedReason ? `Send is off. ${sendBlockedReason}` : null}
      </div>
      {aboveComposerSlot ? (
        // Same frame as the box below: its side inset outside, its column width inside.
        <div className={cn("min-w-0", composerInsetClassName)}>
          <div
            data-composer-above-slot="true"
            // A slot whose parts all render nothing (an ADE Cloud lane with no change running) takes no room.
            // Its parts stack (a sign-in card above a cloud lane's card).
            className={cn("mb-1.5 flex min-w-0 flex-col gap-1.5 empty:hidden", layoutVariant === "grid-tile" ? "w-full" : "mx-auto w-full max-w-[var(--chat-column,52rem)]")}
          >
            {aboveComposerSlot}
          </div>
        </div>
      ) : null}
      <BorderBeam
        size="md"
        colorVariant={composerBeamVariant}
        duration={composerBeamDuration}
        strength={composerBeamStrength}
        active={composerBeamActive}
        borderRadius={18}
        className={composerFrameClassName}
        style={{ overflow: "visible" }}
      >
      <ChatComposerShell
      mode={surfaceMode}
      glowColor={composerGlowColor}
      effortFrame={composerEffortFrame}
      voiceBar={codexVoiceBar}
      className={cn(
        layoutVariant === "grid-tile"
          ? "border-0 bg-transparent shadow-none"
          : "mx-auto w-full max-w-[var(--chat-column,52rem)]",
      )}
      pendingBanner={pendingInput && (!askQuestionRequest || (pendingInputQueue?.length ?? 0) > 1) ? (
        <>
        {pendingInputQueue && onSelectPendingInput ? (
          <PendingInputStack
            entries={pendingInputQueue}
            activeItemId={pendingInput.itemId ?? pendingInput.requestId}
            onSelect={onSelectPendingInput}
          />
        ) : null}
        {askQuestionRequest ? null : pendingInput.kind === "plan_approval" ? (
          <ChatProposedPlanCard
            key={pendingInput.itemId ?? pendingInput.requestId}
            source={pendingInput.source}
            description={pendingInput.description ?? null}
            question={pendingInput.questions[0]?.question ?? null}
            disabled={approvalResponding ?? false}
            onApprove={() => onApproval("accept")}
            onReject={() => onApproval("decline")}
            onImplementInNewChat={onImplementPlanInNewChat}
            planHandoffResponding={planHandoffResponding}
            planHandoffError={pendingInputError}
          />
        ) : (
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--chat-radius-pill)] border border-[color:color-mix(in_srgb,var(--chat-accent)_22%,transparent)] bg-black/20">
                <ProviderLogo family={pendingInput.source} size={12} />
              </span>
              <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-bold uppercase tracking-widest text-[color:color-mix(in_srgb,var(--chat-accent)_82%,white_18%)]">
                {pendingInputHeaderLabel(pendingInput.source, pendingInput.kind)}
              </span>
              {pendingInput.subagent ? (
                <span className="min-w-0 truncate font-sans text-[length:calc(var(--chat-font-size)*11/14)] font-semibold text-fg/75" data-testid="pending-input-subagent">
                  {pendingInput.subagent.name} asks
                </span>
              ) : null}
            </div>
            {pendingInput.kind === "approval" || pendingInput.kind === "permissions" ? (
              <>
                <PendingInputProse request={pendingInput} />
                {/* The card's prose can be a policy's reason ("This command
                    requires approval"), which names no command. You cannot
                    approve what you cannot read, so the argument itself is
                    shown verbatim — scrollable, never truncated. */}
                <PendingApprovalDetail
                  request={pendingInput}
                  description={pendingInput.description ?? pendingInput.questions[0]?.question ?? null}
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  {isMcpElicitation && mcpElicitationUrl ? (
                    <button type="button" disabled={approvalResponding} className="rounded-[var(--chat-radius-pill)] border border-sky-300/25 bg-sky-400/[0.08] px-3 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-sky-100/80 transition-colors hover:bg-sky-400/[0.14] disabled:pointer-events-none disabled:opacity-40" onClick={() => openUrlInAdeBrowser(mcpElicitationUrl)}>Open authorization</button>
                  ) : null}
                  <button type="button" disabled={approvalResponding} className="rounded-[var(--chat-radius-pill)] border border-accent/30 bg-accent/12 px-3 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/80 transition-colors hover:bg-accent/20 disabled:opacity-40 disabled:pointer-events-none" onClick={() => onApproval("accept")}>{approvalResponding ? "Processing…" : isMcpElicitation ? "Allow once" : "Accept"}</button>
                  {approvalOffersSessionChoice ? (
                    <button type="button" disabled={approvalResponding} className="rounded-[var(--chat-radius-pill)] border border-border/20 px-3 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/50 transition-colors hover:bg-border/10 disabled:opacity-40 disabled:pointer-events-none" onClick={() => onApproval("accept_for_session")}>{isMcpElicitation ? "Always allow" : "Accept all"}</button>
                  ) : null}
                  {/* Copilot's whole-site URL approval ("Allow *.example.com for this session"). */}
                  {(() => {
                    const question = pendingInput.questions[0];
                    const siteOption = question?.options?.find((option) => option.value === "approve-parent-domain");
                    return question && siteOption ? (
                      <button type="button" disabled={approvalResponding} className="rounded-[var(--chat-radius-pill)] border border-border/20 px-3 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/50 transition-colors hover:bg-border/10 disabled:opacity-40 disabled:pointer-events-none" onClick={() => onApproval("accept_for_session", null, { [question.id]: [siteOption.value] })}>{siteOption.label}</button>
                    ) : null;
                  })()}
                  <button type="button" disabled={approvalResponding} className="rounded-[var(--chat-radius-pill)] border border-border/20 px-3 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/40 transition-colors hover:bg-border/10 disabled:opacity-40 disabled:pointer-events-none" onClick={() => onApproval("decline")}>{isMcpElicitation ? "Deny" : "Decline"}</button>
                </div>
                {pendingInput.subagent && approvalOffersSessionChoice ? (
                  <div className="mt-1.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/45">
                    {isMcpElicitation ? "Always allow" : "Accept all"} covers this whole chat: the main agent and all its subagents.
                  </div>
                ) : null}
              </>
            ) : (
              /* Escape hatch for a gate that renders no controls of its own —
                 in practice a question kind whose questions all failed to parse
                 (`readPendingInputQuestion` drops empty text, so a whitespace
                 -only askUser lands here). `composerInputLocked` is already
                 true, so without a Decline this is a dead composer with no way
                 out: exactly the failure this redesign exists to remove. The
                 "answer in the card above" copy is what we wanted gone, not the
                 button. */
              <>
                <PendingInputProse request={pendingInput} />
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={approvalResponding}
                    data-testid="pending-input-fallback-decline"
                    className="rounded-[var(--chat-radius-pill)] border border-border/20 px-3 py-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/40 transition-colors hover:bg-border/10 disabled:opacity-40 disabled:pointer-events-none"
                    onClick={() => onApproval("decline")}
                  >
                    Decline
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        </>
      ) : undefined}
      trays={
        promptSearchOpen || attachments.length || pendingImageAttachments.length || contextAttachmentCount || attachError || attachNotice || selectedIosContext || selectedAppControlContext || selectedBuiltInBrowserContext ? (
          <div className="space-y-2 px-1 py-2">
            {promptSearchOpen ? (
              <PromptHistorySearch entries={promptHistory} onPick={pickPromptFromSearch} onClose={closePromptSearch} />
            ) : null}
            {selectedBuiltInBrowserContext ? (
              <div className="relative mx-3 grid grid-cols-[72px_minmax(0,1fr)] gap-2 rounded-md border border-teal-300/12 bg-black/20 p-2 pr-6">
                <button
                  type="button"
                  aria-label="Dismiss preview"
                  className="absolute right-1.5 top-1.5 rounded p-0.5 text-teal-100/40 transition-colors hover:text-teal-50/85"
                  onClick={() => setSelectedBuiltInBrowserContextId(null)}
                >
                  <X size={10} weight="bold" />
                </button>
                {selectedBuiltInBrowserContext.screenshotDataUrl ? (
                  <img
                    src={selectedBuiltInBrowserContext.screenshotDataUrl}
                    alt=""
                    className="h-16 w-16 rounded border border-fg/[0.06] object-cover"
                  />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded border border-fg/[0.06] bg-fg/[0.03] text-teal-100/35">
                    <Globe size={20} weight="regular" />
                  </div>
                )}
                <div className="min-w-0 space-y-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/70">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded border border-teal-300/22 bg-teal-500/8 px-1 py-px font-sans text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-teal-100/75">
                      Browser
                    </span>
                    <span className="truncate text-teal-50/85">{builtInBrowserContextDisplayLabel(selectedBuiltInBrowserContext)}</span>
                    {builtInBrowserContextRoleHint(selectedBuiltInBrowserContext) ? (
                      <span className="shrink-0 rounded bg-fg/[0.04] px-1 py-px font-mono text-[length:calc(var(--chat-font-size)*8.5/14)] text-muted-fg/55">
                        {builtInBrowserContextRoleHint(selectedBuiltInBrowserContext)}
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate">{builtInBrowserContextSourceDescription(selectedBuiltInBrowserContext)}</div>
                  {selectedBuiltInBrowserContext.url ? (
                    <div className="truncate text-teal-100/45">{selectedBuiltInBrowserContext.url}</div>
                  ) : null}
                  {typeof selectedBuiltInBrowserContext.metadata.selector === "string" ? (
                    <div className="truncate font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-teal-50/55">
                      {selectedBuiltInBrowserContext.metadata.selector}
                    </div>
                  ) : null}
                  {builtInBrowserContextFrameHint(selectedBuiltInBrowserContext) ? (
                    <div className="text-muted-fg/45">{builtInBrowserContextFrameHint(selectedBuiltInBrowserContext)}</div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {selectedAppControlContext ? (
              <div className="relative mx-3 grid grid-cols-[72px_minmax(0,1fr)] gap-2 rounded-md border border-sky-300/12 bg-black/20 p-2 pr-6">
                <button
                  type="button"
                  aria-label="Dismiss preview"
                  className="absolute right-1.5 top-1.5 rounded p-0.5 text-sky-100/40 transition-colors hover:text-sky-50/85"
                  onClick={() => setSelectedAppControlContextId(null)}
                >
                  <X size={10} weight="bold" />
                </button>
                {selectedAppControlContext.screenshotDataUrl ? (
                  <img
                    src={selectedAppControlContext.screenshotDataUrl}
                    alt=""
                    className="h-16 w-16 rounded border border-fg/[0.06] object-cover"
                  />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded border border-fg/[0.06] bg-fg/[0.03] text-sky-100/35">
                    <Desktop size={20} weight="regular" />
                  </div>
                )}
                <div className="min-w-0 space-y-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/70">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded border border-sky-300/22 bg-sky-500/8 px-1 py-px font-sans text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-sky-100/75">
                      App Control
                    </span>
                    <span className="truncate text-sky-50/85">{appControlContextDisplayLabel(selectedAppControlContext)}</span>
                    {appControlContextRoleHint(selectedAppControlContext) ? (
                      <span className="shrink-0 rounded bg-fg/[0.04] px-1 py-px font-mono text-[length:calc(var(--chat-font-size)*8.5/14)] text-muted-fg/55">
                        {appControlContextRoleHint(selectedAppControlContext)}
                      </span>
                    ) : null}
                  </div>
                  {selectedAppControlContext.sourceFile ? (
                    <div className="truncate text-sky-100/65">
                      {selectedAppControlContext.sourceFile}
                      {selectedAppControlContext.sourceLine ? `:${selectedAppControlContext.sourceLine}` : ""}
                    </div>
                  ) : (
                    <div className="truncate">{appControlContextSourceDescription(selectedAppControlContext)}</div>
                  )}
                  {typeof selectedAppControlContext.metadata.url === "string" ? (
                    <div className="truncate text-sky-100/45">{selectedAppControlContext.metadata.url}</div>
                  ) : null}
                  {appControlContextFrameHint(selectedAppControlContext) ? (
                    <div className="text-muted-fg/45">{appControlContextFrameHint(selectedAppControlContext)}</div>
                  ) : null}
                  {selectedAppControlSnippet && selectedAppControlSnippet.trim().length ? (
                    <pre className="mt-1 max-h-24 overflow-auto rounded border border-fg/[0.05] bg-black/20 p-1.5 font-mono text-[length:calc(var(--chat-font-size)*9/14)] leading-4 text-sky-50/70">
                      {selectedAppControlSnippet}
                    </pre>
                  ) : selectedAppControlCandidates.length ? (
                    <div className="space-y-1">
                      <div className="text-sky-100/45">Best source candidates</div>
                      {selectedAppControlCandidates.map((candidate, index) => (
                        <div key={`${candidate.sourceFile}:${candidate.sourceLine}:${index}`} className="rounded border border-fg/[0.05] bg-fg/[0.025] px-1.5 py-1">
                          <div className="truncate text-sky-50/70">
                            {String(candidate.sourceFile ?? "unknown")}{candidate.sourceLine ? `:${String(candidate.sourceLine)}` : ""}
                          </div>
                          {candidate.reason ? <div className="truncate text-muted-fg/50">{String(candidate.reason)}</div> : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-amber-100/55">No source match for this element. Add a data-testid or an aria-label that matches a string in source.</div>
                  )}
                  {selectedAppControlNearby.length ? (
                    <div className="space-y-1">
                      <div className="text-sky-100/45">Nearby screen context</div>
                      <div className="flex flex-wrap gap-1">
                        {selectedAppControlNearby.map((element, index) => (
                          <span key={`${String(element.id ?? index)}:${index}`} className="max-w-[160px] truncate rounded border border-fg/[0.05] bg-fg/[0.025] px-1.5 py-0.5 text-muted-fg/55">
                            {String(element.label ?? element.role ?? element.tagName ?? "element")}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {selectedIosContext ? (
              <div className="relative mx-3 grid grid-cols-[72px_minmax(0,1fr)] gap-2 rounded-md border border-cyan-300/12 bg-black/20 p-2">
                <button
                  type="button"
                  aria-label="Dismiss preview"
                  className="absolute right-1.5 top-1.5 rounded p-0.5 text-cyan-100/40 transition-colors hover:text-cyan-50/85"
                  onClick={() => setSelectedIosContextId(null)}
                >
                  <X size={10} weight="bold" />
                </button>
                {selectedIosContext.screenshotDataUrl ? (
                  <img
                    src={selectedIosContext.screenshotDataUrl}
                    alt=""
                    className="h-16 w-16 rounded border border-fg/[0.06] object-cover"
                  />
                ) : (
                  <div className="h-16 w-16 rounded border border-fg/[0.06] bg-fg/[0.03]" />
                )}
                <div className="min-w-0 space-y-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/70">
                  <div className="truncate text-cyan-50/85">{iosContextDisplayLabel(selectedIosContext)}</div>
                  {selectedIosContext.sourceFile ? (
                    <div className="truncate">{selectedIosContext.sourceFile}{selectedIosContext.sourceLine ? `:${selectedIosContext.sourceLine}` : ""}</div>
                  ) : (
                    <div>{iosContextSourceDescription(selectedIosContext)}</div>
                  )}
                  {typeof selectedIosContext.metadata.sourceResolution === "string" ? (
                    <div className="text-cyan-100/45">
                      {iosSourceResolutionLabel(selectedIosContext.metadata.sourceResolution)}
                    </div>
                  ) : null}
                  {iosFrameLabel(selectedIosContext) ? <div>{iosFrameLabel(selectedIosContext)}</div> : null}
                  {typeof selectedIosContext.metadata.sourceSnippet === "string" && selectedIosContext.metadata.sourceSnippet.trim().length ? (
                    <pre className="mt-1 max-h-24 overflow-auto rounded border border-fg/[0.05] bg-black/20 p-1.5 font-mono text-[length:calc(var(--chat-font-size)*9/14)] leading-4 text-cyan-50/70">
                      {selectedIosContext.metadata.sourceSnippet}
                    </pre>
                  ) : selectedIosCandidates.length ? (
                    <div className="space-y-1">
                      <div className="text-cyan-100/45">Best source candidates</div>
                      {selectedIosCandidates.map((candidate, index) => (
                        <div key={`${candidate.sourceFile}:${candidate.sourceLine}:${index}`} className="rounded border border-fg/[0.05] bg-fg/[0.025] px-1.5 py-1">
                          <div className="truncate text-cyan-50/70">
                            {String(candidate.sourceFile ?? "unknown")}{candidate.sourceLine ? `:${String(candidate.sourceLine)}` : ""}
                          </div>
                          {candidate.reason ? <div className="truncate text-muted-fg/50">{String(candidate.reason)}</div> : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-amber-100/55">No Swift source match for this accessibility element.</div>
                  )}
                  {selectedNearbyIosElements.length ? (
                    <div className="space-y-1">
                      <div className="text-cyan-100/45">Nearby screen context</div>
                      <div className="flex flex-wrap gap-1">
                        {selectedNearbyIosElements.map((element, index) => (
                          <span key={`${String(element.id ?? index)}:${index}`} className="max-w-[160px] truncate rounded border border-fg/[0.05] bg-fg/[0.025] px-1.5 py-0.5 text-muted-fg/55">
                            {String(element.label ?? element.componentId ?? element.role ?? element.elementType ?? "element")}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {failedPendingImageAttachments.length ? (() => {
              // One line for the images that didn't attach; each tile and its
              // token in the prompt also has Retry and Remove.
              const [first] = failedPendingImageAttachments;
              const title = failedPendingImageAttachments.length === 1
                ? first!.error!
                : `Couldn't attach ${failedPendingImageAttachments.length} images. Try again.`;
              return (
                <Banner
                  layout="inline"
                  style={{ margin: "0 12px" }}
                  model={{
                    id: "chat-composer-attach-pending-failed",
                    tone: "error",
                    title,
                    actions: [
                      {
                        label: "Try again",
                        onClick: () => {
                          for (const attachment of failedPendingImageAttachments) retryPendingImageAttachment(attachment.id);
                        },
                      },
                      {
                        label: "Remove",
                        onClick: () => {
                          for (const attachment of failedPendingImageAttachments) removePendingImageAttachment(attachment.id);
                        },
                      },
                    ],
                    // A dropped link is the person's to retry, not ADE's failure to hear about.
                    report: failedPendingImageAttachments.every((attachment) => attachment.connectionTrouble)
                      ? false
                      : { surface: "chat_composer_attach" },
                  }}
                />
              );
            })() : null}
            {attachError ? (
              <Banner
                layout="inline"
                style={{ margin: "0 12px" }}
                model={{
                  id: "chat-composer-attach-error",
                  tone: "error",
                  title: attachError,
                  actions: [
                    ...(onUseThisComputer && attachError === attachmentPersistenceUnavailableReason
                      ? [{
                          label: "Use this computer",
                          onClick: () => {
                            onUseThisComputer();
                            setAttachError(null);
                          },
                        }]
                      : []),
                    ...(attachRetryFiles?.length
                      ? [{
                          label: "Try again",
                          onClick: () => {
                            const files = attachRetryFiles;
                            setAttachRetryFiles(null);
                            setAttachError(null);
                            void addFileAttachments(files);
                          },
                        }]
                      : []),
                  ],
                  // Attachments that can't be stored on that machine are a setup
                  // choice, not a failure for ADE to hear about.
                  report: attachError === attachmentPersistenceUnavailableReason || attachErrorState?.connection
                    ? false
                    : { surface: "chat_composer_attach" },
                  dismiss: {
                    label: "Dismiss error",
                    onDismiss: () => {
                      setAttachError(null);
                      setAttachRetryFiles(null);
                    },
                  },
                }}
              />
            ) : null}
            {attachNotice ? (
              <div className="flex items-center gap-2 px-3" role="status">
                <span className="text-[length:calc(var(--chat-font-size)*10/14)] text-sky-200/85">
                  {attachNotice.message}
                </span>
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-[length:calc(var(--chat-font-size)*10/14)] text-sky-200/65 underline-offset-2 transition-colors hover:text-sky-100 hover:underline"
                  onClick={() => {
                    handleRemoveAttachment(attachNotice.undoPath);
                    setAttachNotice(null);
                  }}
                >
                  undo
                </button>
                <button
                  type="button"
                  aria-label="Dismiss"
                  className="ml-auto shrink-0 rounded p-0.5 text-sky-200/55 hover:text-sky-100 transition-colors"
                  onClick={() => setAttachNotice(null)}
                >
                  <X size={10} weight="bold" />
                </button>
              </div>
            ) : null}
            <ChatAttachmentTray
              ref={attachmentTrayRef}
              attachments={attachments}
              attachmentDraftIds={attachmentDraftIds}
              annotationHandlers={annotationHandlers}
              contextAttachments={contextAttachments}
              pendingImageAttachments={pendingImageAttachments}
              imagePreviewUrls={imagePreviewUrls}
              attachmentSizes={attachmentSizes}
              machinePin={composerMachineBinding}
              mode={surfaceMode}
              onRemove={handleRemoveAttachment}
              onRemoveContext={onRemoveContextAttachment}
              onOpenContext={(attachment) => {
                if (attachment.type === "linear_issue") {
                  // Peek at the issue before sending: the native viewer, where you are.
                  const ref = linearIssueRef(attachment.issue.identifier, attachment.issue.url ?? null);
                  if (ref) openIssueRef({ ref, source: "chip" });
                  return;
                }
                if (attachment.type === "github_issue") {
                  const issue = attachment.issue;
                  openIssueRef({
                    ref: { provider: "github", owner: issue.owner, repo: issue.repo, number: issue.number, url: issue.url },
                    source: "chip",
                  });
                  return;
                }
                if (attachment.type === "jira_issue") {
                  const issue = attachment.issue;
                  const ref = jiraIssueRef(issue.siteUrl, issue.key, issue.url);
                  if (ref) openIssueRef({ ref, source: "chip", pin: composerMachineBinding });
                }
              }}
              onRemovePendingImageAttachment={removePendingImageAttachment}
              onRetryPendingImageAttachment={retryPendingImageAttachment}
              onFocusPrompt={focusComposerInput}
              highlightedPath={hoveredAttachmentPath}
              onHoverAttachment={setHoveredAttachmentPath}
              className="px-3 py-0"
            />
          </div>
        ) : undefined
      }
      pickerLayer={
        <>
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              void addFileAttachments(event.target.files);
              event.currentTarget.value = "";
            }}
          />
          {attachmentPickerOpen ? (
            <div className="ade-chat-drawer-glass absolute bottom-full left-3 z-10 mb-3 w-80 overflow-hidden">
              <div className="flex items-center gap-2 border-b border-fg/[0.04] px-3 py-2.5">
                <At size={11} weight="bold" className="text-muted-fg/30" />
                <input
                  ref={attachmentInputRef}
                  value={attachmentQuery}
                  onChange={(e) => setAttachmentQuery(e.target.value)}
                  placeholder="Search files..."
                  className="h-5 flex-1 bg-transparent font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/80 outline-none placeholder:text-muted-fg/25"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") { event.preventDefault(); setAttachmentPickerOpen(false); return; }
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setAttachmentCursor((v) => Math.min(v + 1, Math.max(attachmentResults.length - 1, 0)));
                      return;
                    }
                    if (event.key === "ArrowUp") { event.preventDefault(); setAttachmentCursor((v) => Math.max(v - 1, 0)); return; }
                    if (event.key === "Enter") {
                      const candidate = attachmentResults[attachmentCursor];
                      if (candidate) { event.preventDefault(); selectAttachment(candidate); }
                    }
                  }}
                />
              </div>
              <div className="max-h-40 overflow-auto py-1">
                {!attachmentQuery.trim().length ? (
                  <div className="px-3 py-2 font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/25">Type to search files...</div>
                ) : attachmentBusy ? (
                  <div className="px-3 py-2 font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/25">Searching...</div>
                ) : attachmentResults.length ? (
                  attachmentResults.map((result, index) => (
                    <button
                      key={result.path}
                      type="button"
                      data-active={index === attachmentCursor}
                      className={cn(
                        "ade-chat-drawer-row mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-lg px-3 py-2.5 text-left font-mono text-[length:calc(var(--chat-font-size)*10/14)]",
                        index === attachmentCursor ? "text-fg/85" : "text-fg/60",
                      )}
                      onMouseEnter={() => setAttachmentCursor(index)}
                      onClick={() => selectAttachment(result)}
                    >
                      {result.type === "image" ? <Image size={11} weight="bold" className="text-muted-fg/40" /> : <At size={11} weight="bold" className="text-muted-fg/25" />}
                      <span className="truncate">{result.path}</span>
                    </button>
                  ))
                ) : attachmentSearchError ? (
                  // Why the search failed (a lane at rest needs its computer): a sentence to read, not a placeholder.
                  <div className="px-3 py-2 text-[length:calc(var(--chat-font-size)*11/14)] text-muted-fg/75">{attachmentSearchError}</div>
                ) : (
                  <div className="px-3 py-2 font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/25">No matching files.</div>
                )}
              </div>
            </div>
          ) : null}
        </>
      }
      footer={askQuestionRequest ? (
        /* Hiding the model / permission / effort row while a question blocks is
           the point; hiding the whole footer took the interrupt with it. A
           question always arrives mid-turn, and handleKeyDown (which owns
           Cmd+.) is bound to the textarea that is no longer rendered — so
           without this the user's only exit from a running turn is Decline. */
        turnActive ? (
          <div className="ade-chat-composer-footer flex items-center justify-end px-2 py-1 sm:px-2.5">
            <ActiveTurnStopButton
              mode={effectiveStopMode}
              allowQueueChoice={providerSupportsStopModeChoice(sessionProvider)}
              backgroundJobCount={backgroundJobCount}
              childChatCount={childChatCount}
              provider={sessionProvider}
              onModeChange={updateActiveTurnStopMode}
              onStop={() => onInterrupt(effectiveStopMode)}
            />
          </div>
        ) : undefined
      ) : (
        <div className="ade-chat-composer-footer flex flex-col gap-2 px-2 py-1 sm:px-2.5">
          {parallelLaunchPanel}
          <div className="flex min-w-0 items-center gap-1">
          {/* Left: permission + model controls */}
          {modelControls}

          {draftsAvailable ? <ComposerDrafts
            ref={draftsRef}
            hasDraftText={hasDraftText}
            getDraft={getComposerDraft}
            subscribeDraftChange={draftStore?.subscribe}
            attachments={attachments}
            composerMachineBinding={composerMachineBinding}
            provider={sessionProvider}
            modelId={modelId}
            active={isActive}
            buttonVisible={draftsButtonEnabled && !parallelChatMode}
            shortcutLabel={`${modifierKeyLabel}+S`}
            disabled={pendingImageAttachments.length > 0}
            onDraftChange={stableOnDraftChange}
            onAddAttachment={stableOnAddAttachment}
            onRemoveAttachment={stableHandleRemoveAttachment}
            onRequestSchedule={scheduledSendContext ? openDraftSchedule : undefined}
          /> : null}

          {scheduleRequest && scheduledSendContext ? (() => {
            // Anchored to the send caret, so scheduling reads as a send mode
            // rather than a separate panel appearing from nowhere.
            const anchor = document.querySelector<HTMLButtonElement>(
              '[data-testid="composer-send-mode-button"]',
            )
              // The idle send caret does not exist during a running turn, and
              // the wrapper only exists in the empty-state hero. The dock is
              // present in the active-chat surface the drafts list is used from.
              ?? document.querySelector<HTMLElement>('[data-chat-composer-dock]')
              ?? document.querySelector<HTMLElement>('[data-chat-composer-wrapper]');
            if (!anchor) return null;
            return (
              <ViewportOverlayPortal layer="popover">
                <ComposerFixedMenu className="pointer-events-auto absolute" anchor={anchor}>
                  <DraftSchedulePopover
                    targets={scheduleTargets}
                    config={scheduleConfig}
                    lanes={scheduledSendContext.lanes}
                    busy={scheduleBusy}
                    error={scheduleError}
                    onSubmit={(input) => { void submitSchedule(input); }}
                    onClose={() => setScheduleRequest(null)}
                  />
                </ComposerFixedMenu>
              </ViewportOverlayPortal>
            );
          })() : null}

          {contextUsageDial}

          {/* Right: attachment, commands, proof, context, send */}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {attachmentAndToolControls}
            {sendControls}
          </div>
          </div>
        </div>
      )}
    >
      {(() => {
        /*
         * One editor, two homes.
         *
         * While a question blocks, the answer field is not a second, poorer
         * text box — it is this exact surface (rich editor, `@` and `#` menus,
         * smart-link chips, paste-image, drag-drop) rendered into the question
         * card instead of the prompt box. Building it once and handing it to
         * the card as a slot is what keeps the two from drifting; the earlier
         * shape had a bare `<textarea>` in the card that could do none of it.
         *
         * `answer` is null in the prompt-box home, and the surface renders
         * byte-identically to what it always did.
         */
        const renderInputSurface = (answer: { placeholder: string; onSubmitAnswer: () => void } | null) => (
        <div
          className="relative"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {dragActive ? (
            <div className="pointer-events-none absolute inset-0 z-[1]">
              <ChatAttachmentDropOverlay variant="composer" parallelChatMode={parallelChatMode} kind={dragActive === "reference" ? "reference" : "files"} />
            </div>
          ) : null}

          <div
            className={cn("relative", voiceShimmer ? "ade-voice-shimmer" : "")}
            onFocusCapture={() => {
              // Focusing this composer makes it the dictation insertion target so
              // a transcript lands in whichever composer the user is typing into.
              registerAsDictationTarget();
            }}
          >
            {modelChipEdit ? (() => {
              const segmentNode = modelChipEdit.chip.querySelector<HTMLElement>(
                `[data-model-segment='${modelChipEdit.segment}']`,
              );
              const mention = parseModelMentionToken(modelChipEdit.chip.dataset.composerChipText ?? "");
              const options = modelChipOptions(
                modelChipEdit.segment,
                mention ? describeChipModel(mention.modelId) : null,
              );
              return segmentNode ? (
                <ModelChipSegmentMenu
                  anchor={segmentNode}
                  segment={modelChipEdit.segment}
                  options={options}
                  activeIndex={modelChipEdit.index}
                  onPick={(index) => {
                    const { chip, segment } = modelChipEdit;
                    applyModelChipOption(chip, segment, index, segment);
                    setModelChipEdit({ chip, segment, index });
                    stepModelChipEdit(1);
                  }}
                  onClose={closeModelChipEdit}
                />
              ) : null;
            })() : null}
            {commandMenu}
            {useRichComposer ? (
              <div className="relative">
                {!draft.trim().length && !iosElementContextItems.length && !appControlContextItems.length && !builtInBrowserContextItems.length ? (
                  !answer && offeredPromptSuggestion ? (
                    <PromptSuggestionHint text={offeredPromptSuggestion} />
                  ) : (
                    <div className={cn(
                      "pointer-events-none absolute left-4 top-2.5 font-sans text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.6] text-muted-fg/30",
                      answer ? "left-0 top-1" : null,
                    )}>
                      {answer
                        ? answer.placeholder
                        : composerInputLockMessage ?? pendingRedirectPlaceholder ?? (turnActive ? activeTurnPlaceholder : (messagePlaceholder || "Type to vibecode..."))}
                    </div>
                  )
                ) : null}
                <div
                  ref={richEditorRef}
                  // An ANSWER freezes while its response is in flight. Two
                  // reasons: text typed after submitting would surface as an
                  // ordinary prompt the moment the card closes, and it would be
                  // overwritten if a failed delivery restored the submitted
                  // answer. Only the answer case locks — an ordinary approval
                  // card leaves the composer usable.
                  contentEditable={!parallelLaunchBusy && !composerInputLocked
                    && !(answer != null && approvalResponding)}
                  role="textbox"
                  aria-multiline="true"
                  dir="auto"
                  aria-label={answer ? "Answer" : composerInputAccessibleLabel}
                  suppressContentEditableWarning
                  className={cn(
                    // `text-start` is load-bearing: without it the contenteditable
                    // inherits `text-align: center` from centered empty-state
                    // ancestors, so pasting a URL (which swaps textarea → rich
                    // editor) makes the whole prompt box render and type centered.
                    // Start, not left, so a Hebrew or Arabic line (dir="auto",
                    // per-line `plaintext` direction) lines up on the right.
                    "block max-h-[200px] min-h-[2.6rem] w-full overflow-auto whitespace-pre-wrap break-words bg-transparent px-4 py-2.5 text-start [unicode-bidi:plaintext] font-sans text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.6] text-fg/88 outline-none transition-colors",
                    dragActive ? "opacity-30" : "",
                    parallelLaunchBusy || composerInputLocked ? "cursor-not-allowed opacity-50" : "",
                    // Re-homed inside the question card, the editor drops the
                    // prompt box's own gutter: the card already supplies one.
                    answer ? "min-h-[1.9rem] max-h-[160px] px-0 py-1" : null,
                  )}
                  data-chat-layout-variant={layoutVariant}
                  data-composer-answer-editor={answer ? "true" : undefined}
                  data-chat-composer-text={answer ? undefined : ""}
                  onInput={handleRichEditorInput}
                  onCompositionStart={() => {
                    imeComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    imeComposingRef.current = false;
                    handleRichEditorInput();
                  }}
                  onKeyDown={answer ? answerEditorKeyDown(answer) : handleKeyDown}
                  onPaste={handlePaste}
                  onCopy={handleCopy}
                  onCut={handleCut}
                  onKeyUp={captureRichSelection}
                  onMouseUp={() => {
                    captureRichSelection();
                    disarmAttachmentChip();
                  }}
                  onBlur={() => {
                    captureRichSelection();
                    disarmAttachmentChip();
                    closeModelChipEdit();
                  }}
                  onMouseOver={(event) => {
                    const chip = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR);
                    const path = chip?.dataset.composerAttachmentPath;
                    if (!chip || !path) return;
                    setHoveredAttachmentPath(path);
                    setAttachmentChipPeek((current) => (current?.anchor === chip ? current : { anchor: chip, path }));
                  }}
                  onMouseOut={(event) => {
                    const chip = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR);
                    if (!chip || chip.contains(event.relatedTarget as Node | null)) return;
                    setHoveredAttachmentPath(null);
                    setAttachmentChipPeek(null);
                  }}
                  onClick={(event) => {
                    const target = event.target as HTMLElement | null;
                    const machineChip = target?.closest?.<HTMLElement>("[data-composer-chip-kind='machine']");
                    const machineToken = machineChip?.dataset.composerChipText;
                    if (machineChip && machineToken) {
                      event.preventDefault();
                      event.stopPropagation();
                      const machineKey = machineToken.slice(machineToken.indexOf(":") + 1);
                      setMachineChipPopover({ machineKey, anchor: machineChip });
                      return;
                    }
                    const pendingChip = target?.closest?.<HTMLElement>(COMPOSER_PENDING_ATTACHMENT_CHIP_SELECTOR);
                    if (pendingChip?.dataset.composerPendingId) {
                      event.preventDefault();
                      event.stopPropagation();
                      if (target?.dataset.composerPendingRetry === "true") retryPendingImageAttachment(pendingChip.dataset.composerPendingId);
                      else if (target?.dataset.composerPendingRemove === "true") removePendingImageAttachment(pendingChip.dataset.composerPendingId);
                      return;
                    }
                    const attachmentChip = target?.closest?.<HTMLElement>(COMPOSER_ATTACHMENT_CHIP_SELECTOR);
                    if (attachmentChip?.dataset.composerAttachmentPath) {
                      event.preventDefault();
                      event.stopPropagation();
                      setAttachmentChipPeek(null);
                      openAttachmentChipPreview(attachmentChip.dataset.composerAttachmentPath);
                      return;
                    }
                    const modelSegment = target?.closest?.("[data-model-segment]") as HTMLElement | null;
                    const modelChip = modelSegment?.closest?.("[data-composer-chip='model']") as HTMLElement | null;
                    if (modelSegment && modelChip) {
                      event.preventDefault();
                      event.stopPropagation();
                      openModelChipSegment(modelChip, modelSegment.dataset.modelSegment as ModelChipSegment);
                      return;
                    }
                    const smartLinkChip = target?.closest?.("[data-smart-link-url]") as HTMLElement | null;
                    if (smartLinkChip?.dataset.smartLinkUrl) {
                      event.preventDefault();
                      event.stopPropagation();
                      setSelectedSmartLinkNode(smartLinkChip);
                      return;
                    }
                    const chatContextChip = target?.closest?.("[data-composer-chip='chat-context']") as HTMLElement | null;
                    if (chatContextChip) {
                      event.preventDefault();
                      event.stopPropagation();
                      setSelectedSmartLinkNode(chatContextChip);
                      return;
                    }
                    const iosChip = target?.closest?.("[data-ios-context-id]") as HTMLElement | null;
                    if (iosChip?.dataset.iosContextId) {
                      event.preventDefault();
                      event.stopPropagation();
                      if (target?.dataset.iosRemove === "true") {
                        onRemoveIosElementContext?.(iosChip.dataset.iosContextId);
                        return;
                      }
                      setSelectedIosContextId((current) => current === iosChip.dataset.iosContextId ? null : iosChip.dataset.iosContextId ?? null);
                      setSelectedAppControlContextId(null);
                      setSelectedBuiltInBrowserContextId(null);
                      return;
                    }
                    const appControlChip = target?.closest?.("[data-app-control-context-id]") as HTMLElement | null;
                    if (appControlChip?.dataset.appControlContextId) {
                      event.preventDefault();
                      event.stopPropagation();
                      if (target?.dataset.appControlRemove === "true") {
                        onRemoveAppControlContext?.(appControlChip.dataset.appControlContextId);
                        return;
                      }
                      setSelectedAppControlContextId((current) =>
                        current === appControlChip.dataset.appControlContextId ? null : appControlChip.dataset.appControlContextId ?? null,
                      );
                      setSelectedIosContextId(null);
                      setSelectedBuiltInBrowserContextId(null);
                      return;
                    }
                    const builtInBrowserChip = target?.closest?.("[data-built-in-browser-context-id]") as HTMLElement | null;
                    if (builtInBrowserChip?.dataset.builtInBrowserContextId) {
                      event.preventDefault();
                      event.stopPropagation();
                      if (target?.dataset.builtInBrowserRemove === "true") {
                        onRemoveBuiltInBrowserContext?.(builtInBrowserChip.dataset.builtInBrowserContextId);
                        return;
                      }
                      setSelectedBuiltInBrowserContextId((current) =>
                        current === builtInBrowserChip.dataset.builtInBrowserContextId ? null : builtInBrowserChip.dataset.builtInBrowserContextId ?? null,
                      );
                      setSelectedIosContextId(null);
                      setSelectedAppControlContextId(null);
                      return;
                    }
                  }}
                />
                {machineChipPopover?.anchor.isConnected ? (
                  <ComposerMachineChipPopover
                    machineKey={machineChipPopover.machineKey}
                    anchor={machineChipPopover.anchor}
                    onClose={() => setMachineChipPopover(null)}
                  />
                ) : null}
              </div>
            ) : (
              <div className="relative">
                {offeredPromptSuggestion ? (
                  <PromptSuggestionHint text={offeredPromptSuggestion} />
                ) : null}
                {plainOverlayContent ? (
                  <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
                    <div
                      className={cn(
                        "whitespace-pre-wrap break-words px-4 py-2.5 text-left text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.6] text-fg/88",
                        dragActive ? "opacity-30" : "",
                        parallelLaunchBusy || composerInputLocked ? "opacity-50" : "",
                      )}
                      style={{ transform: `translateY(-${plainOverlayScrollTop}px)` }}
                    >
                      {plainOverlayContent}
                    </div>
                  </div>
                ) : null}
                <textarea
                  ref={textareaRef}
                  dir="auto"
                  value={draft}
                  onChange={(event) => {
                    const val = event.target.value;
                    clearPromptHistory();
                    const editIntent = pendingDraftEditIntentRef.current;
                    pendingDraftEditIntentRef.current = null;
                    onDraftChange(val, editIntent ?? undefined);
                    const cursorPos = event.target.selectionStart ?? val.length;
                    lastPlainSelectionRef.current = cursorPos;
                    const pastedSmartLink = pendingSmartLinkPasteRef.current;
                    pendingSmartLinkPasteRef.current = false;
                    // A pasted link (with or without trailing space) promotes right here
                    // so typing immediately after Ctrl+V lands after the chip instead of
                    // racing a deferred frame.
                    if ((pastedSmartLink || /\s$/.test(val)) && findSmartLinks(val).length > 0) {
                      richPromotionCaretRef.current = cursorPos;
                      setSmartLinkEditorEnabled(true);
                    }
                    if (imeComposingRef.current) return;
                    evaluatePlainTrigger(event.currentTarget, cursorPos, true);
                  }}
                  rows={1}
                  onInput={resizeTextarea}
                  onScroll={(event) => {
                    if (plainOverlayTokenCount || plainUserShellChipRange) {
                      setPlainOverlayScrollTop(event.currentTarget.scrollTop);
                    }
                  }}
                  onCompositionStart={() => {
                    imeComposingRef.current = true;
                  }}
                  onCompositionEnd={(event) => {
                    imeComposingRef.current = false;
                    const node = event.currentTarget;
                    evaluatePlainTrigger(node, node.selectionStart ?? node.value.length, true);
                  }}
                  onSelect={(event) => {
                    const node = event.currentTarget;
                    const caret = node.selectionStart ?? node.value.length;
                    lastPlainSelectionRef.current = caret;
                    if (imeComposingRef.current) return;
                    evaluatePlainTrigger(node, caret, false);
                  }}
                  disabled={parallelLaunchBusy || composerInputLocked}
                  autoComplete="on"
                  autoCorrect="on"
                  autoCapitalize="sentences"
                  spellCheck={true}
                  aria-label={composerInputAccessibleLabel}
                  className={cn(
                    "block min-h-[28px] w-full resize-none overflow-y-auto bg-transparent px-4 py-2.5 [field-sizing:content] text-start [unicode-bidi:plaintext] text-[length:calc(var(--chat-font-size)*13/14)] leading-[1.6] text-fg/88 outline-none transition-colors placeholder:text-muted-fg/30",
                    // The textarea sits above the token overlay with transparent text, so the
                    // default (opaque) selection background would paint over the overlay and
                    // make the selected text vanish entirely. A translucent selection reads as
                    // a selection while letting the glyphs underneath stay legible.
                    plainOverlayContent ? "relative z-[1] text-transparent selection:bg-fg/25" : "",
                    dragActive ? "opacity-30" : "",
                    parallelLaunchBusy || composerInputLocked ? "cursor-not-allowed opacity-50" : "",
                  )}
                  style={{ maxHeight: textareaMaxHeightPx, ...(plainOverlayContent ? { caretColor: "var(--color-fg)" } : {}) }}
                  data-chat-layout-variant={layoutVariant}
                  data-chat-composer-text=""
                  // A suggestion draws as its own one-line hint: a long placeholder
                  // would wrap, and the field sizes itself to fit it.
                  placeholder={offeredPromptSuggestion ? "" : composerInputLockMessage ?? pendingRedirectPlaceholder ?? (turnActive ? activeTurnPlaceholder : (messagePlaceholder || "Type to vibecode..."))}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  onCopy={handleCopy}
                  onCut={handleCut}
                />
              </div>
            )}
            {userShellChipRange && useRichComposer ? (
              <div
                className="flex items-center gap-1.5 px-4 pb-1.5 font-mono text-[11px] leading-none text-cyan-200/55"
                title="User shell · unsandboxed"
              >
                <span
                  className="rounded-[4px] bg-cyan-500/16 px-1 py-px text-cyan-100/85 shadow-[inset_0_0_0_1px_rgba(103,232,249,0.28)]"
                  aria-hidden
                >
                  $
                </span>
                <span>User shell</span>
              </div>
            ) : null}
            {selectedSmartLinkNode?.isConnected ? (
              <ComposerSmartLinkMenu
                anchor={selectedSmartLinkNode}
                onClose={() => setSelectedSmartLinkNode(null)}
                onRemove={removeSmartLinkNode}
                onOpen={(url) => openLinkFromUi(url, null, { runtimePin: composerMachineBinding })}
              />
            ) : null}
            {attachmentChipPeek?.anchor.isConnected && peekAttachment ? (
              <AttachmentPeekCard
                anchor={attachmentChipPeek.anchor}
                src={peekThumbnail}
                name={basenameCrossPlatform(peekAttachment.path) || peekAttachment.path}
              />
            ) : null}
            {attachmentPreviewDialog}
          </div>
        </div>
        );

        const nativeCard = readNativeInputCard(askQuestionRequest);
        if (askQuestionRequest && nativeCard?.kind === "secret") {
          const secretRequestCard = nativeCard.card;
          // The private secret card. Its value travels only as the answer to
          // the request's `isSecret` question; the composer draft is never
          // touched, so nothing typed here can ride a later message.
          return (
            <ProjectSecretRequestComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={secretRequestCard}
              responding={approvalResponding ?? false}
              // A runtime that cannot write temporary files asks no "where" question.
              fileDeliveryAvailable={askQuestionRequest.questions.some((question) => question.id === PROJECT_SECRET_DELIVERY_QUESTION_ID)}
              onSave={(value, delivery) => { void onApproval("accept", null, projectSecretSaveAnswers(secretRequestCard, value, delivery)); }}
              onKeepExisting={() => { void onApproval("accept", null, projectSecretKeepAnswers()); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "connect") {
          // The connect card. Keys travel only as answers to the request's
          // `isSecret` questions; the host checks and saves them on the chat's
          // machine, and a refusal comes back as `pendingInputError`.
          return (
            <IntegrationConnectComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onConnect={(answers) => { void onApproval("accept", null, answers); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "login") {
          // The secure sign-in card. The username and password travel only as
          // answers to `isSecret` questions; the host saves them to Passwords
          // on the chat's machine, and a failed save comes back as
          // `pendingInputError`.
          return (
            <PasswordLoginRequestComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onSave={(answers) => { void onApproval("accept", null, answers); }}
              onSelf={() => { void onApproval("accept", null, passwordLoginSelfAnswers()); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "mcp-server") {
          // The MCP server card. Values travel only as answers to the
          // request's `isSecret` questions; the host saves the server and its
          // values on the chat's machine, and a refusal comes back as
          // `pendingInputError`.
          return (
            <McpServerRequestComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onAdd={(answers) => { void onApproval("accept", null, answers); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "machine-removal") {
          // The computer removal card. The brain on the chat's machine removes
          // the computer while it accepts Remove; a failure comes back as
          // `pendingInputError` and keeps the card open.
          return (
            <MachineRemovalComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onAnswer={(answers) => { void onApproval("accept", null, answers); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "connection-approval") {
          return (
            <ConnectionApprovalComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onAnswer={(answers) => { void onApproval("accept", null, answers); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "composio-connect") {
          return (
            <ComposioConnectComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onConnect={(answers) => { void onApproval("accept", null, answers); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest && nativeCard?.kind === "cloud-lane-approval") {
          return (
            <CloudLaneApprovalComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              card={nativeCard.card}
              responding={approvalResponding ?? false}
              error={pendingInputError ?? null}
              chatProvider={sessionProvider}
              onAnswer={(answers) => { void onApproval("accept", null, answers); }}
              onDecline={() => { void onApproval("decline"); }}
            />
          );
        }

        if (askQuestionRequest) {
          return (
            <AskQuestionComposer
              key={askQuestionRequest.itemId ?? askQuestionRequest.requestId}
              request={askQuestionRequest}
              responding={approvalResponding ?? false}
              // Through the ref: the editor kind can change in the render that removes the card.
              onFocusLost={() => focusComposerInputRef.current()}
              onSubmit={(answers) => {
                // The draft WAS the answer; it must not survive into the next
                // turn as a half-sent duplicate. Staged attachments deliberately
                // do survive — no adapter carries a file inside an answer, so
                // they ride the next message.
                //
                // Clearing it optimistically is right for the common case, but
                // a failed response LEAVES THE CARD OPEN, and the text the user
                // typed would be gone from a card still asking for it. Put it
                // back on the one path that keeps asking.
                const submitted = draft;
                clearAnswerDraft();
                void Promise.resolve(onApproval("accept", null, answers)).then((delivered) => {
                  if (delivered === false) writeAnswerDraft(submitted);
                });
              }}
              onDecline={() => {
                clearAnswerDraft();
                onApproval("decline");
              }}
              answerValue={draft}
              onAnswerValueChange={writeAnswerDraft}
              onAttachFiles={openUploadPicker}
              attachDisabled={!canAttach}
              attachBlockedReason={attachBlockedReason}
              renderAnswerEditor={renderInputSurface}
            />
          );
        }

        // The one thing the tags cannot say, kept visible because tooltips
        // never show on a touch pointer: why a message has to wait.
        const queueLimitNote = !pendingSteers.length ? null
          : activeTurnSendCapability.modes.every((mode) => mode === "queue")
            ? `${activeTurnSendCapability.agentLabel} cannot take a message mid-turn, so ${pendingSteers.length === 1 ? "it sends" : "they send"} when the turn ends.`
            : onDispatchSteerInline ? pendingSteers.map(stagedSteerInlineBlock).find(Boolean) ?? null : null;
        const firstSteerLabel = usageViewModel?.state === "compacting" ? "After compaction" : "Sends next";
        return (
          <>
      {/* Pending steers queue — shows queued messages above the input */}
      {pendingSteers.length > 0 ? (
        <div className="px-2 pb-1 pt-2">
        <div
          className="space-y-1"
          role="list"
          aria-label={pendingSteers.length === 1 ? "Queued message" : `${pendingSteers.length} queued messages`}
        >
          {orderedPendingSteers.map((steer, index) => (
            <PendingSteerItem
              key={steer.steerId}
              steer={steer}
              capability={activeTurnSendCapability}
              statusLabel={index > 0 ? "Queued" : firstSteerLabel}
              statusHint={stagedSteerHint({
                capability: activeTurnSendCapability,
                canSendNow: Boolean(onDispatchSteerInline) && !stagedSteerInlineBlock(steer),
                canInterrupt: Boolean(onDispatchSteerInterrupt),
                canReorder: canReorderSteers,
                inlineBlockedReason: onDispatchSteerInline ? stagedSteerInlineBlock(steer) ?? null : null,
              })}
              attachmentTray={steer.attachments.length || steer.contextAttachments.length ? (
                <ChatAttachmentTray
                  attachments={steer.attachments}
                  contextAttachments={steer.contextAttachments}
                  machinePin={composerMachineBinding}
                  mode={surfaceMode}
                  className="mt-1 gap-1.5 px-0 py-0"
                />
              ) : null}
              reorder={canReorderSteers ? steerReorderPropsFor(steer.steerId, index) : undefined}
              onCancel={() => onCancelSteer?.(steer.steerId)}
              onEdit={() => onEditSteer?.(
                steer.steerId,
                steer.text,
                steer.attachments,
                steer.contextAttachments,
              )}
              onSendNow={onDispatchSteerInline && !stagedSteerInlineBlock(steer)
                ? () => onDispatchSteerInline(steer.steerId)
                : undefined}
              onInterrupt={onDispatchSteerInterrupt ? () => onDispatchSteerInterrupt(steer.steerId) : undefined}
            />
          ))}
        </div>
          {queueLimitNote ? (
            <p className="px-1 pt-0.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/40">{queueLimitNote}</p>
          ) : null}
        </div>
      ) : null}

          {renderInputSurface(null)}
          </>
        );
      })()}
      </ChatComposerShell>
      </BorderBeam>
    </>
  );
}

/**
 * The pane re-renders once per streamed event, and the composer is its largest
 * subtree (about 40 components). Its handler props are inline closures rebuilt
 * on every pane render, so a plain `memo` would never skip it; the pane also
 * hands it fresh arrays/objects whose contents rarely move. `memoWithLatestHandlers`
 * keeps the handlers stable (always calling the latest), and the pane hands the
 * data props a stable identity while their contents hold (see `useStableIdentity`
 * at the call site), so the composer renders only when something it shows moves.
 */
const AGENT_CHAT_COMPOSER_MEMO_OPTIONS = {
  // The at-mention file search refetches when this handler changes (the search
  // source moved), so its identity has to stay visible to the component.
  keepIdentityFor: ["onSearchAttachments"],
};

export const AgentChatComposer = memoWithLatestHandlers(AgentChatComposerImpl, AGENT_CHAT_COMPOSER_MEMO_OPTIONS);

/**
 * The composer reading its text from the pane's draft store. The subscription
 * sits inside the memo, so a keystroke renders this and the composer, and the
 * wrapper that refreshes the handlers renders only with the pane.
 */
export const LiveDraftComposer = memoWithLatestHandlers(function LiveDraftComposer({
  draftStore,
  ...rest
}: Omit<ComponentProps<typeof AgentChatComposerImpl>, "draft" | "draftStore"> & {
  draftStore: Pick<ComposerDraftStore, "get" | "subscribe">;
}) {
  const draft = useSyncExternalStore(draftStore.subscribe, draftStore.get);
  return <AgentChatComposerImpl {...rest} draft={draft} draftStore={draftStore} />;
}, AGENT_CHAT_COMPOSER_MEMO_OPTIONS);
