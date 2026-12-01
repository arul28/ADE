import { useState } from "react";
import { ArrowUpRight, Megaphone } from "@phosphor-icons/react";
import type { CloudAccountState } from "../../../../shared/adeCloud";
import { CLOUD_ADS_WORDS, cloudAdsSaysOn, cloudAdsSentence, cloudAdsViewOf, cloudAdsWhereShown } from "../../../../shared/cloudAdPriceWords";
import { openExternalUrl } from "../../../lib/openExternal";
import { SettingsToggle } from "../primitives/SettingsControls";
import { keepCloudAds, setCloudAdsOn, showCloudAdsAnswerFailure } from "../../chat/sponsored/cloudAdsAnswer";
import { Button } from "../../ui/Button";

/**
 * Settings › DAEX Cloud's one ads switch (Pricing v3), across the hero under
 * the balance: the switch, the sentence the first chat says, where ads show
 * and what is sent. The prices live in "Sizes and prices" (the swap of its
 * columns shows the switch's effect). Off is one click, no dialog; a yes asks
 * a second time only when the server says so (`confirmYes`).
 *
 * Shows only while the account has `pricing` and the person's country has
 * ads (`pricing.ads.available`); elsewhere nothing about ads shows. Account
 * level, no pin. DAEX Free Models keeps its own switch.
 *
 * Where ads start on and the person hasn't answered yet, the band gives the
 * first-chat notice's answer (Keep ads / Turn off ads) in place of the
 * switch, so one person never reads two answers; both save `noticeSeen`.
 * It says ads are on only while they are (`cloudAdsSaysOn`): past the first
 * 24 hours with the notice still due, it offers "Turn on ads" instead.
 */
export function CloudAdsBand({ account }: { account: CloudAccountState }) {
  const view = cloudAdsViewOf(account);
  const [busy, setBusy] = useState(false);
  if (!view || !view.available) return null;
  // Not answered yet where ads start on: the notice's answer, as the first chat shows it.
  const unanswered = view.startsOn && !view.noticeSeen;
  const shownOn = cloudAdsSaysOn(view);
  const run = (answer: () => Promise<void>) => {
    setBusy(true);
    void answer()
      .catch((error: unknown) => showCloudAdsAnswerFailure(error, "Couldn't change ads"))
      .finally(() => setBusy(false));
  };
  return (
    <div className="adecd-ads" data-on={shownOn || undefined} role="group" aria-label={CLOUD_ADS_WORDS.label}>
      <div className="adecd-ads-switch">
        <span className="adecd-ads-icon" aria-hidden><Megaphone size={15} weight="duotone" /></span>
        <b>{CLOUD_ADS_WORDS.label}</b>
        {unanswered ? null : <SettingsToggle checked={view.on} disabled={busy} label={CLOUD_ADS_WORDS.label} onChange={(on) => run(() => setCloudAdsOn(on, account))} />}
      </div>
      <div className="adecd-ads-body">
        <p className="adecd-ads-sentence">{cloudAdsSentence(view, shownOn ? "on" : "ask")}</p>
        {unanswered ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" casing="sentence" variant="primary" disabled={busy} onClick={() => run(() => keepCloudAds(account))}>
              {shownOn ? CLOUD_ADS_WORDS.keep : CLOUD_ADS_WORDS.turnOn}
            </Button>
            <Button size="sm" casing="sentence" variant="outline" disabled={busy} onClick={() => run(() => setCloudAdsOn(false, account))}>
              {CLOUD_ADS_WORDS.turnOff}
            </Button>
          </div>
        ) : null}
        <small className="adecd-ads-fine">{cloudAdsWhereShown(account)}</small>
        <small className="adecd-ads-fine" data-quiet="">
          {CLOUD_ADS_WORDS.sends}{" "}
          <button type="button" className="adecd-linkish" onClick={() => openExternalUrl("https://ade-app.dev/privacy#sponsored")}>
            {CLOUD_ADS_WORDS.howItWorks}
            <ArrowUpRight size={10} weight="bold" aria-hidden />
          </button>
        </small>
      </div>
    </div>
  );
}
