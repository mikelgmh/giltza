<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";

/**
 * Public approval page (`/approval/<id>#token=…&intent=…`): the landing
 * target of the HA Companion notification URI buttons. The token lives
 * ONLY in the URL fragment (never the query string, so it is not sent
 * to servers/logs); it is read once here, stripped from the address
 * bar, and then presented as a Bearer header to the token-authenticated
 * approval-info/approve/deny endpoints. Opening this page executes
 * nothing — Approve/Deny are explicit POSTs from the buttons below, so
 * link scanners, prefetch and accidental notification taps cannot open
 * a door. The fragment `intent` (from which notification button was
 * tapped) only pre-highlights the suggested button.
 */
const props = defineProps<{ id?: string | number }>();
const { t, lang } = useI18n();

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
const requestedLabel = computed(() => {
  if (!info.value) return "—";
  const raw = info.value.requestedAt;
  const d = new Date(raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleString(lang.value === "es" ? "es-ES" : "en-GB");
});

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
  <main class="mx-auto grid w-full max-w-md gap-4 px-4 pt-10 pb-10">
    <h1 class="m-0 text-2xl font-semibold tracking-tight">
      Giltza <span class="text-primary">.</span>
    </h1>
    <p class="m-0 text-lg font-medium">{{ t("a.approval.title") }}</p>

    <div v-if="state === 'loading'" class="rounded-3xl border bg-card p-5 shadow-sm">
      <p class="m-0 text-sm text-muted-foreground">{{ t("a.approval.loading") }}</p>
    </div>

    <div v-else-if="state === 'invalid' || state === 'expired'" class="rounded-3xl border bg-card p-5 shadow-sm" role="alert">
      <p class="m-0 text-sm">{{ state === "expired" ? t("a.approval.expired") : t("a.approval.invalid") }}</p>
    </div>

    <div v-else-if="state === 'done'" class="rounded-3xl border bg-card p-5 shadow-sm" role="status">
      <p class="m-0 text-sm">{{ doneVerb === "deny" ? t("a.approval.denied") : t("a.approval.opened") }}</p>
    </div>

    <div v-else-if="state === 'failed'" class="rounded-3xl border bg-card p-5 shadow-sm" role="alert">
      <p class="m-0 text-sm text-destructive">{{ t("a.approval.failed") }}</p>
    </div>

    <div v-else-if="info" class="grid gap-4 rounded-3xl border bg-card p-5 shadow-sm">
      <dl class="m-0 grid gap-2 text-sm">
        <div class="flex justify-between gap-3">
          <dt class="text-muted-foreground">{{ t("a.approval.guest") }}</dt>
          <dd class="m-0 font-medium">{{ info.guestName ?? "—" }}</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="text-muted-foreground">{{ t("a.approval.door") }}</dt>
          <dd class="m-0 font-medium">{{ info.entityName ?? info.entityId }}</dd>
        </div>
        <div v-if="info.deviceLabel" class="flex justify-between gap-3">
          <dt class="text-muted-foreground">{{ t("a.approval.device") }}</dt>
          <dd class="m-0 font-medium">{{ info.deviceLabel }}</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="text-muted-foreground">{{ t("a.approval.requestedAt") }}</dt>
          <dd class="m-0 font-medium">{{ requestedLabel }}</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="text-muted-foreground">{{ t("a.approval.expiresIn") }}</dt>
          <dd class="m-0 font-medium tabular-nums">{{ remainingLabel }}</dd>
        </div>
      </dl>
      <p class="m-0 text-xs text-muted-foreground">{{ t("a.approval.confirmHint") }}</p>
      <div class="flex gap-3">
        <button
          type="button"
          class="flex-1 rounded-full bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
          :class="intent === 'approve' ? 'ring-2 ring-primary ring-offset-2' : ''"
          :disabled="deciding"
          @click="decide('approve')"
        >
          {{ t("a.approval.approve") }}
        </button>
        <button
          type="button"
          class="flex-1 rounded-full border px-4 py-2.5 text-sm font-medium disabled:opacity-50"
          :class="intent === 'deny' ? 'ring-2 ring-destructive ring-offset-2' : ''"
          :disabled="deciding"
          @click="decide('deny')"
        >
          {{ t("a.approval.deny") }}
        </button>
      </div>
    </div>
  </main>
</template>
