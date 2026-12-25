// B10 per-device service payload: client mirror of the server contract
// (Backend validateEntityPayload in src/db/entities.ts, branch
// mikelgmh/giltza-backend-ha commit c1a70ee — keep in sync):
// empty = clear (null); otherwise the text must parse to a JSON object
// (not array/primitive) whose normalized serialization is ≤2048 UTF-8 bytes.

export const PAYLOAD_MAX_BYTES = 2048;

export type DevicePayloadValidation =
  | { ok: true; value: string | null }
  | { ok: false; reason: "not_json" | "not_object" | "too_large" };

export function validateDevicePayloadText(raw: string): DevicePayloadValidation {
  const text = raw.trim();
  if (!text) return { ok: true, value: null };
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not_json" };
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return { ok: false, reason: "not_object" };
  }
  const serialized = JSON.stringify(obj);
  if (new TextEncoder().encode(serialized).length > PAYLOAD_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  return { ok: true, value: serialized };
}

/** Stored payload (serialized JSON string | null) → editable pretty text. */
export function prettyDevicePayload(payload: string | null | undefined): string {
  if (!payload) return "";
  try {
    return JSON.stringify(JSON.parse(payload), null, 2);
  } catch {
    return payload;
  }
}
