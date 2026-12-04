<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import qrcode from "qrcode-generator";
import DeviceRow, { type Device } from "./DeviceRow.vue";
import Icon from "./Icon.vue";
import SetupWizard from "./SetupWizard.vue";
import type { SetupValues } from "@/shared/setup";
import { apiUrl, guestUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { formatExpiryLabel } from "../lib/expiry-label";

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
}
interface Guest {
  slug: string;
  name: string;
  relation: string;
  expiresAt: string | null;
  expiresLabel: string;
  expiryPreset: string | null;
  schedule: Schedule | null;
  active: number | boolean;
  valid: boolean;
  entities: GuestEntity[];
}
interface ActivityItem {
  id: number;
  entityId: string;
  success: number | boolean;
  guestSlug: string | null;
  guestName: string | null;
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
interface DiscoverCandidate {
  entity_id: string;
  friendly_name: string;
  domain: string;
  service: string;
  state: string;
}

type ExpiryPreset = "24h" | "today22" | "7d" | "permanent" | "custom";
type Filter = "all" | "active" | "revoked";
type View = "accesos" | "dispositivos" | "actividad" | "ajustes";

const { t, lang, toggleLang } = useI18n();
const logoUrl = computed(() => apiUrl("/giltza.svg"));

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
const bindInfo = ref<{ count: number; firstBoundAt: string | null } | null>(null);
const name = ref("");
const relation = ref("Visita");
const expires = ref<ExpiryPreset>("24h");
const selectedDevices = ref<number[]>([]);
const schedule = ref<Schedule>(initialSchedule());
const notice = ref("");
const qrSlug = ref<string | null>(null);
const view = ref<View>("accesos");
const showDevicePicker = ref(false);
const deviceSearch = ref("");
const discoveredDevices = ref<DiscoverCandidate[] | null>(null);
const scanning = ref(false);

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
    const text = await res.text().catch(() => "");
    let code: string | undefined;
    let detail = text;
    try {
      const parsed = JSON.parse(text) as { code?: unknown; error?: unknown };
      if (typeof parsed?.code === "string") code = parsed.code;
      if (typeof parsed?.error === "string") detail = parsed.error;
    } catch {
      /* non-JSON error body: keep raw text. */
    }
    const err = new Error(detail || `HTTP ${res.status}`) as Error & { code?: string };
    if (code) err.code = code;
    throw err;
  }
  return (await res.json()) as T;
}

/** Server `code` → localized string; falls back to the server detail text. */
function errorText(e: unknown): string {
  const err = e as (Error & { code?: string }) | null;
  const code = err?.code;
  if (code) {
    const key = `err.${code}`;
    const localized = t(key);
    if (localized !== key) return localized;
  }
  return err?.message || t("err.unknown");
}

/** Localized expiry label: preset-driven, legacy `expiresLabel` as fallback. */
function expiryLabel(g: Guest): string {
  return formatExpiryLabel(g.expiryPreset ?? null, g.expiresAt, g.schedule, lang.value, g.expiresLabel);
}

async function loadDevices(): Promise<void> {
  devices.value = await api<Device[]>("/api/giltza/devices");
  if (selectedDevices.value.length === 0 && devices.value.length > 0) {
    selectedDevices.value = [devices.value[0]!.id];
  }
}

async function loadGuests(): Promise<void> {
  guests.value = await api<Guest[]>("/api/giltza/guests");
}

async function loadActivity(): Promise<void> {
  activity.value = await api<ActivityItem[]>("/api/giltza/activity?limit=100");
}

async function loadStatus(): Promise<void> {
  status.value = await api<StatusInfo>("/api/giltza/status");
}

interface SetupState {
  complete: boolean;
  missing: string[];
  values: SetupValues;
}

const setupStatus = ref<SetupState | null>(null);
const showWizard = computed(() => authState.value === "ok" && !!setupStatus.value && !setupStatus.value.complete);

/** First-run wizard state: on failure keep the console as-is (never block). */
async function loadSetup(): Promise<void> {
  try {
    setupStatus.value = await api<SetupState>("/api/giltza/setup");
  } catch {
    setupStatus.value = null;
  }
}

/* ── Ajustes en línea (edición directa, sin asistente) ── */

const setHaUrl = ref("");
const setHaToken = ref("");
const setExtUrl = ref("");
const setHaVersion = ref("");
const setHaTesting = ref(false);
const setSaving = ref(false);
const setSaved = ref(false);
const setRestart = ref<"idle" | "working" | "requested" | "manual" | "error">("idle");
const setRestartError = ref("");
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
  setHaUrl.value = v.haUrl;
  setHaToken.value = "";
  setExtUrl.value = v.externalUrl;
  setHaVersion.value = "";
  setErr.value = {};
}

function clearSettingsError(field: string): void {
  if (setErr.value[field]) {
    const { [field]: _drop, ...rest } = setErr.value;
    setErr.value = rest;
  }
}

const setHaUrlOk = computed(() => settingsIsHttpUrl(setHaUrl.value));
const setExtOk = computed(() => setExtUrl.value.trim() === "" || settingsIsHttpUrl(setExtUrl.value));
const settingsAddon = computed(() => setupStatus.value?.values.managedByAddon === true);
const storedHaToken = computed(() => setupStatus.value?.values.haTokenSet === true);

const settingsDirty = computed(() => {
  const v = setupStatus.value?.values;
  if (!v) return false;
  if (!v.managedByAddon && (setHaUrl.value.trim() !== v.haUrl || setHaToken.value.trim() !== "")) return true;
  return setExtUrl.value.trim() !== v.externalUrl;
});

function validateSettings(): boolean {
  const next: Record<string, string> = {};
  if (!settingsAddon.value) {
    if (!setHaUrlOk.value) next.haUrl = t("c.setup.err.haUrl");
    if (setHaToken.value.trim() === "" && !storedHaToken.value) next.haToken = t("c.setup.err.haToken");
  }
  if (!setExtOk.value) next.externalUrl = t("c.setup.err.extUrl");
  setErr.value = next;
  return Object.keys(next).length === 0;
}

async function testSettingsHa(): Promise<void> {
  setHaVersion.value = "";
  if (!validateSettings()) return;
  setHaTesting.value = true;
  try {
    const body: Record<string, unknown> = { haUrl: setHaUrl.value.trim(), dryRun: true };
    if (setHaToken.value.trim()) body.haToken = setHaToken.value;
    const r = await api<{ haVersion?: string }>("/api/giltza/setup", { method: "PUT", body: JSON.stringify(body) });
    if (r.haVersion) setHaVersion.value = r.haVersion;
  } catch (e) {
    notice.value = t("c.setup.saveError", { error: errorText(e) });
  } finally {
    setHaTesting.value = false;
  }
}

