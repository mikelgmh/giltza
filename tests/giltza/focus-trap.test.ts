import { describe, it, expect } from "bun:test";
import { nextTrapIndex, FOCUSABLE_SELECTOR } from "@/web/lib/focus-trap";

// Pure core of the modal focus trap (src/web/lib/focus-trap.ts): the DOM
// parts (collecting focusables, moving real focus) need a browser; these
// cases pin down the Tab-cycling arithmetic the trap relies on.
describe("nextTrapIndex", () => {
  it("moves forward and wraps at the end", () => {
    expect(nextTrapIndex(0, 3, false)).toBe(1);
    expect(nextTrapIndex(1, 3, false)).toBe(2);
    expect(nextTrapIndex(2, 3, false)).toBe(0);
  });

  it("moves backward and wraps at the start", () => {
    expect(nextTrapIndex(2, 3, true)).toBe(1);
    expect(nextTrapIndex(1, 3, true)).toBe(0);
    expect(nextTrapIndex(0, 3, true)).toBe(2);
  });

  it("stays put with a single focusable element", () => {
    expect(nextTrapIndex(0, 1, false)).toBe(0);
    expect(nextTrapIndex(0, 1, true)).toBe(0);
  });

  it("enters the list when focus is outside it (-1)", () => {
    expect(nextTrapIndex(-1, 3, false)).toBe(0);
    expect(nextTrapIndex(-1, 3, true)).toBe(2);
  });

  it("returns -1 when there is nothing to focus", () => {
    expect(nextTrapIndex(0, 0, false)).toBe(-1);
    expect(nextTrapIndex(-1, 0, true)).toBe(-1);
    expect(nextTrapIndex(0, -1, false)).toBe(-1);
  });
});

describe("FOCUSABLE_SELECTOR", () => {
  it("covers interactive elements but excludes the dialog container itself", () => {
    expect(FOCUSABLE_SELECTOR).toContain("button:not([disabled])");
    expect(FOCUSABLE_SELECTOR).toContain("input:not([disabled])");
    expect(FOCUSABLE_SELECTOR).toContain('[tabindex]:not([tabindex="-1"])');
  });
});
