/**
 * Small Web Crypto helpers, so the connect core runs anywhere `fetch` and
 * `crypto.subtle` exist (Node 22, Bun, Deno, edge workers, browsers).
 */

type Subtle = typeof globalThis.crypto.subtle;
type AesKey = Awaited<ReturnType<Subtle["deriveKey"]>>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function subtle(): Subtle {
  const value = globalThis.crypto?.subtle;
  if (!value) throw new Error("Web Crypto (crypto.subtle) is not available in this runtime.");
  return value;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text: string): Uint8Array {
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function randomToken(length = 32): string {
  return base64UrlEncode(randomBytes(length));
}

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

export function fromUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

export async function sha256(input: string | Uint8Array): Promise<Uint8Array> {
  const data = typeof input === "string" ? utf8(input) : input;
  return new Uint8Array(await subtle().digest("SHA-256", data));
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256(input);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** AES-256-GCM key from a secret of at least 32 bytes, via HKDF-SHA256. */
export async function deriveAesKey(secret: string | Uint8Array, info: string): Promise<AesKey> {
  const raw = typeof secret === "string" ? utf8(secret) : secret;
  if (raw.byteLength < 32) {
    throw new Error("The vault secret must be at least 32 bytes.");
  }
  const base = await subtle().importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: utf8("daex-connect/v1"), info: utf8(info) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealText(key: AesKey, plaintext: string, aad: string): Promise<string> {
  const iv = randomBytes(12);
  const sealed = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad) }, key, utf8(plaintext));
  return `v1.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(sealed))}`;
}

export async function openText(key: AesKey, sealed: string, aad: string): Promise<string> {
  const [version, ivText, bodyText] = sealed.split(".");
  if (version !== "v1" || !ivText || !bodyText) throw new Error("Unknown sealed value format.");
  const plain = await subtle().decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(ivText), additionalData: utf8(aad) },
    key,
    base64UrlDecode(bodyText),
  );
  return fromUtf8(new Uint8Array(plain));
}

/** The payload of a JWT, without verifying it. */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const value = JSON.parse(fromUtf8(base64UrlDecode(part))) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