async function saveSettings(): Promise<void> {
  if (!validateSettings()) return;
  const v = setupStatus.value?.values;
  if (!v) return;
  const body: Record<string, unknown> = {};
  if (!v.managedByAddon) {
    if (setHaUrl.value.trim() !== v.haUrl) body.haUrl = setHaUrl.value.trim();
    if (setHaToken.value.trim()) body.haToken = setHaToken.value;
  }
  if (setExtUrl.value.trim() !== v.externalUrl) body.externalUrl = setExtUrl.value.trim();
  if (Object.keys(body).length === 0) return;
  setSaving.value = true;
  try {
    const r = await api<{ haVersion?: string }>("/api/giltza/setup", { method: "PUT", body: JSON.stringify(body) });
    if (r.haVersion) setHaVersion.value = r.haVersion;
    setSaved.value = true;
    setRestart.value = "idle";
    await loadSetup();
    prefillSettings();
    setHaToken.value = "";
    notice.value = "";
  } catch (e) {
    const err = e as Error & { code?: string; field?: string };
    if (err.field) {
      setErr.value = { ...setErr.value, [err.field]: t("c.setup.saveError", { error: errorText(e) }) };
    } else {
      notice.value = t("c.setup.saveError", { error: errorText(e) });
    }
  } finally {
    setSaving.value = false;
  }
}

async function restartFromSettings(): Promise<void> {
  setRestart.value = "working";
  setRestartError.value = "";
  try {
    await api("/api/giltza/setup/restart", { method: "POST" });
    setRestart.value = "requested";
  } catch (e) {
    const err = e as Error & { code?: string };
    if (err?.code === "manual_restart") {
      setRestart.value = "manual";
    } else {
      setRestart.value = "error";
      setRestartError.value = errorText(e);
    }
  }
}

/* ── Standalone admin login (Home Assistant) ── */

type AuthState = "checking" | "login" | "ok";

const authState = ref<AuthState>("checking");
const loginHaUrl = ref("");
const loginHaToken = ref("");
const loginBusy = ref(false);
const loginUnrestricted = ref(false);

async function checkAuth(): Promise<boolean> {
  try {
    const s = await api<{ admin: boolean }>("/api/giltza/auth/status");
    return s.admin === true;
  } catch {
    return false;
  }
}

async function doLogin(): Promise<void> {
  notice.value = "";
  loginBusy.value = true;
  try {
    const r = await api<{ ok: boolean; adminRestricted?: boolean }>("/api/giltza/auth/login", {
      method: "POST",
      body: JSON.stringify({ haUrl: loginHaUrl.value.trim(), haToken: loginHaToken.value }),
    });
    loginUnrestricted.value = r.adminRestricted === true;
    loginHaToken.value = "";
    authState.value = "ok";
    await loadSetup();
    await loadAll();
  } catch (e) {
    notice.value = t("c.setup.saveError", { error: errorText(e) });
  } finally {
    loginBusy.value = false;
  }
}

async function loadAll(): Promise<void> {
  try {
    await Promise.all([loadDevices(), loadGuests(), loadActivity(), loadStatus()]);
    loadingError.value = false;
  } catch {
    loadingError.value = true;
    notice.value = t("c.n.loadError");
  } finally {
    loaded.value = true;
  }
}

function onSetupDone(): void {
  if (setupStatus.value) setupStatus.value.complete = true;
  void loadStatus().catch(() => {});
  void loadSetup().then(() => prefillSettings());
}

onMounted(async () => {
  await loadSetup();
  prefillSettings();
  const admin = await checkAuth();
  if (admin) {
    authState.value = "ok";
    await loadAll();
  } else if (setupStatus.value && !setupStatus.value.complete) {
    // Fresh standalone install: the wizard is public, but saving needs a
    // session — stay on the login gate until the HA login succeeds.
    loginHaUrl.value = setupStatus.value.values.haUrl ?? "";
    authState.value = "login";
  } else {
    loginHaUrl.value = setupStatus.value?.values.haUrl ?? "";
    authState.value = "login";
  }
});

function guestActive(g: Guest): boolean {
  return Boolean(g.active) && g.valid;
}

