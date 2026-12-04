import { SpinnerGap, WarningCircle } from "@phosphor-icons/react";
import { SlowLinkHeldPicture } from "./SlowLinkHeldPicture";
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ComputerUseArtifactView } from "../../../shared/types";
import type { ProofCompareBlock } from "../../../shared/proofCitation";
import { proofRecordedBeforeRequestLine, readProofProvenance } from "../../../shared/proofProvenance";
import { projectArtifactAbsolutePath } from "../../../shared/artifactStreamUrl";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { DemoChapters } from "./DemoChapters";

const ArtifactLightbox = React.lazy(() =>
  import("./ChatComputerUsePanel").then((m) => ({ default: m.ArtifactLightbox })),
);
const ProofPreviewFailureNotice = React.lazy(() =>
  import("./ChatComputerUsePanel").then((m) => ({ default: m.ProofPreviewFailureNotice })),
);
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { threadMediaAttributes } from "./threadCommentAnchors";
import { chatMachineMediaSentence, chatMachineReach, useChatMachineWake } from "./useChatMachineWake";
import {
  externalArtifactUrl,
  isImageArtifact,
  isVideoArtifact,
  useArtifactPreview,
} from "./useArtifactPreview";
import { useChatPaneScope } from "./agentChatApi";
import { withChatPin } from "./chatMachinePin";
import { BRAND } from "../../../shared/brand";
import { SavedProofPicture, useSavedChatProof } from "./SavedChatProof";

/**
 * What the transcript already knows about proof, so a citation in an answer
 * does not ask the runtime for a record the chat has loaded.
 */
type ProofCitationContextValue = {
  artifactsById: ReadonlyMap<string, ComputerUseArtifactView>;
  allowLocalArtifactProtocol: boolean;
};

const EMPTY_CONTEXT: ProofCitationContextValue = {
  artifactsById: new Map(),
  allowLocalArtifactProtocol: false,
};

const ProofCitationContext = createContext<ProofCitationContextValue>(EMPTY_CONTEXT);

export function ProofCitationProvider({
  artifacts,
  allowLocalArtifactProtocol,
  children,
}: {
  artifacts: readonly ComputerUseArtifactView[];
  allowLocalArtifactProtocol: boolean;
  children: React.ReactNode;
}) {
  const value = useMemo<ProofCitationContextValue>(() => ({
    artifactsById: new Map(artifacts.map((artifact) => [artifact.id, artifact])),
    allowLocalArtifactProtocol,
  }), [allowLocalArtifactProtocol, artifacts]);
  return <ProofCitationContext.Provider value={value}>{children}</ProofCitationContext.Provider>;
}

/**
 * What one lookup by id answered. `ok: false` means the machine could not say
 * (offline, too old, refused): that is not the same as the machine saying the
 * proof is not there, and the citation must not claim it is.
 */
type CitedArtifactLookup =
  | { ok: true; artifact: ComputerUseArtifactView | null }
  | { ok: false };

/**
 * Records fetched by id, per machine. A cited artifact the chat's list does not
 * hold (another chat's proof in the same lane, or a list that has not caught
 * up) is read once through the chat's runtime and kept. A miss or a failed read
 * is not kept, so the next render after the list changes asks again.
 */
type FetchedArtifactRequest = {
  promise: Promise<CitedArtifactLookup>;
  startedOnline: boolean;
  settled: boolean;
};

const fetchedArtifacts = new Map<string, FetchedArtifactRequest>();

type CitedArtifactState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "unreadable"; retry: () => void }
  | { status: "ready"; artifact: ComputerUseArtifactView };

