/**
 * Pure helpers shared by ADE's agent-driveable surfaces (the built-in browser
 * and App Control). Everything here must stay dependency-free — no Electron,
 * no node built-ins — so both the Electron-hosted browser service and the
 * Electron-free App Control service (which also runs inside the headless
 * `ade` daemon) can import it.
 */

import type { ComputerUseActionEffect } from "./types/agentObservation";

/** Every observation id starts with this prefix, which handles encode. */
export const AGENT_OBSERVATION_ID_PREFIX = "obs-";

/** Handles look like `obs-<timestamp>-<uuid>:e:<1-based index>`. */
const AGENT_ELEMENT_HANDLE_RE = /^(obs-[^:]+):e:(\d+)$/;

/**
 * Collapse a value into a filesystem-safe path segment. Observation ids and
 * session ids both flow into cache directory names, so this doubles as the
 * validator that keeps a handle from escaping its observation directory.
 */
export function sanitizeObservationPathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160) || "unknown";
}

/** Stable element handle for an observation element index (1-based). */
export function formatObservationElementHandle(observationId: string, index: number): string {
  return `${observationId}:e:${index}`;
}

/**
 * Parse a stable element handle back into its observation id and element
 * index. Returns null for anything that is not a well-formed, path-safe handle.
 */
export function parseObservationElementHandle(
  handle: string,
): { observationId: string; index: number } | null {
  const match = AGENT_ELEMENT_HANDLE_RE.exec(handle.trim());
  if (!match) return null;
  const observationId = match[1] ?? "";
  if (sanitizeObservationPathSegment(observationId) !== observationId) return null;
  const index = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isFinite(index) || index < 1) return null;
  return { observationId, index };
}

/** Clamp a caller-supplied integer into [min, max], falling back to `fallback`. */
export function clampObservationInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, raw));
}

const SHIFT_MODIFIER_BIT = 8;

const KEY_MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  opt: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  super: 4,
  shift: SHIFT_MODIFIER_BIT,
};

type NamedKey = { key: string; code: string; windowsVirtualKeyCode: number; text?: string };

const NAMED_KEYS: Record<string, NamedKey> = {
  // Enter carries `text: "\r"`: Chromium turns a keyDown into the keypress
  // that submits a `<form>` only when the event has text. Without it, Enter
  // into a focused input did nothing.
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  insert: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
  // A modifier pressed on its own (a page that reacts to a bare Shift press).
  shift: { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 },
  control: { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 },
  alt: { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 },
  meta: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 },
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => {
      const name = `F${index + 1}`;
      return [name.toLowerCase(), { key: name, code: name, windowsVirtualKeyCode: 112 + index }];
    }),
  ),
};

/**
 * The CDP `Input.dispatchKeyEvent` payloads (down, then up) for a key name, a
 * single character, or a combination such as `Meta+n`, `Control+Shift+K` or
 * `Cmd+Enter`.
 *
 * Mirrors what a real key press sends, the way Puppeteer does: the down event
 * is `keyDown` with `text` when the key types a character (Enter types `"\r"`)
 * and `rawKeyDown` otherwise, and `modifiers` carries the held keys (Alt 1,
 * Control 2, Meta 4, Shift 8). A modifier other than Shift suppresses the
 * text, so `Meta+n` fires the page's shortcut handler instead of typing "n".
 * Shared by the built-in browser and App Control, so `press Enter` behaves the
 * same in an app as it does on a page.
 *
 * A key inside a native menu accelerator (an Electron `Menu` item's ⌘N) is
 * handled by the OS menu, not the page, and CDP key events do not reach it.
 *
 * Shift changes only a letter's case. For a shifted symbol, pass the symbol
 * itself (`"?"`, `"!"`), not `Shift+/` or `Shift+1`: the helper does not know
 * the keyboard layout. A multi-character name it does not know (for example
 * `PrintScreen`) throws rather than typing its first letter.
 */
export function keyEventsForAgentInput(input: string): {
  down: Record<string, unknown>;
  up: Record<string, unknown>;
} {
  // A single code point (an emoji is two UTF-16 units) is one key, as is.
  const raw = [...input].length === 1 ? input : input.trim();
  // `+` alone, or a trailing `+` ("Shift++"), names the plus key itself.
  const parts = raw.length > 1 ? raw.split(/\+(?!$)/) : [raw];
  let modifiers = 0;
  const keyPart = parts.length > 1 ? parts[parts.length - 1]! : raw;
  for (const part of parts.slice(0, -1)) {
    const bit = KEY_MODIFIER_BITS[part.trim().toLowerCase()];
    if (bit === undefined) throw new Error(`Unknown modifier "${part}" in key "${input}". Use Alt, Control, Meta or Shift.`);
    modifiers |= bit;
  }
  const shift = (modifiers & SHIFT_MODIFIER_BIT) !== 0;
  const typesText = (modifiers & ~SHIFT_MODIFIER_BIT) === 0;

  let base: NamedKey;
  const single = [...keyPart].length === 1;
  const named = keyPart === " " ? NAMED_KEYS.space : single ? undefined : NAMED_KEYS[keyPart.toLowerCase()];
  if (named) {
    base = named;
  } else if (!single) {
    throw new Error(`Unknown key "${keyPart}" in "${input}". Use a single character or a key name such as Enter, Tab, Escape, ArrowUp or F5.`);
  } else {
    const char = keyPart;
    const upper = char.toUpperCase();
    const typed = shift && /^[a-z]$/.test(char) ? upper : char;
    base = {
      key: typed,
      // A symbol's physical key depends on the layout, so it gets no `code`.
      code: /^[a-z]$/i.test(char) ? `Key${upper}` : /^[0-9]$/.test(char) ? `Digit${char}` : "",
      windowsVirtualKeyCode: upper.charCodeAt(0),
      text: typed,
    };
  }
  const common: Record<string, unknown> = {
    key: base.key,
    code: base.code,
    windowsVirtualKeyCode: base.windowsVirtualKeyCode,
    ...(modifiers ? { modifiers } : {}),
  };
  const text = typesText ? base.text : undefined;
  return {
    down: {
      type: text ? "keyDown" : "rawKeyDown",
      ...common,
      ...(text ? { text, unmodifiedText: text } : {}),
    },
    up: { type: "keyUp", ...common },
  };
}

