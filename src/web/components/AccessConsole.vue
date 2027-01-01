<script setup lang="ts">
import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import qrcode from "qrcode-generator";
import DeviceRow, { type Device } from "./DeviceRow.vue";
import Icon from "./Icon.vue";
import SetupWizard from "./SetupWizard.vue";
import type { SetupValues } from "@/shared/setup";
import { ADMIN_THEME_IDS, normalizeAdminTheme, type AdminThemeId } from "@/shared/admin-theme";
import { unseenPendingRequests, retireRequestToasts } from "../lib/request-toasts";
import { Toaster as Sonner } from "@/web/components/ui/sonner";
import { toast as sonnerToast } from "vue-sonner";
import { apiUrl, guestUrl } from "../lib/api";
import { checkPublicHealth, isPublicWebUrl, PUBLIC_HEALTH_DOC_URL, type PublicHealthDisplayState, type PublicHealthState } from "../lib/public-health";
import { useI18n, LANGUAGE_OPTIONS, type Lang } from "../lib/i18n";
import { formatExpiryLabel } from "../lib/expiry-label";
import { codedError, errorText } from "../lib/errors";
import { authenticateAdminPasskey, registerAdminPasskey, webauthnSupported } from "../lib/webauthn-client";
import { presentDevice } from "../lib/device-presentation";
import { smoothBehavior } from "../lib/reduced-motion";
import { activateModalTrap, nextTrapIndex, type ModalTrapHandle } from "../lib/focus-trap";
import { shareOrCopy } from "../lib/share";
import { sectionForFieldId, type AdvSectionId } from "../lib/form-sections";
import { firstEmptyGeoField, parseGeoValues } from "../lib/geo-values";
import {
  EMAIL_TEST_PATH,
  SETUP_PATH,
  buildSmtpSavePayload,
  buildSmtpTestPayload,
  emptySmtpSettings,
  isValidEmailAddress,
  isValidSmtpPort,
  normalizeSmtpSettings,
  smtpFormFromSettings,
  smtpFormIsDirty,
  type SmtpEncryption,
  type SmtpSettings,
  type SmtpSettingsForm,
} from "../lib/email";
import {
  buildActivityQuery,
  clampActivityPage,
  computeActivityPagination,
  extractActivityRows,
  extractActivityTotal,
  resolveActivitySearch,
  type ActivityQueryParams,
} from "../lib/activity-query";
import {
  discFilterOptions as buildDiscFilterOptions,
  discCountFor,
  resolveDiscoveryMeta,
  type DiscFilter,
} from "../lib/discovery";
import {
  ACCESS_STATUS_META,
  isAccessTerminal,
  matchesAccessFilter,
  resolveAccessStatus,
} from "../lib/access-status";
import { isStrongGuestPassword } from "@/shared/guest-password";
import { isValidLocalPassword, isValidLocalUsername } from "@/shared/local-account";
import { isValidTrustedProxies } from "@/shared/trusted-proxies";
import GeoMapPicker from "./GeoMapPicker.vue";
import DecisionSlider from "./DecisionSlider.vue";
import RequestContext from "./RequestContext.vue";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/native-select";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";
import { Badge } from "./ui/badge";
import { Switch } from "./ui/switch";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "./ui/dropdown-menu";
import { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from "./ui/breadcrumb";
import { Separator } from "./ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";
import { Card, CardHeader, CardTitle, CardDescription, CardAction, CardFooter } from "./ui/card";
import { Popover, PopoverAnchor, PopoverContent } from "./ui/popover";
import { Command, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandSeparator } from "./ui/command";
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from "reka-ui";

type ScheduleMode = "once" | "daily" | "weekdays" | "custom";
interface Schedule {
  mode: ScheduleMode;
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  days: number[];
}
interface GuestEntity {
  id: number;
  name: string;
  entityId: string;
  domain: string;
  service: string;
  maxUses?: number | null;
  uses?: number;
  remaining?: number | null;
  resetPolicy?: string | null;
}
interface Guest {
  slug: string;
  name: string;
  /** Recipient of the automatic access email (backend contract: `email`). */
  email?: string | null;
  relation: string;
  expiresAt: string | null;
  expiresLabel: string;
  expiryPreset: string | null;
  schedule: Schedule | null;
  active: number | boolean;
  valid: boolean;
  /** A06 server-derived status code (vigente/programado/fuera_de_horario/caducado/revocado); absent on pre-A06 servers. */
  accessStatus?: string | null;
  createdAt?: string;
  linkIssuedAt?: string | null;
  deviceCount?: number;
  allowMultiDevice?: number | boolean;
  requirePasskey?: number | boolean;
  requirePasskeyToOpen?: number | boolean;
  requireApproval?: number | boolean;
  approvalNotifyServices?: string[] | null;
  approvalNotifyService?: string | null;
  hasPassword?: boolean;
  geoLat?: number | null;
  geoLng?: number | null;
  geoRadiusM?: number | null;
  hasGeo?: boolean;
  entities: GuestEntity[];
}
interface ActivityItem {
  id: number;
  entityId: string;
  /** B03: friendly door name (entities.name), fallback entityId server-side. */
  doorName?: string | null;
  success: number | boolean;
  guestSlug: string | null;
  guestName: string | null;
  /** B01 raw outcome code (e.g. outside_area); null on success/legacy rows. */
  errorCode?: string | null;
  deviceLabel?: string | null;
  label: string;
  createdAt: string;
}
interface StatusInfo {
  haConnected: boolean;
  haVersion: string | null;
  appVersion: string | null;
  externalUrl: string | null;
  counts: { guests: number; activeGuests: number; devices: number; todayAccesses: number };
}
interface ApiToken {
  id: number;
  name: string;
  prefix: string;
  scope: "read" | "write" | "approve";
  expiresAt: string | null;
  tokenEpoch?: number;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
interface DiscoverCandidate {
  entity_id: string;
  friendly_name: string;
  domain: string;
  service: string;
  state: string;
}

type ExpiryPreset = "24h" | "today22" | "7d" | "permanent" | "custom";
type Filter = "all" | "active" | "expired" | "revoked";
type View = "inicio" | "accesos" | "peticiones" | "dispositivos" | "actividad" | "datos" | "integracion" | "mcp" | "seguridad" | "apidocs" | "ajustes";

const props = defineProps<{ entry?: "console" | "login" }>();
/**
 * Entry point: `"console"` (default, served at `/`) vs `"login"` (served at
 * `/login`). This one component hosts the password gate, the first-run
 * wizard and the dashboard; the routes only decide where each of those is
 * reached from. On the login entry a successful sign-in hands over to the
 * console route (`/`) instead of opening the dashboard in place, and a
 * visitor who already holds a session (or a virgin install that belongs in
 * the wizard at `/`) is redirected there too. On the console entry an
 * unauthenticated visitor (installed/legacy, setup already started) sees
 * the public guest home instead of the login form — the login form lives
 * at `/login` now. A virgin install still gets the wizard directly at `/`.
 */
const isLoginEntry = props.entry === "login";

const { t, lang, setLang } = useI18n();
const logoUrl = computed(() => apiUrl("/giltza.svg"));
/** Scalar API reference page (served by this instance at /docs). */
const docsUrl = computed(() => apiUrl("/docs"));

const today = () => new Date().toLocaleDateString("en-CA");
const tomorrow = () => {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.toLocaleDateString("en-CA");
};
const initialSchedule = (): Schedule => ({ mode: "once", startDate: today(), startTime: "09:00", endDate: tomorrow(), endTime: "18:00", days: [0, 1, 2, 3, 4] });

const guests = ref<Guest[]>([]);
const devices = ref<Device[]>([]);
const activity = ref<ActivityItem[]>([]);
const status = ref<StatusInfo | null>(null);
const loaded = ref(false);
const loadingError = ref(false);

const query = ref("");
const filter = ref<Filter>("all");
const showForm = ref(false);
const editingSlug = ref<string | null>(null);
const isEditing = computed(() => editingSlug.value !== null);
interface BoundDevice {
  id: number;
  label: string | null;
  browser: string | null;
  os: string | null;
  ip: string | null;
  createdAt: string | null;
}
interface BoundCredential {
  id: number;
  credentialId: string;
  label: string | null;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string | null;
  lastUsedAt: string | null;
}
const bindInfo = ref<{ count: number; firstBoundAt: string | null; devices: BoundDevice[]; credentials?: BoundCredential[] } | null>(null);
/** Minutes a fresh link stays bindable by its first device (server-side mirror). */
const BIND_WINDOW_MS = 5 * 60_000;
const customSlugInput = ref("");
const customSaving = ref(false);
const editingGuest = computed(() => guests.value.find((g) => g.slug === editingSlug.value) ?? null);
const linkPrefix = computed(() => guestUrl("", status.value?.externalUrl ?? null));
const slugDirty = computed(
  () => isEditing.value && customSlugInput.value.trim().toLowerCase() !== (editingSlug.value ?? "").toLowerCase(),
);
const editingBindState = computed(() => {
  const g = editingGuest.value;
  if (!g) return null;
  return guestBindState({ ...g, deviceCount: bindInfo.value?.count ?? g.deviceCount });
});
const editingBindExpired = computed(() => editingBindState.value !== null && "expired" in editingBindState.value);
watch(editingSlug, (slug) => {
  customSlugInput.value = slug ?? "";
});
const boundSectionRef = ref<HTMLElement | null>(null);
const name = ref("");
const guestEmail = ref("");
const relation = ref("Visita");
const expires = ref<ExpiryPreset>("24h");
const selectedDevices = ref<number[]>([]);
/** Buscador de la lista de dispositivos del formulario: estado solo de UI
 *  (como advOpen, fuera de formStateSnapshot: filtrar nunca ensucia el
 *  formulario ni toca la selección, que sigue contando sobre el total). */
const formDeviceQuery = ref("");
const filteredFormDevices = computed(() => {
  const q = formDeviceQuery.value.trim().toLowerCase();
  if (!q) return devices.value;
  return devices.value.filter(
    (d) => d.name.toLowerCase().includes(q) || d.entity_id.toLowerCase().includes(q) || d.domain.toLowerCase().includes(q),
  );
});
/** Optional per-device use limit: "" = unlimited, otherwise integer >= 1. */
const entityLimits = ref<Record<number, string>>({});
const entityResets = ref<Record<number, string>>({});
const schedule = ref<Schedule>(initialSchedule());
const allowMulti = ref(false);
const requirePasskey = ref(false);
const requirePasskeyToOpen = ref(true);
const requireApproval = ref(false);
const approvalNotifyServices = ref<string[]>([]);
/** Manual fallback text (comma-separated domain/service entries) used when HA services cannot be listed. */
const approvalNotifyManual = ref("");
interface NotifyServiceOption { domain: string; service: string; mobileApp: boolean }
const notifyServices = ref<NotifyServiceOption[]>([]);
const notifyHaReachable = ref(true);
const APPROVAL_NOTIFY_MAX = 10;
function notifyServiceKey(svc: { domain: string; service: string }): string {
  return `${svc.domain}/${svc.service}`;
}
/** Discovered targets plus any already-selected target HA no longer lists (kept checkable so it round-trips). */
const approvalNotifyOptions = computed<Array<NotifyServiceOption & { key: string }>>(() => {
  const seen = new Set<string>();
  const out: Array<NotifyServiceOption & { key: string }> = [];
  for (const svc of notifyServices.value) {
    const key = notifyServiceKey(svc);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...svc, key });
  }
  for (const key of approvalNotifyServices.value) {
    if (seen.has(key)) continue;
    seen.add(key);
    const [domain = "notify", service = key] = key.split("/");
    out.push({ domain, service, mobileApp: service.startsWith("mobile_app_"), key });
  }
  return out;
});
function parseApprovalNotifyManual(text: string): string[] {
  return text.split(",").map((s) => s.trim()).filter((s) => s !== "");
}
/** The list that will be saved: checkbox selection, or the parsed manual fallback. */
const approvalNotifyEffectiveList = computed<string[]>(() => {
  const list = [...approvalNotifyServices.value];
  if (list.length > 0) return list;
  return parseApprovalNotifyManual(approvalNotifyManual.value);
});
function toggleApprovalNotifyDevice(key: string, on: boolean): void {
  if (on) {
    if (!approvalNotifyServices.value.includes(key) && approvalNotifyServices.value.length < APPROVAL_NOTIFY_MAX) {
      approvalNotifyServices.value = [...approvalNotifyServices.value, key];
    }
  } else {
    approvalNotifyServices.value = approvalNotifyServices.value.filter((k) => k !== key);
  }
  clearFormErr("approvalNotify");
}
async function fetchNotifyServices(preselectDefault = false): Promise<void> {
  try {
    const data = await api<{ services: NotifyServiceOption[]; defaultService: string; haReachable: boolean }>("/api/giltza/notify-services");
    notifyServices.value = Array.isArray(data.services) ? data.services : [];
    notifyHaReachable.value = data.haReachable !== false;
    if (notifyServices.value.length > 0 && approvalNotifyServices.value.length === 0 && approvalNotifyManual.value.trim() !== "") {
      // Manual entries typed while HA was unreachable become checkbox selections.
      approvalNotifyServices.value = parseApprovalNotifyManual(approvalNotifyManual.value).slice(0, APPROVAL_NOTIFY_MAX);
      approvalNotifyManual.value = "";
    }
    if (
      preselectDefault &&
      requireApproval.value &&
      approvalNotifyServices.value.length === 0 &&
      approvalNotifyManual.value.trim() === "" &&
      data.defaultService
    ) {
      approvalNotifyServices.value = [data.defaultService];
    }
  } catch {
    notifyServices.value = [];
    notifyHaReachable.value = false;
  }
}
function onApprovalToggle(v: boolean): void {
  formErrs.value = {};
  if (v) {
    void fetchNotifyServices(true);
  } else {
    approvalNotifyServices.value = [];
    approvalNotifyManual.value = "";
  }
}
const multiPassword = ref("");
const multiPasswordConfirm = ref("");
const showMultiPw = ref(false);
const formErrs = ref<Record<string, string>>({});
function clearFormErr(field: string): void {
  if (formErrs.value[field]) {
    const { [field]: _drop, ...rest } = formErrs.value;
    formErrs.value = rest;
  }
}
const geoEnabled = ref(false);
const geoLat = ref("");
const geoLng = ref("");
const geoRadius = ref("100");
/** Punto numérico para el mapa (null = sin fijar: el mapa muestra vista general). */
const geoPickerLat = computed(() => {
  const text = String(geoLat.value ?? "").trim();
  const v = Number(text);
  return text !== "" && Number.isFinite(v) ? v : null;
});
const geoPickerLng = computed(() => {
  const text = String(geoLng.value ?? "").trim();
  const v = Number(text);
  return text !== "" && Number.isFinite(v) ? v : null;
});
const geoPickerRadius = computed(() => {
  const v = Number(String(geoRadius.value ?? "").trim());
  return Number.isFinite(v) && v > 0 ? v : 100;
});
const notice = ref("");
const noticeKind = ref<"success" | "error">("success");
let noticeTimer: number | undefined;

/** Toast único con kind explícito (A04 + S04): errores role=alert + icono
 *  x y persisten hasta descartarlos; éxitos role=status + check con
 *  autocierre ~4 s. Un aviso nuevo cancela siempre el temporizador previo. */
function showNotice(text: string, kind: "success" | "error" = "success"): void {
  noticeKind.value = kind;
  notice.value = text;
  window.clearTimeout(noticeTimer);
  noticeTimer = undefined;
  if (kind === "success") {
    noticeTimer = window.setTimeout(() => {
      notice.value = "";
      noticeTimer = undefined;
    }, 4000);
  }
}
function showErrorNotice(text: string): void {
  showNotice(text, "error");
}
function dismissNotice(): void {
  window.clearTimeout(noticeTimer);
  noticeTimer = undefined;
  notice.value = "";
}
/** Id of the first invalid field from the last validateForm(), for focus management. */
const firstInvalidField = ref<string | null>(null);
/** A11-B: advanced sections start collapsed on every form open; expanding
 *  one is pure UI state (never part of formStateSnapshot, so it cannot
 *  mark the form dirty or change the saved payload). */
const advOpen = ref<Record<AdvSectionId, boolean>>({ schedule: false, limits: false, multi: false, geo: false });
function closeAdvSections(): void {
  advOpen.value = { schedule: false, limits: false, multi: false, geo: false };
}
/** T9: cabecera de errores derivada de formErrs (se mantiene sola al
 *  limpiar errores campo a campo con clearFormErr). Orden = prioridad
 *  de validación; cada enlace enfoca su campo vía focusFirstInvalidField
 *  (auto-apertura de sección + scroll T2 incluidos). */
const formErrorSummary = computed<Array<{ errKey: string; fieldId: string; message: string }>>(() => {
  const f = formErrs.value;
  const out: Array<{ errKey: string; fieldId: string; message: string }> = [];
  const push = (errKey: string, fieldId: string): void => {
    if (f[errKey]) out.push({ errKey, fieldId, message: f[errKey] });
  };
  push("devices", "guest-devices");
  push("email", "guest-email-input");
  for (const id of selectedDevices.value) push(`limit-${id}`, `guest-limit-${id}`);
  if (f.geo) push("geo", firstEmptyGeoField(geoLat.value, geoLng.value) === "lng" ? "guest-geo-lng" : "guest-geo-lat");
  push("password", "guest-multi-password");
  push("passwordConfirm", "guest-multi-password-confirm");
  push("range", "guest-sch-end-date");
  push("days", "guest-sch-days");
  push("approvalNotify", "guest-approval-notify");
  return out;
});
function focusFormError(fieldId: string): void {
  firstInvalidField.value = fieldId;
  void focusFirstInvalidField();
}
async function focusFirstInvalidField(): Promise<void> {
  const id = firstInvalidField.value;
  if (!id) return;
  // A11-B: an error inside a collapsed section opens that section first;
  // the field-error (role=alert) renders with it and focus lands on the
  // field, whose aria-describedby points at the error text.
  const section = sectionForFieldId(id);
  if (section) advOpen.value[section] = true;
  await nextTick();
  const el = document.getElementById(id);
  if (!el) return;
  el.focus({ preventScroll: true });
  // T2: llevar el panel hasta el campo (y su error, renderizado junto a
  // él) sin scroll manual, centrado y respetando reduced-motion vía
  // smoothBehavior() — el patrón Y02 ya usado para scrolls JS.
  el.scrollIntoView({ behavior: smoothBehavior(), block: "center" });
}
/** Serialized form state at open time; divergence from it means "dirty" (A04 discard guard). */
const formSnapshot = ref("");
function formStateSnapshot(): string {
  const limits = Object.entries(entityLimits.value)
    .filter(([, v]) => String(v).trim() !== "")
    .sort(([a], [b]) => Number(a) - Number(b));
  const resets = Object.entries(entityResets.value)
    .filter(([, v]) => v !== "")
    .sort(([a], [b]) => Number(a) - Number(b));
  return JSON.stringify({
    name: name.value,
    email: guestEmail.value,
    relation: relation.value,
    expires: expires.value,
    schedule: { ...schedule.value, days: [...schedule.value.days].sort((a, b) => a - b) },
    selectedDevices: [...selectedDevices.value].sort((a, b) => a - b),
    entityLimits: limits,
    entityResets: resets,
    allowMulti: allowMulti.value,
    requirePasskey: requirePasskey.value,
    requirePasskeyToOpen: requirePasskeyToOpen.value,
    requireApproval: requireApproval.value,
    approvalNotifyServices: [...approvalNotifyServices.value],
    approvalNotifyManual: approvalNotifyManual.value,
    multiPassword: multiPassword.value,
    multiPasswordConfirm: multiPasswordConfirm.value,
    geoEnabled: geoEnabled.value,
    geoLat: geoLat.value,
    geoLng: geoLng.value,
    geoRadius: geoRadius.value,
  });
}
const formDirty = computed(() => showForm.value && formStateSnapshot() !== formSnapshot.value);
/** A11-B one-line summaries for the collapsed advanced sections: always
 *  derived from the live form state, so they show real current values. */
const selectedDeviceList = computed(() => devices.value.filter((d) => selectedDevices.value.includes(d.id)));
const scheduleSummary = computed(() => {
  const s = schedule.value;
  const modeKey = { once: "c.sch.once", daily: "c.sch.daily", weekdays: "c.sch.weekdays", custom: "c.sch.custom" }[s.mode];
  const parts = [t(modeKey)];
  // Resumen corto (T8): solo fechas — las horas viven dentro de la sección
  // y alargaban el resumen hasta truncarlo con ellipsis a 390px.
  if (s.startDate) parts.push(s.startDate);
  if (s.endDate) parts.push(s.endDate);
  if (s.mode === "custom") parts.push(t("c.form.advScheduleDays", { n: s.days.length }));
  return parts.join(" · ");
});
const limitsSummary = computed(() => {
  const withLimit = selectedDevices.value.filter((id) => String(entityLimits.value[id] ?? "").trim() !== "").length;
  return withLimit > 0
    ? t("c.form.advLimitsSummary", { n: withLimit, total: selectedDevices.value.length })
    : t("c.form.advLimitsNone");
});
/** Passkey toggle: enabling it kills the multi-device switch + password
 *  (passkey mode never asks for a password). Named handler (not inline) so
 *  refs are mutated via `.value` in script scope — inside template inline
 *  handlers refs arrive unwrapped and `.value =` would silently no-op. */
function onPasskeyToggle(v: boolean): void {
  formErrs.value = {};
  if (v) {
    allowMulti.value = false;
    multiPassword.value = "";
    multiPasswordConfirm.value = "";
    // Per-open verification defaults back ON with the master switch.
    requirePasskeyToOpen.value = true;
  }
}
const multiPasswordNeedsValue = computed(() => {
  if (requirePasskey.value) return false;
  if (!allowMulti.value) return false;
  if (!isEditing.value) return true;
  const person = guests.value.find((g) => g.slug === editingSlug.value);
  // Si edita y ya tenía multi+password, la contraseña es opcional (vacío = conservar).
  if (person && Boolean(person.allowMultiDevice) && person.hasPassword) return false;
  return true;
});
const pwRules = computed(() =>
  [
    [t("c.form.pwRule8"), multiPassword.value.length >= 8],
    [t("c.form.pwRuleUpper"), /\p{Lu}/u.test(multiPassword.value)],
    [t("c.form.pwRuleLower"), /\p{Ll}/u.test(multiPassword.value)],
    [t("c.form.pwRuleNumber"), /\d/.test(multiPassword.value)],
    [t("c.form.pwRuleSymbol"), /[^\p{L}\d\s]/u.test(multiPassword.value)],
    [t("c.form.pwRuleMatch"), !!multiPassword.value && multiPassword.value === multiPasswordConfirm.value],
  ] as const,
);
const multiSummary = computed(() => {
  if (!allowMulti.value) return t("c.form.advMultiOff");
  // Resumen honesto (T6): activado sin contraseña puesta dice que falta;
  // en edición conservando la existente NO se afirma que se conserve.
  return multiPasswordNeedsValue.value && multiPassword.value === "" ? t("c.form.advMultiMissingPw") : t("c.form.advMultiOn");
});
const geoSummary = computed(() => {
  if (!geoEnabled.value) return t("c.form.advGeoOff");
  if (geoPickerLat.value === null || geoPickerLng.value === null) return t("c.form.advGeoOnMissing");
  return t("c.form.advGeoOn", { r: String(geoRadius.value ?? "").trim() || "—" });
});
const qrSlug = ref<string | null>(null);

/* ── First-bind waiting modal (create flow; non-dismissable) ── */
const nowMs = ref(Date.now());
let nowTicker: number | undefined;
const bindWaitSlug = ref<string | null>(null);
const bindWaitDeadline = ref<number | null>(null);
const bindWaitRemaining = ref(0);
const bindWaitState = ref<"waiting" | "success" | "timeout">("waiting");
const bindWaitIsPasskey = ref(false);
const bindWaitDevice = ref("");
const bindWaitVisible = computed(() => bindWaitSlug.value !== null);
const bindWaitDialogRef = ref<HTMLElement | null>(null);
let bindWaitPollTimer: number | undefined;
let bindWaitTickTimer: number | undefined;
let bindWaitTrap: ModalTrapHandle | null = null;
let bindWaitReturnTo: HTMLElement | null = null;
const bindWaitUrl = computed(() => (bindWaitSlug.value ? guestUrl(bindWaitSlug.value, status.value?.externalUrl ?? null) : ""));
const bindWaitQr = computed(() => (bindWaitUrl.value ? buildQrSvg(bindWaitUrl.value, { cellSize: 2, margin: 0, scalable: true }) : ""));
const bindWaitRemainingLabel = computed(() => {
  const secs = bindWaitRemaining.value;
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
});
const bindWaitProgress = computed(() => Math.max(0, Math.min(100, (bindWaitRemaining.value / (BIND_WINDOW_MS / 1000)) * 100)));

/** Con el dialog abierto, la página de detrás no hace scroll. */
watch(showForm, (open) => {
  if (typeof document === "undefined") return;
  document.body.style.overflow = open ? "hidden" : "";
});
onBeforeUnmount(() => {
  document.body.style.overflow = "";
  window.clearTimeout(noticeTimer);
});
interface ConfirmDialog {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
}
const confirmDialog = ref<ConfirmDialog | null>(null);
const confirmBusy = ref(false);

/* ── Modal focus management (A03): shared trap for form / QR / confirm ── */
const formDialogRef = ref<HTMLElement | null>(null);
const qrDialogRef = ref<HTMLElement | null>(null);
const confirmDialogRef = ref<HTMLElement | null>(null);
let formReturnTo: HTMLElement | null = null;
let qrReturnTo: HTMLElement | null = null;
let confirmReturnTo: HTMLElement | null = null;
let formTrap: ModalTrapHandle | null = null;
let qrTrap: ModalTrapHandle | null = null;
let confirmTrap: ModalTrapHandle | null = null;
const discoveryDialogRef = ref<HTMLElement | null>(null);
let discoveryReturnTo: HTMLElement | null = null;
let discoveryTrap: ModalTrapHandle | null = null;
const drawerRef = ref<HTMLElement | null>(null);
let drawerReturnTo: HTMLElement | null = null;
let drawerTrap: ModalTrapHandle | null = null;
let drawerCloseTimer: ReturnType<typeof setTimeout> | undefined;
let drawerScrollLocked = false;
let drawerPrevBodyOverflow = "";
function lockDrawerScroll(): void {
  if (drawerScrollLocked) return;
  drawerScrollLocked = true;
  drawerPrevBodyOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
}
function unlockDrawerScroll(): void {
  if (!drawerScrollLocked) return;
  drawerScrollLocked = false;
  document.body.style.overflow = drawerPrevBodyOverflow;
}
function onDrawerViewportResize(): void {
  // Rotating/resizing to the desktop breakpoint drops the mobile lock
  // (the aside becomes the persistent sidebar there).
  if (!window.matchMedia("(max-width: 767px)").matches) unlockDrawerScroll();
}

/**
 * Element that invoked the dialog about to open, captured BEFORE it
 * unmounts: a focused row-menu item maps to its "Más acciones" trigger,
 * which is the element focus must return to when the dialog closes.
 */
function currentInvoker(): HTMLElement | null {
  const ae = document.activeElement as HTMLElement | null;
  if (!ae || ae === document.body) return null;
  if (ae.closest?.(".row-menu")) {
    return ae.closest(".menu-wrap")?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null;
  }
  return ae;
}

watch(showForm, async (open) => {
  if (open) {
    await nextTick();
    const el = formDialogRef.value;
    if (el) formTrap = activateModalTrap(el, { returnTo: formReturnTo, initialFocus: "#guest-name-input", onEscape: () => requestCloseForm() });
  } else {
    formTrap?.release();
    formTrap = null;
  }
});
watch(qrSlug, async (slug) => {
  if (slug) {
    await nextTick();
    const el = qrDialogRef.value;
    if (el) qrTrap = activateModalTrap(el, { returnTo: qrReturnTo, onEscape: () => closeQr() });
  } else {
    qrTrap?.release();
    qrTrap = null;
  }
});
watch(bindWaitVisible, async (open) => {
  if (open) {
    await nextTick();
    const el = bindWaitDialogRef.value;
    // Non-dismissable by design: Escape/backdrop do nothing; only the
    // in-modal back/done buttons close it (see closeBindWaitBack).
    if (el) bindWaitTrap = activateModalTrap(el, { returnTo: bindWaitReturnTo, onEscape: () => undefined });
  } else {
    bindWaitTrap?.release();
    bindWaitTrap = null;
  }
});
watch(confirmDialog, async (current) => {
  if (current) {
    await nextTick();
    const el = confirmDialogRef.value;
    // Initial focus always lands on Cancelar ([data-focus-initial]), never
    // on the confirm/destructive action. Escape while busy is a no-op via
    // closeConfirm()'s existing guard.
    if (el) confirmTrap = activateModalTrap(el, { returnTo: confirmReturnTo, onEscape: () => closeConfirm() });
  } else {
    confirmTrap?.release();
    confirmTrap = null;
  }
});
onBeforeUnmount(() => {
  formTrap?.release();
  qrTrap?.release();
  confirmTrap?.release();
  discoveryTrap?.release();
  drawerTrap?.release();
  if (drawerCloseTimer) clearTimeout(drawerCloseTimer);
  unlockDrawerScroll();
  window.clearTimeout(actSearchTimer);
  stopBindWaitTimers();
  bindWaitTrap?.release();
  window.clearInterval(secTimer);
  window.clearInterval(reqTickTimer);
  window.clearInterval(nowTicker);
});
const openMenuSlug = ref<string | null>(null);
const view = ref<View>("inicio");
const sidebarCollapsed = ref(false);
/** Mobile-only: the sidebar becomes an off-canvas drawer (see aside classes). */
const mobileDrawerOpen = ref(false);
/** Welcome card dismissal (persisted): versioned product key, read at mount
 * like the sidebar-collapsed preference; deleting the key reshows the card. */
const WELCOME_DISMISSED_KEY = "giltza.welcome-card-dismissed.v1";
const welcomeDismissed = ref(false);
onMounted(() => {
  try {
    welcomeDismissed.value = localStorage.getItem(WELCOME_DISMISSED_KEY) === "1";
  } catch {
    /* storage unavailable: show the card */
  }
});
function dismissWelcome(): void {
  welcomeDismissed.value = true;
  try {
    localStorage.setItem(WELCOME_DISMISSED_KEY, "1");
  } catch {
    /* storage unavailable: dismissal lasts for this view only */
  }
}
const searchOpen = ref(false);
/** Mobile drawer palette (separate from the desktop topbar one). */
const mobileSearchOpen = ref(false);
/** Mobile search expands from the topbar magnifier (never in the drawer):
 * expanded = bar visible; mobileSearchOpen = results popover open. */
const mobileSearchExpanded = ref(false);
/** The bar stays mounted — logo/toggle stay replaced — until the leave
 * transition finishes (Transition after-leave, with a timer fallback for
 * interrupted transitions such as a resize to desktop mid-close). */
const mobileSearchMounted = ref(false);
const mobileSearchToggleRef = ref<InstanceType<typeof Button> | null>(null);
let mobileSearchReturnFocus = false;
let mobileSearchPanelPointerDown = false;
let mobileSearchCloseTimer: ReturnType<typeof setTimeout> | undefined;
function finishMobileSearchClose(): void {
  if (mobileSearchCloseTimer) {
    clearTimeout(mobileSearchCloseTimer);
    mobileSearchCloseTimer = undefined;
  }
  if (!mobileSearchMounted.value) return;
  mobileSearchMounted.value = false;
  mobileSearchPanelPointerDown = false;
  if (mobileSearchReturnFocus) {
    mobileSearchReturnFocus = false;
    void nextTick(() => mobileSearchToggleRef.value?.focus());
  }
}
watch(mobileSearchExpanded, (open) => {
  if (open) {
    if (mobileSearchCloseTimer) {
      clearTimeout(mobileSearchCloseTimer);
      mobileSearchCloseTimer = undefined;
    }
    mobileSearchReturnFocus = false;
    mobileSearchMounted.value = true;
    return;
  }
  if (mobileSearchMounted.value) {
    if (mobileSearchCloseTimer) clearTimeout(mobileSearchCloseTimer);
    mobileSearchCloseTimer = setTimeout(finishMobileSearchClose, 280);
  }
});
function onMobileSearchAfterLeave(): void {
  finishMobileSearchClose();
}
function isInsideMobileSearch(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.(".mobile-search-bar, .search-view"));
}
/** Focus leaving the bar (Tab, tap/click elsewhere, programmatic focus)
 * closes it smoothly without stealing focus back. A pointerdown on the
 * results panel sets the flag first (pointerdown precedes focus change),
 * so the click that selects a result is never cancelled by this close:
 * the select handler runs on click and closes via setViewAndTop. */
function onMobileSearchFocusOut(e: FocusEvent): void {
  if (!mobileSearchExpanded.value || mobileSearchPanelPointerDown) return;
  const from = e.target as HTMLElement | null;
  if (!from?.closest?.(".mobile-search-bar")) return;
  if (isInsideMobileSearch(e.relatedTarget)) return;
  closeMobileSearch(false);
}
function onMobileSearchFocusIn(e: FocusEvent): void {
  if (!mobileSearchExpanded.value || mobileSearchPanelPointerDown) return;
  if (isInsideMobileSearch(e.target)) return;
  closeMobileSearch(false);
}
function onMobileSearchPointerDown(e: PointerEvent): void {
  if (!mobileSearchExpanded.value) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest?.(".search-view")) {
    mobileSearchPanelPointerDown = true;
    return;
  }
  if (t?.closest?.(".mobile-search-bar")) return;
  closeMobileSearch(false);
}
function onMobileSearchPointerUp(): void {
  mobileSearchPanelPointerDown = false;
}
/** Drawer scroll fades: data-fade-top/bottom on the nav scroller drive the
 * CSS ::before/::after gradients (see giltza.css), visible only while more
 * content exists in that direction. Updated on scroll, resize (viewport or
 * scroller size via ResizeObserver) and when the drawer opens or its
 * content/view changes. */
const navScrollRef = ref<HTMLElement | null>(null);
let navResizeObserver: ResizeObserver | null = null;
function updateDrawerScrollFades(): void {
  const el = navScrollRef.value;
  if (!el) return;
  const fadeTop = el.scrollTop > 1;
  const fadeBottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  if (el.dataset.fadeTop !== String(fadeTop)) el.dataset.fadeTop = String(fadeTop);
  if (el.dataset.fadeBottom !== String(fadeBottom)) el.dataset.fadeBottom = String(fadeBottom);
}
onMounted(() => {
  updateDrawerScrollFades();
  if (navScrollRef.value && typeof ResizeObserver !== "undefined") {
    navResizeObserver = new ResizeObserver(() => updateDrawerScrollFades());
    navResizeObserver.observe(navScrollRef.value);
  }
  window.addEventListener("resize", updateDrawerScrollFades);
  window.addEventListener("resize", onDrawerViewportResize);
});
onBeforeUnmount(() => {
  navResizeObserver?.disconnect();
  navResizeObserver = null;
  window.removeEventListener("resize", updateDrawerScrollFades);
  window.removeEventListener("resize", onDrawerViewportResize);
});
watch([mobileDrawerOpen, sidebarCollapsed, view, lang], () => {
  void nextTick(updateDrawerScrollFades);
});
function onSearchShortcut(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    // Inside the mobile input, its own handler owns Escape (results first,
    // then collapse); the global shortcut handles every other focus spot.
    if ((e.target as HTMLElement | null)?.id !== "mobile-search-input") closeMobileSearch();
    mobileDrawerOpen.value = false;
    if ((e.target as HTMLElement | null)?.id !== "mobile-search-input") mobileSearchOpen.value = false;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (window.matchMedia("(max-width: 767px)").matches) {
      openMobileSearch();
      return;
    }
    searchOpen.value = !searchOpen.value;
    if (searchOpen.value) {
      void nextTick(() => document.getElementById("global-search-input")?.focus());
    }
  }
}
/** Mobile search icon: open the drawer and focus the search field inside it. */
function openMobileSearch(): void {
  mobileSearchPanelPointerDown = false;
  mobileSearchExpanded.value = true;
  void nextTick(() => {
    const el = document.getElementById("mobile-search-input");
    if (el) {
      el.focus();
      el.select();
    }
  });
}
function clearSearch(inputId: string): void {
  query.value = "";
  highlightValue.value = null;
  void nextTick(() => document.getElementById(inputId)?.focus());
}
/** Begin the smooth leave: the bar shrinks back to the magnifier and only
 * then (after-leave) do logo/toggle return and focus come back to the
 * toggle. Blur-initiated closes pass false so focus stays where it went.
 * The query is kept, exactly like the desktop bar: reopening refocuses and
 * selects the previous text. */
function closeMobileSearch(returnFocus = true): void {
  if (!mobileSearchExpanded.value) return;
  mobileSearchReturnFocus = returnFocus;
  mobileSearchExpanded.value = false;
  mobileSearchOpen.value = false;
}

function toggleMobileDrawer(): void {
  // Keep the original invoker when reopening mid-close: focus is still
  // inside the drawer then, and recapturing it would strand the return.
  if (!mobileDrawerOpen.value && !drawerTrap) {
    drawerReturnTo =
      currentInvoker() ??
      (document.querySelector('[data-testid="mobile-drawer-toggle"]') as HTMLElement | null);
  }
  mobileDrawerOpen.value = !mobileDrawerOpen.value;
}

/** Runs only after the drawer leave transition finishes (180ms
 * emphasized-accelerate, 80ms reduced-motion fade): releases the trap —
 * focus returns to the hamburger invoker — and restores body scroll.
 * Reopening before this fires cancels it and keeps trap and lock. */
function finishMobileDrawerClose(): void {
  if (drawerCloseTimer) {
    clearTimeout(drawerCloseTimer);
    drawerCloseTimer = undefined;
  }
  drawerTrap?.release();
  drawerTrap = null;
  drawerReturnTo = null;
  unlockDrawerScroll();
}

/* Mobile drawer (T24): on the mobile breakpoint the open drawer traps focus
 * like a modal (shared trap; Escape closes, focus returns to the invoker)
 * and locks body scroll. On desktop the same aside is the permanent
 * sidebar — no trap, no lock, no animation. The closed drawer is off-canvas
 * and visibility:hidden (template), hence keyboard-unreachable; it stays
 * mounted so the close transition can slide it out before it hides. */
watch(mobileDrawerOpen, async (open) => {
  if (open) {
    if (drawerCloseTimer) {
      clearTimeout(drawerCloseTimer);
      drawerCloseTimer = undefined;
    }
    if (!window.matchMedia("(max-width: 767px)").matches) return;
    lockDrawerScroll();
    if (drawerTrap) return;
    await nextTick();
    if (!mobileDrawerOpen.value || drawerTrap) return;
    const el = drawerRef.value;
    if (el) {
      drawerTrap = activateModalTrap(el, {
        returnTo:
          drawerReturnTo ??
          (document.querySelector('[data-testid="mobile-drawer-toggle"]') as HTMLElement | null),
        onEscape: () => {
          mobileDrawerOpen.value = false;
          mobileSearchOpen.value = false;
        },
      });
      // Activation lands in the same flush that flips the drawer from
      // visibility:hidden: computed visibility stays hidden until the
      // enter transition starts progressing, and focus() is a no-op
      // there. Land focus on the first drawer element when the enter
      // finishes (transitionend, timer fallback), unless the user has
      // already moved focus inside the drawer by then.
      const focusFirstDrawerEl = (): void => {
        if (!mobileDrawerOpen.value || !drawerTrap) return;
        const ae = document.activeElement as HTMLElement | null;
        if (ae && el.contains(ae)) return;
        el.querySelector<HTMLElement>(".brand")?.focus({ preventScroll: true });
      };
      const onDrawerEnterEnd = (e: TransitionEvent): void => {
        if (e.propertyName === "translate" || e.propertyName === "transform" || e.propertyName === "opacity") {
          el.removeEventListener("transitionend", onDrawerEnterEnd);
          focusFirstDrawerEl();
        }
      };
      el.addEventListener("transitionend", onDrawerEnterEnd);
      setTimeout(() => {
        el.removeEventListener("transitionend", onDrawerEnterEnd);
        focusFirstDrawerEl();
      }, 350);
    }
  } else {
    if (!window.matchMedia("(max-width: 767px)").matches) {
      finishMobileDrawerClose();
      return;
    }
    if (!drawerTrap && !drawerScrollLocked) return;
    if (drawerCloseTimer) clearTimeout(drawerCloseTimer);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    drawerCloseTimer = setTimeout(finishMobileDrawerClose, reduced ? 110 : 210);
  }
});

function onMobileSearchKeydown(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    if (mobileSearchOpen.value) mobileSearchOpen.value = false;
    else closeMobileSearch();
    return;
  }
  onSearchKeydown(e);
}
onMounted(() => {
  window.addEventListener("keydown", onSearchShortcut);
  window.addEventListener("focusout", onMobileSearchFocusOut);
  window.addEventListener("focusin", onMobileSearchFocusIn);
  window.addEventListener("pointerdown", onMobileSearchPointerDown, true);
  window.addEventListener("pointerup", onMobileSearchPointerUp, true);
  nowTicker = window.setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onSearchShortcut);
  window.removeEventListener("focusout", onMobileSearchFocusOut);
  window.removeEventListener("focusin", onMobileSearchFocusIn);
  window.removeEventListener("pointerdown", onMobileSearchPointerDown, true);
  window.removeEventListener("pointerup", onMobileSearchPointerUp, true);
  if (mobileSearchCloseTimer) clearTimeout(mobileSearchCloseTimer);
});

const normSearch = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const palettePeople = computed(() => {
  const q = normSearch(query.value.trim());
  return (q ? guests.value.filter((g) => normSearch(g.name).includes(q)) : guests.value).slice(0, 5);
});
const paletteDevices = computed(() => {
  const q = normSearch(query.value.trim());
  return (q ? devices.value.filter((d) => normSearch(`${d.name} ${d.entity_id}`).includes(q)) : devices.value).slice(0, 5);
});
interface PaletteLink { id: string; label: string; icon: string; run: () => void }
const paletteLinks = computed<PaletteLink[]>(() => {
  const links: PaletteLink[] = [
    ...navItems.map((item) => ({ id: `ir-${item.id}`, label: t(item.labelKey), icon: item.icon, run: () => { searchOpen.value = false; setViewAndTop(item.id); } })),
    { id: "accion-nuevo-acceso", label: t("c.newAccess"), icon: "plus", run: goToNewAccess },
    { id: "accion-anadir-dispositivo", label: t("c.dev.add"), icon: "plus", run: goToAddDevice },
    { id: "accion-api-docs", label: t("c.nav.apiDocs"), icon: "scroll-text", run: () => { searchOpen.value = false; setViewAndTop("apidocs"); } },
    { id: "accion-ajustes", label: t("c.nav.settings"), icon: "settings", run: () => { searchOpen.value = false; setViewAndTop("ajustes"); } },
  ];
  if (showLocalSessionControls.value) {
    links.push({ id: "accion-cambiar-contrasena", label: t("c.set.changePassword"), icon: "key-round", run: () => { searchOpen.value = false; setViewAndTop("ajustes"); } });
  }
  const q = normSearch(query.value.trim());
  return (q ? links.filter((l) => normSearch(l.label).includes(q)) : links).slice(0, 5);
});
const paletteFlat = computed<Array<{ id: string; run: () => void }>>(() => [
  ...palettePeople.value.map((g) => ({ id: `persona-${g.slug}`, run: () => goToGuest(g) })),
  ...paletteDevices.value.map((d) => ({ id: `dispositivo-${d.id}`, run: goToDevice })),
  ...paletteLinks.value.map((l) => ({ id: l.id, run: l.run })),
]);
const highlightValue = ref<string | undefined>(undefined);
watch(query, () => {
  highlightValue.value = paletteFlat.value[0]?.id;
});
function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    searchOpen.value = false;
    return;
  }
  if (!searchOpen.value && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    searchOpen.value = true;
    return;
  }
  if (!searchOpen.value) return;
  const ids = paletteFlat.value.map((a) => a.id);
  if (!ids.length) return;
  const idx = Math.max(0, ids.indexOf(highlightValue.value ?? ""));
  if (e.key === "ArrowDown") {
    e.preventDefault();
    highlightValue.value = ids[(idx + 1) % ids.length];
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    highlightValue.value = ids[(idx - 1 + ids.length) % ids.length];
  } else if (e.key === "Enter") {
    const action = paletteFlat.value.find((a) => a.id === highlightValue.value);
    if (action) {
      e.preventDefault();
      action.run();
    }
  }
}

function goToGuest(g: Guest): void {
  searchOpen.value = false;
  setViewAndTop("accesos");
  query.value = g.name;
  openEdit(g);
}
function goToDevice(): void {
  searchOpen.value = false;
  setViewAndTop("dispositivos");
}
function goToNewAccess(): void {
  searchOpen.value = false;
  setViewAndTop("accesos");
  openCreate();
}
function viewGuestActivity(g: Guest): void {
  actPersonSlug.value = g.slug;
  actQuery.value = "";
  actSuccess.value = "all";
  actFrom.value = "";
  actTo.value = "";
  setViewAndTop("actividad");
  // No explicit refresh: the activity-controls watcher above applies the
  // new filter values automatically (batched into a single load).
}

function goToAddDevice(): void {
  searchOpen.value = false;
  setViewAndTop("dispositivos");
  startDiscovery();
}

function toggleSidebar(): void {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  try {
    localStorage.setItem("giltza.sidebarCollapsed", sidebarCollapsed.value ? "1" : "0");
  } catch { /* storage unavailable: collapse lasts for the session only */ }
}
const showDevicePicker = ref(false);
const deviceSearch = ref("");
const discoveredDevices = ref<DiscoverCandidate[] | null>(null);
const scanning = ref(false);

watch(showDevicePicker, async (open) => {
  if (open) {
    await nextTick();
    const el = discoveryDialogRef.value;
    if (el) {
      discoveryTrap = activateModalTrap(el, {
        returnTo: discoveryReturnTo,
        initialFocus: "#discovery-search-input",
        onEscape: () => {
          showDevicePicker.value = false;
        },
      });
    }
  } else {
    discoveryTrap?.release();
    discoveryTrap = null;
    discoveryReturnTo = null;
  }
});

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
function formatDbDatetime(d: Date): string {
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    // Proxy/ingress failures come back as HTML pages: codedError never
    // surfaces those — it falls back to the HTTP status.
    throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
  }
  return (await res.json()) as T;
}

/** Localized expiry label: preset-driven, legacy `expiresLabel` as fallback. */
function expiryLabel(g: Guest): string {
  return formatExpiryLabel(g.expiryPreset ?? null, g.expiresAt, g.schedule, lang.value, g.expiresLabel);
}

async function loadDevices(): Promise<void> {
  devices.value = await api<Device[]>("/api/giltza/devices");
  // T7: preseleccionar solo si hay exactamente 1 dispositivo; con 2+ el
  // formulario arranca sin selección (0 de N) y obligar a elegir es
  // honesto — validar sin puerta da el error de dispositivos con foco.
  if (selectedDevices.value.length === 0 && devices.value.length === 1) {
    selectedDevices.value = [devices.value[0]!.id];
  }
}

async function loadGuests(): Promise<void> {
  guests.value = await api<Guest[]>("/api/giltza/guests");
}

/* ── Activity (B03 filters/pagination/CSV; client only) ── */
const ACT_PAGE = 100;
const actQuery = ref("");
const actSuccess = ref<"all" | "true" | "false">("all");
const actFrom = ref("");
const actTo = ref("");
const actLoading = ref(false);
const actExporting = ref(false);
const actError = ref("");
const actUnmatched = ref(false);
/** 1-based current page of the applied filters; any applied refresh resets it to 1. */
const actPage = ref(1);
/**
 * Filtered total from the endpoint's X-Total-Count header (Backend contract
 * 73f8553: COUNT(*) of all filtered rows ignoring limit/offset), or null on
 * old bases that do not send it — then computeActivityPagination degrades to
 * inferring hasNext from a full page. Wired in fetchActivityPage below.
 */
const actTotal = ref<number | null>(null);
const actLastPageRowCount = ref(0);
const actPrevPageBtn = ref<HTMLButtonElement | null>(null);
const actNextPageBtn = ref<HTMLButtonElement | null>(null);
/** Filters of the last applied load (numbered paging reuses them verbatim). */
let actApplied: Omit<ActivityQueryParams, "limit" | "offset" | "format"> | null = null;
/** Pending debounced search refresh (cleared on unmount / Enter flush). */
let actSearchTimer: number | undefined;

const actPersonSlug = ref("");
const actFilteredActive = computed(
  () => actQuery.value.trim() !== "" || actPersonSlug.value !== "" || actSuccess.value !== "all" || actFrom.value !== "" || actTo.value !== "",
);

function actParamsFromControls(): { params: Omit<ActivityQueryParams, "limit" | "offset" | "format">; unmatched: boolean } {
  const r = resolveActivitySearch(actQuery.value, guests.value, devices.value);
  return {
    unmatched: !actPersonSlug.value && r.status === "unmatched",
    params: {
      guestSlug: actPersonSlug.value || r.guestSlug,
      entityId: r.entityId,
      success: actSuccess.value === "all" ? null : actSuccess.value === "true",
      from: actFrom.value || null,
      to: actTo.value || null,
      lang: lang.value,
    },
  };
}

async function fetchActivityPage(
  params: Omit<ActivityQueryParams, "limit" | "offset" | "format">,
  offset: number,
): Promise<{ rows: ActivityItem[]; total: number | null }> {
  const res = await fetch(apiUrl(`/api/giltza/activity?${buildActivityQuery({ ...params, limit: ACT_PAGE, offset })}`), {
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) {
    throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
  }
  // Backend contract (73f8553): X-Total-Count on every 200 JSON response is
  // the COUNT(*) of all rows matching the filters, ignoring limit/offset;
  // the body stays the bare array. Read it before parsing the array. Absent
  // on old bases -> total null -> degraded infer-hasNext pagination.
  const headerTotal = res.headers.get("X-Total-Count");
  const payload: unknown = await res.json().catch(() => null);
  return { rows: extractActivityRows<ActivityItem>(payload), total: extractActivityTotal(headerTotal) };
}

const actPageState = computed(() =>
  computeActivityPagination({
    total: actTotal.value,
    limit: ACT_PAGE,
    page: actPage.value,
    lastPageRowCount: actLastPageRowCount.value,
  }),
);

const actPageInfoText = computed(() => {
  const p = actPageState.value;
  const pageText =
    p.total !== null && p.pageCount !== null && p.pageCount > 0
      ? t("c.act.pageOf", { page: p.page, pageCount: p.pageCount })
      : t("c.act.pageOnly", { page: p.page });
  if (p.total === null) return pageText;
  const totalText = p.total === 1 ? t("c.act.totalRecord") : t("c.act.totalRecords", { n: p.total });
  return `${pageText} · ${totalText}`;
});

/** Fetch a clamped page (re-clamps once if the fresh total shrank under us). */
async function applyActivityPage(
  params: Omit<ActivityQueryParams, "limit" | "offset" | "format">,
  page: number,
): Promise<void> {
  // Unknown total: no clamp ceiling exists yet, so the requested page stands
  // (hasNext inference in goToActivityPage stops paging past a short page).
  let target = actTotal.value === null ? Math.max(1, page) : clampActivityPage(page, actTotal.value, ACT_PAGE);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { rows, total } = await fetchActivityPage(params, (target - 1) * ACT_PAGE);
    actTotal.value = total;
    actLastPageRowCount.value = rows.length;
    if (total !== null && total > 0) {
      const pageCount = Math.ceil(total / ACT_PAGE);
      if (target > pageCount) {
        target = pageCount;
        continue;
      }
    }
    activity.value = rows;
    actPage.value = total === 0 ? 1 : target;
    return;
  }
  activity.value = [];
  actPage.value = clampActivityPage(target, actTotal.value, ACT_PAGE);
}

/** Initial unfiltered first page (loadAll path; rethrows like before). */
async function loadActivity(): Promise<void> {
  actApplied = { lang: lang.value };
  actUnmatched.value = false;
  actTotal.value = null;
  actPage.value = 1;
  await applyActivityPage(actApplied, 1);
}

/** A filter change that arrives while a load is in flight is queued and
 *  re-applied when it finishes, instead of being silently dropped. */
let actRefreshQueued = false;

/** Refresh with the current controls (always back to page 1). On failure the
 *  previous list stays (error shown above it, page/total untouched); an
 *  unmatched search text never hits the server. */
async function refreshActivity(): Promise<void> {
  if (actLoading.value) {
    actRefreshQueued = true;
    return;
  }
  const { params, unmatched } = actParamsFromControls();
  if (unmatched) {
    actRefreshQueued = false;
    actUnmatched.value = true;
    actApplied = null;
    activity.value = [];
    actPage.value = 1;
    actTotal.value = null;
    actLastPageRowCount.value = 0;
    actError.value = "";
    return;
  }
  actUnmatched.value = false;
  actApplied = params;
  actLoading.value = true;
  actError.value = "";
  try {
    await applyActivityPage(params, 1);
  } catch (e) {
    actError.value = t("c.act.loadError", { error: errorText(e, t) });
  } finally {
    actLoading.value = false;
    if (actRefreshQueued) {
      actRefreshQueued = false;
      void refreshActivity();
    }
  }
}

/* ── Activity filters apply automatically (no «Actualizar» needed) ──
 * Search text is debounced (350 ms, same as the geo search) so typing does
 * not fire a request per keystroke; person/result/dates apply immediately.
 * The explicit template handlers (Enter, person select, viewGuestActivity)
 * only set the controls now — this watcher is the single apply point. */
function refreshActivityNow(): void {
  window.clearTimeout(actSearchTimer);
  void refreshActivity();
}
watch(actQuery, () => {
  window.clearTimeout(actSearchTimer);
  actSearchTimer = window.setTimeout(() => {
    void refreshActivity();
  }, 350);
});
watch([actSuccess, actFrom, actTo, actPersonSlug], () => {
  void refreshActivity();
});

/** Numbered paging over the applied-filter snapshot (actApplied), never the
 *  live controls. Focus stays on a pagination control: when the clicked
 *  button becomes disabled on the new page (first/last), focus moves to its
 *  counterpart; the page info is also a polite live region. */
async function goToActivityPage(nextPage: number): Promise<void> {
  if (actLoading.value || !actApplied) return;
  const state = actPageState.value;
  // With a known total the helper clamps into [1, pageCount]; without one the
  // requested step stands and hasNext/hasPrev inference guards both ends.
  const target = actTotal.value === null ? Math.max(1, nextPage) : clampActivityPage(nextPage, actTotal.value, ACT_PAGE);
  if (actTotal.value === null) {
    if (target < state.page && !state.hasPrev) return;
    if (target > state.page && !state.hasNext) return;
    if (target === state.page) return;
  } else if (target === state.page) {
    return;
  }
  actLoading.value = true;
  actError.value = "";
  let succeeded = false;
  try {
    await applyActivityPage(actApplied, target);
    succeeded = true;
  } catch (e) {
    actError.value = t("c.act.loadError", { error: errorText(e, t) });
  } finally {
    actLoading.value = false;
  }
  // Restore focus only after the loading disabled state clears: disabling the
  // clicked button during the fetch drops focus to <body>, and a still-
  // disabled counterpart cannot take it either.
  if (succeeded) {
    await nextTick();
    const active = document.activeElement;
    const focusLost =
      !active || active === document.body || (active instanceof HTMLButtonElement && active.disabled);
    if (focusLost) {
      (actPageState.value.hasNext ? actNextPageBtn.value : actPrevPageBtn.value)?.focus();
    }
  }
}

/** Export exactly the currently-resolved filters as CSV (server default
 *  limit applies; no screen page limit is sent). Failures only toast.
 *  Note: the CSV response also carries X-Total-Count with the full filtered
 *  total, which may exceed the exported rows when the server export cap
 *  (default 1000, max 5000) truncates them; the download itself is unaffected. */
async function exportActivity(): Promise<void> {
  if (actExporting.value) return;
  const { params, unmatched } = actParamsFromControls();
  if (unmatched) {
    showNotice(t("c.act.noMatch", { q: actQuery.value.trim() }), "error");
    return;
  }
  actExporting.value = true;
  try {
    const res = await fetch(apiUrl(`/api/giltza/activity?${buildActivityQuery({ ...params, format: "csv" })}`));
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let code: string | undefined;
      let detail = text;
      try {
        const parsed = JSON.parse(text) as { code?: unknown; error?: unknown };
        if (typeof parsed?.code === "string") code = parsed.code;
        if (typeof parsed?.error === "string") detail = parsed.error;
      } catch {
        /* non-JSON error body: keep raw/empty text */
      }
      const err = new Error(detail || `HTTP ${res.status}`) as Error & { code?: string };
      if (code) err.code = code;
      throw err;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "giltza-activity.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showNotice(t("c.act.exported"), "success");
  } catch (e) {
    showNotice(t("c.act.exportError", { error: errorText(e, t) }), "error");
  } finally {
    actExporting.value = false;
  }
}

async function loadStatus(): Promise<void> {
  status.value = await api<StatusInfo>("/api/giltza/status");
}

/* ── Public reachability (browser → externalUrl + /api/giltza/health) ── */

const pubState = ref<PublicHealthState>("unknown");
const pubVersion = ref<string | null>(null);
const pubDocUrl = PUBLIC_HEALTH_DOC_URL;

/** Saved public URL (Settings values win over the status snapshot). */
function savedExternalUrlValue(): string {
  return (setupStatus.value?.values.externalUrl ?? status.value?.externalUrl ?? "").trim();
}

/**
 * Banner state actually shown, in precedence order:
 * 1. no saved URL → not-configured;
 * 2. saved URL not public-classified (http/local/private) → saved-not-verified
 *    once the probe settles, whatever it answered — the address may respond
 *    on this LAN, but guest links may not work away from home;
 * 3. public-classified + probe ok → ok (reachable wording);
 * 4. public-classified + probe unreachable → unreachable.
 * Checking/unknown pass through unchanged.
 */
const pubDisplayState = computed<PublicHealthDisplayState>(() => {
  const s = pubState.value;
  if (
    (s === "ok" || s === "version-mismatch" || s === "unreachable") &&
    savedExternalUrlValue() &&
    !isPublicWebUrl(savedExternalUrlValue())
  ) {
    return "saved-not-verified";
  }
  return s;
});

const pubClass = computed(() =>
  pubDisplayState.value === "ok"
    ? "pub-ok"
    : pubDisplayState.value === "checking" || pubDisplayState.value === "not-configured"
      ? "pub-idle"
      : "pub-warn",
);

const pubIcon = computed(() =>
  pubDisplayState.value === "ok"
    ? "shield-check"
    : pubDisplayState.value === "saved-not-verified"
      ? "shield-off"
      : pubDisplayState.value === "not-configured"
        ? "link-2"
        : pubDisplayState.value === "checking"
          ? "activity"
          : "x",
);

const pubText = computed(() => {
  switch (pubDisplayState.value) {
    case "ok":
      return t("c.pub.ok");
    case "saved-not-verified":
      return t("c.pub.savedNotVerified");
    case "version-mismatch":
      return t("c.pub.mismatch", {
        version: pubVersion.value ?? "—",
        expected: status.value?.appVersion ?? "—",
      });
    case "unreachable":
      return t("c.pub.unreachable");
    case "not-configured":
      return t("c.pub.notConfigured");
    case "checking":
      return t("c.pub.checking");
    default:
      return "";
  }
});

/** Probe the saved public URL from this browser (guest-eye view). */
async function refreshPublicHealth(): Promise<void> {
  const ext = (setupStatus.value?.values.externalUrl ?? status.value?.externalUrl ?? "").trim();
  if (!ext) {
    pubState.value = "not-configured";
    pubVersion.value = null;
    return;
  }
  pubState.value = "checking";
  try {
    const r = await checkPublicHealth(ext, { expectedVersion: status.value?.appVersion ?? null });
    pubState.value = r.state;
    pubVersion.value = r.version ?? null;
  } catch {
    pubState.value = "unreachable";
    pubVersion.value = null;
  }
}

interface SetupState {
  complete: boolean;
  missing: string[];
  values: SetupValues;
}

const setupStatus = ref<SetupState | null>(null);
const setupForceOpen = ref(false);
const showWizard = computed(
  () => authState.value === "ok" && !!setupStatus.value && (setupForceOpen.value || !setupStatus.value.complete),
);

/** First-run wizard state: on failure keep the console as-is (never block). */
async function loadSetup(): Promise<void> {
  try {
    setupStatus.value = await api<SetupState>("/api/giltza/setup");
  } catch {
    setupStatus.value = null;
  }
}

/* ── Ajustes en línea (solo URL pública; la conexión HA vive en el asistente) ── */

const setExtUrl = ref("");
const setTrustedProxies = ref("");
/* OIDC (Pocket ID) fields in Ajustes: the secret is write-only — an
 * empty field preserves the stored one (prefilled from the oidc*
 * values of /setup, which never include the secret itself). */
const setOidcEnabled = ref(false);
const setOidcIssuer = ref("");
const setOidcClientId = ref("");
const setOidcSecret = ref("");
const setSaving = ref(false);
/* Ajustes layout: tabs (Conexión / Acceso y seguridad / General) and the
 * collapsible cards inside them (change-password form, Pocket ID config). */
const settingsTab = ref<"conexion" | "seguridad" | "general" | "apariencia" | "email">("conexion");
const cpOpen = ref(false);
/* Apariencia: admin colour theme. Applied live by toggling data-theme on
 * <html> (CSS vars in giltza.css); persisted through the setup API
 * (admin_theme config key). SSR renders the same attribute for the console
 * shell, so reloads paint in the saved palette with no flash; unknown ids
 * fall back to sage. Guest/public pages never carry the attribute. */
const adminTheme = ref<AdminThemeId>("sage");
const THEME_OPTIONS: Array<{ id: AdminThemeId; labelKey: string; swatchClass: string }> = ADMIN_THEME_IDS.map((id) => ({
  id,
  labelKey: `c.set.theme.${id}`,
  swatchClass: `theme-swatch-${id}`,
}));
function applyAdminTheme(id: AdminThemeId): void {
  adminTheme.value = id;
  if (id === "sage") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = id;
}
onMounted(() => {
  const current = document.documentElement.getAttribute("data-theme");
  if (current) adminTheme.value = normalizeAdminTheme(current);
});
watch(
  () => setupStatus.value?.values.adminTheme,
  (v) => {
    if (v) applyAdminTheme(normalizeAdminTheme(v));
  },
  { immediate: true },
);
async function selectAdminTheme(id: AdminThemeId): Promise<void> {
  if (id === adminTheme.value) return;
  const previous = adminTheme.value;
  applyAdminTheme(id);
  try {
    setupStatus.value = await api<SetupState>("/api/giltza/setup", { method: "PUT", body: JSON.stringify({ adminTheme: id }) });
  } catch (e) {
    applyAdminTheme(previous);
    showErrorNotice(t("c.setup.saveError", { error: errorText(e, t) }));
  }
}
const cpShow = ref(false);
const oidcConfigOpen = ref(false);

/** Saved public URL present *and* public-classified? Drives the guest-links pill/hint.
 * A saved http/local URL falls back to the neutral home-only pill so it
 * never claims guest links work away from home. */
const connIsPublic = computed(() => {
  const ext = (setupStatus.value?.values.externalUrl ?? "").trim();
  return !!ext && isPublicWebUrl(ext);
});
const haHintKey = computed(() =>
  setupStatus.value?.values.managedByAddon ? "c.set.ha.hintAddon" : "c.set.ha.hintLocal",
);
const oidcStatusHint = computed(() => {
  const v = setupStatus.value?.values;
  if (v?.oidcLinked) return t("c.set.oidc.statusLinked", { email: v.oidcLinkedEmail || v.oidcIssuerUrl });
  return t("c.set.oidc.statusNone");
});

/** Discard every unsaved Ajustes field (form + OIDC) back to the saved values. */
function discardSettings(): void {
  prefillSettings();
}

function copyOidcCallback(): void {
  const done = () => showNotice(t("c.set.oidc.copied"));
  const fail = () => showNotice(t("c.set.oidc.copyFail"), "error");
  if (typeof navigator === "undefined" || !navigator.clipboard) {
    fail();
    return;
  }
  navigator.clipboard.writeText(oidcCallbackUrl.value).then(done, fail);
}
const setErr = ref<Record<string, string>>({});

function settingsIsHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Rellena el formulario de ajustes con los valores efectivos actuales. */
function prefillSettings(): void {
  const v = setupStatus.value?.values;
  if (!v) return;
  setExtUrl.value = v.externalUrl;
  setTrustedProxies.value = v.trustedProxies;
  setOidcEnabled.value = v.oidcEnabled === true;
  setOidcIssuer.value = v.oidcIssuerUrl ?? "";
  setOidcClientId.value = v.oidcClientId ?? "";
  setOidcSecret.value = "";
  setErr.value = {};
}

function clearSettingsError(field: string): void {
  if (setErr.value[field]) {
    const { [field]: _drop, ...rest } = setErr.value;
    setErr.value = rest;
  }
}

const setExtOk = computed(() => setExtUrl.value.trim() === "" || settingsIsHttpUrl(setExtUrl.value));

const setTrustOk = computed(() => isValidTrustedProxies(setTrustedProxies.value));

/** Same server-side proxy hint as the wizard, for the Ajustes form. */
const setTrustSuggestion = computed(() => {
  const s = (setupStatus.value?.values.suggestedProxy ?? "").trim();
  if (!s) return null;
  const listed = setTrustedProxies.value
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (listed.includes(s.toLowerCase())) return null;
  return s;
});

function applySetTrustSuggestion(): void {
  const s = setTrustSuggestion.value;
  if (!s) return;
  const cur = setTrustedProxies.value.trim().replace(/,\s*$/, "");
  setTrustedProxies.value = cur ? `${cur}, ${s}` : s;
  clearSettingsError("trustedProxies");
}

const settingsDirty = computed(() => {
  const v = setupStatus.value?.values;
  if (!v) return false;
  return (
    setExtUrl.value.trim() !== v.externalUrl ||
    setTrustedProxies.value.trim() !== v.trustedProxies ||
    setOidcEnabled.value !== (v.oidcEnabled === true) ||
    setOidcIssuer.value.trim() !== (v.oidcIssuerUrl ?? "") ||
    setOidcClientId.value.trim() !== (v.oidcClientId ?? "") ||
    setOidcSecret.value !== ""
  );
});

const SETTINGS_FIELD_ID: Record<string, string> = {
  externalUrl: "settings-ext-url",
  trustedProxies: "settings-trusted-proxies",
  oidcIssuerUrl: "settings-oidc-issuer",
  oidcClientId: "settings-oidc-client-id",
  oidcClientSecret: "settings-oidc-secret",
};

function validateSettings(): boolean {
  const next: Record<string, string> = {};
  if (!setExtOk.value) next.externalUrl = t("c.setup.err.extUrl");
  if (!setTrustOk.value) next.trustedProxies = t("c.setup.err.trustedProxies");
  if (setOidcIssuer.value.trim() !== "" && !settingsIsHttpUrl(setOidcIssuer.value)) {
    next.oidcIssuerUrl = t("c.set.err.oidcIssuer");
  }
  if (setOidcEnabled.value) {
    const secretSet = setupStatus.value?.values.oidcClientSecretSet === true || setOidcSecret.value !== "";
    if (!setOidcIssuer.value.trim() || !setOidcClientId.value.trim() || !secretSet) {
      if (!setOidcClientId.value.trim()) next.oidcClientId = t("c.set.err.oidcIncomplete");
      if (!secretSet) next.oidcClientSecret = t("c.set.err.oidcIncomplete");
      if (!setOidcIssuer.value.trim() && !next.oidcIssuerUrl) next.oidcIssuerUrl = t("c.set.err.oidcIncomplete");
    }
  }
  setErr.value = next;
  return Object.keys(next).length === 0;
}

/** Callback URL to register on the Pocket ID client (saved public URL wins). */
const oidcCallbackUrl = computed(() => {
  const raw =
    setExtUrl.value.trim() ||
    setupStatus.value?.values.externalUrl ||
    (typeof window !== "undefined" ? window.location.origin : "");
  return `${raw.replace(/\/+$/, "")}/api/giltza/auth/oidc/callback`;
});

async function saveSettings(): Promise<void> {
  if (!validateSettings()) {
    await nextTick();
    const firstBad =
      SETTINGS_FIELD_ID[Object.keys(setErr.value)[0] ?? ""] ?? "settings-ext-url";
    document.getElementById(firstBad)?.focus({ preventScroll: true });
    return;
  }
  const v = setupStatus.value?.values;
  if (!v) return;
  const body: Record<string, unknown> = {};
  if (setExtUrl.value.trim() !== v.externalUrl) body.externalUrl = setExtUrl.value.trim();
  if (setTrustedProxies.value.trim() !== v.trustedProxies) body.trustedProxies = setTrustedProxies.value.trim();
  if (setOidcEnabled.value !== (v.oidcEnabled === true)) body.oidcEnabled = setOidcEnabled.value;
  if (setOidcIssuer.value.trim() !== (v.oidcIssuerUrl ?? "")) body.oidcIssuerUrl = setOidcIssuer.value.trim();
  if (setOidcClientId.value.trim() !== (v.oidcClientId ?? "")) body.oidcClientId = setOidcClientId.value.trim();
  if (setOidcSecret.value !== "") body.oidcClientSecret = setOidcSecret.value;
  if (Object.keys(body).length === 0) return;
  setSaving.value = true;
  try {
    await api("/api/giltza/setup", { method: "PUT", body: JSON.stringify(body) });
    await loadSetup();
    prefillSettings();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    void refreshPublicHealth();
    showNotice(t("c.set.saved"));
  } catch (e) {
    const err = e as Error & { code?: string; field?: string };
    if (err.field) {
      setErr.value = { ...setErr.value, [err.field]: t("c.setup.saveError", { error: errorText(e, t) }) };
      await nextTick();
      document.getElementById(SETTINGS_FIELD_ID[err.field] ?? "settings-ext-url")?.focus({ preventScroll: true });
    } else {
      showErrorNotice(t("c.setup.saveError", { error: errorText(e, t) }));
    }
  } finally {
    setSaving.value = false;
  }
}

/* ── Email (SMTP) — Ajustes tab ──
 * Contract seam in `../lib/email`: settings ride on GET/PUT /api/giltza/setup
 * (`values.smtp` / body `{smtp:{...}}`) with a write-only password
 * (`hasPassword` reports stored state; the field is never pre-filled,
 * empty = unchanged) and POST EMAIL_TEST_PATH accepting the CURRENT form
 * values (unsaved allowed, merged over the saved ones server-side). */
const smtpSaved = ref<SmtpSettings>(emptySmtpSettings());
const smtpForm = ref<SmtpSettingsForm>(smtpFormFromSettings(emptySmtpSettings()));
const smtpLoading = ref(false);
const smtpLoadError = ref("");
const smtpSaving = ref(false);
const smtpErr = ref<Record<string, string>>({});
const smtpTestTo = ref("");
const smtpTestBusy = ref(false);
const smtpTestErr = ref("");
const smtpTestSentTo = ref("");
const smtpDirty = computed(() => smtpFormIsDirty(smtpForm.value, smtpSaved.value));
const SMTP_FIELD_ID: Record<string, string> = {
  host: "settings-email-host",
  port: "settings-email-port",
  username: "settings-email-username",
  password: "settings-email-password",
  fromAddress: "settings-email-from-address",
  fromName: "settings-email-from-name",
  encryption: "settings-email-encryption",
};

function clearSmtpError(field: string): void {
  if (smtpErr.value[field]) {
    const { [field]: _drop, ...rest } = smtpErr.value;
    smtpErr.value = rest;
  }
}

async function loadSmtpSettings(): Promise<boolean> {
  smtpLoading.value = true;
  smtpLoadError.value = "";
  try {
    const raw = await api<unknown>(SETUP_PATH);
    smtpSaved.value = normalizeSmtpSettings(raw);
    smtpForm.value = smtpFormFromSettings(smtpSaved.value);
    smtpErr.value = {};
    return true;
  } catch (e) {
    smtpLoadError.value = t("c.set.email.loadError", { error: errorText(e, t) });
    return false;
  } finally {
    smtpLoading.value = false;
  }
}

function discardSmtpSettings(): void {
  smtpForm.value = smtpFormFromSettings(smtpSaved.value);
  smtpErr.value = {};
  smtpTestErr.value = "";
  smtpTestSentTo.value = "";
}

function validateSmtpForm(): boolean {
  const next: Record<string, string> = {};
  if (smtpForm.value.fromAddress.trim() !== "" && !isValidEmailAddress(smtpForm.value.fromAddress)) {
    next.fromAddress = t("c.set.email.err.fromAddress");
  }
  if (!isValidSmtpPort(smtpForm.value.port)) {
    next.port = t("c.set.email.err.port");
  }
  smtpErr.value = next;
  return Object.keys(next).length === 0;
}

async function focusFirstSmtpError(): Promise<void> {
  await nextTick();
  const firstBad = SMTP_FIELD_ID[Object.keys(smtpErr.value)[0] ?? ""] ?? "settings-email-host";
  document.getElementById(firstBad)?.focus({ preventScroll: true });
}

async function saveSmtpSettings(): Promise<void> {
  if (!validateSmtpForm()) {
    await focusFirstSmtpError();
    return;
  }
  const body = buildSmtpSavePayload(smtpForm.value, smtpSaved.value);
  smtpSaving.value = true;
  try {
    await api(SETUP_PATH, { method: "PUT", body: JSON.stringify(body) });
    // Re-read the saved state (the PUT response shape is the setup payload);
    // if that read fails, fall back to the just-saved form values locally.
    if (!(await loadSmtpSettings())) {
      const typedPassword = smtpForm.value.password !== "";
      smtpSaved.value = normalizeSmtpSettings({
        host: smtpForm.value.host.trim(),
        port: smtpForm.value.port,
        username: smtpForm.value.username.trim(),
        fromAddress: smtpForm.value.fromAddress.trim(),
        fromName: smtpForm.value.fromName.trim(),
        encryption: smtpSaved.value.encryption !== undefined ? smtpForm.value.encryption : undefined,
        hasPassword: smtpSaved.value.hasPassword || typedPassword,
      });
      smtpForm.value = smtpFormFromSettings(smtpSaved.value);
      smtpLoadError.value = "";
    }
    showNotice(t("c.set.email.saved"));
  } catch (e) {
    const err = e as Error & { field?: string };
    if (err.field && SMTP_FIELD_ID[err.field]) {
      smtpErr.value = { ...smtpErr.value, [err.field]: t("c.setup.saveError", { error: errorText(e, t) }) };
      await focusFirstSmtpError();
    } else {
      showErrorNotice(t("c.setup.saveError", { error: errorText(e, t) }));
    }
  } finally {
    smtpSaving.value = false;
  }
}

async function sendSmtpTest(): Promise<void> {
  smtpTestErr.value = "";
  smtpTestSentTo.value = "";
  if (!validateSmtpForm()) {
    await focusFirstSmtpError();
    return;
  }
  const to = smtpTestTo.value.trim();
  if (!to || !isValidEmailAddress(to)) {
    smtpTestErr.value = to ? t("c.set.email.err.testToInvalid") : t("c.set.email.err.testTo");
    await nextTick();
    document.getElementById("settings-email-test-to")?.focus({ preventScroll: true });
    return;
  }
  smtpTestBusy.value = true;
  try {
    await api(EMAIL_TEST_PATH, {
      method: "POST",
      body: JSON.stringify(buildSmtpTestPayload(to, smtpForm.value, smtpSaved.value, lang.value)),
    });
    smtpTestSentTo.value = to;
  } catch (e) {
    smtpTestErr.value = t("c.set.email.testError", { error: errorText(e, t) });
  } finally {
    smtpTestBusy.value = false;
  }
}

/* ── Cuenta de administrador (solo standalone con cuenta local) ──
 * Visible only with a local standalone session: add-on mode shows
 * neither (HA ingress is the identity there — no fake change-password
 * or logout). `setupStatus.values` carries both facts from /setup:
 * `managedByAddon` false is standalone, `localAccountSet` true means
 * the local administrator account exists. */

const showLocalSessionControls = computed(() => {
  const v = setupStatus.value?.values;
  return !!v && !v.managedByAddon && v.localAccountSet === true;
});

const cpCurrent = ref("");
const cpNew = ref("");
const cpConfirm = ref("");
const cpBusy = ref(false);
const cpErrors = ref<Record<string, string>>({});

const CP_INPUT_ID: Record<string, string> = {
  currentPassword: "settings-current-password",
  newPassword: "settings-new-password",
  confirmPassword: "settings-confirm-password",
};

function clearCpError(field: string): void {
  if (cpErrors.value[field]) {
    const { [field]: _drop, ...rest } = cpErrors.value;
    cpErrors.value = rest;
  }
}

/** Disabled until every field is filled, like the login form. */
const cpValid = computed(() => cpCurrent.value !== "" && cpNew.value !== "" && cpConfirm.value !== "");

function validateChangePassword(): boolean {
  const next: Record<string, string> = {};
  if (cpCurrent.value === "") next.currentPassword = t("c.set.err.currentPassword");
  if (!isValidLocalPassword(cpNew.value)) next.newPassword = t("c.setup.err.localPassword");
  if (cpConfirm.value !== cpNew.value) next.confirmPassword = t("c.setup.err.localPasswordConfirm");
  cpErrors.value = next;
  return Object.keys(next).length === 0;
}

async function doChangePassword(): Promise<void> {
  if (!validateChangePassword()) {
    await nextTick();
    const firstBad = cpErrors.value.currentPassword
      ? CP_INPUT_ID.currentPassword
      : cpErrors.value.newPassword
        ? CP_INPUT_ID.newPassword
        : CP_INPUT_ID.confirmPassword;
    document.getElementById(firstBad)?.focus({ preventScroll: true });
    return;
  }
  dismissNotice();
  cpBusy.value = true;
  try {
    await api("/api/giltza/auth/change-password", {
      method: "POST",
      body: JSON.stringify({
        currentPassword: cpCurrent.value,
        newPassword: cpNew.value,
        confirmPassword: cpConfirm.value,
      }),
    });
    // The server rotated the session cookie (old one revoked), so
    // this browser simply keeps working — only the form resets.
    cpCurrent.value = "";
    cpNew.value = "";
    cpConfirm.value = "";
    cpErrors.value = {};
    cpOpen.value = false;
    showNotice(t("c.set.passwordChanged"));
  } catch (e) {
    const err = e as Error & { code?: string; field?: string };
    const fieldText: Record<string, string> = {
      currentPassword: t("c.set.err.currentPassword"),
      newPassword: t("c.setup.err.localPassword"),
      confirmPassword: t("c.setup.err.localPasswordConfirm"),
    };
    if (err.field && fieldText[err.field]) {
      cpErrors.value = { ...cpErrors.value, [err.field]: fieldText[err.field]! };
      await nextTick();
      document.getElementById(CP_INPUT_ID[err.field] ?? "")?.focus({ preventScroll: true });
    } else {
      showErrorNotice(errorText(e, t));
    }
  } finally {
    cpBusy.value = false;
  }
}

/** Server-side logout (durable revocation), then leave for /login with
 *  no dashboard data left on screen. */
const loggingOut = ref(false);

async function doLogout(): Promise<void> {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await api("/api/giltza/auth/logout", { method: "POST" });
  } catch (e) {
    loggingOut.value = false;
    showErrorNotice(errorText(e, t));
    return;
  }
  guests.value = [];
  devices.value = [];
  activity.value = [];
  status.value = null;
  setupStatus.value = null;
  loaded.value = false;
  window.location.href = apiUrl("/login");
}

/* ── Administrator passkeys + Pocket ID linking (Ajustes, standalone) ──
 * Passkeys: enrollment/revocation act immediately against
 * /api/giltza/auth/passkeys (admin session required server-side).
 * Pocket ID: config is saved through the Ajustes form above; LINKING is
 * a separate step-up (current password + Pocket ID sign-in) via
 * POST /auth/oidc/link, which returns the provider authorize URL. */

interface AdminPasskeyInfo {
  id: number;
  label: string | null;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

const adminPasskeys = ref<AdminPasskeyInfo[]>([]);
const pkLabel = ref("");
const pkPassword = ref("");
const pkBusy = ref(false);
const pkDeletingId = ref<number | null>(null);
const browserSupportsPasskey = computed(() => webauthnSupported());

async function loadAdminPasskeys(): Promise<void> {
  try {
    const r = await api<{ passkeys: AdminPasskeyInfo[] }>("/api/giltza/auth/passkeys");
    adminPasskeys.value = r.passkeys ?? [];
  } catch {
    adminPasskeys.value = [];
  }
}

async function doAddPasskey(): Promise<void> {
  dismissNotice();
  pkBusy.value = true;
  try {
    await registerAdminPasskey(pkLabel.value, pkPassword.value);
    pkLabel.value = "";
    await loadAdminPasskeys();
    showNotice(t("c.set.passkeyAdded"));
  } catch (e) {
    showErrorNotice(errorText(e, t));
  } finally {
    pkPassword.value = "";
    pkBusy.value = false;
  }
}

async function doRevokePasskey(id: number): Promise<void> {
  dismissNotice();
  pkDeletingId.value = id;
  try {
    await api(`/api/giltza/auth/passkeys/${id}`, { method: "DELETE" });
    adminPasskeys.value = adminPasskeys.value.filter((p) => p.id !== id);
    showNotice(t("c.set.passkeyRevoked"));
  } catch (e) {
    showErrorNotice(errorText(e, t));
  } finally {
    pkDeletingId.value = null;
  }
}

const oidcLinkPassword = ref("");
const oidcBusy = ref(false);
const oidcUnlinkBusy = ref(false);
const oidcLinkError = ref("");

async function doLinkPocketId(): Promise<void> {
  oidcLinkError.value = "";
  dismissNotice();
  if (!oidcLinkPassword.value) {
    oidcLinkError.value = t("c.set.err.currentPassword");
    return;
  }
  oidcBusy.value = true;
  try {
    const r = await api<{ authorizeUrl: string }>("/api/giltza/auth/oidc/link", {
      method: "POST",
      body: JSON.stringify({ currentPassword: oidcLinkPassword.value }),
    });
    oidcLinkPassword.value = "";
    window.location.href = r.authorizeUrl;
  } catch (e) {
    const err = e as Error & { field?: string };
    if (err.field === "currentPassword") oidcLinkError.value = errorText(e, t);
    else showErrorNotice(errorText(e, t));
  } finally {
    oidcBusy.value = false;
  }
}

async function doUnlinkPocketId(): Promise<void> {
  dismissNotice();
  oidcUnlinkBusy.value = true;
  try {
    await api("/api/giltza/auth/oidc/unlink", { method: "POST" });
    await loadSetup();
    prefillSettings();
    showNotice(t("c.set.oidcUnlinked"));
  } catch (e) {
    showErrorNotice(errorText(e, t));
  } finally {
    oidcUnlinkBusy.value = false;
  }
}

/* ── Standalone admin login (local Giltza account) ──
 * Normal path: username + password against the local account created in
 * the first-run wizard. The HA token is never asked here again. Two
 * one-time exceptions: a fresh install goes straight to the wizard (which
 * asks HA URL+token once and creates the account in the same save), and a
 * legacy install without a local account logs in once with its stored HA
 * token (`legacy-ha` mode) and then creates the local account. */

type AuthState = "checking" | "login" | "create-account" | "guest-home" | "ok";

/** Console route (`/`), ingress-prefixed via the `<base href>` when behind HA. */
function goToConsole(): void {
  window.location.href = apiUrl("/");
}

/* Public guest home (unauthenticated standalone `/`): same behaviour and
 * texts as the add-on direct-access landing in `pages/index.astro` — the
 * saved accesses are the `giltza.device.<slug>` keys in this browser's
 * localStorage, validated against the public guest-access endpoint.
 * Exactly one live access redirects straight to it; several are listed;
 * none shows the empty state. No admin endpoint is ever called here. */
const guestHomeLinks = ref<{ slug: string; name: string }[]>([]);
const guestHomeLoaded = ref(false);

async function loadGuestHome(): Promise<void> {
  const slugs: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf("giltza.device.") === 0 && localStorage.getItem(k)) {
        slugs.push(k.slice("giltza.device.".length));
      }
    }
  } catch {
    /* localStorage unavailable: fall through to the empty state. */
  }
  const rows = await Promise.all(
    slugs.map(async (slug) => {
      try {
        const r = await fetch(apiUrl(`/api/giltza/guests/${encodeURIComponent(slug)}/access`), { cache: "no-store" });
        if (!r.ok) return null;
        const d = (await r.json()) as { valid?: boolean; active?: boolean; guestName?: string };
        if (!d || !d.valid || !d.active) return null;
        return { slug, name: d.guestName || slug };
      } catch {
        return null;
      }
    }),
  );
  const alive = rows.filter((r): r is { slug: string; name: string } => !!r);
  if (alive.length === 1) {
    window.location.href = apiUrl(`/guest/${encodeURIComponent(alive[0]!.slug)}`);
    return;
  }
  guestHomeLinks.value = alive;
  guestHomeLoaded.value = true;
}

const authState = ref<AuthState>("checking");
const loginMode = ref<"local" | "legacy-ha">("local");
const loginUsername = ref("");
const loginPassword = ref("");
const loginHaToken = ref("");
const loginBusy = ref(false);
/* Extra sign-in buttons on /login (status-driven; both are optional
 * fallbacks next to the always-available password form). */
const oidcLoginAvailable = ref(false);
const passkeyLoginAvailable = ref(false);
const passkeyLoginBusy = ref(false);

const newUsername = ref("");
const newPassword = ref("");
const newPasswordConfirm = ref("");
const createBusy = ref(false);
const createErrors = ref<Record<string, string>>({});

async function checkAuth(): Promise<{ admin: boolean; needsLocalAccount: boolean; migrationSession: boolean }> {
  try {
    const s = await api<{ admin: boolean; needsLocalAccount?: boolean; migrationSession?: boolean; oidcLoginAvailable?: boolean; passkeyLoginAvailable?: boolean }>("/api/giltza/auth/status");
    oidcLoginAvailable.value = s.oidcLoginAvailable === true;
    passkeyLoginAvailable.value = s.passkeyLoginAvailable === true;
    return {
      admin: s.admin === true,
      needsLocalAccount: s.needsLocalAccount === true,
      migrationSession: s.migrationSession === true,
    };
  } catch {
    return { admin: false, needsLocalAccount: false, migrationSession: false };
  }
}

async function enterConsole(): Promise<void> {
  authState.value = "ok";
  await loadSetup();
  prefillSettings();
  if (showLocalSessionControls.value) void loadAdminPasskeys();
  // Standalone setup still incomplete (e.g. local account created in
  // wizard step 1 but HA not saved yet — the abandonment path): the
  // wizard owns the screen and dashboard data is NOT pulled behind it.
  // onSetupDone loads everything once setup completes. Add-on mode
  // (ingress session, wizard only asks for the public URL) is unchanged.
  const incompleteStandalone =
    !!setupStatus.value && !setupStatus.value.complete && setupStatus.value.values.managedByAddon === false;
  if (!incompleteStandalone) await loadAll();
}

const loginValid = computed(() =>
  loginMode.value === "legacy-ha"
    ? loginHaToken.value.trim() !== ""
    : loginUsername.value.trim() !== "" && loginPassword.value !== "",
);

async function doLogin(): Promise<void> {
  dismissNotice();
  loginBusy.value = true;
  try {
    const body =
      loginMode.value === "legacy-ha"
        ? { haToken: loginHaToken.value }
        : { username: loginUsername.value.trim(), password: loginPassword.value };
    const r = await api<{ ok: boolean; needsLocalAccount?: boolean }>("/api/giltza/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
    });
    loginPassword.value = "";
    loginHaToken.value = "";
    if (r.needsLocalAccount === true) {
      // Legacy migration: the session proves HA ownership; the local
      // account must be created before the console opens.
      authState.value = "create-account";
      return;
    }
    // From `/login` the session hands over to the console route; the
    // console entry itself only reaches enterConsole with a session from
    // an older flow (the login form no longer renders at `/`).
    if (isLoginEntry) {
      goToConsole();
      return;
    }
    await enterConsole();
  } catch (e) {
    showNotice(errorText(e, t), "error");
  } finally {
    loginBusy.value = false;
  }
}

/** Discoverable passkey sign-in from /login (the server mints the
 *  ordinary session cookie; success hands over exactly like doLogin). */
async function doPasskeyLogin(): Promise<void> {
  dismissNotice();
  passkeyLoginBusy.value = true;
  try {
    await authenticateAdminPasskey();
    if (isLoginEntry) {
      goToConsole();
      return;
    }
    await enterConsole();
  } catch (e) {
    showNotice(errorText(e, t), "error");
  } finally {
    passkeyLoginBusy.value = false;
  }
}

const createValid = computed(
  () =>
    isValidLocalUsername(newUsername.value) &&
    isValidLocalPassword(newPassword.value) &&
    newPasswordConfirm.value === newPassword.value &&
    newPassword.value !== "",
);

async function doCreateLocalAccount(): Promise<void> {
  const errs: Record<string, string> = {};
  if (!isValidLocalUsername(newUsername.value)) errs.localUsername = t("c.setup.err.localUsername");
  if (!isValidLocalPassword(newPassword.value)) errs.localPassword = t("c.setup.err.localPassword");
  if (newPasswordConfirm.value !== newPassword.value) errs.localPasswordConfirm = t("c.setup.err.localPasswordConfirm");
  createErrors.value = errs;
  if (Object.keys(errs).length > 0) return;
  dismissNotice();
  createBusy.value = true;
  try {
    await api("/api/giltza/auth/create-local-account", {
      method: "POST",
      body: JSON.stringify({ username: newUsername.value.trim(), password: newPassword.value }),
    });
    newPassword.value = "";
    newPasswordConfirm.value = "";
    createErrors.value = {};
    if (isLoginEntry) {
      goToConsole();
      return;
    }
    await enterConsole();
  } catch (e) {
    const err = e as Error & { field?: string };
    if (err.field) createErrors.value = { ...createErrors.value, [err.field]: errorText(e, t) };
    else showNotice(errorText(e, t), "error");
  } finally {
    createBusy.value = false;
  }
}

async function loadAll(): Promise<void> {
  try {
    await Promise.all([loadDevices(), loadGuests(), loadActivity(), loadStatus(), loadOpenRequests(true)]);
    loadingError.value = false;
  } catch {
    loadingError.value = true;
    showNotice(t("c.n.loadError"), "error");
  } finally {
    loaded.value = true;
    void refreshPublicHealth();
  }
}

function onSetupDone(): void {
  // The wizard never renders on the login entry (a virgin install is sent
  // to `/` first); if it ever finishes there, hand over to the console.
  if (isLoginEntry) {
    goToConsole();
    return;
  }
  if (setupStatus.value) setupStatus.value.complete = true;
  setupForceOpen.value = false;
  void loadStatus().catch(() => {});
  void refreshPublicHealth();
  void loadSetup().then(() => prefillSettings());
  // Fresh standalone: the wizard save just issued the session, so the
  // console data can (and must) load now.
  void loadAll();
}

/** A07: wizard post-save «add first door» — close wizard, go to Devices and
 *  open discovery (same startDiscovery entry point as the Devices view). */
function onSetupAddFirstDoor(): void {
  onSetupDone();
  setViewAndTop("dispositivos");
  void startDiscovery();
}

onMounted(async () => {
  try {
    sidebarCollapsed.value = localStorage.getItem("giltza.sidebarCollapsed") === "1";
  } catch { /* ignore */ }
  // Pocket ID round-trip outcomes land here (?authError= / ?oidcLinked=1):
  // surface them once, then scrub the query so a refresh stays clean.
  try {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get("authError");
    if (authError === "oidc_failed") showNotice(t("c.auth.oidcFailed"), "error");
    else if (authError === "oidc_link_failed") showNotice(t("c.auth.oidcLinkFailed"), "error");
    if (params.get("oidcLinked") === "1") showNotice(t("c.set.oidcLinkedOk"));
    if (authError || params.get("oidcLinked") === "1") {
      window.history.replaceState(null, "", window.location.pathname);
    }
  } catch { /* ignore */ }
  await loadSetup();
  prefillSettings();
  const { admin, needsLocalAccount, migrationSession } = await checkAuth();
  const values = setupStatus.value?.values;
  // Fresh standalone install: no HA config anywhere and no local account.
  // The wizard is public and is the ONLY place HA URL+token are asked
  // (its save also creates the local account and issues the session), so
  // skip the login gate entirely and show the wizard over the console.
  const freshStandalone =
    !!setupStatus.value &&
    !setupStatus.value.complete &&
    !!values &&
    !values.managedByAddon &&
    values.localAccountSet === false &&
    !values.haTokenSet &&
    !values.haUrl;
  if (admin && needsLocalAccount) {
    // Legacy install with a live session: keep the session, but the local
    // account must be created once before the console opens.
    authState.value = "create-account";
  } else if (!admin && migrationSession) {
    // Scoped migration session from an earlier HA-token login in this
    // browser: go straight back to creating the account (valid 10 min),
    // without asking for the HA token again.
    authState.value = "create-account";
  } else if (admin) {
    // Already signed in: `/login` hands over to the console route, the
    // console entry opens the dashboard (wizard first when setup is
    // incomplete — see enterConsole).
    if (isLoginEntry) goToConsole();
    else await enterConsole();
  } else if (freshStandalone) {
    // Virgin install: the wizard is the first step, at the console route.
    // A direct hit on `/login` is sent there so there is exactly one
    // wizard home and no loop (the wizard at `/` does not bounce back).
    if (isLoginEntry) goToConsole();
    else authState.value = "ok";
    // Console data loads when the wizard finishes (onSetupDone): until
    // the save issues the session every admin API would 403.
  } else if (isLoginEntry) {
    // Legacy install without a session: one-time HA-token login (the URL
    // is already stored and only shown), then create the local account.
    // Installed: local username/password. Both live at `/login` only.
    loginMode.value = needsLocalAccount ? "legacy-ha" : "local";
    authState.value = "login";
  } else {
    // Unauthenticated at `/` (standalone): the public guest home, exactly
    // like the add-on direct-access landing — saved accesses from this
    // browser's localStorage, no dashboard data, no login form. The
    // administrator sign-in is one click away in the home header.
    authState.value = "guest-home";
    await loadGuestHome();
  }
});

function guestActive(g: Guest): boolean {
  return Boolean(g.active) && g.valid;
}

/** A06: pill meta for a guest (server accessStatus, never the raw code;
 *  pre-A06 payloads fall back inside resolveAccessStatus). */
function guestStatusMeta(g: Guest) {
  return ACCESS_STATUS_META[resolveAccessStatus(g)];
}

function guestIsTerminal(g: Guest): boolean {
  return isAccessTerminal(resolveAccessStatus(g));
}

const visibleGuests = computed(() =>
  guests.value.filter((guest) => {
    const matchesSearch = guest.name.toLowerCase().includes(query.value.toLowerCase());
    // A06 filter mapping: Activos = only vigente; Revocados = revocado +
    // caducado (programado/fuera_de_horario stay out of Revocados).
    const matchesFilter = matchesAccessFilter(resolveAccessStatus(guest), filter.value);
    return matchesSearch && matchesFilter;
  }),
);

/* Paginación cliente de la tabla de accesos (10/página): con 100+ personas
 * la tabla completa hacía la vista inmanejable. Reset al buscar/filtrar. */
const accessPageSize = ref(10);
const accessPage = ref(1);
const accessPages = computed(() => Math.max(1, Math.ceil(visibleGuests.value.length / accessPageSize.value)));
const currentAccessPage = computed(() => Math.min(accessPage.value, accessPages.value));
const pagedGuests = computed(() =>
  visibleGuests.value.slice((currentAccessPage.value - 1) * accessPageSize.value, currentAccessPage.value * accessPageSize.value),
);
watch([query, filter], () => {
  accessPage.value = 1;
});

/* Paginación de dispositivos vinculados en el editor (5/página, como el prototipo). */
const BOUND_PAGE = 5;
const boundPage = ref(1);
const boundPages = computed(() => Math.max(1, Math.ceil((bindInfo.value?.devices.length ?? 0) / BOUND_PAGE)));
const currentBoundPage = computed(() => Math.min(boundPage.value, boundPages.value));
const pagedBoundDevices = computed(() =>
  (bindInfo.value?.devices ?? []).slice((currentBoundPage.value - 1) * BOUND_PAGE, currentBoundPage.value * BOUND_PAGE),
);
watch(bindInfo, () => {
  boundPage.value = 1;
});

/* Inicio: aperturas (solo éxitos) de los últimos 7 días desde la actividad cargada. */
// Home chart (Lovelable): last-7-days successful openings split by device —
// `top` is the most-used device in the period, `other` every remaining device.
function chartDayKeys(): Array<{ key: string; label: string }> {
  const now = new Date();
  const days: Array<{ key: string; label: string }> = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    days.push({
      key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      label: weekdayLabels.value[(d.getDay() + 6) % 7] ?? "",
    });
  }
  return days;
}
function topEntityInPeriod(): string | null {
  const keys = chartDayKeys().map((d) => d.key);
  const counts = new Map<string, number>();
  for (const a of activity.value) {
    if (!Boolean(a.success) || !a.createdAt || !keys.some((k) => a.createdAt.startsWith(k))) continue;
    counts.set(a.entityId, (counts.get(a.entityId) ?? 0) + 1);
  }
  let topId: string | null = null;
  let topN = 0;
  for (const [id, n] of counts) {
    if (n > topN) {
      topN = n;
      topId = id;
    }
  }
  return topId;
}
const chartTopDeviceName = computed(() => {
  const id = topEntityInPeriod();
  if (id) {
    return activity.value.find((a) => a.entityId === id && a.doorName)?.doorName ?? devices.value.find((d) => d.entity_id === id)?.name ?? id;
  }
  return devices.value[0]?.name ?? t("c.title.devices");
});
const weekBars = computed(() => {
  const topId = topEntityInPeriod();
  return chartDayKeys().map(({ key, label }) => {
    const dayEvents = activity.value.filter((a) => Boolean(a.success) && a.createdAt?.startsWith(key));
    const top = topId ? dayEvents.filter((a) => a.entityId === topId).length : 0;
    return { label, top, other: dayEvents.length - top, n: dayEvents.length };
  });
});
/** Y axis with the Lovable 5-tick layout, scaled honestly from the real data. */
const chartAxisMax = computed(() => Math.max(10, Math.ceil(Math.max(0, ...weekBars.value.flatMap((b) => [b.top, b.other])) / 10) * 10));
const chartTicks = computed(() => [1, 0.75, 0.5, 0.25, 0].map((f) => Math.round(chartAxisMax.value * f)));

/** Título corto para «Actividad reciente» del Inicio: quién abrió qué,
 * con el nombre visible de la puerta (nunca el entity_id crudo si hay nombre). */
function recentTitle(e: ActivityItem): string {
  const door = e.doorName ?? devices.value.find((d) => d.entity_id === e.entityId)?.name ?? e.entityId;
  return e.success ? t("c.m.openedBy", { name: e.guestName, door }) : t("c.m.failedBy", { name: e.guestName, door });
}

/* Paginación cliente de la tabla de dispositivos (10/página). */
const devicesPageSize = ref(10);
const devicesPage = ref(1);
const devicesPages = computed(() => Math.max(1, Math.ceil(devices.value.length / devicesPageSize.value)));
const currentDevicesPage = computed(() => Math.min(devicesPage.value, devicesPages.value));
const pagedDevices = computed(() =>
  devices.value.slice((currentDevicesPage.value - 1) * devicesPageSize.value, currentDevicesPage.value * devicesPageSize.value),
);

function initialsOf(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).map((p) => p[0]).join("");
  return (parts.slice(0, 2) || "?").toUpperCase();
}

function colorOf(slug: string): string {
  const colors = ["blue", "sand", "green", "plum"];
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length] ?? "blue";
}

function deviceName(id: number | string): string {
  const found = devices.value.find((d) => d.id === Number(id));
  return found?.name ?? String(id);
}

function expiryPresetForCustom(): string {
  if (schedule.value.mode === "once") {
    return `${schedule.value.endDate} ${schedule.value.endTime}:00`;
  }
  if (schedule.value.endDate) {
    return `${schedule.value.endDate} 23:59:59`;
  }
  return formatDbDatetime(new Date(Date.now() + 365 * 24 * 60 * 60 * 1000));
}

function resetGeo(): void {
  geoEnabled.value = false;
  geoLat.value = "";
  geoLng.value = "";
  geoRadius.value = "100";
}

function resetForm(): void {
  closeAdvSections();
  formDeviceQuery.value = "";
  name.value = "";
  guestEmail.value = "";
  relation.value = "Visita";
  expires.value = "24h";
  schedule.value = initialSchedule();
  selectedDevices.value = devices.value.length === 1 ? [devices.value[0]!.id] : [];
  entityLimits.value = {};
  entityResets.value = {};
  editingSlug.value = null;
  allowMulti.value = false;
  requirePasskey.value = false;
  requirePasskeyToOpen.value = true;
  requireApproval.value = false;
  approvalNotifyServices.value = [];
  approvalNotifyManual.value = "";
  multiPassword.value = "";
  multiPasswordConfirm.value = "";
  showMultiPw.value = false;
  formErrs.value = {};
  resetGeo();
}

function openCreate(): void {
  if (showForm.value && !isEditing.value) {
    requestCloseForm();
    return;
  }
  formReturnTo = currentInvoker();
  resetForm();
  void fetchNotifyServices();
  formSnapshot.value = formStateSnapshot();
  showForm.value = true;
}

function openEdit(person: Guest): void {
  closeAdvSections();
  formDeviceQuery.value = "";
  formReturnTo = currentInvoker();
  closeMenu();
  name.value = person.name;
  guestEmail.value = person.email ?? "";
  relation.value = person.relation;
  expires.value = (person.expiryPreset ?? "permanent") as ExpiryPreset;
  selectedDevices.value = person.entities.map((e) => e.id);
  schedule.value = person.schedule ? { ...initialSchedule(), ...person.schedule } : initialSchedule();
  editingSlug.value = person.slug;
  entityLimits.value = {};
  entityResets.value = {};
  for (const e of person.entities) {
    if (typeof e.maxUses === "number" && Number.isInteger(e.maxUses) && e.maxUses >= 1) {
      entityLimits.value[e.id] = String(e.maxUses);
      if (e.resetPolicy === "daily" || e.resetPolicy === "weekly") {
        entityResets.value[e.id] = e.resetPolicy;
      }
    }
  }
  bindInfo.value = null;
  allowMulti.value = Boolean(person.allowMultiDevice);
  requirePasskey.value = Boolean(person.requirePasskey);
  if (requirePasskey.value) allowMulti.value = false;
  requirePasskeyToOpen.value = person.requirePasskeyToOpen === undefined ? Boolean(person.requirePasskey) : Boolean(person.requirePasskeyToOpen);
  requireApproval.value = Boolean(person.requireApproval);
  approvalNotifyServices.value = person.approvalNotifyServices?.length
    ? [...person.approvalNotifyServices]
    : person.approvalNotifyService
      ? [person.approvalNotifyService]
      : [];
  approvalNotifyManual.value = "";
  multiPassword.value = "";
  multiPasswordConfirm.value = "";
  showMultiPw.value = false;
  if (person.hasGeo && typeof person.geoLat === "number" && typeof person.geoLng === "number") {
    geoEnabled.value = true;
    geoLat.value = String(person.geoLat);
    geoLng.value = String(person.geoLng);
    geoRadius.value = String(person.geoRadiusM ?? 100);
  } else {
    geoEnabled.value = false;
    geoLat.value = "";
    geoLng.value = "";
    geoRadius.value = "100";
  }
  formSnapshot.value = formStateSnapshot();
  showForm.value = true;
  void fetchNotifyServices();
  void refreshBindInfo(person.slug);
}

/** A10: duplicate — preload a CREATE form (editingSlug stays null) with the
 *  source guest's doors, per-entity limits/resets, relation, expiry+schedule
 *  and geo. Name, email and multi password start empty (password is re-required on
 *  create by multiPasswordNeedsValue); no device binding is inherited and
 *  the source guest is left untouched. */
function openDuplicate(person: Guest): void {
  closeAdvSections();
  formDeviceQuery.value = "";
  formReturnTo = currentInvoker();
  closeMenu();
  name.value = "";
  // Like the name/password, the recipient is not inherited on duplicate:
  // the new access must name its own email (required field).
  guestEmail.value = "";
  relation.value = person.relation;
  expires.value = (person.expiryPreset ?? "permanent") as ExpiryPreset;
  selectedDevices.value = person.entities.map((e) => e.id);
  schedule.value = person.schedule
    ? { ...initialSchedule(), ...person.schedule, days: [...(person.schedule.days ?? [])] }
    : initialSchedule();
  editingSlug.value = null;
  entityLimits.value = {};
  entityResets.value = {};
  for (const e of person.entities) {
    if (typeof e.maxUses === "number" && Number.isInteger(e.maxUses) && e.maxUses >= 1) {
      entityLimits.value[e.id] = String(e.maxUses);
      if (e.resetPolicy === "daily" || e.resetPolicy === "weekly") {
        entityResets.value[e.id] = e.resetPolicy;
      }
    }
  }
  bindInfo.value = null;
  allowMulti.value = Boolean(person.allowMultiDevice);
  requirePasskey.value = Boolean(person.requirePasskey);
  if (requirePasskey.value) allowMulti.value = false;
  requirePasskeyToOpen.value = person.requirePasskeyToOpen === undefined ? Boolean(person.requirePasskey) : Boolean(person.requirePasskeyToOpen);
  requireApproval.value = Boolean(person.requireApproval);
  approvalNotifyServices.value = person.approvalNotifyServices?.length
    ? [...person.approvalNotifyServices]
    : person.approvalNotifyService
      ? [person.approvalNotifyService]
      : [];
  approvalNotifyManual.value = "";
  multiPassword.value = "";
  multiPasswordConfirm.value = "";
  showMultiPw.value = false;
  formErrs.value = {};
  if (person.hasGeo && typeof person.geoLat === "number" && typeof person.geoLng === "number") {
    geoEnabled.value = true;
    geoLat.value = String(person.geoLat);
    geoLng.value = String(person.geoLng);
    geoRadius.value = String(person.geoRadiusM ?? 100);
  } else {
    geoEnabled.value = false;
    geoLat.value = "";
    geoLng.value = "";
    geoRadius.value = "100";
  }
  // T3: snapshot inicial como openCreate/openEdit — sin esto, el estado
  // precargado divergía de un snapshot viejo y Escape pedía descartar
  // cambios sin haber tocado nada.
  formSnapshot.value = formStateSnapshot();
  showForm.value = true;
  // Name input carries autofocus and mounts with the dialog; focus is there.
}

async function refreshBindInfo(slug: string): Promise<void> {
  try {
    const data = await api<{ count: number; firstBoundAt: string | null; devices: BoundDevice[]; credentials?: BoundCredential[] }>(
      `/api/giltza/guests/${encodeURIComponent(slug)}/devices`,
    );
    bindInfo.value = {
      ...data,
      devices: Array.isArray(data.devices) ? data.devices : [],
      credentials: Array.isArray(data.credentials) ? data.credentials : [],
    };
  } catch {
    bindInfo.value = null;
  }
}

/** Abre edición y baja hasta la sección de dispositivos vinculados. */
async function openEditDevices(person: Guest): Promise<void> {
  openEdit(person);
  await nextTick();
  boundSectionRef.value?.scrollIntoView({ behavior: smoothBehavior(), block: "start" });
}

function closeConfirm(): void {
  if (confirmBusy.value) return;
  confirmDialog.value = null;
}

async function runConfirm(): Promise<void> {
  const current = confirmDialog.value;
  if (!current || confirmBusy.value) return;
  confirmBusy.value = true;
  try {
    await current.run();
  } finally {
    confirmBusy.value = false;
    confirmDialog.value = null;
  }
}

/* Row menu (portal DropdownMenu): only focus-return helpers remain here. */
let lastMenuTrigger: HTMLElement | null = null;

function closeMenu(): void {
  openMenuSlug.value = null;
}

function focusMenuTrigger(slug: string): void {
  const escaped = typeof CSS !== "undefined" ? CSS.escape(slug) : slug;
  const el = document.querySelector<HTMLElement>(`[data-menu-trigger="${escaped}"]`) ?? lastMenuTrigger;
  if (el && document.contains(el)) el.focus({ preventScroll: true });
}

async function unlinkDevice(): Promise<void> {
  const slug = editingSlug.value;
  if (!slug || confirmDialog.value) return;
  confirmReturnTo = currentInvoker();
  const displayName = name.value.trim() || t("c.people.title");
  confirmDialog.value = {
    title: t("c.confirm.unlinkTitle"),
    body: t("c.form.unlinkConfirm", { name: displayName }),
    confirmLabel: t("c.confirm.unlinkAction"),
    run: async () => {
      try {
        await api(`/api/giltza/guests/${encodeURIComponent(slug)}/devices`, { method: "DELETE" });
        await refreshBindInfo(slug);
        showNotice(t("c.n.deviceUnbound"), "success");
      } catch (e) {
        showNotice(t("c.n.unlinkError", { error: errorText(e, t) }), "error");
      }
    },
  };
}

/** Revoke ONE passkey credential (lost authenticator) without unlinking the rest. */
async function revokeCredential(credentialId: string): Promise<void> {
  const slug = editingSlug.value;
  if (!slug || confirmDialog.value) return;
  confirmReturnTo = currentInvoker();
  confirmDialog.value = {
    title: t("c.confirm.revokePasskeyTitle"),
    body: t("c.form.revokePasskeyConfirm"),
    confirmLabel: t("c.confirm.revokePasskeyAction"),
    danger: true,
    run: async () => {
      try {
        await api(`/api/giltza/guests/${encodeURIComponent(slug)}/credentials`, {
          method: "DELETE",
          body: JSON.stringify({ credentialId }),
        });
        await refreshBindInfo(slug);
        showNotice(t("c.n.passkeyRevoked"), "success");
      } catch (e) {
        showNotice(t("c.n.revokePasskeyError", { error: errorText(e, t) }), "error");
      }
    },
  };
}

/**
 * Close path for Escape / outside click / Cancelar / toggle (A04): a dirty
 * form asks for confirmation (reusing the alertdialog) before losing
 * changes; a clean form closes directly. Saved forms bypass this via
 * cancelForm() itself.
 */
function requestCloseForm(): void {
  if (!showForm.value) return;
  if (!formDirty.value) {
    cancelForm();
    return;
  }
  if (confirmDialog.value) return;
  confirmReturnTo = currentInvoker();
  confirmDialog.value = {
    title: t("c.confirm.discardTitle"),
    body: t("c.confirm.discardBody"),
    confirmLabel: t("c.confirm.discardAction"),
    danger: true,
    run: async () => {
      cancelForm();
    },
  };
}

function cancelForm(): void {
  showForm.value = false;
  entityLimits.value = {};
  entityResets.value = {};
  editingSlug.value = null;
  bindInfo.value = null;
  allowMulti.value = false;
  requirePasskey.value = false;
  requirePasskeyToOpen.value = true;
  requireApproval.value = false;
  approvalNotifyServices.value = [];
  approvalNotifyManual.value = "";
  multiPassword.value = "";
  multiPasswordConfirm.value = "";
  showMultiPw.value = false;
  formErrs.value = {};
  resetGeo();
}

/** A07 (minimum viable): is there anything typed in the form that leaving
 *  for Devices would lose? Full dirty/discard guard is A04 (Accessibility). */
function formHasUnsavedChanges(): boolean {
  return (
    name.value.trim() !== "" ||
    relation.value !== "Visita" ||
    expires.value !== "24h" ||
    allowMulti.value ||
    requirePasskey.value ||
    (requirePasskey.value && !requirePasskeyToOpen.value) ||
    requireApproval.value ||
    approvalNotifyServices.value.length > 0 ||
    approvalNotifyManual.value.trim() !== "" ||
    geoEnabled.value ||
    multiPassword.value !== "" ||
    multiPasswordConfirm.value !== "" ||
    selectedDevices.value.length > 0 ||
    Object.keys(entityLimits.value).length > 0 ||
    Object.keys(entityResets.value).length > 0
  );
}

/** A07: no devices yet — CTA from the form to Devices/discovery. Warns first
 *  when there are unsaved changes, navigates directly otherwise. */
function goAddDeviceFromForm(): void {
  if (confirmDialog.value) return;
  const navigate = (): void => {
    setViewAndTop("dispositivos");
    void startDiscovery();
  };
  if (!formHasUnsavedChanges()) {
    navigate();
    return;
  }
  confirmDialog.value = {
    title: t("c.form.addDeviceTitle"),
    body: t("c.form.addDeviceConfirm"),
    confirmLabel: t("c.dev.add"),
    run: async () => {
      navigate();
    },
  };
}

function geoValues(): { lat: number; lng: number; r: number } | null {
  // lib/geo-values: vacío ≠ 0 (sin punto fijado no se crea el acceso en
  // 0,0) y coerción String() para valores number|string (T1/T4).
  return parseGeoValues(geoLat.value, geoLng.value, geoRadius.value);
}

// Mapa (mapcn-vue): click/drag mueve el marcador; el círculo muestra el radio.
/** Switch de puerta (prototipo): misma semántica que el checkbox anterior —
 * deseleccionar borra límite/reset y su error para que no resuciten. */
function toggleDoor(id: number, on: boolean): void {
  selectedDevices.value = on ? [...selectedDevices.value, id] : selectedDevices.value.filter((x) => x !== id);
  clearFormErr("devices");
  if (on) {
    // The expanded limits grow the card downward inside the panel's own
    // scroll flow (the device list no longer has a nested scrollport that
    // clipped the card): keep the card header (name + switch) revealed in
    // the outer panel. block:"nearest" is a no-op when already visible.
    void nextTick(() => {
      document.querySelector(`[data-device-card="${id}"] .device-choice`)?.scrollIntoView({ behavior: smoothBehavior(), block: "nearest" });
    });
  }
  if (!on) {
    delete entityLimits.value[id];
    delete entityResets.value[id];
    clearFormErr("limit-" + id);
  }
}

/** Caducidad personalizada como datetime-local único (prototipo), derivada
 * del horario: mismo modelo (endDate+endTime) que usa expiryPresetForCustom. */
const customUntil = computed({
  get: () => (schedule.value.endDate ? `${schedule.value.endDate}T${schedule.value.endTime || "23:59"}` : ""),
  set: (v: string) => {
    const [d, tm] = (v || "").split("T");
    schedule.value = { ...schedule.value, endDate: d || "", endTime: tm || "" };
    clearFormErr("range");
  },
});

function locateMe(): void {
  navigator.geolocation.getCurrentPosition(
    (pos) => onGeoPick({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
    () => showErrorNotice(t("c.form.geoLocateError")),
  );
}

function onGeoPick(p: { lat: number; lng: number }): void {
  geoLat.value = String(p.lat);
  geoLng.value = String(p.lng);
}

/** entityLimits payload: { id: maxUses } omitting unlimited entries. Null = explicit unlimited. */
function entityLimitsPayload(): Record<number, number | null> {
  const out: Record<number, number | null> = {};
  for (const id of selectedDevices.value) {
    const raw = String(entityLimits.value[id] ?? "").trim();
    if (raw === "") continue;
    out[id] = Number(raw);
  }
  return out;
}

/** entityResets payload: { id: "daily" | "weekly" } only for limited entries. */
function entityResetsPayload(): Record<number, string> {
  const out: Record<number, string> = {};
  for (const id of selectedDevices.value) {
    const rawLimit = String(entityLimits.value[id] ?? "").trim();
    if (rawLimit === "") continue;
    const raw = entityResets.value[id];
    if (raw === "daily" || raw === "weekly") out[id] = raw;
  }
  return out;
}

function validateForm(): boolean {
  // Every failure is a field error (formErrs + firstInvalidField for focus),
  // never a bare toast: the message sits next to its field/group with
  // id + aria-describedby + aria-invalid (A04).
  // T9: se acumulan TODOS los errores por campo (antes: retorno temprano
  // con solo el primero); firstInvalidField conserva la prioridad de
  // comprobación anterior y la cabecera enlazada se deriva de formErrs.
  // El nombre vacío sigue cortando (el botón Crear está deshabilitado
  // sin nombre, así que ni siquiera es alcanzable por la UI).
  formErrs.value = {};
  firstInvalidField.value = null;
  if (!name.value.trim()) {
    firstInvalidField.value = "guest-name-input";
    return false;
  }
  const errs: Record<string, string> = {};
  const markFirst = (fieldId: string): void => {
    if (!firstInvalidField.value) firstInvalidField.value = fieldId;
  };
  if (selectedDevices.value.length === 0) {
    errs.devices = t("c.n.needDevice");
    markFirst("guest-devices");
  }
  if (!guestEmail.value.trim()) {
    errs.email = t("c.form.emailRequired");
    markFirst("guest-email-input");
  } else if (!isValidEmailAddress(guestEmail.value)) {
    errs.email = t("c.form.emailInvalid");
    markFirst("guest-email-input");
  }
  for (const id of selectedDevices.value) {
    // El v-model del input number puede dejar un number (no solo string):
    // coaccionar antes del trim o revienta fuera del try y el guardado
    // muere en silencio con el dialog abierto.
    const raw = String(entityLimits.value[id] ?? "").trim();
    if (raw !== "" && (!/^\d+$/.test(raw) || Number(raw) < 1)) {
      errs[`limit-${id}`] = t("c.n.badLimit");
      markFirst(`guest-limit-${id}`);
    }
  }
  if (geoEnabled.value && !geoValues()) {
    errs.geo = t("c.n.badGeo");
    // Error asociado al campo vacío (lat primero; 0 explícito no es vacío).
    markFirst(firstEmptyGeoField(geoLat.value, geoLng.value) === "lng" ? "guest-geo-lng" : "guest-geo-lat");
  }
  if (allowMulti.value && !requirePasskey.value) {
    if (multiPasswordNeedsValue.value || multiPassword.value !== "" || multiPasswordConfirm.value !== "") {
      if (!isStrongGuestPassword(multiPassword.value)) {
        errs.password = t("c.n.weakPassword");
        markFirst("guest-multi-password");
      }
      if (multiPassword.value !== multiPasswordConfirm.value) {
        errs.passwordConfirm = t("c.n.passwordMismatch");
        markFirst("guest-multi-password-confirm");
      }
    }
  }
  if (
    expires.value === "custom" &&
    schedule.value.mode === "once" &&
    new Date(`${schedule.value.endDate}T${schedule.value.endTime}`) <=
      new Date(`${schedule.value.startDate}T${schedule.value.startTime}`)
  ) {
    errs.range = t("c.n.badRange");
    markFirst("guest-sch-end-date");
  }
  if (expires.value === "custom" && ["weekdays", "custom"].includes(schedule.value.mode) && schedule.value.days.length === 0) {
    errs.days = t("c.n.needDays");
    markFirst("guest-sch-days");
  }
  if (requireApproval.value) {
    const targets = approvalNotifyEffectiveList.value;
    const badTarget = targets.find((target) => !/^[a-z0-9_]+\/[a-z0-9_]+$/i.test(target.trim()));
    if (badTarget !== undefined || targets.length > APPROVAL_NOTIFY_MAX) {
      errs.approvalNotify = t("c.form.approvalNotifyInvalid");
      markFirst("guest-approval-notify");
    }
  }
  formErrs.value = errs;
  return Object.keys(errs).length === 0;
}

async function createPerson() {
  let valid = false;
  try {
    valid = validateForm();
  } catch (e) {
    showErrorNotice(t("c.n.createError", { error: errorText(e, t) }));
    return;
  }
  if (!valid) {
    void focusFirstInvalidField();
    return;
  }
  try {
    const geo = geoEnabled.value ? geoValues() : null;
    const created = await api<Guest>("/api/giltza/guests", {
      method: "POST",
      body: JSON.stringify({
        name: name.value.trim(),
        email: guestEmail.value.trim(),
        emailLocale: lang.value,
        relation: relation.value,
        expiryPreset: expires.value,
        ...(expires.value === "custom" ? { expiresAt: expiryPresetForCustom() } : {}),
        schedule: expires.value === "custom" ? { ...schedule.value, days: [...schedule.value.days] } : null,
        entityIds: [...selectedDevices.value],
        entityLimits: entityLimitsPayload(),
        entityResets: entityResetsPayload(),
        allowMultiDevice: allowMulti.value && !requirePasskey.value,
        requirePasskey: requirePasskey.value,
        requirePasskeyToOpen: requirePasskey.value && requirePasskeyToOpen.value,
        requireApproval: requireApproval.value,
        approvalNotifyServices: requireApproval.value ? [...approvalNotifyEffectiveList.value] : [],
        approvalNotifyService: requireApproval.value ? (approvalNotifyEffectiveList.value[0] ?? null) : null,
        ...(allowMulti.value && !requirePasskey.value ? { password: multiPassword.value } : {}),
        ...(geo
          ? { geoLat: geo.lat, geoLng: geo.lng, geoRadiusM: geo.r }
          : {}),
        ...(customSlugInput.value.trim() ? { customSlug: customSlugInput.value.trim() } : {}),
      }),
    });
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    // No toast / QR auto-open: the non-dismissable waiting modal supervises
    // the first-device bind inside its 5-minute window. Its back button
    // lands here in edit mode with the form intact; success closes the form.
    editingSlug.value = created.slug;
    startBindWait(created);
  } catch (e) {
    showNotice(t("c.n.createError", { error: errorText(e, t) }), "error");
  }
}

async function updatePerson() {
  const slug = editingSlug.value;
  if (!slug) return;
  let valid = false;
  try {
    valid = validateForm();
  } catch (e) {
    showErrorNotice(t("c.n.updateError", { error: errorText(e, t) }));
    return;
  }
  if (!valid) {
    void focusFirstInvalidField();
    return;
  }
  try {
    const body: Record<string, unknown> = {
      name: name.value.trim(),
      email: guestEmail.value.trim(),
      emailLocale: lang.value,
      relation: relation.value,
      expiryPreset: expires.value,
      ...(expires.value === "custom" ? { expiresAt: expiryPresetForCustom() } : {}),
      schedule: expires.value === "custom" ? { ...schedule.value, days: [...schedule.value.days] } : null,
      entityIds: [...selectedDevices.value],
      entityLimits: entityLimitsPayload(),
      entityResets: entityResetsPayload(),
      allowMultiDevice: allowMulti.value && !requirePasskey.value,
      requirePasskey: requirePasskey.value,
      requirePasskeyToOpen: requirePasskey.value && requirePasskeyToOpen.value,
      requireApproval: requireApproval.value,
      approvalNotifyServices: requireApproval.value ? [...approvalNotifyEffectiveList.value] : [],
      approvalNotifyService: requireApproval.value ? (approvalNotifyEffectiveList.value[0] ?? null) : null,
    };
    if (allowMulti.value && !requirePasskey.value && multiPassword.value !== "") {
      body.password = multiPassword.value;
    }
    const geo = geoEnabled.value ? geoValues() : null;
    if (geo) {
      body.geoLat = geo.lat;
      body.geoLng = geo.lng;
      body.geoRadiusM = geo.r;
    } else {
      body.geoLat = null;
      body.geoLng = null;
      body.geoRadiusM = null;
    }
    const updated = await api<Guest>(`/api/giltza/guests/${slug}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    const displayName = updated.name;
    cancelForm();
    showNotice(t("c.n.updated", { name: displayName }), "success");
  } catch (e) {
    showNotice(t("c.n.updateError", { error: errorText(e, t) }), "error");
  }
}

async function deletePerson(slug: string) {
  const target = guests.value.find((g) => g.slug === slug);
  if (!target || confirmDialog.value) return;
  confirmReturnTo = currentInvoker();
  closeMenu();
  confirmDialog.value = {
    title: t("c.confirm.deleteTitle"),
    body: t("c.person.deleteConfirm", { name: target.name }),
    confirmLabel: t("c.confirm.deleteAction"),
    danger: true,
    run: async () => {
      try {
        await api(`/api/giltza/guests/${slug}`, { method: "DELETE" });
        await loadGuests();
        try {
          await loadStatus();
        } catch {
          /* counts refresh is best-effort. */
        }
        showNotice(t("c.n.deleted", { name: target.name }), "success");
      } catch (e) {
        showNotice(t("c.n.deleteError", { error: errorText(e, t) }), "error");
      }
    },
  };
}

async function savePerson() {
  if (isEditing.value) {
    await updatePerson();
  } else {
    await createPerson();
  }
}

async function togglePerson(slug: string) {
  const target = guests.value.find((g) => g.slug === slug);
  if (!target) return;
  closeMenu();
  const next = !Boolean(target.active);
  try {
    await api<Guest>(`/api/giltza/guests/${slug}`, {
      method: "PATCH",
      body: JSON.stringify({ active: next }),
    });
    // El PATCH devuelve el guest sin `valid`/`entities`: recargar la tabla
    // para que el estilo revocado y los chips se actualicen sin recargar.
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    showNotice(next ? t("c.n.restored", { name: target.name }) : t("c.n.revoked", { name: target.name }), "success");
  } catch (e) {
    showNotice(t("c.n.toggleError", { error: errorText(e, t) }), "error");
  }
  // Menu selection without a dialog: focus returns to the menu trigger (X01).
  focusMenuTrigger(slug);
}

async function copyLinkText(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    showNotice(t("c.n.linkFallback", { url }), "error");
    return false;
  }
}

async function copyLink(slug: string) {
  closeMenu();
  const url = guestUrl(slug, status.value?.externalUrl ?? null);
  if (await copyLinkText(url)) showNotice(t("c.n.linkCopied"), "success");
}

const qrGuest = computed(() => guests.value.find((g) => g.slug === qrSlug.value) ?? null);

/** Share-time warnings for the QR dialog, derived from the guest + effective
 *  public URL (status.externalUrl). Password/location are never put in the
 *  link: both must be communicated out-of-band. */
const qrWarnings = computed<string[]>(() => {
  const g = qrGuest.value;
  if (!g) return [];
  const out: string[] = [];
  if (!(status.value?.externalUrl ?? "").trim()) out.push(t("c.qr.noPublicUrl"));
  if (Boolean(g.allowMultiDevice)) out.push(t("c.qr.multiWarn"));
  if (Boolean(g.requirePasskey)) out.push(t("c.qr.passkeyWarn"));
  if (Boolean(g.hasGeo) || (typeof g.geoLat === "number" && typeof g.geoLng === "number")) {
    out.push(t("c.qr.geoWarn"));
  }
  return out;
});

const qrUrl = computed(() =>
  qrGuest.value ? guestUrl(qrGuest.value.slug, status.value?.externalUrl ?? null) : "",
);

function buildQrSvg(url: string, opts: { cellSize: number; margin: number; scalable?: boolean }): string {
  try {
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: opts.cellSize, margin: opts.margin, scalable: opts.scalable });
  } catch {
    return "";
  }
}

/** Inline SVG of the current guest link (same absolute URL as copy-link).
 *  Margin 0: the dialog frame provides the visual padding on screen. */
const qrSvg = computed(() => (qrUrl.value ? buildQrSvg(qrUrl.value, { cellSize: 2, margin: 0, scalable: true }) : ""));

/** Download the QR as a standalone SVG file: same generator, fixed size
 *  with a 4-module white quiet zone (margin = cellSize × 4) plus the white
 *  background rect the generator already emits, so the file scans anywhere. */
function downloadQr(): void {
  const slug = qrSlug.value;
  if (!slug || !qrUrl.value) return;
  const svg = buildQrSvg(qrUrl.value, { cellSize: 4, margin: 16 });
  if (!svg) return;
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = `giltza-${slug}.svg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

/** Print only the QR dialog (scoped by the @media print rules in giltza.css). */
function printQr(): void {
  window.print();
}

function openQr(slug: string): void {
  qrReturnTo = currentInvoker();
  closeMenu();
  qrSlug.value = slug;
}

function closeQr(): void {
  qrSlug.value = null;
}

// S01+S03 cableados: share nativo si existe; si no, portapapeles.
// shared -> silencioso; copied -> aviso de éxito breve; cancelled ->
// nada (el usuario cerró la hoja de compartir); failed -> fallback
// visible con la URL (linkFallback), como antes de S03.
async function copyQrLink(): Promise<void> {
  const url = qrUrl.value;
  if (!url) return;
  const outcome = await shareOrCopy({ url });
  if (outcome === "copied") showNotice(t("c.n.linkCopied"), "success");
  else if (outcome === "failed") showNotice(t("c.n.linkFallback", { url }), "error");
}

async function regenerateLink(slug: string) {
  const target = guests.value.find((g) => g.slug === slug);
  if (!target || confirmDialog.value) return;
  confirmReturnTo = currentInvoker();
  closeMenu();
  confirmDialog.value = {
    title: t("c.confirm.regenerateTitle"),
    body: t("c.row.regenerateConfirm", { name: target.name }),
    confirmLabel: t("c.confirm.regenerateAction"),
    run: async () => {
      try {
        const rotated = await api<Guest>(`/api/giltza/guests/${encodeURIComponent(slug)}/regenerate`, {
          method: "POST",
        });
        // El regenerate devuelve el guest sin `valid`/`entities`: recargar
        // para no dejar la fila a medias hasta el próximo reload.
        await loadGuests();
        if (editingSlug.value === slug) {
          editingSlug.value = rotated.slug;
          void refreshBindInfo(rotated.slug);
        }
        try {
          await loadStatus();
        } catch {
          /* counts refresh is best-effort. */
        }
        // Renewed link = fresh bind window: supervise it in the waiting modal.
        startBindWait(rotated);
      } catch (e) {
        showNotice(t("c.n.regenerateError", { error: errorText(e, t) }), "error");
      }
    },
  };
}

/** DB timestamps from nowSql are UTC walls — parse as UTC (parseDbDate is local). */
function parseDbUtc(value: string): Date | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Live bind-window state for an unbound guest: ticking, expired, or null (bound). */
function guestBindState(person: { linkIssuedAt?: string | null; createdAt?: string; deviceCount?: number }): { remaining: number } | { expired: true } | null {
  if ((person.deviceCount ?? 0) > 0) return null;
  const issued = parseDbUtc(person.linkIssuedAt ?? person.createdAt ?? "");
  if (!issued) return null;
  const remaining = Math.ceil((issued.getTime() + BIND_WINDOW_MS - nowMs.value) / 1000);
  return remaining > 0 ? { remaining } : { expired: true };
}

function fmtBindRemaining(totalSec: number): string {
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

function stopBindWaitTimers(): void {
  window.clearInterval(bindWaitPollTimer);
  window.clearInterval(bindWaitTickTimer);
  bindWaitPollTimer = undefined;
  bindWaitTickTimer = undefined;
}

function tickBindWait(): void {
  if (bindWaitDeadline.value === null) return;
  bindWaitRemaining.value = Math.max(0, Math.ceil((bindWaitDeadline.value - Date.now()) / 1000));
  if (bindWaitRemaining.value <= 0 && bindWaitState.value === "waiting") {
    bindWaitState.value = "timeout";
    stopBindWaitTimers();
  }
}

async function pollBindWait(): Promise<void> {
  const slug = bindWaitSlug.value;
  if (!slug || bindWaitState.value !== "waiting") return;
  await refreshBindInfo(slug);
  if (bindInfo.value && bindInfo.value.count > 0) {
    const d = bindInfo.value.devices[0];
    const c = bindInfo.value.credentials?.[0];
    bindWaitDevice.value =
      d?.label || [d?.browser, d?.os].filter(Boolean).join(" · ") || c?.label || "—";
    bindWaitState.value = "success";
    stopBindWaitTimers();
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
  }
}

function startBindWait(guest: Guest): void {
  stopBindWaitTimers();
  bindWaitReturnTo = currentInvoker();
  bindWaitSlug.value = guest.slug;
  bindWaitIsPasskey.value = Boolean(guest.requirePasskey);
  bindWaitState.value = "waiting";
  bindWaitDevice.value = "";
  const issued = parseDbUtc(guest.linkIssuedAt ?? guest.createdAt ?? "") ?? new Date();
  bindWaitDeadline.value = issued.getTime() + BIND_WINDOW_MS;
  tickBindWait();
  bindWaitTickTimer = window.setInterval(tickBindWait, 250);
  bindWaitPollTimer = window.setInterval(() => {
    void pollBindWait();
  }, 2000);
  void pollBindWait();
}

/**
 * The waiting modal's only way out. Success finishes the create flow
 * (form closes/resets); waiting/timeout go back to the editor in edit
 * mode with every field intact, so nothing typed is lost.
 */
function closeBindWaitBack(): void {
  const wasSuccess = bindWaitState.value === "success";
  stopBindWaitTimers();
  bindWaitSlug.value = null;
  if (wasSuccess) {
    cancelForm();
    void loadGuests();
    try {
      void loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
  }
}

async function applyCustomSlug(): Promise<void> {
  const slug = editingSlug.value;
  const custom = customSlugInput.value.trim().toLowerCase();
  if (!slug || !custom || customSaving.value) return;
  customSaving.value = true;
  try {
    const updated = await api<Guest>(`/api/giltza/guests/${encodeURIComponent(slug)}/custom-link`, {
      method: "POST",
      body: JSON.stringify({ slug: custom }),
    });
    editingSlug.value = updated.slug;
    await loadGuests();
    await refreshBindInfo(updated.slug);
    startBindWait(updated);
  } catch (e) {
    showNotice(t("c.link.customError", { error: errorText(e, t) }), "error");
  } finally {
    customSaving.value = false;
  }
}

function setViewAndTop(next: View) {
  mobileDrawerOpen.value = false;
  mobileSearchOpen.value = false;
  mobileSearchExpanded.value = false;
  searchOpen.value = false;
  view.value = next;
  showForm.value = false;
  editingSlug.value = null;
  if (next === "datos") {
    void refreshActivity();
  }
  if (next === "integracion") {
    void loadApiTokens();
  }
  if (next === "ajustes") {
    void (async () => {
      await loadSetup();
      prefillSettings();
    })();
    void loadSmtpSettings();
  }
  window.scrollTo({ top: 0, behavior: smoothBehavior() });
}

async function startDiscovery() {
  if (!showDevicePicker.value) discoveryReturnTo = currentInvoker();
  showDevicePicker.value = true;
  deviceSearch.value = "";
  discFilter.value = "lock";
  discExpanded.value = false;
  discoveredDevices.value = null;
  discTotal.value = null;
  discDomainCounts.value = {};
  scanning.value = true;
  try {
    const result = await api<{
      candidates: DiscoverCandidate[];
      total?: number | null;
      domainCounts?: Record<string, number> | null;
    }>("/api/giltza/devices/discover");
    discoveredDevices.value = result.candidates;
    const meta = resolveDiscoveryMeta(result);
    discTotal.value = meta.total;
    discDomainCounts.value = meta.domainCounts;
    // Default filter stays "lock" only when it actually has candidates;
    // otherwise fall back to "all" so the panel never opens on an
    // invisible empty domain while other domains have results.
    if ((meta.domainCounts.lock ?? 0) === 0) discFilter.value = "all";
  } catch (e) {
    showNotice(t("c.n.discoverError", { error: errorText(e, t) }), "error");
    discoveredDevices.value = [];
    discTotal.value = 0;
    discDomainCounts.value = {};
  } finally {
    scanning.value = false;
  }
}

async function addDevice(candidate: DiscoverCandidate) {  try {
    await api("/api/giltza/devices", {
      method: "POST",
      body: JSON.stringify({
        name: candidate.friendly_name,
        entity_id: candidate.entity_id,
        domain: candidate.domain,
        service: candidate.service,
      }),
    });
    await loadDevices();
    discoveredDevices.value = (discoveredDevices.value ?? []).filter((item) => item.entity_id !== candidate.entity_id);
    showNotice(t("c.n.deviceAdded", { name: candidate.friendly_name }), "success");
    if (discTotal.value !== null) discTotal.value = Math.max(0, discTotal.value - 1);
    if (candidate.domain in discDomainCounts.value) {
      discDomainCounts.value = {
        ...discDomainCounts.value,
        [candidate.domain]: Math.max(0, (discDomainCounts.value[candidate.domain] ?? 0) - 1),
      };
    }
  } catch (e) {
    showNotice(t("c.n.createError", { error: errorText(e, t) }), "error");
  }
}

async function removeDevice(device: Device) {
  if (confirmDialog.value) return;
  confirmReturnTo = currentInvoker();
  confirmDialog.value = {
    title: t("c.confirm.removeTitle"),
    body: t("c.dev.removeConfirm", { name: device.name }),
    confirmLabel: t("c.confirm.removeAction"),
    danger: true,
    run: async () => {
      try {
        await api(`/api/giltza/devices/${device.id}`, { method: "DELETE" });
        selectedDevices.value = selectedDevices.value.filter((id) => id !== device.id);
        await Promise.all([loadDevices(), loadGuests()]);
        showNotice(t("c.n.deviceRemoved", { name: device.name }), "success");
      } catch (e) {
        showNotice(t("c.n.removeError", { error: errorText(e, t) }), "error");
      }
    },
  };
}

async function renameDevice(device: Device, name: string, payload?: string | null) {
  try {
    // B10: payload omitted unless the edit touched it (undefined = server
    // leaves the stored payload untouched, null clears, string sets it).
    // Payload validation already happened in DeviceRow with the server
    // criterion; a server 400 still lands here and only toasts (no reload,
    // so DeviceRow keeps the edit open).
    await api(`/api/giltza/devices/${device.id}`, {
      method: "PUT",
      body: JSON.stringify(payload === undefined ? { name } : { name, payload }),
    });
    await Promise.all([loadDevices(), loadGuests()]);
    showNotice(t("c.n.deviceRenamed", { name }), "success");
  } catch (e) {
    showNotice(t("c.n.renameError", { error: errorText(e, t) }), "error");
  }
}

const DISC_PAGE = 5;
const discFilter = ref<DiscFilter>("lock");
const discExpanded = ref(false);
/** B09 server meta (total/domainCounts as returned; absent domain = 0). */
const discTotal = ref<number | null>(null);
const discDomainCounts = ref<Record<string, number>>({});

const discFilterOptions = buildDiscFilterOptions();

function discCount(value: DiscFilter): number {
  return discCountFor(value, discTotal.value ?? discoveredDevices.value?.length ?? 0, discDomainCounts.value);
}

const availableDevices = computed(() =>
  (discoveredDevices.value ?? []).filter(
    (device) =>
      !devices.value.some((linked) => linked.entity_id === device.entity_id) &&
      (discFilter.value === "all" || device.domain === discFilter.value) &&
      `${device.friendly_name} ${device.entity_id}`.toLocaleLowerCase().includes(deviceSearch.value.toLocaleLowerCase()),
  ),
);

const visibleDevices = computed(() =>
  discExpanded.value ? availableDevices.value : availableDevices.value.slice(0, DISC_PAGE),
);
const discRemaining = computed(() => availableDevices.value.length - DISC_PAGE);

const navItems: Array<{ id: View; labelKey: string; icon: string }> = [
  { id: "inicio", labelKey: "c.nav.inicio", icon: "house" },
  { id: "accesos", labelKey: "c.nav.access", icon: "users" },
  { id: "peticiones", labelKey: "c.nav.openRequests", icon: "door-open" },
  { id: "dispositivos", labelKey: "c.nav.devices", icon: "lock-keyhole" },
  { id: "actividad", labelKey: "c.nav.activity", icon: "activity" },
  { id: "datos", labelKey: "c.nav.data", icon: "database" },
  { id: "integracion", labelKey: "c.nav.integration", icon: "key-round" },
  { id: "mcp", labelKey: "c.nav.mcp", icon: "bot" },
  { id: "seguridad", labelKey: "c.nav.security", icon: "shield-check" },
];

const titles = computed<Record<View, string>>(() => ({
  inicio: t("c.title.inicio"),
  accesos: t("c.title.access"),
  peticiones: t("c.title.openRequests"),
  dispositivos: t("c.title.devices"),
  actividad: t("c.title.activity"),
  datos: t("c.title.data"),
  integracion: t("c.title.integration"),
  mcp: t("c.title.mcp"),
  seguridad: t("c.title.security"),
  apidocs: t("c.nav.apiDocs"),
  ajustes: t("c.title.settings"),
}));
const descriptions = computed<Record<View, string>>(() => ({
  inicio: t("c.desc.inicio"),
  accesos: t("c.desc.access"),
  peticiones: t("c.desc.openRequests"),
  dispositivos: t("c.desc.devices"),
  actividad: t("c.desc.activity"),
  datos: t("c.desc.data"),
  integracion: t("c.desc.integration"),
  mcp: t("c.desc.mcp"),
  seguridad: t("c.desc.security"),
  apidocs: t("c.desc.apiDocs"),
  ajustes: t("c.desc.settings"),
}));
const eyebrows = computed<Record<View, string>>(() => ({
  inicio: t("c.nav.inicio").toUpperCase(),
  accesos: t("c.eyebrow.access"),
  peticiones: t("c.nav.openRequests").toUpperCase(),
  dispositivos: t("c.nav.devices").toUpperCase(),
  actividad: t("c.nav.activity").toUpperCase(),
  datos: t("c.nav.data").toUpperCase(),
  integracion: t("c.nav.integration").toUpperCase(),
  mcp: t("c.nav.mcp").toUpperCase(),
  seguridad: t("c.nav.security").toUpperCase(),
  apidocs: t("c.nav.apiDocs").toUpperCase(),
  ajustes: t("c.nav.settings").toUpperCase(),
}));

const activeCount = computed(() =>
  status.value ? status.value.counts.activeGuests : guests.value.filter(guestActive).length,
);
const expiringToday = computed(() => {
  const day = today();
  return guests.value.filter((g) => guestActive(g) && g.expiresAt?.startsWith(day)).length;
});

/** Resumen para la página Datos: derivados de lo ya cargado (listas completas + status). */
const dataSummary = computed(() => ({
  guests: guests.value.length,
  activeGuests: guests.value.filter(guestActive).length,
  expiredGuests: guests.value.filter((g) => resolveAccessStatus(g) === "caducado").length,
  revokedGuests: guests.value.filter((g) => resolveAccessStatus(g) === "revocado").length,
  devices: devices.value.length,
  totalEvents: actTotal.value ?? activity.value.length,
  today: status.value?.counts.todayAccesses ?? 0,
}));

/* ── Integración: API tokens (/api/giltza/tokens, session-authenticated) ── */
const apiTokens = ref<ApiToken[]>([]);
const apiTokensLoaded = ref(false);
const apiTokensLoading = ref(false);
const tokenName = ref("");
const tokenScope = ref<"read" | "write" | "approve">("read");
/** Step-up (password re-auth) is required for every non-read scope. */
const tokenNeedsStepUp = computed(() => tokenScope.value !== "read");
/** Token lifetime selection (days); the server default is 90. */
const tokenTtlDays = ref<"7" | "30" | "90" | "365">("90");
/** Step-up password for write keys (standalone local sessions only; the
 *  ingress/add-on surface has no local password and needs none). */
const tokenStepUpPassword = ref("");
const tokenCreating = ref(false);
/** Plaintext of the just-created key: shown once, never persisted client-side. */
const createdToken = ref<string | null>(null);

async function loadApiTokens(): Promise<void> {
  apiTokensLoading.value = true;
  try {
    apiTokens.value = await api<ApiToken[]>("/api/giltza/tokens");
    apiTokensLoaded.value = true;
  } catch {
    showNotice(t("c.n.loadError"), "error");
  } finally {
    apiTokensLoading.value = false;
  }
}

async function createApiKey(): Promise<void> {
  const name = tokenName.value.trim();
  if (!name || tokenCreating.value) return;
  tokenCreating.value = true;
  try {
    const created = await api<ApiToken & { token: string }>("/api/giltza/tokens", {
      method: "POST",
      body: JSON.stringify({
        name,
        scope: tokenScope.value,
        expiresInDays: Number(tokenTtlDays.value),
        // Step-up is only demanded for write/approve keys from a local
        // session; sending it in ingress mode is unnecessary (never sent).
        ...(tokenScope.value !== "read" && showLocalSessionControls.value && tokenStepUpPassword.value
          ? { currentPassword: tokenStepUpPassword.value }
          : {}),
      }),
    });
    createdToken.value = created.token;
    tokenName.value = "";
    tokenStepUpPassword.value = "";
    await loadApiTokens();
    showNotice(t("c.api.n.tokenCreated"), "success");
  } catch (e) {
    showNotice(t("c.api.n.tokenCreateError", { error: errorText(e, t) }), "error");
  } finally {
    tokenCreating.value = false;
  }
}

async function copyCreatedToken(): Promise<void> {
  if (!createdToken.value) return;
  if (await copyLinkText(createdToken.value)) showNotice(t("c.api.copied"), "success");
}

function revokeApiKey(token: ApiToken): void {
  if (confirmDialog.value || token.revokedAt) return;
  confirmReturnTo = currentInvoker();
  confirmDialog.value = {
    title: t("c.api.revokeTitle"),
    body: t("c.api.revokeBody", { name: token.name }),
    confirmLabel: t("c.api.revokeAction"),
    danger: true,
    run: async () => {
      try {
        await api(`/api/giltza/tokens/${token.id}`, { method: "DELETE" });
        await loadApiTokens();
        showNotice(t("c.api.n.tokenRevoked", { name: token.name }), "success");
      } catch (e) {
        showNotice(t("c.api.n.tokenRevokeError", { error: errorText(e, t) }), "error");
      }
    },
  };
}

function tokenDate(value: string | null): string {
  if (!value) return t("c.api.neverUsed");
  const d = parseDbDate(value);
  if (!d) return value;
  return d.toLocaleString(lang.value === "es" ? "es-ES" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Expiry caption for a token row: its date, or the legacy no-expiry note. */
function tokenExpiryLabel(token: ApiToken): string {
  if (!token.expiresAt) return t("c.api.noExpiry");
  const d = parseDbDate(token.expiresAt);
  const text = d
    ? d.toLocaleDateString(lang.value === "es" ? "es-ES" : "en-US", { day: "numeric", month: "short", year: "numeric" })
    : token.expiresAt;
  return t("c.api.expiresAt", { date: text });
}

/** Public base of the v1 API (external URL when configured, else this origin). */
const apiBaseUrl = computed(() => {
  const external = status.value?.externalUrl;
  const suffix = apiUrl("/api/v1");
  if (external) return `${external.replace(/\/+$/, "")}${suffix}`;
  return typeof window === "undefined" ? suffix : `${window.location.origin}${suffix}`;
});

const curlExample = computed(() => `curl -H "Authorization: Bearer TU_TOKEN" ${apiBaseUrl.value}/guests`);

const haExample = computed(() =>
  [
    "rest_command:",
    "  giltza_revoke_guest:",
    `    url: "${apiBaseUrl.value}/guests/LA_PERSONA"`,
    "    method: PATCH",
    "    headers:",
    "      Authorization: \"Bearer TU_TOKEN\"",
    "      Content-Type: \"application/json\"",
    "    payload: '{\"active\": false}'",
  ].join("\n"),
);

/* ── Seguridad page: live rate-limit buckets (admin endpoint) ── */
interface RateBucketInfo {
  key: string;
  ip: string | null;
  identity: string | null;
  slug: string | null;
  count: number;
  blocked: boolean;
  resetAt: string;
  retryAfterSec: number;
}
interface RateLimiterInfo {
  name: string;
  maxAttempts: number;
  windowMs: number;
  stats: { checks: number; blocked: number };
  buckets: RateBucketInfo[];
}
const secLimiters = ref<RateLimiterInfo[]>([]);
const secLoading = ref(false);
let secTimer: number | undefined;
let reqTickTimer: number | undefined;
const secBucketCount = computed(() => secLimiters.value.reduce((n, l) => n + l.buckets.length, 0));
const secBlockedCount = computed(() => secLimiters.value.reduce((n, l) => n + l.buckets.filter((b) => b.blocked).length, 0));
const secUniqueIps = computed(() => new Set(secLimiters.value.flatMap((l) => l.buckets.map((b) => b.ip).filter(Boolean))).size);
function secWindowLabel(ms: number): string {
  return ms >= 60_000 ? `${ms / 60_000} min` : `${ms / 1000} s`;
}
function secLimiterTitle(name: string): string {
  return t(`c.sec.l.${name}`);
}
function secScopeLabel(name: string): string {
  return t(name.endsWith("global") ? "c.sec.scopeGlobal" : "c.sec.scopeIp");
}
function secResetTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString(lang.value === "es" ? "es-ES" : "en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
interface OpenRequestItem {
  id: number;
  status: string;
  guestSlug: string;
  guestName?: string | null;
  entityId: string;
  entityName?: string | null;
  deviceLabel?: string | null;
  ip?: string | null;
  browser?: string | null;
  os?: string | null;
  hasGeo?: boolean | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoAccuracy?: number | null;
  distanceM?: number | null;
  expiresAt: string;
  createdAt: string;
  decidedAt?: string | null;
  decidedBy?: string | null;
  decidedVia?: string | null;
}
const openRequests = ref<OpenRequestItem[]>([]);
const openRequestHistory = ref<OpenRequestItem[]>([]);
/* Resolved table paging (accesses-table pattern: 10/page default, size
 * selector 10/25/50/100, first/prev/page-of/next/last). Real server-side
 * paging via the open-requests history params; the demo mock implements
 * the same contract, so one code path serves both modes. */
const RESOLVED_PAGE_SIZES = [10, 25, 50, 100];
type ResolvedStatusFilter = "all" | "approved" | "denied" | "expired";
const resolvedStatus = ref<ResolvedStatusFilter>("all");
const resolvedPageSize = ref(10);
const resolvedPage = ref(1);
const resolvedTotal = ref<number | null>(null);
const resolvedLoaded = ref(false);
/** Monotonic load token: a slow earlier fetch must not overwrite a newer page. */
let resolvedLoadSeq = 0;
const resolvedPages = computed(() =>
  Math.max(1, Math.ceil((resolvedTotal.value ?? openRequestHistory.value.length) / resolvedPageSize.value)),
);
const currentResolvedPage = computed(() => Math.min(resolvedPage.value, resolvedPages.value));
const decidingRequestId = ref<number | null>(null);
/* Sonner for newly arrived open requests: detected against an in-memory
 * baseline over the existing 5s polling (no realtime infra in the repo).
 * The first poll only seeds the baseline — backlog never toasts — and each
 * later id notifies exactly once until it is decided or expires. */
interface RequestToast { id: number; name: string; door: string; deciding: "approve" | "deny" | null; error: string | null }
const requestToasts = ref<RequestToast[]>([]);
const knownRequestIds = new Set<number>();
let requestBaselineReady = false;
const SonnerSpinner = defineComponent({
  setup: () => () => h("span", { class: "sonner-spinner", "aria-hidden": "true" }),
});
const SONNER_TOAST_OPTIONS = {
  classes: {
    toast: "sonner-toast",
    description: "sonner-description",
    actionButton: "sonner-action",
    cancelButton: "sonner-cancel",
  },
};
function pushRequestSonner(toastItem: RequestToast): void {
  sonnerToast(t("c.toast.newRequest", { name: toastItem.name, door: toastItem.door }), {
    id: `req-${toastItem.id}`,
    duration: Infinity,
    // vue-sonner dismisses the toast after an action/cancel click unless the
    // handler preventDefaults — we keep it alive while deciding (spinner) and
    // dismiss manually only once the decision settles successfully.
    action: { label: t("c.sec.approve"), onClick: (event: MouseEvent) => { event.preventDefault(); void decideFromToast(toastItem, "approve"); } },
    cancel: { label: t("c.sec.deny"), onClick: (event: MouseEvent) => { event.preventDefault(); void decideFromToast(toastItem, "deny"); } },
  });
}
watch(openRequests, (list) => {
  if (!requestBaselineReady) {
    for (const r of list) knownRequestIds.add(r.id);
    requestBaselineReady = true;
  } else {
    for (const r of unseenPendingRequests(knownRequestIds, list)) {
      knownRequestIds.add(r.id);
      const toastItem: RequestToast = {
        id: r.id,
        name: r.guestName || r.guestSlug,
        door: r.entityName || r.entityId,
        deciding: null,
        error: null,
      };
      requestToasts.value.push(toastItem);
      pushRequestSonner(toastItem);
    }
  }
  const retiring = requestToasts.value.filter((x) => !list.some((r) => r.id === x.id) && x.deciding === null);
  for (const x of retiring) sonnerToast.dismiss(`req-${x.id}`);
  requestToasts.value = retireRequestToasts(requestToasts.value, new Set(list.map((r) => r.id)));
});
let reqPollTimer: number | undefined;
onMounted(() => {
  reqPollTimer = window.setInterval(() => {
    if (authState.value === "ok") void loadOpenRequests(true);
  }, 5000);
});
onBeforeUnmount(() => {
  window.clearInterval(reqPollTimer);
  reqPollTimer = undefined;
});
async function decideFromToast(toast: RequestToast, verb: "approve" | "deny"): Promise<void> {
  if (toast.deciding !== null || decidingRequestId.value !== null) return;
  toast.deciding = verb;
  toast.error = null;
  sonnerToast(t("c.toast.newRequest", { name: toast.name, door: toast.door }), { id: `req-${toast.id}`, icon: SonnerSpinner, duration: Infinity });
  await decideOpenRequest(toast.id, verb);
  if (openRequests.value.some((r) => r.id === toast.id)) {
    // Still pending after the attempt: the action failed — keep the request
    // and surface the error inline so it can be retried from here.
    toast.deciding = null;
    toast.error = t("c.toast.decisionError");
    sonnerToast(t("c.toast.newRequest", { name: toast.name, door: toast.door }), { id: `req-${toast.id}`, icon: undefined, description: toast.error, duration: Infinity });
  } else {
    requestToasts.value = requestToasts.value.filter((x) => x.id !== toast.id);
    sonnerToast.dismiss(`req-${toast.id}`);
  }
}
/** Expanded context card (prototype "Detalles" toggle); one at a time. */
const openDetailsId = ref<number | null>(null);
/** 1 s clock for countdowns/progress bars while the solicitudes view is open. */
const reqNowMs = ref(Date.now());
const sliderRefs = ref<Record<number, { reset?: () => void } | null>>({});
function setSliderRef(id: number, el: unknown): void {
  sliderRefs.value[id] = (el as { reset?: () => void } | null) ?? null;
}
async function loadOpenRequests(silent = false): Promise<void> {
  const seq = ++resolvedLoadSeq;
  try {
    const offset = (resolvedPage.value - 1) * resolvedPageSize.value;
    const qs = new URLSearchParams({ limit: String(resolvedPageSize.value), offset: String(offset) });
    if (resolvedStatus.value !== "all") qs.set("status", resolvedStatus.value);
    const data = await api<{ requests: OpenRequestItem[]; history?: OpenRequestItem[]; historyTotal?: number }>(
      `/api/giltza/open-requests?${qs}`,
    );
    if (seq !== resolvedLoadSeq) return;
    openRequests.value = Array.isArray(data.requests) ? data.requests : [];
    openRequestHistory.value = Array.isArray(data.history) ? data.history : [];
    resolvedLoaded.value = true;
    // Filtered total from the paginated contract (X-Total-Count mirrored
    // as historyTotal in the body); older bases without it degrade to
    // offset+rows so the footer stays coherent.
    resolvedTotal.value =
      typeof data.historyTotal === "number" ? data.historyTotal : offset + openRequestHistory.value.length;
    const pages = Math.max(1, Math.ceil(resolvedTotal.value / resolvedPageSize.value));
    if (resolvedPage.value > pages) {
      // The resolved set shrank under the current page (decided elsewhere /
      // filter change): land on the last valid page, never an empty one.
      resolvedPage.value = pages;
      await loadOpenRequests(silent);
    } else if (resolvedTotal.value === 0) {
      resolvedPage.value = 1;
    }
  } catch (e) {
    if (seq === resolvedLoadSeq && !silent) showNotice(t("c.sec.loadError", { error: errorText(e, t) }), "error");
  }
}
function goResolvedPage(page: number): void {
  const target = Math.min(resolvedPages.value, Math.max(1, page));
  if (target === currentResolvedPage.value && resolvedLoaded.value) return;
  resolvedPage.value = target;
  void loadOpenRequests(true);
}
function setResolvedPageSize(v: string | number): void {
  resolvedPageSize.value = Number(v);
  resolvedPage.value = 1;
  void loadOpenRequests(true);
}
function setResolvedStatus(v: string | number): void {
  resolvedStatus.value = String(v) as ResolvedStatusFilter;
  resolvedPage.value = 1;
  void loadOpenRequests(true);
}
function openRequestRemainingSecs(r: OpenRequestItem): number | null {
  if (!r.expiresAt) return null;
  const iso = r.expiresAt.includes("T") ? r.expiresAt : `${r.expiresAt.replace(" ", "T")}Z`;
  const exp = new Date(iso);
  if (Number.isNaN(exp.getTime())) return null;
  return Math.max(0, Math.floor((exp.getTime() - reqNowMs.value) / 1000));
}
/** Remaining validity of a pending request as m:ss (DB timestamps are UTC walls). */
function openRequestRemaining(r: OpenRequestItem): string {
  const secs = openRequestRemainingSecs(r);
  if (secs === null) return r.expiresAt;
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}
/** Progress-bar fill of the 5-minute TTL (prototype: left/300). */
function openRequestProgress(r: OpenRequestItem): number {
  const secs = openRequestRemainingSecs(r);
  if (secs === null) return 0;
  return Math.min(100, Math.max(0, (secs / 300) * 100));
}
function formatDistanceM(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  const locales: Record<string, string> = { es: "es-ES", en: "en-US", pt: "pt-PT", it: "it-IT", fr: "fr-FR", de: "de-DE", eu: "eu-ES", zh: "zh-CN", ja: "ja-JP" };
  return `${new Intl.NumberFormat(locales[lang.value] ?? "en-US", { maximumFractionDigits: 1 }).format(m / 1000)} km`;
}
/** One-line place summary for a card header row (geofencing on + fix only). */
function openRequestPlace(r: OpenRequestItem): string {
  if (r.hasGeo && typeof r.distanceM === "number" && Number.isFinite(r.distanceM)) {
    return t("req.distanceFromDoor", { d: formatDistanceM(r.distanceM) });
  }
  return r.deviceLabel ?? "";
}
function openRequestStatusLabel(status: string): string {
  if (status === "approved") return t("req.statusApproved");
  if (status === "denied") return t("req.statusDenied");
  if (status === "expired") return t("req.statusExpired");
  if (status === "cancelled") return t("req.statusCancelled");
  return t("req.statusPending");
}
/** Resolved-table status pill (same soft-pill tokens as the accesses /
 *  activity tables): green approved, red denied, amber expired. */
function openRequestStatusPill(status: string): string {
  if (status === "approved")
    return "inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400";
  if (status === "denied")
    return "inline-flex items-center gap-1.5 rounded-full bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive";
  if (status === "expired")
    return "inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400";
  return "inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground";
}
/** Resolved timestamp for the table (decision time, creation as legacy fallback). */
function openRequestResolvedAt(r: OpenRequestItem): string {
  return formatEventDate(r.decidedAt ?? r.createdAt);
}
async function decideOpenRequest(id: number, verb: "approve" | "deny"): Promise<void> {
  if (decidingRequestId.value !== null) return;
  decidingRequestId.value = id;
  try {
    await api(`/api/giltza/open-requests/${id}/${verb}`, { method: "POST", body: "{}" });
    await loadOpenRequests(true);
  } catch (e) {
    showErrorNotice(errorText(e, t));
    await loadOpenRequests(true);
    // The slider already fired; if the request is still pending, hand the
    // idle halves back so the admin can retry instead of facing a stuck
    // completed slider.
    sliderRefs.value[id]?.reset?.();
  } finally {
    decidingRequestId.value = null;
  }
}
async function loadSecurity(silent = false): Promise<void> {
  secLoading.value = true;
  try {
    const data = await api<{ limiters: RateLimiterInfo[] }>("/api/giltza/security/rate-limits");
    secLimiters.value = data.limiters ?? [];
  } catch (e) {
    if (!silent) showNotice(t("c.sec.loadError", { error: errorText(e, t) }), "error");
  } finally {
    secLoading.value = false;
  }
}
async function resetBucket(name: string, key: string): Promise<void> {
  try {
    await api("/api/giltza/security/rate-limits", { method: "POST", body: JSON.stringify({ limiter: name, key }) });
    showNotice(t("c.sec.resetDone"), "success");
    await loadSecurity(true);
  } catch (e) {
    showNotice(t("c.sec.resetError", { error: errorText(e, t) }), "error");
  }
}
watch(view, (v) => {
  window.clearInterval(secTimer);
  secTimer = undefined;
  if (v === "seguridad") {
    void loadSecurity();
    secTimer = window.setInterval(() => {
      void loadSecurity(true);
    }, 5000);
  }
  window.clearInterval(reqTickTimer);
  reqTickTimer = undefined;
  if (v === "peticiones") {
    void loadOpenRequests(true);
    reqNowMs.value = Date.now();
    reqTickTimer = window.setInterval(() => {
      reqNowMs.value = Date.now();
    }, 1000);
  }
});

/* ── MCP page: endpoint URL, tool catalogue and client snippets ── */
const mcpUrl = computed(() => {
  const external = status.value?.externalUrl;
  const suffix = apiUrl("/mcp");
  if (external) return `${external.replace(/\/+$/, "")}${suffix}`;
  return typeof window === "undefined" ? suffix : `${window.location.origin}${suffix}`;
});

const mcpTools = computed(() => [
  { name: "list_guests", scope: "read" as const, desc: t("c.mcp.tListGuests") },
  { name: "get_guest", scope: "read" as const, desc: t("c.mcp.tGetGuest") },
  { name: "list_devices", scope: "read" as const, desc: t("c.mcp.tListDevices") },
  { name: "get_activity", scope: "read" as const, desc: t("c.mcp.tGetActivity") },
  { name: "get_status", scope: "read" as const, desc: t("c.mcp.tGetStatus") },
  { name: "create_guest", scope: "write" as const, desc: t("c.mcp.tCreateGuest") },
  { name: "set_guest_active", scope: "write" as const, desc: t("c.mcp.tSetActive") },
  { name: "regenerate_guest_link", scope: "write" as const, desc: t("c.mcp.tRegen") },
]);

const mcpClaudeExample = computed(() => `claude mcp add --transport http giltza ${mcpUrl.value} --header "Authorization: Bearer gz_TU_TOKEN"`);
const mcpJsonExample = computed(() =>
  JSON.stringify({ mcpServers: { giltza: { url: mcpUrl.value, headers: { Authorization: "Bearer gz_TU_TOKEN" } } } }, null, 2),
);
const mcpInspectorExample = computed(() => `npx @modelcontextprotocol/inspector --cli ${mcpUrl.value} --method tools/list --header "Authorization: Bearer gz_TU_TOKEN"`);

async function copySnippet(text: string): Promise<void> {
  if (await copyLinkText(text)) showNotice(t("c.api.copied"), "success");
}

function downloadBlob(content: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showNotice(t("c.data.exported"));
}
const csvCell = (v: unknown): string => {
  const str = String(v ?? "");
  return /[",\n]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
};
function exportGuestsCsv(): void {
  const head = ["slug", "nombre", "relacion", "estado", "caducidad", "puertas"];
  const rows = guests.value.map((g) => [
    g.slug, g.name, relationLabel(g.relation), t(guestStatusMeta(g).labelKey), expiryLabel(g),
    g.entities.map((e) => e.name).join("; "),
  ].map(csvCell).join(","));
  downloadBlob([head.join(","), ...rows].join("\n"), "giltza-personas.csv", "text/csv");
}
function exportDevicesCsv(): void {
  const head = ["nombre", "entidad", "dominio", "servicio", "personas"];
  const rows = devices.value.map((d) => [d.name, d.entity_id, d.domain, d.service, d.guestCount].map(csvCell).join(","));
  downloadBlob([head.join(","), ...rows].join("\n"), "giltza-dispositivos.csv", "text/csv");
}
function exportAllJson(): void {
  downloadBlob(
    JSON.stringify({ exportedAt: new Date().toISOString(), guests: guests.value, devices: devices.value, activity: activity.value, status: status.value }, null, 2),
    "giltza-datos.json",
    "application/json",
  );
}

function parseDbDate(value: string): Date | null {
  // DB-generated timestamps (nowSql defaults) are UTC walls — parse as UTC,
  // otherwise every displayed time shifts by the local TZ offset (the
  // "always 1 hour ago" bug). Expiry/schedule strings are app-generated
  // local walls and keep the local parser in lib/expiry-label.
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const lastAccess = computed(() => {
  const first = activity.value[0];
  if (!first) return null;
  const at = parseDbDate(first.createdAt);
  if (!at) return { label: first.createdAt, entity: first.entityId };
  const diffMin = Math.max(0, Math.round((Date.now() - at.getTime()) / 60000));
  let label: string;
  if (diffMin < 1) label = t("c.m.now");
  else if (diffMin < 60) label = t("c.m.minAgo", { n: diffMin });
  else if (diffMin < 24 * 60) label = t("c.m.hourAgo", { n: Math.round(diffMin / 60) });
  else if (diffMin < 7 * 24 * 60) label = t("c.m.dayAgo", { n: Math.round(diffMin / 1440) });
  else label = at.toLocaleString(lang.value === "es" ? "es-ES" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return { label, entity: first.entityId };
});

const haLine = computed(() => {
  if (!status.value) return t("c.n.loading");
  if (status.value.haConnected) {
    return status.value.haVersion
      ? `${t("c.ha.connected")} · ${t("c.ha.version", { version: status.value.haVersion })}`
      : t("c.ha.connected");
  }
  return t("c.ha.offline");
});

function toggleDay(index: number) {
  clearFormErr("days");
  const days = schedule.value.days.includes(index)
    ? schedule.value.days.filter((d) => d !== index)
    : [...schedule.value.days, index].sort();
  schedule.value = { ...schedule.value, days };
}

function eventIcon(success: number | boolean): string {
  return success ? "unlock" : "lock";
}

/** B01 errorCode → localized err.* text when a key exists; otherwise the
 *  raw server code (shown secondarily, never an invented translation). */
function errorCodeText(code: string): string {
  const key = `err.${code}`;
  const localized = t(key);
  return localized !== key ? localized : code;
}

function eventIconName(icon: string): string {
  if (icon === "unlock") return "door-open";
  if (icon === "lock") return "lock-keyhole";
  return "key-round";
}

function formatEventDate(value: string): string {
  const d = parseDbDate(value);
  if (!d) return value;
  const locales: Record<string, string> = { es: "es-ES", en: "en-US", pt: "pt-PT", it: "it-IT", fr: "fr-FR", de: "de-DE", eu: "eu-ES", zh: "zh-CN", ja: "ja-JP" };
  return d.toLocaleString(locales[lang.value] ?? "en-US", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const weekdaysEs = ["L", "M", "X", "J", "V", "S", "D"];
const weekdaysEn = ["M", "T", "W", "T", "F", "S", "S"];
const WEEKDAYS: Record<string, string[]> = {
  es: weekdaysEs,
  en: weekdaysEn,
  pt: ["S", "T", "Q", "Q", "S", "S", "D"],
  it: ["L", "M", "M", "G", "V", "S", "D"],
  fr: ["L", "M", "M", "J", "V", "S", "D"],
  de: ["M", "D", "M", "D", "F", "S", "S"],
  eu: ["Al", "Ar", "Az", "Og", "Or", "La", "Ig"],
  zh: ["一", "二", "三", "四", "五", "六", "日"],
  ja: ["月", "火", "水", "木", "金", "土", "日"],
};
const weekdayLabels = computed(() => WEEKDAYS[lang.value] ?? weekdaysEn);

const relationOptions = [
  { value: "Visita", labelKey: "c.rel.visit" },
  { value: "Amigo", labelKey: "c.rel.friend" },
  { value: "Familia", labelKey: "c.rel.family" },
  { value: "Servicio", labelKey: "c.rel.service" },
];
/** Stored relation value → localized label (fallback: the raw value). */
function relationLabel(value: string): string {
  const opt = relationOptions.find((o) => o.value === value);
  return opt ? t(opt.labelKey) : value;
}
const expiryOptions: Array<{ value: ExpiryPreset; labelKey: string }> = [
  { value: "24h", labelKey: "c.exp.24h" },
  { value: "today22", labelKey: "c.exp.today" },
  { value: "7d", labelKey: "c.exp.7d" },
  { value: "permanent", labelKey: "c.exp.perm" },
  { value: "custom", labelKey: "c.exp.custom" },
];
const actSuccessOptions: Array<{ value: "all" | "true" | "false"; labelKey: string }> = [
  { value: "all", labelKey: "c.act.filter.all" },
  { value: "true", labelKey: "c.act.filter.success" },
  { value: "false", labelKey: "c.act.filter.fail" },
];
const filterOptions: Array<{ value: Filter; labelKey: string }> = [
  { value: "all", labelKey: "c.filter.all" },
  { value: "active", labelKey: "c.filter.active" },
  { value: "expired", labelKey: "c.filter.expired" },
  { value: "revoked", labelKey: "c.filter.revoked" },
];</script>

<template>
  <main class="shell flex min-h-dvh flex-col bg-background text-foreground md:flex-row">
    <template v-if="authState === 'checking'">
      <section class="workspace auth-page-shell grid flex-1 place-items-center p-4">
        <div class="content">
          <div class="empty-state text-sm text-muted-foreground" role="status">{{ t("c.n.loading") }}</div>
        </div>
      </section>
    </template>
    <template v-else-if="authState === 'guest-home'">
      <div class="guest-page flex min-h-dvh flex-1 flex-col text-foreground">
        <header class="guest-topbar rise flex h-[76px] w-full items-center justify-between gap-3 border-b px-[22px] text-lg font-semibold md:h-[88px] md:px-[8%]">
          <a class="brand flex items-center gap-2 text-[28px] font-extrabold tracking-[-1.8px] text-foreground no-underline" :href="apiUrl('/')" :aria-label="t('g.brand.home')"><img class="brand-logo brand-logo-light size-8" :src="logoUrl" alt="giltza" width="32" height="32" /><img class="brand-logo brand-logo-dark size-8" :src="apiUrl('/giltza-dark.svg')" alt="" aria-hidden="true" width="32" height="32" /><span>giltza<span class="text-primary">.</span></span></a>
          <span class="guest-home hidden items-center gap-2 text-xs text-muted-foreground sm:flex"><Icon name="house" :size="17" />{{ t("c.home.name") }}</span>
          <Button as="a" variant="ghost" size="sm" class="guest-login-link" :href="apiUrl('/login')">{{ t("g.home.login") }}</Button>
        </header>
        <section class="guest-content mx-auto grid w-full max-w-md flex-1 content-start gap-4 px-4 pt-6 pb-10">
          <div class="rise py-2">
            <h1 class="m-0 text-3xl font-semibold tracking-tight">{{ t("g.home.title") }}</h1>
            <p class="guest-lead m-0 text-muted-foreground">{{ t("g.home.lead") }}</p>
          </div>
          <div v-if="guestHomeLinks.length > 1" class="guest-card rise grid gap-4 rounded-3xl border bg-card p-5 shadow-sm" style="animation-delay: 40ms">
            <div class="guest-card-head flex items-center gap-3">
              <span class="soft grid size-12 shrink-0 place-items-center rounded-[21px]"><Icon name="key-round" :size="22" /></span>
              <h2 class="m-0 text-lg font-semibold">{{ t("g.home.choose") }}</h2>
            </div>
            <div class="guest-home-list grid gap-2">
              <a v-for="link in guestHomeLinks" :key="link.slug" class="guest-link-item flex items-center justify-between gap-3 rounded-[21px] border px-4 py-3 text-sm font-medium text-foreground no-underline transition-colors hover:bg-accent" :href="apiUrl(`/guest/${encodeURIComponent(link.slug)}`)"><span class="min-w-0">{{ link.name }}</span><Icon name="arrow-up-right" :size="16" class="shrink-0" /></a>
            </div>
          </div>
          <div v-else-if="guestHomeLoaded" class="guest-note guest-card rise grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm" style="animation-delay: 40ms">
            <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="smartphone" :size="22" /></span>
            <p class="m-0 text-sm text-muted-foreground">{{ t("g.home.none") }}</p>
          </div>
        </section>
      </div>
    </template>
    <template v-else-if="authState === 'login'">
      <section class="workspace auth-page-shell grid flex-1 place-items-center p-5">
        <div class="content w-full max-w-[430px]">
          <div class="view-panel login-panel border bg-card p-[35px] text-center">
            <div class="view-panel-intro flex flex-col items-center gap-3">
              <span class="lock-icon auth-symbol grid size-[83px] shrink-0 place-items-center"><Icon name="key-round" :size="38" /></span>
              <h1 class="m-0 text-[25px] leading-[1.5] font-bold tracking-[-0.8px]">{{ t("c.auth.title") }}</h1>
              <p class="m-0 text-xs leading-[1.7] text-muted-foreground">{{ loginMode === "legacy-ha" ? t("c.auth.legacySub") : t("c.auth.sub") }}</p>
            </div>
            <div class="login-body mt-6 grid gap-4 text-left">
              <template v-if="loginMode === 'legacy-ha'">
                <p v-if="setupStatus?.values.haUrl" class="login-note m-0 flex items-start gap-2 rounded-lg bg-secondary p-3 text-xs text-secondary-foreground">
                  <Icon name="link-2" :size="14" /> {{ t("c.setup.haUrlLabel") }}: {{ setupStatus.values.haUrl }}
                </p>
                <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.haTokenLabel") }}
                  <Input
                    id="login-ha-token"
                    v-model="loginHaToken"
                    :aria-invalid="notice ? 'true' : undefined"
                    :aria-describedby="notice ? 'login-error' : undefined"
                    type="password"
                    autocomplete="current-password"
                    :placeholder="t('c.setup.haTokenPh')"
                    @keyup.enter="doLogin"
                  />
                </label>
              </template>
              <template v-else>
                <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.username") }}
                  <Input
                    id="login-username"
                    v-model="loginUsername"
                    :aria-invalid="notice ? 'true' : undefined"
                    :aria-describedby="notice ? 'login-error' : undefined"
                    type="text"
                    autocomplete="username"
                    spellcheck="false"
                    @keyup.enter="doLogin"
                  />
                </label>
                <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.password") }}
                  <Input
                    id="login-password"
                    v-model="loginPassword"
                    :aria-invalid="notice ? 'true' : undefined"
                    :aria-describedby="notice ? 'login-error' : undefined"
                    type="password"
                    autocomplete="current-password"
                    @keyup.enter="doLogin"
                  />
                </label>
              </template>
              <p v-if="notice" id="login-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ notice }}</p>
              <div class="login-actions">
                <Button
                  type="button"
                  class="primary-button w-full"
                  :disabled="loginBusy || !loginValid"
                  @click="doLogin"
                >
                  <Icon name="key-round" :size="15" />
                  {{ loginBusy ? t("c.auth.loggingIn") : t("c.auth.login") }}
                </Button>
              </div>
              <div v-if="loginMode === 'local' && ((passkeyLoginAvailable && browserSupportsPasskey) || oidcLoginAvailable)" class="grid gap-3">
                <div class="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
                  <Separator class="flex-1" />
                  <span>{{ t("c.auth.oidcDivider") }}</span>
                  <Separator class="flex-1" />
                </div>
                <Button
                  v-if="passkeyLoginAvailable && browserSupportsPasskey"
                  type="button"
                  variant="outline"
                  class="w-full"
                  :disabled="passkeyLoginBusy || loginBusy"
                  @click="doPasskeyLogin"
                >
                  <Icon name="key-round" :size="15" />
                  {{ passkeyLoginBusy ? t("c.auth.passkeyBusy") : t("c.auth.passkeyLogin") }}
                </Button>
                <Button
                  v-if="oidcLoginAvailable"
                  as="a"
                  variant="outline"
                  class="w-full"
                  :href="apiUrl('/api/giltza/auth/oidc/login')"
                >
                  <Icon name="shield-check" :size="15" />
                  {{ t("c.auth.pocketLogin") }}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </template>
    <template v-else-if="authState === 'create-account'">
      <section class="workspace auth-page-shell grid flex-1 place-items-center p-5">
        <div class="content w-full max-w-[430px]">
          <div class="view-panel login-panel border bg-card p-[35px] text-center">
            <div class="view-panel-intro flex flex-col items-center gap-3">
              <span class="lock-icon auth-symbol grid size-[83px] shrink-0 place-items-center"><Icon name="shield-check" :size="38" /></span>
              <h1 class="m-0 text-[25px] leading-[1.5] font-bold tracking-[-0.8px]">{{ t("c.auth.createTitle") }}</h1>
              <p class="m-0 text-xs leading-[1.7] text-muted-foreground">{{ t("c.auth.createSub") }}</p>
            </div>
            <div class="login-body mt-6 grid gap-4 text-left">
              <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.username") }}
                <Input
                  id="create-username"
                  v-model="newUsername"
                  :aria-invalid="createErrors.localUsername ? 'true' : undefined"
                  :aria-describedby="createErrors.localUsername ? 'create-username-error' : undefined"
                  type="text"
                  autocomplete="username"
                  spellcheck="false"
                  @input="delete createErrors.localUsername"
                />
              </label>
              <p v-if="createErrors.localUsername" id="create-username-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ createErrors.localUsername }}</p>
              <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.password") }}
                <Input
                  id="create-password"
                  v-model="newPassword"
                  :aria-invalid="createErrors.localPassword ? 'true' : undefined"
                  :aria-describedby="createErrors.localPassword ? 'create-password-error' : undefined"
                  type="password"
                  autocomplete="new-password"
                  @input="delete createErrors.localPassword"
                  @keyup.enter="doCreateLocalAccount"
                />
              </label>
              <p v-if="createErrors.localPassword" id="create-password-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ createErrors.localPassword }}</p>
              <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.confirmPassword") }}
                <Input
                  id="create-password-confirm"
                  v-model="newPasswordConfirm"
                  :aria-invalid="createErrors.localPasswordConfirm ? 'true' : undefined"
                  :aria-describedby="createErrors.localPasswordConfirm ? 'create-password-confirm-error' : undefined"
                  type="password"
                  autocomplete="new-password"
                  @input="delete createErrors.localPasswordConfirm"
                  @keyup.enter="doCreateLocalAccount"
                />
              </label>
              <p v-if="createErrors.localPasswordConfirm" id="create-password-confirm-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ createErrors.localPasswordConfirm }}</p>
              <p class="login-note m-0 flex items-start gap-2 rounded-lg bg-secondary p-3 text-xs text-secondary-foreground">
                <Icon name="key-round" :size="14" /> {{ t("c.setup.localNote") }}
              </p>
              <p v-if="notice" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ notice }}</p>
              <div class="login-actions">
                <Button
                  type="button"
                  class="primary-button w-full"
                  :disabled="createBusy || !createValid"
                  @click="doCreateLocalAccount"
                >
                  <Icon name="shield-check" :size="15" />
                  {{ createBusy ? t("c.auth.creating") : t("c.auth.createButton") }}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </template>
    <template v-else>
    <a href="#main-content" class="skip-link">{{ t("c.skipToContent") }}</a>
    <Transition name="drawer-scrim">
      <div v-if="mobileDrawerOpen" class="drawer-scrim fixed inset-0 z-40 bg-black/50 md:hidden" @click="mobileDrawerOpen = false; mobileSearchOpen = false; mobileSearchExpanded = false"></div>
    </Transition>
    <aside id="mobile-drawer" ref="drawerRef" tabindex="-1" :class="`sidebar fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] transition-[translate,transform,visibility] duration-200 md:sticky md:top-0 md:h-dvh md:w-auto md:max-w-none md:shrink-0 md:visible md:translate-x-0 ${mobileDrawerOpen ? 'drawer-is-open visible translate-x-0' : 'invisible -translate-x-full'}`">
      <div :class="`flex h-full w-full flex-col gap-1 overflow-hidden border-r bg-background p-4 transition-[width] duration-200 md:border-[var(--border)] md:shadow-none md:pb-0 md:pt-[28px] ${sidebarCollapsed ? 'md:w-[68px] md:px-3' : 'md:w-[244px] md:px-[17px]'}`">
      <Button variant="ghost" class="brand mb-5 gap-2.5 px-2 text-left text-[30px] font-extrabold tracking-[-1.8px] hover:bg-transparent hover:text-foreground" :class="sidebarCollapsed ? 'justify-center md:justify-center' : 'justify-start'" type="button" :aria-label="t('c.brand.home')" @click="setViewAndTop('inicio')">
        <img class="brand-logo size-9 shrink-0 rounded-[12px]" :src="logoUrl" alt="giltza" width="36" height="36" />
        <span :class="sidebarCollapsed ? 'md:hidden' : ''">giltza<span class="text-primary">.</span></span>
      </Button>
            <Button type="button" class="mb-[21px] w-full justify-start pl-5" :class="sidebarCollapsed ? 'md:hidden' : ''" @click="openCreate">
        <Icon name="plus" :size="19" />{{ t("c.newAccess") }}
      </Button>
      <div class="side-label nav-label flex h-8 items-center px-4 text-[10px] font-medium text-muted-foreground" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ t("c.space") }}</div>
      <nav ref="navScrollRef" class="nav-list flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" data-fade-top="false" data-fade-bottom="false" :aria-label="t('c.nav.mainLabel')" @scroll.passive="updateDrawerScrollFades">
        <Button
          v-for="item in navItems.slice(0, 5)"
          :key="item.id"
          variant="ghost"
          type="button"
          :class="`nav-item flex min-h-[44px] shrink-0 items-center gap-[13px] rounded-full px-[15px] text-[13px] ${sidebarCollapsed ? 'md:justify-center' : 'justify-start'} ${view === item.id ? 'bg-secondary font-semibold text-primary hover:bg-secondary hover:text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`"
          :aria-label="item.id === 'peticiones' && openRequests.length > 0 ? `${t(item.labelKey)} (${openRequests.length})` : t(item.labelKey)"
          :aria-current="view === item.id ? 'page' : undefined"
          @click="setViewAndTop(item.id)"
        >
          <Icon :name="item.icon" :size="20" /><span class="flex-1 text-left" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ t(item.labelKey) }}</span><span v-if="item.id === 'accesos'" class="nav-count ml-auto min-w-[23px] rounded-[10px] bg-card px-1.5 py-0.5 text-center text-[10px] font-semibold text-muted-foreground tabular-nums" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ activeCount }}</span><span v-else-if="item.id === 'peticiones' && openRequests.length > 0" class="nav-badge-warm nav-count ml-auto min-w-[23px] rounded-[10px] px-1.5 py-0.5 text-center text-[10px] font-semibold tabular-nums" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ openRequests.length }}</span>
        </Button>
        <span class="nav-label tools-label mt-[25px] mb-2.5 px-4 text-[10px] font-medium text-muted-foreground" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ t("c.tools") }}</span>
        <Button
          v-for="item in navItems.slice(5)"
          :key="item.id"
          variant="ghost"
          type="button"
          :class="`nav-item flex min-h-[44px] shrink-0 items-center gap-[13px] rounded-full px-[15px] text-[13px] ${sidebarCollapsed ? 'md:justify-center' : 'justify-start'} ${view === item.id ? 'bg-secondary font-semibold text-primary hover:bg-secondary hover:text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`"
          :aria-label="item.id === 'peticiones' && openRequests.length > 0 ? `${t(item.labelKey)} (${openRequests.length})` : t(item.labelKey)"
          :aria-current="view === item.id ? 'page' : undefined"
          @click="setViewAndTop(item.id)"
        >
          <Icon :name="item.icon" :size="20" /><span class="flex-1 text-left" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ t(item.labelKey) }}</span><span v-if="item.id === 'accesos'" class="nav-count ml-auto min-w-[23px] rounded-[10px] bg-card px-1.5 py-0.5 text-center text-[10px] font-semibold text-muted-foreground tabular-nums" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ activeCount }}</span><span v-else-if="item.id === 'peticiones' && openRequests.length > 0" class="nav-badge-warm nav-count ml-auto min-w-[23px] rounded-[10px] px-1.5 py-0.5 text-center text-[10px] font-semibold tabular-nums" :class="sidebarCollapsed ? 'md:hidden' : ''">{{ openRequests.length }}</span>
        </Button>
      </nav>
      <div class="mt-auto grid gap-2">
        <Separator />
        <button
          type="button"
          class="nav-item flex min-h-[44px] items-center gap-[13px] rounded-full px-[15px] text-left text-[13px] outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          :class="[sidebarCollapsed ? 'md:justify-center' : 'justify-start', view === 'apidocs' ? 'bg-secondary font-semibold text-primary hover:bg-secondary hover:text-primary' : 'text-muted-foreground']"
          :aria-label="t('c.nav.apiDocs')"
          :aria-current="view === 'apidocs' ? 'page' : undefined"
          @click="setViewAndTop('apidocs')"
        >
          <Icon name="scroll-text" :size="20" /><span :class="sidebarCollapsed ? 'md:hidden' : ''">{{ t("c.nav.apiDocs") }}</span>
        </button>
        <button
          type="button"
          class="nav-item flex min-h-[44px] w-full items-center gap-[13px] rounded-full px-[15px] text-left text-[13px] outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          :class="[sidebarCollapsed ? 'md:justify-center' : 'justify-start', view === 'ajustes' ? 'bg-secondary font-semibold text-primary hover:bg-secondary hover:text-primary' : 'text-muted-foreground']"
          :aria-label="t('c.nav.settings')"
          :aria-current="view === 'ajustes' ? 'page' : undefined"
          @click="setViewAndTop('ajustes')"
        >
          <Icon name="settings" :size="20" /><span :class="sidebarCollapsed ? 'md:hidden' : ''">{{ t("c.nav.settings") }}</span>
        </button>
      </div>
      <div class="side-bottom grid gap-2">
        <DropdownMenu v-if="showLocalSessionControls">
          <DropdownMenuTrigger as-child>
            <button type="button" class="profile profile-button flex w-full items-center gap-2 rounded-lg p-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50" :class="sidebarCollapsed ? 'md:justify-center' : ''" :aria-label="t('c.role.admin')">
              <span class="avatar avatar-owner soft size-9 shrink-0 rounded-full"><Icon name="shield-check" :size="16" /></span>
              <span class="grid min-w-0 flex-1 text-left text-sm leading-tight" :class="sidebarCollapsed ? 'md:hidden' : ''"><strong class="truncate text-[11px] font-semibold">{{ t("c.role.admin") }}</strong><small class="block truncate text-[10px] font-normal text-muted-foreground">{{ t("c.role.session") }}</small></span>
              <Icon name="chevrons-up-down" :size="16" class="ml-auto shrink-0 text-muted-foreground" :class="sidebarCollapsed ? 'md:hidden' : ''" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" :side-offset="4" class="w-(--reka-dropdown-menu-trigger-width) min-w-56 rounded-lg">
            <DropdownMenuLabel class="p-0 font-normal">
              <div class="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <span class="avatar avatar-owner soft size-9 shrink-0 rounded-full"><Icon name="shield-check" :size="16" /></span>
                <div class="grid flex-1 text-left text-sm leading-tight">
                  <span class="truncate text-[11px] font-semibold">{{ t("c.role.admin") }}</span>
                  <span class="text-muted-foreground truncate text-xs">{{ t("c.role.session") }}</span>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem :disabled="loggingOut" @select="doLogout">
              <Icon name="log-out" :size="16" />{{ t("c.auth.logout") }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div v-else class="profile flex items-center gap-2 rounded-lg p-2" :class="sidebarCollapsed ? 'md:justify-center' : ''">
          <div class="avatar avatar-owner soft size-9 shrink-0 rounded-full"><Icon name="shield-check" :size="16" /></div>
          <span class="grid min-w-0 flex-1 text-sm leading-tight" :class="sidebarCollapsed ? 'md:hidden' : ''"><strong class="truncate text-[11px] font-semibold">{{ t("c.role.admin") }}</strong><small class="block truncate text-[10px] font-normal text-muted-foreground">{{ t("c.role.session") }}</small></span>
        </div>
      </div>
      </div>
    </aside>

    <section id="main-content" tabindex="-1" class="workspace @container/main grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-clip bg-background">
      <header class="topbar sticky top-0 z-30 flex h-[65px] min-w-0 items-center gap-2 border-b border-border bg-background px-[23px] md:h-[78px] md:px-[34px]">
        <Button variant="ghost" size="icon" class="shrink-0 md:hidden" type="button" data-testid="mobile-drawer-toggle" aria-controls="mobile-drawer" :aria-label="t('c.nav.toggleSidebar')" :aria-expanded="mobileDrawerOpen" @click="toggleMobileDrawer()">
          <Icon name="menu" :size="20" />
        </Button>
        <Button v-if="!mobileSearchMounted" variant="ghost" class="gap-2 px-1 text-lg font-semibold tracking-tight md:hidden" type="button" :aria-label="t('c.brand.home')" @click="setViewAndTop('inicio')">
          <img class="size-7" :src="logoUrl" alt="" aria-hidden="true" />
          <span>giltza<span class="text-primary">.</span></span>
        </Button>
        <Button variant="ghost" size="icon" class="hidden shrink-0 md:inline-flex -ml-1" type="button" :aria-label="t('c.nav.toggleSidebar')" @click="toggleSidebar">
          <Icon name="panel-left" :size="18" />
        </Button>
        <Separator orientation="vertical" class="mx-1 hidden data-[orientation=vertical]:h-4 sm:block" />
        <Breadcrumb class="max-md:hidden">
          <BreadcrumbList class="items-center gap-4 text-[11px]">
            <BreadcrumbItem class="hidden md:inline-flex">
              <BreadcrumbLink href="#" @click.prevent="setViewAndTop('inicio')">{{ t("c.home.name") }}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator class="hidden md:flex" />
            <BreadcrumbItem>
              <BreadcrumbPage class="font-medium text-foreground">{{ titles[view] }}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <Transition name="mobile-search" @after-leave="onMobileSearchAfterLeave">
        <div v-if="mobileSearchExpanded" class="mobile-search-wrap min-w-0 flex-1 md:hidden">
          <Popover v-model:open="mobileSearchOpen">
            <PopoverAnchor as-child>
              <div class="search-bar mobile-search-bar flex items-center">
                <Button variant="ghost" size="icon" class="size-11 shrink-0 focus-visible:ring-0" type="button" :aria-label="t('c.form.close')" @click="() => closeMobileSearch(true)">
                  <Icon name="arrow-left" :size="20" />
                </Button>
                <div class="relative flex min-w-0 flex-1 items-center self-stretch">
                <Input
                  id="mobile-search-input"
                  v-model="query"
                  class="h-full min-w-0 flex-1 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
                  :placeholder="t('c.search')"
                  :aria-label="t('c.search')"
                  role="combobox"
                  aria-haspopup="listbox"
                  :aria-expanded="mobileSearchOpen"
                  :aria-controls="mobileSearchOpen ? 'palette-mobile-scroll' : undefined"
                  :aria-activedescendant="mobileSearchOpen && highlightValue ? `palette-mobile-${highlightValue}` : undefined"
                  @focus="mobileSearchOpen = true"
                  @input="mobileSearchOpen = true"
                  @keydown="onMobileSearchKeydown"
                />
                </div>
                <Button v-if="query" variant="ghost" size="icon" class="size-11 shrink-0 focus-visible:ring-0" type="button" :aria-label="t('c.searchClear')" @click="clearSearch('mobile-search-input')">
                  <Icon name="x" :size="20" />
                </Button>
              </div>
            </PopoverAnchor>
              <PopoverContent align="end" :side-offset="6" class="search-view w-[min(92vw,380px)]">
                <Command :search="query" :model-value="highlightValue" @update:model-value="(v: string) => (highlightValue = v)">
                  <CommandList id="palette-mobile-scroll">
                    <CommandEmpty>{{ t("c.searchEmpty") }}</CommandEmpty>
                    <CommandGroup v-if="palettePeople.length" :heading="t('c.searchPeople')">
                      <CommandItem v-for="g in palettePeople" :key="g.slug" :item-id="`palette-mobile-persona-${g.slug}`" :value="`persona-${g.slug}`" @select="goToGuest(g)">
                        <span class="avatar soft size-7 shrink-0 text-xs">{{ initialsOf(g.name) }}</span>
                        <span class="min-w-0 flex-1 truncate">{{ g.name }}</span>
                        <small class="shrink-0 text-xs text-muted-foreground">{{ relationLabel(g.relation) }}</small>
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator v-if="palettePeople.length && paletteDevices.length" />
                    <CommandGroup v-if="paletteDevices.length" :heading="t('c.searchDevices')">
                      <CommandItem v-for="d in paletteDevices" :key="d.id" :item-id="`palette-mobile-dispositivo-${d.id}`" :value="`dispositivo-${d.id}`" @select="goToDevice()">
                        <Icon name="lock-keyhole" :size="16" />
                        <span class="min-w-0 flex-1 truncate">{{ d.name }}</span>
                        <small class="shrink-0 text-xs text-muted-foreground">{{ d.domain }}</small>
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator v-if="palettePeople.length || paletteDevices.length" />
                    <CommandGroup v-if="paletteLinks.length" :heading="t('c.searchGo')">
                      <CommandItem v-for="l in paletteLinks" :key="l.id" :item-id="`palette-mobile-${l.id}`" :value="l.id" @select="l.run">
                        <Icon :name="l.icon" :size="16" />
                        <span>{{ l.label }}</span>
                      </CommandItem>
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
          </Popover>
        </div>
        </Transition>
        <div class="top-actions relative ml-auto flex max-md:min-w-0 max-md:flex-1 items-center justify-end gap-2" :class="mobileSearchMounted ? 'max-md:hidden' : ''">
          <Button v-if="!mobileSearchMounted" ref="mobileSearchToggleRef" variant="ghost" size="icon" class="md:hidden" type="button" :aria-label="t('c.search')" :aria-expanded="mobileSearchExpanded" aria-controls="mobile-search-input" @click="openMobileSearch()">
            <Icon name="search" :size="18" />
          </Button>
          <div class="hidden md:block">
            <Popover v-model:open="searchOpen">
              <PopoverAnchor as-child>
                <div class="search-bar flex w-60 items-center gap-1 pr-1.5 pl-4 lg:w-72">
                  <Icon name="search" :size="20" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <Input
                    id="global-search-input"
                    v-model="query"
                    class="h-full min-w-0 flex-1 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
                  :placeholder="t('c.search')"
                  :aria-label="t('c.search')"
                  role="combobox"
                  aria-haspopup="listbox"
                  :aria-expanded="searchOpen"
                  :aria-controls="searchOpen ? 'palette-desktop-scroll' : undefined"
                  :aria-activedescendant="searchOpen && highlightValue ? `palette-desktop-${highlightValue}` : undefined"
                  @focus="searchOpen = true"
                  @input="searchOpen = true"
                  @keydown="onSearchKeydown"
                  />
                  <Button v-if="query" variant="ghost" size="icon" class="size-10 shrink-0 focus-visible:ring-0" type="button" :aria-label="t('c.searchClear')" @click="clearSearch('global-search-input')">
                    <Icon name="x" :size="18" />
                  </Button>
                  <kbd v-else class="mr-1.5 hidden shrink-0 rounded-[5px] border px-1.5 py-1 text-[10px] text-muted-foreground opacity-80 lg:block" aria-hidden="true">⌘K</kbd>
                </div>
              </PopoverAnchor>
              <PopoverContent align="start" :side-offset="6" class="search-view w-[min(92vw,380px)]">
                <Command :search="query" :model-value="highlightValue" @update:model-value="(v: string) => (highlightValue = v)">
                  <CommandList id="palette-desktop-scroll">
                    <CommandEmpty>{{ t("c.searchEmpty") }}</CommandEmpty>
                    <CommandGroup v-if="palettePeople.length" :heading="t('c.searchPeople')">
                      <CommandItem v-for="g in palettePeople" :key="g.slug" :item-id="`palette-desktop-persona-${g.slug}`" :value="`persona-${g.slug}`" @select="goToGuest(g)">
                        <span class="avatar soft size-7 shrink-0 text-xs">{{ initialsOf(g.name) }}</span>
                        <span class="min-w-0 flex-1 truncate">{{ g.name }}</span>
                        <small class="shrink-0 text-xs text-muted-foreground">{{ relationLabel(g.relation) }}</small>
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator v-if="palettePeople.length && paletteDevices.length" />
                    <CommandGroup v-if="paletteDevices.length" :heading="t('c.searchDevices')">
                      <CommandItem v-for="d in paletteDevices" :key="d.id" :item-id="`palette-desktop-dispositivo-${d.id}`" :value="`dispositivo-${d.id}`" @select="goToDevice()">
                        <Icon name="lock-keyhole" :size="16" />
                        <span class="min-w-0 flex-1 truncate">{{ d.name }}</span>
                        <small class="shrink-0 text-xs text-muted-foreground">{{ d.domain }}</small>
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator v-if="palettePeople.length || paletteDevices.length" />
                    <CommandGroup v-if="paletteLinks.length" :heading="t('c.searchGo')">
                      <CommandItem v-for="l in paletteLinks" :key="l.id" :item-id="`palette-desktop-${l.id}`" :value="l.id" @select="l.run">
                        <Icon :name="l.icon" :size="16" />
                        <span>{{ l.label }}</span>
                      </CommandItem>
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </div>
          <span class="hidden h-[22px] border-l md:block" aria-hidden="true" />
          <span class="avatar soft relative hidden size-8 shrink-0 place-items-center rounded-full text-[10px] font-semibold md:grid" :class="status && !status.haConnected ? 'avatar-ha-offline' : ''" role="img" :aria-label="`Home Assistant: ${haLine}`" :title="`Home Assistant: ${haLine}`"><Icon :name="status && !status.haConnected ? 'wifi-off' : 'wifi'" :size="15" /><span class="status-dot absolute right-0 bottom-0 ring-2 ring-background" :class="status && !status.haConnected ? 'is-offline' : ''" aria-hidden="true" /></span>
        </div>
      </header>
      <div class="content mx-auto grid w-full max-w-[1550px] grid-cols-[minmax(0,1fr)] content-start gap-6 px-[18px] pt-6 pb-0 md:px-[34px] md:pt-8">
        <div v-if="view !== 'ajustes'" class="page-heading mb-2 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p class="eyebrow m-0">{{ eyebrows[view] }}</p>
            <h1 class="m-0 mt-1">{{ titles[view] }}</h1>
            <p class="m-0 mt-1 text-muted-foreground">{{ descriptions[view] }}</p>
          </div>
          <div class="heading-actions flex items-center gap-2.5">
            <Button v-if="view === 'accesos' || view === 'inicio'" class="primary-button" type="button" @click="openCreate">
              <Icon name="plus" :size="17" /> {{ t("c.newAccess") }}
            </Button>
          </div>
        </div>

        <template v-if="view === 'inicio'">
          <div v-if="!welcomeDismissed" class="welcome-card">
            <div class="welcome-copy">
              <div class="flex">
                <Button variant="ghost" size="icon" class="-mt-1 -ml-1 mb-1 size-11 shrink-0 text-muted-foreground hover:text-foreground" type="button" :aria-label="t('c.welcome.dismiss')" @click="dismissWelcome"><Icon name="x" :size="20" /></Button>
              </div>
              <h2>{{ t("c.welcome.title") }}</h2>
              <p>{{ t("c.welcome.body") }}</p>
              <Button type="button" @click="openCreate"><Icon name="plus" :size="18" />{{ t("c.addPerson") }}<Icon name="arrow-right" :size="17" /></Button>
            </div>
            <div class="door-scene" aria-hidden="true">
              <div class="scene-orbit" /><div class="scene-orbit orbit-two" /><div class="scene-floor" />
              <div class="illustrated-door"><div class="door-panel" /><div class="door-panel lower" /><span class="door-handle" /><div class="door-knob" /></div>
              <div class="floating-key"><Icon name="key-round" :size="35" /></div>
              <div class="floating-check"><Icon name="check" :size="20" /></div>
              <div class="floating-lock"><Icon name="lock-keyhole" :size="21" /><span>{{ t("c.ha.connected") }}</span></div>
            </div>
          </div>
          <div class="metrics grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Card class="@container/card tone-sage">
              <CardHeader>
                <CardDescription>{{ t("c.m.active") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ activeCount }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="arrow-up-right" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="line-clamp-1 flex gap-2 font-medium">{{ t("c.m.activeNote") }}</div>
              </CardFooter>
            </Card>
            <Card class="@container/card tone-lilac">
              <CardHeader>
                <CardDescription>{{ t("c.m.expiring") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ expiringToday }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="clock-3" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="line-clamp-1 flex gap-2 font-medium">{{ t("c.m.expiringNote") }}</div>
              </CardFooter>
            </Card>
            <Card class="@container/card tone-peach">
              <CardHeader>
                <CardDescription>{{ t("c.m.last") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ lastAccess ? lastAccess.label : t("c.m.lastNever") }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="arrow-down-right" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="text-muted-foreground break-all">{{ lastAccess ? lastAccess.entity : t("c.m.lastNote") }}</div>
              </CardFooter>
            </Card>
            <Card class="@container/card tone-sand">
              <CardHeader>
                <CardDescription>{{ t("c.m.pendingRequests") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ openRequests.length }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="clock-3" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="line-clamp-1 flex gap-2 font-medium">{{ t("c.m.pendingRequestsNote") }}</div>
              </CardFooter>
            </Card>
          </div>
          <div class="grid min-w-0 gap-5 lg:grid-cols-[1.5fr_1fr]">
            <div class="view-panel flex min-w-0 h-full flex-col overflow-hidden border bg-card">
              <div class="flex items-start justify-between gap-2 p-5 pb-3">
                <div>
                  <h2 class="m-0 text-sm font-semibold">{{ t("c.nav.activity") }}</h2>
                  <p class="m-0 mt-1.5 text-[10px] text-muted-foreground">{{ t("c.m.chartTitle") }}</p>
                </div>
                <span class="flex items-center gap-1.5 rounded-lg border px-2 py-[7px] text-[9px] whitespace-nowrap text-muted-foreground"><Icon name="calendar-days" :size="15" />{{ t("c.m.chartTitle") }}</span>
              </div>
              <div class="chart-summary mx-5 mb-5 flex items-baseline gap-4">
                <strong class="text-[25px] font-semibold tracking-[-0.9px] tabular-nums">{{ weekBars.reduce((a, b) => a + b.n, 0) }} <span class="text-[10px] font-normal text-muted-foreground">{{ t("c.data.totalEvents") }}</span></strong>
              </div>
              <div class="access-chart" role="img" :aria-label="`${t('c.m.chartTitle')}: ${weekBars.reduce((a, b) => a + b.n, 0)} ${t('c.data.totalEvents')}`">
                <div class="chart-labels" aria-hidden="true">
                  <span v-for="tick in chartTicks" :key="tick">{{ tick }}</span>
                </div>
                <div class="chart-plot">
                  <div class="chart-grid" aria-hidden="true"><i v-for="n in 5" :key="n" /></div>
                  <div class="bars">
                    <div v-for="(bar, i) in weekBars" :key="i" class="bar-group">
                      <div class="bar-pair">
                        <div class="bar primary-bar" :style="{ height: `${(bar.top / chartAxisMax) * 100}%` }" />
                        <div class="bar secondary-bar" :style="{ height: `${(bar.other / chartAxisMax) * 100}%` }" />
                      </div>
                      <span>{{ bar.label }}</span>
                    </div>
                  </div>
                </div>
              </div>
              <div class="chart-legend">
                <span><i class="primary-legend" aria-hidden="true" />{{ chartTopDeviceName }}</span>
                <span><i class="secondary-legend" aria-hidden="true" />{{ t("c.m.chartOthers") }}</span>
              </div>
            </div>
            <section class="view-panel flex min-w-0 flex-col overflow-hidden border bg-card" :aria-label="t('c.title.devices')">
              <div class="flex items-start justify-between gap-2 p-5 pb-3">
                <div>
                  <h2 class="m-0 text-sm font-semibold">{{ t("c.title.devices") }}</h2>
                  <p class="m-0 mt-1.5 text-[10px] text-muted-foreground">{{ t("c.desc.devices") }}</p>
                </div>
                <Button variant="ghost" size="icon" type="button" :aria-label="t('c.title.devices')" @click="setViewAndTop('dispositivos')"><Icon name="arrow-up-right" :size="19" /></Button>
              </div>
              <div v-if="devices.length > 0">
                <div v-for="(device, i) in devices.slice(0, 4)" :key="device.id" class="flex items-center gap-2.5 border-b px-[18px] py-[14px]">
                  <span class="grid size-[39px] shrink-0 place-items-center rounded-[13px] text-primary" :class="i % 2 ? 'bg-lilac' : 'bg-sage'"><Icon :name="presentDevice(device).icon" :size="22" /></span>
                  <span class="min-w-0 flex-1">
                    <strong class="block truncate text-[11px] font-medium" :title="device.name">{{ device.name }}</strong>
                    <small class="block truncate text-[9px] text-muted-foreground" :title="device.entity_id">{{ device.entity_id }}</small>
                  </span>
                  <span class="flex items-center gap-1.5 text-[9px] whitespace-nowrap text-muted-foreground"><span class="status-dot" />{{ t(presentDevice(device).labelKey) }}</span>
                </div>
                <div v-if="devices.length > 0" class="mx-[17px] mt-[15px] flex items-center gap-[7px] rounded-[10px] bg-sage px-2.5 py-[11px] text-[10px] text-primary">
                  <Icon name="shield-check" :size="17" /><span class="flex-1">{{ t("c.ha.connected") }}</span><Icon name="check" :size="16" />
                </div>
              </div>
              <p v-else class="m-0 p-5 text-sm text-muted-foreground">{{ t("c.dev.empty") }}</p>
              <button type="button" class="mt-auto flex items-center justify-between px-5 py-[15px] text-[10px] font-medium text-primary" @click="setViewAndTop('dispositivos')">{{ t("c.title.devices") }}<Icon name="arrow-right" :size="17" /></button>
            </section>
          </div>
          <div class="grid min-w-0 gap-5 lg:grid-cols-[1.5fr_1fr]">
            <section class="view-panel flex min-w-0 flex-col overflow-hidden border bg-card" :aria-label="t('c.people.title')">
              <div class="flex items-start justify-between gap-2 p-5 pb-3">
                <div>
                  <h2 class="m-0 text-sm font-semibold">{{ t("c.people.title") }}</h2>
                  <p class="m-0 mt-1.5 text-[10px] text-muted-foreground">{{ t("c.people.sub") }}</p>
                </div>
                <button type="button" class="card-link-mod flex items-center gap-[7px] text-[10px] font-medium whitespace-nowrap text-primary" @click="setViewAndTop('accesos')">{{ t("c.m.viewAll") }}<Icon name="arrow-right" :size="16" /></button>
              </div>
              <div class="relative min-w-0 overflow-x-auto">
                <table v-if="guests.length > 0" class="recent-guests-table w-full text-left whitespace-nowrap">
                  <thead>
                    <tr>
                      <th scope="col">{{ t("c.th.person") }}</th>
                      <th scope="col">{{ t("c.th.status") }}</th>
                      <th scope="col">{{ t("c.th.expiry") }}</th>
                      <th scope="col"><span class="sr-only">{{ t("c.th.actions") }}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="person in guests.slice(0, 4)" :key="person.slug">
                      <td>
                        <span class="flex items-center gap-2.5">
                          <span :class="`avatar avatar-${colorOf(person.slug)} grid size-8 shrink-0 place-items-center rounded-full text-[9px]`">{{ initialsOf(person.name) }}</span>
                          <span class="min-w-0"><strong class="block truncate text-[11px] font-medium" :title="person.name">{{ person.name }}</strong><small class="block text-[9px] text-muted-foreground">{{ relationLabel(person.relation) }}</small></span>
                        </span>
                      </td>
                      <td><span :class="guestStatusMeta(person).pillClass"><span class="inline-block size-1.5 rounded-full bg-current" /> {{ t(guestStatusMeta(person).labelKey) }}</span></td>
                      <td class="text-[10px] text-muted-foreground">{{ expiryLabel(person) }}</td>
                      <td><Button variant="ghost" size="icon" type="button" :aria-label="person.name" @click="setViewAndTop('accesos')"><Icon name="chevron-right" :size="18" /></Button></td>
                    </tr>
                  </tbody>
                </table>
                <p v-else class="m-0 p-5 text-sm text-muted-foreground">{{ t("c.empty.none") }}</p>
              </div>
            </section>
            <section class="view-panel flex min-w-0 flex-col overflow-hidden border bg-card" :aria-label="t('c.m.recentTitle')">
              <div class="flex items-start justify-between gap-2 p-5 pb-3">
                <h2 class="m-0 text-sm font-semibold">{{ t("c.m.recentTitle") }}</h2>
                <Button variant="ghost" size="icon" type="button" :aria-label="t('c.m.viewAll')" @click="setViewAndTop('actividad')"><Icon name="arrow-up-right" :size="19" /></Button>
              </div>
              <div v-if="activity.length > 0" class="timeline-list px-5">
                <article v-for="event in activity.slice(0, 5)" :key="event.id" class="event-row relative flex items-start gap-[11px] py-[13px]">
                  <span class="event-icon grid size-[29px] shrink-0 place-items-center rounded-full bg-sage text-primary"><Icon :name="eventIconName(eventIcon(Boolean(event.success)))" :size="16" /></span>
                  <span class="event-copy grid min-w-0 flex-1">
                    <strong class="text-[10px] font-medium break-words">{{ recentTitle(event) }}</strong>
                    <small class="text-[8px] text-muted-foreground">{{ formatEventDate(event.createdAt) }}</small>
                  </span>
                </article>
              </div>
              <p v-else class="m-0 p-5 text-sm text-muted-foreground">{{ t("c.m.lastNever") }}</p>
              <button type="button" class="mt-auto flex items-center justify-between px-5 py-[15px] text-[10px] font-medium text-primary" @click="setViewAndTop('actividad')">{{ t("c.m.viewAll") }}<Icon name="arrow-right" :size="17" /></button>
            </section>
          </div>
        </template>

        <template v-if="view === 'accesos'">
          <div v-if="pubDisplayState !== 'unknown'" :class="pubClass" class="login-note pub-banner" role="status">
            <Icon :name="pubIcon" :size="14" />
            <span class="pub-text">{{ pubText }}</span>
            <span class="pub-actions">
              <a
                v-if="pubDisplayState !== 'ok' && pubDisplayState !== 'checking'"
                class="pub-doc font-medium underline underline-offset-4 hover:text-foreground"
                :href="pubDocUrl"
                target="_blank"
                rel="noopener"
                >{{ t("c.pub.doc") }}</a
              >
              <Button variant="ghost" size="sm" class="text-button" type="button" :disabled="pubState === 'checking'" @click="refreshPublicHealth">
                {{ t("c.pub.retry") }}
              </Button>
            </span>
          </div>
          <div class="metrics summary-strip">
            <div><strong>{{ dataSummary.activeGuests }}</strong><span>{{ t("c.data.activeGuests") }}</span></div>
            <div><strong>{{ dataSummary.expiredGuests }}</strong><span>{{ t("c.data.expiredGuests") }}</span></div>
            <div><strong>{{ dataSummary.revokedGuests }}</strong><span>{{ t("c.data.revokedGuests") }}</span></div>
            <div><strong>{{ guests.length }}</strong><span>{{ t("c.data.guests") }}</span></div>
          </div>
          <section class="people-section grid min-w-0 gap-4" :aria-label="t('c.people.sectionLabel')">
            <div class="section-heading flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 class="m-0 text-lg font-semibold">{{ t("c.people.title") }}</h2>
                <p class="m-0 text-sm text-muted-foreground">{{ t("c.people.sub") }}</p>
              </div>
              <Button variant="outline" size="sm" class="subtle-button" type="button" @click="openCreate"><Icon name="plus" :size="16" /> {{ t("c.addPerson") }}</Button>
            </div>
            <div class="table-toolbar flex flex-wrap items-center justify-between gap-3">
              <div class="filter-tabs inline-flex flex-wrap gap-1 rounded-full bg-muted p-1" role="group" :aria-label="t('c.filter.label')">
                <button
                  v-for="item in filterOptions"
                  :key="item.value"
                  type="button"
                  :class="filter === item.value ? 'filter-tab selected rounded-full bg-background px-3 py-1 text-sm shadow-xs' : 'filter-tab rounded-full px-3 py-1 text-sm text-muted-foreground hover:text-foreground'"
                  :aria-pressed="filter === item.value"
                  @click="filter = item.value"
                >
                  {{ t(item.labelKey) }}<span v-if="item.value === 'all'" class="ml-1 tabular-nums">{{ guests.length }}</span>
                </button>
              </div>
              <label class="search-box relative block w-full max-w-64"><span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"><Icon name="search" :size="15" /></span><Input v-model="query" class="h-[42px] rounded-full border-transparent bg-muted pl-9 shadow-none" :placeholder="t('c.search')" :aria-label="t('c.search')" /></label>
            </div>
            <div class="min-w-0 overflow-x-auto rounded-[21px] border bg-card shadow-xs">
            <table class="people-table w-full table-fixed text-left">
              <colgroup>
                <col class="col-person" style="width:26%" />
                <col class="col-perms" style="width:30%" />
                <col class="col-expiry" style="width:17%" />
                <col class="col-status" style="width:13%" />
                <col class="col-actions" style="width:14%" />
              </colgroup>
              <thead class="table-head bg-muted/60 text-xs text-muted-foreground max-[700px]:sr-only">
                <tr>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.th.person") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.th.perms") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.th.expiry") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.th.status") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium"><span class="sr-only">{{ t("c.th.actions") }}</span></th>
                </tr>
              </thead>
              <tbody>
              <tr v-for="person in pagedGuests" :key="person.slug" :class="`person-row${guestIsTerminal(person) ? ' revoked-row' : ''} border-t max-[700px]:block max-[700px]:border-b max-[700px]:py-2`">
                <td class="person-cell px-4 py-3 max-[700px]:block">
                  <div class="person-inner flex items-center gap-3">
                    <div :class="`avatar avatar-${colorOf(person.slug)} size-9`">{{ initialsOf(person.name) }}</div>
                    <div class="min-w-0 flex-1">
                      <strong class="block break-words" :title="person.name">{{ person.name }}</strong
                      ><small class="text-xs text-muted-foreground">{{ relationLabel(person.relation) }}</small>
                    </div>
                  </div>
                </td>
                <td class="permission-cell px-4 py-3 max-[700px]:block">
                  <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.th.perms") }}</span>
                  <div class="permission-inner flex flex-wrap gap-1">
                    <Badge v-for="entity in person.entities" :key="entity.id" variant="secondary" class="permission-chip max-w-full"
                      ><Icon :name="presentDevice({ entity_id: entity.entityId, domain: entity.domain, state: null }).icon" :size="12" />{{ entity.name }}</Badge
                    >
                  </div>
                </td>
                <td class="expiry-cell px-4 py-3 max-[700px]:block"><span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.th.expiry") }}</span><span class="expiry-inner inline-flex max-w-full items-center gap-1.5 text-sm"><Icon name="clock-3" :size="14" /><span>{{ expiryLabel(person) }}</span></span></td>
                <td class="status-cell px-4 py-3 max-[700px]:block">
                  <span class="cell-field-label cell-field-label-sr sr-only">{{ t("c.th.status") }}</span>
                  <span v-if="guestBindState(person) && 'remaining' in guestBindState(person)!" class="inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400"><Icon name="clock-3" :size="12" /> {{ t("c.bind.countdownShort", { time: fmtBindRemaining((guestBindState(person) as { remaining: number }).remaining) }) }}</span>
                  <span v-else-if="guestBindState(person)" class="inline-flex items-center gap-1.5 rounded-full bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive"><Icon name="clock-3" :size="12" /> {{ t("c.bind.expiredShort") }}</span>
                  <span v-else :class="guestStatusMeta(person).pillClass"><span class="inline-block size-1.5 rounded-full bg-current" /> {{ t(guestStatusMeta(person).labelKey) }}</span>
                </td>
                <td class="row-actions px-4 py-3 max-[700px]:block">
                  <div class="row-actions-inner flex items-center justify-end gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    class="more-action"
                    type="button"
                    :aria-label="t('c.person.edit', { name: person.name })"
                    :title="t('c.person.edit', { name: person.name })"
                    @click="openEdit(person)"
                  >
                    <Icon name="pencil" :size="16" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="more-action"
                    type="button"
                    :aria-label="t('c.row.link')"
                    :title="t('c.row.link')"
                    @click="copyLink(person.slug)"
                  >
                    <Icon name="link-2" :size="16" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="more-action"
                    type="button"
                    :aria-label="t('c.row.activity', { name: person.name })"
                    :title="t('c.row.activity', { name: person.name })"
                    @click="viewGuestActivity(person)"
                  >
                    <Icon name="activity" :size="16" />
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="more-action"
                        type="button"
                        :aria-label="t('c.row.menu', { name: person.name })"
                        :title="t('c.row.menu', { name: person.name })"
                        :data-menu-trigger="person.slug"
                      >
                        <Icon name="ellipsis" :size="16" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" class="min-w-52">
                      <DropdownMenuItem @select="openQr(person.slug)">
                        <Icon name="qr-code" :size="15" /> {{ t("c.menu.qr") }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @select="regenerateLink(person.slug)">
                        <Icon name="refresh-cw" :size="15" /> {{ t("c.menu.regenerate") }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @select="openEditDevices(person)">
                        <Icon name="smartphone" :size="15" /> {{ t("c.menu.devices") }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @select="openDuplicate(person)">
                        <Icon name="copy" :size="15" /> {{ t("c.menu.duplicate") }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @select="togglePerson(person.slug)">
                        <Icon v-if="Boolean(person.active)" name="shield-off" :size="15" />
                        <Icon v-else name="check" :size="15" />
                        {{ Boolean(person.active) ? t("c.menu.revoke") : t("c.menu.restore") }}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem class="text-destructive focus:text-destructive" @select="deletePerson(person.slug)">
                        <Icon name="trash-2" :size="15" /> {{ t("c.menu.delete") }}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  </div>
                </td>
              </tr>
              <tr v-if="loaded && visibleGuests.length === 0">
                <td colspan="5"><div class="empty-state p-6 text-center text-sm text-muted-foreground" role="status">{{ guests.length === 0 && !query ? t("c.empty.none") : t("c.empty") }}</div></td>
              </tr>
              <tr v-if="!loaded">
                <td colspan="5"><div class="empty-state p-6 text-center text-sm text-muted-foreground" role="status">{{ t("c.n.loading") }}</div></td>
              </tr>
              </tbody>
            </table>
            </div>
            <div class="table-foot flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <span role="status">{{ t("c.foot.showing", { shown: visibleGuests.length, total: guests.length }) }}</span>
              <div class="ml-auto flex flex-wrap items-center gap-3">
                <span class="access-pagination flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.firstPage')" :disabled="currentAccessPage === 1" @click="accessPage = 1"><Icon name="chevrons-left" :size="16" /></Button>
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.prevPage')" :disabled="currentAccessPage === 1" @click="accessPage = currentAccessPage - 1"><Icon name="chevron-left" :size="16" /></Button>
                  <span role="status" class="text-center tabular-nums sm:min-w-24">{{ t("c.act.pageOf", { page: currentAccessPage, pageCount: accessPages }) }}</span>
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.nextPage')" :disabled="currentAccessPage === accessPages" @click="accessPage = currentAccessPage + 1"><Icon name="chevron-right" :size="16" /></Button>
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.lastPage')" :disabled="currentAccessPage === accessPages" @click="accessPage = accessPages"><Icon name="chevrons-right" :size="16" /></Button>
                </span>
                <Select :model-value="accessPageSize" @update:model-value="(v: string | number) => { accessPageSize = Number(v); accessPage = 1; }">
                  <SelectTrigger class="h-8 w-[76px] text-xs" :aria-label="t('c.foot.rowsPerPage')">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="n in [10, 25, 50, 100]" :key="n" :value="n">{{ n }}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </section>
        </template>

        <section v-if="view === 'dispositivos'" class="devices-view grid gap-4">
          <div class="view-panel grid gap-4">
            <div class="view-panel-intro flex flex-wrap items-center gap-3">
              <span class="lock-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="lock-keyhole" :size="18" /></span>
              <div class="min-w-0 flex-1">
                <h2 class="m-0 text-lg font-semibold">{{ t("c.dev.title") }}</h2>
                <p class="m-0 text-sm text-muted-foreground">{{ t("c.dev.sub", { n: devices.length }) }}</p>
              </div>
              <Button class="primary-button discover-button" type="button" @click="startDiscovery"><Icon name="plus" :size="16" /> {{ t("c.dev.add") }}</Button>
            </div>
            <div class="mt-4 min-w-0 overflow-x-auto rounded-[21px] border bg-card shadow-xs">
              <table class="devices-table w-full table-fixed text-left">
                <colgroup>
                  <col style="width:34%" />
                  <col style="width:18%" />
                  <col style="width:18%" />
                  <col style="width:16%" />
                  <col style="width:14%" />
                </colgroup>
                <thead class="bg-muted/60 text-xs text-muted-foreground max-[700px]:sr-only">
                  <tr>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("c.dev.colDevice") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("c.dev.colStatus") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("c.dev.colPeople") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("c.dev.colConnection") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium"><span class="sr-only">{{ t("c.th.actions") }}</span></th>
                  </tr>
                </thead>
                <tbody>
                  <DeviceRow v-for="device in pagedDevices" :key="device.id" :device="device" detailed @remove="removeDevice" @rename="renameDevice" />
                  <tr v-if="devices.length === 0">
                    <td colspan="5"><div class="empty-state p-6 text-center text-sm text-muted-foreground" role="status">{{ t("c.dev.empty") }}</div></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span role="status">{{ t("c.dev.footShowing", { shown: pagedDevices.length, total: devices.length }) }}</span>
              <span class="devices-pagination ml-auto flex flex-wrap items-center gap-2">
                <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.firstPage')" :disabled="currentDevicesPage === 1" @click="devicesPage = 1"><Icon name="chevrons-left" :size="16" /></Button>
                <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.prevPage')" :disabled="currentDevicesPage === 1" @click="devicesPage = currentDevicesPage - 1"><Icon name="chevron-left" :size="16" /></Button>
                <span role="status" class="text-center tabular-nums sm:min-w-24">{{ t("c.act.pageOf", { page: currentDevicesPage, pageCount: devicesPages }) }}</span>
                <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.nextPage')" :disabled="currentDevicesPage === devicesPages" @click="devicesPage = currentDevicesPage + 1"><Icon name="chevron-right" :size="16" /></Button>
                <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.lastPage')" :disabled="currentDevicesPage === devicesPages" @click="devicesPage = devicesPages"><Icon name="chevrons-right" :size="16" /></Button>
                <Select :model-value="devicesPageSize" @update:model-value="(v: string | number) => { devicesPageSize = Number(v); devicesPage = 1; }">
                  <SelectTrigger class="h-8 w-[76px] text-xs" :aria-label="t('c.foot.rowsPerPage')">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="n in [10, 25, 50, 100]" :key="n" :value="n">{{ n }}</SelectItem>
                  </SelectContent>
                </Select>
              </span>
            </div>
            <div class="device-note mt-4 flex items-start gap-2 rounded-lg bg-secondary p-3 text-sm text-secondary-foreground">
              <Icon name="shield-check" :size="17" />
              <span><strong>{{ status?.haConnected ? t("c.ha.connected") + "." : t("c.ha.offline") + "." }}</strong> {{ status?.haConnected ? t("c.dev.noteOn") : t("c.dev.noteOff") }}</span>
            </div>
          </div>
          <div v-if="showDevicePicker" class="qr-overlay fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/40 p-4" @click.self="showDevicePicker = false">
          <section ref="discoveryDialogRef" tabindex="-1" class="discovery-panel grid max-h-[90dvh] w-full max-w-lg gap-4 overflow-y-auto rounded-[21px] border bg-background p-6 shadow-lg outline-none" role="dialog" aria-modal="true" aria-labelledby="discovery-title">
            <div class="discovery-heading flex items-center gap-3">
              <span class="lock-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="search" :size="17" /></span>
              <div class="min-w-0 flex-1">
                <h2 id="discovery-title" class="m-0 text-lg font-semibold">{{ t("c.disc.title") }}</h2>
                <p class="m-0 text-sm text-muted-foreground">{{ t("c.disc.sub") }}</p>
              </div>
              <Button variant="ghost" size="icon" class="close-button" type="button" :aria-label="t('c.disc.close')" @click="showDevicePicker = false"><Icon name="x" :size="18" /></Button>
            </div>
            <div class="disc-filters flex flex-wrap gap-1.5 self-start" role="group" :aria-label="t('c.disc.title')">
              <button
                v-for="item in discFilterOptions"
                :key="item.value"
                type="button"
                :class="discFilter === item.value ? 'filter-tab selected rounded-full border border-primary bg-primary px-3 py-1 text-sm font-medium text-primary-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50' : 'filter-tab rounded-full border border-input bg-transparent px-3 py-1 text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'"
                :aria-pressed="discFilter === item.value"
                @click="discFilter = item.value; discExpanded = false"
              >
                {{ t(item.labelKey) }}<span class="ml-1 tabular-nums">{{ discCount(item.value) }}</span>
              </button>
            </div>
            <label class="device-search relative block"
              ><span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"><Icon name="search" :size="16" /></span><Input
                id="discovery-search-input"
                v-model="deviceSearch"
                autofocus
                type="search"
                class="pl-9"
                :placeholder="t('c.disc.searchPh')"
                :aria-label="t('c.disc.search')"
                @input="discExpanded = false"
            /></label>
            <div v-if="scanning" class="discovery-state grid justify-items-center gap-2 py-8 text-center" role="status">
              <span class="scan-indicator" /><strong class="text-sm font-medium">{{ t("c.disc.scanning") }}</strong><span class="text-sm text-muted-foreground">{{ t("c.disc.scanningSub") }}</span>
            </div>
            <div v-else-if="availableDevices.length > 0" class="discovery-results grid gap-2" aria-live="polite">
              <article v-for="device in visibleDevices" :key="device.entity_id" class="discovery-device flex items-center gap-3 rounded-lg border p-3">
                <span class="device-glyph grid size-10 shrink-0 place-items-center rounded-lg bg-secondary text-secondary-foreground"><Icon :name="presentDevice(device).icon" :size="18" /></span>
                <span class="discovery-device-info grid min-w-0 flex-1"
                  ><strong class="truncate text-sm font-medium">{{ device.friendly_name }}</strong
                  ><small class="truncate text-xs text-muted-foreground">{{ device.entity_id }} · {{ t(presentDevice(device).labelKey) }}</small></span
                >
                <Button variant="outline" size="sm" class="subtle-button" type="button" @click="addDevice(device)"><Icon name="plus" :size="15" /> {{ t("c.disc.add") }}</Button>
              </article>
              <div v-if="availableDevices.length > DISC_PAGE" class="discovery-more flex justify-center">
                <Button variant="outline" size="sm" class="subtle-button" type="button" @click="discExpanded = !discExpanded">
                  <Icon name="chevron-down" :size="15" :class="discExpanded ? 'flip' : ''" />
                  {{ discExpanded ? t("c.disc.showLess") : t("c.disc.showMore", { n: discRemaining }) }}
                </Button>
              </div>
            </div>
            <div v-else class="discovery-empty grid justify-items-center gap-1 py-8 text-center">
              <strong class="text-sm font-medium">{{ deviceSearch ? t("c.disc.noneSearch") : t("c.disc.none") }}</strong>
              <span class="text-sm text-muted-foreground">{{ deviceSearch ? t("c.disc.noneSearchSub") : t("c.disc.noneSub") }}</span>
            </div>
            <div class="discovery-footer flex flex-wrap items-center gap-3 border-t pt-3 text-xs text-muted-foreground">
              <span>{{ t("c.disc.footer") }}</span>
              <span v-if="!scanning">{{ t("c.disc.total", { n: discTotal ?? discoveredDevices?.length ?? 0 }) }}</span>
              <Button variant="ghost" size="sm" class="text-button ml-auto" type="button" @click="startDiscovery"><Icon name="activity" :size="14" /> {{ t("c.disc.retry") }}</Button>
            </div>
          </section>
          </div>
        </section>

        <section v-if="view === 'actividad'" class="view-panel activity-panel overflow-hidden rounded-[21px] border bg-card shadow-xs">
          <div class="view-panel-intro flex flex-wrap items-center gap-3 border-b p-4">
            <div class="flex min-w-0 basis-[220px] flex-1 items-center gap-3">
              <span class="lock-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="activity" :size="18" /></span>
              <div class="min-w-0">
                <h2 class="m-0 text-lg font-semibold whitespace-nowrap">{{ t("c.act.title") }}</h2>
                <p class="m-0 text-sm text-muted-foreground">{{ t("c.act.sub") }}</p>
              </div>
            </div>
            <Button variant="outline" size="sm" class="subtle-button" type="button" :disabled="actLoading" @click="refreshActivity">
              <Icon name="refresh-cw" :size="14" /> {{ actLoading ? t("c.act.loading") : t("c.act.refresh") }}
            </Button>
            <Button variant="outline" size="sm" class="subtle-button" type="button" :disabled="actExporting" @click="exportActivity">
              <Icon name="download" :size="14" /> {{ actExporting ? t("c.act.loading") : t("c.act.export") }}
            </Button>
          </div>
          <div class="act-filters flex flex-wrap items-center gap-3 border-b p-4">
            <label class="search-box relative block w-full max-w-64"><span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"><Icon name="search" :size="15" /></span><Input
                v-model="actQuery"
                class="pl-9"
                :placeholder="t('c.act.searchPh')"
                :aria-label="t('c.act.searchPh')"
                @keyup.enter="refreshActivityNow"
            /></label>
            <Select :model-value="actPersonSlug || '__all'" :aria-label="t('c.act.person')" @update:model-value="(v: string | number) => { actPersonSlug = String(v) === '__all' ? '' : String(v); }">
              <SelectTrigger class="h-9 w-[190px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">{{ t("c.act.allPeople") }}</SelectItem>
                <SelectItem v-for="g in guests" :key="g.slug" :value="g.slug">{{ g.name }}</SelectItem>
              </SelectContent>
            </Select>
            <span class="act-success-group inline-flex flex-wrap gap-1" role="group" :aria-label="t('c.act.resultGroup')">
              <Button
                v-for="opt in actSuccessOptions"
                :key="opt.value"
                size="sm"
                :variant="actSuccess === opt.value ? 'default' : 'outline'"
                class="subtle-button"
                type="button"
                :aria-pressed="actSuccess === opt.value ? 'true' : 'false'"
                @click="actSuccess = opt.value"
              >
                {{ t(opt.labelKey) }}
              </Button>
            </span>
            <label class="act-date flex h-9 items-center gap-2 text-sm"
              >{{ t("c.act.from") }}<Input v-model="actFrom" type="date" class="w-40" :aria-label="t('c.act.from')" @keyup.enter="refreshActivityNow"
            /></label>
            <label class="act-date flex h-9 items-center gap-2 text-sm"
              >{{ t("c.act.to") }}<Input v-model="actTo" type="date" class="w-40" :aria-label="t('c.act.to')" @keyup.enter="refreshActivityNow"
            /></label>
          </div>
          
          <p v-if="actError" class="login-error act-error m-0 flex items-center gap-1.5 px-4 py-3 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ actError }}</p>
          <div v-if="activity.length > 0" class="overflow-x-auto">
            <table class="activity-table w-full table-fixed text-left">
              <colgroup>
                <col style="width:34%" />
                <col style="width:24%" />
                <col style="width:18%" />
                <col style="width:24%" />
              </colgroup>
              <thead class="bg-muted/60 text-xs text-muted-foreground max-[700px]:sr-only">
                <tr>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.dev.colDevice") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.th.person") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.act.colResult") }}</th>
                  <th scope="col" class="px-4 py-3 font-medium">{{ t("c.act.colDate") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="event in activity" :key="event.id" :data-event-id="event.id" class="event-row border-t max-[700px]:block max-[700px]:border-b max-[700px]:py-2">
                  <td class="px-4 py-3 max-[700px]:block">
                    <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.dev.colDevice") }}</span>
                    <div class="flex items-center gap-3">
                      <span class="soft grid size-9 shrink-0 place-items-center rounded-full"><Icon :name="presentDevice({ entity_id: event.entityId, domain: event.entityId.split('.')[0] ?? '', state: null }).icon" :size="17" /></span>
                      <strong class="min-w-0 flex-1 truncate text-sm font-medium" :title="event.entityId">{{ event.doorName ?? event.entityId }}</strong>
                    </div>
                  </td>
                  <td class="px-4 py-3 text-sm max-[700px]:block">
                    <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.th.person") }}</span>
                    {{ event.guestName || guests.find((g) => g.slug === event.guestSlug)?.name || "—" }}
                  </td>
                  <td class="px-4 py-3 max-[700px]:block">
                    <span class="cell-field-label cell-field-label-sr sr-only">{{ t("c.act.colResult") }}</span>
                    <Tooltip v-if="event.errorCode || event.deviceLabel">
                      <TooltipTrigger as-child>
                        <span tabindex="0" :class="event.success ? 'soft inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium' : 'inline-flex rounded-full bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive'">{{ event.success ? t("c.act.resultOk") : t("c.act.resultFail") }}</span>
                      </TooltipTrigger>
                      <TooltipContent>
                        <span v-if="event.errorCode">{{ errorCodeText(event.errorCode) }}<code v-if="errorCodeText(event.errorCode) !== event.errorCode"> ({{ event.errorCode }})</code></span>
                        <span v-if="event.errorCode && event.deviceLabel"> · </span>
                        <span v-if="event.deviceLabel">{{ event.deviceLabel }}</span>
                      </TooltipContent>
                    </Tooltip>
                    <span v-else :class="event.success ? 'soft inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium' : 'inline-flex rounded-full bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive'">{{ event.success ? t("c.act.resultOk") : t("c.act.resultFail") }}</span>
                  </td>
                  <td class="px-4 py-3 text-sm whitespace-nowrap max-[700px]:block">
                    <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.act.colDate") }}</span>
                    {{ formatEventDate(event.createdAt) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          
          <div v-else-if="actUnmatched" class="empty-state p-4 text-sm text-muted-foreground">{{ t("c.act.noMatch", { q: actQuery.trim() }) }}</div>
          <div v-else-if="activity.length === 0" class="empty-state p-4 text-sm text-muted-foreground">
            {{ loaded ? (actFilteredActive ? t("c.act.emptyFiltered") : t("c.act.empty")) : t("c.n.loading") }}
          </div>
          <nav v-if="activity.length > 0" class="act-pagination flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3" :aria-label="t('c.act.pagination')">
                      <span class="text-xs text-muted-foreground tabular-nums">{{ t("c.act.showing", { shown: activity.length, total: actPageState.total ?? activity.length }) }}</span>
                      <span class="flex items-center gap-2">
                        <Button variant="outline" size="sm" type="button" :disabled="actLoading || !actPageState.hasPrev" :aria-label="t('c.act.firstPage')" @click="goToActivityPage(1)"><Icon name="chevrons-left" :size="14" /></Button>
                        <Button
                          ref="actPrevPageBtn"
                          variant="outline"
                          size="sm"
                          class="subtle-button"
                          type="button"
                          :disabled="actLoading || !actPageState.hasPrev"
                          @click="goToActivityPage(actPageState.page - 1)"
                        >
                          {{ t("c.act.prevPage") }}
                        </Button>
                        <p class="act-page-info m-0 min-w-24 text-center text-xs text-muted-foreground tabular-nums" role="status" aria-live="polite">{{ actPageInfoText }}</p>
                        <Button
                          ref="actNextPageBtn"
                          variant="outline"
                          size="sm"
                          class="subtle-button"
                          type="button"
                          :disabled="actLoading || !actPageState.hasNext"
                          @click="goToActivityPage(actPageState.page + 1)"
                        >
                          {{ t("c.act.nextPage") }}
                        </Button>
                        <Button variant="outline" size="sm" type="button" :disabled="actLoading || !actPageState.hasNext || actPageState.pageCount === null" :aria-label="t('c.act.lastPage')" @click="actPageState.pageCount !== null && goToActivityPage(actPageState.pageCount)"><Icon name="chevrons-right" :size="14" /></Button>
                      </span>
                    </nav>
          <p class="schedule-hint m-0 px-4 pb-4 text-xs text-muted-foreground">{{ t("c.act.demo") }}</p>
        </section>

        <section v-if="view === 'datos'" class="view-panel grid gap-4">
          <div class="metrics grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Card class="@container/card tone-sage">
              <CardHeader>
                <CardDescription>{{ t("c.data.guests") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ dataSummary.guests }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="users" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="line-clamp-1 flex gap-2 font-medium">{{ t("c.data.activeGuests") }}: {{ dataSummary.activeGuests }}</div>
              </CardFooter>
            </Card>
            <Card class="@container/card tone-lilac">
              <CardHeader>
                <CardDescription>{{ t("c.data.devices") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ dataSummary.devices }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="lock-keyhole" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="line-clamp-1 flex gap-2 font-medium">{{ dataSummary.expiredGuests }} {{ t("c.data.expiredGuests").toLowerCase() }}</div>
                <div class="text-muted-foreground">{{ dataSummary.revokedGuests }} {{ t("c.data.revokedGuests").toLowerCase() }}</div>
              </CardFooter>
            </Card>
            <Card class="@container/card tone-peach">
              <CardHeader>
                <CardDescription>{{ t("c.data.totalEvents") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ dataSummary.totalEvents }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="activity" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="line-clamp-1 flex gap-2 font-medium">{{ t("c.data.today") }}: {{ dataSummary.today }}</div>
              </CardFooter>
            </Card>
            <Card class="@container/card tone-sand">
              <CardHeader>
                <CardDescription>{{ t("c.data.lastAccess") }}</CardDescription>
                <CardTitle class="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{{ lastAccess ? lastAccess.label : t("c.m.lastNever") }}</CardTitle>
                <CardAction><Badge variant="outline"><Icon name="door-open" :size="14" /></Badge></CardAction>
              </CardHeader>
              <CardFooter class="flex-col items-start gap-1.5 text-sm">
                <div class="text-muted-foreground break-all">{{ lastAccess ? lastAccess.entity : t("c.m.lastNote") }}</div>
              </CardFooter>
            </Card>
          </div>
          <div class="grid gap-4 lg:grid-cols-2">
            <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs" :aria-label="t('c.data.summaryTitle')">
              <div class="border-b p-4"><h2 class="m-0 text-sm font-medium">{{ t("c.data.summaryTitle") }}</h2></div>
              <div class="divide-y text-sm">
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.guests") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.guests }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.activeGuests") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.activeGuests }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.expiredGuests") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.expiredGuests }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.revokedGuests") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.revokedGuests }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.devices") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.devices }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.totalEvents") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.totalEvents }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.today") }}</span><strong class="font-medium tabular-nums">{{ dataSummary.today }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.version") }}</span><strong class="font-medium tabular-nums">{{ status?.appVersion ? `v${status.appVersion}` : "—" }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">Home Assistant</span><strong class="text-right font-medium">{{ haLine }}</strong></div>
                <div class="flex items-center justify-between gap-4 px-4 py-3"><span class="text-muted-foreground">{{ t("c.data.publicUrl") }}</span><strong class="max-w-[60%] truncate font-medium">{{ status?.externalUrl || "—" }}</strong></div>
              </div>
            </section>
            <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs" :aria-label="t('c.data.exportTitle')">
              <div class="border-b p-4"><h2 class="m-0 text-sm font-medium">{{ t("c.data.exportTitle") }}</h2></div>
              <div class="grid gap-2 p-4">
                <Button variant="outline" type="button" class="justify-between" :disabled="actExporting" @click="exportActivity">
                  <span class="flex items-center gap-2"><Icon name="activity" :size="16" />{{ t("c.act.export") }}</span>
                  <Icon name="download" :size="16" />
                </Button>
                <Button variant="outline" type="button" class="justify-between" @click="exportGuestsCsv">
                  <span class="flex items-center gap-2"><Icon name="users" :size="16" />{{ t("c.data.exportGuests") }}</span>
                  <Icon name="download" :size="16" />
                </Button>
                <Button variant="outline" type="button" class="justify-between" @click="exportDevicesCsv">
                  <span class="flex items-center gap-2"><Icon name="lock-keyhole" :size="16" />{{ t("c.data.exportDevices") }}</span>
                  <Icon name="download" :size="16" />
                </Button>
                <Button type="button" class="justify-between" @click="exportAllJson">
                  <span class="flex items-center gap-2"><Icon name="database" :size="16" />{{ t("c.data.exportAll") }}</span>
                  <Icon name="download" :size="16" />
                </Button>
              </div>
            </section>
          </div>
        </section>

        <section v-if="view === 'integracion'" class="view-panel grid gap-4">
          <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs">
            <div class="flex flex-wrap items-center gap-3 border-b p-4">
              <span class="lock-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="key-round" :size="18" /></span>
              <div class="min-w-0 flex-1">
                <h2 class="m-0 text-lg font-semibold">{{ t("c.api.tokensTitle") }}</h2>
                <p class="m-0 text-sm text-muted-foreground">{{ t("c.api.tokensSub") }}</p>
              </div>
            </div>
            <p class="m-0 px-4 pt-4 text-sm text-muted-foreground">{{ t("c.api.intro") }}</p>

            <div v-if="createdToken" class="mx-4 mt-4 rounded-lg bg-primary/10 p-3" role="status">
              <div class="flex items-center justify-between gap-3">
                <strong class="text-sm font-medium">{{ t("c.api.createdTitle") }}</strong>
                <Button variant="ghost" size="sm" type="button" :aria-label="t('c.qr.close')" @click="createdToken = null"><Icon name="x" :size="14" /></Button>
              </div>
              <p class="m-0 mt-1 text-xs text-muted-foreground">{{ t("c.api.createdHint") }}</p>
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <code class="min-w-0 flex-1 break-all rounded-md bg-background px-2 py-1.5 font-mono text-xs">{{ createdToken }}</code>
                <Button variant="outline" size="sm" type="button" @click="copyCreatedToken"><Icon name="copy" :size="14" /> {{ t("c.api.copy") }}</Button>
              </div>
            </div>

            <form class="grid gap-3 p-4 sm:grid-cols-[1fr_200px_180px_auto] sm:items-end" @submit.prevent="createApiKey">
              <label class="grid gap-1.5 text-sm font-medium">{{ t("c.api.nameLabel") }}
                <Input id="api-token-name" v-model="tokenName" type="text" autocomplete="off" maxlength="120" :placeholder="t('c.api.namePh')" />
              </label>
              <label class="grid gap-1.5 text-sm font-medium">{{ t("c.api.scopeLabel") }}
                <Select :model-value="tokenScope" @update:model-value="(v: string | number) => { tokenScope = v === 'write' || v === 'approve' ? v : 'read'; }">
                  <SelectTrigger :aria-label="t('c.api.scopeLabel')"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="read">{{ t("c.api.scopeRead") }}</SelectItem>
                    <SelectItem value="write">{{ t("c.api.scopeWrite") }}</SelectItem>
                    <SelectItem value="approve">{{ t("c.api.scopeApprove") }}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label class="grid gap-1.5 text-sm font-medium">{{ t("c.api.expiryLabel") }}
                <Select :model-value="tokenTtlDays" @update:model-value="(v: string | number) => { tokenTtlDays = v === '7' || v === '30' || v === '365' ? v : '90'; }">
                  <SelectTrigger :aria-label="t('c.api.expiryLabel')"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7">{{ t("c.api.expiryDays", { days: 7 }) }}</SelectItem>
                    <SelectItem value="30">{{ t("c.api.expiryDays", { days: 30 }) }}</SelectItem>
                    <SelectItem value="90">{{ t("c.api.expiryDays", { days: 90 }) }}</SelectItem>
                    <SelectItem value="365">{{ t("c.api.expiryDays", { days: 365 }) }}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <Button type="submit" :disabled="!tokenName.trim() || tokenCreating || (tokenNeedsStepUp && showLocalSessionControls && !tokenStepUpPassword)"><Icon name="plus" :size="16" /> {{ t("c.api.create") }}</Button>
              <label v-if="tokenNeedsStepUp && showLocalSessionControls" class="grid gap-1.5 text-sm font-medium sm:col-span-4 sm:max-w-sm">{{ t("c.api.stepUpLabel") }}
                <Input id="api-token-stepup" v-model="tokenStepUpPassword" type="password" autocomplete="current-password" />
              </label>
              <p class="m-0 text-xs text-muted-foreground sm:col-span-4">{{ tokenScope === 'write' ? t("c.api.scopeWriteHint") : tokenScope === 'approve' ? t("c.api.scopeApproveHint") : t("c.api.scopeReadHint") }}<span v-if="tokenNeedsStepUp && showLocalSessionControls"> {{ t("c.api.stepUpHint") }}</span></p>
            </form>

            <div class="border-t">
              <div class="hidden grid-cols-[1.5fr_1fr_1.1fr_1.1fr_0.9fr_auto] gap-3 border-b bg-secondary/40 px-4 py-2 text-xs font-medium text-muted-foreground sm:grid">
                <span>{{ t("c.api.nameLabel") }}</span><span>{{ t("c.api.scopeLabel") }}</span><span>{{ t("c.api.colCreated") }}</span><span>{{ t("c.api.colLastUsed") }}</span><span>{{ t("c.api.colStatus") }}</span><span></span>
              </div>
              <p v-if="apiTokensLoading && !apiTokensLoaded" class="m-0 px-4 py-6 text-sm text-muted-foreground">{{ t("c.n.loading") }}</p>
              <p v-else-if="apiTokensLoaded && apiTokens.length === 0" class="m-0 px-4 py-6 text-sm text-muted-foreground">{{ t("c.api.empty") }}</p>
              <div v-else class="divide-y">
                <div v-for="token in apiTokens" :key="token.id" class="grid gap-2 px-4 py-3 text-sm sm:grid-cols-[1.5fr_1fr_1.1fr_1.1fr_0.9fr_auto] sm:items-center sm:gap-3" :class="token.revokedAt ? 'opacity-60' : ''">
                  <div class="min-w-0">
                    <div class="truncate font-medium">{{ token.name }}</div>
                    <code class="font-mono text-xs text-muted-foreground">{{ token.prefix }}…</code>
                    <div class="text-xs text-muted-foreground">{{ tokenExpiryLabel(token) }}</div>
                  </div>
                  <div><Badge :variant="token.scope === 'read' ? 'secondary' : 'default'">{{ token.scope === 'write' ? t("c.api.scopeWrite") : token.scope === 'approve' ? t("c.api.scopeApprove") : t("c.api.scopeRead") }}</Badge></div>
                  <div class="text-muted-foreground"><span class="mr-1 text-xs sm:hidden">{{ t("c.api.colCreated") }}:</span>{{ tokenDate(token.createdAt) }}</div>
                  <div class="text-muted-foreground"><span class="mr-1 text-xs sm:hidden">{{ t("c.api.colLastUsed") }}:</span>{{ tokenDate(token.lastUsedAt) }}</div>
                  <div><Badge :variant="token.revokedAt ? 'outline' : 'secondary'">{{ token.revokedAt ? t("c.api.revoked") : t("c.api.active") }}</Badge></div>
                  <div class="sm:justify-self-end">
                    <Button variant="ghost" size="sm" type="button" class="text-destructive hover:text-destructive" :disabled="!!token.revokedAt" @click="revokeApiKey(token)"><Icon name="trash-2" :size="14" /> {{ t("c.api.revoke") }}</Button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs">
            <div class="flex items-center justify-between gap-3 border-b p-4">
              <h2 class="m-0 text-sm font-medium">{{ t("c.api.connTitle") }}</h2>
              <Button variant="outline" size="sm" type="button" @click="setViewAndTop('apidocs')">
                <Icon name="scroll-text" :size="14" /> {{ t("c.nav.apiDocs") }}
              </Button>
            </div>
            <div class="grid gap-4 p-4">
              <div class="grid gap-1.5">
                <span class="text-sm font-medium">{{ t("c.api.connBase") }}</span>
                <code class="break-all rounded-lg bg-secondary px-3 py-2 font-mono text-sm">{{ apiBaseUrl }}</code>
              </div>
              <div class="grid gap-1.5">
                <span class="text-sm font-medium">{{ t("c.api.curlTitle") }}</span>
                <pre class="m-0 overflow-x-auto rounded-lg bg-secondary p-3 font-mono text-xs leading-relaxed">{{ curlExample }}</pre>
              </div>
              <div class="grid gap-1.5">
                <span class="text-sm font-medium">{{ t("c.api.haTitle") }}</span>
                <pre class="m-0 overflow-x-auto rounded-lg bg-secondary p-3 font-mono text-xs leading-relaxed">{{ haExample }}</pre>
              </div>
              <p class="m-0 flex items-start gap-2 text-sm text-muted-foreground"><Icon name="shield-check" :size="16" class="mt-0.5 shrink-0" /> <span>{{ t("c.api.entitiesNote") }}</span></p>
            </div>
          </section>
        </section>

        <section v-if="view === 'mcp'" class="view-panel grid gap-4">
          <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs">
            <div class="flex flex-wrap items-center gap-3 border-b p-4">
              <span class="lock-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="bot" :size="18" /></span>
              <div class="min-w-0 flex-1">
                <h2 class="m-0 text-lg font-semibold">{{ t("c.mcp.endpointTitle") }}</h2>
                <p class="m-0 text-sm text-muted-foreground">{{ t("c.mcp.endpointSub") }}</p>
              </div>
            </div>
            <div class="grid gap-3 p-4">
              <p class="m-0 flex items-start gap-2 text-sm text-muted-foreground"><Icon name="shield-check" :size="16" class="mt-0.5 shrink-0" /> <span>{{ t("c.mcp.authNote") }}</span></p>
              <div class="flex flex-wrap items-center gap-2">
                <code class="min-w-0 flex-1 break-all rounded-lg bg-secondary px-3 py-2 font-mono text-sm">{{ mcpUrl }}</code>
                <Button variant="outline" size="sm" type="button" @click="copySnippet(mcpUrl)"><Icon name="copy" :size="14" /> {{ t("c.api.copy") }}</Button>
                <Button variant="outline" size="sm" type="button" @click="setViewAndTop('integracion')"><Icon name="key-round" :size="14" /> {{ t("c.mcp.manageKeys") }}</Button>
              </div>
            </div>
          </section>

          <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs">
            <div class="border-b p-4">
              <h2 class="m-0 text-sm font-medium">{{ t("c.mcp.toolsTitle") }}</h2>
              <p class="m-0 mt-0.5 text-xs text-muted-foreground">{{ t("c.mcp.toolsSub") }}</p>
            </div>
            <div class="divide-y">
              <div v-for="tool in mcpTools" :key="tool.name" class="grid items-center gap-1 px-4 py-3 text-sm sm:grid-cols-[220px_1fr_auto] sm:gap-3">
                <code class="font-mono font-medium">{{ tool.name }}</code>
                <span class="text-muted-foreground">{{ tool.desc }}</span>
                <Badge :variant="tool.scope === 'write' ? 'default' : 'secondary'">{{ tool.scope === 'write' ? t("c.api.scopeWrite") : t("c.api.scopeRead") }}</Badge>
              </div>
            </div>
          </section>

          <section class="overflow-hidden rounded-[21px] border bg-card shadow-xs">
            <div class="border-b p-4"><h2 class="m-0 text-sm font-medium">{{ t("c.mcp.examplesTitle") }}</h2></div>
            <div class="grid gap-4 p-4">
              <div class="grid gap-1.5">
                <span class="text-sm font-medium">{{ t("c.mcp.exClaude") }}</span>
                <div class="flex items-start gap-2">
                  <pre class="m-0 min-w-0 flex-1 overflow-x-auto rounded-lg bg-secondary p-3 font-mono text-xs leading-relaxed">{{ mcpClaudeExample }}</pre>
                  <Button variant="ghost" size="sm" type="button" class="shrink-0" :aria-label="t('c.api.copy')" @click="copySnippet(mcpClaudeExample)"><Icon name="copy" :size="14" /></Button>
                </div>
              </div>
              <div class="grid gap-1.5">
                <span class="text-sm font-medium">{{ t("c.mcp.exJson") }}</span>
                <div class="flex items-start gap-2">
                  <pre class="m-0 min-w-0 flex-1 overflow-x-auto rounded-lg bg-secondary p-3 font-mono text-xs leading-relaxed">{{ mcpJsonExample }}</pre>
                  <Button variant="ghost" size="sm" type="button" class="shrink-0" :aria-label="t('c.api.copy')" @click="copySnippet(mcpJsonExample)"><Icon name="copy" :size="14" /></Button>
                </div>
              </div>
              <div class="grid gap-1.5">
                <span class="text-sm font-medium">{{ t("c.mcp.exInspector") }}</span>
                <div class="flex items-start gap-2">
                  <pre class="m-0 min-w-0 flex-1 overflow-x-auto rounded-lg bg-secondary p-3 font-mono text-xs leading-relaxed">{{ mcpInspectorExample }}</pre>
                  <Button variant="ghost" size="sm" type="button" class="shrink-0" :aria-label="t('c.api.copy')" @click="copySnippet(mcpInspectorExample)"><Icon name="copy" :size="14" /></Button>
                </div>
              </div>
              <p class="m-0 flex items-start gap-2 text-sm text-muted-foreground"><Icon name="scroll-text" :size="16" class="mt-0.5 shrink-0" /> <span>{{ t("c.mcp.note") }}</span></p>
            </div>
          </section>
        </section>

        <section v-if="view === 'peticiones'" class="view-panel grid gap-4">
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" size="sm" type="button" @click="loadOpenRequests()"><Icon name="refresh-cw" :size="14" /> {{ t("c.sec.refresh") }}</Button>
          </div>
          <ul class="m-0 grid w-full max-w-2xl list-none gap-3 p-0">
            <li
              v-for="(r, i) in openRequests"
              :key="r.id"
              class="request-card grid gap-3 rounded-[24px] border bg-card p-[25px] shadow-none animate-in fade-in slide-in-from-bottom-4 fill-mode-both duration-500"
              :style="{ animationDelay: `${i * 90}ms` }"
            >
              <div class="flex items-center gap-3">
                <span class="grid size-10 shrink-0 place-items-center rounded-full bg-muted font-medium" aria-hidden="true">{{ (r.guestName || r.guestSlug || "?").trim().charAt(0).toUpperCase() }}</span>
                <span class="min-w-0 flex-1">
                  <strong class="block truncate">{{ r.guestName || r.guestSlug }}</strong>
                  <span class="block truncate text-sm text-muted-foreground">{{ r.entityName || r.entityId }}</span>
                </span>
                <span class="flex shrink-0 items-center gap-1 text-sm tabular-nums" :class="openRequestRemainingSecs(r) !== null && openRequestRemainingSecs(r)! < 60 ? 'animate-pulse text-destructive' : ''">
                  <Icon name="clock-3" :size="16" /><span class="sr-only">{{ t("c.sec.requestExpiresIn", { time: openRequestRemaining(r) }) }}</span><span aria-hidden="true">{{ openRequestRemaining(r) }}</span>
                </span>
              </div>
              <div class="h-1 overflow-hidden rounded-full bg-muted" role="img" :aria-label="t('c.sec.requestExpiresIn', { time: openRequestRemaining(r) })">
                <div class="h-full bg-primary transition-[width] duration-1000 ease-linear" :style="{ width: `${openRequestProgress(r)}%` }" />
              </div>
              <button
                type="button"
                class="flex items-center justify-between gap-2 text-left text-sm text-muted-foreground hover:text-foreground"
                :aria-expanded="openDetailsId === r.id"
                :aria-controls="`req-details-${r.id}`"
                @click="openDetailsId = openDetailsId === r.id ? null : r.id"
              >
                <span class="min-w-0 truncate">{{ openRequestPlace(r) }}</span>
                <span class="flex shrink-0 items-center gap-1">{{ t("req.details") }}<Icon name="chevron-down" :size="16" class="transition-transform duration-300" :class="openDetailsId === r.id ? 'rotate-180' : ''" /></span>
              </button>
              <Transition name="expand">
                <div v-if="openDetailsId === r.id" :id="`req-details-${r.id}`" class="overflow-hidden">
                  <RequestContext
                    :ip="r.ip ?? null"
                    :browser="r.browser ?? null"
                    :os="r.os ?? null"
                    :device-label="r.deviceLabel ?? null"
                    :has-geo="Boolean(r.hasGeo)"
                    :geo-lat="r.hasGeo ? r.geoLat ?? null : null"
                    :geo-lng="r.hasGeo ? r.geoLng ?? null : null"
                    :geo-accuracy="r.hasGeo ? r.geoAccuracy ?? null : null"
                    :distance-m="r.hasGeo ? r.distanceM ?? null : null"
                  />
                </div>
              </Transition>
              <DecisionSlider :ref="(el) => setSliderRef(r.id, el)" :disabled="decidingRequestId !== null" @decide="(kind) => decideOpenRequest(r.id, kind === 'approve' ? 'approve' : 'deny')" />
            </li>
          </ul>
          <div v-if="openRequests.length === 0" class="grid max-w-2xl justify-items-center gap-2 rounded-xl border border-dashed p-10 text-center text-muted-foreground animate-in fade-in zoom-in-95 duration-500">
            <Icon name="bell" :size="20" />
            <p class="m-0 text-sm">{{ t("c.sec.requestsEmpty") }}</p>
          </div>
          <section class="min-w-0 rounded-[21px] border bg-card shadow-xs animate-in fade-in slide-in-from-bottom-4" aria-labelledby="resolved-title">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <h2 id="resolved-title" class="m-0 text-base font-semibold">{{ t("req.historyTitle") }}</h2>
              <Select :model-value="resolvedStatus" @update:model-value="(v: string | number) => setResolvedStatus(v)">
                <SelectTrigger class="h-8 w-[150px] text-xs" :aria-label="t('req.filterStatus')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{{ t("req.filterAll") }}</SelectItem>
                  <SelectItem value="approved">{{ t("req.statusApproved") }}</SelectItem>
                  <SelectItem value="denied">{{ t("req.statusDenied") }}</SelectItem>
                  <SelectItem value="expired">{{ t("req.statusExpired") }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div class="min-w-0 overflow-x-auto">
              <table class="resolved-table w-full table-fixed text-left">
                <colgroup>
                  <col style="width:19%" />
                  <col style="width:17%" />
                  <col style="width:16%" />
                  <col style="width:18%" />
                  <col style="width:16%" />
                  <col style="width:14%" />
                </colgroup>
                <thead class="table-head bg-muted/60 text-xs text-muted-foreground max-[700px]:sr-only">
                  <tr>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("req.colGuest") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("req.colDoor") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("req.ip") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("req.location") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("req.colResolvedAt") }}</th>
                    <th scope="col" class="px-4 py-3 font-medium">{{ t("req.colStatus") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in openRequestHistory" :key="r.id" :data-request-id="r.id" class="resolved-row border-t max-[700px]:block max-[700px]:border-b max-[700px]:py-2">
                    <td class="px-4 py-3 max-[700px]:block">
                      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("req.colGuest") }}</span>
                      <strong class="block truncate text-sm font-medium" :title="r.guestName || r.guestSlug">{{ r.guestName || r.guestSlug }}</strong>
                    </td>
                    <td class="px-4 py-3 text-sm max-[700px]:block">
                      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("req.colDoor") }}</span>
                      <span class="block truncate" :title="r.entityName ?? undefined">{{ r.entityName || "—" }}</span>
                    </td>
                    <td class="px-4 py-3 max-[700px]:block">
                      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("req.ip") }}</span>
                      <span class="block truncate font-mono text-xs sm:text-sm" :title="r.ip ?? undefined">{{ r.ip || "—" }}</span>
                    </td>
                    <td class="px-4 py-3 text-sm max-[700px]:block">
                      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("req.location") }}</span>
                      <span class="block truncate" :title="openRequestPlace(r) || undefined">{{ openRequestPlace(r) || "—" }}</span>
                    </td>
                    <td class="px-4 py-3 text-sm whitespace-nowrap max-[700px]:block">
                      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("req.colResolvedAt") }}</span>
                      <span :title="r.decidedAt ?? r.createdAt">{{ openRequestResolvedAt(r) }}</span>
                    </td>
                    <td class="px-4 py-3 max-[700px]:block">
                      <span class="cell-field-label cell-field-label-sr sr-only">{{ t("req.colStatus") }}</span>
                      <span :class="openRequestStatusPill(r.status)"><span class="inline-block size-1.5 rounded-full bg-current" />{{ openRequestStatusLabel(r.status) }}</span>
                    </td>
                  </tr>
                  <tr v-if="resolvedLoaded && openRequestHistory.length === 0">
                    <td colspan="6"><div class="empty-state p-6 text-center text-sm text-muted-foreground" role="status">{{ t("req.historyEmpty") }}</div></td>
                  </tr>
                  <tr v-if="!resolvedLoaded">
                    <td colspan="6"><div class="empty-state p-6 text-center text-sm text-muted-foreground" role="status">{{ t("c.n.loading") }}</div></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="table-foot flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground">
              <span role="status">{{ t("req.showing", { shown: openRequestHistory.length, total: resolvedTotal ?? openRequestHistory.length }) }}</span>
              <div class="ml-auto flex flex-wrap items-center gap-3">
                <span class="resolved-pagination flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.firstPage')" :disabled="currentResolvedPage === 1" @click="goResolvedPage(1)"><Icon name="chevrons-left" :size="16" /></Button>
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.prevPage')" :disabled="currentResolvedPage === 1" @click="goResolvedPage(currentResolvedPage - 1)"><Icon name="chevron-left" :size="16" /></Button>
                  <span role="status" class="text-center tabular-nums sm:min-w-24">{{ t("c.act.pageOf", { page: currentResolvedPage, pageCount: resolvedPages }) }}</span>
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.nextPage')" :disabled="currentResolvedPage === resolvedPages" @click="goResolvedPage(currentResolvedPage + 1)"><Icon name="chevron-right" :size="16" /></Button>
                  <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.lastPage')" :disabled="currentResolvedPage === resolvedPages" @click="goResolvedPage(resolvedPages)"><Icon name="chevrons-right" :size="16" /></Button>
                </span>
                <Select :model-value="resolvedPageSize" @update:model-value="(v: string | number) => setResolvedPageSize(v)">
                  <SelectTrigger class="h-8 w-[76px] text-xs" :aria-label="t('c.foot.rowsPerPage')">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="n in RESOLVED_PAGE_SIZES" :key="n" :value="n">{{ n }}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </section>
        </section>

        <section v-if="view === 'seguridad'" class="view-panel grid gap-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="m-0 max-w-xl text-sm text-muted-foreground">{{ t("c.sec.intro") }}</p>
            <Button variant="outline" size="sm" type="button" :disabled="secLoading" @click="loadSecurity()"><Icon name="refresh-cw" :size="14" :class="secLoading ? 'animate-spin' : ''" /> {{ t("c.sec.refresh") }}</Button>
          </div>
          <div class="summary-strip">
            <div><strong>{{ secBucketCount }}</strong><span>{{ t("c.sec.activeBuckets") }}</span></div>
            <div><strong :class="secBlockedCount > 0 ? 'text-destructive' : ''">{{ secBlockedCount }}</strong><span>{{ t("c.sec.blockedNow") }}</span></div>
            <div><strong>{{ secUniqueIps }}</strong><span>{{ t("c.sec.uniqueIps") }}</span></div>
          </div>
          <section class="rounded-[21px] border bg-card shadow-xs">
            <div class="border-b p-4"><h2 class="m-0 text-sm font-medium">{{ t("c.sec.bucketsTitle") }}</h2></div>
            <template v-for="(limiter, limiterIndex) in secLimiters" :key="limiter.name">
              <div class="sticky top-12 z-10 border-b bg-muted px-4 py-2.5">
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span class="font-medium">{{ secLimiterTitle(limiter.name) }}</span>
                  <Badge variant="secondary">{{ secScopeLabel(limiter.name) }}</Badge>
                  <Badge v-if="limiter.buckets.some((b) => b.blocked)" variant="destructive">{{ t("c.sec.blockedBadge") }} · {{ limiter.buckets.filter((b) => b.blocked).length }}</Badge>
                  <span class="text-xs text-muted-foreground">{{ limiter.stats.checks }} {{ t("c.sec.checks") }} · {{ limiter.stats.blocked }} {{ t("c.sec.blockedTotal") }} · {{ limiter.maxAttempts }} / {{ secWindowLabel(limiter.windowMs) }}</span>
                </div>
                <p class="m-0 mt-0.5 text-xs text-muted-foreground">{{ t(`c.sec.l.${limiter.name}Desc`) }}</p>
              </div>
              <Table class="security-table">
                <TableHeader :class="limiterIndex === 0 ? '' : 'sr-only'">
                  <TableRow>
                    <TableHead class="px-4">{{ t("c.sec.colBucket") }}</TableHead>
                    <TableHead>{{ t("c.sec.colAttempts") }}</TableHead>
                    <TableHead>{{ t("c.sec.colStatus") }}</TableHead>
                    <TableHead><span class="sr-only">{{ t("c.th.actions") }}</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow v-if="limiter.buckets.length === 0">
                    <TableCell colspan="4" class="px-4 py-2 text-sm text-muted-foreground">{{ t("c.sec.empty") }}</TableCell>
                  </TableRow>
                  <TableRow v-for="bucket in limiter.buckets" :key="bucket.key">
                    <TableCell class="px-4 py-2.5 font-mono text-xs sm:text-sm">{{ [bucket.ip, bucket.identity, bucket.slug].filter(Boolean).join(" · ") || bucket.key }}</TableCell>
                    <TableCell class="py-2.5">
                      <div class="flex items-center gap-2">
                        <div class="h-1.5 w-24 overflow-hidden rounded-full bg-muted"><div class="h-full rounded-full" :class="bucket.blocked ? 'bg-destructive' : 'bg-primary'" :style="{ width: `${Math.min(100, (bucket.count / limiter.maxAttempts) * 100)}%` }"></div></div>
                        <span class="text-xs tabular-nums text-muted-foreground">{{ bucket.count }}/{{ limiter.maxAttempts }}</span>
                      </div>
                    </TableCell>
                    <TableCell class="py-2.5">
                      <div class="flex items-center gap-2">
                        <Badge :variant="bucket.blocked ? 'destructive' : 'secondary'">{{ bucket.blocked ? t("c.sec.blockedBadge") : t("c.sec.activeBadge") }}</Badge>
                        <span class="text-xs tabular-nums text-muted-foreground" :title="bucket.resetAt">{{ secResetTime(bucket.resetAt) }}</span>
                      </div>
                    </TableCell>
                    <TableCell class="py-2.5 pr-4 text-right">
                      <Button variant="ghost" size="icon" type="button" class="text-destructive hover:text-destructive" :aria-label="`${t('c.sec.reset')}: ${bucket.key}`" :title="`${t('c.sec.reset')}: ${bucket.key}`" @click="resetBucket(limiter.name, bucket.key)"><Icon name="trash-2" :size="15" /></Button>
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </template>
          </section>
        </section>

        <section v-if="view === 'apidocs'" class="view-panel overflow-hidden rounded-[21px] border bg-card shadow-xs">
          <iframe
            :src="docsUrl"
            :title="t('c.nav.apiDocs')"
            class="block h-[calc(100dvh-17rem)] w-full border-0 bg-background md:h-[calc(100dvh-8rem)]"
            loading="lazy"
          ></iframe>
        </section>

                <section v-if="view === 'ajustes'" class="view-panel overflow-hidden rounded-[21px] border bg-card shadow-xs">
          <div class="view-panel-intro flex flex-wrap items-center gap-3 border-b p-4">
            <span class="lock-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="settings" :size="18" /></span>
            <div class="min-w-0 flex-1">
              <h2 class="m-0 text-lg font-semibold">{{ t("c.set.title") }}</h2>
              <p class="m-0 text-sm text-muted-foreground">{{ t("c.set.sub") }}</p>
            </div>
          </div>
          <TabsRoot v-model="settingsTab" class="settings-layout grid gap-6 p-5 md:grid-cols-[190px_minmax(0,1fr)]">
            <TabsList :aria-label="t('c.set.title')" class="settings-tabs flex w-fit max-w-full gap-1 overflow-x-auto rounded-full bg-muted p-1 md:w-full md:flex-col md:items-stretch md:overflow-visible md:rounded-[25px] md:p-1">
              <TabsTrigger value="conexion" class="flex items-center gap-3 rounded-full px-[14px] py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground data-[state=active]:bg-secondary data-[state=active]:font-semibold data-[state=active]:text-primary md:py-3.5"><Icon name="external-link" :size="19" />{{ t("c.set.tab.connection") }}</TabsTrigger>
              <TabsTrigger value="seguridad" class="flex items-center gap-3 rounded-full px-[14px] py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground data-[state=active]:bg-secondary data-[state=active]:font-semibold data-[state=active]:text-primary md:py-3.5"><Icon name="lock-keyhole" :size="19" />{{ t("c.set.tab.security") }}</TabsTrigger>
              <TabsTrigger value="general" class="flex items-center gap-3 rounded-full px-[14px] py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground data-[state=active]:bg-secondary data-[state=active]:font-semibold data-[state=active]:text-primary md:py-3.5"><Icon name="settings" :size="19" />{{ t("c.set.tab.general") }}</TabsTrigger>
              <TabsTrigger value="apariencia" class="flex items-center gap-3 rounded-full px-[14px] py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground data-[state=active]:bg-secondary data-[state=active]:font-semibold data-[state=active]:text-primary md:py-3.5"><Icon name="sparkles" :size="19" />{{ t("c.set.tab.appearance") }}</TabsTrigger>
              <TabsTrigger value="email" class="flex items-center gap-3 rounded-full px-[14px] py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground data-[state=active]:bg-secondary data-[state=active]:font-semibold data-[state=active]:text-primary md:py-3.5"><Icon name="send" :size="19" />{{ t("c.set.tab.email") }}</TabsTrigger>
            </TabsList>

            <TabsContent value="conexion" class="grid gap-4">
              <div v-if="pubDisplayState !== 'unknown'" :class="pubClass" class="login-note pub-banner" role="status">
                <Icon :name="pubIcon" :size="14" />
                <span class="pub-text">{{ pubText }}</span>
                <span class="pub-actions">
                  <a
                    v-if="pubDisplayState !== 'ok' && pubDisplayState !== 'checking'"
                    class="pub-doc font-medium underline underline-offset-4 hover:text-foreground"
                    :href="pubDocUrl"
                    target="_blank"
                    rel="noopener"
                    >{{ t("c.pub.doc") }}</a
                  >
                  <Button variant="ghost" size="sm" class="text-button" type="button" :disabled="pubState === 'checking'" @click="refreshPublicHealth">
                    {{ t("c.pub.retry") }}
                  </Button>
                </span>
              </div>
              <div class="rounded-xl border bg-card shadow-xs">
                <div class="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <h3 class="m-0 text-base font-semibold">{{ t("c.set.conn.title") }}</h3>
                    <p class="m-0 text-xs text-muted-foreground">{{ connIsPublic ? t("c.set.conn.subPublic") : t("c.set.conn.subLocal") }}</p>
                  </div>
                  <span class="rounded-full border px-2.5 py-0.5 text-xs font-medium" :class="connIsPublic ? 'text-green-700' : 'text-amber-700'">{{ connIsPublic ? t("c.set.conn.public") : t("c.set.conn.localOnly") }}</span>
                </div>
                <div class="grid gap-4 border-t p-4">
                  <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.extLabel") }}
                    <Input
                      id="settings-ext-url"
                      v-model="setExtUrl"
                      type="url"
                      autocomplete="off"
                      spellcheck="false"
                      :placeholder="t('c.setup.extPh')"
                      :aria-invalid="setErr.externalUrl ? 'true' : undefined"
                      :aria-describedby="setErr.externalUrl ? 'settings-ext-url-error' : undefined"
                      @input="clearSettingsError('externalUrl')"
                    />
                  </label>
                  <p v-if="setErr.externalUrl" id="settings-ext-url-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                    <Icon name="x" :size="14" /> {{ setErr.externalUrl }}
                  </p>
                  <a class="w-fit text-xs underline underline-offset-4" :href="pubDocUrl" target="_blank" rel="noopener">{{ t("c.pub.doc") }}</a>
                  <details>
                    <summary class="cursor-pointer text-sm font-medium">{{ t("c.set.conn.advancedProxies") }}</summary>
                    <div class="mt-3 grid gap-3">
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.trustLabel") }}
                        <Input
                          id="settings-trusted-proxies"
                          v-model="setTrustedProxies"
                          type="text"
                          autocomplete="off"
                          spellcheck="false"
                          :placeholder="t('c.setup.trustPh')"
                          :aria-invalid="setErr.trustedProxies ? 'true' : undefined"
                          :aria-describedby="setErr.trustedProxies ? 'settings-trusted-proxies-error' : undefined"
                          @input="clearSettingsError('trustedProxies')"
                        />
                      </label>
                      <p v-if="setErr.trustedProxies" id="settings-trusted-proxies-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                        <Icon name="x" :size="14" /> {{ setErr.trustedProxies }}
                      </p>
                      <div v-if="setTrustSuggestion" class="login-suggest flex flex-wrap items-center gap-2">
                        <p class="login-note m-0 text-xs text-muted-foreground">{{ t("c.setup.trustSuggest", { ip: setTrustSuggestion }) }}</p>
                        <Button variant="outline" size="sm" class="subtle-button" type="button" @click="applySetTrustSuggestion">
                          <Icon name="plus" :size="15" /> {{ t("c.setup.trustUse", { ip: setTrustSuggestion }) }}
                        </Button>
                      </div>
                      <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.conn.trustHint") }}</p>
                    </div>
                  </details>
                </div>
                <div class="flex flex-wrap items-center justify-end gap-2 border-t bg-muted/50 px-4 py-3">
                  <span class="mr-auto text-xs text-muted-foreground">{{ settingsDirty ? t("c.set.conn.dirtyHint") : t("c.set.conn.cleanHint") }}</span>
                  <Button v-if="settingsDirty" variant="ghost" type="button" @click="discardSettings">{{ t("c.set.discard") }}</Button>
                  <Button type="button" :disabled="!settingsDirty || setSaving" @click="saveSettings">
                    {{ setSaving ? t("c.setup.saving") : t("c.setup.save") }}
                  </Button>
                </div>
              </div>
              <div class="rounded-xl border bg-card shadow-xs">
                <div class="grid gap-3 p-4">
                  <div>
                    <h3 class="m-0 text-base font-semibold">{{ t("c.set.ha.title") }}</h3>
                    <p class="m-0 text-xs text-muted-foreground">{{ t(haHintKey) }}</p>
                  </div>
                  <Button variant="outline" class="w-fit" type="button" @click="setupForceOpen = true">
                    <Icon name="key-round" :size="15" /> {{ t("c.set.reopen") }}
                  </Button>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="seguridad" class="grid gap-4">
              <template v-if="showLocalSessionControls">
                <div class="rounded-xl border bg-card shadow-xs">
                  <div class="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <h3 class="m-0 text-base font-semibold">{{ t("c.set.pw.title") }}</h3>
                      <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.pw.sub") }}</p>
                    </div>
                    <Button variant="outline" type="button" :aria-expanded="cpOpen" @click="cpOpen = !cpOpen">
                      {{ cpOpen ? t("c.set.pw.cancel") : t("c.set.pw.change") }}
                    </Button>
                  </div>
                  <form v-if="cpOpen" class="grid gap-4 border-t p-4" @submit.prevent="doChangePassword">
                    <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.currentPassword") }}
                      <Input
                        id="settings-current-password"
                        v-model="cpCurrent"
                        :type="cpShow ? 'text' : 'password'"
                        autocomplete="current-password"
                        :aria-invalid="cpErrors.currentPassword ? 'true' : undefined"
                        :aria-describedby="cpErrors.currentPassword ? 'settings-current-password-error' : undefined"
                        @input="clearCpError('currentPassword')"
                      />
                    </label>
                    <p v-if="cpErrors.currentPassword" id="settings-current-password-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                      <Icon name="x" :size="14" /> {{ cpErrors.currentPassword }}
                    </p>
                    <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.newPassword") }}
                      <Input
                        id="settings-new-password"
                        v-model="cpNew"
                        :type="cpShow ? 'text' : 'password'"
                        autocomplete="new-password"
                        :aria-invalid="cpErrors.newPassword ? 'true' : undefined"
                        :aria-describedby="cpErrors.newPassword ? 'settings-new-password-error' : undefined"
                        @input="clearCpError('newPassword')"
                      />
                    </label>
                    <p v-if="cpErrors.newPassword" id="settings-new-password-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                      <Icon name="x" :size="14" /> {{ cpErrors.newPassword }}
                    </p>
                    <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.confirmNewPassword") }}
                      <Input
                        id="settings-confirm-password"
                        v-model="cpConfirm"
                        :type="cpShow ? 'text' : 'password'"
                        autocomplete="new-password"
                        :aria-invalid="cpErrors.confirmPassword ? 'true' : undefined"
                        :aria-describedby="cpErrors.confirmPassword ? 'settings-confirm-password-error' : undefined"
                        @input="clearCpError('confirmPassword')"
                      />
                    </label>
                    <p v-if="cpErrors.confirmPassword" id="settings-confirm-password-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                      <Icon name="x" :size="14" /> {{ cpErrors.confirmPassword }}
                    </p>
                    <label class="flex items-center gap-2 text-sm font-medium">
                      <Switch v-model="cpShow" :aria-label="t('c.set.pw.show')" /> {{ t("c.set.pw.show") }}
                    </label>
                    <Button type="submit" class="w-fit" :disabled="cpBusy || !cpValid">
                      <Icon name="key-round" :size="15" /> {{ t("c.set.changePassword") }}
                    </Button>
                  </form>
                </div>

                <div class="rounded-xl border bg-card shadow-xs">
                  <div class="p-4">
                    <h3 class="m-0 text-base font-semibold">{{ t("c.set.passkeyTitle") }}</h3>
                    <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.passkeySub") }}</p>
                  </div>
                  <p v-if="!browserSupportsPasskey" class="login-note mx-4 mb-4 flex items-start gap-2 text-xs text-muted-foreground" role="status">
                    <Icon name="x" :size="14" /> {{ t("c.set.passkeyUnsupported") }}
                  </p>
                  <ul class="m-0 list-none border-t p-0">
                    <li v-if="adminPasskeys.length === 0" class="p-4 text-sm text-muted-foreground">{{ t("c.set.passkeyEmpty") }}</li>
                    <li v-for="pk in adminPasskeys" :key="pk.id" class="flex items-center justify-between gap-3 border-b px-4 py-2 text-sm last:border-b-0">
                      <span class="min-w-0">
                        <span class="block truncate font-medium">{{ pk.label || pk.deviceType || t("c.set.passkeyTitle") }}</span>
                        <span class="block text-xs text-muted-foreground">{{ pk.createdAt?.slice(0, 10) }}</span>
                      </span>
                      <Button variant="ghost" size="sm" type="button" class="shrink-0 text-destructive" :disabled="pkDeletingId === pk.id" @click="doRevokePasskey(pk.id)">
                        {{ t("c.set.passkeyDelete") }}
                      </Button>
                    </li>
                  </ul>
                  <form class="grid gap-2 border-t p-4" @submit.prevent="doAddPasskey">
                    <div class="flex gap-2">
                      <Input
                        id="settings-passkey-label"
                        v-model="pkLabel"
                        type="text"
                        maxlength="120"
                        autocomplete="off"
                        :placeholder="t('c.set.passkeyLabelPh')"
                        :aria-label="t('c.set.passkeyLabel')"
                      />
                      <Input
                        id="settings-passkey-password"
                        v-model="pkPassword"
                        type="password"
                        autocomplete="current-password"
                        :placeholder="t('c.set.currentPassword')"
                        :aria-label="t('c.set.currentPassword')"
                      />
                      <Button type="submit" variant="outline" class="shrink-0" :disabled="pkBusy || !browserSupportsPasskey || !pkPassword">
                        {{ pkBusy ? t("c.set.passkeyAdding") : t("c.set.passkeyAdd") }}
                      </Button>
                    </div>
                  </form>
                </div>

                <div class="rounded-xl border bg-card shadow-xs">
                  <div class="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <h3 class="m-0 text-base font-semibold">{{ t("c.set.oidcTitle") }}</h3>
                      <p class="m-0 text-xs text-muted-foreground">{{ oidcStatusHint }}</p>
                    </div>
                    <Switch v-model="setOidcEnabled" :aria-label="t('c.set.oidcEnabled')" />
                  </div>
                  <div v-if="setOidcEnabled" class="grid gap-4 border-t p-4">
                    <div class="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" type="button" :aria-expanded="oidcConfigOpen" @click="oidcConfigOpen = !oidcConfigOpen">
                        {{ oidcConfigOpen ? t("c.set.oidc.hide") : t("c.set.oidc.configure") }}
                      </Button>
                      <Button v-if="setupStatus.values.oidcLinked" variant="ghost" size="sm" type="button" :disabled="oidcUnlinkBusy" @click="doUnlinkPocketId">
                        {{ t("c.set.oidcUnlink") }}
                      </Button>
                    </div>
                    <template v-if="oidcConfigOpen">
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.oidcIssuer") }}
                        <Input
                          id="settings-oidc-issuer"
                          v-model="setOidcIssuer"
                          type="url"
                          autocomplete="off"
                          spellcheck="false"
                          :placeholder="t('c.set.oidcIssuerPh')"
                          :aria-invalid="setErr.oidcIssuerUrl ? 'true' : undefined"
                          :aria-describedby="setErr.oidcIssuerUrl ? 'settings-oidc-issuer-error' : undefined"
                          @input="clearSettingsError('oidcIssuerUrl')"
                        />
                      </label>
                      <p v-if="setErr.oidcIssuerUrl" id="settings-oidc-issuer-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                        <Icon name="x" :size="14" /> {{ setErr.oidcIssuerUrl }}
                      </p>
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.oidcClientId") }}
                        <Input
                          id="settings-oidc-client-id"
                          v-model="setOidcClientId"
                          type="text"
                          autocomplete="off"
                          spellcheck="false"
                          :aria-invalid="setErr.oidcClientId ? 'true' : undefined"
                          :aria-describedby="setErr.oidcClientId ? 'settings-oidc-client-id-error' : undefined"
                          @input="clearSettingsError('oidcClientId')"
                        />
                      </label>
                      <p v-if="setErr.oidcClientId" id="settings-oidc-client-id-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                        <Icon name="x" :size="14" /> {{ setErr.oidcClientId }}
                      </p>
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.oidcSecret") }}
                        <Input
                          id="settings-oidc-secret"
                          v-model="setOidcSecret"
                          type="password"
                          autocomplete="new-password"
                          :placeholder="setupStatus.values.oidcClientSecretSet ? t('c.set.oidcSecretSet') + ' ' + t('c.set.oidcSecretPh') : t('c.set.oidcSecretPh')"
                          :aria-invalid="setErr.oidcClientSecret ? 'true' : undefined"
                          :aria-describedby="setErr.oidcClientSecret ? 'settings-oidc-secret-error' : undefined"
                          @input="clearSettingsError('oidcClientSecret')"
                        />
                      </label>
                      <p v-if="setErr.oidcClientSecret" id="settings-oidc-secret-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                        <Icon name="x" :size="14" /> {{ setErr.oidcClientSecret }}
                      </p>
                      <div class="grid gap-1.5 text-sm font-medium">
                        {{ t("c.set.oidcCallback") }}
                        <div class="flex items-center gap-2">
                          <code class="min-w-0 flex-1 rounded-md bg-muted p-2 text-xs break-all">{{ oidcCallbackUrl }}</code>
                          <Button variant="outline" size="sm" type="button" class="shrink-0" @click="copyOidcCallback">{{ t("c.set.oidc.copy") }}</Button>
                        </div>
                        <p class="m-0 text-xs font-normal text-muted-foreground">{{ t("c.set.oidcCallbackNote") }}</p>
                      </div>
                      <div class="flex flex-wrap items-center justify-end gap-2">
                        <span class="mr-auto text-xs text-muted-foreground">{{ settingsDirty ? t("c.set.conn.dirtyHint") : t("c.set.conn.cleanHint") }}</span>
                        <Button v-if="settingsDirty" variant="ghost" type="button" @click="discardSettings">{{ t("c.set.discard") }}</Button>
                        <Button type="button" :disabled="!settingsDirty || setSaving" @click="saveSettings">
                          {{ setSaving ? t("c.setup.saving") : t("c.setup.save") }}
                        </Button>
                      </div>
                    </template>
                    <div v-if="!setupStatus.values.oidcLinked" class="grid gap-3 border-t pt-4">
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.oidcLinkPassword") }}
                        <Input
                          id="settings-oidc-link-password"
                          v-model="oidcLinkPassword"
                          type="password"
                          autocomplete="current-password"
                          :aria-invalid="oidcLinkError ? 'true' : undefined"
                          :aria-describedby="oidcLinkError ? 'settings-oidc-link-password-error' : undefined"
                          @input="oidcLinkError = ''"
                          @keyup.enter="doLinkPocketId"
                        />
                      </label>
                      <p v-if="oidcLinkError" id="settings-oidc-link-password-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert">
                        <Icon name="x" :size="14" /> {{ oidcLinkError }}
                      </p>
                      <div class="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          :disabled="oidcBusy || !oidcLinkPassword"
                          @click="doLinkPocketId"
                        >
                          <Icon name="link-2" :size="15" />
                          {{ oidcBusy ? t("c.set.oidcLinking") : t("c.set.oidcLink") }}
                        </Button>
                        <span class="text-xs text-muted-foreground">{{ t("c.set.oidc.linkHint") }}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </template>
              <div v-else class="rounded-xl border bg-card shadow-xs">
                <div class="p-4">
                  <h3 class="m-0 text-base font-semibold">{{ t("c.set.security.ingressTitle") }}</h3>
                  <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.security.ingressSub") }}</p>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="general" class="grid gap-4">
              <div class="rounded-xl border bg-card shadow-xs">
                <div class="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <h3 class="m-0 text-base font-semibold">{{ t("c.set.lang.title") }}</h3>
                    <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.lang.hint") }}</p>
                  </div>
                  <Select :model-value="lang" @update:model-value="(v: string | number) => setLang(String(v) as Lang)">
                    <SelectTrigger class="w-52" :aria-label="t('c.lang.switch')">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="l in LANGUAGE_OPTIONS" :key="l.code" :value="l.code">{{ l.label }}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </TabsContent>
            <TabsContent value="apariencia" class="grid gap-4">
              <div class="rounded-xl border bg-card shadow-xs">
                <div class="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <h3 class="m-0 text-base font-semibold">{{ t("c.set.appearance.title") }}</h3>
                    <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.appearance.hint") }}</p>
                  </div>
                  <Icon name="sparkles" :size="20" class="text-muted-foreground" />
                </div>
                <div class="grid grid-cols-2 gap-3 border-t p-4 sm:grid-cols-3" role="radiogroup" :aria-label="t('c.set.appearance.title')">
                  <button
                    v-for="opt in THEME_OPTIONS"
                    :key="opt.id"
                    type="button"
                    role="radio"
                    :aria-checked="adminTheme === opt.id"
                    :class="[opt.swatchClass, adminTheme === opt.id ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-foreground/30']"
                    class="grid gap-3 rounded-[16px] border bg-card p-3 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    @click="selectAdminTheme(opt.id)"
                  >
                    <span class="flex items-center gap-1.5" aria-hidden="true">
                      <span class="size-7 shrink-0 rounded-full border border-border" :style="{ background: 'var(--sw-primary)' }" />
                      <span class="size-7 shrink-0 rounded-lg border border-border" :style="{ background: 'var(--sw-surface)' }" />
                      <span class="size-7 shrink-0 rounded-lg" :style="{ background: 'var(--sw-accent)' }" />
                    </span>
                    <span class="flex items-center justify-between gap-2">
                      <span>{{ t(opt.labelKey) }}</span>
                      <span v-if="adminTheme === opt.id" class="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground" aria-hidden="true"><Icon name="check" :size="12" /></span>
                    </span>
                  </button>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="email" class="grid gap-4">
              <div class="rounded-xl border bg-card shadow-xs">
                <div class="p-4">
                  <h3 class="m-0 text-base font-semibold">{{ t("c.set.email.title") }}</h3>
                  <p class="m-0 text-xs text-muted-foreground">{{ t("c.set.email.sub") }}</p>
                </div>
                <p v-if="smtpLoading" class="m-0 border-t p-4 text-sm text-muted-foreground" role="status">{{ t("c.n.loading") }}</p>
                <div v-else-if="smtpLoadError" class="grid gap-3 border-t p-4">
                  <p class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpLoadError }}</p>
                  <Button variant="outline" size="sm" class="w-fit" type="button" @click="loadSmtpSettings">{{ t("c.pub.retry") }}</Button>
                </div>
                <template v-else>
                  <div class="grid gap-4 border-t p-4">
                    <div class="grid gap-4 sm:grid-cols-2">
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.email.host") }}
                        <Input
                          id="settings-email-host"
                          v-model="smtpForm.host"
                          type="text"
                          autocomplete="off"
                          spellcheck="false"
                          :placeholder="t('c.set.email.hostPh')"
                          :aria-invalid="smtpErr.host ? 'true' : undefined"
                          :aria-describedby="smtpErr.host ? 'settings-email-host-error' : undefined"
                          @input="clearSmtpError('host')"
                        />
                      </label>
                      <p v-if="smtpErr.host" id="settings-email-host-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpErr.host }}</p>
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.email.port") }}
                        <Input
                          id="settings-email-port"
                          v-model="smtpForm.port"
                          type="number"
                          min="1"
                          max="65535"
                          step="1"
                          inputmode="numeric"
                          autocomplete="off"
                          placeholder="587"
                          :aria-invalid="smtpErr.port ? 'true' : undefined"
                          :aria-describedby="smtpErr.port ? 'settings-email-port-error' : undefined"
                          @input="clearSmtpError('port')"
                        />
                      </label>
                      <p v-if="smtpErr.port" id="settings-email-port-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpErr.port }}</p>
                    </div>
                    <div class="grid gap-4 sm:grid-cols-2">
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.email.username") }}
                        <Input
                          id="settings-email-username"
                          v-model="smtpForm.username"
                          type="text"
                          autocomplete="username"
                          spellcheck="false"
                          :aria-invalid="smtpErr.username ? 'true' : undefined"
                          :aria-describedby="smtpErr.username ? 'settings-email-username-error' : undefined"
                          @input="clearSmtpError('username')"
                        />
                      </label>
                      <p v-if="smtpErr.username" id="settings-email-username-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpErr.username }}</p>
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.email.password") }}
                        <Input
                          id="settings-email-password"
                          v-model="smtpForm.password"
                          type="password"
                          autocomplete="new-password"
                          :placeholder="smtpSaved.hasPassword ? t('c.set.email.passwordSet') : t('c.set.email.passwordPh')"
                          :aria-invalid="smtpErr.password ? 'true' : undefined"
                          :aria-describedby="smtpErr.password ? 'settings-email-password-hint settings-email-password-error' : 'settings-email-password-hint'"
                          @input="clearSmtpError('password')"
                        />
                      </label>
                      <p v-if="smtpErr.password" id="settings-email-password-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpErr.password }}</p>
                    </div>
                    <p id="settings-email-password-hint" class="m-0 text-xs text-muted-foreground">{{ smtpSaved.hasPassword ? t("c.set.email.passwordSetHint") : t("c.set.email.passwordHint") }}</p>
                    <div class="grid gap-4 sm:grid-cols-2">
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.email.fromAddress") }}
                        <Input
                          id="settings-email-from-address"
                          v-model="smtpForm.fromAddress"
                          type="email"
                          autocomplete="email"
                          spellcheck="false"
                          :placeholder="t('c.set.email.fromAddressPh')"
                          :aria-invalid="smtpErr.fromAddress ? 'true' : undefined"
                          :aria-describedby="smtpErr.fromAddress ? 'settings-email-from-address-error' : undefined"
                          @input="clearSmtpError('fromAddress')"
                        />
                      </label>
                      <p v-if="smtpErr.fromAddress" id="settings-email-from-address-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpErr.fromAddress }}</p>
                      <label class="login-field grid gap-1.5 text-sm font-medium">{{ t("c.set.email.fromName") }}
                        <Input
                          id="settings-email-from-name"
                          v-model="smtpForm.fromName"
                          type="text"
                          autocomplete="off"
                          :aria-invalid="smtpErr.fromName ? 'true' : undefined"
                          :aria-describedby="smtpErr.fromName ? 'settings-email-from-name-error' : undefined"
                          @input="clearSmtpError('fromName')"
                        />
                      </label>
                      <p v-if="smtpErr.fromName" id="settings-email-from-name-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpErr.fromName }}</p>
                    </div>
                    <label v-if="smtpSaved.encryption !== undefined" class="login-field grid gap-1.5 text-sm font-medium sm:max-w-xs">{{ t("c.set.email.encryption") }}
                      <NativeSelect
                        id="settings-email-encryption"
                        :model-value="smtpForm.encryption"
                        :aria-label="t('c.set.email.encryption')"
                        @update:model-value="(v: string) => (smtpForm.encryption = v as SmtpEncryption)"
                      >
                        <option value="none">{{ t("c.set.email.encryptionNone") }}</option>
                        <option value="starttls">{{ t("c.set.email.encryptionStarttls") }}</option>
                        <option value="tls">{{ t("c.set.email.encryptionTls") }}</option>
                      </NativeSelect>
                    </label>
                  </div>
                  <div class="grid gap-3 border-t p-4">
                    <h4 class="m-0 text-sm font-semibold">{{ t("c.set.email.testTitle") }}</h4>
                    <div class="flex flex-wrap items-end gap-2">
                      <label class="login-field grid min-w-52 flex-1 gap-1.5 text-sm font-medium">{{ t("c.set.email.testTo") }}
                        <Input
                          id="settings-email-test-to"
                          v-model="smtpTestTo"
                          type="email"
                          autocomplete="email"
                          spellcheck="false"
                          :placeholder="t('c.form.emailPh')"
                          :aria-invalid="smtpTestErr ? 'true' : undefined"
                          :aria-describedby="smtpTestErr ? 'settings-email-test-to-error' : undefined"
                          @input="smtpTestErr = ''"
                        />
                      </label>
                      <Button variant="outline" type="button" :disabled="smtpTestBusy" @click="sendSmtpTest">
                        <Icon name="send" :size="15" /> {{ smtpTestBusy ? t("c.set.email.testSending") : t("c.set.email.testSend") }}
                      </Button>
                    </div>
                    <p v-if="smtpTestErr" id="settings-email-test-to-error" class="login-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ smtpTestErr }}</p>
                    <p v-else-if="smtpTestSentTo" class="m-0 flex items-center gap-1.5 text-sm text-green-700 dark:text-green-500" role="status"><Icon name="check" :size="14" /> {{ t("c.set.email.testSent", { to: smtpTestSentTo }) }}</p>
                  </div>
                  <div class="flex flex-wrap items-center justify-end gap-2 border-t bg-muted/50 px-4 py-3">
                    <span class="mr-auto text-xs text-muted-foreground">{{ smtpDirty ? t("c.set.conn.dirtyHint") : t("c.set.conn.cleanHint") }}</span>
                    <Button v-if="smtpDirty" variant="ghost" type="button" @click="discardSmtpSettings">{{ t("c.set.discard") }}</Button>
                    <Button type="button" :disabled="!smtpDirty || smtpSaving" @click="saveSmtpSettings">
                      {{ smtpSaving ? t("c.setup.saving") : t("c.setup.save") }}
                    </Button>
                  </div>
                </template>
              </div>
            </TabsContent>
          </TabsRoot>
        </section>
        <footer class="disclaimer page-footer flex items-center justify-between gap-2 px-1 py-2 text-[9px] text-muted-foreground">
          <span>giltza<span v-if="status?.appVersion"> v{{ status.appVersion }}</span></span>
          <Button variant="ghost" size="sm" as="a" href="https://github.com/mikelgmh/giltza" target="_blank" rel="noopener" class="gap-1.5">
            GitHub <Icon name="external-link" :size="14" />
          </Button>
        </footer>
      </div>
    </section>
            <div v-if="showForm" class="qr-overlay form-overlay fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 px-5 py-10" @click.self="requestCloseForm">
              <div ref="formDialogRef" tabindex="-1" class="qr-dialog form-dialog flex max-h-[calc(100dvh-80px)] w-full max-w-xl flex-col overflow-hidden rounded-xl border bg-background shadow-lg outline-none" role="dialog" aria-modal="true" :aria-label="isEditing ? t('c.form.editTitle') : t('c.form.title')">
              <div class="create-heading form-header flex items-start justify-between gap-4 border-b px-6 py-4">
                <div>
                  <strong class="text-lg font-medium">{{ isEditing ? t("c.form.editTitle") : t("c.form.title") }}</strong>
                  <p class="m-0 text-sm text-muted-foreground">{{ name.trim() || t("c.form.unnamed") }}: {{ relationLabel(relation).toLowerCase() }}, {{ t(expiryOptions.find((o) => o.value === expires)?.labelKey ?? "").toLowerCase() }}</p>
                </div>
                <Button variant="ghost" size="icon" class="close-button shrink-0" type="button" :aria-label="t('c.form.close')" @click="requestCloseForm"><Icon name="x" :size="18" /></Button>
              </div>
              <div class="create-panel grid min-h-0 flex-1 scroll-pb-[140px] scroll-pt-[6px] content-start overflow-y-auto px-6 py-4 sm:scroll-pb-[80px]">
              <div v-if="formErrorSummary.length > 0" class="form-error-summary mt-4 grid gap-1 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert">
                <strong class="text-destructive">{{ t("c.form.errorsTitle", { n: formErrorSummary.length }) }}</strong>
                <ul class="m-0 grid list-disc gap-0.5 pl-5">
                  <li v-for="entry in formErrorSummary" :key="entry.errKey">
                    <a class="text-destructive underline underline-offset-4" :href="`#${entry.fieldId}`" @click.prevent="focusFormError(entry.fieldId)">{{ entry.message }}</a>
                  </li>
                </ul>
              </div>
              <div class="form-grid">
                <section class="grid gap-4 border-b py-5 last:border-0">
                  <div class="flex flex-wrap items-baseline justify-between gap-2"><h2 class="m-0 text-sm font-medium">{{ t("c.form.sectionData") }}</h2></div>
                  <label class="grid content-start gap-1.5 text-sm font-medium [&>div]:w-full"><span class="field-label">{{ t("c.form.name") }} <span class="field-required font-normal text-muted-foreground">({{ t("c.form.required") }})</span></span><Input id="guest-name-input" v-model="name" autofocus aria-required="true" :placeholder="t('c.form.namePh')" /></label>
                  <label class="grid content-start gap-1.5 text-sm font-medium [&>div]:w-full"><span class="field-label">{{ t("c.form.email") }} <span class="field-required font-normal text-muted-foreground">({{ t("c.form.required") }})</span></span><Input id="guest-email-input" v-model="guestEmail" type="email" autocomplete="email" spellcheck="false" aria-required="true" :placeholder="t('c.form.emailPh')" :aria-invalid="formErrs.email ? 'true' : undefined" :aria-describedby="formErrs.email ? 'guest-email-hint guest-email-error' : 'guest-email-hint'" @input="clearFormErr('email')" /></label>
                  <p id="guest-email-hint" class="m-0 text-xs font-normal text-muted-foreground">{{ t("c.form.emailHint") }}</p>
                  <p v-if="formErrs.email" id="guest-email-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.email }}</p>
                  <div class="grid gap-1.5 text-sm font-medium">{{ t("c.form.relation") }}
                    <!-- h-auto/min-h-9 (scoped to this modal's chip groups; the
                         shared ToggleGroup default stays h-9 for segmented
                         controls): let the container grow with wrapped rows
                         instead of overflowing its fixed 36px height. -->
                    <ToggleGroup type="single" v-model="relation" :aria-label="t('c.form.relation')" class="flex h-auto min-h-9 flex-wrap gap-2">
                      <ToggleGroupItem v-for="opt in relationOptions" :key="opt.value" :value="opt.value" class="h-9 min-w-9 rounded-md border border-input px-3 text-sm shadow-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">{{ t(opt.labelKey) }}</ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                  <div class="grid gap-1.5 text-sm font-medium">{{ t("c.form.expiry") }}
                    <ToggleGroup type="single" v-model="expires" :aria-label="t('c.form.expiry')" class="flex h-auto min-h-9 flex-wrap gap-2">
                      <ToggleGroupItem v-for="opt in expiryOptions" :key="opt.value" :value="opt.value" class="h-9 min-w-9 rounded-md border border-input px-3 text-sm shadow-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">{{ t(opt.labelKey) }}</ToggleGroupItem>
                    </ToggleGroup>
                    <Input v-if="expires === 'custom'" v-model="customUntil" type="datetime-local" :aria-label="t('c.form.expiry')" />
                  </div>
                </section>

                <section class="grid gap-3 border-b py-5">
                  <h2 class="m-0 text-sm font-medium">{{ t("c.link.title") }}</h2>
                  <div class="flex min-w-0 items-center gap-1 rounded-lg border bg-secondary/40 px-3">
                    <span class="min-w-0 truncate font-mono text-xs text-muted-foreground">{{ linkPrefix }}</span>
                    <Input id="guest-custom-slug" v-model="customSlugInput" class="min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-xs shadow-none sm:text-xs" placeholder="familia-visita-2026" maxlength="50" autocomplete="off" spellcheck="false" :aria-label="t('c.link.customLabel')" @keyup.enter="applyCustomSlug" />
                    <span v-if="isEditing" class="flex shrink-0 items-center gap-1">
                      <Button variant="ghost" size="icon" type="button" class="size-7" :aria-label="t('c.qr.copy')" :title="t('c.qr.copy')" @click="copyLink(editingSlug ?? '')"><Icon name="link-2" :size="14" /></Button>
                      <Button variant="ghost" size="icon" type="button" class="size-7" :aria-label="t('c.qr.title')" :title="t('c.qr.title')" @click="openQr(editingSlug ?? '')"><Icon name="qr-code" :size="14" /></Button>
                      <Button variant="ghost" size="icon" type="button" class="size-7" :aria-label="t('c.menu.regenerate')" :title="t('c.menu.regenerate')" @click="regenerateLink(editingSlug ?? '')"><Icon name="refresh-cw" :size="14" /></Button>
                    </span>
                  </div>
                  <div v-if="slugDirty" class="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" type="button" :disabled="!customSlugInput.trim() || customSaving" @click="applyCustomSlug">{{ t("c.link.customAction") }}</Button>
                  </div>
                  <p v-if="isEditing" class="m-0 text-xs text-muted-foreground">{{ t("c.link.customHint") }}</p>
                  <p v-else class="m-0 text-xs text-muted-foreground">{{ t("c.link.customCreateHint") }}</p>
                  <p v-if="editingBindState && 'remaining' in editingBindState" class="m-0 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-500" role="status"><Icon name="clock-3" :size="14" /> {{ t("c.bind.countdownShort", { time: fmtBindRemaining(editingBindState.remaining) }) }}</p>
                  <p v-if="editingBindExpired" class="login-note pub-banner pub-warn m-0" role="status"><Icon name="clock-3" :size="14" /><span class="pub-text">{{ t("c.bind.expiredHint") }}</span></p>
                </section>

                <section class="grid gap-4 border-b py-5 last:border-0">
                  <div class="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 class="m-0 text-sm font-medium">{{ t("c.form.devices") }}</h2>
                    <span class="text-xs text-muted-foreground"><span class="devices-count">{{ t("c.form.devicesCount", { n: selectedDevices.length, total: devices.length }) }}</span> · <span class="adv-summary adv-limits-summary">{{ limitsSummary }}</span></span>
                  </div>
                <fieldset id="guest-devices" tabindex="-1" class="device-permission-field m-0 grid min-w-0 gap-3 border-0 p-0" :aria-invalid="formErrs.devices ? 'true' : undefined" :aria-describedby="formErrs.devices ? 'guest-devices-error' : undefined">
                  <legend class="sr-only">{{ t("c.form.devices") }}</legend>
                  <div v-if="selectedDevices.length > 0" class="form-selected-chips flex flex-wrap gap-1.5">
                    <Badge v-for="device in selectedDeviceList.slice(0, 3)" :key="device.id" variant="secondary" class="selected-chip" :title="device.entity_id">{{ device.name }}</Badge>
                    <Badge v-if="selectedDevices.length > 3" variant="secondary" class="selected-chip selected-chip-more text-muted-foreground">{{ t("c.form.devicesMore", { n: selectedDevices.length - 3 }) }}</Badge>
                  </div>
                  <label v-if="devices.length > 8" class="search-box form-devices-search relative block"><span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"><Icon name="search" :size="15" /></span><Input id="guest-devices-search" v-model="formDeviceQuery" type="search" class="pl-9" :placeholder="t('c.form.devicesSearchPh')" :aria-label="t('c.form.devicesSearch')" /></label>
                  <p v-if="devices.length > 8 && formDeviceQuery.trim()" class="field-hint form-devices-matches m-0 text-xs text-muted-foreground" role="status">{{ t("c.form.devicesMatches", { n: filteredFormDevices.length, total: devices.length }) }}</p>
                  <!-- No nested scrollport: an expanded card (270px) exceeded the
                       old max-h-60 viewport and clipped its limits section.
                       The list flows in the panel's own scroll instead. -->
                  <div class="device-choice-list device-choice-list--stack grid content-start gap-2 p-1.5">
                    <div
                      v-for="device in filteredFormDevices"
                      :key="device.id"
                      :data-device-card="device.id"
                      :class="selectedDevices.includes(device.id) ? 'device-card selected grid gap-3 rounded-lg border border-primary/60 p-3' : 'device-card grid gap-3 rounded-lg border p-3'"
                    >
                      <div class="device-choice flex items-center justify-between gap-4">
                        <span class="grid min-w-0">
                          <strong class="text-sm font-medium">{{ device.name }}</strong>
                          <small class="truncate text-xs text-muted-foreground" :title="device.entity_id">{{ t("c.form.doorOpenHint") }} · {{ device.domain }}</small>
                        </span>
                        <span class="flex shrink-0 items-center gap-2">
                          <Badge v-if="String(entityLimits[device.id] ?? '').trim() !== ''" variant="outline" class="limit-badge">{{ t("c.form.limitBadge", { n: String(entityLimits[device.id]).trim() }) }}</Badge>
                          <Switch :model-value="selectedDevices.includes(device.id)" :aria-label="device.name" @update:model-value="(v: boolean) => toggleDoor(device.id, v)" />
                        </span>
                      </div>
                      <div v-if="selectedDevices.includes(device.id)" class="device-limits grid gap-3 sm:grid-cols-2">
                        <label class="limit-item grid gap-1.5 text-sm font-medium">
                          <span class="limit-title">{{ t("c.form.limitLabel") }}</span>
                          <Input
                            :id="`guest-limit-${device.id}`"
                            v-model="entityLimits[device.id]"
                            type="number"
                            min="1"
                            step="1"
                            inputmode="numeric"
                            :placeholder="t('c.form.limitPh')"
                            :aria-label="`${device.name} — ${t('c.form.limitLabel')}`"
                            :aria-invalid="formErrs['limit-' + device.id] ? 'true' : undefined"
                            :aria-describedby="formErrs['limit-' + device.id] ? `guest-limit-${device.id}-error` : undefined"
                            @input="clearFormErr('limit-' + device.id)"
                          />
                          <small class="text-xs font-normal text-muted-foreground">{{ t("c.form.limitHint") }}</small>
                          <small v-if="formErrs['limit-' + device.id]" :id="`guest-limit-${device.id}-error`" class="field-error text-xs text-destructive" role="alert">{{ formErrs['limit-' + device.id] }}</small>
                        </label>
                        <label class="limit-item grid gap-1.5 text-sm font-medium">
                          <span class="limit-title">{{ t("c.form.resetLabel") }}</span>
                          <NativeSelect
                            v-model="entityResets[device.id]"
                            :disabled="String(entityLimits[device.id] ?? '').trim() === ''"
                            :aria-label="`${device.name} — ${t('c.form.resetLabel')}`"
                            :title="String(entityLimits[device.id] ?? '').trim() === '' ? t('c.form.resetNeed') : t('c.form.resetHint')"
                          >
                            <option value="">{{ t("c.form.resetNone") }}</option>
                            <option value="daily">{{ t("c.form.resetDaily") }}</option>
                            <option value="weekly">{{ t("c.form.resetWeekly") }}</option>
                          </NativeSelect>
                          <small class="text-xs font-normal text-muted-foreground">{{
                            String(entityLimits[device.id] ?? '').trim() === ''
                              ? t("c.form.resetNeed")
                              : t("c.form.resetHint")
                          }}</small>
                        </label>
                      </div>
                    </div>
                  </div>
                  <p v-if="devices.length > 0 && filteredFormDevices.length === 0" class="field-hint m-0 text-xs text-muted-foreground" role="status">{{ t("c.form.devicesNoMatch") }}</p>
                  <p v-if="formErrs.devices" id="guest-devices-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.devices }}</p>
                  <div v-if="devices.length === 0">
                    <Button class="primary-button" type="button" @click="goAddDeviceFromForm">
                      <Icon name="plus" :size="16" /> {{ t("c.dev.add") }}
                    </Button>
                  </div>
                  <small class="field-hint text-xs font-normal text-muted-foreground">{{ t("c.form.devicesHint") }}</small>
                </fieldset>
                </section>

                <section v-if="expires === 'custom'" class="adv-section form-schedule grid gap-4 border-b py-5 last:border-0">
                  <div class="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 class="m-0 text-sm font-medium">{{ t("c.sch.title") }}</h2>
                    <span class="adv-summary adv-schedule-summary text-xs text-muted-foreground">{{ scheduleSummary }}</span>
                  </div>
                  <label class="schedule-mode grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.repeat") }}</span>
                    <NativeSelect v-model="schedule.mode" :title="t({ once: 'c.sch.once', daily: 'c.sch.daily', weekdays: 'c.sch.weekdays', custom: 'c.sch.custom' }[schedule.mode])" @change="schedule = { ...schedule, mode: ($event.target as HTMLSelectElement).value as ScheduleMode }; clearFormErr('range'); clearFormErr('days')">
                      <option value="once">{{ t("c.sch.once") }}</option>
                      <option value="daily">{{ t("c.sch.daily") }}</option>
                      <option value="weekdays">{{ t("c.sch.weekdays") }}</option>
                      <option value="custom">{{ t("c.sch.custom") }}</option>
                    </NativeSelect>
                  </label>
                  <div v-if="schedule.mode === 'once'" class="schedule-fields grid grid-cols-2 gap-3">
                    <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.from") }}</span><Input id="guest-sch-start-date" v-model="schedule.startDate" type="date" @input="clearFormErr('range')" /></label>
                    <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.at") }}</span><Input id="guest-sch-start-time" v-model="schedule.startTime" type="time" @input="clearFormErr('range')" /></label>
                    <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.until") }}</span><Input id="guest-sch-end-date" v-model="schedule.endDate" type="date" :aria-invalid="formErrs.range ? 'true' : undefined" :aria-describedby="formErrs.range ? 'guest-sch-range-error' : undefined" @input="clearFormErr('range')" /></label>
                    <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.at") }}</span><Input id="guest-sch-end-time" v-model="schedule.endTime" type="time" @input="clearFormErr('range')" /></label>
                  </div>
                  <p v-if="schedule.mode === 'once' && formErrs.range" id="guest-sch-range-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.range }}</p>
                  <template v-if="schedule.mode !== 'once'">
                    <div class="schedule-fields schedule-recurring grid grid-cols-2 gap-3">
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.validFrom") }}</span><Input v-model="schedule.startDate" type="date" /></label>
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.untilOpt") }}</span><Input v-model="schedule.endDate" type="date" /></label>
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.from") }}</span><Input v-model="schedule.startTime" type="time" /></label>
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.sch.until") }}</span><Input v-model="schedule.endTime" type="time" /></label>
                    </div>
                    <div v-if="schedule.mode === 'custom'" id="guest-sch-days" tabindex="-1" class="weekday-picker grid grid-cols-7 gap-2" role="group" :aria-label="t('c.sch.daysLabel')" :aria-invalid="formErrs.days ? 'true' : undefined" :aria-describedby="formErrs.days ? 'guest-sch-days-error' : undefined">
                      <button
                        v-for="(day, index) in weekdayLabels"
                        :key="day + index"
                        type="button"
                        class="weekday inline-flex h-9 min-w-9 items-center justify-center rounded-md border border-input px-0 text-sm font-medium shadow-xs transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                        :aria-pressed="schedule.days.includes(index)"
                        :class="schedule.days.includes(index) ? 'weekday selected border-primary bg-primary text-primary-foreground hover:bg-primary' : 'weekday'"
                        @click="toggleDay(index)"
                      >
                        {{ day }}
                      </button>
                    </div>
                    <p v-if="schedule.mode === 'custom' && formErrs.days" id="guest-sch-days-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.days }}</p>
                    <p class="schedule-hint m-0 text-xs text-muted-foreground">
                      {{
                        schedule.mode === "daily"
                          ? t("c.sch.hintDaily")
                          : schedule.mode === "weekdays"
                            ? t("c.sch.hintWeekdays")
                            : t("c.sch.hintCustom")
                      }}
                    </p>
                  </template>
                </section>

                <section class="adv-section form-schedule grid gap-4 border-b py-5 last:border-0">
                  <div class="flex flex-wrap items-baseline justify-between gap-2"><h2 class="m-0 text-sm font-medium">{{ t("c.form.sectionSecurity") }}</h2></div>
                  <div class="grid gap-0.5">
                    <h3 class="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t("c.form.sectionLinking") }}</h3>
                    <p class="m-0 text-xs font-normal text-muted-foreground">{{ t("c.form.sectionLinkingHint") }}</p>
                  </div>
                  <div class="flex items-center justify-between gap-4 text-sm font-medium">
                    <span class="grid gap-0.5">{{ t("c.form.multiLabel") }}<span class="text-xs font-normal text-muted-foreground">{{ t("c.form.multiHint") }}</span></span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <Switch v-model="allowMulti" :disabled="requirePasskey" :title="requirePasskey ? t('c.form.passkeyNoPasswordWarn') : undefined" :aria-label="t('c.form.multiLabel')" @update:model-value="formErrs = {}" />
                    </span>
                  </div>
                  <div v-if="allowMulti" class="multi-pw-grid grid gap-3">
                    <div class="grid gap-3 sm:grid-cols-2">
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.form.pw") }}</span>
                        <span class="relative block">
                          <Input
                            id="guest-multi-password"
                            v-model="multiPassword"
                            class="pr-10"
                            :type="showMultiPw ? 'text' : 'password'"
                            autocomplete="new-password"
                            :placeholder="t('c.form.pwPh')"
                            :aria-invalid="formErrs.password ? 'true' : undefined"
                            :aria-describedby="formErrs.password ? 'guest-multi-pw-hint guest-multi-password-error' : 'guest-multi-pw-hint'"
                            :class="formErrs.password ? 'input-error border-destructive' : ''"
                            @input="clearFormErr('password')"
                          />
                          <Button variant="ghost" size="icon" type="button" class="absolute top-1/2 right-1 size-7 -translate-y-1/2" :aria-label="t('c.form.pwShow')" :aria-pressed="showMultiPw" @click="showMultiPw = !showMultiPw"><Icon :name="showMultiPw ? 'eye-off' : 'eye'" :size="16" /></Button>
                        </span>
                      </label>
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.form.pwConfirm") }}</span>
                        <span class="relative block">
                          <Input
                            id="guest-multi-password-confirm"
                            v-model="multiPasswordConfirm"
                            class="pr-10"
                            :type="showMultiPw ? 'text' : 'password'"
                            autocomplete="new-password"
                            :placeholder="t('c.form.pwConfirmPh')"
                            :aria-invalid="formErrs.passwordConfirm ? 'true' : undefined"
                            :aria-describedby="formErrs.passwordConfirm ? 'guest-multi-password-confirm-error' : undefined"
                            :class="formErrs.passwordConfirm ? 'input-error border-destructive' : ''"
                            @input="clearFormErr('passwordConfirm')"
                          />
                          <Button variant="ghost" size="icon" type="button" class="absolute top-1/2 right-1 size-7 -translate-y-1/2" :aria-label="t('c.form.pwShow')" :aria-pressed="showMultiPw" @click="showMultiPw = !showMultiPw"><Icon :name="showMultiPw ? 'eye-off' : 'eye'" :size="16" /></Button>
                        </span>
                      </label>
                    </div>
                    <p v-if="formErrs.password" id="guest-multi-password-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.password }}</p>
                    <p v-if="formErrs.passwordConfirm" id="guest-multi-password-confirm-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.passwordConfirm }}</p>
                    <ul class="pw-rules m-0 flex list-none flex-wrap gap-x-4 p-0 text-xs text-muted-foreground">
                      <li v-for="[ruleLabel, ruleOk] in pwRules" :key="ruleLabel" :class="ruleOk ? 'text-green-700' : ''">{{ ruleOk ? "✓" : "○" }} {{ ruleLabel }}</li>
                    </ul>
                    <small id="guest-multi-pw-hint" class="sr-only">{{ t("c.form.pwHint") }}</small>
                  </div>
                  <div class="flex items-center justify-between gap-4 text-sm font-medium">
                    <span class="grid gap-0.5">{{ t("c.form.passkeyLabel") }}<span class="text-xs font-normal text-muted-foreground">{{ t("c.form.passkeyHint") }}</span></span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <Switch v-model="requirePasskey" :aria-label="t('c.form.passkeyLabel')" @update:model-value="onPasskeyToggle" />
                    </span>
                  </div>
                  <p v-if="requirePasskey" class="geo-warn" role="status"><Icon name="key-round" :size="14" /> {{ t("c.form.passkeyNoPasswordWarn") }}</p>
                  <div class="grid gap-0.5 mt-2">
                    <h3 class="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t("c.form.sectionOpening") }}</h3>
                  </div>
                  <div v-if="requirePasskey" class="flex items-center justify-between gap-4 text-sm font-medium">
                    <span class="grid gap-0.5">{{ t("c.form.passkeyToOpenLabel") }}<span class="text-xs font-normal text-muted-foreground">{{ t("c.form.passkeyToOpenHint") }}</span></span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <Switch v-model="requirePasskeyToOpen" :aria-label="t('c.form.passkeyToOpenLabel')" @update:model-value="formErrs = {}" />
                    </span>
                  </div>
                  <div class="flex items-center justify-between gap-4 text-sm font-medium">
                    <span>{{ t("c.form.approvalLabel") }}</span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <Switch v-model="requireApproval" :aria-label="t('c.form.approvalLabel')" @update:model-value="onApprovalToggle" />
                    </span>
                  </div>
                  <div v-if="requireApproval" class="grid gap-3">
                    <p class="m-0 text-xs font-normal text-muted-foreground">{{ t("c.form.approvalHint") }}</p>
                    <div class="grid gap-1.5 text-sm font-medium">
                      <span class="field-label" id="guest-approval-notify-label">{{ t("c.form.approvalNotifyLabel") }}</span>
                      <div
                        v-if="approvalNotifyOptions.length > 0"
                        id="guest-approval-notify"
                        class="grid max-h-48 gap-1 overflow-y-auto rounded-md border bg-background p-2"
                        role="group"
                        aria-labelledby="guest-approval-notify-label"
                        :aria-invalid="formErrs.approvalNotify ? 'true' : undefined"
                        :aria-describedby="formErrs.approvalNotify ? 'guest-approval-notify-error' : undefined"
                      >
                        <label v-for="opt in approvalNotifyOptions" :key="opt.key" class="flex items-center gap-2 text-sm font-normal">
                          <input
                            type="checkbox"
                            class="size-4 shrink-0 accent-primary"
                            :checked="approvalNotifyServices.includes(opt.key)"
                            :disabled="!approvalNotifyServices.includes(opt.key) && approvalNotifyServices.length >= APPROVAL_NOTIFY_MAX"
                            @change="toggleApprovalNotifyDevice(opt.key, ($event.target as HTMLInputElement).checked)"
                          />
                          <span class="min-w-0 truncate">{{ opt.key }}</span>
                        </label>
                      </div>
                      <Input
                        v-else
                        id="guest-approval-notify"
                        v-model="approvalNotifyManual"
                        type="text"
                        autocomplete="off"
                        spellcheck="false"
                        :placeholder="t('c.form.approvalNotifyManual')"
                        :aria-label="t('c.form.approvalNotifyManual')"
                        :aria-invalid="formErrs.approvalNotify ? 'true' : undefined"
                        :aria-describedby="formErrs.approvalNotify ? 'guest-approval-notify-error' : undefined"
                        @input="clearFormErr('approvalNotify')"
                      />
                      <div class="flex flex-wrap items-baseline justify-between gap-2">
                        <span class="approval-notify-count text-xs font-normal text-muted-foreground">{{ t("c.form.approvalNotifySelected", { n: approvalNotifyEffectiveList.length, max: APPROVAL_NOTIFY_MAX }) }}</span>
                        <span v-if="approvalNotifyEffectiveList.length === 0" class="text-xs font-normal text-muted-foreground">{{ t("c.form.approvalNotifyDefault") }}</span>
                      </div>
                      <p v-if="formErrs.approvalNotify" id="guest-approval-notify-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.approvalNotify }}</p>
                    </div>
                    <p class="m-0 text-xs font-normal text-muted-foreground">{{ t("c.form.approvalNotifyHint") }}</p>
                  </div>
                  <div class="flex items-center justify-between gap-4 text-sm font-medium">
                    <span class="grid gap-0.5">{{ t("c.form.geoLabel") }}<span class="text-xs font-normal text-muted-foreground">{{ t("c.form.geoHint") }}</span></span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <Switch v-model="geoEnabled" :aria-label="t('c.form.geoLabel')" @update:model-value="clearFormErr('geo')" />
                    </span>
                  </div>
                  <div v-if="geoEnabled" class="geo-grid">
                    <p class="geo-warn"><Icon name="shield-check" :size="14" /> {{ t("c.form.geoWarn") }}</p>
                    <GeoMapPicker
                      :lat="geoPickerLat"
                      :lng="geoPickerLng"
                      :radius="geoPickerRadius"
                      @move="onGeoPick"
                    />
                    <p class="field-hint m-0 text-xs text-muted-foreground">{{ t("c.form.geoPickHint") }}</p>
                    <div class="geo-inputs grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.form.geoLat") }}</span>
                        <Input id="guest-geo-lat" v-model="geoLat" type="number" step="any" placeholder="40.4168" :aria-invalid="formErrs.geo ? 'true' : undefined" :aria-describedby="formErrs.geo ? 'guest-geo-error' : undefined" @input="clearFormErr('geo')" />
                      </label>
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.form.geoLng") }}</span>
                        <Input id="guest-geo-lng" v-model="geoLng" type="number" step="any" placeholder="-3.7038" :aria-invalid="formErrs.geo ? 'true' : undefined" :aria-describedby="formErrs.geo ? 'guest-geo-error' : undefined" @input="clearFormErr('geo')" />
                      </label>
                      <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.form.geoRadius") }}</span>
                        <Input id="guest-geo-radius" v-model="geoRadius" type="number" min="10" max="5000" step="1" :aria-invalid="formErrs.geo ? 'true' : undefined" :aria-describedby="formErrs.geo ? 'guest-geo-error' : 'guest-geo-radius-hint'" @input="clearFormErr('geo')" />
                      </label>
                    </div>
                    <p v-if="formErrs.geo" id="guest-geo-error" class="field-error m-0 text-xs text-destructive" role="alert">{{ formErrs.geo }}</p>
                    <small id="guest-geo-radius-hint" class="field-hint text-xs text-muted-foreground">{{ t("c.form.geoRadiusHint") }}</small>
                    <label class="grid gap-1.5 text-sm font-medium"><span class="field-label">{{ t("c.form.geoRadius") }}: {{ geoRadius }} m</span>
                      <input v-model="geoRadius" type="range" min="10" max="5000" step="10" class="w-full accent-primary" :aria-label="t('c.form.geoRadius')" @input="clearFormErr('geo')" />
                    </label>
                    <Button variant="outline" type="button" class="justify-self-start" @click="locateMe"><Icon name="map-pin" :size="16" />{{ t("c.form.geoUseMy") }}</Button>
                  </div>
                </section>

                <section v-if="isEditing" ref="boundSectionRef" class="grid gap-3 border-b py-5 last:border-0">
                  <div class="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 class="m-0 text-sm font-medium">{{ t("c.form.bound") }}</h2>
                    <span v-if="bindInfo && bindInfo.count > 0" class="text-xs text-muted-foreground">{{
                      bindInfo.count === 1
                        ? t("c.form.boundCount.one")
                        : t("c.form.boundCount.many", { n: bindInfo.count })
                    }} · {{ t("c.form.boundSince", { date: bindInfo.firstBoundAt ? formatEventDate(bindInfo.firstBoundAt) : "—" }) }}</span>
                    <span v-else class="text-xs text-muted-foreground">{{ t("c.form.notBound") }}</span>
                  </div>
                  <div v-if="bindInfo?.credentials?.length" class="bound-list divide-y rounded-lg border">
                    <div v-for="c in bindInfo.credentials" :key="c.credentialId" class="bound-row flex items-center gap-3 px-3 py-2 text-sm">
                      <Icon name="key-round" :size="16" class="shrink-0 text-muted-foreground" />
                      <span class="grid min-w-0 flex-1">
                        <strong class="truncate font-medium">{{ c.label || t("c.form.boundPasskeyName") }}</strong>
                        <small class="truncate text-xs text-muted-foreground">{{ [c.deviceType === "multiDevice" ? t("c.form.passkeySynced") : t("c.form.passkeyDeviceBound"), c.lastUsedAt ? t("c.form.passkeyLastUsed", { date: formatEventDate(c.lastUsedAt) }) : ""].filter(Boolean).join(" · ") }}</small>
                      </span>
                      <Button variant="ghost" size="sm" type="button" class="subtle-button shrink-0" @click="revokeCredential(c.credentialId)">{{ t("c.form.revokePasskey") }}</Button>
                    </div>
                  </div>
                  <div v-if="bindInfo && bindInfo.devices.length > 0" class="bound-list divide-y rounded-lg border">
                    <div v-for="(d, i) in pagedBoundDevices" :key="d.id" class="bound-row flex items-center gap-3 px-3 py-2 text-sm">
                      <Icon name="smartphone" :size="16" class="shrink-0 text-muted-foreground" />
                      <span class="grid min-w-0 flex-1">
                        <strong class="truncate font-medium">{{ d.label || t("c.form.boundDeviceName", { n: (currentBoundPage - 1) * BOUND_PAGE + i + 1 }) }}</strong>
                        <small class="truncate text-xs text-muted-foreground">{{ [d.browser, d.os].filter(Boolean).join(" · ") || "—" }}</small>
                      </span>
                      <span class="bound-ip shrink-0 text-xs text-muted-foreground" :title="d.ip ?? ''">{{ d.ip ?? "—" }}</span>
                    </div>
                  </div>
                  <nav v-if="boundPages > 1" class="bound-pagination flex items-center justify-between gap-2 text-xs text-muted-foreground" :aria-label="t('c.act.pagination')">
                    <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.prevPage')" :disabled="currentBoundPage === 1" @click="boundPage = currentBoundPage - 1"><Icon name="chevron-left" :size="16" /></Button>
                    <span role="status">{{ t("c.act.pageOf", { page: currentBoundPage, pageCount: boundPages }) }}</span>
                    <Button variant="outline" size="icon" type="button" :aria-label="t('c.act.nextPage')" :disabled="currentBoundPage === boundPages" @click="boundPage = currentBoundPage + 1"><Icon name="chevron-right" :size="16" /></Button>
                  </nav>
                  <Button
                    v-if="bindInfo && (bindInfo.count > 0 || (bindInfo.credentials?.length ?? 0) > 0)"
                    variant="outline"
                    size="sm"
                    class="subtle-button justify-self-start"
                    type="button"
                    @click="unlinkDevice"
                  >
                    <Icon name="link-2" :size="15" /> {{ t("c.form.unlink") }}
                  </Button>
                </section>
              </div>
              </div>
              <div class="create-footer form-footer flex flex-col-reverse gap-2 border-t bg-background px-6 py-4 sm:flex-row sm:items-center sm:justify-end">
                <span role="status" class="mr-auto text-xs text-destructive">{{ formErrorSummary[0]?.message ?? "" }}</span>
                <Button variant="outline" class="subtle-button form-cancel-button w-full sm:w-auto" type="button" @click="requestCloseForm">{{ t("c.confirm.cancel") }}</Button>
                <Button class="primary-button w-full sm:w-auto" type="button" :disabled="!name.trim()" @click="savePerson">
                  {{ isEditing ? t("c.form.update") : t("c.form.create") }} <Icon name="arrow-up-right" :size="15" />
                </Button>
              </div>
              </div>
            </div>
    <div v-if="qrGuest" class="qr-overlay qr-print-area fixed inset-0 z-50 grid place-items-center overflow-auto bg-black/40 p-4" @click.self="closeQr" @keydown.escape="closeQr">
      <div ref="qrDialogRef" tabindex="-1" class="qr-dialog grid w-full max-w-sm gap-4 rounded-[21px] border bg-background p-6 shadow-lg outline-none" role="dialog" aria-modal="true" :aria-label="t('c.qr.title')">
        <div class="qr-heading flex items-start justify-between gap-4">
          <div>
            <strong class="text-lg font-semibold">{{ t("c.qr.title") }}</strong>
            <p class="m-0 mt-0.5 text-sm text-muted-foreground">{{ qrGuest.name }}</p>
          </div>
          <Button variant="ghost" size="icon" class="close-button shrink-0" type="button" :aria-label="t('c.qr.close')" @click="closeQr"><Icon name="x" :size="18" /></Button>
        </div>
        <div class="qr-code justify-self-center [&_svg]:h-auto [&_svg]:w-full" v-html="qrSvg"></div>
        <p class="qr-url m-0 text-center text-xs break-all text-muted-foreground">{{ qrUrl }}</p>
        <p v-for="warning in qrWarnings" :key="warning" class="login-note pub-banner m-0" role="status">
          <Icon name="shield-check" :size="14" /><span class="pub-text">{{ warning }}</span>
        </p>
        <div class="qr-actions flex flex-wrap justify-end gap-2">
          <Button variant="outline" size="sm" class="subtle-button" type="button" @click="copyQrLink"><Icon name="link-2" :size="15" /> {{ t("c.qr.copy") }}</Button>
          <Button variant="outline" size="sm" class="subtle-button" type="button" @click="downloadQr"><Icon name="download" :size="15" /> {{ t("c.qr.download") }}</Button>
          <Button variant="outline" size="sm" class="subtle-button" type="button" @click="printQr"><Icon name="printer" :size="15" /> {{ t("c.qr.print") }}</Button>
          <Button size="sm" class="primary-button" type="button" @click="closeQr">{{ t("c.qr.close") }}</Button>
        </div>
      </div>
    </div>
    <div v-if="bindWaitVisible" class="qr-overlay fixed inset-0 z-[70] grid place-items-center overflow-auto bg-black/40 p-4">
      <div ref="bindWaitDialogRef" tabindex="-1" class="grid w-full max-w-sm gap-4 rounded-[21px] border bg-background p-6 shadow-lg outline-none" role="dialog" aria-modal="true" :aria-label="bindWaitIsPasskey ? t('c.bind.passkeyWaitTitle') : t('c.bind.waitTitle')">
        <div class="flex items-center justify-between gap-4">
          <Button variant="ghost" size="sm" type="button" class="-ml-2" @click="closeBindWaitBack"><Icon name="arrow-left" :size="16" /> {{ t("c.bind.back") }}</Button>
        </div>
        <template v-if="bindWaitState === 'waiting'">
          <div class="grid justify-items-center gap-3 text-center">
            <span class="size-10 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden="true"></span>
            <strong class="text-lg font-semibold">{{ bindWaitIsPasskey ? t("c.bind.passkeyWaitTitle") : t("c.bind.waitTitle") }}</strong>
            <p class="m-0 text-sm text-muted-foreground">{{ bindWaitIsPasskey ? t("c.bind.passkeyWaitBody") : t("c.bind.waitBody") }}</p>
          </div>
          <div class="qr-code justify-self-center [&_svg]:h-auto [&_svg]:w-full" v-html="bindWaitQr"></div>
          <code class="block break-all rounded-lg bg-secondary px-3 py-2 text-center font-mono text-xs">{{ bindWaitUrl }}</code>
          <Button variant="outline" size="sm" type="button" class="justify-self-center" @click="copySnippet(bindWaitUrl)"><Icon name="copy" :size="14" /> {{ t("c.api.copy") }}</Button>
          <div class="grid gap-1.5">
            <div class="flex items-baseline justify-between text-xs text-muted-foreground"><span>{{ t("c.bind.remaining") }}</span><span class="font-mono text-sm font-semibold tabular-nums text-foreground">{{ bindWaitRemainingLabel }}</span></div>
            <div class="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" :aria-valuenow="bindWaitRemaining" aria-valuemin="0" :aria-valuemax="300"><div class="h-full rounded-full bg-primary transition-[width] duration-300" :style="{ width: `${bindWaitProgress}%` }"></div></div>
          </div>
        </template>
        <template v-else-if="bindWaitState === 'success'">
          <div class="grid justify-items-center gap-3 text-center">
            <span class="grid size-12 place-items-center rounded-full bg-primary/10 text-primary"><Icon name="check" :size="24" /></span>
            <strong class="text-lg font-semibold">{{ t("c.bind.successTitle") }}</strong>
            <p class="m-0 text-sm text-muted-foreground">{{ t("c.bind.successBody", { device: bindWaitDevice }) }}</p>
          </div>
          <Button type="button" class="primary-button w-full" @click="closeBindWaitBack">{{ t("c.bind.done") }}</Button>
        </template>
        <template v-else>
          <div class="grid justify-items-center gap-3 text-center">
            <span class="grid size-12 place-items-center rounded-full bg-destructive/10 text-destructive"><Icon name="x" :size="24" /></span>
            <strong class="text-lg font-semibold">{{ t("c.bind.timeoutTitle") }}</strong>
            <p class="m-0 text-sm text-muted-foreground">{{ t("c.bind.timeoutBody") }}</p>
          </div>
          <Button type="button" class="primary-button w-full" @click="closeBindWaitBack"><Icon name="arrow-left" :size="16" /> {{ t("c.bind.back") }}</Button>
        </template>
      </div>
    </div>
    <div v-if="confirmDialog" class="qr-overlay confirm-overlay fixed inset-0 z-50 grid place-items-center overflow-auto bg-black/40 p-4" @click.self="closeConfirm">
      <div ref="confirmDialogRef" tabindex="-1" class="qr-dialog confirm-dialog grid w-full max-w-sm gap-4 rounded-[21px] border bg-background p-6 shadow-lg outline-none" role="alertdialog" aria-modal="true" aria-describedby="confirm-dialog-body" :aria-label="confirmDialog.title">
        <div class="qr-heading flex items-start justify-between gap-4">
          <div>
            <strong class="text-lg font-semibold">{{ confirmDialog.title }}</strong>
            <p id="confirm-dialog-body" class="m-0 mt-0.5 text-sm text-muted-foreground">{{ confirmDialog.body }}</p>
          </div>
          <Button variant="ghost" size="icon" class="close-button shrink-0" type="button" :aria-label="t('c.qr.close')" :disabled="confirmBusy" @click="closeConfirm"><Icon name="x" :size="18" /></Button>
        </div>
        <div class="qr-actions confirm-actions flex flex-wrap justify-end gap-2">
          <Button variant="outline" class="subtle-button" type="button" data-focus-initial :disabled="confirmBusy" @click="closeConfirm">{{ t("c.confirm.cancel") }}</Button>
          <Button
            :variant="confirmDialog.danger ? 'destructive' : 'default'"
            :class="confirmDialog.danger ? 'danger-button' : 'primary-button'"
            type="button"
            :disabled="confirmBusy"
            @click="runConfirm"
          >
            {{ confirmBusy ? t("c.setup.saving") : confirmDialog.confirmLabel }}
          </Button>
        </div>
      </div>
    </div>
    <Sonner
      position="bottom-right"
      :visible-toasts="3"
      :toast-options="SONNER_TOAST_OPTIONS"
      :style="{
        '--normal-bg': 'var(--dark-surface)',
        '--normal-text': 'var(--primary-foreground)',
        '--normal-border': 'transparent',
        '--border-radius': '20px',
      }"
    />
    <div v-if="notice" :role="noticeKind === 'error' ? 'alert' : 'status'" class="toast fixed right-4 bottom-4 z-[60] flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-xl bg-neutral-900 px-4 py-3 text-sm text-white shadow-lg">
      <Icon :name="noticeKind === 'error' ? 'x' : 'check'" :size="16" />{{ notice
      }}<Button variant="ghost" size="icon" class="ml-1 size-7 shrink-0 text-white hover:bg-white/10 hover:text-white" type="button" :aria-label="t('c.toast.close')" @click="dismissNotice"><Icon name="x" :size="15" /></Button>
    </div>
    <SetupWizard v-if="showWizard && setupStatus" :initial="setupStatus.values" :dismissible="setupForceOpen" @done="onSetupDone" @add-first-door="onSetupAddFirstDoor" @close="setupForceOpen = false" />
    </template>
  </main>
</template>
