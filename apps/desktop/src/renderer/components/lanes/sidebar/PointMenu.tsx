import React from "react";
import { useClampedFixedPosition } from "../../../hooks/useClampedFixedPosition";
import { ContextMenuSurface } from "../../ui/ContextMenu";
import { usePageKeydown } from "../../app/usePageKeydown";

/**
 * A right-click menu pinned to a point, on the shared context-menu layer
 * (`ContextMenuSurface`, portaled: the sidebar and lane rows are containing
 * blocks for `position: fixed`, so an inline menu would land away from the
 * pointer). Its rows are the caller's own (`LaneMenuGroups`).
 */
export function PointMenu({
  point,
  remeasureKey,
  testId,
  minWidth,
  maxHeight,
  onClose,
  children,
}: {
  point: { x: number; y: number };
  remeasureKey: string;
  testId: string;
  /** The panel's least width: the lane menus use 200, the group menu 180. */
  minWidth: 180 | 200;
  /** Set to keep a long menu inside the window (it scrolls then). */
  maxHeight?: "calc(100vh - 20px)";
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { ref: menuRef, position } = useClampedFixedPosition(point, remeasureKey);
  usePageKeydown((event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    onClose();
  }, { target: "document" });

  return (
    <ContextMenuSurface
      menuRef={menuRef}
      role="menu"
      left={position?.left ?? point.x}
      top={position?.top ?? point.y}
      positioned={Boolean(position)}
      onClose={onClose}
      testId={testId}
      portal
      className={[
        minWidth === 200 ? "min-w-[200px]" : "min-w-[180px]",
        maxHeight ? "max-h-[calc(100vh-20px)] overflow-y-auto" : "",
      ].join(" ")}
    >
      {children}
    </ContextMenuSurface>
  );
}