const visibleGuests = computed(() =>
  guests.value.filter((guest) => {
    const matchesSearch = guest.name.toLowerCase().includes(query.value.toLowerCase());
    const matchesFilter =
      filter.value === "all" || (filter.value === "active" ? guestActive(guest) : !guestActive(guest));
    return matchesSearch && matchesFilter;
  }),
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

function resetForm(): void {
  name.value = "";
  relation.value = "Visita";
  expires.value = "24h";
  schedule.value = initialSchedule();
  selectedDevices.value = devices.value.length > 0 ? [devices.value[0]!.id] : [];
  editingSlug.value = null;
}

function openCreate(): void {
  if (showForm.value && !isEditing.value) {
    showForm.value = false;
    return;
  }
  resetForm();
  showForm.value = true;
}

function openEdit(person: Guest): void {
  name.value = person.name;
  relation.value = person.relation;
  expires.value = (person.expiryPreset ?? "permanent") as ExpiryPreset;
  selectedDevices.value = person.entities.map((e) => e.id);
  schedule.value = person.schedule ? { ...initialSchedule(), ...person.schedule } : initialSchedule();
  editingSlug.value = person.slug;
  bindInfo.value = null;
  showForm.value = true;
  void refreshBindInfo(person.slug);
}

async function refreshBindInfo(slug: string): Promise<void> {
  try {
    bindInfo.value = await api<{ count: number; firstBoundAt: string | null }>(
      `/api/giltza/guests/${encodeURIComponent(slug)}/devices`,
    );
  } catch {
    bindInfo.value = null;
  }
}

async function unlinkDevice(): Promise<void> {
  const slug = editingSlug.value;
  if (!slug) return;
  if (!window.confirm(t("c.form.unlinkConfirm", { name: name.value.trim() }))) return;
  try {
    await api(`/api/giltza/guests/${encodeURIComponent(slug)}/devices`, { method: "DELETE" });
    await refreshBindInfo(slug);
    notice.value = t("c.n.deviceUnbound");
  } catch (e) {
    notice.value = t("c.n.unlinkError", { error: errorText(e) });
  }
}

function cancelForm(): void {
  showForm.value = false;
  editingSlug.value = null;
  bindInfo.value = null;
}

function validateForm(): boolean {
  if (!name.value.trim()) return false;
  if (selectedDevices.value.length === 0) {
    notice.value = t("c.n.needDevice");
    return false;
  }
  if (
    expires.value === "custom" &&
    schedule.value.mode === "once" &&
    new Date(`${schedule.value.endDate}T${schedule.value.endTime}`) <=
      new Date(`${schedule.value.startDate}T${schedule.value.startTime}`)
  ) {
    notice.value = t("c.n.badRange");
    return false;
  }
  if (expires.value === "custom" && ["weekdays", "custom"].includes(schedule.value.mode) && schedule.value.days.length === 0) {
    notice.value = t("c.n.needDays");
    return false;
  }
  return true;
}

async function createPerson() {
  if (!validateForm()) return;
  try {
    await api<Guest>("/api/giltza/guests", {
      method: "POST",
      body: JSON.stringify({
        name: name.value.trim(),
        relation: relation.value,
        expiryPreset: expires.value,
        ...(expires.value === "custom" ? { expiresAt: expiryPresetForCustom() } : {}),
        schedule: expires.value === "custom" ? { ...schedule.value, days: [...schedule.value.days] } : null,
        entityIds: [...selectedDevices.value],
      }),
    });
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    resetForm();
    showForm.value = false;
    notice.value = t("c.n.created");
  } catch (e) {
    notice.value = t("c.n.createError", { error: errorText(e) });
  }
}

async function updatePerson() {
  const slug = editingSlug.value;
  if (!slug || !validateForm()) return;
  try {
    const updated = await api<Guest>(`/api/giltza/guests/${slug}`, {
      method: "PUT",
      body: JSON.stringify({
        name: name.value.trim(),
        relation: relation.value,
        expiryPreset: expires.value,
        ...(expires.value === "custom" ? { expiresAt: expiryPresetForCustom() } : {}),
        schedule: expires.value === "custom" ? { ...schedule.value, days: [...schedule.value.days] } : null,
        entityIds: [...selectedDevices.value],
      }),
    });
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    const displayName = updated.name;
    cancelForm();
    notice.value = t("c.n.updated", { name: displayName });
  } catch (e) {
    notice.value = t("c.n.updateError", { error: errorText(e) });
  }
}

async function deletePerson(slug: string) {
  const target = guests.value.find((g) => g.slug === slug);
  if (!target) return;
  if (!window.confirm(t("c.person.deleteConfirm", { name: target.name }))) return;
  try {
    await api(`/api/giltza/guests/${slug}`, { method: "DELETE" });
    await loadGuests();
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    notice.value = t("c.n.deleted", { name: target.name });
  } catch (e) {
    notice.value = t("c.n.deleteError", { error: errorText(e) });
  }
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
  const next = !Boolean(target.active);
  try {
    const updated = await api<Guest>(`/api/giltza/guests/${slug}`, {
      method: "PATCH",
      body: JSON.stringify({ active: next }),
    });
    guests.value = guests.value.map((g) => (g.slug === slug ? updated : g));
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    notice.value = next ? t("c.n.restored", { name: target.name }) : t("c.n.revoked", { name: target.name });
  } catch (e) {
    notice.value = t("c.n.toggleError", { error: errorText(e) });
  }
}

async function copyLinkText(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    notice.value = t("c.n.linkFallback", { url });
    return false;
  }
}

async function copyLink(slug: string) {
  const url = guestUrl(slug, status.value?.externalUrl ?? null);
  if (await copyLinkText(url)) notice.value = t("c.n.linkCopied");
}

const qrGuest = computed(() => guests.value.find((g) => g.slug === qrSlug.value) ?? null);

const qrUrl = computed(() =>
  qrGuest.value ? guestUrl(qrGuest.value.slug, status.value?.externalUrl ?? null) : "",
);

/** Inline SVG of the current guest link (same absolute URL as copy-link). */
const qrSvg = computed(() => {
  if (!qrUrl.value) return "";
  try {
    const qr = qrcode(0, "M");
    qr.addData(qrUrl.value);
    qr.make();
    return qr.createSvgTag({ scalable: true, margin: 0 });
  } catch {
    return "";
  }
});

function openQr(slug: string): void {
  qrSlug.value = slug;
}

function closeQr(): void {
  qrSlug.value = null;
}

async function copyQrLink(): Promise<void> {
  if (!qrUrl.value) return;
  if (await copyLinkText(qrUrl.value)) notice.value = t("c.n.linkCopied");
}

async function regenerateLink(slug: string) {
  const target = guests.value.find((g) => g.slug === slug);
  if (!target) return;
  if (!window.confirm(t("c.row.regenerateConfirm", { name: target.name }))) return;
  try {
    const rotated = await api<Guest>(`/api/giltza/guests/${encodeURIComponent(slug)}/regenerate`, {
      method: "POST",
    });
    guests.value = guests.value.map((g) => (g.slug === slug ? rotated : g));
    if (editingSlug.value === slug) {
      editingSlug.value = rotated.slug;
      void refreshBindInfo(rotated.slug);
    }
    try {
      await loadStatus();
    } catch {
      /* counts refresh is best-effort. */
    }
    const url = guestUrl(rotated.slug, status.value?.externalUrl ?? null);
    if (await copyLinkText(url)) notice.value = t("c.n.linkRegenerated");
  } catch (e) {
    notice.value = t("c.n.regenerateError", { error: errorText(e) });
  }
}

