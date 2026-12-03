/**
 * The Scouts tab's routes (`/bots`, `/bots/:botId`, `/bots/:botId/settings`,
 * `/bots/chat/:machine/:sessionId`), and the project-less Chats route it
 * replaced (`/chats`, which redirects to `/bots`).
 */
export function isBotsTabRoute(pathname: string): boolean {
  return pathname === "/bots" || pathname.startsWith("/bots/") || pathname === "/chats" || pathname.startsWith("/chats/");
}

/** The old Chats route: redirected to the Scouts tab, keeping its query (`?chat=`). */
export function isLegacyChatsRoute(pathname: string): boolean {
  return pathname === "/chats" || pathname.startsWith("/chats/");
}