/**
 * In-page element collector. Evaluated through CDP `Runtime.evaluate` in the
 * target page (a browser tab, or an Electron renderer under App Control).
 *
 * It returns a bounded, stably ordered list of interactive elements with
 * `framePath` / `shadowPath` context so a caller can re-locate an element in a
 * later evaluation, plus an optional `locate` mode that resolves, scrolls into
 * view, focuses, selects, or clears a single target.
 */
export const AGENT_DOM_COLLECTOR_FUNCTION = String.raw`
function(inputArg) {
  const input = inputArg && typeof inputArg === "object" ? inputArg : {};
  const locate = input.locate && typeof input.locate === "object" ? input.locate : null;
  if (input.readyState === true && !locate) {
    return { readyState: document.readyState };
  }
  const maxElements = Math.max(1, Math.min(200, Number(input.maxElements) || 80));
  const shouldFocus = input.focus === true;
  const shouldSelect = input.select === true;
  const shouldClear = input.clear === true;
  const editableRequired = input.editableRequired === true;
  const interactiveSelector = [
    "a[href]",
    "button",
    "input",
    "select",
    "textarea",
    "summary",
    "[contenteditable='true']",
    "[role='button']",
    "[role='link']",
    "[role='menuitem']",
    "[role='tab']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='switch']",
    "[tabindex]:not([tabindex='-1'])",
    "[onclick]"
  ].join(",");
  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const lowerText = (value) => normalizeText(value).toLowerCase();
  const arrayEquals = (left, right) => {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((entry, index) => entry === right[index]);
  };
  const numberPath = (value) => Array.isArray(value)
    ? value.map((entry) => Number(entry)).filter((entry) => Number.isFinite(entry) && entry >= 0).map((entry) => Math.floor(entry))
    : null;
  const stringPath = (value) => Array.isArray(value)
    ? value.map((entry) => normalizeText(entry)).filter(Boolean)
    : null;
  const escapeIdent = (value) => {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(String(value));
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  };
  const quoteAttr = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  const selectorFor = (node) => {
    const parts = [];
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 6) {
      let part = current.localName || current.tagName.toLowerCase();
      const testId = current.getAttribute("data-testid")
        || current.getAttribute("data-test-id")
        || current.getAttribute("data-cy");
      if (current.id) {
        part += "#" + escapeIdent(current.id);
        parts.unshift(part);
        break;
      }
      if (testId) {
        part += "[data-testid=\"" + quoteAttr(testId) + "\"]";
        parts.unshift(part);
        break;
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((candidate) => candidate.localName === current.localName);
        if (siblings.length > 1) {
          part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
        }
      }
      parts.unshift(part);
      current = parent;
    }
    return parts.join(" > ");
  };
  const rectFor = (node, ctx) => {
    const rect = node && typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null;
    if (!rect) return null;
    return {
      x: rect.x + ctx.offsetX,
      y: rect.y + ctx.offsetY,
      left: rect.left + ctx.offsetX,
      top: rect.top + ctx.offsetY,
      right: rect.right + ctx.offsetX,
      bottom: rect.bottom + ctx.offsetY,
      width: rect.width,
      height: rect.height
    };
  };
  const isDisplayed = (node, ctx) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE || typeof node.getBoundingClientRect !== "function") return false;
    const rect = rectFor(node, ctx);
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    // Inert content takes no input: a click aimed at it lands on whatever is
    // drawn over it (a panel kept mounted behind the one on screen).
    if (typeof node.closest === "function" && node.closest("[inert]")) return false;
    const style = (ctx.win || window).getComputedStyle(node);
    if (!style || style.display === "none" || style.visibility === "hidden") return false;
    if (style.pointerEvents === "none") return false;
    return Number(style.opacity || "1") > 0.01;
  };
  const intersectsViewport = (node, ctx) => {
    const rect = rectFor(node, ctx);
    if (!rect) return false;
    return rect.right >= 0 && rect.bottom >= 0 && rect.left <= window.innerWidth && rect.top <= window.innerHeight;
  };
  // Whether input sent at the element's center lands on it: the center is in
  // the window, and the topmost element there is this one or inside it. An
  // element can intersect the window and still miss this: only its edge shows,
  // or a scrolling list clips it, or something covers it. A click at its
  // center then hits whatever is there instead.
  const centerReachable = (node, ctx) => {
    const rect = rectFor(node, ctx);
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
    const local = node.getBoundingClientRect();
    const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
    const hitter = root && typeof root.elementFromPoint === "function" ? root : node.ownerDocument;
    if (!hitter || typeof hitter.elementFromPoint !== "function") return true;
    const hit = hitter.elementFromPoint(local.x + local.width / 2, local.y + local.height / 2);
    return Boolean(hit) && (hit === node || node.contains(hit));
  };
  const labelledByText = (node) => {
    const ids = normalizeText(node.getAttribute("aria-labelledby"));
    if (!ids) return "";
    const doc = node.ownerDocument || document;
    return ids
      .split(/\s+/)
      .map((id) => normalizeText(doc.getElementById(id)?.textContent))
      .filter(Boolean)
      .join(" ");
  };
  const labelFor = (node) => {
    const id = node.getAttribute("id");
    const doc = node.ownerDocument || document;
    const explicitLabel = id
      ? normalizeText(doc.querySelector("label[for=\"" + quoteAttr(id) + "\"]")?.textContent)
      : "";
    const implicitLabel = normalizeText(node.closest("label")?.textContent);
    return normalizeText(
      node.getAttribute("aria-label")
      || labelledByText(node)
      || explicitLabel
      || implicitLabel
      || node.getAttribute("placeholder")
      || node.getAttribute("title")
      || node.getAttribute("alt")
      || node.getAttribute("name")
      || node.innerText
      || node.textContent
    ).slice(0, 300) || null;
  };
  const testIdFor = (node) => node.getAttribute("data-testid")
    || node.getAttribute("data-test-id")
    || node.getAttribute("data-cy")
    || null;
  const valueFor = (node) => {
    const tag = node && node.tagName ? node.tagName.toLowerCase() : "";
    if (tag !== "input" && tag !== "textarea" && tag !== "select") return null;
    if (tag === "input" && String(node.type || "").toLowerCase() === "password") return null;
    // Never a value ADE filled from Passwords (even once a "show password"
    // toggle makes it a text field), a one-time code or a card number.
    if (node.hasAttribute && node.hasAttribute("data-ade-vault-filled")) return null;
    const autocomplete = String(node.getAttribute && node.getAttribute("autocomplete") || "").toLowerCase();
    if (/(^|\s)(current-password|new-password|one-time-code|cc-number|cc-csc)(\s|$)/.test(autocomplete)) return null;
    return String(node.value || "").slice(0, 300) || null;
  };
  const disabledFor = (node) => "disabled" in node ? Boolean(node.disabled) : null;
  const describe = (node, index, ctx) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    const rect = rectFor(node, ctx);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const text = normalizeText(node.innerText || node.textContent).slice(0, 300) || null;
    const label = labelFor(node);
    const tagName = node.tagName ? node.tagName.toLowerCase() : null;
    return {
      index,
      framePath: ctx.framePath.length ? ctx.framePath : undefined,
      shadowPath: ctx.shadowPath.length ? ctx.shadowPath : undefined,
      tagName,
      role: node.getAttribute("role"),
      label,
      text,
      value: valueFor(node),
      placeholder: normalizeText(node.getAttribute("placeholder")).slice(0, 300) || null,
      selector: selectorFor(node),
      testId: testIdFor(node),
      href: tagName === "a" ? node.href : null,
      disabled: disabledFor(node),
      frame: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    };
  };
  const actionableElement = (node) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    return node.matches(interactiveSelector) ? node : node.closest(interactiveSelector) || node;
  };
  // The deepest focused element, through open shadow roots and same-origin
  // frames, as a short key. The action-effect check only asks whether focus
  // moved, so this names the element; it does not describe it.
  const focusKeyNow = () => {
    let node = document.activeElement;
    for (let depth = 0; node && depth < 8; depth += 1) {
      if (node.shadowRoot && node.shadowRoot.activeElement) {
        node = node.shadowRoot.activeElement;
        continue;
      }
      const tag = node.tagName ? node.tagName.toLowerCase() : "";
      if (tag === "iframe" || tag === "frame") {
        let inner = null;
        try {
          inner = node.contentDocument ? node.contentDocument.activeElement : null;
        } catch {
          inner = null;
        }
        if (inner && inner !== node.contentDocument.body) {
          node = inner;
          continue;
        }
      }
      break;
    }
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    const doc = node.ownerDocument || document;
    if (node === doc.body || node === doc.documentElement) return null;
    return [
      node.tagName.toLowerCase(),
      node.getAttribute("role") || "",
      node.getAttribute("name") || "",
      normalizeText(node.getAttribute("aria-label")).slice(0, 80),
      selectorFor(node)
    ].join("|");
  };
  const contexts = [];
  const collectContexts = (root, doc, win, offsetX, offsetY, framePath, shadowPath, depth) => {
    if (!root || typeof root.querySelectorAll !== "function" || depth > 4) return;
    const ctx = { root, doc, win, offsetX, offsetY, framePath, shadowPath };
    contexts.push(ctx);
    for (const host of Array.from(root.querySelectorAll("*"))) {
      if (host.shadowRoot) {
        collectContexts(host.shadowRoot, host.ownerDocument || doc, win, offsetX, offsetY, framePath, shadowPath.concat(selectorFor(host)), depth + 1);
      }
    }
    const frames = Array.from(root.querySelectorAll("iframe,frame,webview"));
    frames.forEach((frameElement, index) => {
      let childDocument = null;
      try {
        childDocument = frameElement.contentDocument;
      } catch {
        childDocument = null;
      }
      if (!childDocument || !childDocument.documentElement) return;
      if (!isDisplayed(frameElement, ctx) || !intersectsViewport(frameElement, ctx)) return;
      const frameRect = rectFor(frameElement, ctx);
      if (!frameRect) return;
      collectContexts(
        childDocument,
        childDocument,
        childDocument.defaultView || win,
        frameRect.x,
        frameRect.y,
        framePath.concat(index),
        shadowPath,
        depth + 1
      );
    });
  };
  collectContexts(document, document, window, 0, 0, [], [], 0);
  const locateFramePath = locate ? numberPath(locate.framePath) : null;
  const locateShadowPath = locate ? stringPath(locate.shadowPath) : null;
  const contextMatches = (ctx) => {
    if (locateFramePath && !arrayEquals(ctx.framePath, locateFramePath)) return false;
    if (locateShadowPath && !arrayEquals(ctx.shadowPath, locateShadowPath)) return false;
    return true;
  };
  const stableElements = () => {
    const seen = new Set();
    const elements = [];
    for (const ctx of contexts) {
      for (const raw of Array.from(ctx.root.querySelectorAll(interactiveSelector))) {
        const node = actionableElement(raw);
        if (!node || seen.has(node) || !isDisplayed(node, ctx)) continue;
        const rect = rectFor(node, ctx);
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) continue;
        seen.add(node);
        elements.push({ node, ctx, rect });
      }
    }
    elements.sort((a, b) => {
      const ar = a.rect;
      const br = b.rect;
      if (!ar || !br) return 0;
      return ar.top - br.top || ar.left - br.left || ar.width * ar.height - br.width * br.height;
    });
    return elements;
  };
  const stable = stableElements();
  const elements = stable
    .slice(0, maxElements)
    .map((entry, index) => describe(entry.node, index + 1, entry.ctx))
    .filter(Boolean);
  // The page's visible text, hashed. The element list holds only interactive
  // elements, so a click that changes a heading or a status line ("Count: 1")
  // would otherwise read as no effect. Capped so a huge page stays cheap.
  const textKeyNow = () => {
    const body = document.body;
    const text = body ? String(body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 20000) : "";
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16) + ":" + text.length;
  };
  const snapshot = {
    url: location.href,
    title: document.title,
    capturedAt: new Date().toISOString(),
    viewport: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
    scroll: { x: window.scrollX, y: window.scrollY },
    elementCount: stable.length,
    elements,
    focusKey: focusKeyNow(),
    textKey: textKeyNow()
  };

  const findBySelector = (selector) => {
    let invalidSelector = false;
    for (const ctx of contexts) {
      if (!contextMatches(ctx)) continue;
      try {
        const found = ctx.root.querySelector(selector);
        if (found) return { node: actionableElement(found), ctx };
      } catch (error) {
        invalidSelector = true;
      }
    }
    return invalidSelector ? { error: "Invalid element selector: " + String(selector) } : null;
  };
  const findByTestId = (testId) => {
    const quoted = quoteAttr(testId);
    const selector = "[data-testid=\"" + quoted + "\"],[data-test-id=\"" + quoted + "\"],[data-cy=\"" + quoted + "\"]";
    for (const ctx of contexts) {
      if (!contextMatches(ctx)) continue;
      const found = ctx.root.querySelector(selector);
      if (found) return { node: actionableElement(found), ctx };
    }
    return null;
  };
  // The text a node shows, without what sits in an inert subtree inside it.
  // innerText and textContent both include inert text, so a container holding
  // a hidden panel would otherwise "contain" that panel's labels.
  const hasInertInside = (node) => typeof node.querySelector === "function" && Boolean(node.querySelector("[inert]"));
  const textOutsideInert = (node) => {
    const doc = node.ownerDocument || document;
    const walker = doc.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (current) => current.nodeType === Node.ELEMENT_NODE && current.hasAttribute("inert")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
    });
    const view = doc.defaultView || window;
    const parts = [];
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if (current.nodeType === Node.TEXT_NODE) {
        parts.push(current.textContent || "");
      } else if (current.tagName === "BR") {
        parts.push(" ");
      } else if (!String(view.getComputedStyle(current).display || "inline").startsWith("inline")) {
        // A block starts a new line where it renders, as innerText reads it.
        parts.push(" ");
      }
    }
    // Inline pieces join with nothing between them, as they render: a word
    // split by inline markup ("Re<b>start</b>") stays one word, while a <br>
    // or a block break still separates words.
    return parts.join("");
  };
  // What a control declares as its name, not the text of what it contains.
  const declaredText = (node) => {
    const id = node.getAttribute("id");
    const doc = node.ownerDocument || document;
    return lowerText([
      node.getAttribute("aria-label"),
      labelledByText(node),
      id ? doc.querySelector("label[for=\"" + quoteAttr(id) + "\"]")?.textContent : null,
      node.closest("label")?.textContent,
      node.getAttribute("placeholder"),
      node.getAttribute("title"),
      node.getAttribute("alt"),
      node.getAttribute("name"),
      valueFor(node)
    ].filter(Boolean).join(" "));
  };
  const searchableText = (node) => lowerText([
    labelFor(node),
    node.getAttribute("placeholder"),
    node.getAttribute("title"),
    node.getAttribute("alt"),
    node.getAttribute("name"),
    node.innerText,
    node.textContent,
    valueFor(node)
  ].filter(Boolean).join(" "));
  // Text matched by the cheap read above, confirmed without inert content.
  // Checked only after a match, so a wait loop's scan stays one pass.
  // Same shape as searchableText (name, then the text twice), so an exact
  // match means the same thing on both paths.
  const searchableTextShown = (node) => {
    if (!hasInertInside(node)) return searchableText(node);
    const shown = textOutsideInert(node);
    return lowerText([declaredText(node) || shown, shown, shown].join(" "));
  };
  // Interactive controls plus the clickable roles a text match must reach when
  // the text sits inside a row rather than a form control. A listbox option is
  // clickable but is not in interactiveSelector (its tabindex is -1), so
  // without these a --text-match "lane name" resolved to the list container
  // whose combined text merely included the string, and the click landed on
  // whatever row sat under the container's center.
  const clickableSelector = interactiveSelector
    + ",[role='option'],[role='row'],[role='treeitem'],[role='gridcell'],[role='menuitemcheckbox'],[role='menuitemradio']";
  const ownText = (node) => lowerText(node.innerText || node.textContent || "");
  const ownTextShown = (node) => hasInertInside(node) ? lowerText(textOutsideInert(node)) : ownText(node);
  const elementDepth = (node) => {
    let depth = 0;
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  };
  const elementArea = (node, ctx) => {
    const rect = rectFor(node, ctx);
    return rect ? Math.max(1, rect.width * rect.height) : Number.MAX_SAFE_INTEGER;
  };
  // The closest ancestor a pointer could actually click: an interactive control
  // or clickable role, else the outermost element the app styles as a pointer
  // target. Cursor is inherited, so every span inside a clickable row reports
  // pointer; the outermost such ancestor is the row that set it, and the
  // semantic selector is preferred over it.
  const closestClickable = (node, ctx) => {
    let current = node;
    let cursorMatch = null;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      if (current.matches(clickableSelector)) return current;
      const style = (ctx.win || window).getComputedStyle(current);
      if (style && style.cursor === "pointer") cursorMatch = current;
      if (current === ctx.root || current === document.body || current === document.documentElement) break;
      current = current.parentElement;
    }
    return cursorMatch;
  };
  // Exact match wins; then the smaller own text (a row beats the list holding
  // it); then the smaller box; then the deeper element.
  const betterTextMatch = (candidate, incumbent) => {
    if (candidate.exact !== incumbent.exact) return candidate.exact;
    if (candidate.length !== incumbent.length) return candidate.length < incumbent.length;
    if (candidate.area !== incumbent.area) return candidate.area < incumbent.area;
    return candidate.depth > incumbent.depth;
  };
  const findByText = (text) => {
    const needle = lowerText(text);
    if (!needle) return null;
    const candidates = [];
    const seen = new Set();
    for (const ctx of contexts) {
      if (!contextMatches(ctx)) continue;
      for (const raw of Array.from(ctx.root.querySelectorAll(clickableSelector))) {
        if (!raw || seen.has(raw) || !isDisplayed(raw, ctx)) continue;
        seen.add(raw);
        candidates.push({ node: raw, ctx });
      }
    }
    // One pass over the controls: the most specific exact match wins, and the
    // smallest control whose combined text merely includes the needle is the
    // bound for the text search below.
    let exactBest = null;
    let includesBest = null;
    for (const entry of candidates) {
      if (!searchableText(entry.node).includes(needle)) continue;
      const hay = searchableTextShown(entry.node);
      if (!hay.includes(needle)) continue;
      const score = {
        exact: hay === needle,
        length: ownText(entry.node).length,
        depth: elementDepth(entry.node),
        area: elementArea(entry.node, entry.ctx),
      };
      if (score.exact) {
        if (!exactBest || betterTextMatch(score, exactBest.score)) exactBest = { entry, score };
      } else if (!includesBest || betterTextMatch(score, includesBest.score)) {
        includesBest = { entry, score };
      }
    }
    if (exactBest) return exactBest.entry;
    // The smallest visible element whose own text carries the needle, then the
    // closest clickable ancestor of that text. When a control already includes
    // the needle, scan only that control's subtree: a wait loop polls this
    // every 250 ms and must not re-walk the whole document each time. The row
    // case lands here -- the lane name sits in a span inside a clickable
    // role=option row within the list container.
    const smallestShownText = (roots) => {
      let best = null;
      for (const root of roots) {
        const scoped = root.node instanceof Document
          ? root.node.querySelectorAll("body *")
          : root.node.querySelectorAll("*");
        const nodes = [root.node, ...Array.from(scoped)];
        for (const node of nodes) {
          if (!(node instanceof Element) || !isDisplayed(node, root.ctx)) continue;
          if (!ownText(node).includes(needle)) continue;
          const value = ownTextShown(node);
          if (!value.includes(needle)) continue;
          const depth = elementDepth(node);
          if (!best || value.length < best.length || (value.length === best.length && depth > best.depth)) {
            best = { node, ctx: root.ctx, length: value.length, depth };
          }
        }
      }
      return best;
    };
    const wholePage = () => contexts.map((ctx) => ({ node: ctx.root, ctx }));
    let textBest = smallestShownText(includesBest
      ? [{ node: includesBest.entry.node, ctx: includesBest.entry.ctx }]
      : wholePage());
    if (textBest) {
      const clickable = closestClickable(textBest.node, textBest.ctx);
      if (clickable) return { node: clickable, ctx: textBest.ctx };
    }
    if (includesBest && !textBest) {
      // No shown text in the control carries the needle: it matched on text
      // nobody can see (display:none content). Its own declared name (an icon
      // button's aria-label) still counts. Anything else would put a click at
      // its center, on whatever happens to be there; look for the text where
      // it is shown instead.
      if (declaredText(includesBest.entry.node).includes(needle)) return includesBest.entry;
      textBest = smallestShownText(wholePage());
      if (textBest) {
        const clickable = closestClickable(textBest.node, textBest.ctx);
        if (clickable) return { node: clickable, ctx: textBest.ctx };
      }
    } else if (includesBest) {
      return includesBest.entry;
    }
    // A heading or status line ("Count: 3") that a wait or an assert must find.
    return textBest ? { node: textBest.node, ctx: textBest.ctx } : null;
  };
  const targetFromLocate = () => {
    if (!locate) return null;
    if (typeof locate.selector === "string" && locate.selector.trim()) return findBySelector(locate.selector.trim());
    if (typeof locate.testId === "string" && locate.testId.trim()) return findByTestId(locate.testId.trim());
    if (typeof locate.text === "string" && locate.text.trim()) return findByText(locate.text.trim());
    if (Number.isFinite(Number(locate.elementIndex))) {
      const index = Math.max(1, Math.floor(Number(locate.elementIndex)));
      const entry = stable[index - 1];
      if (!entry) return { error: "No element exists at index " + index + "." };
      return entry;
    }
    return null;
  };
  const rawTarget = targetFromLocate();
  if (rawTarget && rawTarget.error) return { snapshot, target: null, error: rawTarget.error };
  let target = rawTarget && rawTarget.node && rawTarget.node.nodeType === Node.ELEMENT_NODE ? rawTarget.node : null;
  const targetContext = rawTarget && rawTarget.ctx ? rawTarget.ctx : contexts[0];
  let scrolledIntoView = false;
  // An action (a locate that focuses) also scrolls a target whose center it
  // cannot reach; a wait or an assert only reads, so only a target fully out
  // of the window moves for it, as before. "instant", because a smooth-scroll
  // container would still be moving when the point is read below.
  if (
    target
    && typeof target.scrollIntoView === "function"
    && (!intersectsViewport(target, targetContext) || (shouldFocus && !centerReachable(target, targetContext)))
  ) {
    target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    scrolledIntoView = true;
  }
  if (target && !isDisplayed(target, targetContext)) target = null;
  if (target && shouldFocus) {
    const tagName = target.tagName ? target.tagName.toLowerCase() : "";
    const editable = target.isContentEditable
      || tagName === "input"
      || tagName === "textarea"
      || tagName === "select";
    const readOnly = "readOnly" in target ? Boolean(target.readOnly) : false;
    const disabled = "disabled" in target ? Boolean(target.disabled) : false;
    if (editableRequired && (!editable || readOnly || disabled)) {
      return { snapshot, target: null, error: "Matching element is not editable." };
    }
    if (typeof target.focus === "function") target.focus({ preventScroll: true });
    if (shouldSelect && typeof target.select === "function") target.select();
    if (shouldClear) {
      if ("value" in target) {
        target.value = "";
        target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (target.isContentEditable) {
        target.textContent = "";
        target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
      }
    }
  }
  const describedTarget = target ? describe(target, 0, targetContext) : null;
  return {
    readyState: document.readyState,
    snapshot,
    target: describedTarget,
    // What the locate itself did before any input was sent: it may have
    // focused the target and scrolled it into view. The action-effect check
    // reads these so neither counts as the action's effect.
    focusKeyAfterLocate: locate ? focusKeyNow() : undefined,
    scrolledIntoView,
    // After any scroll: false when input at the target's center would still
    // miss it, so a click there cannot be called a hit.
    targetReachable: describedTarget ? centerReachable(target, targetContext) : undefined,
    error: locate && !describedTarget ? "No matching element was found." : null
  };
}
`;