function setViewAndTop(next: View) {
  view.value = next;
  showForm.value = false;
  editingSlug.value = null;
  if (next === "ajustes") {
    setSaved.value = false;
    setRestart.value = "idle";
    setRestartError.value = "";
    void (async () => {
      await loadSetup();
      prefillSettings();
    })();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function startDiscovery() {
  showDevicePicker.value = true;
  deviceSearch.value = "";
  discoveredDevices.value = null;
  scanning.value = true;
  try {
    const result = await api<{ candidates: DiscoverCandidate[] }>("/api/giltza/devices/discover");
    discoveredDevices.value = result.candidates;
  } catch (e) {
    notice.value = t("c.n.discoverError", { error: errorText(e) });
    discoveredDevices.value = [];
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
    notice.value = t("c.n.deviceAdded", { name: candidate.friendly_name });
  } catch (e) {
    notice.value = t("c.n.createError", { error: errorText(e) });
  }
}

async function removeDevice(device: Device) {
  if (!window.confirm(t("c.dev.removeConfirm", { name: device.name }))) return;
  try {
    await api(`/api/giltza/devices/${device.id}`, { method: "DELETE" });
    selectedDevices.value = selectedDevices.value.filter((id) => id !== device.id);
    await Promise.all([loadDevices(), loadGuests()]);
    notice.value = t("c.n.deviceRemoved", { name: device.name });
  } catch (e) {
    notice.value = t("c.n.removeError", { error: errorText(e) });
  }
}

async function renameDevice(device: Device, name: string) {
  try {
    await api(`/api/giltza/devices/${device.id}`, {
      method: "PUT",
      body: JSON.stringify({ name }),
    });
    await Promise.all([loadDevices(), loadGuests()]);
    notice.value = t("c.n.deviceRenamed", { name });
  } catch (e) {
    notice.value = t("c.n.renameError", { error: errorText(e) });
  }
}

const availableDevices = computed(() =>
  (discoveredDevices.value ?? []).filter(
    (device) =>
      !devices.value.some((linked) => linked.entity_id === device.entity_id) &&
      `${device.friendly_name} ${device.entity_id}`.toLocaleLowerCase().includes(deviceSearch.value.toLocaleLowerCase()),
  ),
);

const navItems: Array<{ id: View; labelKey: string; icon: string }> = [
  { id: "accesos", labelKey: "c.nav.access", icon: "users" },
  { id: "dispositivos", labelKey: "c.nav.devices", icon: "lock-keyhole" },
  { id: "actividad", labelKey: "c.nav.activity", icon: "activity" },
  { id: "ajustes", labelKey: "c.nav.settings", icon: "settings" },
];

const titles = computed<Record<View, string>>(() => ({
  accesos: t("c.title.access"),
  dispositivos: t("c.title.devices"),
  actividad: t("c.title.activity"),
  ajustes: t("c.title.settings"),
}));
const descriptions = computed<Record<View, string>>(() => ({
  accesos: t("c.desc.access"),
  dispositivos: t("c.desc.devices"),
  actividad: t("c.desc.activity"),
  ajustes: t("c.desc.settings"),
}));
const eyebrows = computed<Record<View, string>>(() => ({
  accesos: t("c.eyebrow.access"),
  dispositivos: t("c.nav.devices").toUpperCase(),
  actividad: t("c.nav.activity").toUpperCase(),
  ajustes: t("c.nav.settings").toUpperCase(),
}));

const activeCount = computed(() =>
  status.value ? status.value.counts.activeGuests : guests.value.filter(guestActive).length,
);
const expiringToday = computed(() => {
  const day = today();
  return guests.value.filter((g) => guestActive(g) && g.expiresAt?.startsWith(day)).length;
});

function parseDbDate(value: string): Date | null {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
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

const deviceCountLabel = computed(() =>
  devices.value.length === 1 ? t("c.lock.one") : t("c.lock.many", { n: devices.value.length }),
);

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
  const days = schedule.value.days.includes(index)
    ? schedule.value.days.filter((d) => d !== index)
    : [...schedule.value.days, index].sort();
  schedule.value = { ...schedule.value, days };
}

function eventIcon(success: number | boolean): string {
  return success ? "unlock" : "lock";
}

function eventIconName(icon: string): string {
  if (icon === "unlock") return "door-open";
  if (icon === "lock") return "lock-keyhole";
  return "key-round";
}

function formatEventDate(value: string): string {
  const d = parseDbDate(value);
  if (!d) return value;
  return d.toLocaleString(lang.value === "es" ? "es-ES" : "en-US", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const weekdaysEs = ["L", "M", "X", "J", "V", "S", "D"];
const weekdaysEn = ["M", "T", "W", "T", "F", "S", "S"];
const weekdayLabels = computed(() => (lang.value === "es" ? weekdaysEs : weekdaysEn));

const relationOptions = [
  { value: "Visita", labelKey: "c.rel.visit" },
  { value: "Amigo", labelKey: "c.rel.friend" },
  { value: "Familia", labelKey: "c.rel.family" },
  { value: "Servicio", labelKey: "c.rel.service" },
];
const expiryOptions: Array<{ value: ExpiryPreset; labelKey: string }> = [
  { value: "24h", labelKey: "c.exp.24h" },
  { value: "today22", labelKey: "c.exp.today" },
  { value: "7d", labelKey: "c.exp.7d" },
  { value: "permanent", labelKey: "c.exp.perm" },
  { value: "custom", labelKey: "c.exp.custom" },
];
const filterOptions: Array<{ value: Filter; labelKey: string }> = [
  { value: "all", labelKey: "c.filter.all" },
  { value: "active", labelKey: "c.filter.active" },
  { value: "revoked", labelKey: "c.filter.revoked" },
];</script>

<template>
  <main class="shell">
    <template v-if="authState === 'checking'">
      <section class="workspace">
        <div class="content">
          <div class="empty-state">{{ t("c.n.loading") }}</div>
        </div>
      </section>
    </template>
    <template v-else-if="authState === 'login'">
      <section class="workspace">
        <div class="content">
          <div class="view-panel login-panel">
            <div class="view-panel-intro">
              <span class="lock-icon"><Icon name="key-round" :size="18" /></span>
              <div>
                <h2>{{ t("c.auth.title") }}</h2>
                <p>{{ t("c.auth.sub") }}</p>
              </div>
            </div>
            <div class="login-body">
              <label class="login-field">{{ t("c.setup.haUrlLabel") }}
                <input
                  v-model="loginHaUrl"
                  type="url"
                  autocomplete="off"
                  spellcheck="false"
                  :placeholder="t('c.setup.haUrlPh')"
                />
              </label>
              <label class="login-field">{{ t("c.setup.haTokenLabel") }}
                <input
                  v-model="loginHaToken"
                  type="password"
                  autocomplete="off"
                  :placeholder="t('c.setup.haTokenPh')"
                  @keyup.enter="doLogin"
                />
              </label>
              <p v-if="loginUnrestricted" class="login-note">
                <Icon name="shield-check" :size="14" /> {{ t("c.auth.unrestricted") }}
              </p>
              <p v-if="notice" class="login-error" role="alert"><Icon name="x" :size="14" /> {{ notice }}</p>
              <div class="login-actions">
                <button
                  type="button"
                  class="primary-button"
                  :disabled="loginBusy || !loginHaUrl.trim() || !loginHaToken.trim()"
                  @click="doLogin"
                >
                  <Icon name="key-round" :size="15" />
                  {{ loginBusy ? t("c.auth.loggingIn") : t("c.auth.login") }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </template>
    <template v-else>
    <aside class="sidebar">
      <button class="brand" type="button" :aria-label="t('c.brand.home')" @click="setViewAndTop('accesos')">
        <img class="brand-logo" :src="logoUrl" alt="giltza" width="32" height="32" />
        <span>giltza<span class="brand-dot">.</span></span>
      </button>
      <div class="side-label">{{ t("c.space") }}</div>
      <nav class="nav-list" aria-label="Navegación principal">
        <button
          v-for="item in navItems"
          :key="item.id"
          type="button"
          :class="`nav-item${view === item.id ? ' active' : ''}`"
          :aria-current="view === item.id ? 'page' : undefined"
          @click="setViewAndTop(item.id)"
        >
          <Icon :name="item.icon" :size="17" />{{ t(item.labelKey) }}<span v-if="item.id === 'accesos'" class="nav-count">{{ activeCount }}</span>
        </button>
      </nav>
      <div class="side-bottom">
        <div class="connection">
          <span class="live-dot" />
          <div><strong>Home Assistant</strong><small>{{ haLine }}</small></div>
        </div>
        <div class="profile">
          <div class="avatar avatar-owner">MG</div>
          <span><strong>Mikel Granero</strong><small>{{ t("c.role.admin") }}</small></span>
        </div>
      </div>
    </aside>

    <section class="workspace">
      <header class="topbar">
        <div class="crumb">{{ t("c.home") }} <span>/</span> <strong>{{ titles[view] }}</strong></div>
        <div class="top-actions">
          <button class="text-button" type="button" :title="t('c.lang.switch')" @click="toggleLang">
            {{ lang === "es" ? "EN" : "ES" }}
          </button>
          <button class="icon-button" type="button" :aria-label="t('c.help')" @click="notice = t('c.n.help')">
            <Icon name="circle-help" :size="18" />
          </button>
        </div>
      </header>
      <div class="content">
        <div class="page-heading">
          <div>
            <div class="eyebrow">{{ t("c.eyebrow.home") }} <span>·</span> {{ eyebrows[view] }}</div>
            <h1>{{ titles[view] }}</h1>
            <p>{{ descriptions[view] }}</p>
          </div>
          <button v-if="view === 'accesos'" class="primary-button" type="button" @click="openCreate">
            <Icon name="plus" :size="17" /> {{ t("c.newAccess") }}
          </button>
        </div>

        <template v-if="view === 'accesos'">
          <section class="lock-panel" aria-label="Estado de cerraduras">
            <div class="lock-panel-title">
              <span class="lock-icon"><Icon name="lock-keyhole" :size="17" /></span>
              <span><strong>{{ t("c.lock.title") }}</strong><small>{{ deviceCountLabel }}</small></span>
              <span class="panel-spacer" />
              <span class="online-label"><span class="live-dot" /> {{ t("c.lock.ok") }}</span>
              <button class="text-button" type="button" @click="setViewAndTop('dispositivos')">
                {{ t("c.lock.view") }} <Icon name="arrow-up-right" :size="14" />
              </button>
            </div>
            <DeviceRow v-for="device in devices" :key="device.id" :device="device" @remove="removeDevice" @rename="renameDevice" />
          </section>
          <div class="metrics">
            <div class="metric">
              <span>{{ t("c.m.active") }}</span>
              <div>
                <strong>{{ activeCount }}</strong>
                <span class="metric-note"><Icon name="arrow-up-right" :size="13" /> {{ t("c.m.activeNote") }}</span>
              </div>
            </div>
            <div class="metric">
              <span>{{ t("c.m.expiring") }}</span>
              <div>
                <strong>{{ expiringToday }}</strong>
                <span class="metric-note neutral-note"><Icon name="clock-3" :size="13" /> {{ t("c.m.expiringNote") }}</span>
              </div>
            </div>
            <div class="metric">
              <span>{{ t("c.m.last") }}</span>
              <div>
                <strong class="last-access">{{ lastAccess ? lastAccess.label : t("c.m.lastNever") }}</strong>
                <span class="metric-note"><Icon name="arrow-down-right" :size="13" /> {{ lastAccess ? lastAccess.entity : t("c.m.lastNote") }}</span>
              </div>
            </div>
          </div>
          <section class="people-section" aria-label="Personas con acceso">
            <div class="section-heading">
              <div>
                <h2>{{ t("c.people.title") }}</h2>
                <p>{{ t("c.people.sub") }}</p>
              </div>
              <button class="subtle-button" type="button" @click="openCreate"><Icon name="plus" :size="16" /> {{ t("c.addPerson") }}</button>
            </div>
            <div v-if="showForm" class="create-panel">
              <div class="create-heading">
                <div>
                  <strong>{{ isEditing ? t("c.form.editTitle") : t("c.form.title") }}</strong>
                  <p>{{ isEditing ? t("c.form.editSub") : t("c.form.sub") }}</p>
                </div>
                <button class="close-button" type="button" :aria-label="t('c.form.close')" @click="cancelForm"><Icon name="x" :size="18" /></button>
              </div>
              <div class="form-grid">
                <label>{{ t("c.form.name") }}<input v-model="name" autofocus :placeholder="t('c.form.namePh')" /></label>
                <label>{{ t("c.form.relation") }}
                  <select v-model="relation">
                    <option v-for="opt in relationOptions" :key="opt.value" :value="opt.value">{{ t(opt.labelKey) }}</option>
                  </select>
                </label>
                <label>{{ t("c.form.expiry") }}
                  <select v-model="expires">
                    <option v-for="opt in expiryOptions" :key="opt.value" :value="opt.value">{{ t(opt.labelKey) }}</option>
                  </select>
                </label>
                <fieldset class="device-permission-field">
                  <legend>{{ t("c.form.devices") }}</legend>
                  <div class="device-choice-list">
                    <label v-for="device in devices" :key="device.id" class="device-choice">
                      <input
                        type="checkbox"
                        :checked="selectedDevices.includes(device.id)"
                        @change="
                          (e) => {
                            const checked = (e.target as HTMLInputElement).checked;
                            selectedDevices = checked
                              ? [...selectedDevices, device.id]
                              : selectedDevices.filter((id) => id !== device.id);
                          }
                        "
                      />
                      <span
                        ><strong>{{ device.name }}</strong
                        ><small :title="device.entity_id">{{ device.domain }}</small></span
                      >
                    </label>
                  </div>
                  <small class="field-hint">{{ t("c.form.devicesHint") }}</small>
                </fieldset>
              </div>
              <div v-if="expires === 'custom'" class="schedule-panel">
                <div class="schedule-heading"><strong>{{ t("c.sch.title") }}</strong><span>{{ t("c.sch.sub") }}</span></div>
                <label class="schedule-mode">{{ t("c.sch.repeat") }}
                  <select :value="schedule.mode" @change="schedule = { ...schedule, mode: ($event.target as HTMLSelectElement).value as ScheduleMode }">
                    <option value="once">{{ t("c.sch.once") }}</option>
                    <option value="daily">{{ t("c.sch.daily") }}</option>
                    <option value="weekdays">{{ t("c.sch.weekdays") }}</option>
                    <option value="custom">{{ t("c.sch.custom") }}</option>
                  </select>
                </label>
                <div v-if="schedule.mode === 'once'" class="schedule-fields">
                  <label>{{ t("c.sch.from") }}<input v-model="schedule.startDate" type="date" /></label>
                  <label>{{ t("c.sch.at") }}<input v-model="schedule.startTime" type="time" /></label>
                  <label>{{ t("c.sch.until") }}<input v-model="schedule.endDate" type="date" /></label>
                  <label>{{ t("c.sch.at") }}<input v-model="schedule.endTime" type="time" /></label>
                </div>
                <template v-else>
                  <div class="schedule-fields schedule-recurring">
                    <label>{{ t("c.sch.validFrom") }}<input v-model="schedule.startDate" type="date" /></label>
                    <label>{{ t("c.sch.untilOpt") }}<input v-model="schedule.endDate" type="date" /></label>
                    <label>{{ t("c.sch.from") }}<input v-model="schedule.startTime" type="time" /></label>
                    <label>{{ t("c.sch.until") }}<input v-model="schedule.endTime" type="time" /></label>
                  </div>
                  <div v-if="schedule.mode === 'custom'" class="weekday-picker" role="group" aria-label="Días de la semana">
                    <button
                      v-for="(day, index) in weekdayLabels"
                      :key="day + index"
                      type="button"
                      :aria-pressed="schedule.days.includes(index)"
                      :class="schedule.days.includes(index) ? 'weekday selected' : 'weekday'"
                      @click="toggleDay(index)"
                    >
                      {{ day }}
                    </button>
                  </div>
                  <p class="schedule-hint">
                    {{
                      schedule.mode === "daily"
                        ? t("c.sch.hintDaily")
                        : schedule.mode === "weekdays"
                          ? t("c.sch.hintWeekdays")
                          : t("c.sch.hintCustom")
                    }}
                  </p>
                </template>
              </div>
              <div v-if="isEditing" class="schedule-panel">
                <div class="schedule-heading">
                  <strong>{{ t("c.form.bound") }}</strong>
                  <span v-if="bindInfo && bindInfo.count > 0">{{
                    t("c.form.boundSince", { date: bindInfo.firstBoundAt ?? "—" })
                  }}</span>
                  <span v-else>{{ t("c.form.notBound") }}</span>
                </div>
                <button
                  v-if="bindInfo && bindInfo.count > 0"
                  class="subtle-button"
                  type="button"
                  @click="unlinkDevice"
                >
                  <Icon name="link-2" :size="15" /> {{ t("c.form.unlink") }}
                </button>
              </div>
              <div class="create-footer">
                <span><Icon name="shield-check" :size="15" /> {{ t("c.form.revokeNote") }}</span>
                <button class="primary-button" type="button" :disabled="!name.trim()" @click="savePerson">
                  {{ isEditing ? t("c.form.update") : t("c.form.create") }} <Icon name="arrow-up-right" :size="15" />
                </button>
              </div>
            </div>
            <div class="table-toolbar">
              <div class="filter-tabs" role="group" aria-label="Filtrar personas">
                <button
                  v-for="item in filterOptions"
                  :key="item.value"
                  type="button"
                  :class="filter === item.value ? 'filter-tab selected' : 'filter-tab'"
                  @click="filter = item.value"
                >
                  {{ t(item.labelKey) }}<span v-if="item.value === 'all'">{{ guests.length }}</span>
                </button>
              </div>
              <label class="search-box"
                ><Icon name="search" :size="15" /><input v-model="query" :placeholder="t('c.search')" :aria-label="t('c.search')" /><kbd>⌘ K</kbd></label
              >
            </div>
            <div class="people-table">
              <div class="table-head"><span>{{ t("c.th.person") }}</span><span>{{ t("c.th.perms") }}</span><span>{{ t("c.th.expiry") }}</span><span>{{ t("c.th.status") }}</span><span aria-label="Acciones" /></div>
              <div v-for="person in visibleGuests" :key="person.slug" :class="`person-row${!guestActive(person) ? ' revoked-row' : ''}`">
                <div class="person-cell">
                  <div :class="`avatar avatar-${colorOf(person.slug)}`">{{ initialsOf(person.name) }}</div>
                  <div>
                    <strong>{{ person.name }}</strong
                    ><small>{{ person.relation }}</small>
                  </div>
                </div>
                <div class="permission-cell">
                  <span v-for="entity in person.entities" :key="entity.id" class="permission-chip"
                    ><Icon name="lock-keyhole" :size="12" />{{ entity.name }}</span
                  >
                </div>
                <div class="expiry-cell"><Icon name="clock-3" :size="14" /><span>{{ expiryLabel(person) }}</span></div>
                <div>
                  <span :class="guestActive(person) ? 'status-pill' : 'status-pill revoked'"><span /> {{ guestActive(person) ? t("c.status.active") : t("c.status.revoked") }}</span>
                </div>
                <div class="row-actions">
                  <button
                    class="more-action"
                    type="button"
                    :aria-label="t('c.person.edit', { name: person.name })"
                    :title="t('c.person.edit', { name: person.name })"
                    @click="openEdit(person)"
                  >
                    <Icon name="pencil" :size="16" />
                  </button>
                  <button
                    class="more-action"
                    type="button"
                    :aria-label="t('c.row.link')"
                    :title="t('c.row.link')"
                    @click="copyLink(person.slug)"
                  >
                    <Icon name="link-2" :size="16" />
                  </button>
                  <button
                    class="more-action"
                    type="button"
                    :aria-label="t('c.row.qr', { name: person.name })"
                    :title="t('c.row.qr', { name: person.name })"
                    @click="openQr(person.slug)"
                  >
                    <Icon name="qr-code" :size="16" />
                  </button>
                  <button
                    class="more-action"
                    type="button"
                    :aria-label="t('c.row.regenerate', { name: person.name })"
                    :title="t('c.row.regenerate', { name: person.name })"
                    @click="regenerateLink(person.slug)"
                  >
                    <Icon name="refresh-cw" :size="16" />
                  </button>
                  <button
                    class="more-action"
                    type="button"
                    :aria-label="Boolean(person.active) ? t('c.row.revoke', { name: person.name }) : t('c.row.restore', { name: person.name })"
                    :title="Boolean(person.active) ? t('c.row.revoke', { name: person.name }) : t('c.row.restore', { name: person.name })"
                    @click="togglePerson(person.slug)"
                  >
                    <Icon v-if="Boolean(person.active)" name="shield-off" :size="16" />
                    <Icon v-else name="check" :size="16" />
                  </button>
                  <button
                    class="more-action"
                    type="button"
                    :aria-label="t('c.person.delete', { name: person.name })"
                    :title="t('c.person.delete', { name: person.name })"
                    @click="deletePerson(person.slug)"
                  >
                    <Icon name="trash-2" :size="16" />
                  </button>
                </div>
              </div>
              <div v-if="loaded && visibleGuests.length === 0" class="empty-state">{{ guests.length === 0 && !query ? t("c.empty.none") : t("c.empty") }}</div>
              <div v-if="!loaded" class="empty-state">{{ t("c.n.loading") }}</div>
            </div>
            <div class="table-foot">
              <span>{{ t("c.foot.showing", { shown: visibleGuests.length, total: guests.length }) }}</span>
              <button class="text-button" type="button" @click="setViewAndTop('actividad')">{{ t("c.foot.log") }} <Icon name="arrow-up-right" :size="14" /></button>
            </div>
          </section>
        </template>

        <section v-if="view === 'dispositivos'" class="devices-view">
          <div class="view-panel">
            <div class="view-panel-intro">
              <span class="lock-icon"><Icon name="lock-keyhole" :size="18" /></span>
              <div>
                <h2>{{ t("c.dev.title") }}</h2>
                <p>{{ t("c.dev.sub", { n: devices.length }) }}</p>
              </div>
              <button class="primary-button discover-button" type="button" @click="startDiscovery"><Icon name="plus" :size="16" /> {{ t("c.dev.add") }}</button>
            </div>
            <DeviceRow v-for="device in devices" :key="device.id" :device="device" detailed @remove="removeDevice" @rename="renameDevice" />
            <div class="device-note">
              <Icon name="shield-check" :size="17" />
              <span><strong>{{ status?.haConnected ? t("c.ha.connected") + "." : t("c.ha.offline") + "." }}</strong> {{ status?.haConnected ? t("c.dev.noteOn") : t("c.dev.noteOff") }}</span>
            </div>
          </div>
          <section v-if="showDevicePicker" class="discovery-panel" aria-labelledby="discovery-title">
            <div class="discovery-heading">
              <span class="lock-icon"><Icon name="search" :size="17" /></span>
              <div>
                <h2 id="discovery-title">{{ t("c.disc.title") }}</h2>
                <p>{{ t("c.disc.sub") }}</p>
              </div>
              <button class="close-button" type="button" :aria-label="t('c.disc.close')" @click="showDevicePicker = false"><Icon name="x" :size="18" /></button>
            </div>
            <label class="device-search"
              ><Icon name="search" :size="16" /><input
                v-model="deviceSearch"
                autofocus
                type="search"
                :placeholder="t('c.disc.searchPh')"
                :aria-label="t('c.disc.search')"
            /></label>
            <div v-if="scanning" class="discovery-state" role="status">
              <span class="scan-indicator" /><strong>{{ t("c.disc.scanning") }}</strong><span>{{ t("c.disc.scanningSub") }}</span>
            </div>
            <div v-else-if="availableDevices.length > 0" class="discovery-results" aria-live="polite">
              <article v-for="device in availableDevices" :key="device.entity_id" class="discovery-device">
                <span class="device-glyph"><Icon :name="device.domain === 'lock' ? 'lock-keyhole' : 'door-open'" :size="18" /></span>
                <span class="discovery-device-info"
                  ><strong>{{ device.friendly_name }}</strong
                  ><small>{{ device.entity_id }} · {{ device.state }}</small></span
                >
                <button class="subtle-button" type="button" @click="addDevice(device)"><Icon name="plus" :size="15" /> {{ t("c.disc.add") }}</button>
              </article>
            </div>
            <div v-else class="discovery-empty">
              <strong>{{ deviceSearch ? t("c.disc.noneSearch") : t("c.disc.none") }}</strong>
              <span>{{ deviceSearch ? t("c.disc.noneSearchSub") : t("c.disc.noneSub") }}</span>
            </div>
            <div class="discovery-footer">
              <span>{{ t("c.disc.footer") }}</span>
              <button class="text-button" type="button" @click="startDiscovery"><Icon name="activity" :size="14" /> {{ t("c.disc.retry") }}</button>
            </div>
          </section>
        </section>

        <section v-if="view === 'actividad'" class="view-panel activity-panel">
          <div class="view-panel-intro">
            <span class="lock-icon"><Icon name="activity" :size="18" /></span>
            <div>
              <h2>{{ t("c.act.title") }}</h2>
              <p>{{ t("c.act.sub") }}</p>
            </div>
          </div>
          <div v-if="activity.length > 0" class="event-list">
            <article v-for="event in activity" :key="event.id" class="event-row">
              <span class="event-icon"><Icon :name="eventIconName(eventIcon(Boolean(event.success)))" :size="17" /></span>
              <span class="event-copy"
                ><strong>{{ event.label }}</strong
                ><small>{{ formatEventDate(event.createdAt) }}</small></span
              >
              <Icon name="arrow-up-right" :size="15" class="event-arrow" />
            </article>
          </div>
          <div v-else class="empty-state">{{ loaded ? t("c.act.empty") : t("c.n.loading") }}</div>
          <p class="schedule-hint">{{ t("c.act.demo") }}</p>
        </section>

        <section v-if="view === 'ajustes'" class="view-panel">
          <div class="view-panel-intro">
            <span class="lock-icon"><Icon name="settings" :size="18" /></span>
            <div>
              <h2>{{ t("c.set.title") }}</h2>
              <p>{{ t("c.set.sub") }}</p>
            </div>
          </div>
          <div class="login-body">
            <div v-if="settingsAddon" class="setting-static">
              <span class="lock-icon"><Icon name="link-2" :size="16" /></span>
              <div>
                <strong>{{ t("c.set.ha") }}</strong>
                <p>{{ t("c.set.auto") }}</p>
              </div>
            </div>
            <template v-else>
              <label class="login-field">{{ t("c.setup.haUrlLabel") }}
                <input
                  v-model="setHaUrl"
                  type="url"
                  autocomplete="off"
                  spellcheck="false"
                  :placeholder="t('c.setup.haUrlPh')"
                  @input="clearSettingsError('haUrl')"
                />
              </label>
              <p v-if="setErr.haUrl" class="login-error" role="alert">
                <Icon name="x" :size="14" /> {{ setErr.haUrl }}
              </p>
              <label class="login-field">{{ t("c.setup.haTokenLabel") }}
                <input
                  v-model="setHaToken"
                  type="password"
                  autocomplete="off"
                  :placeholder="storedHaToken ? '••••••••' : t('c.setup.haTokenPh')"
                  @input="clearSettingsError('haToken')"
                />
              </label>
              <p v-if="setErr.haToken" class="login-error" role="alert">
                <Icon name="x" :size="14" /> {{ setErr.haToken }}
              </p>
              <div class="settings-test">
                <button
                  type="button"
                  class="subtle-button"
                  :disabled="!setHaUrlOk || (setHaToken.trim() === '' && !storedHaToken) || setHaTesting"
                  @click="testSettingsHa"
                >
                  <Icon name="activity" :size="14" />
                  {{ setHaTesting ? t("c.setup.haTesting") : t("c.setup.haTest") }}
                </button>
                <span v-if="setHaVersion" class="login-ok">
                  <Icon name="check" :size="14" /> {{ t("c.setup.haOk", { version: setHaVersion }) }}
                </span>
              </div>
            </template>
            <label class="login-field">{{ t("c.setup.extLabel") }}
              <input
                v-model="setExtUrl"
                type="url"
                autocomplete="off"
                spellcheck="false"
                :placeholder="t('c.setup.extPh')"
                @input="clearSettingsError('externalUrl')"
              />
            </label>
            <p v-if="setErr.externalUrl" class="login-error" role="alert">
              <Icon name="x" :size="14" /> {{ setErr.externalUrl }}
            </p>
            <div v-if="setupStatus && !setupStatus.values.managedByAddon" class="setting-static">
              <span class="lock-icon"><Icon name="key-round" :size="16" /></span>
              <div>
                <strong>{{ t("c.set.session") }}</strong>
                <p>{{ t("c.set.sessionLogin") }}</p>
              </div>
            </div>
            <p class="login-note">
              <Icon name="link-2" :size="14" /> {{ t("c.set.note") }}
            </p>
            <div class="login-actions">
              <button
                type="button"
                class="primary-button"
                :disabled="!settingsDirty || setSaving"
                @click="saveSettings"
              >
                <Icon name="check" :size="15" />
                {{ setSaving ? t("c.setup.saving") : t("c.setup.save") }}
              </button>
            </div>
            <div v-if="setSaved" class="restart-block">
              <p class="login-note">
                <Icon name="refresh-cw" :size="14" /> {{ t("c.set.restartNote") }}
              </p>
              <div class="login-actions">
                <button
                  v-if="setRestart === 'idle' || setRestart === 'error'"
                  type="button"
                  class="subtle-button"
                  :disabled="setRestart === 'working'"
                  @click="restartFromSettings"
                >
                  <Icon name="refresh-cw" :size="15" />
                  {{ t("c.setup.restart") }}
                </button>
                <span v-if="setRestart === 'working'" class="login-note">{{ t("c.setup.restarting") }}</span>
                <span v-if="setRestart === 'requested'" class="login-ok">
                  <Icon name="check" :size="14" /> {{ t("c.setup.restarting") }}
                </span>
                <span v-if="setRestart === 'manual'" class="login-note">{{ t("c.setup.restartManual") }}</span>
                <span v-if="setRestart === 'error'" class="login-error" role="alert">
                  <Icon name="x" :size="14" /> {{ setRestartError }}
                </span>
              </div>
            </div>
          </div>
        </section>
        <footer class="disclaimer">
          <Icon name="shield-check" :size="16" />
          <span><strong>{{ t("c.disclaimer.strong") }}</strong> {{ t("c.disclaimer.text") }}<span v-if="status?.appVersion"> · v{{ status.appVersion }}</span></span>
          <button
            type="button"
            :aria-label="t('c.disclaimer.more')"
            @click="notice = t('c.n.help')"
          >
            <Icon name="external-link" :size="14" />
          </button>
        </footer>
      </div>
    </section>
    <div v-if="qrGuest" class="qr-overlay" @click.self="closeQr" @keydown.escape="closeQr">
      <div class="qr-dialog" role="dialog" aria-modal="true" :aria-label="t('c.qr.title')">
        <div class="qr-heading">
          <div>
            <strong>{{ t("c.qr.title") }}</strong>
            <p>{{ qrGuest.name }}</p>
          </div>
          <button class="close-button" type="button" :aria-label="t('c.qr.close')" @click="closeQr"><Icon name="x" :size="18" /></button>
        </div>
        <div class="qr-code" v-html="qrSvg"></div>
        <p class="qr-url">{{ qrUrl }}</p>
        <div class="qr-actions">
          <button class="subtle-button" type="button" @click="copyQrLink"><Icon name="link-2" :size="15" /> {{ t("c.qr.copy") }}</button>
          <button class="primary-button" type="button" @click="closeQr">{{ t("c.qr.close") }}</button>
        </div>
      </div>
    </div>
    <div v-if="notice" role="status" class="toast">
      <Icon name="check" :size="16" />{{ notice
      }}<button type="button" :aria-label="t('c.toast.close')" @click="notice = ''"><Icon name="x" :size="15" /></button>
    </div>
    <SetupWizard v-if="showWizard && setupStatus" :initial="setupStatus.values" :dismissible="false" @done="onSetupDone" />
    </template>
  </main>
</template>
