/**
 * Copy text to the clipboard with a textarea/`execCommand` fallback.
 *
 * Order:
 *   1. `navigator.clipboard.writeText` when available.
 *   2. A temporary readonly textarea + `document.execCommand("copy")`
 *      (older browsers / non-secure contexts where the async Clipboard
 *      API is missing or denied).
 *   3. `{ outcome: "failed" }` — the caller shows the text itself (e.g.
 *      in a readonly textarea) so the user can copy it manually.
 *
 * The primitive steps are injectable for unit tests; the defaults use
 * the real browser globals when present.
 */

export type CopyTextOutcome = "clipboard" | "execCommand" | "failed";

export interface CopyTextDeps {
  /** Async Clipboard API write; undefined = unavailable. */
  writeClipboard?: (text: string) => Promise<void>;
  /** Legacy textarea + execCommand copy; resolves true when copied. */
  execCommandCopy?: (text: string) => boolean;
}

function browserExecCommandCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

function defaultDeps(): CopyTextDeps {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return {
    writeClipboard:
      nav && typeof nav.clipboard?.writeText === "function"
        ? (text) => nav.clipboard.writeText(text)
        : undefined,
    execCommandCopy: browserExecCommandCopy,
  };
}

export async function copyText(text: string, deps: CopyTextDeps = defaultDeps()): Promise<CopyTextOutcome> {
  if (!text) return "failed";
  if (deps.writeClipboard) {
    try {
      await deps.writeClipboard(text);
      return "clipboard";
    } catch {
      /* denied/unavailable: fall through to the legacy path. */
    }
  }
  try {
    if (deps.execCommandCopy && deps.execCommandCopy(text)) return "execCommand";
  } catch {
    /* legacy path unavailable: caller shows the text manually. */
  }
  return "failed";
}
