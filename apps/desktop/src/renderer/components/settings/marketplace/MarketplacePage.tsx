import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { BookOpen, DownloadSimple, GitBranch } from "@phosphor-icons/react";
import {
  OFFICIAL_MARKETPLACE, OFFICIAL_MARKETPLACE_REF,
  type MarketplaceDestination, type MarketplaceInputSource,
  type MarketplaceInstallation, type MarketplaceRequest, type MarketplaceReview,
  type MarketplaceResult,
} from "../../../../shared/marketplace";
import { BRAND } from "../../../../shared/brand";
import { allThemeOptions, parseAdeThemeFile, prepareImportedTheme } from "../../../../shared/theme";
import { useAccountStatus } from "../../../lib/account";
import { useLaneChatHandoff } from "../../../lib/laneChatHandoff";
import { useAppStore } from "../../../state/appStore";
import { useLatestCallback } from "../../../lib/stableIdentity";
import { Banner } from "../../ui/notice";
import { Dialog, confirmDialog } from "../../ui/dialog";
import { showToast } from "../../app/toast/toastStore";
import { ModernPage, ModernRow, ModernRows, ModernSection, SettingsSectionAction } from "../primitives";
import { importHarnessPreset } from "../../../../shared/harnessPresets";
import { BrowseItems, MarketplaceHero, itemType } from "./MarketplaceBrowse";
import { sourceKey, useMarketplaceCatalogs } from "./useMarketplaceCatalogs";
import "./marketplace.css";

const ItemPreview = lazy(() => import("./MarketplaceItemPreview"));
const SkillManager = lazy(() => import("./SkillFolderManager"));
const SourceManager = lazy(() => import("./MarketplaceSourceManager"));
const ProviderEditor = lazy(() => import("./MarketplaceProviderEditor"));

const OFFICIAL: MarketplaceInputSource = { url: OFFICIAL_MARKETPLACE, ref: OFFICIAL_MARKETPLACE_REF };
const DESTINATIONS: Record<MarketplaceDestination, string> = {
  library: "Personal library", project: "This project", all: "All projects on this computer",
};
function destinationOf(scope: string): MarketplaceDestination {
  return scope === "all" || scope === "library" ? scope : "project";
}

function readSources(storageKey: string): MarketplaceInputSource[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(value) ? value.filter((entry): entry is MarketplaceInputSource =>
      entry && typeof entry === "object" && typeof entry.url === "string" && entry.url.startsWith("https://")).slice(0, 12) : [];
  } catch { return []; }
}

function changeError(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Marketplace couldn’t finish this action. Try again.";
}

export default function MarketplacePage() {
  const { status, loading } = useAccountStatus();
  const [initialized, setInitialized] = useState(!loading);
  useEffect(() => { if (!loading) setInitialized(true); }, [loading]);
  const binding = useAppStore((state) => state.projectBinding);
  const owner = status.signedIn ? status.userId : null;
  if (!initialized) return <ModernPage><p role="status">Loading your marketplaces…</p></ModernPage>;
  return <MarketplaceLibrary key={JSON.stringify([owner, binding?.key])} storageKey={`ade.marketplace.sources.${owner ?? "local"}`} />;
}

