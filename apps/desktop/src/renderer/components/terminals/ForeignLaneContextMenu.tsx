import React, { useEffect } from "react";
import type { LaneSummary, OpenProjectBinding } from "../../../shared/types";
import { buildDeeplink } from "../../../shared/deeplinks";
import { linkOwnershipFor } from "../../lib/linkOwnership";
import { buildWebClientUrl } from "../../../shared/webClientUrl";
import { openExternalUrl } from "../../lib/openExternal";
import { useClampedFixedPosition } from "../../hooks/useClampedFixedPosition";
import {
  HoverButton,
  menuItemStyle,
} from "../lanes/LaneContextMenu";
import { COLORS, MONO_FONT } from "../lanes/laneDesignTokens";
import { OpenInSubmenu } from "../ui/OpenInSubmenu";
import { resolveOpenInTarget } from "../../../shared/editorTargets";
import { BRAND } from "../../../shared/brand";
import { CLOUD_LANE_WITHOUT_COMPUTER_DELETE_LABEL } from "../cloudLane/cloudLanesWithoutComputer";
import { ViewportOverlayHost } from "../ui/ViewportOverlayHost";

type ForeignLaneContextMenuProps = {
  lane: LaneSummary;
  binding: OpenProjectBinding;
  machineName: string;
  /** False disables every action below: they all run on the owning machine. */
  online: boolean;
  /** True for a DAEX Cloud lane whose computer was deleted (kept lane or kept chats). */
  computerGone: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onStartChat: () => void;
  onManage: () => void;
  onOpenInLanes: () => void;
  /** History's commit graph on this lane, read from its machine. */
  onOpenHistory: () => void;
  /** Account-level delete for a DAEX Cloud lane whose computer was deleted. */
  onDeleteLane: (() => void) | null;
};

function branchNameFromRef(ref: string | null | undefined): string {
  return ref?.replace(/^refs\/heads\//, "") ?? "";
}

export function ForeignLaneContextMenu({
  lane,
  binding,
  machineName,
  online,
  computerGone = false,
  x,
  y,
  onClose,
  onStartChat,
  onManage,
  onOpenInLanes,
  onOpenHistory,
  onDeleteLane,
}: ForeignLaneContextMenuProps) {
  const { ref, position } = useClampedFixedPosition(
    { x, y },
    `${machineName}:${lane.id}`,
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    ref.current?.focus();
  }, [ref]);

  const copyText = (value: string) => {
    onClose();
    void window.ade.app.writeClipboardText(value).catch(() => {});
  };
  const separator = (
    <div style={{ height: 1, background: COLORS.border, margin: "4px 0" }} />
  );
  const branch = branchNameFromRef(lane.branchRef);
  const openIn = resolveOpenInTarget({ worktreePath: lane.worktreePath, binding });

  return (
    <ViewportOverlayHost layer="contextMenu">
      <div
        ref={ref}
        role="menu"
        tabIndex={-1}
        className="ade-liquid-glass-menu"
        style={{
          position: "absolute",
          pointerEvents: "auto",
          minWidth: 220,
          maxHeight: "calc(100vh - 20px)",
          overflowY: "auto",
          border: `1px solid ${COLORS.outlineBorder}`,
          padding: "4px 0",
          left: position?.left ?? x,
          top: position?.top ?? y,
          visibility: position ? "visible" : "hidden",
        }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div style={{ padding: "6px 14px 7px", fontFamily: MONO_FONT }}>
          <div
            style={{
              maxWidth: 260,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: 11,
              fontWeight: 700,
              color: COLORS.textPrimary,
            }}
          >
            {lane.name}
          </div>
          <div style={{ marginTop: 2, fontSize: 9.5, color: COLORS.textDim }}>
            {machineName}{computerGone ? " · computer deleted" : online ? "" : " · offline"}
          </div>
        </div>
        {separator}
        {computerGone ? (
          <>
            <HoverButton style={menuItemStyle} onClick={onOpenInLanes}>
              Open in Lanes
            </HoverButton>
            {onDeleteLane ? (
              <HoverButton
                style={{ ...menuItemStyle, color: COLORS.danger }}
                onClick={onDeleteLane}
              >
                {CLOUD_LANE_WITHOUT_COMPUTER_DELETE_LABEL}
              </HoverButton>
            ) : null}
          </>
        ) : (
          <>
            <HoverButton style={menuItemStyle} disabled={!online} onClick={onStartChat}>
              Start chat in lane
            </HoverButton>
            <HoverButton style={menuItemStyle} disabled={!online} onClick={onManage}>
              Manage lane
            </HoverButton>
            <HoverButton style={menuItemStyle} disabled={!online} onClick={onOpenInLanes}>
              Open in Lanes
            </HoverButton>
            <HoverButton style={menuItemStyle} disabled={!online} onClick={onOpenHistory}>
              Commit history
            </HoverButton>
            {online && openIn ? (
              <OpenInSubmenu
                rootPath={openIn.rootPath}
                remote={openIn.remote}
                onClose={onClose}
                style={{
                  ...menuItemStyle,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
                hoverBackground={COLORS.hoverBg}
              />
            ) : null}
          </>
        )}
        {lane.worktreePath ? (
          <>
            {separator}
            <HoverButton
              style={menuItemStyle}
              onClick={() => copyText(lane.worktreePath ?? "")}
            >
              Copy path
            </HoverButton>
          </>
        ) : null}
        {separator}
        <HoverButton
          style={menuItemStyle}
          onClick={() => {
            void linkOwnershipFor(binding).then((ownership) => {
              copyText(buildDeeplink({ kind: "lane", laneId: lane.id, ...(ownership ? { ownership } : {}) }));
            });
          }}
        >
          Copy {BRAND.NAME} Lane Link
        </HoverButton>
        <HoverButton
          style={menuItemStyle}
          onClick={() => {
            onClose();
            void linkOwnershipFor(binding).then((ownership) => {
              openExternalUrl(buildWebClientUrl({ kind: "lane", laneId: lane.id, ...(ownership ? { ownership } : {}) }));
            });
          }}
        >
          Open in web
        </HoverButton>
        {branch ? (
          <HoverButton
            style={menuItemStyle}
            onClick={() => copyText(branch)}
          >
            Copy branch name
          </HoverButton>
        ) : null}
        {lane.linearIssue?.url ? (
          <HoverButton
            style={menuItemStyle}
            onClick={() => copyText(lane.linearIssue?.url ?? "")}
          >
            Copy Linear Issue Link
          </HoverButton>
        ) : null}
      </div>
    </ViewportOverlayHost>
  );
}
