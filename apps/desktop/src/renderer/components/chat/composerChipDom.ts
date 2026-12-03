// Serializing the composer's contentEditable DOM back to draft text.
//
// One walker, used by two callers that must never disagree: `serializeRichEditor`
// (what gets sent) and the clipboard writer (what gets copied). They were two
// copies of the same traversal, and the copy had ALREADY lost the chat-context
// placeholder handling below — so copying a selection containing a chat-context
// chip produced different text than sending the same draft.

/** Chip kind whose text is stashed behind a placeholder across whitespace collapsing. */
const CHAT_CONTEXT_CHIP = "chat-context";
/** Inline `[Image #k]` / `[File #k: name]` chip; see `shared/attachmentLabels`. */
const ATTACHMENT_CHIP = "attachment";

export type SerializedComposerDom = {
  text: string;
  /** Display label per chip token, for callers that rebuild pills elsewhere. */
  labels: Map<string, string>;
};

function isBlockElement(node: Node | null): node is HTMLElement {
  return node instanceof HTMLElement && (node.tagName === "DIV" || node.tagName === "P");
}

function hasPrecedingInlineContent(node: HTMLElement): boolean {
  let prev: Node | null = node.previousSibling;
  while (prev) {
    if (isBlockElement(prev)) return false;
    if (prev instanceof HTMLElement && prev.tagName === "BR") return false;
    if (prev.nodeType === Node.TEXT_NODE && !(prev.textContent ?? "")) {
      prev = prev.previousSibling;
      continue;
    }
    return true;
  }
  return false;
}

function isPlaceholderBlockBr(node: HTMLElement, root: Node): boolean {
  return node.tagName === "BR"
    && node.parentNode !== root
    && isBlockElement(node.parentNode)
    && node.parentNode.childNodes.length === 1;
}

/** Whether a block element starts on a new line after preceding inline content. */
function blockNewlineBefore(node: Node, root?: Node): boolean {
  return node !== root && isBlockElement(node) && hasPrecedingInlineContent(node);
}

/** Whether a block element contributes a trailing line break before a following sibling. */
function blockNewlineAfter(node: Node, root?: Node): boolean {
  return node !== root && isBlockElement(node) && node.nextSibling != null;
}

/**
 * Walk `root` and produce the draft text it represents.
 *
 * A chip contributes its serialized `data-composer-chip-text`, not its visible
 * label. A chat-context chip's text is protected behind a placeholder across the
 * whitespace-collapsing pass, because that text can contain runs of spaces the
 * collapse would otherwise eat.
 */
export function serializeComposerDom(
  root: Node,
  stopAt?: { container: Node; offset: number },
): SerializedComposerDom {
  const parts: string[] = [];
  const labels = new Map<string, string>();
  const preservedChipText = new Map<string, string>();
  let stopped = false;

  const visitChildren = (parent: Node, limit?: number) => {
    const end = limit == null ? parent.childNodes.length : Math.min(limit, parent.childNodes.length);
    for (let i = 0; i < end && !stopped; i += 1) {
      visit(parent.childNodes[i]!);
    }
  };

  const visit = (node: Node) => {
    if (stopped) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (stopAt && node === stopAt.container) {
        parts.push((node.textContent ?? "").slice(0, stopAt.offset));
        stopped = true;
        return;
      }
      parts.push(node.textContent ?? "");
      return;
    }
    if (!(node instanceof HTMLElement)) {
      if (stopAt && (node === stopAt.container || node.contains(stopAt.container))) {
        stopped = true;
      }
      return;
    }

    const chipText = node.dataset.composerChipText;
    if (chipText != null) {
      if (stopAt && node === stopAt.container && stopAt.offset === 0) {
        stopped = true;
        return;
      }
      if (node.dataset.composerChip === CHAT_CONTEXT_CHIP) {
        const placeholder = `\u0000ctx${preservedChipText.size}\u0000`;
        preservedChipText.set(placeholder, chipText);
        parts.push(placeholder);
      } else {
        parts.push(chipText);
      }
      // An attachment chip's label ("Image 2") is derived from its position,
      // not a name to carry across a paste: the pasted token re-chips against
      // whatever attachments the target composer holds.
      const label = node.dataset.composerChip === ATTACHMENT_CHIP
        ? null
        : node.querySelector<HTMLElement>("[data-composer-chip-label]")?.textContent?.trim();
      if (label && label !== chipText) labels.set(chipText, label);
      if (stopAt && (node === stopAt.container || node.contains(stopAt.container))) {
        stopped = true;
      }
      return;
    }

    if (
      node.dataset.iosContextId
      || node.dataset.appControlContextId
      || node.dataset.builtInBrowserContextId
    ) {
      if (stopAt && node === stopAt.container && stopAt.offset === 0) {
        stopped = true;
        return;
      }
      parts.push(" ");
      if (stopAt && (node === stopAt.container || node.contains(stopAt.container))) {
        stopped = true;
      }
      return;
    }
    if (node.tagName === "BR") {
      if (!isPlaceholderBlockBr(node, root)) parts.push("\n");
      if (stopAt && node === stopAt.container) stopped = true;
      return;
    }
    if (blockNewlineBefore(node, root)) parts.push("\n");
    if (stopAt && node === stopAt.container) {
      visitChildren(node, stopAt.offset);
      stopped = true;
      return;
    }
    visitChildren(node);
    if (!stopped && blockNewlineAfter(node, root)) parts.push("\n");
  };
  if (stopAt && root === stopAt.container) {
    visitChildren(root, stopAt.offset);
  } else {
    visitChildren(root);
  }

  let text = parts
    .join("")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n");
  for (const [placeholder, value] of preservedChipText) {
    // A function replacer, because a string replacement interprets `$&`, "$`",
    // `$'` and `$$`. The value is captured agent output — a sed expression or a
    // regex snippet is routine in a coding tool — and `$&` would otherwise
    // expand to the placeholder itself, sending a literal control sequence to
    // the agent in place of the quoted text.
    text = text.replace(placeholder, () => value);
  }
  return { text, labels };
}