/** `enabled` false: nothing is read (a cloud chat's saved copy answers first). */
function useCitedProofArtifact(artifactId: string, enabled = true): CitedArtifactState {
  const { artifactsById } = useContext(ProofCitationContext);
  const scope = useChatRuntimeScope();
  const paneScope = useChatPaneScope();
  // A scout's chat: its home answers, never the tab's machine.
  const ownProof = paneScope?.kind === "bot" ? paneScope.proof ?? null : undefined;
  const known = artifactsById.get(artifactId) ?? null;
  const [fetched, setFetched] = useState<{ key: string; lookup: CitedArtifactLookup } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const machineKey = ownProof === undefined
    ? `${JSON.stringify(scope.pin ?? null)}:${scope.rootPath ?? ""}`
    : `${paneScope?.modelCatalogScopeKey}:${ownProof ? "live" : "off"}`;
  const key = `${machineKey}|${artifactId}`;
  // A failed lookup is not kept, so the pinned machine coming back asks again
  // instead of leaving the card on "couldn't load" until a remount.
  const online = scope.online;
  // Retry asks again through this same effect, with no remount.
  const retry = () => {
    setFetched(null);
    setAttempt((count) => count + 1);
  };

  useEffect(() => {
    if (known || !enabled) return;
    let cancelled = false;
    const cached = fetchedArtifacts.get(key);
    // A lookup begun while the machine was offline may still be pending when it
    // comes back. Its failure would stick, so ask again rather than wait on it.
    const reusable = cached && !(online && !cached.startedOnline && !cached.settled);
    let pending = reusable ? cached.promise : null;
    if (!pending) {
      const read = ownProof === undefined
        ? withChatPin(scope.pin, (pin) => window.ade.computerUse.listArtifacts({ artifactId, limit: 1 }, pin))
          .then((rows) => rows.find((row) => row.id === artifactId) ?? null)
        : ownProof?.get(artifactId) ?? Promise.reject(new Error("The scout's home can't answer."));
      pending = read
        .then((artifact): CitedArtifactLookup => ({ ok: true, artifact }))
        .catch((): CitedArtifactLookup => ({ ok: false }));
      fetchedArtifacts.set(key, { promise: pending, startedOnline: online, settled: false });
    }
    const request = pending;
    void request.then((lookup) => {
      const current = fetchedArtifacts.get(key);
      if (current?.promise === request) {
        current.settled = true;
        if (!lookup.ok || !lookup.artifact) fetchedArtifacts.delete(key);
      }
      if (!cancelled) setFetched({ key, lookup });
    });
    return () => {
      cancelled = true;
    };
  }, [artifactId, attempt, enabled, key, known, online, ownProof, scope.pin]);

  if (known) return { status: "ready", artifact: known };
  if (!fetched || fetched.key !== key) return { status: "loading" };
  if (!fetched.lookup.ok) return { status: "unreadable", retry };
  return fetched.lookup.artifact ? { status: "ready", artifact: fetched.lookup.artifact } : { status: "missing" };
}

/**
 * Where the chat's machine finds a proof file, for attaching it to a message:
 * an absolute path in its project (the root is that machine's own), or the
 * proof's web URL for a picture. Null when neither is known.
 */
function proofAttachPath(artifact: ComputerUseArtifactView, rootPath: string | null, image: boolean): string | null {
  const external = externalArtifactUrl(artifact.uri);
  if (external) return image ? external : null;
  return projectArtifactAbsolutePath(artifact.uri, rootPath);
}

function CitationPlaceholder({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "warning" }) {
  return (
    <span
      className={cn(
        "my-2 flex min-h-12 items-center gap-2 rounded-xl border px-3 py-2 font-sans text-[length:calc(var(--chat-font-size)*11/14)] not-italic",
        tone === "warning"
          ? "border-amber-300/[0.14] bg-amber-400/[0.05] text-amber-100/70"
          : "border-fg/[0.06] bg-fg/[0.025] text-muted-fg/50",
      )}
    >
      {children}
    </span>
  );
}

/**
 * One cited artifact: the picture or the video at a readable size, the
 * caption under it, and where it came from. Everything is a span, because a
 * markdown image sits inside a paragraph and a div there is invalid HTML.
 */
