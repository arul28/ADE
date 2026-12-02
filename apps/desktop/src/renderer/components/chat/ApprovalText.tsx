import { useMemo } from "react";
import {
  approvalTextParts,
  type ApprovalTextPart,
} from "../../../shared/approvalText";
import { cn } from "../ui/cn";

/**
 * What an approval asks to run, as it will run: each character a screen would
 * not draw is named in place (`\r`, `U+202E`) and tinted with the warning
 * tone. Text too long to show in full is shown as its beginning and its end,
 * with a note between them of how much is left out.
 *
 * Pass text that is already masked (`redactCommandLine`): this component only
 * names characters, it never hides a secret.
 */
export function ApprovalText({
  text,
  as = "pre",
  className,
  label,
}: {
  text: string;
  /** `pre` for a command box, `div` for prose that wraps like prose. */
  as?: "pre" | "div";
  /** Classes for each text box (font, size, scroll height). */
  className?: string;
  label?: string;
}) {
  const scan = useMemo(() => approvalTextParts(text), [text]);
  const cut = scan.hiddenLength > 0;
  return (
    <>
      <ApprovalTextBox as={as} parts={scan.parts} className={className} label={label} detail={cut ? "cut" : "complete"} />
      {cut ? (
        <>
          <div className="px-2 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-warning" data-testid="approval-text-cut-note">
            {`… ${scan.hiddenLength.toLocaleString()} ${scan.hiddenLength === 1 ? "character in the middle is" : "characters in the middle are"} not shown. The text ends with:`}
          </div>
          <ApprovalTextBox as={as} parts={scan.tail} className={className} detail="end" fromEnd />
        </>
      ) : null}
    </>
  );
}

function ApprovalTextBox({
  as: Tag,
  parts,
  className,
  label,
  detail,
  fromEnd = false,
}: {
  as: "pre" | "div";
  parts: ReadonlyArray<ApprovalTextPart>;
  className?: string;
  label?: string;
  detail: "complete" | "cut" | "end";
  /** Opens scrolled to its last line: the end of the text is what this box is for. */
  fromEnd?: boolean;
}) {
  return (
    <Tag
      ref={fromEnd ? scrollToEnd : undefined}
      aria-label={label}
      data-approval-text={detail}
      className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", className)}
    >
      {parts.map((part, index) =>
        part.named ? (
          // Parts never reorder, and two can read alike.
          <span
            key={index}
            className="rounded-[3px] bg-warning/15 px-px text-warning"
            data-approval-hidden-chars=""
          >
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </Tag>
  );
}

function scrollToEnd(box: HTMLElement | null) {
  if (box) box.scrollTop = box.scrollHeight;
}
