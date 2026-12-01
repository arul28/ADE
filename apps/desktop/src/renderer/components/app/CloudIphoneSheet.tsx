import { useCallback, useRef, useState } from "react";
import { DeviceMobile } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import { CLOUD_PHONE_IDLE_MINUTES, CLOUD_PHONE_MODELS, CLOUD_PHONE_MAX_MINUTES, cloudPhoneDeviceOf } from "../../../shared/cloudPhone";
import { ipcErrorMessage } from "../../lib/format";
import { navigateToAppTarget } from "../../lib/openExternal";
import { fixedFrameOf, fixedRect, fixedViewport } from "../../lib/webZoom";
import {
  cloudPhoneIsUp,
  cloudPhoneMinutesLeft,
  formatPhoneSpan,
  CLOUD_PHONE_ALREADY_STOPPED as ALREADY_STOPPED,
  keepCloudPhoneOn,
  readCloudPhoneStatus,
  useCloudPhoneIdleCountdown,
  useCloudPhoneLive,
} from "../../state/cloudPhoneLive";
import { useCloudAccount } from "../../state/cloudAccountStore";
import { cloudPhonePriceWords } from "../../../shared/cloudAdPriceWords";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { InlineErrorNotice } from "../ui/notice/InlineErrorNotice";
import { HeaderSheet } from "./HeaderSheet";
import { BRAND } from "../../../shared/brand";

/*
 * The DAEX Cloud iPhone's sheet: what the account's phone does now, its price,
 * and Keep on / Stop. Opened from the top bar (`CloudIphoneTopBarButton`) or
 * from the mark of a session that drives the phone (`SessionToolUseMarks`).
 */

/** The sheet's width (`w-[300px]`). */
const SHEET_WIDTH_PX = 300;

/** Where the sheet hangs: its top, and its right edge or its left one. */
export type CloudIphoneSheetPos = { top: number; right: number; left?: undefined } | { top: number; left: number; right?: undefined };

/** Where the phone's sheet hangs: under the button that opened it. */
export function useCloudIphoneSheetAnchor() {
  const [pos, setPos] = useState<CloudIphoneSheetPos | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setPos(null), []);
  const toggle = useCallback(() => {
    const el = buttonRef.current;
    if (!el) return;
    setPos((current) => {
      if (current) return null;
      // Hangs under the button, in the viewport frame the sheet is written in:
      // right-aligned to it, or left-aligned where that would leave the screen
      // (a mark on a Work row, at the window's left).
      const frame = fixedFrameOf(null);
      const rect = fixedRect(frame, el.getBoundingClientRect());
      if (rect.right < SHEET_WIDTH_PX + 8) return { top: rect.bottom + 6, left: Math.max(8, rect.left) };
      return { top: rect.bottom + 6, right: Math.max(8, fixedViewport(frame).width - rect.right) };
    });
  }, []);
  return { pos, open: pos != null, buttonRef, close, toggle };
}

/**
 * The phone's sheet: what it does now, its price, and Keep on / Stop. Opened
 * from the top bar or from the mark of a session that drives it; `inUseBy`
 * names that session ("Fix login (Studio Mac)").
 */
export function CloudIphoneSheet({
  pos,
  pin,
  onClose,
  inUseBy = null,
}: {
  pos: CloudIphoneSheetPos;
  pin: OpenProjectBinding | null;
  onClose: () => void;
  inUseBy?: string | null;
}) {
  const live = useCloudPhoneLive();
  const panelRef = useRef<HTMLDivElement>(null);
  const { now, stopAt, warn } = useCloudPhoneIdleCountdown(live, cloudPhoneIsUp(live), true);
  return (
    <HeaderSheet
      open
      panelRef={panelRef}
      icon={<DeviceMobile size={15} weight="regular" className="shrink-0 text-fg/80" />}
      title={`${BRAND.CLOUD_NAME} iPhone`}
      ariaLabelledBy="cloud-iphone-sheet-title"
      width="w-[300px]"
      panelStyle={pos.left != null ? { top: pos.top, left: pos.left, right: "auto" } : { top: pos.top, right: pos.right, left: "auto" }}
      onClose={onClose}
    >
      <CloudIphoneDetails now={now} warn={warn} stopAt={stopAt} pin={pin} inUseBy={inUseBy} onDone={onClose} />
    </HeaderSheet>
  );
}

