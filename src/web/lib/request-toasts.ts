/**
 * Pure diff helpers for the open-request sonner toasts: the console polls
 * pending requests every 5s, so "new arrival" detection is set arithmetic
 * against ids already known (baseline at load + already notified). Kept
 * free of Vue so the exactly-once/retirement rules are unit-testable.
 */
export interface PendingRequestLike {
  id: number;
}

export interface RequestToastLike {
  id: number;
  /** Non-null while an approve/deny action from the toast is in flight. */
  deciding: string | null;
}

/** Requests in `current` whose id is not in `known` (order preserved). */
export function unseenPendingRequests<T extends PendingRequestLike>(
  known: ReadonlySet<number>,
  current: readonly T[],
): T[] {
  return current.filter((r) => !known.has(r.id));
}

/**
 * Toasts to keep after a poll: one whose request is still pending, or whose
 * action is currently deciding (its outcome settles on the next poll/clear).
 */
export function retireRequestToasts<T extends RequestToastLike>(
  toasts: readonly T[],
  currentIds: ReadonlySet<number>,
): T[] {
  return toasts.filter((t) => currentIds.has(t.id) || t.deciding !== null);
}