function CitedProofMedia({
  artifact,
  caption,
  compact = false,
  fallback,
}: {
  artifact: ComputerUseArtifactView;
  caption: string | null;
  compact?: boolean;
  /** Shown in place of the failure notice when this machine cannot load the file. */
  fallback?: React.ReactNode;
}) {
  const { allowLocalArtifactProtocol } = useContext(ProofCitationContext);
  const scope = useChatRuntimeScope();
  const { containerRef, preview, fullPreview, loading, failed, explanation, onMediaError, retry, retryLabel, held, showHeld } = useArtifactPreview<HTMLSpanElement>(
    artifact,
    allowLocalArtifactProtocol,
    { holdOnSlowLink: true },
  );
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const image = isImageArtifact(artifact);
  const video = isVideoArtifact(artifact);
  const externalUrl = externalArtifactUrl(artifact.uri);
  const failureText = externalUrl ? "This proof lives at its source." : explanation;
  const text = caption?.trim() || artifact.description?.trim() || artifact.title;
  const olderLine = proofRecordedBeforeRequestLine(readProofProvenance(artifact.metadata));
  const mediaHeight = compact ? "max-h-[300px]" : "max-h-[440px]";
  // The computer rests or is gone: the copy it saved before it rested, read from the account.
  const saved = useSavedChatProof(artifact.id, failed && fallback == null);

  if (failed && fallback != null) return <>{fallback}</>;
  // Marked while it loads too, so a comment keeps its place; only a proof
  // that shows can be attached.
  const mediaAttributes = image || video
    ? threadMediaAttributes({
      kind: image ? "image" : "video",
      source: `ade-proof://${artifact.id}`,
      label: text,
      attachPath: preview && !failed ? proofAttachPath(artifact, scope.rootPath, image) : null,
    })
    : null;
  return (
    <span
      ref={containerRef}
      data-proof-citation={artifact.id}
      className="block min-w-0"
      {...mediaAttributes}
    >
      {held ? (
        // One width for every waiting tile: a message that fits its text
        // would otherwise give each tile its caption's width.
        <SlowLinkHeldPicture title={text} bytes={held.bytes} onShow={showHeld} className="min-h-40 w-[420px] max-w-full" />
      ) : loading || (failed && saved.status === "loading") ? (
        <span className="flex min-h-40 w-[420px] max-w-full items-center justify-center rounded-xl border border-fg/[0.06] bg-black/20 text-muted-fg/35">
          <SpinnerGap size={18} className="animate-spin" aria-label="Loading proof" />
        </span>
      ) : failed && saved.status === "ready" ? (
        <SavedProofPicture proof={saved.proof} label={text} compact={compact} onWake={retryLabel === "Wake" ? retry : null} />
      ) : failed ? (
        <span className="block">
          <React.Suspense fallback={null}>
            <ProofPreviewFailureNotice failureText={failureText} onRetry={retry} retryLabel={retryLabel} />
          </React.Suspense>
        </span>
      ) : preview && image ? (
        <button
          type="button"
          className="block max-w-full overflow-hidden rounded-xl border border-fg/[0.07] bg-black/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/45"
          aria-label={`Enlarge ${text}`}
          onClick={() => setLightboxOpen(true)}
        >
          <img
            src={preview}
            alt={text}
            onError={onMediaError}
            className={cn("m-0 block h-auto max-w-full object-contain", mediaHeight)}
          />
        </button>
      ) : preview && video ? (
        <video
          ref={videoRef}
          src={preview}
          controls
          playsInline
          preload="metadata"
          onError={onMediaError}
          aria-label={text}
          className={cn("m-0 block h-auto max-w-full rounded-xl border border-fg/[0.07] bg-black", mediaHeight)}
        />
      ) : !image && !video ? (
        <CitationPlaceholder>{`${text} (${artifact.kind.replace(/_/g, " ")}) cannot show inline. It is in the proof drawer.`}</CitationPlaceholder>
      ) : null}
      {preview && video ? (
        <DemoChapters metadata={artifact.metadata} videoRef={videoRef}>
          <span className="block min-w-0 font-sans text-[length:calc(var(--chat-font-size)*11.5/14)] not-italic leading-5 text-fg/70">
            {text}
          </span>
        </DemoChapters>
      ) : (
        <span className="mt-1.5 block min-w-0 font-sans text-[length:calc(var(--chat-font-size)*11.5/14)] not-italic leading-5 text-fg/70">
          {text}
        </span>
      )}
      {/* The one provenance fact worth a line in an answer: a video older than the request. */}
      {olderLine ? (
        <span className="block font-sans text-[length:calc(var(--chat-font-size)*10/14)] not-italic text-amber-200/65">
          {olderLine}
        </span>
      ) : null}
      {lightboxOpen && preview ? (
        <React.Suspense fallback={null}>
          <ArtifactLightbox
            artifact={artifact}
            preview={fullPreview ?? preview}
            placeholder={preview}
            failed={failed}
            failureText={failureText}
            onMediaError={onMediaError}
            onClose={() => setLightboxOpen(false)}
          />
        </React.Suspense>
      ) : null}
    </span>
  );
}

