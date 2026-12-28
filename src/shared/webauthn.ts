import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { GuestCredential } from "@/db/guests";
import type { AdminCredential } from "@/db/admin-passkeys";
import { getEffectiveConfig } from "./setup";

/**
 * WebAuthn (passkeys) for passkey-protected guest accesses.
 *
 * In this mode the credential IS the device binding: there is no `deviceKey`
 * and no shared password authorizing an open — possession of the private key
 * plus user verification (biometric/PIN, `userVerification: "required"`)
 * signs a fresh, single-use, short-lived challenge on every open. Only the
 * public key (base64url COSE) is ever stored.
 *
 * Challenges live in process memory (like the rate limiters): the add-on /
 * standalone deployment is a single process, and a restart only invalidates
 * in-flight ceremonies — nobody is locked out permanently by that.
 */

export interface WebAuthnConfig {
  origin: string;
  rpID: string;
}

export class WebAuthnError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function isIpHostname(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "::1"
  );
}

/**
 * Pure: derive `{ origin, rpID }` from a candidate public URL, or null when
 * WebAuthn cannot run there. Browsers require a secure context and a
 * registrable-domain RP ID, so outside loopback only `https://` + a real
 * hostname qualify — LAN IPs and plain-HTTP hosts never do.
 */
export function deriveWebAuthnOrigin(raw: string | null | undefined): WebAuthnConfig | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const hostname = url.hostname.toLowerCase();
  if (!hostname) return null;
  if (isLoopbackHostname(hostname)) {
    return { origin: url.origin, rpID: hostname };
  }
  if (url.protocol !== "https:") return null;
  if (isIpHostname(hostname)) return null;
  return { origin: url.origin, rpID: hostname };
}

/**
 * Create-time gate: an explicitly configured public URL that cannot serve
 * WebAuthn (plain HTTP / IP) must block enabling passkeys. When no public
 * URL is configured yet we stay permissive — the ceremony resolves the RP
 * from the guest request origin at enrollment time and fails closed there.
 */
export function isWebAuthnExternalUrlUsable(externalUrl: string | null | undefined): boolean {
  if (!(externalUrl ?? "").trim()) return true;
  return deriveWebAuthnOrigin(externalUrl) !== null;
}

/**
 * Effective RP config for a ceremony: the configured public URL wins (so
 * credentials stay bound to one RP even when guests also reach the LAN
 * address); otherwise fall back to the origin the guest is actually on.
 */
export async function resolveWebAuthnConfig(request?: Request): Promise<WebAuthnConfig | null> {
  try {
    const eff = await getEffectiveConfig();
    const fromConfig = deriveWebAuthnOrigin(eff.externalUrl);
    if (fromConfig) return fromConfig;
  } catch {
    /* DB unavailable (tests): fall through to the request origin. */
  }
  if (request) return deriveWebAuthnOrigin(request.url);
  return null;
}

// ── Challenge store (single-use, 5 min TTL) ──

const CHALLENGE_TTL_MS = 5 * 60_000;

interface StoredChallenge {
  challenge: string;
  origin: string;
  rpID: string;
  expiresAt: number;
}

const challenges = new Map<string, StoredChallenge>();

function pruneChallenges(now = Date.now()): void {
  for (const [key, rec] of challenges) {
    if (rec.expiresAt <= now) challenges.delete(key);
  }
}

function putChallenge(key: string, rec: Omit<StoredChallenge, "expiresAt">): void {
  pruneChallenges();
  challenges.set(key, { ...rec, expiresAt: Date.now() + CHALLENGE_TTL_MS });
}

/** Consume a challenge: returned at most once, even on verification failure. */
function takeChallenge(key: string): StoredChallenge | null {
  const rec = challenges.get(key) ?? null;
  challenges.delete(key);
  if (!rec || rec.expiresAt <= Date.now()) return null;
  return rec;
}

/** Test hook. */
export function resetWebAuthnChallenges(): void {
  challenges.clear();
}

const registrationKey = (slug: string) => `reg:${slug}`;
const authenticationKey = (slug: string, entityId: string) => `auth:${slug}:${entityId}`;

// ── base64url helpers (public keys at rest) ──

export function bufferToBase64Url(data: Uint8Array): string {
  return Buffer.from(data).toString("base64url");
}

export function base64UrlToBuffer(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64url"));
}

// ── Registration ceremony ──

