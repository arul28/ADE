import { useCallback, useEffect, useRef, useState } from "react";
import { ChatCircle, GitBranch, Globe, Lock, Robot, Trash } from "@phosphor-icons/react";
import {
  CLOUD_LIMITS_PRESETS,
  CLOUD_MACHINES_PER_DAY_CHOICES,
  CLOUD_SHAPES,
  cloudLimitsPresetOf,
  describeCloudAlwaysAllowRule,
  normalizeCloudAlwaysAllowRules,
  type CloudAgentAlwaysAllowRule,
  type CloudAgentLimits,
} from "../../../shared/adeCloud";
import { IntegrationChoice } from "./integrations/IntegrationChrome";
import { Banner } from "../ui/notice";
import { ipcErrorMessage } from "../../lib/format";
import { adeCloudAccountCallFn, runAccountCall } from "../../lib/adeCloudAccountRead";
import { isWebClientMode } from "../../lib/webClientMode";
import { captureError } from "../../../shared/sentry/capture";
import { parseCodedErrorMessage } from "../../../shared/codedError";
import { BRAND } from "../../../shared/brand";

/** A save that named an older revision: another device saved first. */
const LIMITS_CHANGED_SENTENCE = `Your limits changed on another device. ${BRAND.NAME} loaded the new ones.`;

class LimitsRouteMissing extends Error {}
/** The account answered with its own sentence (a refusal, a conflict): news for the person, not an ADE bug. */
class LimitsRefused extends Error {}

/** What the card shows under the limits; `refused` carries no Report. */
type LimitsNotice = { text: string; refused: boolean };

/** The account's answer that is not a limits answer: its own sentence for a 4xx, else an ADE failure (5xx, no answer). */
function accountFailure(answer: { status: number; message: string }): Error {
  if (answer.status === 404) return new LimitsRouteMissing(answer.message);
  return answer.status >= 400 && answer.status < 500 ? new LimitsRefused(answer.message) : new Error(answer.message);
}

/**
 * A failed read or save as the card's notice. The web path throws
 * `LimitsRefused`; this desktop's main process sends the server's refusal as
 * a `limits_refused` coded message, since IPC keeps only the message.
 */
function noticeOf(error: unknown, fallback: string): LimitsNotice {
  if (error instanceof LimitsRefused) return { text: error.message || fallback, refused: true };
  const coded = parseCodedErrorMessage(error);
  if (coded.code === "limits_refused") return { text: coded.message || fallback, refused: true };
  return { text: ipcErrorMessage(error) || fallback, refused: false };
}

/**
 * Settings › ADE Cloud › What agents may do alone: what an agent may
 * do when nobody is watching (a full-auto chat, an automation), as one yes/no
 * with its limits under Yes (the preset is derived). Account-wide (the account
 * vault), so it asks this desktop's main process with no pin.
 */