/**
 * Numbered element-map overlay. Painted just before a screenshot so an agent
 * can point at "element 12" instead of guessing coordinates, then removed
 * again with `{ clear: true }`.
 */
export const AGENT_ELEMENT_MAP_OVERLAY_FUNCTION = String.raw`
function(inputArg) {
  const input = inputArg && typeof inputArg === "object" ? inputArg : {};
  const overlayId = "__ade_agent_element_map_overlay__";
  const existing = document.getElementById(overlayId);
  if (existing) existing.remove();
  if (input.clear === true) return { ok: true, cleared: true };
  const elements = Array.isArray(input.elements) ? input.elements : [];
  if (!elements.length || !document.body) return { ok: true, count: 0 };
  const root = document.createElement("div");
  root.id = overlayId;
  root.setAttribute("aria-hidden", "true");
  Object.assign(root.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483647",
    pointerEvents: "none",
    font: "12px/1.2 -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
    color: "#f8fafc",
  });
  const viewportWidth = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1);
  const viewportHeight = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  let count = 0;
  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const frame = element.frame && typeof element.frame === "object" ? element.frame : {};
    const x = clamp(number(frame.x), 0, viewportWidth);
    const y = clamp(number(frame.y), 0, viewportHeight);
    const right = clamp(number(frame.x) + number(frame.width), 0, viewportWidth);
    const bottom = clamp(number(frame.y) + number(frame.height), 0, viewportHeight);
    const width = Math.max(1, right - x);
    const height = Math.max(1, bottom - y);
    if (width <= 1 || height <= 1) continue;
    const index = String(element.index || count + 1);
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "fixed",
      left: x + "px",
      top: y + "px",
      width: width + "px",
      height: height + "px",
      zIndex: "1",
      boxSizing: "border-box",
      border: "2px solid #0ea5e9",
      background: "rgba(14, 165, 233, 0.12)",
      boxShadow: "0 0 0 1px rgba(15, 23, 42, 0.88), 0 0 0 4px rgba(14, 165, 233, 0.18)",
      borderRadius: "4px",
    });
    const label = document.createElement("div");
    label.textContent = index;
    Object.assign(label.style, {
      position: "fixed",
      left: clamp(x, 0, viewportWidth - 28) + "px",
      top: clamp(y - 18, 0, viewportHeight - 18) + "px",
      zIndex: "2",
      minWidth: "18px",
      height: "18px",
      padding: "0 5px",
      boxSizing: "border-box",
      borderRadius: "9px",
      background: "#0284c7",
      color: "white",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontWeight: "700",
      letterSpacing: "0",
      boxShadow: "0 1px 5px rgba(15, 23, 42, 0.5)",
    });
    root.appendChild(box);
    root.appendChild(label);
    count += 1;
  }
  document.body.appendChild(root);
  return { ok: true, count };
}
`;

