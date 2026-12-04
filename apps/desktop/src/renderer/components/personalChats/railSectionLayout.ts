/**
 * Where each section of the rail sits. Every header is always on screen:
 *
 * - Open sections stack from the top and share the room. One that needs less
 *   than its share takes only what it needs; the rest goes to the others, and
 *   a section longer than its room scrolls on its own.
 * - A collapsed section drops to the bottom, as its header alone.
 */
export const RAIL_SECTION_HEADER_PX = 34;

export type RailSectionBox = { top: number; height: number };

export function layoutRailSections(
  height: number,
  sections: ReadonlyArray<{ collapsed: boolean; contentHeight: number }>,
): RailSectionBox[] {
  const open = sections.filter((section) => !section.collapsed);
  const bodies = new Map(open.map((section) => [section, 0]));
  let room = Math.max(0, height - sections.length * RAIL_SECTION_HEADER_PX);
  // Shortest first: what it leaves over is shared by the longer ones.
  const byLength = [...open].sort((left, right) => left.contentHeight - right.contentHeight);
  byLength.forEach((section, index) => {
    const body = Math.min(section.contentHeight, Math.floor(room / (open.length - index)));
    bodies.set(section, body);
    room -= body;
  });
  // The last open section fills what is left.
  const last = open.at(-1);
  if (last) bodies.set(last, bodies.get(last)! + room);
  let top = 0;
  let dockTop = height - sections.filter((section) => section.collapsed).length * RAIL_SECTION_HEADER_PX;
  return sections.map((section) => {
    if (section.collapsed) {
      const box = { top: dockTop, height: RAIL_SECTION_HEADER_PX };
      dockTop += RAIL_SECTION_HEADER_PX;
      return box;
    }
    const box = { top, height: RAIL_SECTION_HEADER_PX + (bodies.get(section) ?? 0) };
    top += box.height;
    return box;
  });
}