export async function createRegistrationOptions(args: {
  slug: string;
  guestName: string;
  config: WebAuthnConfig;
  existing: GuestCredential[];
}): Promise<Record<string, unknown>> {
  const options = await generateRegistrationOptions({
    rpName: "Giltza",
    rpID: args.config.rpID,
    userName: args.slug,
    userDisplayName: args.guestName,
    attestationType: "none",
    authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
    excludeCredentials: args.existing.map((c) => ({
      id: c.credentialId,
      transports: (c.transports ?? undefined) as never,
    })),
  });
  putChallenge(registrationKey(args.slug), {
    challenge: options.challenge,
    origin: args.config.origin,
    rpID: args.config.rpID,
  });
  return options as unknown as Record<string, unknown>;
}

export interface VerifiedRegistration {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[] | null;
  deviceType: string | null;
  backedUp: boolean;
}

export async function verifyRegistration(args: {
  slug: string;
  response: unknown;
}): Promise<VerifiedRegistration> {
  const stored = takeChallenge(registrationKey(args.slug));
  if (!stored) {
    throw new WebAuthnError("passkey_invalid", "Passkey registration challenge expired or unknown");
  }
  let result: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    result = await verifyRegistrationResponse({
      response: args.response as never,
      expectedChallenge: stored.challenge,
      expectedOrigin: stored.origin,
      expectedRPID: stored.rpID,
      requireUserVerification: true,
    });
  } catch {
    throw new WebAuthnError("passkey_invalid", "Passkey registration could not be verified");
  }
  if (!result.verified || !result.registrationInfo || !result.registrationInfo.userVerified) {
    throw new WebAuthnError("passkey_invalid", "Passkey registration could not be verified");
  }
  const cred = result.registrationInfo.credential;
  return {
    credentialId: cred.id,
    publicKey: bufferToBase64Url(cred.publicKey as Uint8Array),
    counter: cred.counter ?? 0,
    transports: cred.transports ? [...cred.transports] : null,
    deviceType: result.registrationInfo.credentialDeviceType ?? null,
    backedUp: result.registrationInfo.credentialBackedUp ?? false,
  };
}

// ── Authentication (per-open assertion) ──

export async function createAuthenticationOptions(args: {
  slug: string;
  entityId: string;
  config: WebAuthnConfig;
  credentials: GuestCredential[];
}): Promise<Record<string, unknown>> {
  const options = await generateAuthenticationOptions({
    rpID: args.config.rpID,
    allowCredentials: args.credentials.map((c) => ({
      id: c.credentialId,
      transports: (c.transports ?? undefined) as never,
    })),
    userVerification: "required",
  });
  putChallenge(authenticationKey(args.slug, args.entityId), {
    challenge: options.challenge,
    origin: args.config.origin,
    rpID: args.config.rpID,
  });
  return options as unknown as Record<string, unknown>;
}

/** Stored credential shape both guest and admin assertions verify against. */
export interface StoredWebAuthnCredential {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[] | null;
}

async function verifyStoredAssertion(args: {
  stored: StoredChallenge;
  response: unknown;
  credential: StoredWebAuthnCredential;
}): Promise<{ newCounter: number }> {
  const stored = args.stored;
  let result: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    result = await verifyAuthenticationResponse({
      response: args.response as never,
      expectedChallenge: stored.challenge,
      expectedOrigin: stored.origin,
      expectedRPID: stored.rpID,
      credential: {
        id: args.credential.credentialId,
        publicKey: base64UrlToBuffer(args.credential.publicKey) as never,
        counter: args.credential.counter,
        transports: (args.credential.transports ?? undefined) as never,
      },
      requireUserVerification: true,
    });
  } catch {
    throw new WebAuthnError("passkey_invalid", "Passkey assertion could not be verified");
  }
  if (!result.verified || !result.authenticationInfo.userVerified) {
    throw new WebAuthnError("passkey_invalid", "Passkey assertion could not be verified");
  }
  const newCounter = result.authenticationInfo.newCounter;
  // Clone detection: synced passkeys always report 0 — accept only the
  // 0→0 case; device-bound authenticators must strictly advance.
  const counterOk =
    newCounter > args.credential.counter || (newCounter === 0 && args.credential.counter === 0);
  if (!counterOk) {
    throw new WebAuthnError("passkey_invalid", "Passkey signature counter did not advance");
  }
  return { newCounter };
}

