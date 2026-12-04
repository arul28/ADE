/**
 * The dialogs of Settings › Passwords & Secrets. Each talks to this
 * computer's brain: the vault is the account's, and a this-computer-only
 * secret lives here.
 *
 * Each one is mounted only while it is open, so its fields — a password or a
 * secret value included — live no longer than the dialog itself. Closing it
 * unmounts the component and the value is gone from the renderer.
 */
import { useMemo, useRef, useState } from "react";
import { CaretRight, Eye, EyeSlash, FileText, Key, Password, ShieldWarning } from "@phosphor-icons/react";
import { SECRET_NAME_PATTERN, SECRET_NAME_RULE, type PasswordItemSummary, type PasswordsProject, type PasswordsStatus } from "../../../../shared/types/passwords";
import { Dialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { errorText, groupScope, personCheckDeclined, rowScopes, scopeLabel, scopeNames, secretCopiesFor } from "./passwordsFormat";
import { SecretProjectsList } from "./SecretProjectsList";
import { BRAND } from "../../../../shared/brand";


/** The project picker of a secret: every project, then this computer's projects. */
function ProjectSelect({
  value,
  onChange,
  projects,
  label = "Project",
}: {
  value: string | null;
  onChange: (scope: string | null) => void;
  projects: readonly PasswordsProject[];
  label?: string;
}) {
  return (
    <label className="ade-pw-field">
      <span>{label}</span>
      <select className="kit-input" value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">Every project</option>
        {projects.map((project) => (
          <option key={project.scope} value={project.scope}>{project.name}</option>
        ))}
      </select>
    </label>
  );
}

/**
 * What the brain will accept as a site, checked here first so a typo is a
 * field error rather than a failed save. Bare hosts are https; http is only
 * accepted for a local address, as everywhere else in Passwords.
 */
export function normalizeSiteInput(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  // A space is never part of a host. Chromium's URL parser would otherwise
  // percent-encode it and hand back a plausible-looking origin.
  if (/\s/.test(raw)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost"
    || url.hostname.endsWith(".localhost")
    || url.hostname === "127.0.0.1"
    || url.hostname === "[::1]";
  if (url.protocol === "http:" && !local) return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.origin;
}

function FieldError({ children }: { children: string | null }) {
  if (!children) return null;
  return <span className="ade-pw-field-error" role="alert">{children}</span>;
}

/** A value you type twice a year, with a way to check what you typed. */
function SecretField({
  value,
  onChange,
  placeholder,
  autoComplete = "new-password",
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoComplete?: string;
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="ade-pw-secret-field">
      <input
        className="kit-input"
        type={shown ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete={autoComplete}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        autoFocus={autoFocus}
      />
      <button
        type="button"
        className="ade-pw-reveal"
        aria-label={shown ? "Hide value" : "Show value"}
        title={shown ? "Hide value" : "Show value"}
        onClick={() => setShown((current) => !current)}
      >
        {shown ? <EyeSlash size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
}

/**
 * The project a dialog saves for: the open project until the person picks
 * one, also when this computer's projects arrive after the dialog opened.
 */
function useScopeChoice(defaultScope: string | null): [string | null, (next: string | null) => void] {
  const [picked, setPicked] = useState<{ scope: string | null } | null>(null);
  return [picked ? picked.scope : defaultScope, (next) => setPicked({ scope: next })];
}

export function NewLoginDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (item: PasswordItemSummary) => void;
}) {
  const [title, setTitle] = useState("");
  const [site, setSite] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [notes, setNotes] = useState("");
  const [totp, setTotp] = useState("");
  const [siteError, setSiteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const siteRef = useRef<HTMLInputElement | null>(null);

  const submit = async () => {
    if (saving) return;
    const origin = normalizeSiteInput(site);
    if (!origin) {
      setSiteError(site.trim() ? "Enter an https site, or a local address." : "Enter the site this login is for.");
      siteRef.current?.focus();
      return;
    }
    if (!password) {
      setError("Enter the password.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await window.ade.passwords.saveLogin({
        ...(title.trim() ? { title: title.trim() } : {}),
        origins: [origin],
        username,
        password,
        ...(notes.trim() ? { notes } : {}),
        ...(totp.trim() ? { totpUri: totp.trim() } : {}),
      });
      setPassword("");
      setTotp("");
      onSaved(saved);
    } catch (err) {
      setPassword("");
      setError(errorText(err, `${BRAND.NAME} couldn't save this login.`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !saving) onClose(); }}
      title="New login"
      description="Saved to Passwords and offered when an agent or you sign in to this site. The agent never sees the password."
      icon={<Key size={16} weight="duotone" />}
      tone="accent"
      size="md"
      initialFocusRef={siteRef}
      dismissible={!saving}
      actions={[
        { label: saving ? "Saving…" : "Save login", variant: "solid", onClick: () => void submit(), disabled: saving, busy: saving },
        { label: "Cancel", variant: "secondary", onClick: onClose, disabled: saving },
      ]}
    >
      <form
        className="ade-pw-form"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
      >
        <label className="ade-pw-field">
          <span>Title</span>
          <input
            className="kit-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="GitHub"
            maxLength={120}
          />
        </label>
        <label className="ade-pw-field">
          <span>Site</span>
          <input
            ref={siteRef}
            className="kit-input"
            value={site}
            onChange={(event) => { setSite(event.target.value); setSiteError(null); }}
            placeholder="https://github.com"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <FieldError>{siteError}</FieldError>
        </label>
        <label className="ade-pw-field">
          <span>Username</span>
          <input
            className="kit-input"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="you@example.com"
            autoComplete="username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <div className="ade-pw-field">
          <span>Password</span>
          <SecretField value={password} onChange={setPassword} placeholder="Password" />
        </div>
        <div className="ade-pw-field">
          <span>Authenticator key</span>
          <SecretField value={totp} onChange={setTotp} placeholder="otpauth:// link or the key the site shows (optional)" />
        </div>
        <label className="ade-pw-field">
          <span>Notes</span>
          <textarea
            className="kit-input"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Anything worth remembering (optional)"
            rows={2}
          />
        </label>
        {error ? (
          <Banner layout="inline" model={{ id: "passwords-new-login-error", tone: "error", title: error, report: false }} />
        ) : null}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

export function NewSecretDialog({
  projects,
  defaultScope,
  several,
  existing,
  onClose,
  onSaved,
}: {
  projects: readonly PasswordsProject[];
  /** The open project's, when it is one of `projects`; else every project. */
  defaultScope: string | null;
  /** This computer's brain can save for several projects (`PasswordsStatus.secretsForSeveralProjects`). */
  several: boolean;
  /** Names already saved, by scope (null: every project), to say what is replaced. */
  existing: ReadonlyMap<string | null, ReadonlySet<string>>;
  onClose: () => void;
  onSaved: (item: PasswordItemSummary) => void;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  // The open project until the person picks, also when the projects arrive after the dialog opened.
  const [chosen, setChosen] = useState<Array<string | null> | null>(null);
  const picked = chosen ?? [defaultScope];
  const [moreOpen, setMoreOpen] = useState(false);
  const [deviceOnly, setDeviceOnly] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);
  // Saving for one project changes its own secret of that name, as it always
  // did. Saving for several never does: those projects are named instead.
  const wanted = name.trim();
  const taken = [...existing].flatMap(([scope, names]) => (names.has(wanted) ? [scope] : []));
  const takenNotes = new Map(taken.map((scope) => [
    scope,
    picked.length !== 1 || picked[0] !== scope
      ? `Has its own ${wanted}`
      : deviceOnly ? `Has its own ${wanted}. This computer will use the new one.` : `Has its own ${wanted}. Saving replaces it.`,
  ] as const));

  const submit = async () => {
    if (saving) return;
    const trimmed = name.trim();
    if (!SECRET_NAME_PATTERN.test(trimmed)) {
      setNameError(SECRET_NAME_RULE);
      nameRef.current?.focus();
      return;
    }
    if (!value) {
      setError("Enter the value.");
      return;
    }
    if (picked.length === 0) {
      setError("Pick at least one project.");
      return;
    }
    const own = picked.length > 1 ? taken.filter((scope) => picked.includes(scope)) : [];
    if (own.length > 0) {
      setError(`${scopeNames(own, projects)} already ${own.length === 1 ? "has its" : "have their"} own ${trimmed}. Untick ${own.length === 1 ? "it" : "them"}, or delete the old one first.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await window.ade.passwords.saveSecret({
        name: trimmed,
        value,
        projectScope: picked[0]!,
        deviceOnly,
        ...(picked.length > 1 ? { copies: { projectScopes: picked, ids: [] } } : {}),
      });
      setValue("");
      onSaved(saved);
    } catch (err) {
      setValue("");
      setError(errorText(err, `${BRAND.NAME} couldn't save this secret.`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !saving) onClose(); }}
      title="New secret"
      description="An API key or token agents can use in the commands they run. They never see its value."
      icon={<Key size={16} weight="duotone" />}
      tone="accent"
      size="md"
      initialFocusRef={nameRef}
      dismissible={!saving}
      actions={[
        { label: saving ? "Saving…" : "Save secret", variant: "solid", onClick: () => void submit(), disabled: saving, busy: saving },
        { label: "Cancel", variant: "secondary", onClick: onClose, disabled: saving },
      ]}
    >
      <form
        className="ade-pw-form"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
      >
        <label className="ade-pw-field">
          <span>Name</span>
          <input
            ref={nameRef}
            className="kit-input"
            value={name}
            onChange={(event) => { setName(event.target.value); setNameError(null); }}
            placeholder="OPENAI_API_KEY"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <FieldError>{nameError}</FieldError>
        </label>
        <div className="ade-pw-field">
          <span>Value</span>
          <SecretField value={value} onChange={setValue} placeholder="Value" />
        </div>
        {several ? (
          <SecretProjectsList
            picked={picked}
            onChange={setChosen}
            projects={projects}
            first={[defaultScope]}
            notes={takenNotes}
          />
        ) : (
          <ProjectSelect value={picked[0] ?? null} onChange={(scope) => setChosen([scope])} projects={projects} />
        )}
        <button
          type="button"
          className="ade-pw-more"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <CaretRight size={11} weight="bold" className="ade-pw-more-caret" />
          More options
        </button>
        {moreOpen ? (
          <label className="ade-pw-check">
            <input type="checkbox" checked={deviceOnly} onChange={(event) => setDeviceOnly(event.target.checked)} />
            <span>
              Keep on this computer only
              <small>Never synced. It shows, and works, only on this computer.</small>
            </span>
          </label>
        ) : null}
        {error ? (
          <Banner layout="inline" model={{ id: "passwords-new-secret-error", tone: "error", title: error, report: false }} />
        ) : null}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/**
 * Import secrets from a `.env` file the person picked on this computer: pick
 * which, and for which project. Values are shown as their length only.
 */
export function ImportEnvDialog({
  file,
  projects,
  defaultScope,
  existing,
  onClose,
  onImported,
  importNames,
}: {
  /** Entries with a value (a file picked here), or with a length only (a file on another machine). */
  file: { fileName: string; entries: Array<{ name: string; value?: string; length?: number }> };
  projects: readonly PasswordsProject[];
  defaultScope: string | null;
  /** Names already saved, by scope (null: every project), to say what is replaced. */
  existing: ReadonlyMap<string | null, ReadonlySet<string>>;
  onClose: () => void;
  onImported: (result: { imported: string[]; replaced: string[] }, scope: string | null) => void;
  /** Imports the picked names where the file is (`passwords.importLaneEnv`); else this computer saves the values. */
  importNames?: (names: string[], scope: string | null) => Promise<{ imported: string[]; replaced: string[] }>;
}) {
  const [scope, setScope] = useScopeChoice(defaultScope);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(file.entries.map((entry) => entry.name)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const taken = existing.get(scope) ?? new Set<string>();
  const allSelected = selected.size === file.entries.length;

  const submit = async () => {
    if (busy || selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      const picked = file.entries.filter((entry) => selected.has(entry.name));
      const result = importNames
        ? await importNames(picked.map((entry) => entry.name), scope)
        : await window.ade.passwords.importSecrets({
            projectScope: scope,
            entries: picked.flatMap((entry) => (typeof entry.value === "string" ? [{ name: entry.name, value: entry.value }] : [])),
          });
      onImported(result, scope);
    } catch (err) {
      setError(errorText(err, `${BRAND.NAME} couldn't import those secrets.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`Import from ${file.fileName}`}
      description="Pick the secrets to save. Agents can use them in commands but never see them."
      icon={<FileText size={16} weight="duotone" />}
      tone="accent"
      size="md"
      dismissible={!busy}
      actions={[
        {
          label: busy ? "Importing…" : `Import ${selected.size} secret${selected.size === 1 ? "" : "s"}`,
          variant: "solid",
          onClick: () => void submit(),
          disabled: busy || selected.size === 0,
          busy,
        },
        { label: "Cancel", variant: "secondary", onClick: onClose, disabled: busy },
      ]}
    >
      <div className="ade-pw-form">
        <ProjectSelect value={scope} onChange={setScope} projects={projects} label="For" />
        <div className="ade-pw-import-head">
          <span>{selected.size} of {file.entries.length} selected</span>
          <button
            type="button"
            className="ade-pw-link"
            onClick={() => setSelected(allSelected ? new Set() : new Set(file.entries.map((entry) => entry.name)))}
          >
            {allSelected ? "Clear all" : "Select all"}
          </button>
        </div>
        <div className="ade-pw-import-list" role="group" aria-label="Secrets in the file">
          {file.entries.map((entry) => (
            <label key={entry.name} className="ade-pw-import-row">
              <input
                type="checkbox"
                checked={selected.has(entry.name)}
                onChange={() => {
                  const next = new Set(selected);
                  if (next.has(entry.name)) next.delete(entry.name);
                  else next.add(entry.name);
                  setSelected(next);
                }}
              />
              <span className="ade-pw-import-name">{entry.name}</span>
              {taken.has(entry.name) ? <span className="kit-tag" data-tone="warn">Replaces</span> : null}
              <span className="ade-pw-import-len">{entry.length ?? entry.value?.length ?? 0} characters</span>
            </label>
          ))}
        </div>
        {error ? (
          <Banner layout="inline" model={{ id: "passwords-import-env-error", tone: "error", title: error, report: false }} />
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * Change a saved item's one secret part: a login's password or a secret's
 * value. Only that is sent; the brain keeps the rest of the item as it is.
 * A secret's projects can change too, with or without a new value: the brain
 * carries the saved value over, so it never comes here.
 */
export function ChangeValueDialog({
  item,
  copies,
  secrets,
  projects,
  several,
  onClose,
  onSaved,
}: {
  item: PasswordItemSummary;
  /** Every copy the row shows; a login is just itself. */
  copies: readonly PasswordItemSummary[];
  /** Every saved secret, to keep one project's own value from being written over. */
  secrets: readonly PasswordItemSummary[];
  projects: readonly PasswordsProject[];
  /** This computer's brain can save for several projects (`PasswordsStatus.secretsForSeveralProjects`). */
  several: boolean;
  onClose: () => void;
  onSaved: (item: PasswordItemSummary) => void;
}) {
  const isLogin = item.kind === "login";
  const noun = isLogin ? "password" : "value";
  const pickProjects = !isLogin && several;
  // As the dialog opened: a sync that lands while it is open changes nothing in it.
  const [before] = useState(() => rowScopes(copies, projects));
  const [picked, setPicked] = useState<Array<string | null>>(before);
  const projectsChanged = picked.length !== before.length || picked.some((scope) => !before.includes(scope));
  const taken = useMemo(() => {
    const ids = new Set(copies.map((copy) => copy.id));
    return new Set(secrets
      .filter((secret) => secret.title === item.title && !ids.has(secret.id))
      .map((secret) => groupScope(secret.projectScope, projects))
      .filter((scope) => !before.includes(scope)));
  }, [copies, secrets, projects, item.title, before]);
  const takenNotes = useMemo(() => new Map([...taken].map((scope) => [scope, `Has its own ${item.title}`] as const)), [taken, item.title]);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    if (pickProjects && picked.length === 0) {
      setError("Pick at least one project.");
      return;
    }
    if (!value && !projectsChanged) {
      setError(`Enter the new ${noun}.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = isLogin
        ? await window.ade.passwords.saveLogin({ id: item.id, password: value })
        : await window.ade.passwords.saveSecret({
            id: item.id,
            name: item.title,
            value,
            projectScope: item.projectScope,
            ...(copies.length > 1 || projectsChanged ? { copies: secretCopiesFor(copies, picked, secrets, projects) } : {}),
          });
      setValue("");
      onSaved(saved);
    } catch (err) {
      setValue("");
      setError(errorText(err, isLogin ? `${BRAND.NAME} couldn't change this password.` : `${BRAND.NAME} couldn't change this secret.`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !saving) onClose(); }}
      title={isLogin ? `Change password for ${item.title}` : `Change ${item.title}`}
      description={isLogin
        ? "The site, username and title stay as they are. Agents that sign in will use the new password."
        : "Every command that uses this secret gets the new value. Agents never see it."}
      icon={isLogin ? <Password size={16} weight="duotone" /> : <Key size={16} weight="duotone" />}
      tone="accent"
      size="md"
      dismissible={!saving}
      actions={[
        { label: saving ? "Saving…" : pickProjects ? "Save" : `Change ${noun}`, variant: "solid", onClick: () => void submit(), disabled: saving, busy: saving },
        { label: "Cancel", variant: "secondary", onClick: onClose, disabled: saving },
      ]}
    >
      <form
        className="ade-pw-form"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
      >
        <div className="ade-pw-field">
          <span>{isLogin ? "New password" : "New value"}</span>
          <SecretField value={value} onChange={setValue} placeholder={isLogin ? "New password" : pickProjects ? "Leave empty to keep the saved value" : "New value"} autoFocus />
        </div>
        {pickProjects ? (
          <SecretProjectsList
            picked={picked}
            onChange={setPicked}
            projects={projects}
            first={before}
            notes={takenNotes}
            locked={taken}
          />
        ) : null}
        {error ? (
          <Banner layout="inline" model={{ id: "passwords-change-value-error", tone: "error", title: error, report: false }} />
        ) : null}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Typed by the person to arm the reset, in lowercase so the command reads as itself. */
const RESET_WORD = "reset";

export function ResetPasswordsDialog({
  onClose,
  onReset,
}: {
  onClose: () => void;
  onReset: (status: PasswordsStatus) => void;
}) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const armed = typed.trim() === RESET_WORD;

  const submit = async () => {
    if (!armed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.ade.passwords.reset({ confirm: "reset" });
      onReset(next);
    } catch (err) {
      if (!personCheckDeclined(err)) setError(errorText(err, `${BRAND.NAME} couldn't reset Passwords.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title="Reset Passwords & Secrets"
      description="Deletes every saved login, code, passkey and secret on every computer, and starts an empty vault. Secrets kept on one computer only stay. This can't be undone."
      icon={<ShieldWarning size={16} weight="duotone" />}
      tone="error"
      size="md"
      role="alertdialog"
      initialFocusRef={inputRef}
      dismissible={!busy}
      actions={[
        { label: busy ? "Resetting…" : "Reset everything", variant: "solid", onClick: () => void submit(), disabled: !armed || busy, busy },
        { label: "Cancel", variant: "secondary", onClick: onClose, disabled: busy },
      ]}
    >
      <form
        className="ade-pw-form"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
      >
        <label className="ade-pw-field">
          <span>Type {RESET_WORD} to confirm</span>
          <input
            ref={inputRef}
            className="kit-input"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder={RESET_WORD}
            aria-label={`Type ${RESET_WORD} to confirm`}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        {error ? (
          <Banner layout="inline" model={{ id: "passwords-reset-error", tone: "error", title: error, report: false }} />
        ) : null}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
