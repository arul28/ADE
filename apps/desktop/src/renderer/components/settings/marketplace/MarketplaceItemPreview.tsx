import { useEffect, useMemo, useState } from "react";
import MarketplaceMarkdown from "./MarketplaceMarkdown";
import { Code, Eye, FileText } from "@phosphor-icons/react";
import { harnessBodyLabel, importHarnessPreset, presetSourceLabel, presetSubagentLabel } from "../../../../shared/harnessPresets";
import type { MarketplacePathPreview, MarketplaceReview } from "../../../../shared/marketplace";
import { BRAND } from "../../../../shared/brand";
import { WORK_PATH_FILE, type WorkPathCheckDefinition, type WorkPathStepDefinition } from "../../../../shared/workPaths";
import { parseAdeThemeFile, resolveTheme } from "../../../../shared/theme";
import { ThemePreview } from "../ThemePreview";
import { ProviderLogo } from "../../shared/ProviderLogos";

type Item = MarketplaceReview["item"];
const RICH_TEXT_LIMIT = 24_000;

function ReadingPreview({ item }: { item: Item }) {
  const skill = item.item.type === "skill";
  const body = skill ? item.content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "") : item.content;
  const excerpt = body.trim().slice(0, RICH_TEXT_LIMIT);
  return <div className="ade-marketplace-reading" tabIndex={0} aria-label={skill ? "Skill instructions" : "Prompt text"}>
    {skill ? <MarketplaceMarkdown text={excerpt} /> : <div className="ade-marketplace-prompt">{excerpt.split(/(\{\{[^{}\n]{1,80}\}\})/g).map((part, index) =>
      part.startsWith("{{") && part.endsWith("}}") ? <mark key={index}>{part}</mark> : part)}</div>}
    {body.trim().length > RICH_TEXT_LIMIT && <p className="ade-marketplace-status">Open Source to read the complete file.</p>}
  </div>;
}

const CHECK_KIND: Record<WorkPathCheckDefinition["type"], string> = {
  agent: "Agent reports it",
  approval: "Person only",
  script: `${BRAND.NAME} runs it`,
  skill: "Skill ran",
  proof: "Proof attached",
  "pr-checks": "PR checks pass",
};

function checkDetail(check: WorkPathCheckDefinition): string {
  if (check.type === "skill" && check.skill) return ` (${check.skill})`;
  if (check.type === "proof") return ` (at least ${check.minProof ?? 1} ${(check.minProof ?? 1) === 1 ? "item" : "items"})`;
  if (check.type === "approval") return " (person only)";
  return "";
}

function stepNeeds(step: WorkPathStepDefinition, index: number, steps: WorkPathStepDefinition[]): string | null {
  if (!step.needs) return null;
  if (!step.needs.length) return index > 0 ? "Can start right away" : null;
  return `Needs ${step.needs.map((need) => need.path
    ? `${need.path}: ${need.step}`
    : steps.find((other) => other.id === need.step)?.title ?? need.step).join(", ")}`;
}

/** Whether a `script` check's command names this file of the Path's folder, as `$DAEX_PATH_DIR/<file>` or by its relative path. */
function runNamesFile(run: string, file: string): boolean {
  return run.includes(file);
}

function ScriptBody({ path, readScript }: { path: string; readScript: (path: string) => Promise<string> }) {
  const [state, setState] = useState<{ key: string; text?: string; error?: string } | null>(null);
  const key = path;
  useEffect(() => {
    let alive = true;
    setState(null);
    readScript(path).then((text) => { if (alive) setState({ key: path, text }); },
      (failure: unknown) => { if (alive) setState({ key: path, error: failure instanceof Error ? failure.message : "This file could not be read." }); });
    return () => { alive = false; };
  }, [path, readScript]);
  // An answer for another file or reader never shows here.
  const current = state?.key === key ? state : null;
  if (current?.error) return <p className="ade-marketplace-status">{current.error} Open Source to read it.</p>;
  return <pre className="ade-marketplace-content" tabIndex={0} aria-label={path}>{current?.text ?? "Reading…"}</pre>;
}

/**
 * A Path's needed skills, its steps and checks, then what a person is about
 * to trust: every `script` check's exact command (always shown, whatever
 * files it names), the folder files that command names, and any other file
 * marked executable in Git. File text is read through the Marketplace `file`
 * action, never carried in the preview.
 */
