/* @vitest-environment jsdom */

import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { CloudPhoneStatusView } from "../../shared/cloudPhone";
import { publishCloudPhoneStatus, useCloudPhoneHeldBy } from "./cloudPhoneLive";

/**
 * Pricing v3: a chat names the account's cloud iPhone on its ad proofs only
 * while it holds the phone. A phone read that names the chat and a live phone
 * is enough: no account read has to name the phone first (one read before the
 * phone started would hide it, and the phone stayed at the full price).
 */
describe("useCloudPhoneHeldBy", () => {
  let readAt = Date.now();
  const status = (phoneState: "ready" | "ended", chatSessionId: string | null) => ({
    access: "on",
    minutes: null,
    phone: { id: "phone-1", state: phoneState, device: "iphone", readyAt: 1, queueUntil: null, endReason: null, stopNotice: null },
    capabilities: [],
    supported: true,
    reason: null,
    lastActivityAt: null,
    chatSessionId,
  }) as unknown as CloudPhoneStatusView;

  it.each([
    { name: "the chat the read names holds the live phone", phone: "ready", names: "chat-a", priced: true, held: "phone-1" },
    { name: "another chat does not", phone: "ready", names: "chat-b", priced: true, held: null },
    { name: "an ended phone is held by nobody", phone: "ended", names: "chat-a", priced: true, held: null },
    { name: "an account Pricing v3 does not price gives no phone proof", phone: "ready", names: "chat-a", priced: false, held: null },
  ] as const)("$name", ({ phone, names, priced, held }) => {
    readAt += 1_000;
    publishCloudPhoneStatus(status(phone, names), readAt);
    const { result } = renderHook(() => useCloudPhoneHeldBy("chat-a", priced));
    expect(result.current).toBe(held);
  });
});
