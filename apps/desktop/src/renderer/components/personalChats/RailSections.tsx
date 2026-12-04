import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { layoutRailSections, RAIL_SECTION_HEADER_PX } from "./railSectionLayout";

export type RailSection = {
  id: string;
  label: string;
  /** Right side of the header: how many rows, and what waits in them. */
  aside?: ReactNode;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
};

/** A section's row count, in its header. */
export function RailCount({ value }: { value: number }) {
  return <span className="shrink-0 font-sans text-[11px] font-normal tabular-nums text-muted-fg/50">{value}</span>;
}

const NONE_COLLAPSED: ReadonlySet<string> = new Set();
const COLLAPSED_KEY = "ade.bots.railCollapsed.v1";
/** The glide after a click, and the moment after it when rows may move without one again. */
const GLIDE_MS = 240;

function readCollapsed(): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * The rail's sections (Scouts, Chats): each header stays on screen, each list
 * scrolls on its own, and a collapsed section drops to the bottom
 * (`layoutRailSections`). Sections glide only after a click, so a list that
 * loads or grows never animates. `showAll` (a search) opens every section, so
 * no match hides, and keeps the person's choice for after it.
 */
export function RailSections({ sections, showAll = false }: { sections: readonly RailSection[]; showAll?: boolean }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const contentRefs = useRef(new Map<string, HTMLDivElement>());
  const [chosen, setChosen] = useState(readCollapsed);
  const collapsed = showAll ? NONE_COLLAPSED : chosen;
  const [gliding, setGliding] = useState(false);
  const [measured, setMeasured] = useState<{ height: number; content: Record<string, number> }>({ height: 0, content: {} });
  const ids = sections.map((section) => section.id).join(" ");

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const measure = () => {
      const height = host.clientHeight;
      const content = Object.fromEntries([...contentRefs.current].map(([id, node]) => [id, node.offsetHeight]));
      setMeasured((previous) => (
        previous.height === height
        && Object.keys(content).length === Object.keys(previous.content).length
        && Object.entries(content).every(([id, value]) => previous.content[id] === value)
          ? previous
          : { height, content }
      ));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    for (const node of contentRefs.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [ids]);

  useLayoutEffect(() => {
    if (!gliding) return undefined;
    const timer = window.setTimeout(() => setGliding(false), GLIDE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [collapsed, gliding]);

  const toggle = (id: string) => {
    if (showAll) return;
    const next = new Set(collapsed);
    if (!next.delete(id)) next.add(id);
    setGliding(true);
    setChosen(next);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      // Storage full or off: the choice lasts this visit only.
    }
  };

  const boxes = layoutRailSections(
    measured.height,
    sections.map((section) => ({ collapsed: collapsed.has(section.id), contentHeight: measured.content[section.id] ?? 0 })),
  );

  return (
    <div ref={hostRef} className="relative min-h-0 flex-1 overflow-hidden" data-testid="rail-sections">
      {sections.map((section, index) => {
        const isCollapsed = collapsed.has(section.id);
        const box = boxes[index]!;
        return (
          <section
            key={section.id}
            aria-label={section.label}
            data-section={section.id}
            data-collapsed={isCollapsed ? "true" : undefined}
            className={cn(
              "absolute inset-x-0 top-0 flex flex-col overflow-hidden",
              box.top > 0 && "border-t border-fg/[0.06]",
              gliding && "transition-[transform,height] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            )}
            style={{ transform: `translateY(${box.top}px)`, height: box.height, transitionDuration: gliding ? `${GLIDE_MS}ms` : undefined }}
          >
            <button
              type="button"
              onClick={() => toggle(section.id)}
              aria-expanded={!isCollapsed}
              className="group/head flex w-full shrink-0 items-center gap-1.5 px-3 text-left font-sans text-[12px] font-medium text-fg/70 outline-none transition-colors hover:text-fg focus-visible:text-fg focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-fg)_30%,transparent)]"
              style={{ height: RAIL_SECTION_HEADER_PX - 1 }}
            >
              <CaretDown
                size={10}
                weight="bold"
                aria-hidden
                className={cn("shrink-0 text-muted-fg/55 transition-transform duration-200 motion-reduce:transition-none", isCollapsed && "-rotate-90")}
              />
              <span className="min-w-0 flex-1 truncate">{section.label}</span>
              {section.aside}
            </button>
            <div
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2"
              // Out of the tab order once it has dropped, still drawn while it does.
              style={{ visibility: isCollapsed && !gliding ? "hidden" : undefined }}
              onKeyDown={section.onKeyDown}
            >
              <div
                ref={(node) => {
                  if (node) contentRefs.current.set(section.id, node);
                  else contentRefs.current.delete(section.id);
                }}
                className="pb-2"
              >
                {section.children}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
