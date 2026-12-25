/**
 * Native share with clipboard degradation (S03).
 *
 * Reusable primitive for every "share this link" surface (admin QR dialog
 * today; the guest share flow can adopt it later). Order:
 *   1. `navigator.share` when available and `navigator.canShare(payload)`
 *      accepts it (on mobile the system share sheet opens).
 *   2. Clipboard (`navigator.clipboard.writeText`) with the fallback text.
 *   3. `{ outcome: "failed" }` — the caller shows its existing fallback
 *      (e.g. the visible-URL notice), exactly as the copy flows did before.
 *
 * Dismissing the native share sheet rejects with `AbortError`; that is a
 * user cancellation, NOT an error: the outcome is "cancelled" and no
 * clipboard write or error surface follows. Any other share failure falls
 * through to the clipboard instead of surfacing an error.
 */

export interface SharePayload {
  title?: string;
  text?: string;
  url?: string;
}

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

/**
 * Share `data` natively when possible, else copy `fallbackText`
 * (defaults to `data.url`, then `data.text`) to the clipboard.
 */
export async function shareOrCopy(data: SharePayload, fallbackText?: string): Promise<ShareOutcome> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;

  if (nav && typeof nav.share === "function") {
    let supported = true;
    if (typeof nav.canShare === "function") {
      try {
        supported = nav.canShare(data);
      } catch {
        supported = false; /* canShare threw: treat as unsupported. */
      }
    }
    if (supported) {
      try {
        await nav.share(data);
        return "shared";
      } catch (e) {
        if ((e as { name?: unknown })?.name === "AbortError") return "cancelled";
        /* other share failures fall through to the clipboard. */
      }
    }
  }

  const text = fallbackText ?? data.url ?? data.text ?? "";
  if (!text) return "failed";
  try {
    if (nav && typeof nav.clipboard?.writeText === "function") {
      await nav.clipboard.writeText(text);
      return "copied";
    }
  } catch {
    /* clipboard unavailable/denied: caller shows its fallback. */
  }
  return "failed";
}
