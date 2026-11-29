import path from "node:path";

let nextTestPipeId = 0;

/**
 * Where a test's local JSON-RPC server listens: a socket file in `tmpDir`, or
 * on Windows, which cannot listen on a file path (EACCES), a named pipe
 * unique to this process, like the brain's own.
 */
export function localTestSocketPath(tmpDir: string, fileName: string): string {
  if (process.platform !== "win32") return path.join(tmpDir, fileName);
  const stem = fileName.replace(/[^a-zA-Z0-9_-]+/g, "-");
  return `\\\\.\\pipe\\ade-test-${process.pid}-${nextTestPipeId++}-${stem}`;
}
