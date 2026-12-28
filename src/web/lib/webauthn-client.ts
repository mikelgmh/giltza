import { apiUrl } from "./api";
import { codedError } from "./errors";

/**
 * WebAuthn browser ceremonies for the ADMINISTRATOR passkeys (register
 * in Ajustes / discoverable sign-in at /login). Hand-rolled JSON
 * conversion (no @simplewebauthn/browser dependency), same approach as
 * the guest passkeys in GuestView.vue; the server does all crypto
 * verification and challenge bookkeeping.
 */

export function webauthnSupported(): boolean {
  return typeof window !== "undefined" && !!window.PublicKeyCredential;
}

function b64urlDecode(input: string): ArrayBuffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const paddedStr = padded.padEnd(Math.ceil(padded.length / 4) * 4, "=");
  const binary = atob(paddedStr);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer as ArrayBuffer;
}

function bufferToB64url(data: ArrayBuffer | Uint8Array): string {
  const bytes = new Uint8Array(data instanceof Uint8Array ? data.buffer : data, data instanceof Uint8Array ? data.byteOffset : 0, data.byteLength);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function credentialToJson(cred: any): any {
  if (cred && typeof cred.toJSON === "function") return cred.toJSON();
  const response: Record<string, string> = {
    clientDataJSON: bufferToB64url(cred.response.clientDataJSON),
  };
  if (cred.response.attestationObject) response.attestationObject = bufferToB64url(cred.response.attestationObject);
  if (cred.response.authenticatorData) response.authenticatorData = bufferToB64url(cred.response.authenticatorData);
  if (cred.response.signature) response.signature = bufferToB64url(cred.response.signature);
  if (cred.response.userHandle) response.userHandle = bufferToB64url(cred.response.userHandle);
  return {
    id: bufferToB64url(cred.rawId),
    type: cred.type,
    rawId: bufferToB64url(cred.rawId),
    response,
    clientExtensionResults: typeof cred.getClientExtensionResults === "function" ? cred.getClientExtensionResults() : {},
    authenticatorAttachment: cred.authenticatorAttachment ?? null,
  };
}

function passkeyCodedError(code: string): Error & { code: string } {
  const err = new Error(code) as Error & { code: string };
  err.code = code;
  return err;
}

/** Map browser DOMExceptions from a WebAuthn ceremony to stable error codes (same mapping as GuestView). */
function normalizePasskeyError(e: unknown): Error & { code?: string } {
  const err = e as Error & { code?: string };
  if (err?.code && err.code.startsWith("passkey_")) return err;
  const name = (e as { name?: string })?.name ?? "";
  let code = "passkey_invalid";
  if (name === "NotAllowedError" || name === "AbortError") code = "passkey_cancelled";
  else if (name === "NotSupportedError" || name === "InvalidStateError") code = "passkey_unsupported";
  else if (name === "SecurityError") code = "passkey_not_configured";
  const mapped = passkeyCodedError(code);
  mapped.message = err?.message || code;
  if (name) mapped.name = name;
  return mapped;
}

async function postJson(path: string, payload: Record<string, unknown>): Promise<any> {
  const res = await fetch(apiUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
  return res.json().catch(() => ({}));
}

/**
 * Register a new administrator passkey (label optional). The current
 * password rides along to the register call: the server requires it as
 * step-up, so a session alone cannot enroll a new credential.
 */
export async function registerAdminPasskey(label?: string, currentPassword?: string): Promise<void> {
  if (!webauthnSupported()) throw passkeyCodedError("passkey_unsupported");
  const rawOptions = await postJson("/api/giltza/auth/passkeys/register-options", {});
  const publicKey = {
    ...rawOptions,
    challenge: b64urlDecode(rawOptions.challenge),
    user: { ...rawOptions.user, id: b64urlDecode(rawOptions.user.id) },
    excludeCredentials: (rawOptions.excludeCredentials ?? []).map((c: any) => ({
      ...c,
      id: b64urlDecode(c.id),
    })),
  };
  let attestation: any;
  try {
    const cred = await navigator.credentials.create({ publicKey });
    if (!cred) throw passkeyCodedError("passkey_cancelled");
    attestation = credentialToJson(cred);
  } catch (e) {
    throw normalizePasskeyError(e);
  }
  await postJson("/api/giltza/auth/passkeys/register", {
    response: attestation,
    ...(currentPassword ? { currentPassword } : {}),
    ...(label?.trim() ? { label: label.trim() } : {}),
  });
}

/**
 * Discoverable administrator passkey sign-in: no username is typed, the
 * resident passkey identifies the account. Resolves when the server has
 * issued the session cookie (the caller then navigates to `/`).
 */
export async function authenticateAdminPasskey(): Promise<void> {
  if (!webauthnSupported()) throw passkeyCodedError("passkey_unsupported");
  const ceremonyId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `ceremony-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const rawOptions = await postJson("/api/giltza/auth/passkeys/authentication-options", { ceremonyId });
  const publicKey = {
    ...rawOptions,
    challenge: b64urlDecode(rawOptions.challenge),
    allowCredentials: (rawOptions.allowCredentials ?? []).map((c: any) => ({
      ...c,
      id: b64urlDecode(c.id),
    })),
  };
  let assertion: any;
  try {
    const cred = await navigator.credentials.get({ publicKey });
    if (!cred) throw passkeyCodedError("passkey_cancelled");
    assertion = credentialToJson(cred);
  } catch (e) {
    throw normalizePasskeyError(e);
  }
  await postJson("/api/giltza/auth/passkeys/authenticate", { ceremonyId, response: assertion });
}
