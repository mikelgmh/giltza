<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import Icon from "./Icon.vue";
import DecisionSlider from "./DecisionSlider.vue";

/**
 * Public approval page (`/approval/<id>#token=…&intent=…`): the landing
 * target of the HA Companion notification URI buttons. The token lives
 * ONLY in the URL fragment (never the query string, so it is not sent
 * to servers/logs); it is read once here, stripped from the address
 * bar, and then presented as a Bearer header to the token-authenticated
 * approval-info/approve/deny endpoints. Opening this page executes
 * nothing — the decision slider POSTs only after a completed slide, so
 * link scanners, prefetch and accidental notification taps cannot open
 * a door. The fragment `intent` (from which notification button was
 * tapped) only pre-highlights the suggested slider side.
 *
 * Privacy: this public page shows only what approval-info already
 * exposed (guest, door, device label, requested time, countdown). The
 * IP/browser/GPS context stays on the private solicitudes screen.
 * The header is the guest page header, reused verbatim (real logo).
 */
const props = defineProps<{ id?: string | number }>();
const { t, lang } = useI18n();
const logoUrl = computed(() => apiUrl("/giltza.svg"));

interface ApprovalInfo {
  id: number;
  status: string;
  guestName: string | null;
  entityId: string;
  entityName: string | null;
  deviceLabel: string | null;
  requestedAt: string;
  expiresAt: string;
  expiresAtMs: number | null;
}

const requestId = ref<number | null>(null);
const token = ref("");
const device = ref<string | null>(null);
const intent = ref<"approve" | "deny" | null>(null);
const info = ref<ApprovalInfo | null>(null);
const state = ref<"loading" | "ready" | "invalid" | "expired" | "done" | "failed">("loading");
const doneVerb = ref<"approve" | "deny" | null>(null);
const deciding = ref(false);
const nowMs = ref(Date.now());
let timer: number | undefined;

const remainingMs = computed(() => {
  if (!info.value?.expiresAtMs) return null;
  return Math.max(0, info.value.expiresAtMs - nowMs.value);
});
const remainingLabel = computed(() => {
  if (remainingMs.value === null) return "—";
  const totalSec = Math.ceil(remainingMs.value / 1000);
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
});
/** Progress-bar fill of the 5-minute TTL. */
const progressPct = computed(() => {
  if (remainingMs.value === null) return 0;
  return Math.min(100, Math.max(0, (remainingMs.value / 300_000) * 100));
});
const requestedLabel = computed(() => {
  if (!info.value) return "—";
  const raw = info.value.requestedAt;
  const d = new Date(raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleString(lang.value === "es" ? "es-ES" : "en-GB");
});
const titleText = computed(() =>
  info.value?.guestName ? t("a.approval.wantsToEnter", { name: info.value.guestName }) : t("a.approval.title"),
);

function resolveFromUrl(): void {
  const fromProps = props.id !== undefined && props.id !== "" ? Number(props.id) : NaN;
  if (Number.isInteger(fromProps) && fromProps > 0) {
    requestId.value = fromProps;
  } else {
    const m = /\/approval\/(\d+)\/?$/.exec(window.location.pathname);
    requestId.value = m ? Number(m[1]) : null;
  }
  const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
  const params = new URLSearchParams(hash);
  token.value = params.get("token") ?? "";
  device.value = params.get("device") || null;
  const rawIntent = params.get("intent");
  intent.value = rawIntent === "approve" || rawIntent === "deny" ? rawIntent : null;
  // Strip credentials/intent from the address bar (history, screenshots).
  if (hash) {
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch {}
  }
}

async function loadInfo(): Promise<void> {
  resolveFromUrl();
  if (!requestId.value || !token.value) {
    state.value = "invalid";
    return;
  }
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${token.value}` };
    if (device.value) headers["x-approval-service"] = device.value;
    const res = await fetch(apiUrl(`/api/giltza/open-requests/${requestId.value}/approval-info`), {
      headers,
      cache: "no-store",
    });
    if (!res.ok) {
      state.value = "invalid";
      return;
    }
    info.value = (await res.json()) as ApprovalInfo;
    state.value = info.value.expiresAtMs !== null && info.value.expiresAtMs <= Date.now() ? "expired" : "ready";
  } catch {
    state.value = "invalid";
  }
}

async function decide(verb: "approve" | "deny"): Promise<void> {
  if (deciding.value || !requestId.value || !token.value) return;
  deciding.value = true;
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${token.value}`, "Content-Type": "application/json" };
    if (device.value) headers["x-approval-service"] = device.value;
    const res = await fetch(apiUrl(`/api/giltza/open-requests/${requestId.value}/${verb}`), {
      method: "POST",
      headers,
      body: "{}",
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as { status?: string; result?: { success?: boolean } } | null;
    if (!res.ok) {
      state.value = res.status === 403 || res.status === 404 ? "invalid" : "failed";
      return;
    }
    if (verb === "approve" && body?.result && body.result.success === false) {
      state.value = "failed";
      return;
    }
    doneVerb.value = verb;
    state.value = "done";
  } catch {
    state.value = "failed";
  } finally {
    deciding.value = false;
  }
}

onMounted(() => {
  void loadInfo();
  timer = window.setInterval(() => {
    nowMs.value = Date.now();
    if (state.value === "ready" && remainingMs.value === 0) state.value = "expired";
  }, 1000);
});
onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer);
});
</script>