/* ── Action effect ─────────────────────────────────────────────────────── */

/**
 * One side of an action, reduced to what "did anything change" needs.
 *
 * Built from state a surface already holds — a DOM snapshot, an accessibility
 * observation, a frame hash — so taking one costs a string join, never a
 * screenshot. A field left `undefined` means "this surface cannot see it", and
 * the comparison skips it instead of calling a missing value a change.
 */
export type AgentEffectFingerprint = {
  url?: string | null;
  title?: string | null;
  /** The window list as one string, e.g. "12:Notes — Draft|14:Safari". */
  windows?: string | null;
  focus?: string | null;
  scroll?: string | null;
  /** A hash of the page's visible text (DOM surfaces). */
  text?: string | null;
  /** Elements found before any cap trimmed the list. */
  elementCount?: number | null;
  /** One key per listed element, in walk order. */
  elements?: AgentEffectElementKey[] | null;
  /** True when `elements` is only the start of a longer list. */
  truncated?: boolean;
  /** Pixel-only surfaces: a hash of the frame bytes. */
  frameHash?: string | null;
};

/**
 * What an element says (`content`) and where it sits (`layout`), each hashed,
 * plus a short readable `name` (role and label) that the effect reason quotes.
 */
export type AgentEffectElementKey = { content: string; layout: string; name?: string };

