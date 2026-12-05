import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Admin sessions for the standalone web console (Home Assistant login).
 *
 * The add-on needs no sessions: the Supervisor ingress proxy authenticates
 * the HA user before proxying. Outside the add-on, the admin proves control
 * of Home Assistant (URL + long-lived token validated live against
 * `GET {haUrl}/api/config`) and the server answers with one of these signed
 * cookies (`session`). The subject is a fixed label — HA tokens carry no
 * stable user id over plain REST (see `probeHaAdmin` for the optional
 * websocket `is_admin` check) — so any valid HA token means "the person who
 * holds a HA credential", i.e. the home owner.
 */

export interface AdminSession {
  subject: string;
  expiresAt: number;
}

export const SESSION_SUBJECT = "ha-admin";
export const SESSION_TTL = 12 * 60 * 60 * 1000; // 12 hours
export const SESSION_COOKIE = "session";

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Create a signed session token for `subject` (pure: secret is passed in). */
export function createSession(subject: string, secret: string, ttlMs: number = SESSION_TTL): string {
  const clean = String(subject).trim();
  if (!clean || clean.includes(":")) throw new Error("Invalid session subject");
  const data = `${clean}:${Date.now() + ttlMs}`;
  return `${data}:${sign(data, secret)}`;
}

/** Verify a session token against `secret`. Returns the session or null. */
export function verifySession(token: string, secret: string): AdminSession | null {
  if (!token || !secret) return null;
  const idx = token.lastIndexOf(":");
  if (idx < 0) return null;
  const data = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!safeEqual(sig, sign(data, secret))) return null;
  const sep = data.lastIndexOf(":");
  if (sep < 0) return null;
  const subject = data.slice(0, sep);
  const expiresAt = parseInt(data.slice(sep + 1), 10);
  if (!subject || !Number.isInteger(expiresAt)) return null;
  if (Date.now() > expiresAt) return null;
  return { subject, expiresAt };
}

/**
 * Effective signing secret: the `SESSION_SECRET` env var wins; otherwise the
 * persisted `session_secret` row in the DB (generated once on first boot).
 * Read live from `process.env` so tests and operators can rotate it without
 * a restart. The historic `"change-me-in-production"` value is treated
 * as unset.
 */
export async function getSessionSecret(): Promise<string> {
  const env = ((process.env.SESSION_SECRET ?? "") || "").trim();
  if (env && env !== "change-me-in-production") return env;
  try {
    const { getConfig, setConfig } = await import("@/db/config");
    const stored = await getConfig("session_secret");
    if (stored && stored.trim()) return stored;
    const fresh = randomBytes(32).toString("hex");
    await setConfig("session_secret", fresh);
    console.log("🔑 Generated a new session secret (stored in the database).");
    return fresh;
  } catch {
    // DB unavailable (unit tests): fall back to the env value as-is.
    return env;
  }
}

/** Create an admin session cookie value using the effective secret. */
export async function createAdminSession(): Promise<string> {
  return createSession(SESSION_SUBJECT, await getSessionSecret());
}

/** Verify an admin session cookie value using the effective secret. */
export async function verifyAdminSession(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  const secret = await getSessionSecret();
  if (!secret) return false;
  const s = verifySession(token, secret);
  return s !== null && s.subject === SESSION_SUBJECT;
}
