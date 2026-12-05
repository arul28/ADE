/**
 * `ade proof publish`: puts proof on a GitHub pull request. Either as one
 * comment of chosen items (`gh pr comment --attach`), or in the PR's own text,
 * where the author cited it (`gh pr edit --attach`).
 *
 * GitHub stores the pictures and videos as its own attachments, with the
 * repository's privacy. ADE hosts nothing and pushes no proof branch. `gh`
 * rewrites each `![caption](./file)` reference in the body to the uploaded
 * asset, so the comment reads like the agent's answer: each item under its
 * caption.
 *
 * GitHub's upload endpoint refuses most GitHub App tokens, so on a computer
 * where `gh` runs on the ADE account's App token (an ADE Cloud computer) the
 * upload goes out with the account's copy of a `gh` login instead, or is
 * refused up front with what to do ({@link ghUploadEnv}).
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  ghVersionCanAttach,
  HOSTED_PR_PROOF_MAX_BYTES,
  hostedPrProofMimeForFile,
  parseGhVersion,
  stagePrBodyProof,
  stageProofFile,
  uploadHostedPrProofFile,
  type HostedPrProofUploader,
  type PublishableArtifact,
} from "../../desktop/src/main/services/prs/prBodyProofStaging";
import {
  envHasOwnGithubToken,
  ghHasOwnGithubLogin,
  GH_TOKEN_SOURCE_ACCOUNT_APP,
  GH_TOKEN_SOURCE_ENV,
} from "../../desktop/src/main/services/github/githubSessionEnv";
import { peekGithubRepoOwnerFromGitConfig } from "../../desktop/src/main/services/github/gitConfigOrigin";
import { GH_SHIM_OWNER_ENV, GH_TOKEN_ENDPOINT_ENV, GH_TOKEN_USE_UPLOAD } from "../../desktop/src/main/services/github/githubShellShim";
import { BRAND } from "../../desktop/src/shared/brand";
import { rewritePrBodyProofForGithub, type PrBodyProofFile } from "../../desktop/src/shared/prBodyProof";

export { HOSTED_PR_PROOF_MAX_BYTES, type HostedPrProofUploader };

export type ProofPublishResult = {
  prUrl: string;
  commentUrl: string | null;
  posted: Array<{ id: string; caption: string; file: string; bytes: number }>;
  skipped: Array<{ id: string; reason: string }>;
  warnings: string[];
  /** Earlier ADE proof comments deleted by `replace`. */
  replaced?: number;
};

/** The last line of every proof comment ADE posts; `replace` finds earlier ones by it. */
const PROOF_COMMENT_FOOTER = `<sub>Posted by ${BRAND.NAME} from the chat's proof.</sub>`;
/** The footer comments posted before the rename carry; `replace` still finds them. */
const LEGACY_PROOF_COMMENT_FOOTER = "<sub>Posted by ADE from the chat's proof.</sub>";

/** How long each `gh` call may run. An upload of up to 100 MB gets the longest. */
export const GH_TIMEOUTS_MS = { quick: 30_000, upload: 10 * 60_000 } as const;

export class ProofPublishError extends Error {}

/** The reason a `gh` call failed, in one line, including a timeout. */
function ghFailure(result: ReturnType<typeof spawnSync>, fallback: string): string {
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (error?.code === "ETIMEDOUT") return "gh did not finish in time";
  return String(result.stderr ?? "").trim() || fallback;
}

/** Refuses with a plain instruction when `gh` is missing or too old for `--attach`. */
export function assertGhSupportsAttach(run: typeof spawnSync = spawnSync): void {
  const result = run("gh", ["--version"], { encoding: "utf8", timeout: GH_TIMEOUTS_MS.quick });
  if (result.error || result.status !== 0) {
    throw new ProofPublishError("GitHub CLI (gh) is not installed. Install gh 2.99.0 or later, then run gh auth login.");
  }
  const version = parseGhVersion(String(result.stdout ?? ""));
  if (!ghVersionCanAttach(version)) {
    throw new ProofPublishError(
      `gh ${version?.join(".") ?? "(unknown version)"} cannot attach files. Upgrade to gh 2.99.0 or later (brew upgrade gh), then run this again.`,
    );
  }
}

/** What to do when only ADE's GitHub App sign-in could upload, which GitHub refuses. */
export const GH_UPLOAD_NEEDS_GH_LOGIN =
  `GitHub does not take file uploads from ${BRAND.NAME}'s GitHub App sign-in, and it is the only GitHub sign-in this command has. ` +
  `Run gh auth login on this computer, or connect GitHub CLI / a personal access token in Settings › Integrations › GitHub (ade://settings/integrations.github), then run this again.`;

