import { describe, it, expect } from "bun:test";
import { openOutcomeFromBody } from "@/web/lib/open-outcome";

describe("openOutcomeFromBody (B05 verified/verification contract)", () => {
  it("verification=verified confirms the opening", () => {
    expect(openOutcomeFromBody({ verified: true, verification: "verified" })).toBe("confirmed");
  });

  it("verification=accepted_unverified never confirms, even if a refetch looks open", () => {
    expect(openOutcomeFromBody({ verified: false, verification: "accepted_unverified" })).toBe("sent");
  });

  it("momentary domains (button/scene/…) degrade to sent", () => {
    // B05: button, input_button, automation, scene and script always
    // answer accepted_unverified without probing.
    expect(openOutcomeFromBody({ success: true, verified: false, verification: "accepted_unverified" })).toBe("sent");
  });

  it("verified boolean alone also decides", () => {
    expect(openOutcomeFromBody({ verified: true })).toBe("confirmed");
    expect(openOutcomeFromBody({ verified: false })).toBe("sent");
  });

  it("verification wins over a conflicting verified boolean", () => {
    expect(openOutcomeFromBody({ verified: false, verification: "verified" })).toBe("confirmed");
    expect(openOutcomeFromBody({ verified: true, verification: "accepted_unverified" })).toBe("sent");
  });

  it("absent fields yield null (caller falls back to the G03 refetch heuristic)", () => {
    expect(openOutcomeFromBody({ success: true })).toBeNull();
    expect(openOutcomeFromBody({})).toBeNull();
    expect(openOutcomeFromBody(null)).toBeNull();
    expect(openOutcomeFromBody(undefined)).toBeNull();
    expect(openOutcomeFromBody("verified")).toBeNull();
    expect(openOutcomeFromBody({ verified: "yes", verification: "unknown" })).toBeNull();
  });
});