/**
 * One cited artifact. `fallback` is another copy of the same proof (a pull
 * request's uploaded picture): it shows while the record is read and when this
 * machine does not hold the record or its file, instead of the spinner and
 * the failure notes.
 */
export function CitedProofSlot({ artifactId, caption, compact, fallback }: {
  artifactId: string;
  caption: string | null;
  compact?: boolean;
  fallback?: React.ReactNode;
}) {
  const scope = useChatRuntimeScope();
  const paneScope = useChatPaneScope();
  const machine = useChatMachineWake();
  const reach = chatMachineReach(machine);
  // A cloud chat's picture comes from the account's saved copy first, its
  // computer awake or not, so viewing it never wakes the computer or keeps it
  // awake. The computer is asked only when no copy is saved (not cited yet,
  // or a file the save could not make small enough), and for a video while
  // the computer is awake, since only the computer plays it.
  const saved = useSavedChatProof(artifactId, fallback == null);
  const savedShown = saved.status === "ready" && !(saved.proof.source === "video" && reach == null);
  const state = useCitedProofArtifact(artifactId, !(saved.status === "loading" || savedShown));
  if (fallback != null && state.status !== "ready") return <>{fallback}</>;
  // Shown first, or (a video while the computer is awake) when the live read failed.
  if (saved.status === "ready" && (savedShown || state.status === "unreadable")) {
    const label = caption?.trim() || (saved.proof.source === "video" ? "Video proof" : "Proof");
    const retry = state.status === "unreadable" ? state.retry : () => undefined;
    // Marked as the live picture is, so Comment works on it too; it has no file path to attach.
    const mediaAttributes = threadMediaAttributes({
      kind: saved.proof.source === "video" ? "video" : "image",
      source: `ade-proof://${artifactId}`,
      label,
      attachPath: null,
    });
    return (
      <span data-proof-citation={artifactId} className="block min-w-0" {...mediaAttributes}>
        <SavedProofPicture
          proof={saved.proof}
          label={label}
          compact={compact}
          onWake={reach === "asleep" || reach === "waking" ? () => void machine.wakeThen(retry, { pressed: true }) : reach == null && state.status === "unreadable" ? retry : null}
        />
        {caption?.trim() ? (
          <span className="mt-1.5 block min-w-0 font-sans text-[length:calc(var(--chat-font-size)*11.5/14)] not-italic leading-5 text-fg/70">
            {caption.trim()}
          </span>
        ) : null}
      </span>
    );
  }
  if (saved.status === "loading") {
    return (
      <CitationPlaceholder>
        <SpinnerGap size={14} className="animate-spin" aria-hidden />
        {caption?.trim() || "Loading proof"}
      </CitationPlaceholder>
    );
  }
  if (state.status === "loading") {
    return (
      <CitationPlaceholder>
        <SpinnerGap size={14} className="animate-spin" aria-hidden />
        {caption?.trim() || "Loading proof"}
      </CitationPlaceholder>
    );
  }
  if (state.status === "missing") {
    return (
      <CitationPlaceholder tone="warning">
        <WarningCircle size={14} aria-hidden />
        {`${BRAND.NAME} has no proof with the id ${artifactId}.${caption?.trim() ? ` It was cited as "${caption.trim()}".` : ""}`}
      </CitationPlaceholder>
    );
  }
  if (state.status === "unreadable") {
    const cited = caption?.trim() ? ` It was cited as "${caption.trim()}".` : "";
    const { retry } = state;
    // A cloud computer asleep or deleted says so; anything else is a failed read.
    const text = reach
      ? `${chatMachineMediaSentence(reach, "proof", scope.machineName, machine.error, machine.mac)}${reach === "waking" ? "" : cited}`
      : `Couldn't load this proof from ${paneScope?.machineName ?? (scope.isRemote ? scope.machineName : "this computer")}.${cited}`;
    // The person's click wakes the chat's own machine; once it is online, read again.
    const action = reach === "asleep"
      ? { label: machine.mac ? "Start" : "Wake", run: () => void machine.wakeThen(retry, { pressed: true }) }
      : reach == null ? { label: "Retry", run: retry } : null;
    return (
      <CitationPlaceholder tone="warning">
        {reach === "waking" ? <SpinnerGap size={14} className="animate-spin" aria-hidden /> : <WarningCircle size={14} aria-hidden />}
        <span className="min-w-0">{text}</span>
        {action ? (
          // A button, not a notice: the citation sits inside a paragraph, where a block is invalid HTML.
          <Button type="button" variant="outline" size="sm" casing="sentence" className="ml-auto shrink-0" onClick={action.run}>
            {action.label}
          </Button>
        ) : null}
      </CitationPlaceholder>
    );
  }
  return <CitedProofMedia artifact={state.artifact} caption={caption} compact={compact} fallback={fallback} />;
}