/** GitHub App tokens: user-to-server and installation. The upload endpoint refuses most of them. */
const isGithubAppToken = (token: string): boolean => /^gh[us]_/.test(token);

/**
 * Asks this machine's ADE token endpoint for a token that can upload: the
 * account's copy of a `gh` login. In this process: a single-executable `ade`
 * cannot run a script in a child. Null when ADE has none; "unreached" when the
 * endpoint did not answer (a sandbox may block it).
 */
function askUploadToken(endpoint: string): Promise<string | null | "unreached"> {
  return new Promise((resolve) => {
    const request = http.request(
      { socketPath: endpoint, path: `/v1/token?use=${GH_TOKEN_USE_UPLOAD}`, method: "GET", agent: false, timeout: 15_000 },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          if (body.length < 4096) body += chunk;
        });
        response.on("end", () => {
          if (response.statusCode === 200 && /^[A-Za-z0-9_.-]+$/.test(body)) resolve(body);
          else resolve(response.statusCode === 200 || response.statusCode === 204 ? null : "unreached");
        });
        response.on("error", () => resolve("unreached"));
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve("unreached"));
    request.end();
  });
}

/**
 * The environment for every `gh` call of a publish. A token or `gh` login of
 * this machine's own is used as it is (the person's computer). When only ADE
 * gives `gh` a token, the publish uses the account's copy of a `gh` login, and
 * is refused with {@link GH_UPLOAD_NEEDS_GH_LOGIN} when that is all an App
 * token, instead of gh's "requires write access" (GitHub answers an App
 * token's upload with a 404, whatever the App's permissions). Running it on
 * its own answer returns that answer.
 */
export async function ghUploadEnv(env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  if (envHasOwnGithubToken(env) || ghHasOwnGithubLogin(env)) return env;
  const endpoint = env[GH_TOKEN_ENDPOINT_ENV]?.trim();
  if (endpoint) {
    const token = await askUploadToken(endpoint);
    // The shim would not reach it either and says so; gh runs as before.
    if (token === "unreached") return env;
    if (!token || isGithubAppToken(token)) throw new ProofPublishError(GH_UPLOAD_NEEDS_GH_LOGIN);
    // No ADE marker: the shim steps aside and the real gh runs with this token.
    return { ...env, GH_TOKEN: token, [GH_TOKEN_SOURCE_ENV]: "" };
  }
  // No endpoint: ADE may have frozen a token into the session (githubSessionEnv.ts).
  const frozen = env[GH_TOKEN_SOURCE_ENV] === GH_TOKEN_SOURCE_ACCOUNT_APP ? env.GH_TOKEN?.trim() : "";
  if (frozen && isGithubAppToken(frozen)) throw new ProofPublishError(GH_UPLOAD_NEEDS_GH_LOGIN);
  return env;
}

export type ProofUploadPlan =
  | { mode: "gh-attach"; env: NodeJS.ProcessEnv }
  | { mode: "hosted"; env: NodeJS.ProcessEnv; uploadHostedFile: HostedPrProofUploader };

/** Extracts a GitHub repository owner from a PR URL (`github.com/<owner>/<repo>/pull/<n>`) or cwd `.git/config`. */
function resolvePrRepoOwner(pr?: string | null, cwd?: string | null): string | null {
  const fromUrl = pr ? /github\.com\/([A-Za-z0-9-]+)\/[^/\s]+\/pull\/\d+/i.exec(pr)?.[1] ?? null : null;
  if (fromUrl) return fromUrl;
  return cwd ? peekGithubRepoOwnerFromGitConfig(cwd) : null;
}

/** Ensures `ADE_GH_SHIM_OWNER` is populated when the `gh` shim is active on an ownerless shell (e.g. a scout workspace). */
function withShimOwnerIfMissing(env: NodeJS.ProcessEnv, pr?: string | null, cwd?: string | null): NodeJS.ProcessEnv {
  if (!env[GH_TOKEN_ENDPOINT_ENV]?.trim() || env[GH_SHIM_OWNER_ENV]?.trim()) return env;
  const owner = resolvePrRepoOwner(pr, cwd);
  return owner ? { ...env, [GH_SHIM_OWNER_ENV]: owner } : env;
}

