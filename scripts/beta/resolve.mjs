#!/usr/bin/env node
// Decides whether this beta.yml run builds anything, and what.
//
//   node scripts/beta/resolve.mjs [--force] [--preview-ref <ref>] [--run-number <n>]
//   node scripts/beta/resolve.mjs --fixture <file.json> [same flags]
//
// Scheduled and forced runs: finds the newest main commit with a green ci-pass
// that is newer than the last published beta, waits out the 3 h gap unless
// --force, and picks vX.Y.Z-beta.N (beta-lib.mjs has the rules). A preview run
// builds <ref> as vX.Y.Z-beta.0.preview.<run> and skips every check, because it
// never reaches the feed.
//
// Writes skip, reason, tag, sha, preview and notes to $GITHUB_OUTPUT (and a
// summary to $GITHUB_STEP_SUMMARY) when those are set; always prints JSON.
//
// --fixture replaces git and gh with a JSON file, so the decision can be run
// offline:
//   { "now": "<iso>", "tags": { "v1.2.3": "<sha>" },
//     "releases": [{ "tag", "draft", "prerelease", "publishedAt", "createdAt" }],
//     "commits": [{ "sha", "subject", "body", "ciPass", "product": true, "time": "<iso>" }],   // newest first
//     "refs": { "my-branch": "<sha>" } }
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import {
  PRODUCT_PATHS,
  readReleases,
  readTagCommits,
  decide,
  isBetaTag,
  lastPublishedBeta,
  latestStableTag,
  nextBetaTag,
  pickCandidate,
  previewTag,
  releaseNotes,
} from "./beta-lib.mjs";

function parseArgs(argv) {
  const options = { force: false, previewRef: "", runNumber: process.env.GITHUB_RUN_NUMBER ?? "", fixture: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--force") options.force = true;
    else if (arg === "--preview-ref") options.previewRef = argv[++index] ?? "";
    else if (arg === "--run-number") options.runNumber = argv[++index] ?? "";
    else if (arg === "--fixture") options.fixture = argv[++index] ?? "";
    else throw new Error(`Unknown argument ${arg}`);
  }
  options.previewRef = options.previewRef.trim();
  return options;
}

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}

/** Reads the live repository: tags from origin, releases and check runs from the API, history from git. */
function liveSource() {
  const repo = process.env.GH_REPO || process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GH_REPO or GITHUB_REPOSITORY is required.");
  return {
    repo,
    now: Date.now(),
    tagCommits: () => readTagCommits((args) => run("git", args)),
    releases: () => readReleases((args) => run("gh", args), repo),
    mainCommits() {
      return run("git", ["log", "--first-parent", "--format=%H %ct", "-n", "100", "origin/main"])
        .split("\n").filter(Boolean).map((line) => {
          const [sha, seconds] = line.split(" ");
          return { sha, time: Number(seconds) * 1000 };
        });
    },
    ciPassOf(sha) {
      // Same pick as scripts/require-release-ci-pass.sh: the latest-finished
      // ci-pass run on the commit, which is what release-core.yml will check.
      const out = run("gh", [
        "api", `repos/${repo}/commits/${sha}/check-runs`, "--method", "GET",
        "-f", "check_name=ci-pass", "-f", "per_page=100",
        "--jq", '[.check_runs[]] | sort_by(.completed_at // "") | last | if . == null then "" elif .status == "completed" then .conclusion else "" end',
      ]);
      return out || null;
    },
    productChanged(from, to) {
      if (!from) return true;
      return run("git", ["diff", "--name-only", `${from}..${to}`, "--", ...PRODUCT_PATHS]).length > 0;
    },
    commitsBetween(from, to) {
      // Subject and body of each first-parent commit, split on ASCII unit and
      // record separators: a merge commit's PR title is in its body.
      const range = from ? `${from}..${to}` : to;
      return run("git", ["log", "--first-parent", "--format=%s%x1f%b%x1e", "-n", "500", range])
        .split("\x1e")
        .map((record) => record.replace(/^\s+/, ""))
        .filter(Boolean)
        .map((record) => {
          const [subject, body = ""] = record.split("\x1f");
          return { subject, body };
        });
    },
    resolveRef(ref) {
      // Only code that is on a branch of this repository: a preview skips the
      // main and ci-pass gates and builds with the signing secrets, so a
      // commit from a fork (which GitHub's API also resolves) is refused.
      if (!/^[0-9A-Za-z._/-]+$/.test(ref) || ref.includes("..")) {
        throw new Error(`${ref} is not a branch name or a commit sha.`);
      }
      let sha = "";
      for (const candidate of [`refs/remotes/origin/${ref}^{commit}`, `${ref}^{commit}`]) {
        try {
          sha = run("git", ["rev-parse", "--verify", "--quiet", candidate]);
          break;
        } catch {
          // try the next spelling
        }
      }
      if (!sha) throw new Error(`${ref} is not a branch or commit of ${repo}.`);
      const branches = run("git", ["branch", "--remotes", "--contains", sha]);
      if (!branches.split("\n").some((line) => line.trim().startsWith("origin/"))) {
        throw new Error(`${ref} (${sha}) is on no branch of ${repo}; previews build only this repository's code.`);
      }
      return sha;
    },
  };
}