/** `![caption](ade-proof://<id>)` in an answer. */
export function ProofCitationFigure({ artifactId, caption }: { artifactId: string; caption: string | null }) {
  return (
    <span data-proof-citation-figure="" className="my-3 block max-w-[720px]">
      <CitedProofSlot artifactId={artifactId} caption={caption} />
    </span>
  );
}

/** A ```proof-compare block: before and after, side by side. */
export function ProofCompareFigure({ block }: { block: ProofCompareBlock }) {
  return (
    <div data-proof-compare="" className="my-4 max-w-[960px]">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        {([
          ["Before", block.before],
          ["After", block.after],
        ] as const).map(([side, entry]) => (
          <div key={side} className="min-w-0">
            <div className="mb-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-semibold uppercase tracking-[0.06em] text-muted-fg/50">
              {side}
            </div>
            <CitedProofSlot artifactId={entry.artifactId} caption={entry.label} compact />
          </div>
        ))}
      </div>
      {block.caption ? (
        <p className="mb-0 mt-2 font-sans text-[length:calc(var(--chat-font-size)*12/14)] leading-5 text-fg/74">
          {block.caption}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The small picture under a "Filed proof" action row. A click opens it full
 * size in place, as the proof drawer would, without going through the drawer.
 * It draws nothing until the record loads, and nothing for a record that is
 * gone or cannot show a picture: the row's words already say what was filed.
 */
export function ProofActionThumbnail({ artifactId, height }: { artifactId: string; height: number }) {
  const state = useCitedProofArtifact(artifactId);
  if (state.status !== "ready") return null;
  return <ProofActionThumbnailMedia artifact={state.artifact} height={height} />;
}

function ProofActionThumbnailMedia({ artifact, height }: { artifact: ComputerUseArtifactView; height: number }) {
  const { allowLocalArtifactProtocol } = useContext(ProofCitationContext);
  const { containerRef, preview, fullPreview, failed, explanation, onMediaError } = useArtifactPreview<HTMLSpanElement>(
    artifact,
    allowLocalArtifactProtocol,
  );
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const image = isImageArtifact(artifact);
  const video = isVideoArtifact(artifact);
  const text = artifact.description?.trim() || artifact.title;
  if (!image && !video) return null;
  return (
    <span ref={containerRef} data-proof-action-thumbnail={artifact.id} className="block" style={{ height }}>
      {preview && !failed ? (
        <button
          type="button"
          className="block h-full overflow-hidden rounded-md border border-fg/[0.08] bg-black/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/45"
          aria-label={`Enlarge ${text}`}
          onClick={() => setLightboxOpen(true)}
        >
          {image ? (
            <img src={preview} alt={text} onError={onMediaError} className="m-0 block h-full w-auto object-contain" />
          ) : (
            <video src={preview} muted playsInline preload="metadata" onError={onMediaError} aria-label={text} className="m-0 block h-full w-auto object-contain" />
          )}
        </button>
      ) : null}
      {lightboxOpen && preview ? (
        <React.Suspense fallback={null}>
          <ArtifactLightbox
            artifact={artifact}
            preview={fullPreview ?? preview}
            placeholder={preview}
            failed={failed}
            failureText={externalArtifactUrl(artifact.uri) ? "This proof lives at its source." : explanation}
            onMediaError={onMediaError}
            onClose={() => setLightboxOpen(false)}
          />
        </React.Suspense>
      ) : null}
    </span>
  );
}
