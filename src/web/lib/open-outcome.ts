/**
 * Server-verified open outcome (B05 contract).
 *
 * The 200 response of POST /api/giltza/open carries:
 *   - `verified`: boolean — HA was observed in the expected post-state.
 *   - `verification`: "verified" | "accepted_unverified".
 * Momentary domains (button, input_button, automation, scene, script)
 * never verify: they always degrade to "accepted_unverified".
 *
 * These fields are the source of truth for the guest message: "confirmed"
 * (open) is only claimed when the server says verified. Returns `null`
 * when the fields are absent (older server / this base without B05), so
 * the caller can fall back to its own post-open refetch heuristic.
 */
export type OpenOutcome = "confirmed" | "sent";

export function openOutcomeFromBody(body: unknown): OpenOutcome | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { verification?: unknown; verified?: unknown };
  if (b.verification === "verified") return "confirmed";
  if (b.verification === "accepted_unverified") return "sent";
  if (typeof b.verified === "boolean") return b.verified ? "confirmed" : "sent";
  return null;
}