/** True when `gh` is present and at least 2.99.0 (supports `--attach`). */
function ghBinaryCanAttach(run: typeof spawnSync): boolean {
  const result = run("gh", ["--version"], { encoding: "utf8", timeout: GH_TIMEOUTS_MS.quick });
  if (result.error || result.status !== 0) return false;
  return ghVersionCanAttach(parseGhVersion(String(result.stdout ?? "")));
}

/**
 * Resolves how proof files will be uploaded: GitHub's native `gh --attach`
 * when a personal `gh` login or PAT is available and `gh` supports `--attach`,
 * else DAEX's hosted R2 fallback (`POST /cloud/pr-proof`) when only the DAEX
 * GitHub App token exists (or `gh` is older than 2.99.0).
 */
export async function resolveProofUploadPlan(
  env: NodeJS.ProcessEnv = process.env,
  options: {
    uploadHostedFile?: HostedPrProofUploader | null;
    pr?: string | null;
    cwd?: string | null;
    /** Optional fallback token lookup for stripped shells (such as Pi) with no `ADE_GH_TOKEN_ENDPOINT`. */
    resolveReadToken?: ((owner: string | null) => Promise<string | null>) | null;
    /** Optional `spawnSync` override for `gh --version` checks (used in tests). */
    run?: typeof spawnSync;
  } = {},
): Promise<ProofUploadPlan> {
  let effectiveEnv = withShimOwnerIfMissing(env, options.pr, options.cwd);
  // Stripped shells (like Pi) have no `ADE_GH_TOKEN_ENDPOINT` and no local
  // `gh` login: resolve DAEX's GitHub token directly so both hosted proof and
  // `gh pr view`/`edit`/`comment` work there too.
  if (
    !envHasOwnGithubToken(effectiveEnv)
    && !ghHasOwnGithubLogin(effectiveEnv)
    && !effectiveEnv[GH_TOKEN_ENDPOINT_ENV]?.trim()
    && options.resolveReadToken
  ) {
    const owner = resolvePrRepoOwner(options.pr, options.cwd);
    const token = (await options.resolveReadToken(owner).catch(() => null))?.trim() || "";
    if (token) {
      if (isGithubAppToken(token)) {
        const appEnv = { ...effectiveEnv, GH_TOKEN: token, [GH_TOKEN_SOURCE_ENV]: GH_TOKEN_SOURCE_ACCOUNT_APP };
        if (options.uploadHostedFile) {
          return { mode: "hosted", env: appEnv, uploadHostedFile: options.uploadHostedFile };
        }
        throw new ProofPublishError(GH_UPLOAD_NEEDS_GH_LOGIN);
      }
      effectiveEnv = { ...effectiveEnv, GH_TOKEN: token, [GH_TOKEN_SOURCE_ENV]: "" };
    }
  }
  try {
    const uploadEnv = await ghUploadEnv(effectiveEnv);
    // On a machine with an older `gh` (< 2.99.0) that cannot `--attach`, still
    // upload via DAEX Cloud's hosted proof store when available.
    if (options.uploadHostedFile && options.run !== undefined && !ghBinaryCanAttach(options.run)) {
      return { mode: "hosted", env: uploadEnv, uploadHostedFile: options.uploadHostedFile };
    }
    if (options.uploadHostedFile && options.run === undefined) {
      // Only probe `gh --version` when hosted fallback is available; if `gh` is
      // missing altogether, let `assertGhSupportsAttach` report that cleanly.
      const probe = spawnSync("gh", ["--version"], { encoding: "utf8", timeout: GH_TIMEOUTS_MS.quick });
      if (!probe.error && probe.status === 0 && !ghVersionCanAttach(parseGhVersion(String(probe.stdout ?? "")))) {
        return { mode: "hosted", env: uploadEnv, uploadHostedFile: options.uploadHostedFile };
      }
    }
    return { mode: "gh-attach", env: uploadEnv };
  } catch (error) {
    if (error instanceof ProofPublishError && error.message === GH_UPLOAD_NEEDS_GH_LOGIN && options.uploadHostedFile) {
      return { mode: "hosted", env: effectiveEnv, uploadHostedFile: options.uploadHostedFile };
    }
    throw error;
  }
}

