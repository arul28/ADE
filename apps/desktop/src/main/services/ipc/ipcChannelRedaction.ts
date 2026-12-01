import { IPC } from "../../../shared/ipc";

/**
 * Channel-aware redaction: these channels carry sensitive payloads (commands,
 * env vars, typed text, terminal data, credentials) that must NOT land in
 * structured trace logs. Redact by replacing the field with `[redacted]`
 * before the generic summarizer descends into the args.
 *
 * Lives outside `registerIpc` so the contract is reachable from a test. A
 * channel dropping out of this map is a silent leak — nothing else fails.
 */
export const ipcChannelRedactionMap: Record<string, ReadonlySet<string>> = {
  [IPC.appControlLaunch]: new Set(["command", "env"]),
  [IPC.appControlLaunchInTerminal]: new Set(["command", "env"]),
  [IPC.appControlTypeText]: new Set(["text"]),
  [IPC.appControlDispatchKey]: new Set(["text", "unmodifiedText", "key", "code"]),
  [IPC.terminalWrite]: new Set(["data"]),
  [IPC.ptySendToSession]: new Set(["text"]),
  [IPC.ptyWrite]: new Set(["data"]),
  [IPC.agentChatTypeIntoCli]: new Set(["text"]),
  [IPC.appOpenExternal]: new Set(["url"]),
  // A link a user handed to a browser can be a signed or presigned URL, or an
  // OAuth callback still carrying its `code`.
  [IPC.appOpenInBrowser]: new Set(["url"]),
  [IPC.builtInBrowserNavigate]: new Set(["url"]),
  [IPC.builtInBrowserCreateTab]: new Set(["url"]),
  [IPC.builtInBrowserShowPanel]: new Set(["url"]),
  [IPC.transcriptionTranscribe]: new Set(["pcm"]),
  [IPC.accountPollLogin]: new Set(["sessionId"]),
  [IPC.accountCancelLogin]: new Set(["sessionId"]),
  [IPC.accountPairMachine]: new Set(["machineKey"]),
  [IPC.accountRenameMachine]: new Set(["machineKey", "customName"]),
  [IPC.accountRemoveMachine]: new Set(["machineKey"]),
  [IPC.accountForgetMachine]: new Set(["machineKey"]),
  [IPC.accountUnforgetMachine]: new Set(["machineKey"]),
  // A phone's name is the person's own text, like a computer's.
  [IPC.attentionRenameDevice]: new Set(["deviceId", "customName"]),
  // A Pi sign-in prompt answer is the credential itself when Pi asks for an
  // API key, so it must never reach a verbose IPC trace.
  [IPC.aiPiLoginSubmit]: new Set(["value"]),
  // A code pasted from a sign-in page finishes that sign-in on its own.
  [IPC.providerInstancesLoginSubmitCode]: new Set(["code"]),
  [IPC.aiCliLoginSubmitCode]: new Set(["code"]),
  [IPC.cloudLaunchSignInCode]: new Set(["code"]),
  // Both key-store channels carry the raw provider credential as `key`.
  // These entries are the ONLY thing redacting it: the generic guard below
  // does not treat a bare `key` as a secret, because it is the ordinary word
  // for a lookup key on channels that carry nothing sensitive.
  [IPC.aiStoreApiKey]: new Set(["key"]),
  [IPC.aiSetOpencodeProviderKey]: new Set(["key"]),
  // Passwords & Secrets: a saved value travels inside `args` (`saveSecret`'s
  // value, `importSecrets`' entries). The trace keeps only the action name.
  [IPC.passwordsCall]: new Set(["args"]),
  // An answer can be a secret: the private secret card and every `isSecret`
  // question send their value here, under a generic word.
  [IPC.agentChatRespondToInput]: new Set(["answers", "responseText"]),
  // The quick prompt's message and its files, on their way from the box to
  // the project window that sends them. The answer carries no typed text.
  [IPC.quickPromptBoxSubmit]: new Set(["text", "files"]),
};

/**
 * Field names whose VALUE is a secret whatever channel it arrived on.
 *
 * The channel map above is the specific statement; this is the backstop for a
 * channel nobody remembered to list. Data rather than a boolean chain so the
 * two kinds of rule stay visibly different: a SUBSTRING match is a family of
 * names (`apiToken`, `refresh_token`), an EXACT match is one name that would
 * over-match as a substring.
 *
 * A bare `key` is deliberately NOT here. It reads as a credential and is one
 * on the key-store channels — which the channel map above names outright —
 * but it is also the ordinary word for a lookup key
 * (`projectSetRecentPinned { key, pinned }`), and blanking it generically
 * empties the traces that exist to explain those calls.
 *
 * Lives here rather than in `registerIpc` so the contract has a test.
 */
const SECRET_SUBSTRINGS = ["token", "secret", "password", "authorization"] as const;
const SECRET_EXACT = ["apikey", "api_key", "pairingpin", "pairing_pin"] as const;

export function shouldRedactIpcKey(key: string | undefined): boolean {
  if (!key) return false;
  const normalized = key.toLowerCase();
  return SECRET_SUBSTRINGS.some((needle) => normalized.includes(needle))
    || SECRET_EXACT.some((name) => normalized === name);
}

export function redactIpcArgsForChannel(channel: string, args: unknown[]): unknown[] {
  const redactKeys = ipcChannelRedactionMap[channel];
  if (!redactKeys || redactKeys.size === 0) return args;
  return args.map((arg) => {
    if (!arg || typeof arg !== "object" || Array.isArray(arg)) return arg;
    const record = arg as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(record)) {
      out[key] = redactKeys.has(key) ? "[redacted]" : val;
    }
    return out;
  });
}
