import type { OpenProjectBinding } from "../../shared/types";
import { projectRecordScope } from "../../shared/projectRecord";
import { basenameCrossPlatform } from "../../shared/pathDisplay";
import { useAppStore } from "../state/appStore";
import { useProjectRecords } from "./useProjectRecords";

/** The open project, named as its project tab is. */
export function useCurrentProject(): { binding: OpenProjectBinding | null; rootPath: string | null; name: string | null } {
  const binding = useAppStore((s) => s.projectBinding);
  const project = useAppStore((s) => s.project);
  const rootPath = project?.rootPath ?? binding?.rootPath ?? null;
  const scope = projectRecordScope(binding?.gitOriginUrl ?? null);
  const localRoot = binding?.kind === "remote" ? null : rootPath;
  const names = useProjectRecords(scope ? [scope] : [], null, localRoot ? [localRoot] : []);
  const fallback = binding?.displayName ?? project?.displayName ?? null;
  const name = (scope ? names.byScope.get(scope) : undefined)
    ?? (scope && names.cleared.has(scope) && rootPath ? basenameCrossPlatform(rootPath) || undefined : undefined)
    ?? (localRoot ? names.byRoot.get(localRoot) : undefined)
    ?? fallback;
  return { binding, rootPath, name };
}
