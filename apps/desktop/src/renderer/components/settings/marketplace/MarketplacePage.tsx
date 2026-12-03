import { useEffect, useState } from "react";
import { BookOpen, ChatText, DownloadSimple, GitBranch, Palette, Plus, Storefront, Warning } from "@phosphor-icons/react";
import {
  OFFICIAL_MARKETPLACE, OFFICIAL_MARKETPLACE_REF,
  type MarketplaceBrowse, type MarketplaceDestination, type MarketplaceInputSource,
  type MarketplaceInstallation, type MarketplaceRequest, type MarketplaceReview,
  type MarketplaceResult,
} from "../../../../shared/marketplace";
import { BRAND } from "../../../../shared/brand";
import { allThemeOptions, parseAdeThemeFile, prepareImportedTheme } from "../../../../shared/theme";
import { useAccountStatus } from "../../../lib/account";
import { useLaneChatHandoff } from "../../../lib/laneChatHandoff";
import { useAppStore } from "../../../state/appStore";
import { Banner } from "../../ui/notice";
import { Dialog, confirmDialog } from "../../ui/dialog";
import { showToast } from "../../app/toast/toastStore";
import { ModernPage, ModernRow, ModernRows, ModernSection, SettingsSectionAction } from "../primitives";
import "./marketplace.css";

