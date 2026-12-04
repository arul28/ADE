import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowClockwise, ArrowSquareOut, ShieldWarning } from "@phosphor-icons/react";
import type {
  GithubDirectError,
  GithubDirectRepoRef,
  GithubDirectRepositoriesDiagnosis,
} from "../../../shared/types";
import { describeRepoDiagnosticsFailure, describeRepoPermissionIssue } from "../../../shared/github/githubAppRepoDiagnosticsCopy";
import { BRAND } from "../../../shared/brand";
import { captureError } from "../../../shared/sentry/capture";
import { openExternalUrl } from "../../lib/openExternal";
import { formatGithubShortTime } from "../../lib/githubIntegrationStatus";
import { useAccountProjectList } from "../../state/accountProjectListStore";
import { IntegrationCard } from "../settings/integrations/IntegrationChrome";
import { Banner } from "../ui/notice";

const GITHUB_INSTALLATIONS_URL = "https://github.com/settings/installations";

type DiagnosticsState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; diagnosis: GithubDirectRepositoriesDiagnosis }
  | { kind: "failed"; error: GithubDirectError };

export type GitHubAppRepoDiagnosticsProps = {
  /** Only check when the account's DAEX GitHub App is connected. */
  appConnected: boolean;
  /** Current open project's GitHub repo, included alongside all account projects. */
  activeRepo?: GithubDirectRepoRef | null;
  /** True when the active repo failed its own probe, so we do not claim a fallback sign-in covers it. */
  activeRepoProbeFailed?: boolean;
  /** Another connected sign-in (`gh` or `token`) that still covers repos on this computer. */
  fallbackSignIn?: "gh" | "token" | null;
  /** Bumped when the person presses Check again on Settings › GitHub. */
  refreshNonce?: number;
};

/**
 * Checks the person's DAEX project repositories across every computer and DAEX
 * Cloud against the connected DAEX GitHub App on page open (zero background
 * poll; reuses directClient's ETag and 5-minute TTL caches).
 *
 * Shows nothing when every project repository has full App access. When a
 * check fails or hits a rate limit, says so honestly with a Retry button.
 */
