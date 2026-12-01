/**
 * How long a woken machine gets to come back online. Main's connect waits this
 * long for the woken machine's link (`remoteConnectionService.ts`); a surface
 * that woke a machine waits the same for it to read online, then says so.
 */
export const WOKEN_MACHINE_CONNECT_WAIT_MS = 45_000;

/**
 * The same wait for a DAEX Cloud Mac: NoMac's session, its boot job and the
 * brain's start take minutes, not seconds.
 */
export const WOKEN_MAC_CONNECT_WAIT_MS = 6 * 60_000;

/**
 * What a wake for use started: a computer (true), a DAEX Cloud Mac
 * (`{ mac: true }`, which waits `WOKEN_MAC_CONNECT_WAIT_MS`), or nothing (false).
 */
export type WokeForUse = boolean | { mac: true };
