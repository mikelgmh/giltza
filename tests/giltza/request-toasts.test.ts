import { describe, expect, it } from "bun:test";
import { retireRequestToasts, unseenPendingRequests } from "@/web/lib/request-toasts";

/**
 * Sonner diff rules: first poll only seeds the baseline (no toasts for the
 * pre-existing backlog), each later arrival notifies exactly once, and a
 * toast retires when its request leaves the pending list unless its own
 * decide action is still in flight.
 */
describe("request-toasts diff", () => {
  it("returns only unseen ids, in order", () => {
    const known = new Set([1, 2]);
    const current = [{ id: 2 }, { id: 3 }, { id: 1 }, { id: 4 }];
    expect(unseenPendingRequests(known, current).map((r) => r.id)).toEqual([3, 4]);
    expect(unseenPendingRequests(known, [])).toEqual([]);
    expect(unseenPendingRequests(new Set(), [{ id: 9 }]).map((r) => r.id)).toEqual([9]);
  });

  it("retires decided/expired toasts but keeps ones still deciding", () => {
    const toasts = [
      { id: 1, deciding: null },
      { id: 2, deciding: "approve" },
      { id: 3, deciding: null },
    ];
    // id 2 is deciding: kept for this cycle even though it left the list;
    // decideFromToast settles it once its own action completes.
    expect(retireRequestToasts(toasts, new Set([1, 3])).map((t) => t.id)).toEqual([1, 2, 3]);
    expect(retireRequestToasts(toasts, new Set([3])).map((t) => t.id)).toEqual([2, 3]);
    expect(retireRequestToasts(toasts, new Set())).toEqual([{ id: 2, deciding: "approve" }]);
  });
});