function PathPreview({ item, path, installedSkills, readScript, onReviewed }: {
  item: Item; path: MarketplacePathPreview; installedSkills: ReadonlySet<string> | null; readScript: (path: string) => Promise<string>;
  onReviewed?: () => void;
}) {
  // The steps, every command and the file list are on screen: approval may open.
  useEffect(() => { onReviewed?.(); }, [onReviewed]);
  const [openFiles, setOpenFiles] = useState<ReadonlySet<string>>(() => new Set());
  const { definition } = path;
  const skills = [...new Set(definition.steps.flatMap((step) => [...(step.skills ?? []), ...step.checks.flatMap((check) => check.type === "skill" && check.skill ? [check.skill] : [])]))];
  const folderFiles = item.files.filter((file) => file.path !== WORK_PATH_FILE);
  const commands = definition.steps.flatMap((step, index) => step.checks.flatMap((check) => check.type === "script" && check.run
    ? [{ key: `${step.id}/${check.id}`, step: index + 1, title: check.title, run: check.run, files: folderFiles.filter((file) => runNamesFile(check.run!, file.path)) }]
    : []));
  const named = new Set(commands.flatMap((command) => command.files.map((file) => file.path)));
  const otherExecutables = folderFiles.filter((file) => file.executableInSource && !named.has(file.path));
  return <div className="ade-marketplace-path" aria-label="Path preview">
    {skills.length ? <section>
      <h4 className="ade-marketplace-path-label">Needed skills</h4>
      <div className="ade-marketplace-path-skills">{skills.map((skill) => {
        const installed = installedSkills ? installedSkills.has(skill.toLowerCase()) : null;
        return <span key={skill} className="ade-marketplace-path-skill" data-installed={installed ?? undefined}>
          <code>{skill}</code>{installed == null ? null : <span>{installed ? "Installed" : "Not installed"}</span>}
        </span>;
      })}</div>
    </section> : null}
    <section>
      <h4 className="ade-marketplace-path-label">Steps and checks</h4>
      <ol className="ade-marketplace-path-steps">{definition.steps.map((step, index) => {
        const needs = stepNeeds(step, index, definition.steps);
        return <li key={step.id} className="ade-marketplace-path-step">
          <div className="ade-marketplace-path-step-head"><span className="kit-num">{index + 1}</span><strong>{step.title}</strong>{needs ? <span className="ade-marketplace-path-aside">{needs}</span> : null}</div>
          {step.instructions ? <p>{step.instructions}</p> : null}
          <ul className="ade-marketplace-path-checks" aria-label={`Checks for ${step.title}`}>
            {step.checks.map((check) => <li key={check.id}>
              <code className="ade-marketplace-path-chip" title={CHECK_KIND[check.type]}>{check.type}</code>
              <span>{check.title}{checkDetail(check)}{check.optional ? " · Optional" : ""}{check.type === "script" && check.run ? <> · <code>{check.run}</code></> : null}</span>
              {check.covers?.length ? <span className="ade-marketplace-path-aside">covers {check.covers.join(", ")}</span> : null}
            </li>)}
          </ul>
        </li>;
      })}</ol>
    </section>
    {commands.length || otherExecutables.length ? <section className="ade-marketplace-path-scripts">
      <h4 className="ade-marketplace-path-label">Scripts in this Path</h4>
      {commands.map((command) => <figure key={command.key} className="ade-marketplace-path-script">
        <div className="ade-marketplace-path-warning"><strong>Review this command before installing</strong>
          <span>{BRAND.NAME} runs it in your lane worktree when step {command.step} checks run. <code>$DAEX_PATH_DIR</code> is this Path's folder.</span></div>
        <figcaption><span>{command.title}</span><span>Runs in lane worktree</span></figcaption>
        <pre className="ade-marketplace-content" aria-label={`Command for ${command.title}`}>{command.run}</pre>
        {command.files.map((file) => <div key={file.path} className="ade-marketplace-path-script-file">
          <figcaption><code>{file.path}</code><span>Named by this command{file.executableInSource ? " · executable in source" : ""}</span></figcaption>
          <ScriptBody path={file.path} readScript={readScript} />
        </div>)}
      </figure>)}
      {otherExecutables.map((file) => <figure key={file.path} className="ade-marketplace-path-script">
        <div className="ade-marketplace-path-warning"><strong>Review script before installing</strong>
          <span>Marked executable in Git and not named by a check. Installation saves it as an ordinary file.</span></div>
        <figcaption><code>{file.path}</code></figcaption>
        <ScriptBody path={file.path} readScript={readScript} />
      </figure>)}
    </section> : null}
    <section className="ade-marketplace-path-included">
      <h4 className="ade-marketplace-path-label">Included files</h4>
      <p className="ade-marketplace-status">A command can run or load any file in this Path's folder, not only the ones it names. Open each file to read it.</p>
      <ul className="ade-marketplace-path-file-list">{item.files.map((file) => {
        const open = openFiles.has(file.path);
        return <li key={file.path}>
          <button type="button" className="ade-marketplace-path-file" aria-expanded={open} onClick={() => setOpenFiles((current) => {
            const next = new Set(current);
            if (open) next.delete(file.path);
            else next.add(file.path);
            return next;
          })}><code>{file.path}</code><span>{(file.bytes / 1024).toFixed(1)} KB{file.executableInSource ? " · executable in source" : ""}</span></button>
          {open ? (file.path === WORK_PATH_FILE
            ? <pre className="ade-marketplace-content" tabIndex={0} aria-label={file.path}>{item.content}</pre>
            : <ScriptBody path={file.path} readScript={readScript} />) : null}
        </li>;
      })}</ul>
      <p className="ade-marketplace-path-files"><span>{item.files.length} {item.files.length === 1 ? "file" : "files"}</span><span>digest <code>{item.digest.slice(0, 7)}</code></span></p>
    </section>
  </div>;
}

