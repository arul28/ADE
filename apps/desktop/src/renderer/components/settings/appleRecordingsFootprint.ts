import type { FileTreeNode } from "../../../shared/types/files";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { APPLE_RECORDINGS_RELATIVE_DIR } from "../../../shared/appleDeviceSettings";

/**
 * Total bytes under `<projectRoot>/.ade/artifacts/apple-recordings/`.
 *
 * `iosSimulator.recordingsTotalBytes()` is the answer: the recorder writes a
 * sidecar per recording and already holds every size, so this is one number
 * over one channel. The directory walk below is the FALLBACK — a recursive
 * tree listing through the files API, kept because a runtime older than this
 * channel (a remote Mac that has not been updated) would otherwise report zero
 * and silently retire the warning. Warn-only either way; nothing here deletes.
 */
export function sumFileTreeBytes(nodes: readonly FileTreeNode[]): number {
  let total = 0;
  for (const node of nodes) {
    if (node.type === "file" && typeof node.size === "number" && Number.isFinite(node.size)) {
      total += Math.max(0, node.size);
    }
    if (node.children?.length) total += sumFileTreeBytes(node.children);
  }
  return total;
}

/**
 * `pin` is the copy whose machine holds the recordings (the page machine's
 * copy, else this computer's). Both reads go to it. With none, nothing is read.
 */
export async function readAppleRecordingsTotalBytes(projectRoot: string, pin: OpenProjectBinding | null): Promise<number> {
  if (!pin) return 0;
  const root = projectRoot.trim();
  const total = await window.ade?.iosSimulator?.recordingsTotalBytes?.({}, pin).catch(() => null);
  if (typeof total === "number" && Number.isFinite(total) && total >= 0) return total;
  const files = window.ade?.files;
  if (!root || !files?.listWorkspaces || !files.listTree) return 0;
  try {
    const workspaces = await files.listWorkspaces({}, pin);
    const workspace = workspaces.find((entry) => entry.rootPath === root)
      ?? workspaces.find((entry) => entry.kind === "primary")
      ?? workspaces[0];
    if (!workspace) return 0;
    const candidates = [
      APPLE_RECORDINGS_RELATIVE_DIR.replace(/^\.ade\//, ".daex/"),
      APPLE_RECORDINGS_RELATIVE_DIR,
    ];
    for (const parentPath of new Set(candidates)) {
      try {
        const nodes = await files.listTree({
          workspaceId: workspace.id,
          parentPath,
          depth: 8,
          includeIgnored: true,
        }, pin);
        const bytes = sumFileTreeBytes(nodes);
        if (bytes > 0 || nodes.length > 0) return bytes;
      } catch {
        // Try the alternate data-folder spelling when this one does not exist.
      }
    }
    return 0;
  } catch {
    // Missing directory, older preload, or a tree that will not list `.ade`.
    return 0;
  }
}