function MarketplaceLibrary({ storageKey }: { storageKey: string }) {
  const request = window.ade?.marketplaceRequest;
  const lane = useAppStore((state) => state.lanes.find(({ laneType }) => laneType === "primary"));
  const activeBinding = useAppStore((state) => state.projectBinding);
  const openDraft = useLaneChatHandoff(activeBinding ?? null, { startDraftInLane: true });
  const [saved, setSaved] = useState(() => readSources(storageKey));
  const [installations, setInstallations] = useState<MarketplaceInstallation[] | null>(null);
  const [hasProject, setHasProject] = useState(false);
  const [skills, setSkills] = useState<Extract<MarketplaceResult, { action: "list" }>["skills"]>([]);
  const [showSkills, setShowSkills] = useState(false);
  const sources = useMemo(() => [OFFICIAL, ...saved.filter((entry) => sourceKey(entry) !== sourceKey(OFFICIAL))], [saved]);
  const { results, refresh, remember } = useMarketplaceCatalogs(request, sources, storageKey);
  const [view, setView] = useState<"browse" | "library" | "skills">("browse");
  const [managing, setManaging] = useState(false);
  const [providerFile, setProviderFile] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [source, setSource] = useState<MarketplaceInputSource>({ url: "" });
  const [review, setReview] = useState<MarketplaceReview | null>(null);
  const [quick, setQuick] = useState(false);
  const [target, setTarget] = useState<MarketplaceDestination>("library");
  const [approvedReviewId, setApprovedReviewId] = useState<string | null>(null);
  const approvedChoice = approvedReviewId != null && approvedReviewId === review?.reviewId;
  // A Path installs only after its full review was on screen: steps, every
  // command and the file list. Quick install never skips it.
  const [pathReviewedId, setPathReviewedId] = useState<string | null>(null);
  const isPath = review?.item.item.type === "path";
  // The reviewed snapshot: the same files whatever destination is chosen.
  const reviewedKey = review ? JSON.stringify([review.source.url, review.commit, review.item.item.id, review.item.digest]) : null;
  const pathReviewPending = isPath && (!review?.reviewId || pathReviewedId !== reviewedKey);
  const markPathReviewed = useLatestCallback(() => setPathReviewedId(reviewedKey));
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!request) return;
    let alive = true;
    void request({ action: "list" }).then((result) => {
      if (!alive || result.action !== "list") return;
      setInstallations(result.pins);
      setHasProject(result.hasProject);
      setSkills(result.skills);
      setListFailed(false);
    }, () => { if (alive) setListFailed(true); });
    return () => { alive = false; };
  }, [request, reload]);

  async function run(input: MarketplaceRequest, label: string) {
    if (!request || busy) return;
    setBusy(label);
    setError(null);
    try { return await request(input); }
    catch (error) { setError(changeError(error)); }
    finally { setBusy(null); }
  }

  function saveSources(entries: MarketplaceInputSource[]) {
    setSaved(entries);
    try { localStorage.setItem(storageKey, JSON.stringify(entries)); }
    catch { setError("Your sources are available for this visit. This device couldn’t save them."); }
  }

  async function addSource() {
    const result = await run({ action: "browse", source }, "Reading catalog");
    if (result?.action !== "browse") return;
    const entry = result.catalog.source;
    if (!sources.some((other) => sourceKey(other) === sourceKey(entry))) {
      remember(result.catalog);
      saveSources([...saved, entry]);
    }
    setAdding(false);
    setManaging(true);
  }

  function configure(content: string) {
    try {
      importHarnessPreset(content);
      setProviderFile(content);
    } catch (error) { setError(changeError(error)); }
  }

  async function preview(nextSource: MarketplaceInputSource, itemId: string, scope: MarketplaceDestination, expectedCommit?: string) {
    setApprovedReviewId(null);
    setFile(null);
    const result = await run({ action: "review", source: nextSource, itemId, scope }, "Preparing review");
    if (result?.action === "review") {
      if (expectedCommit && result.review.commit !== expectedCommit) {
        refresh(nextSource);
        setError("The source has a newer revision. Open its updated manifest to review this item.");
        return;
      }
      setReview(result.review);
      setTarget(scope);
    }
  }

  const approved = approvedChoice && !pathReviewPending;
  async function apply() {
    if (!review?.reviewId || !approved) return;
    const result = await run({ action: "apply", source: review.source, itemId: review.item.item.id, scope: target, reviewId: review.reviewId }, "Installing");
    if (result?.action === "changed") {
      setReview(null);
      setView("library");
      setReload((value) => value + 1);
      showToast({ tone: "success", title: `Installed ${review.item.name}` });
    }
  }

  async function change(pin: MarketplaceInstallation, action: "enable" | "disable" | "rollback" | "uninstall", scope = destinationOf(pin.scope)) {
    if (action === "uninstall" && !(await confirmDialog({ title: `Uninstall ${pin.current.name}?`, message: DESTINATIONS[scope], confirmLabel: "Uninstall", destructive: true }))) return;
    const libraryVersion = action === "enable" && pin.scope === "library" && scope !== "library" ? pin.current.directory : undefined;
    const result = await run({ action, key: pin.key, scope, libraryVersion }, "Updating library");
    if (result?.action === "changed") setReload((value) => value + 1);
  }

  async function openInstalledItem(pin: MarketplaceInstallation) {
    const result = await run({ action: "content", key: pin.key, scope: destinationOf(pin.scope) }, "Reading installed item");
    if (result?.action !== "content") return;
    if (pin.current.type === "prompt" && lane) {
      openDraft({ laneId: lane.id, sessionId: null, prompt: result.content });
    } else if (pin.current.type === "custom-provider") {
      configure(result.content);
    } else if (pin.current.type === "theme") {
      const parsed = parseAdeThemeFile(result.content);
      if (!parsed.ok) { setError(parsed.error); return; }
      const state = useAppStore.getState();
      const theme = prepareImportedTheme(parsed.theme, "imported", allThemeOptions(state.customThemes).map(({ id }) => id));
      state.setCustomThemes([...state.customThemes, theme]);
      state.setTheme(theme.id);
      showToast({ tone: "success", title: `Applied ${theme.name}` });
    }
  }

  async function previewFile(path: string) {
    if (!review) return;
    const result = await run({ action: "file", source: review.source, revision: review.commit, itemId: review.item.item.id, path }, "Reading file");
    if (result?.action === "file") setFile({ name: path, text: result.content });
  }

  // A Path's files, read at the reviewed revision. Not through `run`: these
  // reads run beside the page's other actions. Each file is asked for once
  // per reviewed snapshot, two at a time; the service answers them from the
  // review's own snapshot.
  const reviewSource = review?.source;
  const reviewCommit = review?.commit;
  const reviewItemId = review?.item.item.id;
  const readScript = useMemo(() => {
    const answers = new Map<string, Promise<string>>();
    let running = 0;
    const waiting: Array<() => void> = [];
    const slot = async () => {
      if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
      running += 1;
    };
    const release = () => {
      running -= 1;
      waiting.shift()?.();
    };
    return (path: string): Promise<string> => {
      const hit = answers.get(path);
      if (hit) return hit;
      const answer = (async () => {
        if (!request || !reviewSource || !reviewCommit || !reviewItemId) throw new Error("Open the review again to read this file.");
        await slot();
        try {
          const result = await request({ action: "file", source: reviewSource, revision: reviewCommit, itemId: reviewItemId, path });
          if (result.action !== "file") throw new Error("This file could not be read.");
          return result.content;
        } catch (error) {
          throw new Error(changeError(error));
        } finally {
          release();
        }
      })();
      answers.set(path, answer);
      answer.catch(() => { if (answers.get(path) === answer) answers.delete(path); });
      return answer;
    };
  }, [request, reviewSource, reviewCommit, reviewItemId]);
  const installedSkills = useMemo(() => hasProject ? new Set(skills.map(({ name }) => name.toLowerCase())) : null, [hasProject, skills]);

  if (!request) return <ModernPage><ModernSection group="marketplace" title="Marketplace" hint={`Open the ${BRAND.NAME} desktop app to manage the library on this computer.`}><span /></ModernSection></ModernPage>;

  const ReviewIcon = itemType(review?.item.item.type ?? "")?.icon ?? BookOpen;
  const message = error ? <Banner layout="inline" model={{ id: "marketplace-error", tone: "error", title: error, dismiss: { onDismiss: () => setError(null) } }} /> : null;
  return <ModernPage>
    <div className="ade-pv-provider ade-ig-page">
      <MarketplaceHero sourceCount={sources.length} manage={() => setManaging(true)} />
      <nav className="ade-marketplace-views" aria-label="Marketplace">
        {(["browse", "library", "skills"] as const).map((name) => <button type="button" key={name} aria-pressed={view === name}
          className="ade-ca-tab" data-picked={view === name} onClick={() => setView(name)}>{name === "browse" ? "Browse" : name === "library" ? "Library" : "Skills"}</button>)}
      </nav>
      {!adding && !review && !managing && message}
      {busy && !adding && !review && <p className="ade-marketplace-status" role="status">{busy}…</p>}
      {view === "browse" && <BrowseItems sources={sources} results={results} refresh={refresh} busy={!!busy}
        configure={configure} preview={(entry, id, quickInstall) => { setQuick(quickInstall); void preview(entry, id, "library"); }} />}
    </div>
    {view === "skills" && <Suspense fallback={<p role="status">Reading skill folders…</p>}><SkillManager request={request} onChanged={() => setReload((value) => value + 1)} /></Suspense>}
    {view === "library" && <>
    <ModernSection group="marketplace-installed" title="Installed" hint="A project can keep its own revision of a library item.">
      <ModernRows>
        {listFailed ? <ModernRow title="Couldn’t read the library" control={<SettingsSectionAction label="Retry" onClick={() => setReload((value) => value + 1)} />} /> : null}
        {!listFailed && !installations ? <ModernRow title="Loading the library…" /> : null}
        {!listFailed && installations?.length === 0 ? <ModernRow title="No installed items" /> : null}
        {installations?.map((pin) => {
          const scope = destinationOf(pin.scope);
          const optedOut = installations.some((entry) => entry.key === pin.key && destinationOf(entry.scope) === "project");
          const active = pin.enabled && scope !== "library" && (scope !== "all" || !optedOut) &&
            (pin.current.type !== "skill" || skills.some(({ versionDirectory }) => versionDirectory === pin.current.directory));
          const activeProjectStatus = active && hasProject ? " · Available in this project" : scope === "all" && optedOut ? " · Project override" : "";
          return <ModernRow key={`${pin.key}:${pin.scope}`} title={pin.current.name}
            hint={`${itemType(pin.current.type)?.label ?? pin.current.type} · ${DESTINATIONS[scope]} · ${pin.current.commit.slice(0, 12)}${pin.enabled ? activeProjectStatus : " · Disabled"}`}>
            <div className="ade-marketplace-actions">
              {pin.enabled && (pin.current.type === "custom-provider" || pin.current.type === "theme" || (pin.current.type === "prompt" && lane)) ? <SettingsSectionAction label={pin.current.type === "prompt" ? "Open as draft" : pin.current.type === "custom-provider" ? "Configure" : "Apply theme"} onClick={() => void openInstalledItem(pin)} /> : null}
              <SettingsSectionAction label={pin.enabled ? "Disable" : "Enable"} onClick={() => void change(pin, pin.enabled ? "disable" : "enable")} />
              {pin.enabled && scope === "library" ? <SettingsSectionAction label="Enable in all projects" onClick={() => void change(pin, "enable", "all")} /> : null}
              {pin.enabled && scope === "library" && hasProject ? <SettingsSectionAction label="Enable in this project" onClick={() => void change(pin, "enable", "project")} /> : null}
              {scope === "all" && hasProject && !optedOut ? <SettingsSectionAction label="Disable in this project" onClick={() => void change(pin, "disable", "project")} /> : null}
              <SettingsSectionAction label="Review update" onClick={() => { setQuick(false); void preview(pin.current.source, pin.current.id, scope); }} />
              {pin.previous ? <SettingsSectionAction label="Rollback" onClick={() => void change(pin, "rollback")} /> : null}
              <SettingsSectionAction label="Uninstall" onClick={() => void change(pin, "uninstall")} />
            </div>
          </ModernRow>;
        })}
      </ModernRows>
    </ModernSection>
    {hasProject ? <ModernSection group="marketplace-skills" title="Skills in this project" hint="Repository skills and enabled personal skills share the same catalog."
      actions={<SettingsSectionAction label={`View skills (${skills.length})`} onClick={() => setShowSkills(true)} />}>
      <Dialog open={showSkills} onOpenChange={setShowSkills} title="Skills in this project">
        <ul className="ade-marketplace-files ade-marketplace-skills" aria-label="Available skills">
          {skills.map(({ name, source }) => <li className="kit-row" key={name}><span>{name}</span><span>{{ project: "Repository", user: "Personal folder", marketplace: "Marketplace", bundled: `Bundled with ${BRAND.NAME}` }[source]}</span></li>)}
        </ul>
      </Dialog>
    </ModernSection> : null}

    </>}
    {managing && <Suspense fallback={<p role="status">Opening marketplaces…</p>}><SourceManager sources={sources} results={results} refresh={refresh}
      onClose={() => setManaging(false)} review={(entry, id, commit) => { setManaging(false); setQuick(false); void preview(entry, id, "library", commit); }} canAdd={saved.length < 12}
      add={() => { setSource({ url: "" }); setError(null); setManaging(false); setAdding(true); }}
      remove={(entry) => saveSources(saved.filter((s) => sourceKey(s) !== sourceKey(entry)))} /></Suspense>}
    {providerFile && <Suspense fallback={<p role="status">Opening custom provider…</p>}><ProviderEditor file={providerFile} onClose={() => setProviderFile(null)} /></Suspense>}

    <Dialog open={adding} onOpenChange={(open) => { if (!busy) setAdding(open); }} title="Add Git source" icon={<GitBranch size={18} />}
      actions={[{ label: busy ?? "Add source", onClick: () => void addSource(), disabled: !source.url.trim() || !!busy }]}>
      <div className="ade-marketplace-dialog">
        <label>HTTPS repository URL<input value={source.url} onChange={(event) => setSource({ ...source, url: event.target.value })} placeholder="https://github.com/owner/library" /></label>
        <label>Branch, tag, or commit<input value={source.ref ?? ""} onChange={(event) => setSource({ ...source, ref: event.target.value })} placeholder="HEAD" /></label>
        <label>Folder inside the repository<input value={source.folder ?? ""} onChange={(event) => setSource({ ...source, folder: event.target.value })} placeholder="Optional" /></label>
        <label className="kit-row"><input type="checkbox" checked={source.privateGithub || false} onChange={(event) => setSource({ ...source, privateGithub: event.target.checked })} /> Use GitHub authentication</label>
        <Banner layout="inline" model={{ id: "marketplace-new-source", tone: "warning", title: "This source will stay untrusted",
          detail: "Check the exact repository address before browsing. Each installation asks for its own approval." }} />
        {message}
      </div>
    </Dialog>

    <Dialog open={!!review} onOpenChange={(open) => { if (!open && !busy) { setReview(null); setError(null); } }} title={review?.item.name ?? "Review item"}
      description={review?.item.description} icon={<ReviewIcon weight="duotone" size={19} />} size="lg"
      actions={[{ label: busy ?? (review?.installed ? "Install update" : "Install item"), onClick: () => void apply(), disabled: !approved || !review?.reviewId || !!busy, icon: <DownloadSimple size={14} /> }]}>
      {review ? <div className="ade-marketplace-dialog">
        <Banner layout="inline" model={{ id: "marketplace-review", tone: "warning", title: "Review this untrusted item before installing",
          detail: `${review.source.url} · Publisher ${review.source.publisher ?? "unknown"}` }} />
        {message}
        {quick && !isPath && <SettingsSectionAction label="Show full preview" onClick={() => setQuick(false)} />}
        {(!quick || isPath) && <Suspense fallback={<p role="status">Opening preview…</p>}><ItemPreview key={JSON.stringify([review.source.url, review.commit, review.item.item.id])}
          item={review.item} file={file} busy={!!busy} readFile={(path) => void previewFile(path)}
          installedSkills={installedSkills} readScript={readScript}
          onPathReviewed={markPathReviewed} /></Suspense>}
        <dl className="ade-marketplace-details">
          <div><dt>Revision</dt><dd className="kit-num">{review.commit}</dd></div>
          <div><dt>License</dt><dd>{review.item.license ?? review.item.licensePath ?? "Unspecified"}</dd></div>
          <div><dt>Destination</dt><dd><select aria-label="Installation destination" value={target} disabled={!!busy}
            onChange={(event) => void preview(review.source, review.item.item.id, event.target.value as MarketplaceDestination)}>
            <option value="library">Personal library</option>
            {hasProject ? <option value="project">This project</option> : null}
            <option value="all">{DESTINATIONS.all}</option>
          </select></dd></div>
          {review.installed ? <div><dt>Installed revision</dt><dd className="kit-num">{review.installed.current.commit}</dd></div> : null}
        </dl>
        <p className="ade-marketplace-status">{itemType(review.item.item.type)?.effect} {target === "library" && (review.item.item.type === "skill" || review.item.item.type === "path") ? "Enable it in a project or across all projects when you’re ready to use it." : null}</p>
        {review.collision ? <p role="status">A {review.collision} skill uses this name. Earlier sources keep priority.</p> : null}
        {review.item.compatibility ? <p>{review.item.compatibility}</p> : null}
        {!review.reviewId ? <p>Private GitHub items are available to inspect here.</p> : null}
        {review.reviewId ? <label className="kit-row"><input type="checkbox" checked={approved} disabled={!!busy || pathReviewPending} onChange={(event) => setApprovedReviewId(event.target.checked ? review.reviewId : null)} /> I approve this item from this source</label> : null}
      </div> : null}
    </Dialog>
  </ModernPage>;
}
