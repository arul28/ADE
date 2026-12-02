/**
 * True for the PATH variable's name on this platform (any case on Windows):
 * the one env entry a re-pointed `npx` server may carry into a launch file or
 * command line, since DAEX builds it and it holds no secret.
 */
export function isPathEnvKey(key: string): boolean {
  return process.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH";
}
