/**
 * Which side of their trigger the composer's own menus open on (More
 * controls, the Send options, the @ file picker). Above everywhere in a DAEX
 * window, where the prompt box sits low. The quick prompt pop-up puts the box
 * at the top of its see-through window, so menus above it would be cut off;
 * its boot asks for below. A page has one renderer, so this holds for that
 * window alone and never changes the main window. Menus built on
 * `AnchoredMenu` flip on their own and need nothing from here.
 */
let menusBelow = false;

export function preferComposerMenusBelow(): void {
  menusBelow = true;
}

export function composerMenusOpenBelow(): boolean {
  return menusBelow;
}