type PathContext = { installedSkills: ReadonlySet<string> | null; readScript: (path: string) => Promise<string>; onReviewed?: () => void };

function VisualPreview({ item, pathContext }: { item: Item; pathContext: PathContext }) {
  if (item.item.type === "path") {
    return item.path ? <PathPreview item={item} path={item.path} {...pathContext} /> : <ReadingPreview item={item} />;
  }
  if (item.item.type === "theme") {
    const parsed = parseAdeThemeFile(item.content);
    if (!parsed.ok) return <p>{parsed.error}</p>;
    const theme = parsed.theme;
    const { palette } = resolveTheme(theme);
    return <figure className="ade-marketplace-theme">
      <ThemePreview theme={theme} height={164} />
      <figcaption>{theme.baseMode === "dark" ? "Dark" : "Light"} theme{theme.author && ` · ${theme.author}`}</figcaption>
      <dl className="ade-marketplace-swatches">{([["Background", palette.bg], ["Surface", palette.surface], ["Text", palette.fg], ["Accent", palette.accent]]).map(([name, color]) =>
        <div key={name}><i aria-hidden style={{ backgroundColor: color }} /><dt>{name}</dt><dd>{color}</dd></div>)}</dl>
    </figure>;
  }
  if (item.item.type === "custom-provider") {
    const { preset } = importHarnessPreset(item.content);
    return <div className="ade-marketplace-preset kit-card">
      <div className="ade-marketplace-preset-title"><ProviderLogo family={preset.harness} size={30} /><strong>{harnessBodyLabel(preset.harness)}</strong></div>
      <dl className="ade-marketplace-details">{[["Model", preset.model], ["Uses", presetSourceLabel(preset.source)], ["Reasoning", preset.reasoningEffort ?? "Default"], ["Subagents", presetSubagentLabel(preset)]].map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </div>;
  }
  return <ReadingPreview item={item} />;
}

export default function MarketplaceItemPreview({ item, file, readFile, busy, installedSkills = null, readScript, onPathReviewed }: {
  item: Item; file: { name: string; text: string } | null; readFile: (path: string) => void; busy: boolean;
  /** Lowercase skill names available in this project, or null when unknown. */
  installedSkills?: ReadonlySet<string> | null;
  /** Reads one file of the reviewed revision (the Marketplace `file` action), for a Path's scripts. */
  readScript: (path: string) => Promise<string>;
  /** Called once a Path's full review (steps, commands, files) is on screen. */
  onPathReviewed?: () => void;
}) {
  const [source, setSource] = useState(false);
  const visual = useMemo(() => <VisualPreview item={item} pathContext={{ installedSkills, readScript, onReviewed: onPathReviewed }} />, [item, installedSkills, readScript, onPathReviewed]);
  const primary = item.item.type === "skill" ? "SKILL.md" : item.item.type === "path" ? WORK_PATH_FILE : item.item.path.split("/").at(-1);
  return <section className="ade-marketplace-preview">
    <div className="ade-marketplace-preview-tools">
      <div className="ade-ca-tabs" aria-label="Review content">
        <button type="button" className="ade-ca-tab" onClick={() => setSource(false)} aria-pressed={!source} data-picked={!source}><Eye size={14} /> Preview</button>
        <button type="button" className="ade-ca-tab" onClick={() => setSource(true)} aria-pressed={source} data-picked={source}><Code size={14} /> Source</button>
      </div>
      <span className="ade-marketplace-status">{item.files.length} {item.files.length === 1 ? "file" : "files"} · {(item.files.reduce((sum, entry) => sum + entry.bytes, 0) / 1024).toFixed(1)} KB</span>
    </div>
    {source ? <div className="ade-marketplace-source-view">
      <label><FileText size={16} /><select aria-label="Source file" value={file?.name ?? primary} disabled={busy} onChange={(event) => readFile(event.target.value)}>
        {item.files.map((entry) => <option key={entry.path} value={entry.path}>{entry.path}{entry.executableInSource ? " · executable in source" : ""}</option>)}
      </select></label>
      <pre className="ade-marketplace-content" tabIndex={0} aria-label={file?.name ?? primary}>{file?.text ?? item.content}</pre>
    </div> : visual}
    {item.files.some((entry) => entry.executableInSource) && <p className="ade-marketplace-status">Includes files marked executable in Git. Installation saves them as ordinary files.</p>}
  </section>;
}