/** Uploads one proof file to `POST /cloud/pr-proof` and returns its public URL. */
export async function uploadProofFileToDaexCloud(
  filePath: string,
  contentType: string,
  auth: {
    baseUrl: string;
    getAccessToken: () => Promise<string | null>;
    fetchImpl?: typeof fetch;
  },
): Promise<string> {
  try {
    return await uploadHostedPrProofFile(filePath, contentType, {
      ...auth,
      timeoutMs: GH_TIMEOUTS_MS.upload,
      onMissingToken: () => {
        throw new ProofPublishError(GH_UPLOAD_NEEDS_GH_LOGIN);
      },
    });
  } catch (error) {
    if (error instanceof ProofPublishError) throw error;
    throw new ProofPublishError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Validates, stages, and uploads each publishable artifact via `uploadHostedFile`,
 * returning a map of `artifactId -> public HTTPS URL` for `publishProofToPullRequest`
 * / `publishProofIntoPullRequestBody`.
 */
export async function uploadArtifactsForHostedPrProof(args: {
  artifacts: PublishableArtifact[];
  projectRoot: string;
  uploadHostedFile: HostedPrProofUploader;
}): Promise<Map<string, string>> {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "ade-proof-hosted-"));
  const urls = new Map<string, string>();
  try {
    let index = 0;
    for (const artifact of args.artifacts) {
      index += 1;
      const staged = stageProofFile(artifact, args.projectRoot, staging, index);
      if ("skip" in staged) continue;
      const mime = hostedPrProofMimeForFile(staged.file);
      if (!mime) continue;
      const filePath = path.join(staging, staged.file);
      // A skipped size is one file left as its citation, not a failed batch.
      if (fs.statSync(filePath).size > HOSTED_PR_PROOF_MAX_BYTES) continue;
      const hostedUrl = await args.uploadHostedFile(filePath, mime);
      urls.set(artifact.id, hostedUrl);
    }
    return urls;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * Posts the artifacts to the PR as one comment and returns what went up and
 * what was left out, with the reason. Throws when nothing could be posted or
 * `gh` failed.
 */
export function publishProofToPullRequest(args: {
  pr: string;
  projectRoot: string;
  artifacts: PublishableArtifact[];
  heading?: string | null;
  note?: string | null;
  /** Delete this account's earlier ADE proof comments on the PR, after the new one posts. */
  replace?: boolean;
  cwd?: string;
  /** From {@link ghUploadEnv}. Every call uses it, so `replace` finds the comments it posted. */
  env: NodeJS.ProcessEnv;
  /** Pre-uploaded hosted URLs (`artifactId -> https://...`), bypassing `gh --attach`. */
  hostedUrls?: ReadonlyMap<string, string>;
  run?: typeof spawnSync;
}): ProofPublishResult {
  const run = args.run ?? spawnSync;
  const env = args.env;
  const useHosted = args.hostedUrls != null;
  if (!useHosted) assertGhSupportsAttach(run);

  const view = run("gh", ["pr", "view", args.pr, "--json", "url", "--jq", ".url"], {
    encoding: "utf8",
    cwd: args.cwd,
    env,
    timeout: GH_TIMEOUTS_MS.quick,
  });
  const prUrl = String(view.stdout ?? "").trim();
  if (view.status !== 0 || !/\/pull\/\d+$/.test(prUrl)) {
    throw new ProofPublishError(`gh could not find pull request ${args.pr}: ${ghFailure(view, "no URL returned")}`);
  }

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "ade-proof-publish-"));
  const posted: ProofPublishResult["posted"] = [];
  const skipped: ProofPublishResult["skipped"] = [];
  const warnings: string[] = [];
  const lines: string[] = [`## ${args.heading?.trim() || "Proof"}`, ""];
  if (args.note?.trim()) lines.push(args.note.trim(), "");
  const attachArgs: string[] = [];
  try {
    for (const artifact of args.artifacts) {
      const staged = stageProofFile(artifact, args.projectRoot, staging, posted.length + 1);
      if ("skip" in staged) {
        skipped.push({ id: artifact.id, reason: staged.skip });
        continue;
      }
      const hostedUrl = useHosted ? args.hostedUrls?.get(artifact.id) ?? null : null;
      if (useHosted && !hostedUrl) {
        skipped.push({ id: artifact.id, reason: `it could not be uploaded to ${BRAND.CLOUD_NAME}'s proof store` });
        continue;
      }
      if (staged.warning) warnings.push(staged.warning);
      const { file, bytes, caption } = staged;
      posted.push({ id: artifact.id, caption, file, bytes });
      if (hostedUrl) {
        lines.push(`![${caption}](${hostedUrl})`, "", caption, "");
      } else {
        lines.push(`![${caption}](./${file})`, "", caption, "");
        attachArgs.push("--attach", `./${file}`);
      }
    }
    if (!posted.length) {
      throw new ProofPublishError(
        `nothing to post: ${skipped.map((entry) => `${entry.id} (${entry.reason})`).join("; ") || "no artifacts"}`,
      );
    }
    lines.push(PROOF_COMMENT_FOOTER);
    fs.writeFileSync(path.join(staging, "body.md"), lines.join("\n"));
    // Run from the staging directory: gh resolves `./proof-N.ext` against it.
    const comment = run("gh", ["pr", "comment", prUrl, "--body-file", "body.md", ...attachArgs], {
      encoding: "utf8",
      cwd: staging,
      env,
      timeout: GH_TIMEOUTS_MS.upload,
    });
    if (comment.status !== 0) {
      throw new ProofPublishError(`gh pr comment failed: ${ghFailure(comment, `exit ${comment.status}`)}`);
    }
    const commentUrl = /https:\/\/\S+#issuecomment-\d+/.exec(String(comment.stdout ?? ""))?.[0] ?? null;
    const replaced = args.replace ? deleteEarlierProofComments({ run, prUrl, keepUrl: commentUrl, cwd: args.cwd, env, warnings }) : undefined;
    return { prUrl, commentUrl, posted, skipped, warnings, ...(replaced !== undefined ? { replaced } : {}) };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * Deletes the signed-in account's earlier ADE proof comments on the PR (found
 * by {@link PROOF_COMMENT_FOOTER}), never `keepUrl`, the one just posted.
 * Runs after the new comment is up, so a failed post leaves the old proof in
 * place. A failure here is a warning: the new proof is already posted.
 */
function deleteEarlierProofComments(args: {
  run: typeof spawnSync;
  prUrl: string;
  keepUrl: string | null;
  cwd?: string;
  env: NodeJS.ProcessEnv;
  warnings: string[];
}): number {
  const match = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(args.prUrl);
  const keepId = /#issuecomment-(\d+)$/.exec(args.keepUrl ?? "")?.[1] ?? null;
  if (!match || !keepId) {
    args.warnings.push("Could not tell which comment was just posted, so earlier proof comments were left in place.");
    return 0;
  }
  const [, owner, repo, number] = match;
  const login = args.run("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", cwd: args.cwd, env: args.env, timeout: GH_TIMEOUTS_MS.quick });
  const me = String(login.stdout ?? "").trim();
  if (login.status !== 0 || !me) {
    args.warnings.push(`Earlier proof comments were left in place: ${ghFailure(login, "gh could not read the signed-in account")}.`);
    return 0;
  }
  const list = args.run(
    "gh",
    ["api", "--paginate", `repos/${owner}/${repo}/issues/${number}/comments`, "--jq", `.[] | [.id, .user.login, (.body | (contains(${JSON.stringify(PROOF_COMMENT_FOOTER)}) or contains(${JSON.stringify(LEGACY_PROOF_COMMENT_FOOTER)})))] | @tsv`],
    { encoding: "utf8", cwd: args.cwd, env: args.env, timeout: GH_TIMEOUTS_MS.upload },
  );
  if (list.status !== 0) {
    args.warnings.push(`Earlier proof comments were left in place: ${ghFailure(list, "gh could not list the PR's comments")}.`);
    return 0;
  }
  let deleted = 0;
  for (const row of String(list.stdout ?? "").split("\n")) {
    const [id, author, ours] = row.trim().split("\t");
    if (!id || id === keepId || author !== me || ours !== "true") continue;
    const removal = args.run("gh", ["api", "-X", "DELETE", `repos/${owner}/${repo}/issues/comments/${id}`], {
      encoding: "utf8",
      cwd: args.cwd,
      env: args.env,
      timeout: GH_TIMEOUTS_MS.quick,
    });
    if (removal.status === 0) deleted += 1;
    else args.warnings.push(`Could not delete earlier proof comment ${id}: ${ghFailure(removal, `exit ${removal.status}`)}.`);
  }
  return deleted;
}