export function GitHubAppRepoDiagnostics({
  appConnected,
  activeRepo = null,
  activeRepoProbeFailed = false,
  fallbackSignIn = null,
  refreshNonce = 0,
}: GitHubAppRepoDiagnosticsProps) {
  const accountProjects = useAccountProjectList();
  const [state, setState] = useState<DiagnosticsState>({ kind: "idle" });
  const [checking, setChecking] = useState(false);
  const requestSeqRef = useRef(0);
  const lastRefreshNonceRef = useRef(refreshNonce);

  const repos = useMemo<GithubDirectRepoRef[]>(() => {
    const seen = new Set<string>();
    const out: GithubDirectRepoRef[] = [];
    const push = (owner: string | null | undefined, name: string | null | undefined) => {
      const cleanOwner = owner?.trim() ?? "";
      const cleanName = name?.trim() ?? "";
      if (!cleanOwner || !cleanName) return;
      const key = `${cleanOwner.toLowerCase()}/${cleanName.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ owner: cleanOwner, name: cleanName });
    };
    const activeKey = activeRepo ? `${activeRepo.owner.trim().toLowerCase()}/${activeRepo.name.trim().toLowerCase()}` : null;
    if (activeRepo) push(activeRepo.owner, activeRepo.name);
    if (accountProjects.state === "ready") {
      const rest: GithubDirectRepoRef[] = [];
      for (const project of accountProjects.projects) {
        if (project.host.toLowerCase() !== "github.com") continue;
        const cleanOwner = project.owner?.trim() ?? "";
        const cleanName = project.name?.trim() ?? "";
        if (!cleanOwner || !cleanName) continue;
        rest.push({ owner: cleanOwner, name: cleanName });
      }
      rest.sort((a, b) => `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`));
      for (const repo of rest) {
        if (`${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}` === activeKey) continue;
        push(repo.owner, repo.name);
      }
    }
    return out;
  }, [accountProjects, activeRepo]);

  const reposKey = useMemo(
    () => repos.map((repo) => `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`).join("\n"),
    [repos],
  );

  const runCheck = useCallback((force: boolean) => {
    const api = window.ade?.githubDirect;
    if (!appConnected || !api || repos.length === 0) {
      setChecking(false);
      setState({ kind: "idle" });
      return;
    }
    const seq = ++requestSeqRef.current;
    setChecking(true);
    setState((current) => (current.kind === "ready" ? current : { kind: "loading" }));
    void api.request({ op: "diagnoseRepositories", params: { repos } }, { force })
      .then((result) => {
        if (requestSeqRef.current !== seq) return;
        setChecking(false);
        if (result.ok) {
          setState({ kind: "ready", diagnosis: result.data });
        } else {
          setState({ kind: "failed", error: result.error });
        }
      })
      .catch((err) => {
        if (requestSeqRef.current !== seq) return;
        setChecking(false);
        captureError(err, {
          tags: { area: "github", feature: "repo_diagnostics" },
          fingerprint: ["github-app-repo-diagnostics-ipc"],
          handled: true,
        });
        setState({
          kind: "failed",
          error: { kind: "github_unavailable", message: "The GitHub permission check failed." },
        });
      });
  }, [appConnected, repos]);

  useEffect(() => {
    if (!appConnected || !reposKey) {
      requestSeqRef.current += 1;
      setChecking(false);
      setState({ kind: "idle" });
      return;
    }
    const forced = refreshNonce !== lastRefreshNonceRef.current;
    lastRefreshNonceRef.current = refreshNonce;
    runCheck(forced);
  }, [appConnected, reposKey, refreshNonce, runCheck]);

  if (!appConnected || repos.length === 0) return null;

  if (state.kind === "failed") {
    const failure = describeRepoDiagnosticsFailure(state.error, (ms) => formatGithubShortTime(new Date(ms).toISOString()) ?? "");
    return (
      <Banner
        layout="inline"
        model={{
          id: "github-app-repo-diagnostics-error",
          tone: "warning",
          title: failure.title,
          detail: failure.detail,
          actions: [{ label: checking ? "Checking…" : "Retry", disabled: checking, onClick: () => runCheck(true) }],
        }}
      />
    );
  }

  if (state.kind !== "ready") return null;
  const { issues, incomplete } = state.diagnosis;
  // Show no list when every checked repository is fine.
  if (issues.length === 0 && !incomplete) return null;

  const activeRepoKey = activeRepo ? `${activeRepo.owner.toLowerCase()}/${activeRepo.name.toLowerCase()}` : null;

  return (
    <IntegrationCard
      anchor="github-app-repo-permissions"
      icon={<ShieldWarning size={16} weight="duotone" />}
      title={`Repositories ${BRAND.NAME} for GitHub can't fully access`}
      hint={issues.length === 1
        ? `1 of your ${BRAND.NAME} repositories needs a GitHub permission change before the App can work with it.`
        : issues.length > 1
          ? `${issues.length} of your ${BRAND.NAME} repositories need a GitHub permission change before the App can work with them.`
          : "Some repositories couldn't be verified because GitHub returned more items than one check reads."}
      actions={(
        <button type="button" className="ade-modern-btn" data-size="sm" disabled={checking} onClick={() => runCheck(true)}>
          <ArrowClockwise size={12} /> {checking ? "Checking…" : "Check again"}
        </button>
      )}
    >
      {issues.length > 0 ? (
        <div className="ade-ig-rows" style={{ marginBottom: incomplete ? 12 : -18 }}>
          {issues.map((issue) => {
            const isActiveAndFailed = activeRepoProbeFailed && activeRepoKey === issue.fullName.toLowerCase();
            const presentation = describeRepoPermissionIssue(issue, isActiveAndFailed ? null : fallbackSignIn);
            return (
              <div key={issue.fullName.toLowerCase()} className="ade-ig-method">
                <span className="ade-ig-method-icon" aria-hidden>
                  <ShieldWarning size={15} weight="duotone" />
                </span>
                <span className="ade-ig-method-name">
                  <b style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 12.5 }}>{issue.fullName}</b>
                  <small>
                    {presentation.reason}
                    {presentation.fallbackNote ? ` ${presentation.fallbackNote}` : ""}
                  </small>
                </span>
                <span className="ade-ig-method-side">
                  <button
                    type="button"
                    className="ade-modern-btn"
                    data-size="sm"
                    onClick={() => openExternalUrl(presentation.fixUrl)}
                  >
                    {presentation.actionLabel} <ArrowSquareOut size={12} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
      {incomplete ? (
        <p className="ade-ig-note" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: issues.length > 0 ? 12 : 0 }}>
          <span>Some repositories couldn&rsquo;t be verified because GitHub returned more items than one check reads.</span>
          <button type="button" className="ade-modern-btn" data-variant="ghost" data-size="sm" onClick={() => openExternalUrl(GITHUB_INSTALLATIONS_URL)}>
            Open GitHub <ArrowSquareOut size={12} />
          </button>
        </p>
      ) : null}
    </IntegrationCard>
  );
}