const OFFICIAL = { url: OFFICIAL_MARKETPLACE, ref: OFFICIAL_MARKETPLACE_REF };
const DESTINATIONS: Record<MarketplaceDestination, string> = {
  library: "Personal library", project: "This project", all: "All projects on this computer",
};
const TYPES: Record<string, { label: string; icon: typeof BookOpen; effect: string }> = {
  skill: { label: "Skill", icon: BookOpen, effect: "Adds instructions and reference files. Enabled skills appear after repository, personal folder, and bundled skills of the same name." },
  prompt: { label: "Prompt", icon: ChatText, effect: "Saves text you can open in an editable chat draft." },
  theme: { label: "Theme", icon: Palette, effect: "Saves a theme you can apply in Appearance." },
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
  const { status } = useAccountStatus();
  const binding = useAppStore((state) => state.projectBinding);
  const owner = status.signedIn ? status.userId : null;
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
  const [catalog, setCatalog] = useState<MarketplaceBrowse | null>(null);
  const [adding, setAdding] = useState(false);
  const [source, setSource] = useState<MarketplaceInputSource>({ url: "" });
  const [review, setReview] = useState<MarketplaceReview | null>(null);
  const [target, setTarget] = useState<MarketplaceDestination>("library");
  const [approvedReviewId, setApprovedReviewId] = useState<string | null>(null);
  const approved = approvedReviewId != null && approvedReviewId === review?.reviewId;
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

  async function browse(next: MarketplaceInputSource, save: boolean) {
    const result = await run({ action: "browse", source: next }, "Reading catalog");
    if (result?.action !== "browse") return;
    const browsed = result.catalog;
    setCatalog(browsed);
    if (save) {
      const nextSaved = [browsed.source, ...saved.filter((entry) => !sameSource(entry, browsed.source))].slice(0, 12);
      setSaved(nextSaved);
      try { localStorage.setItem(storageKey, JSON.stringify(nextSaved)); } catch { /* The source remains available for this visit. */ }
      setAdding(false);
    }
  }

  async function preview(nextSource: MarketplaceInputSource, itemId: string, scope: MarketplaceDestination) {
    setApprovedReviewId(null);
    setFile(null);
    const result = await run({ action: "review", source: nextSource, itemId, scope }, "Preparing review");
    if (result?.action === "review") {
      setReview(result.review);
      setTarget(scope);
    }
  }

  async function apply() {
    if (!review?.reviewId || !approved) return;
    const result = await run({ action: "apply", source: review.source, itemId: review.item.item.id, scope: target, reviewId: review.reviewId }, "Installing");
    if (result?.action === "changed") {
      setReview(null);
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

  if (!request) return <ModernPage><ModernSection group="marketplace" title="Marketplace" hint={`Open the ${BRAND.NAME} desktop app to manage the library on this computer.`}><span /></ModernSection></ModernPage>;

  const message = error ? <Banner layout="inline" model={{ id: "marketplace-error", tone: "error", title: error, dismiss: { onDismiss: () => setError(null) } }} /> : null;
  return <ModernPage>
    <ModernSection group="marketplace" anchor="marketplace-library" title="Sources" hint="Preview skills, prompts, and themes from a Git repository."
      actions={<SettingsSectionAction label="Add Git source" icon={<Plus size={14} />} onClick={() => { setSource({ url: "" }); setError(null); setAdding(true); }} />}>
      {!adding && !review ? message : null}
      <ModernRows>
        <ModernRow title={`${BRAND.NAME} Marketplace`} hint="Published by Yoink Labs · GitHub" icon={<Storefront size={16} />}
          control={<SettingsSectionAction label="Browse" onClick={() => void browse(OFFICIAL, false)} />} />
        {saved.map((entry) => <ModernRow key={JSON.stringify([entry.url, entry.ref, entry.folder, entry.privateGithub])} title={entry.url} hint={entry.ref ?? "HEAD"} icon={<GitBranch size={16} />}
          control={<SettingsSectionAction label="Browse" onClick={() => void browse(entry, false)} />} />)}
      </ModernRows>
      {busy && !adding && !review ? <p className="ade-marketplace-status" role="status">{busy}…</p> : null}
    </ModernSection>
    {catalog ? <ModernSection group="marketplace-catalog" title={catalog.catalog.name} hint={catalog.catalog.description || catalog.source.url}>
      <Banner layout="inline" model={{ id: "marketplace-source", tone: "warning", title: "Untrusted Git source",
        detail: `${catalog.source.url} · Publisher ${catalog.source.publisher ?? "unknown"} · ${catalog.commit.slice(0, 12)}` }} />
      <ModernRows>
        {catalog.catalog.items.map((item) => {
          const meta = TYPES[item.type];
          const Icon = meta?.icon ?? BookOpen;
          return <ModernRow key={item.id} title={item.id.replaceAll("-", " ")} hint={item.supported ? meta?.label : `${item.type} · Import unavailable`} icon={<Icon size={16} />}
            control={item.supported ? <SettingsSectionAction label="Review" onClick={() => void preview(catalog.source, item.id, "library")} /> : null} />;
        })}
      </ModernRows>
    </ModernSection> : null}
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
            hint={`${TYPES[pin.current.type]?.label ?? pin.current.type} · ${DESTINATIONS[scope]} · ${pin.current.commit.slice(0, 12)}${pin.enabled ? activeProjectStatus : " · Disabled"}`}>
            <div className="ade-marketplace-actions">
              {pin.enabled && (pin.current.type === "theme" || (pin.current.type === "prompt" && lane)) ? <SettingsSectionAction label={pin.current.type === "prompt" ? "Open as draft" : "Apply theme"} onClick={() => void openInstalledItem(pin)} /> : null}
              <SettingsSectionAction label={pin.enabled ? "Disable" : "Enable"} onClick={() => void change(pin, pin.enabled ? "disable" : "enable")} />
              {pin.enabled && scope === "library" ? <SettingsSectionAction label="Enable in all projects" onClick={() => void change(pin, "enable", "all")} /> : null}
              {pin.enabled && scope === "library" && hasProject ? <SettingsSectionAction label="Enable in this project" onClick={() => void change(pin, "enable", "project")} /> : null}
              {scope === "all" && hasProject && !optedOut ? <SettingsSectionAction label="Disable in this project" onClick={() => void change(pin, "disable", "project")} /> : null}
              <SettingsSectionAction label="Review update" onClick={() => void preview(pin.current.source, pin.current.id, scope)} />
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

    <Dialog open={adding} onOpenChange={(open) => { if (!busy) setAdding(open); }} title="Add Git source" icon={<GitBranch size={18} />}
      actions={[{ label: busy ?? "Browse source", onClick: () => void browse(source, true), disabled: !source.url.trim() || !!busy }]}>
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

    <Dialog open={!!review} onOpenChange={(open) => { if (!open && !busy) { setReview(null); setError(null); } }} title={review ? `Review ${review.item.name}` : "Review item"}
      description={review?.item.description} icon={<Warning size={18} />} size="lg"
      actions={[{ label: busy ?? (review?.installed ? "Install update" : "Install item"), onClick: () => void apply(), disabled: !approved || !review?.reviewId || !!busy, icon: <DownloadSimple size={14} /> }]}>
      {review ? <div className="ade-marketplace-dialog">
        <Banner layout="inline" model={{ id: "marketplace-review", tone: "warning", title: "Review this untrusted item before installing",
          detail: `${review.source.url} · Publisher ${review.source.publisher ?? "unknown"}` }} />
        {message}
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
        <p className="ade-marketplace-status">{TYPES[review.item.item.type]?.effect} {target === "library" && review.item.item.type === "skill" ? "Enable it in a project or across all projects when you’re ready to use it." : null}</p>
        {review.collision ? <p role="status">A {review.collision} skill uses this name. Earlier sources keep priority.</p> : null}
        {review.item.compatibility ? <p>{review.item.compatibility}</p> : null}
        {!review.reviewId ? <p>Private GitHub items are available to inspect here.</p> : null}
        <ul className="ade-marketplace-files" aria-label="Item files">
          {review.item.files.map((entry) => <li key={entry.path}><button type="button" className="kit-row" onClick={() => void previewFile(entry.path)}>
            <span>{entry.path}</span><span className="kit-num">{entry.bytes} B{entry.executableInSource ? " · executable in source" : ""}</span>
          </button></li>)}
        </ul>
        <pre className="ade-marketplace-content" tabIndex={0} aria-label={file?.name ?? "Main file preview"}>{file?.text ?? review.item.content}</pre>
        {review.reviewId ? <label className="kit-row"><input type="checkbox" checked={approved} disabled={!!busy} onChange={(event) => setApprovedReviewId(event.target.checked ? review.reviewId : null)} /> I reviewed this item and its source</label> : null}
      </div> : null}
    </Dialog>
  </ModernPage>;
}

function sameSource(left: MarketplaceInputSource, right: MarketplaceInputSource): boolean {
  return left.url === right.url && left.ref === right.ref && (left.folder ?? "") === (right.folder ?? "") && !!left.privateGithub === !!right.privateGithub;
}