export async function verifyAuthentication(args: {
  slug: string;
  entityId: string;
  response: unknown;
  credential: GuestCredential;
}): Promise<{ newCounter: number }> {
  const stored = takeChallenge(authenticationKey(args.slug, args.entityId));
  if (!stored) {
    throw new WebAuthnError("passkey_invalid", "Passkey challenge expired or unknown");
  }
  return verifyStoredAssertion({ stored, response: args.response, credential: args.credential });
}

// ── Administrator passkeys (standalone local account, /login sign-in) ──
// Same RP/challenge machinery as guests, but bound to the sole local
// account. Registration requires an existing admin session (enforced by
// the routes); authentication is discoverable (resident key, no username
// typed) keyed by a client-generated ceremony id so concurrent tabs do
// not clobber each other's challenge. Password login stays available.

const adminRegistrationKey = (username: string) => `admin-reg:${username}`;
const adminAuthenticationKey = (ceremonyId: string) => `admin-auth:${ceremonyId}`;

/** Pure: a ceremony id is client-generated (uuid) and only keys the challenge slot. */
export function isValidCeremonyId(raw: unknown): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9-]{8,128}$/.test(raw);
}

export async function createAdminRegistrationOptions(args: {
  username: string;
  userId: Uint8Array;
  config: WebAuthnConfig;
  existing: AdminCredential[];
}): Promise<Record<string, unknown>> {
  const options = await generateRegistrationOptions({
    rpName: "Giltza",
    rpID: args.config.rpID,
    userID: args.userId,
    userName: args.username,
    userDisplayName: args.username,
    attestationType: "none",
    authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
    excludeCredentials: args.existing.map((c) => ({
      id: c.credentialId,
      transports: (c.transports ?? undefined) as never,
    })),
  });
  putChallenge(adminRegistrationKey(args.username), {
    challenge: options.challenge,
    origin: args.config.origin,
    rpID: args.config.rpID,
  });
  return options as unknown as Record<string, unknown>;
}

export async function verifyAdminRegistration(args: {
  username: string;
  response: unknown;
}): Promise<VerifiedRegistration> {
  const stored = takeChallenge(adminRegistrationKey(args.username));
  if (!stored) {
    throw new WebAuthnError("passkey_invalid", "Passkey registration challenge expired or unknown");
  }
  let result: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    result = await verifyRegistrationResponse({
      response: args.response as never,
      expectedChallenge: stored.challenge,
      expectedOrigin: stored.origin,
      expectedRPID: stored.rpID,
      requireUserVerification: true,
    });
  } catch {
    throw new WebAuthnError("passkey_invalid", "Passkey registration could not be verified");
  }
  if (!result.verified || !result.registrationInfo || !result.registrationInfo.userVerified) {
    throw new WebAuthnError("passkey_invalid", "Passkey registration could not be verified");
  }
  const cred = result.registrationInfo.credential;
  return {
    credentialId: cred.id,
    publicKey: bufferToBase64Url(cred.publicKey as Uint8Array),
    counter: cred.counter ?? 0,
    transports: cred.transports ? [...cred.transports] : null,
    deviceType: result.registrationInfo.credentialDeviceType ?? null,
    backedUp: result.registrationInfo.credentialBackedUp ?? false,
  };
}

export async function createAdminAuthenticationOptions(args: {
  ceremonyId: string;
  config: WebAuthnConfig;
  credentials: AdminCredential[];
}): Promise<Record<string, unknown>> {
  const options = await generateAuthenticationOptions({
    rpID: args.config.rpID,
    allowCredentials: args.credentials.map((c) => ({
      id: c.credentialId,
      transports: (c.transports ?? undefined) as never,
    })),
    userVerification: "required",
  });
  putChallenge(adminAuthenticationKey(args.ceremonyId), {
    challenge: options.challenge,
    origin: args.config.origin,
    rpID: args.config.rpID,
  });
  return options as unknown as Record<string, unknown>;
}

export async function verifyAdminAuthentication(args: {
  ceremonyId: string;
  response: unknown;
  credential: AdminCredential;
}): Promise<{ newCounter: number }> {
  const stored = takeChallenge(adminAuthenticationKey(args.ceremonyId));
  if (!stored) {
    throw new WebAuthnError("passkey_invalid", "Passkey challenge expired or unknown");
  }
  return verifyStoredAssertion({ stored, response: args.response, credential: args.credential });
}