/** Frames compare on a 4-point grid: sub-pixel layout jitter is not a change. */
const EFFECT_FRAME_GRID = 4;

/**
 * Roles whose value moves on its own (a spinner, a progress bar, a clock).
 * Their value is left out of the key so a busy indicator does not read as the
 * action's effect.
 */
const VOLATILE_VALUE_ROLES = new Set([
  "progressbar",
  "meter",
  "timer",
  "marquee",
  "axprogressindicator",
  "axbusyindicator",
  "axlevelindicator",
]);

/** FNV-1a, 32-bit, as hex. Deterministic and dependency-free; not a security hash. */
export function hashEffectString(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const effectText = (value: string | null | undefined): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : "";

const onEffectGrid = (value: number): number =>
  Number.isFinite(value) ? Math.round(value / EFFECT_FRAME_GRID) * EFFECT_FRAME_GRID : 0;

/** The stable key for one element: role, label, value, text, and a rounded frame. */
export function agentEffectElementKey(element: {
  role?: string | null;
  label?: string | null;
  value?: string | null;
  text?: string | null;
  disabled?: boolean | null;
  frame?: { x: number; y: number; width: number; height: number } | null;
}): AgentEffectElementKey {
  const role = effectText(element.role);
  const value = VOLATILE_VALUE_ROLES.has(role.toLowerCase()) ? "" : effectText(element.value);
  const frame = element.frame;
  const label = effectText(element.label) || effectText(element.text).slice(0, 40);
  return {
    name: label ? `${role} "${label.slice(0, 40)}"` : role,
    content: hashEffectString(
      [role, effectText(element.label), value, effectText(element.text), element.disabled === true ? "d" : ""].join("\u0000"),
    ),
    layout: frame
      ? hashEffectString([frame.x, frame.y, frame.width, frame.height].map(onEffectGrid).join(","))
      : "",
  };
}

/**
 * Which elements differ between two lists, as a multiset: a list that only
 * reordered is unchanged, and one that swapped an element counts it once.
 * When either list was capped, only the shared prefix is compared; the totals
 * are compared separately through `elementCount`.
 */
function diffEffectElements(
  before: AgentEffectFingerprint,
  after: AgentEffectFingerprint,
  ignoreLayout: boolean,
): { added: AgentEffectElementKey[]; removed: AgentEffectElementKey[] } {
  if (!before.elements || !after.elements) return { added: [], removed: [] };
  const capped = before.truncated === true || after.truncated === true;
  const length = Math.min(before.elements.length, after.elements.length);
  const left = capped ? before.elements.slice(0, length) : before.elements;
  const right = capped ? after.elements.slice(0, length) : after.elements;
  const keyOf = (entry: AgentEffectElementKey): string =>
    ignoreLayout ? entry.content : `${entry.content}@${entry.layout}`;
  const remaining = new Map<string, AgentEffectElementKey[]>();
  for (const entry of left) {
    const key = keyOf(entry);
    remaining.set(key, [...(remaining.get(key) ?? []), entry]);
  }
  const added: AgentEffectElementKey[] = [];
  for (const entry of right) {
    const key = keyOf(entry);
    const pool = remaining.get(key);
    if (pool && pool.length > 0) pool.pop();
    else added.push(entry);
  }
  const removed = [...remaining.values()].flat();
  return { added, removed };
}

/** Up to three quoted names, then "and N more". */
function nameSome(names: string[]): string {
  const unique = [...new Set(names.filter(Boolean))];
  const shown = unique.slice(0, 3).join(", ");
  return unique.length > 3 ? `${shown} and ${unique.length - 3} more` : shown;
}

/**
 * One readable sentence for an element diff. An element whose name is on both
 * sides changed in place (its value, state or position); the rest appeared or
 * went away. The sentence names them, so an agent can tell a menu that opened
 * from the text it typed.
 */
function describeElementDiff(added: AgentEffectElementKey[], removed: AgentEffectElementKey[]): string {
  const removedNames = removed.map((entry) => entry.name ?? "");
  const changed: string[] = [];
  const appeared: string[] = [];
  for (const entry of added) {
    const name = entry.name ?? "";
    const match = name ? removedNames.indexOf(name) : -1;
    if (match >= 0) {
      changed.push(name);
      removedNames.splice(match, 1);
    } else {
      appeared.push(name);
    }
  }
  const gone = removedNames;
  const parts: string[] = [];
  const count = (list: string[], one: string, many: string): string =>
    list.length === 1 ? one : `${list.length} ${many}`;
  if (changed.length) parts.push(`${count(changed, "1 element", "elements")} changed (${nameSome(changed)})`);
  if (appeared.length) parts.push(`${count(appeared, "1 element", "elements")} appeared (${nameSome(appeared)})`);
  if (gone.length) parts.push(`${count(gone, "1 element", "elements")} went away (${nameSome(gone)})`);
  return parts.join("; ").replace(/ \(\)/g, "");
}

/**
 * Compare the state before an action with the state after it.
 *
 * Returns the first difference in a fixed order — URL, title, windows, scroll,
 * elements, element count, focus, frame — as one plain sentence, so the answer
 * is deterministic for the same pair. `ignoreLayout` drops scroll and frames:
 * set it when ADE itself scrolled the target into view before acting.
 */
export function compareAgentEffectFingerprints(
  before: AgentEffectFingerprint | null | undefined,
  after: AgentEffectFingerprint | null | undefined,
  options: { ignoreLayout?: boolean; missingReason?: string } = {},
): ComputerUseActionEffect {
  if (!before || !after) {
    return {
      status: "not_checked",
      reason: options.missingReason ?? "DAEX had no earlier state to compare with",
    };
  }
  const ignoreLayout = options.ignoreLayout === true;
  const differs = (left: unknown, right: unknown): boolean =>
    left !== undefined && right !== undefined && (left ?? null) !== (right ?? null);
  const observed = (reason: string): ComputerUseActionEffect => ({ status: "observed", reason });
  if (differs(before.url, after.url)) return observed("the URL changed");
  if (differs(before.title, after.title)) return observed("the title changed");
  if (differs(before.windows, after.windows)) return observed("a window opened, closed or changed title");
  if (!ignoreLayout && differs(before.scroll, after.scroll)) return observed("the view scrolled");
  const diff = diffEffectElements(before, after, ignoreLayout);
  if (diff.added.length > 0 || diff.removed.length > 0) {
    return observed(describeElementDiff(diff.added, diff.removed));
  }
  if (differs(before.elementCount, after.elementCount)) {
    return observed(`the element count changed from ${before.elementCount ?? 0} to ${after.elementCount ?? 0}`);
  }
  if (differs(before.text, after.text)) return observed("the page text changed");
  if (differs(before.focus, after.focus)) return observed("the focused element changed");
  if (differs(before.frameHash, after.frameHash)) return observed("the screen image changed");
  return { status: "unconfirmed", reason: "nothing on screen changed" };
}

/** The answer for an action that compared nothing, with the reason. */
export function notCheckedEffect(reason: string): ComputerUseActionEffect {
  return { status: "not_checked", reason };
}
