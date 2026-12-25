// B09 discovery domain filters (client side).
// Domain list mirrors Backend DOMAIN_SERVICE_MAP in src/shared/ha-client.ts
// (backend branch, commits c6d712e/B10) — that file does not exist in this
// base yet, so the list is declared here and must stay in sync with it.
export const DISCOVERY_DOMAINS = [
  "button",
  "lock",
  "switch",
  "cover",
  "scene",
  "automation",
  "input_boolean",
  "script",
  "valve",
  "input_button",
] as const;

export type DiscoveryDomain = (typeof DISCOVERY_DOMAINS)[number];
export type DiscFilter = "all" | DiscoveryDomain;

export interface DiscFilterOption {
  value: DiscFilter;
  labelKey: string;
}

/** Filter options: "all" first, then every map domain in Backend map order. */
export function discFilterOptions(): DiscFilterOption[] {
  return [
    { value: "all", labelKey: "c.disc.filter.all" },
    ...DISCOVERY_DOMAINS.map((d) => ({ value: d as DiscFilter, labelKey: `c.disc.filter.${d}` })),
  ];
}

/** Count per domain over candidates (fallback when server omits domainCounts). */
export function discCountsFromCandidates(candidates: Array<{ domain: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const c of candidates) counts[c.domain] = (counts[c.domain] ?? 0) + 1;
  return counts;
}

/**
 * Resolve {total, domainCounts} from a discovery response. Server fields
 * (B09: total + domainCounts over returned candidates, linked excluded)
 * win when present; pre-B09 payloads fall back to deriving both from the
 * candidate list so the panel keeps working during integration.
 * Absent domain keys in domainCounts mean 0 (server only sends >0).
 */
export function resolveDiscoveryMeta(result: {
  candidates: Array<{ domain: string }>;
  total?: number | null;
  domainCounts?: Record<string, number> | null;
}): { total: number; domainCounts: Record<string, number> } {
  const domainCounts =
    result.domainCounts && typeof result.domainCounts === "object"
      ? result.domainCounts
      : discCountsFromCandidates(result.candidates);
  const total =
    typeof result.total === "number" && Number.isFinite(result.total)
      ? result.total
      : result.candidates.length;
  return { total, domainCounts };
}

/** Visible counter for one filter option (all = server total). */
export function discCountFor(
  value: DiscFilter,
  total: number,
  domainCounts: Record<string, number>,
): number {
  return value === "all" ? total : domainCounts[value] ?? 0;
}
