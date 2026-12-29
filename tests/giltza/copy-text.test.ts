import { describe, it, expect } from "bun:test";
import { copyText } from "@/web/lib/copy-text";

// copyText ("Copy automation" button plumbing): async Clipboard API
// first, textarea/execCommand second, caller-visible fallback last.
describe("copyText (clipboard → execCommand → failed)", () => {
  it("writes via the async Clipboard API and never touches the legacy path", async () => {
    const written: string[] = [];
    let execCalls = 0;
    const outcome = await copyText("yaml-body", {
      writeClipboard: async (t) => {
        written.push(t);
      },
      execCommandCopy: () => {
        execCalls++;
        return true;
      },
    });
    expect(outcome).toBe("clipboard");
    expect(written).toEqual(["yaml-body"]);
    expect(execCalls).toBe(0);
  });

  it("falls back to textarea/execCommand when the Clipboard API is denied", async () => {
    const execWritten: string[] = [];
    const outcome = await copyText("yaml-body", {
      writeClipboard: async () => {
        throw new Error("denied");
      },
      execCommandCopy: (t) => {
        execWritten.push(t);
        return true;
      },
    });
    expect(outcome).toBe("execCommand");
    expect(execWritten).toEqual(["yaml-body"]);
  });

  it("uses execCommand when the Clipboard API is unavailable", async () => {
    const outcome = await copyText("yaml-body", {
      execCommandCopy: () => true,
    });
    expect(outcome).toBe("execCommand");
  });

  it("reports failed when both paths fail (caller shows the text manually)", async () => {
    const outcome = await copyText("yaml-body", {
      writeClipboard: async () => {
        throw new Error("denied");
      },
      execCommandCopy: () => false,
    });
    expect(outcome).toBe("failed");
    expect(await copyText("yaml-body", {})).toBe("failed");
    expect(await copyText("", { execCommandCopy: () => true })).toBe("failed");
  });
});