/** Return a DOM selection point as an offset in the canonical serialized text. */
export function serializedComposerOffsetAt(
  root: HTMLElement,
  container: Node,
  offset: number,
  serializedText = serializeComposerDom(root).text,
): number {
  if (container !== root && !root.contains(container)) return serializedText.length;
  const prefix = serializeComposerDom(root, { container, offset }).text;
  let matchingLength = 0;
  while (
    matchingLength < prefix.length
    && matchingLength < serializedText.length
    && prefix[matchingLength] === serializedText[matchingLength]
  ) {
    matchingLength += 1;
  }
  return matchingLength;
}

/**
 * The rich editor's caret space, which is NOT the serialized draft space above.
 *
 * Text nodes count their raw length and each chip its whole token. A line break
 * and a block's edge count one (the writer resolves them to the far side, where
 * the next line starts), while a context card counts nothing (the caret can sit
 * beside it, not inside it). Read with `composerCursorOffsetAt` and written with
 * `composerPointAtCursorOffset`, so a caret always comes back to the same DOM
 * point. `serializeComposerDom` is the other space: it collapses runs of spaces
 * and counts a context card as a space, which is right for comparing draft text
 * and wrong for a caret (a collapsed run would pull the offset short and land it
 * inside the next word).
 */
export function composerCursorOffsetAt(
  root: HTMLElement,
  container: Node,
  offset: number,
): number {
  if (container !== root && !root.contains(container)) return composerCursorLength(root, root);
  let total = 0;
  let stopped = false;
  const visit = (node: Node): void => {
    if (stopped) return;
    if (blockNewlineBefore(node)) total += 1;
    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        total += Math.min(offset, node.textContent?.length ?? 0);
      } else {
        Array.prototype.slice.call(node.childNodes, 0, offset).forEach(visit);
      }
      stopped = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      total += node.textContent?.length ?? 0;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const chipText = node.dataset.composerChipText;
    if (chipText != null) {
      total += chipText.length;
      return;
    }
    if (
      node.dataset.iosContextId
      || node.dataset.appControlContextId
      || node.dataset.builtInBrowserContextId
    ) return;
    if (node.tagName === "BR") {
      if (!isPlaceholderBlockBr(node, root)) total += 1;
      return;
    }
    node.childNodes.forEach(visit);
    // The block's ending newline belongs to a caret that has passed the block,
    // not to one still inside it (a partial clone used to add it too early and
    // move the caret one character right).
    if (!stopped && blockNewlineAfter(node)) total += 1;
  };
  if (container === root) {
    Array.prototype.slice.call(root.childNodes, 0, offset).forEach(visit);
  } else {
    root.childNodes.forEach(visit);
  }
  return total;
}