function fixtureSource(file) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const commits = data.commits ?? [];
  const indexOf = (sha) => commits.findIndex((commit) => commit.sha === sha);
  // Commits newer than `from` up to and including `to`, newest first.
  const between = (from, to) => {
    const start = indexOf(to);
    const end = from && indexOf(from) >= 0 ? indexOf(from) : commits.length;
    return start < 0 ? [] : commits.slice(start, end);
  };
  return {
    repo: "arul28/DAEX",
    now: Date.parse(data.now ?? new Date().toISOString()),
    tagCommits: () => data.tags ?? {},
    releases: () => data.releases ?? [],
    mainCommits: () => commits.map(({ sha, time }) => ({ sha, time: time ? Date.parse(time) : undefined })),
    ciPassOf: (sha) => commits.find((commit) => commit.sha === sha)?.ciPass ?? null,
    productChanged: (from, to) => !from || between(from, to).some((commit) => commit.product !== false),
    commitsBetween: (from, to) => between(from, to).map((commit) => ({ subject: commit.subject ?? "", body: commit.body ?? "" })),
    resolveRef: (ref) => {
      const sha = data.refs?.[ref];
      if (!sha) throw new Error(`Fixture has no ref ${ref}.`);
      return sha;
    },
  };
}

export async function resolveBeta(source, { force, previewRef, runNumber }) {
  const tagCommits = source.tagCommits();
  const tags = Object.keys(tagCommits);
  const releases = source.releases();
  // Tags and release names together: a draft whose tag was never pushed still
  // owns its N.
  const knownTags = [...new Set([...tags, ...releases.map((release) => release.tag)])];
  const lastBeta = lastPublishedBeta(releases, tagCommits);
  const stable = latestStableTag(tags);

  if (previewRef) {
    const sha = source.resolveRef(previewRef);
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Could not resolve ${previewRef} to a commit.`);
    const tag = previewTag(knownTags, runNumber);
    return {
      skip: false, preview: true, tag, sha, previousTag: stable ?? "",
      reason: `preview of ${previewRef}`,
      notes: releaseNotes({ commits: [], previousTag: null, sha, preview: previewRef }),
    };
  }

  // Notes and the "anything changed" test start from the last beta, or from
  // the last stable when there has never been a beta.
  const base = lastBeta ?? (stable ? { tag: stable, commit: tagCommits[stable] } : null);
  const { sha, waitingFor, checked } = await pickCandidate({
    commits: source.mainCommits(),
    stopAt: lastBeta?.commit ?? null,
    ciPassOf: (commit) => source.ciPassOf(commit),
    now: source.now,
    force,
  });
  const productChanged = sha ? source.productChanged(base?.commit ?? null, sha) : false;
  const decision = decide({ now: source.now, lastBeta, candidate: sha, productChanged, force, waitingFor });
  if (decision.skip) {
    return { skip: true, preview: false, reason: decision.reason, tag: "", sha: sha ?? "", previousTag: lastBeta?.tag ?? "", notes: "", checked };
  }
  const tag = nextBetaTag(knownTags);
  if (!isBetaTag(tag)) throw new Error(`Computed tag ${tag} is not a beta tag.`);
  const notes = releaseNotes({ commits: source.commitsBetween(base?.commit ?? null, sha), previousTag: base?.tag ?? null, sha });
  return { skip: false, preview: false, reason: `build ${sha.slice(0, 9)} as ${tag}`, tag, sha, previousTag: base?.tag ?? "", notes, checked };
}

function writeOutputs(result) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    const delimiter = `BETA_NOTES_${randomUUID()}`;
    fs.appendFileSync(outputFile, [
      `skip=${result.skip}`,
      `reason=${result.reason.replace(/\n/g, " ")}`,
      `tag=${result.tag}`,
      `sha=${result.sha}`,
      `preview=${result.preview}`,
      `previous_tag=${result.previousTag}`,
      `notes<<${delimiter}`, result.notes, delimiter, "",
    ].join("\n"));
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    fs.appendFileSync(summaryFile, `### Beta: ${result.skip ? "skipped" : result.tag}\n\n${result.reason}\n\n${result.notes ?? ""}\n`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  const source = options.fixture ? fixtureSource(options.fixture) : liveSource();
  const result = await resolveBeta(source, options);
  writeOutputs(result);
  console.log(JSON.stringify(result, null, 2));
}
