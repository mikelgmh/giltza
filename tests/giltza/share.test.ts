import { describe, it, expect, afterEach } from "bun:test";
import { shareOrCopy } from "@/web/lib/share";

const originalNavigator = (globalThis as { navigator?: unknown }).navigator;
const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function stubNavigator(nav: unknown): void {
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
}

afterEach(() => {
  if (originalDescriptor) {
    Object.defineProperty(globalThis, "navigator", originalDescriptor);
  } else {
    stubNavigator(originalNavigator);
  }
});

describe("shareOrCopy (S03 native share → clipboard → failed)", () => {
  it("uses the native share sheet when canShare accepts the payload", async () => {
    const calls: unknown[] = [];
    let clipboardWrites = 0;
    stubNavigator({
      share: async (data: unknown) => {
        calls.push(data);
      },
      canShare: () => true,
      clipboard: {
        writeText: async () => {
          clipboardWrites++;
        },
      },
    });
    const outcome = await shareOrCopy({ url: "https://ha.test/guest/abc" });
    expect(outcome).toBe("shared");
    expect(calls).toEqual([{ url: "https://ha.test/guest/abc" }]);
    expect(clipboardWrites).toBe(0);
  });

  it("cancelling the share sheet (AbortError) is cancelled, not an error", async () => {
    let clipboardWrites = 0;
    stubNavigator({
      share: async () => {
        throw new DOMException("Share cancelled", "AbortError");
      },
      canShare: () => true,
      clipboard: {
        writeText: async () => {
          clipboardWrites++;
        },
      },
    });
    expect(await shareOrCopy({ url: "https://ha.test/guest/abc" })).toBe("cancelled");
    expect(clipboardWrites).toBe(0);
  });

  it("falls back to the clipboard when canShare says no", async () => {
    const written: string[] = [];
    stubNavigator({
      share: async () => {
        throw new Error("must not be called");
      },
      canShare: () => false,
      clipboard: {
        writeText: async (t: string) => {
          written.push(t);
        },
      },
    });
    expect(await shareOrCopy({ url: "https://ha.test/guest/abc" })).toBe("copied");
    expect(written).toEqual(["https://ha.test/guest/abc"]);
  });

  it("falls back to the clipboard when canShare throws", async () => {
    stubNavigator({
      share: async () => {
        throw new Error("must not be called");
      },
      canShare: () => {
        throw new TypeError("invalid payload");
      },
      clipboard: { writeText: async () => {} },
    });
    expect(await shareOrCopy({ text: "hola" })).toBe("copied");
  });

  it("falls back to the clipboard when share fails for a non-abort reason", async () => {
    stubNavigator({
      share: async () => {
        throw new TypeError("share unavailable");
      },
      canShare: () => true,
      clipboard: { writeText: async () => {} },
    });
    expect(await shareOrCopy({ url: "https://ha.test/guest/abc" })).toBe("copied");
  });

  it("without native share it copies like the current flows (explicit fallbackText wins)", async () => {
    const written: string[] = [];
    stubNavigator({
      clipboard: {
        writeText: async (t: string) => {
          written.push(t);
        },
      },
    });
    expect(await shareOrCopy({ url: "https://ha.test/guest/abc" }, "https://ha.test/copy-me")).toBe("copied");
    expect(written).toEqual(["https://ha.test/copy-me"]);
  });

  it("reports failed when the clipboard also fails (caller shows its fallback)", async () => {
    stubNavigator({
      clipboard: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    expect(await shareOrCopy({ url: "https://ha.test/guest/abc" })).toBe("failed");
  });

  it("reports failed when neither share nor clipboard exists", async () => {
    stubNavigator({});
    expect(await shareOrCopy({ url: "https://ha.test/guest/abc" })).toBe("failed");
    expect(await shareOrCopy({})).toBe("failed");
  });
});
