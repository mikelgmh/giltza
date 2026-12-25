// A06: server-derived guest accessStatus (Backend deriveGuestAccessStatus,
// branch mikelgmh/giltza-backend-ha commit 0b14a28). Stable codes and
// precedence are the server's; this layer only maps code -> localized
// label key + pill class, and keeps the pre-A06 fallback for old payloads.

export const ACCESS_STATUSES = [
  "vigente",
  "programado",
  "fuera_de_horario",
  "caducado",
  "revocado",
] as const;

export type AccessStatus = (typeof ACCESS_STATUSES)[number];
export type AccessFilter = "all" | "active" | "revoked";

export interface AccessStatusGuest {
  accessStatus?: string | null;
  active?: number | boolean;
  valid?: boolean;
}

function isAccessStatus(v: string): v is AccessStatus {
  return (ACCESS_STATUSES as readonly string[]).includes(v);
}

/**
 * Resolve the status to paint. A known server accessStatus always wins.
 * Missing/unknown (pre-A06 payloads, future codes) falls back to the
 * previous derivation (active && valid => vigente, else revocado) so the
 * raw server code is NEVER painted. Note the fallback cannot distinguish
 * caducado from revocado — that needs the server field.
 */
export function resolveAccessStatus(g: AccessStatusGuest): AccessStatus {
  if (typeof g.accessStatus === "string" && isAccessStatus(g.accessStatus)) {
    return g.accessStatus;
  }
  return Boolean(g.active) && g.valid ? "vigente" : "revocado";
}

export interface AccessStatusMeta {
  labelKey: string;
  pillClass: string;
}

/** vigente keeps the current pill; revocado its own; the amber orphan
 *  .status-pill.pending covers programado/fuera_de_horario/caducado. */
export const ACCESS_STATUS_META: Record<AccessStatus, AccessStatusMeta> = {
  vigente: { labelKey: "c.status.vigente", pillClass: "status-pill" },
  programado: { labelKey: "c.status.programado", pillClass: "status-pill pending" },
  fuera_de_horario: { labelKey: "c.status.fuera_de_horario", pillClass: "status-pill pending" },
  caducado: { labelKey: "c.status.caducado", pillClass: "status-pill pending" },
  revocado: { labelKey: "c.status.revoked", pillClass: "status-pill revoked" },
};

/**
 * Existing 3-tab filter mapping (labels unchanged):
 * Todos = all; Activos = only vigente; Revocados = revocado + caducado.
 * programado/fuera_de_horario therefore never fall into Revocados.
 */
export function matchesAccessFilter(status: AccessStatus, filter: AccessFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return status === "vigente";
  return status === "revocado" || status === "caducado";
}

/** Row dimming: only the terminal revoked/expired states, not scheduled. */
export function isAccessTerminal(status: AccessStatus): boolean {
  return status === "revocado" || status === "caducado";
}