/** The caret space's length for the whole editor (a selection outside it). */
function composerCursorLength(node: Node, root: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.length ?? 0;
  if (node instanceof HTMLElement) {
    const chipText = node.dataset.composerChipText;
    if (chipText != null) return chipText.length;
    if (
      node.dataset.iosContextId
      || node.dataset.appControlContextId
      || node.dataset.builtInBrowserContextId
    ) return 0;
    if (node.tagName === "BR") return isPlaceholderBlockBr(node, root) ? 0 : 1;
  }
  let total = blockNewlineBefore(node, root) ? 1 : 0;
  node.childNodes.forEach((child) => { total += composerCursorLength(child, root); });
  if (blockNewlineAfter(node, root)) total += 1;
  return total;
}

/**
 * The DOM point for an offset in the caret space above; its inverse.
 *
 * A chip's start stays before it, and an offset inside the token (or at its end)
 * goes after it, because the caret cannot stand inside a
 * `contentEditable="false"` node. That rule is what keeps a caret typed after a
 * pasted link on the link's chip side instead of jumping to its left edge. A
 * line break or block edge at the offset resolves to the far side, so a caret at
 * the start of the next line does not fall back to the previous line's end.
 */
export function composerPointAtCursorOffset(
  root: HTMLElement,
  offset: number,
): { node: Node; offset: number } {
  let remaining = Math.max(0, offset);
  let found: { node: Node; offset: number } | null = null;

  const pointAt = (node: Node, after: boolean): { node: Node; offset: number } => {
    const parent = node.parentNode ?? root;
    return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) + (after ? 1 : 0) };
  };

  const visit = (node: Node) => {
    if (found) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.textContent?.length ?? 0;
      if (remaining <= length) {
        found = { node, offset: remaining };
        return;
      }
      remaining -= length;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const chipText = node.dataset.composerChipText;
    if (chipText != null) {
      if (remaining === 0) {
        found = pointAt(node, false);
        return;
      }
      if (remaining <= chipText.length) {
        found = pointAt(node, true);
        return;
      }
      remaining -= chipText.length;
      return;
    }
    if (
      node.dataset.iosContextId
      || node.dataset.appControlContextId
      || node.dataset.builtInBrowserContextId
    ) {
      if (remaining === 0) {
        found = pointAt(node, false);
        return;
      }
      return;
    }
    if (node.tagName === "BR") {
      if (isPlaceholderBlockBr(node, root)) {
        if (remaining === 0) found = pointAt(node, false);
        return;
      }
      if (remaining === 0) {
        found = pointAt(node, false);
        return;
      }
      if (remaining <= 1) {
        found = pointAt(node, true);
        return;
      }
      remaining -= 1;
      return;
    }
    if (blockNewlineBefore(node)) {
      if (remaining === 0) {
        found = pointAt(node, false);
        return;
      }
      if (remaining === 1) {
        found = { node, offset: 0 };
        return;
      }
      remaining -= 1;
    }
    node.childNodes.forEach(visit);
    // The block's newline is the boundary after it. A caret there belongs to the
    // start of the next block's content when one follows, so an attachment
    // inserted there joins that line instead of becoming a line of its own.
    if (!found && blockNewlineAfter(node)) {
      if (remaining <= 1) {
        const next = node.nextSibling;
        found = isBlockElement(next)
          ? { node: next, offset: 0 }
          : pointAt(node, true);
        return;
      }
      remaining -= 1;
    }
  };
  root.childNodes.forEach(visit);
  return found ?? { node: root, offset: root.childNodes.length };
}

// Loose text inside these is already a chip (or a context card) and is left alone.
const HYDRATE_SKIP_SELECTOR =
  "[data-composer-chip], [data-ios-context-id], [data-app-control-context-id], [data-built-in-browser-context-id]";

/**
 * Turn every serialized block a parser finds in the editor's loose text into
 * the chip `createNode` builds for it. Returns whether anything changed.
 */
export function hydrateTokenChipsInEditor<Match extends { start: number; end: number }>(
  editor: HTMLElement,
  options: {
    has: (text: string) => boolean;
    parse: (text: string) => Match[];
    createNode: (match: Match) => HTMLElement;
  },
): boolean {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest(HYDRATE_SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
      return options.has(node.textContent ?? "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    nodes.push(current as Text);
    current = walker.nextNode();
  }
  let changed = false;
  for (const node of nodes) {
    const text = node.textContent ?? "";
    const matches = options.parse(text);
    if (!matches.length) continue;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of matches) {
      if (match.start > offset) fragment.append(document.createTextNode(text.slice(offset, match.start)));
      fragment.append(options.createNode(match));
      offset = match.end;
    }
    if (offset < text.length) fragment.append(document.createTextNode(text.slice(offset)));
    node.replaceWith(fragment);
    changed = true;
  }
  return changed;
}
