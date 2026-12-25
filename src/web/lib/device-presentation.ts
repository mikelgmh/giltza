/**
 * G08: presentación dominio/estado → etiqueta ES (vía i18n), icono y tono.
 *
 * Convención de estados HA asumida (sin verificar contra el HA real, ver
 * informe UI sección 4): lock=locked/unlocked, cover=open/closed,
 * switch/scene/automation/input_boolean=on/off, button=marca temporal.
 * `unknown`/`unavailable`/vacío nunca se presenta como listo: etiqueta
 * «Estado desconocido», icono circle-help y punto hueco.
 *
 * TEMP-G07 (eliminar al integrar G07): la API pública de acceso aún no
 * devuelve `domain`/`service` por entidad, así que el mapper deriva el
 * dominio del entity_id SOLO aquí dentro como fallback temporal. Cuando
 * G07 esté en la API, las vistas pasarán `domain` y este fallback se borra;
 * ningún componente debe derivar el dominio por su cuenta.
 */

export interface PresentableDevice {
  entity_id: string;
  domain?: string | null;
  service?: string | null;
  state?: string | null;
}

export type PresentationTone = "primary" | "success" | "muted" | "info";

export interface DevicePresentation {
  domain: string;
  /** Icono a pintar (conjunto cerrado de Icon.vue). */
  icon: string;
  /** Clave i18n de la etiqueta de estado. */
  labelKey: string;
  /** Clave i18n del verbo de acción para el invitado. */
  actionLabelKey: string;
  /** Clave i18n del nombre del dominio (admin); null si dominio no mapeado. */
  domainLabelKey: string | null;
  tone: PresentationTone;
  /** false cuando el estado es unknown/no disponible: punto hueco. */
  knownState: boolean;
}

const DOMAIN_ICONS: Record<string, string> = {
  lock: "lock-keyhole",
  cover: "door-open",
  button: "zap",
  switch: "power",
  scene: "sparkles",
  automation: "play",
  input_boolean: "toggle-left",
};

/** TEMP-G07: fallback a retirar cuando la API pública devuelva `domain`. */
function domainOf(device: PresentableDevice): string {
  const explicit = (device.domain ?? "").trim().toLowerCase();
  if (explicit) return explicit;
  const prefix = device.entity_id.split(".")[0]?.trim().toLowerCase() ?? "";
  return prefix;
}

const DOMAIN_ACTIONS: Record<string, string> = {
  lock: "devpres.action.unlock",
  cover: "devpres.action.open",
  button: "devpres.action.press",
  scene: "devpres.action.activate",
  automation: "devpres.action.activate",
  input_boolean: "devpres.action.activate",
};

export function presentDevice(device: PresentableDevice): DevicePresentation {
  const domain = domainOf(device);
  const state = (device.state ?? "").trim().toLowerCase();
  const domainLabelKey = `devpres.domain.${domain}`;
  const base: DevicePresentation = {
    domain,
    icon: DOMAIN_ICONS[domain] ?? "circle-help",
    labelKey: "devpres.unknown",
    actionLabelKey: DOMAIN_ACTIONS[domain] ?? "devpres.action.open",
    domainLabelKey: DOMAIN_ICONS[domain] ? domainLabelKey : null,
    tone: "muted",
    knownState: false,
  };

  if (!state || state === "unknown" || state === "unavailable") {
    return { ...base, icon: "circle-help" };
  }

  switch (domain) {
    case "lock":
      if (state === "locked") return { ...base, labelKey: "devpres.lock.locked", tone: "primary", knownState: true };
      if (state === "unlocked") return { ...base, labelKey: "devpres.lock.unlocked", icon: "door-open", tone: "success", knownState: true };
      break;
    case "cover":
      if (state === "open") return { ...base, labelKey: "devpres.cover.open", tone: "success", knownState: true };
      if (state === "closed") return { ...base, labelKey: "devpres.cover.closed", icon: "door-closed", tone: "primary", knownState: true };
      break;
    case "button":
      // El estado de un button HA es una marca temporal: siempre listo.
      return { ...base, labelKey: "devpres.button.ready", tone: "info", knownState: true };
    case "switch":
      if (state === "on") return { ...base, labelKey: "devpres.switch.on", actionLabelKey: "devpres.action.turnOff", tone: "primary", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.switch.off", actionLabelKey: "devpres.action.turnOn", knownState: true };
      break;
    case "scene":
      if (state === "on") return { ...base, labelKey: "devpres.scene.on", tone: "primary", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.scene.off", knownState: true };
      break;
    case "automation":
      if (state === "on") return { ...base, labelKey: "devpres.automation.on", tone: "primary", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.automation.off", knownState: true };
      break;
    case "input_boolean":
      if (state === "on") return { ...base, labelKey: "devpres.inputBoolean.on", tone: "primary", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.inputBoolean.off", knownState: true };
      break;
    default:
      if (state === "on") return { ...base, labelKey: "devpres.generic.on", actionLabelKey: "devpres.action.turnOff", tone: "primary", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.generic.off", actionLabelKey: "devpres.action.turnOn", knownState: true };
      break;
  }
  // Estado no reconocido para el dominio: nunca crudo en la vista.
  return base;
}