function CloudIphoneDetails({
  now,
  warn,
  stopAt,
  pin,
  inUseBy,
  onDone,
}: {
  now: number;
  warn: boolean;
  stopAt: number | null;
  pin: OpenProjectBinding | null;
  inUseBy: string | null;
  onDone: () => void;
}) {
  const live = useCloudPhoneLive();
  const phone = live.status?.phone ?? null;
  const minutes = live.status?.minutes ?? null;
  // The iPhone draws from the account's credits (account level, no pin).
  const account = useCloudAccount();
  const words = cloudUnitWords(account);
  const [busy, setBusy] = useState<"stop" | "keep" | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!phone) return null;
  const model = CLOUD_PHONE_MODELS[cloudPhoneDeviceOf(phone.device)];
  const starting = phone.state === "starting";
  const left = cloudPhoneMinutesLeft(live, now);
  const stopping = stopAt != null && stopAt - now <= 0;

  const act = (what: "stop" | "keep") => {
    if (busy) return;
    setBusy(what);
    setError(null);
    const call = what === "stop"
      ? window.ade.cloudPhone.stop(pin).then(() => readCloudPhoneStatus(pin)).then(() => { onDone(); return null; })
      : keepCloudPhoneOn(pin);
    void call
      .then(setError, (caught: unknown) => setError(caught instanceof Error ? ipcErrorMessage(caught) : String(caught)))
      .finally(() => setBusy(null));
  };

  const rows: Array<{ label: string; value: string; warn?: boolean }> = [
    { label: "Device", value: `${model.label} · iOS 27` },
    { label: "State", value: starting ? (phone.queueUntil ? "Waiting for a free phone" : "Starting") : "On" },
  ];
  if (inUseBy) rows.push({ label: "In use by", value: inUseBy });
  if (!starting && phone.readyAt) rows.push({ label: "On for", value: `${formatPhoneSpan(now - phone.readyAt, false)} of ${CLOUD_PHONE_MAX_MINUTES / 60} h at most` });
  // Pricing v3: what it costs now, and why the full price when ads are on.
  const price = cloudPhonePriceWords(account, words, phone.state === "ready");
  if (price) rows.push({ label: phone.state === "ready" ? "Costs now" : "Price", value: price.text });
  if (price?.reason) rows.push({ label: "", value: price.reason });
  if (left != null && minutes) rows.push({ label: "Credits left", value: `${words.milli(left * words.phoneMilliPerMinute)}, about ${left} min` });
  if (!starting && stopAt != null) {
    rows.push({ label: "Idle stop", value: stopping ? "due now" : `in ${formatPhoneSpan(stopAt - now, warn)} with no input`, warn });
  }

  return (
    <div className="flex flex-col gap-2.5 p-4 pt-3" data-testid="cloud-iphone-details">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-sans text-[11.5px]">
        {rows.map((row) => (
          <div key={row.label || row.value} className="contents">
            <dt className="text-muted-fg">{row.label}</dt>
            <dd className={cn("min-w-0 text-fg/90 tabular-nums", row.warn && "text-warning")}>{row.value}</dd>
          </div>
        ))}
      </dl>
      {phone.stopNotice ? <p className="font-sans text-[11px] text-warning">{phone.stopNotice}</p> : null}
      <p className="font-sans text-[11px] leading-snug text-muted-fg">
        One phone for the account: every chat that uses ios@cloud drives this one. It stops after {CLOUD_PHONE_IDLE_MINUTES} minutes with no command or input.
      </p>
      {error ? (
        <InlineErrorNotice
          id="cloud_iphone.top_bar"
          message={error}
          report={error === ALREADY_STOPPED ? false : undefined}
          onDismiss={() => setError(null)}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          casing="sentence"
          onClick={() => {
            onDone();
            navigateToAppTarget({ kind: "settings", tab: "ade-cloud" });
          }}
        >
          Credits
        </Button>
        {!starting ? (
          <Button variant="outline" size="sm" casing="sentence" disabled={busy != null} onClick={() => act("keep")}>
            {busy === "keep" ? "Keeping on…" : "Keep on"}
          </Button>
        ) : null}
        <Button variant="danger" size="sm" casing="sentence" disabled={busy != null} onClick={() => act("stop")}>
          {busy === "stop" ? "Stopping…" : "Stop"}
        </Button>
      </div>
    </div>
  );
}
