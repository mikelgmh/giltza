/**
 * G08: presentación dominio/estado → etiqueta ES (vía i18n), icono y tono.
 *
 * Convención de estados HA asumida (sin verificar contra el HA real, ver
 * informe UI sección 4): lock=locked/unlocked, cover=open/closed,
 * switch/scene/automation/input_boolean=on/off, button=marca temporal.
 * Dominios B10 con entrada propia: script=on(en ejecución)/off,
 * valve=open/closed, input_button=marca temporal (como button).
 * `unknown`/`unavailable`/vacío nunca se presenta como listo: etiqueta
 * «Estado desconocido», icono circle-help y punto hueco.
 *
 * El dominio viene del contrato G07 (`domain`/`service` por entidad en la
 * respuesta pública de acceso, y `domain` en admin/discovery): este mapper
 * NO deriva el dominio del entity_id, ni aquí ni en ninguna vista. Si un
 * cliente/cache antiguo no trajera `domain`, la presentación cae a genérica
 * (on/off/desconocido) sin inventar el dominio.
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
  script: "scroll-text",
  valve: "gauge",
  input_button: "mouse-pointer-click",
};

/** Dominio SOLO desde el contrato (G07/admin); nunca desde entity_id. */
function domainOf(device: PresentableDevice): string {
  return (device.domain ?? "").trim().toLowerCase();
}

const DOMAIN_ACTIONS: Record<string, string> = {
  lock: "devpres.action.unlock",
  cover: "devpres.action.open",
  button: "devpres.action.press",
  scene: "devpres.action.activate",
  automation: "devpres.action.activate",
  input_boolean: "devpres.action.activate",
  script: "devpres.action.run",
  valve: "devpres.action.open",
  input_button: "devpres.action.press",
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

  // Sin estado en vivo (null/undefined: chips de permisos, filas de actividad):
  // icono del dominio con etiqueta desconocida. Un estado real de HA
  // "unknown"/"unavailable"/vacío sí se presenta con ayuda (nunca listo).
  if (device.state == null) {
    return base;
  }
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
    case "script":
      // on = en ejecución (transitorio, tono info como button); off = detenido.
      if (state === "on") return { ...base, labelKey: "devpres.script.on", actionLabelKey: "devpres.action.stop", tone: "info", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.script.off", knownState: true };
      break;
    case "valve":
      if (state === "open") return { ...base, labelKey: "devpres.valve.open", actionLabelKey: "devpres.action.close", tone: "success", knownState: true };
      if (state === "closed") return { ...base, labelKey: "devpres.valve.closed", tone: "primary", knownState: true };
      break;
    case "input_button":
      // El estado de un input_button HA es una marca temporal: siempre listo.
      return { ...base, labelKey: "devpres.inputButton.ready", tone: "info", knownState: true };
    default:
      if (state === "on") return { ...base, labelKey: "devpres.generic.on", actionLabelKey: "devpres.action.turnOff", tone: "primary", knownState: true };
      if (state === "off") return { ...base, labelKey: "devpres.generic.off", actionLabelKey: "devpres.action.turnOn", knownState: true };
      break;
  }
  // Estado no reconocido para el dominio: nunca crudo en la vista.
  return base;
}
