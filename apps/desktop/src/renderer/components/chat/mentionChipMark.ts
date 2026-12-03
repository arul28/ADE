import type { ChatMentionKind } from "../../../shared/types/chatMentions";

// Inline SVG kind marks for composer mention chips. Chips are built with
// document.createElement inside the contenteditable, so the composer assigns
// this markup to an icon span rather than mounting React nodes.
//
// Lucide-style 24x24 stroke icons, currentColor so they inherit the chip tint.

function svg(inner: string): string {
  return `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" style="display:block">${inner}</svg>`;
}

const CHAT_MARK = svg(
  '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /><path d="M8 12h.01" /><path d="M12 12h.01" /><path d="M16 12h.01" />',
);
const LANE_MARK = svg(
  '<circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="M18 8.5v4.2a3.3 3.3 0 0 1-3.3 3.3H8.5" /><path d="M6 8.5v9" />',
);
const TERMINAL_MARK = svg(
  '<rect x="3" y="4" width="18" height="16" rx="2" /><path d="m8 9 3 3-3 3" /><path d="M13 15h4" />',
);
// Lucide git-pull-request and monitor.
const PR_MARK = svg(
  '<circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><path d="M6 9v12" />',
);
const MACHINE_MARK = svg(
  '<rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" />',
);
const MCP_MARK = svg('<circle cx="12" cy="12" r="3" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.93 4.93l2.12 2.12m9.9 9.9 2.12 2.12m0-14.14-2.12 2.12m-9.9 9.9-2.12 2.12" />');
// Lucide user.
const PERSON_MARK = svg('<circle cx="12" cy="8" r="4" /><path d="M20 21a8 8 0 0 0-16 0" />');
// A rounded robot face: the bot mark until the animal stills are wired.
const BOT_MARK = svg('<rect x="4" y="7" width="16" height="13" rx="4" /><path d="M12 7V3" /><circle cx="9" cy="13" r="1" /><circle cx="15" cy="13" r="1" />');
const FILE_MARK = svg(
  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" /><path d="M14 2v6h6" />',
);

/** A globe, for the browser-tab chip. */
export const GLOBE_MARK = svg(
  '<circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" />',
);

/** The violet pill every composer mention-style chip wears (width left to the chip), and its icon slot. */
export const COMPOSER_PILL_CHIP_BASE_CLASS =
  "mx-0.5 inline-flex translate-y-px items-center gap-1 rounded border border-violet-300/22 bg-violet-500/12 px-1 py-px font-sans text-[length:calc(var(--chat-font-size)*11/14)] leading-4 text-violet-100/88 align-baseline";
export const COMPOSER_MENTION_CHIP_CLASS = `${COMPOSER_PILL_CHIP_BASE_CLASS} max-w-[10.5rem]`;
export const COMPOSER_TOKEN_CHIP_ICON_CLASS =
  "inline-flex h-3 w-3 shrink-0 items-center justify-center text-violet-100/75";

export type ComposerAtChipKind = ChatMentionKind | "file";

/** Kind glyph for a mention or file chip, or null for slash-command chips. */
export function mentionChipMarkSvg(kind: ComposerAtChipKind): string {
  switch (kind) {
    case "chat":
      return CHAT_MARK;
    case "lane":
      return LANE_MARK;
    case "terminal":
      return TERMINAL_MARK;
    case "pr":
      return PR_MARK;
    case "machine":
      return MACHINE_MARK;
    case "mcp":
      return MCP_MARK;
    case "person":
      return PERSON_MARK;
    case "bot":
      return BOT_MARK;
    case "file":
      return FILE_MARK;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}