<template>
  <main class="guest-page approval-page flex min-h-dvh flex-col text-foreground">
    <header class="guest-topbar rise flex h-[76px] w-full items-center justify-between gap-3 border-b px-[22px] text-lg font-semibold md:h-[88px] md:px-[8%]">
      <a class="brand flex items-center gap-2 text-[28px] font-extrabold tracking-[-1.8px] text-foreground no-underline" :href="apiUrl('/')" :aria-label="t('g.brand.home')"><img class="brand-logo brand-logo-light size-8" :src="logoUrl" alt="giltza" width="32" height="32" /><img class="brand-logo brand-logo-dark size-8" :src="apiUrl('/giltza-dark.svg')" alt="" aria-hidden="true" width="32" height="32" /><span>giltza<span class="text-primary">.</span></span></a>
      <a class="guest-login-link ml-auto grid size-11 shrink-0 place-items-center rounded-md text-foreground transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 [&_svg]:pointer-events-none" :href="apiUrl('/login')" :aria-label="t('g.login')" :title="t('g.login')"><Icon name="log-in" :size="20" /></a>
    </header>
    <section class="guest-content mx-auto grid w-full flex-1 content-center px-5 py-6">
      <div class="approval-card grid w-full gap-4 rounded-[24px] border bg-card p-[25px] shadow-none animate-in fade-in slide-in-from-bottom-6 duration-500">
        <div v-if="state === 'loading'">
          <p class="m-0 text-sm text-muted-foreground">{{ t("a.approval.loading") }}</p>
        </div>

        <div v-else-if="state === 'invalid' || state === 'expired'" class="grid justify-items-center gap-3 py-4 text-center" role="alert">
          <span class="grid size-16 place-items-center rounded-full bg-muted animate-in zoom-in"><Icon v-if="state === 'expired'" name="clock-3" :size="22" /><Icon v-else name="x" :size="22" /></span>
          <p class="m-0 text-sm">{{ state === "expired" ? t("a.approval.expired") : t("a.approval.invalid") }}</p>
        </div>

        <div v-else-if="state === 'done'" class="grid justify-items-center gap-3 py-4 text-center" role="status">
          <span class="grid size-16 place-items-center rounded-full animate-in zoom-in" :class="doneVerb === 'approve' ? 'bg-positive text-white' : 'bg-muted'"><Icon v-if="doneVerb === 'approve'" name="check" :size="22" /><Icon v-else name="x" :size="22" /></span>
          <p class="m-0 text-sm">{{ doneVerb === "deny" ? t("a.approval.denied") : t("a.approval.opened") }}</p>
        </div>

        <div v-else-if="state === 'failed'" role="alert">
          <p class="m-0 text-sm text-destructive">{{ t("a.approval.failed") }}</p>
        </div>

        <template v-else-if="info">
          <span class="guest-big-icon mx-auto"><Icon name="bell" :size="32" /></span>
          <div class="grid justify-items-center gap-2 text-center">
            <h1 class="m-0">{{ titleText }}</h1>
            <p class="m-0 text-muted-foreground">{{ info.entityName ?? info.entityId }}</p>
            <span class="badge warning flex items-center gap-1.5 px-3 py-1 text-[11px] tabular-nums" :class="remainingMs !== null && remainingMs < 60_000 ? 'animate-pulse text-destructive' : ''">
              <Icon name="clock-3" :size="16" /><span class="sr-only">{{ t("a.approval.expiresIn") }}</span><span aria-hidden="true">{{ remainingLabel }}</span>
            </span>
          </div>
          <div class="h-1 overflow-hidden rounded-full bg-muted" role="img" :aria-label="`${t('a.approval.expiresIn')} ${remainingLabel}`">
            <div class="h-full bg-primary transition-[width] duration-1000 ease-linear" :style="{ width: `${progressPct}%` }" />
          </div>
          <dl class="m-0 grid gap-2 text-sm">
            <div v-if="info.deviceLabel" class="flex justify-between gap-3">
              <dt class="text-muted-foreground">{{ t("a.approval.device") }}</dt>
              <dd class="m-0 font-medium">{{ info.deviceLabel }}</dd>
            </div>
            <div class="flex justify-between gap-3">
              <dt class="text-muted-foreground">{{ t("a.approval.requestedAt") }}</dt>
              <dd class="m-0 font-medium">{{ requestedLabel }}</dd>
            </div>
          </dl>
          <DecisionSlider :suggested="intent" :disabled="deciding" @decide="(kind) => decide(kind)" />
          <p class="m-0 text-center text-xs text-muted-foreground">{{ t("a.approval.confirmHint") }}</p>
        </template>
      </div>
    </section>
  </main>
</template>
