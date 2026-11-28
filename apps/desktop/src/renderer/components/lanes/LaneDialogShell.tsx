import type { ComponentType, ReactNode } from "react";
import { Dialog } from "../ui/dialog";
import { useProjectPageShown } from "../app/projectPageShown";

export function LaneDialogShell({
  open,
  onOpenChange,
  title,
  titleContent,
  description,
  headerExtra,
  icon: Icon,
  width,
  height,
  busy = false,
  onCloseAutoFocus,
  children,
  footer,
  scrollBody = true,
  bodyPadding = true,
  preventAutoFocus = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Replaces the default title text while keeping `title` for the accessible name. */
  titleContent?: ReactNode;
  description?: string;
  headerExtra?: ReactNode;
  icon?: ComponentType<{ size?: number | string; className?: string }>;
  width?: number | string;
  height?: number | string;
  busy?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
  footer?: ReactNode;
  /**
   * When false, the body does not scroll — the child owns the only scrollport.
   * Default stays auto so existing dialogs keep their current layout.
   */
  scrollBody?: boolean;
  /** When false, the child draws edge to edge and owns its own padding. */
  bodyPadding?: boolean;
  /** Focus the panel, not its first control (e.g. an icon button that would show a focus ring). */
  preventAutoFocus?: boolean;
}) {
  // A Lanes page parked behind another project keeps its dialog's state but
  // not its window-wide portal; it shows again with the page.
  const pageShown = useProjectPageShown();
  return (
    <Dialog
      open={open && pageShown}
      onOpenChange={(next) => { if (!busy || next) onOpenChange(next); }}
      title={title}
      titleContent={titleContent}
      description={description}
      headerExtra={headerExtra}
      icon={Icon ? <Icon size={16} /> : undefined}
      width={width ?? "min(720px, calc(100vw - 1rem))"}
      height={height}
      maxHeight="min(92dvh, calc(100vh - 1rem))"
      scrollBody={scrollBody}
      bodyPadding={bodyPadding}
      dismissible={!busy}
      footer={footer}
      onCloseAutoFocus={onCloseAutoFocus}
      preventAutoFocus={preventAutoFocus}
    >
      {children}
    </Dialog>
  );
}