export function CloudAgentLimitsCard() {
  const bridge = window.ade.cloud;
  const [limits, setLimits] = useState<CloudAgentLimits | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LimitsNotice | null>(null);
  // The web app reads and saves the limits in the account (`/cloud/limits`),
  // with no computer on. A server without the route (404) goes back to the
  // computer path, as before. The desktop's main process does the same itself.
  const [viaAccount, setViaAccount] = useState(() => isWebClientMode() && adeCloudAccountCallFn() !== null);
  // The revision the shown limits came with: a save names it, so a save over
  // another device's newer one is refused instead of undoing it.
  const revisionRef = useRef<string | null>(null);

  const readAccount = useCallback(async (): Promise<CloudAgentLimits | null> => {
    const answer = await runAccountCall({ call: "limits" });
    if (!answer) return null;
    if (!answer.ok) throw accountFailure(answer);
    if (!answer.result) return null;
    revisionRef.current = answer.result.revision;
    return answer.result.limits;
  }, []);

  const load = useCallback(async () => {
    const read = viaAccount ? readAccount : bridge?.getAgentLimits;
    if (!read) return;
    try {
      const next = await read();
      setLimits(next);
      // No answer: no computer could read them (the web app with every computer offline, or an older ADE on it).
      setError(next
        ? null
        : {
            refused: true,
            text: viaAccount
              ? `${BRAND.NAME} couldn't read what agents may do from your ${BRAND.NAME} account. Try again soon.`
              : `${BRAND.NAME} couldn't read what agents may do on their own. Connect a computer, or update ${BRAND.NAME} on it.`,
          });
    } catch (loadError) {
      if (loadError instanceof LimitsRouteMissing) {
        setViaAccount(false);
        return;
      }
      setError(noticeOf(loadError, "Couldn't read what agents may do."));
    }
  }, [bridge, readAccount, viaAccount]);

  const writeAccount = useCallback(async (next: Partial<CloudAgentLimits>): Promise<CloudAgentLimits | null> => {
    const answer = await runAccountCall({ call: "saveLimits", update: { limits: next, ifRevision: revisionRef.current } });
    if (!answer) return null;
    if (!answer.ok) {
      if (answer.code === "limits_changed") {
        const fresh = await readAccount().catch((readError: unknown) => {
          captureError(readError, { level: "warning", handled: true, fingerprint: ["ade-cloud", "limits-reread-after-conflict"] });
          return null;
        });
        if (fresh) setLimits(fresh);
        throw new LimitsRefused(LIMITS_CHANGED_SENTENCE);
      }
      throw accountFailure(answer);
    }
    if (!answer.result) return null;
    revisionRef.current = answer.result.revision;
    return answer.result.limits;
  }, [readAccount]);

  useEffect(() => {
    void load();
    const off = bridge?.onStatusChanged?.(() => { void load(); });
    return () => off?.();
  }, [bridge, load]);

  const write = viaAccount ? writeAccount : bridge?.setAgentLimits;
  if (!write || (!viaAccount && !bridge?.getAgentLimits)) return null;

  const save = async (next: Partial<CloudAgentLimits>) => {
    setBusy(true);
    setError(null);
    try {
      const saved = await write(next);
      if (saved) setLimits(saved);
    } catch (saveError) {
      setError(noticeOf(saveError, "Couldn't save that."));
    } finally {
      setBusy(false);
    }
  };

  const preset = limits ? cloudLimitsPresetOf(limits) : null;
  const setLimit = (patch: Partial<CloudAgentLimits>) => {
    if (limits) void save({ ...limits, ...patch });
  };
  const disabled = busy || limits == null;

  const unattended = limits?.unattendedSpend ?? null;
  const alwaysAllow = normalizeCloudAlwaysAllowRules(limits?.alwaysAllow);
  const showCaps = Boolean(unattended) || alwaysAllow.length > 0;
  // "Yes" starts from Balanced's limits when the saved ones are the "No" preset's leftovers.
  // Saved always-allow rules stay intact when toggling unattended spend.
  const allow = (value: boolean) => {
    if (!limits || limits.unattendedSpend === value) return;
    if (value && preset === "ask") {
      void save({
        ...CLOUD_LIMITS_PRESETS.balanced,
        ...(limits.alwaysAllow ? { alwaysAllow: limits.alwaysAllow } : {}),
      });
      return;
    }
    void save({ ...limits, unattendedSpend: value });
  };
  const removeAlwaysAllow = (ruleId: string) => {
    if (!limits) return;
    const remaining = alwaysAllow.filter((rule) => rule.id !== ruleId);
    void save({ ...limits, alwaysAllow: remaining });
  };
  const clearAlwaysAllow = () => {
    if (!limits || !alwaysAllow.length) return;
    void save({ ...limits, alwaysAllow: [] });
  };

  const ruleIcon = (rule: CloudAgentAlwaysAllowRule) => {
    if (rule.scope === "all") return <Globe size={13} weight="regular" />;
    if (rule.scope === "project") return <GitBranch size={13} weight="regular" />;
    if (rule.scope === "scout") return <Robot size={13} weight="regular" />;
    return <ChatCircle size={13} weight="regular" />;
  };

  return (
    <section id="cloud-agent-limits" data-settings-anchor="cloud-agent-limits" className="kit-card adecd-card" aria-label="What agents may do">
      <header className="kit-card-head">
        <Robot size={14} />
        What agents may do
      </header>
      <div className="kit-card-body adecd-limits">
        <p className="adecd-lead">An agent you're watching asks in its chat first unless you always allow it below. The unattended rules apply to full-auto chats and automations; outside agents (through {BRAND.NAME} MCP) may use {BRAND.CLOUD_NAME} on paid plans only.</p>
        <div className="kit-panel adecd-limit-rows">
          <div className="adecd-limit-row">
            <div><b>May unattended agents make or change computers?</b><small>Full-auto chats and automations when nobody is watching</small></div>
            <IntegrationChoice
              label="When nobody is watching, may agents make or change computers?"
              value={unattended == null ? null : unattended ? "yes" : "no"}
              disabled={disabled}
              onChange={(choice) => allow(choice === "yes")}
              options={[
                { value: "no", label: "No, they ask you first" },
                { value: "yes", label: "Yes, within these limits" },
              ]}
            />
          </div>
          {showCaps ? (
            <>
              <div className="adecd-limit-row">
                <div><b>New computers a day</b><small>Applies to unattended agents and always-allowed starts</small></div>
                <IntegrationChoice
                  label="New computers a day"
                  value={limits?.machinesPerDay ?? null}
                  disabled={disabled}
                  sentenceCase={false}
                  onChange={(count) => setLimit({ machinesPerDay: count })}
                  options={CLOUD_MACHINES_PER_DAY_CHOICES.map((count) => ({ value: count, label: String(count) }))}
                />
              </div>
              <div className="adecd-limit-row">
                <div><b>Largest size</b><small>Bigger computers use credits faster</small></div>
                <IntegrationChoice
                  label="Largest size"
                  value={limits?.maxShape ?? null}
                  disabled={disabled}
                  sentenceCase={false}
                  onChange={(maxShape) => setLimit({ maxShape })}
                  options={CLOUD_SHAPES.map((shape) => ({ value: shape.id, label: shape.label, title: `${shape.cpu} CPU · ${shape.memoryGb} GB` }))}
                />
              </div>
              {/* Off by default (every preset): a Mac start shows the person its card. Within the day's count above. */}
              {unattended ? (
                <div className="adecd-limit-row">
                  <div><b>May unattended agents start a Mac?</b><small>Cloud Macs use 5 credits a minute (4 with ads)</small></div>
                  <IntegrationChoice
                    label="When nobody is watching, may agents start a Mac?"
                    value={limits ? (limits.allowMacStart === true ? "yes" : "no") : null}
                    disabled={disabled}
                    onChange={(choice) => setLimit({ allowMacStart: choice === "yes" })}
                    options={[
                      { value: "no", label: "No, always ask me" },
                      { value: "yes", label: "Yes" },
                    ]}
                  />
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="adecd-always-block" data-testid="cloud-always-allow-section">
          <div className="adecd-always-head">
            <div>
              <b>Always allowed to start</b>
              <small>Saved from approval cards across your account (Linux lanes, Mac lanes, and Cloud iPhone). Daily limit, largest size and credits still apply.</small>
            </div>
            {alwaysAllow.length > 1 ? (
              <button
                type="button"
                className="kit-btn kit-btn-ghost adecd-always-clear"
                disabled={disabled}
                data-testid="cloud-always-allow-clear"
                onClick={clearAlwaysAllow}
              >
                Remove all
              </button>
            ) : null}
          </div>
          {alwaysAllow.length > 0 ? (
            <div className="kit-panel adecd-always-rows" role="list" aria-label="Always allowed to start lanes">
              {alwaysAllow.map((rule) => {
                const desc = describeCloudAlwaysAllowRule(rule);
                return (
                  <div
                    key={rule.id}
                    role="listitem"
                    className="adecd-always-row"
                    data-testid={`cloud-always-allow-rule-${rule.id}`}
                  >
                    <span className="adecd-always-icon" aria-hidden>{ruleIcon(rule)}</span>
                    <div className="adecd-always-text">
                      <span className="adecd-always-title">{desc.title}</span>
                      <span className="adecd-always-sub">{desc.subtitle}</span>
                    </div>
                    <span className="adecd-always-os" data-os={rule.os}>{desc.osLabel}</span>
                    <button
                      type="button"
                      className="kit-btn kit-btn-ghost adecd-always-remove"
                      disabled={disabled}
                      aria-label={`Remove ${desc.title} (${desc.osLabel})`}
                      data-testid={`cloud-always-allow-remove-${rule.id}`}
                      onClick={() => removeAlwaysAllow(rule.id)}
                    >
                      <Trash size={12} weight="regular" />
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="adecd-always-empty" data-testid="cloud-always-allow-empty">
              None saved yet. Choose an always-allow option on a cloud approval card to stop being asked for that agent, project, or all of {BRAND.NAME}.
            </p>
          )}
        </div>

        <p className="adecd-limits-note"><Lock size={12} weight="fill" /> Always yours to decide: changing a computer's size, keeping one awake for good, raising these limits, making a computer with no lane, and deleting a computer an agent didn't make.</p>
        {error ? (
          // A 409 means another device saved first and ADE loaded its limits:
          // news. A refusal says the server's sentence. Neither is a bug, so
          // neither has Report; only a throw from ADE itself does.
          <Banner
            layout="inline"
            model={{
              id: "cloud-limits-error",
              tone: error.text === LIMITS_CHANGED_SENTENCE ? "info" : error.refused ? "warning" : "error",
              title: "What agents may do",
              detail: error.text,
              actions: [{ label: "Dismiss", onClick: () => setError(null) }],
              ...(error.refused ? { report: false as const } : {}),
            }}
          />
        ) : null}
      </div>
    </section>
  );
}