/**
 * Uploads the proof a pull request's text cites and rewrites each citation in
 * place, so GitHub shows the picture beside the claim it proves.
 *
 * The text is read from GitHub, not taken from the caller: ADE adds its own
 * link block to a description after the PR is made, and a `--body-file` edit
 * replaces the whole text. An item that cannot go up keeps its citation, which
 * ADE still shows. Throws when the text cites nothing that could be uploaded.
 */
export function publishProofIntoPullRequestBody(args: {
  pr: string;
  projectRoot: string;
  artifacts: PublishableArtifact[];
  cwd?: string;
  /** From {@link ghUploadEnv}. */
  env: NodeJS.ProcessEnv;
  /** Pre-uploaded hosted URLs (`artifactId -> https://...`), bypassing `gh --attach`. */
  hostedUrls?: ReadonlyMap<string, string>;
  run?: typeof spawnSync;
}): ProofPublishResult {
  const run = args.run ?? spawnSync;
  const env = args.env;
  const useHosted = args.hostedUrls != null;
  if (!useHosted) assertGhSupportsAttach(run);
  const { url: prUrl, body } = readPullRequestBody(args.pr, { cwd: args.cwd, env, run });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "ade-proof-publish-"));
  try {
    const { rewritten, posted, skipped, warnings } = stagePrBodyProof({ body, artifacts: args.artifacts, projectRoot: args.projectRoot, staging });
    let finalBody = rewritten;
    let finalPosted = posted;
    if (useHosted) {
      // Rewrite the person's own text again, to the hosted URLs, rather than
      // swapping files in the `./` staging text: a citation the hosted store
      // did not take then stays as the `ade-proof://` they wrote instead of
      // becoming a broken relative link, and a comparison stays whole.
      const hostedFiles = new Map<string, PrBodyProofFile>();
      for (const entry of posted) {
        const hostedUrl = args.hostedUrls?.get(entry.id) ?? null;
        if (!hostedUrl) {
          skipped.push({ id: entry.id, reason: `it could not be uploaded to ${BRAND.CLOUD_NAME}'s proof store` });
          continue;
        }
        hostedFiles.set(entry.id, { file: hostedUrl, video: /\.(mp4|m4v|webm|mov)$/i.test(entry.file) });
      }
      finalPosted = posted.filter((entry) => hostedFiles.has(entry.id));
      if (finalPosted.length) {
        finalBody = rewritePrBodyProofForGithub(body, (id) => hostedFiles.get(id) ?? null);
        for (const entry of [...finalPosted]) {
          if (finalBody.includes(`](${hostedFiles.get(entry.id)!.file})`)) continue;
          finalPosted.splice(finalPosted.indexOf(entry), 1);
          skipped.push({ id: entry.id, reason: "the other side of its comparison could not be uploaded" });
        }
        if (!finalPosted.length) finalBody = body;
      }
    }
    if (!finalPosted.length) {
      throw new ProofPublishError(
        `nothing to upload: ${skipped.map((entry) => `${entry.id} (${entry.reason})`).join("; ") || "the PR text cites no proof"}`,
      );
    }
    fs.writeFileSync(path.join(staging, "body.md"), finalBody);
    const editArgs = useHosted
      ? ["pr", "edit", prUrl, "--body-file", "body.md"]
      : ["pr", "edit", prUrl, "--body-file", "body.md", ...finalPosted.flatMap((entry) => ["--attach", `./${entry.file}`])];
    const edit = run(
      "gh",
      editArgs,
      { encoding: "utf8", cwd: staging, env, timeout: GH_TIMEOUTS_MS.upload },
    );
    if (edit.status !== 0) {
      throw new ProofPublishError(`gh pr edit failed: ${ghFailure(edit, `exit ${edit.status}`)}`);
    }
    return { prUrl, commentUrl: null, posted: finalPosted, skipped, warnings };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** The PR's URL and its text as GitHub holds them now. */
export function readPullRequestBody(
  pr: string,
  options: { cwd?: string; env?: NodeJS.ProcessEnv; run?: typeof spawnSync } = {},
): { url: string; body: string } {
  const run = options.run ?? spawnSync;
  const view = run("gh", ["pr", "view", pr, "--json", "url,body"], {
    encoding: "utf8",
    cwd: options.cwd,
    env: options.env,
    timeout: GH_TIMEOUTS_MS.quick,
  });
  let parsed: { url?: unknown; body?: unknown } = {};
  try {
    parsed = JSON.parse(String(view.stdout ?? "")) as typeof parsed;
  } catch {
    // Reported below with gh's own words.
  }
  const url = typeof parsed.url === "string" ? parsed.url.trim() : "";
  if (view.status !== 0 || !/\/pull\/\d+$/.test(url)) {
    throw new ProofPublishError(`gh could not find pull request ${pr}: ${ghFailure(view, "no URL returned")}`);
  }
  return { url, body: typeof parsed.body === "string" ? parsed.body : "" };
}
