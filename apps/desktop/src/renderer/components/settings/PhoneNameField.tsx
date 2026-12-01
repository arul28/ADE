import React, { useEffect, useRef, useState } from "react";
import { ArrowCounterClockwise, Check, X } from "@phosphor-icons/react";

import {
  ATTENTION_DEVICE_CUSTOM_NAME_MAX,
  attentionDeviceKindName,
  type AttentionAccountDevice,
} from "../../../shared/types";
import { SettingsTextField } from "./primitives";

/** "phone" or "iPad", for copy about one device. */
export function attentionDeviceKindNoun(phone: Pick<AttentionAccountDevice, "kind">): string {
  return phone.kind === "tablet" ? "iPad" : "phone";
}

/**
 * A typed name the way the relay cleans it (`boundedDisplayText`): control and
 * format characters out except the joiners, whitespace folded, trimmed; `null`
 * when nothing readable is left. Only for deciding whether a save changes
 * anything; the relay still cleans what it stores.
 */
function cleanedPhoneName(value: string): string | null {
  const cleaned = value.replace(/(?![\u200C\u200D])[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return cleaned.replace(/[\u200C\u200D\s]/gu, "") ? cleaned : null;
}

/**
 * A name cut to the custom-name limit in UTF-16 units, as `maxLength`
 * counts; a cut inside a surrogate pair drops the lone high half.
 */
function startingPhoneName(name: string): string {
  const cut = name.slice(0, ATTENTION_DEVICE_CUSTOM_NAME_MAX);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * A phone's name as a field, the way a computer is renamed on the account
 * page (`AccountMachineRow`): Enter or the check saves, Escape or the cross
 * cancels. A phone with a custom name also offers its own name back.
 */
export function PhoneNameField({
  phone,
  busy,
  onSave,
  onCancel,
}: {
  phone: AttentionAccountDevice;
  busy: boolean;
  onSave: (customName: string | null) => void;
  onCancel: () => void;
}) {
  const noun = attentionDeviceKindNoun(phone);
  // A reported name can be longer than a custom one, and `maxLength` does not
  // cut a starting value, so the field starts within the limit.
  const [initial] = useState(() => startingPhoneName(phone.name ?? ""));
  const [value, setValue] = useState(initial);
  // An empty field means the name the phone reports, as its placeholder says.
  const next = cleanedPhoneName(value);
  const unchanged = value === initial
    || next === (phone.customName ?? null)
    || (!phone.customName && next === (phone.reportedName ?? null));
  // Saving disables the field, which drops its focus. When a save fails the
  // field stays open, so give the focus back to it (Enter retries, Escape
  // cancels) unless the person has moved on to something else.
  const form = useRef<HTMLFormElement>(null);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      const active = document.activeElement;
      if (!active || active === document.body) form.current?.querySelector("input")?.focus();
    }
    wasBusy.current = busy;
  }, [busy]);
  return (
    <form
      ref={form}
      // The controls are taller than the title line; the negative margin
      // keeps the row the height it has at rest, so opening the field does
      // not move the row.
      style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, marginBlock: -3 }}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (unchanged) onCancel();
        else onSave(next);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <SettingsTextField
        ariaLabel={`Name for this ${noun}`}
        autoFocus
        maxLength={ATTENTION_DEVICE_CUSTOM_NAME_MAX}
        value={value}
        onChange={setValue}
        placeholder={phone.reportedName ?? attentionDeviceKindName(phone)}
        disabled={busy}
        fullWidth={false}
        style={{ height: 24, width: 200, flex: "0 1 200px" }}
      />
      <button
        type="submit"
        className="ade-modern-btn"
        data-size="sm"
        data-icon="true"
        aria-label={`Save ${noun} name`}
        title={`Save ${noun} name`}
        disabled={busy}
        style={{ flex: "none" }}
      >
        <Check size={13} weight="bold" />
      </button>
      <button
        type="button"
        className="ade-modern-btn"
        data-size="sm"
        data-icon="true"
        aria-label="Cancel rename"
        title="Cancel rename"
        disabled={busy}
        onClick={onCancel}
        style={{ flex: "none" }}
      >
        <X size={13} weight="bold" />
      </button>
      {phone.customName ? (
        <button
          type="button"
          className="ade-modern-btn"
          data-size="sm"
          data-icon="true"
          aria-label="Use device name"
          title={`Use device name (${phone.reportedName ?? attentionDeviceKindName(phone)})`}
          disabled={busy}
          onClick={() => onSave(null)}
          style={{ flex: "none" }}
        >
          <ArrowCounterClockwise size={13} weight="bold" />
        </button>
      ) : null}
    </form>
  );
}
