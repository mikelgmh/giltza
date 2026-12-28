<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import Icon from "./Icon.vue";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { activateModalTrap, type ModalTrapHandle } from "../lib/focus-trap";
import { isValidTrustedProxies } from "@/shared/trusted-proxies";
import { isValidLocalPassword, isValidLocalUsername } from "@/shared/local-account";
import type { SetupValues } from "@/shared/setup";

const props = defineProps<{ initial: SetupValues; dismissible?: boolean }>();
const emit = defineEmits<{ done: []; "add-first-door": []; close: [] }>();

const { t } = useI18n();

// Local administrator account (standalone): step 1 of the wizard creates
// and PERSISTS it on the server; the HA step only runs afterwards, under
// the local session that step 1 issues. Once created (or when one already
// exists) the account step disappears from the flow.
const needsLocalAccount = computed(
  () => !props.initial.managedByAddon && props.initial.localAccountSet !== true,
);
const accountCreated = ref(false);
const creatingAccount = ref(false);

type Step = "account" | "ha" | "web";
const steps = computed<Step[]>(() => [
  ...(props.initial.managedByAddon
    ? []
    : needsLocalAccount.value && !accountCreated.value
      ? (["account"] as Step[])
      : []),
  ...(props.initial.managedByAddon ? [] : (["ha"] as Step[])),
  "web",
]);
const stepIdx = ref(0);
const step = computed(() => steps.value[stepIdx.value] ?? "web");

const stepIcons: Record<Step, string> = {
  account: "users",
  ha: "link-2",
  web: "external-link",
};

// Step 1: HA (standalone only)
const haUrl = ref(props.initial.haUrl);
const haToken = ref("");
const haVersion = ref("");
const haTesting = ref(false);
const localUsername = ref("");
const localPassword = ref("");
const localPasswordConfirm = ref("");
// One-time enrollment token (T1): only needed when creating the first
// account from a non-local address; loopback/ingress needs none. Sent as
// `setupToken` only when the operator actually typed one.
const setupToken = ref("");
const localCreated = ref(false);

// Step 2: public URL
const externalUrl = ref(props.initial.externalUrl);
// Step 2b: trusted proxies (same web step, optional)
const trustedProxies = ref(props.initial.trustedProxies);

const error = ref("");
const saving = ref(false);
const saved = ref(false);
/** Field-level errors, keyed by field. Set on Next/Save attempts, cleared on edit. */
const fieldErrors = ref<Record<string, string>>({});

function apiErrorText(e: unknown, fallback: string): string {
  const err = e as (Error & { code?: string }) | null;
  if (err?.code) {
    const key = `err.${err.code}`;
    const localized = t(key);
    if (localized !== key) return localized;
  }
  return err?.message || fallback;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // Proxy/ingress failures come back as HTML pages: never parse those as
    // JSON and never show them to the user — fall back to the HTTP status.
    const looksHtml = /^\s*</.test(text);
    let code: string | undefined;
    let detail = looksHtml ? "" : text;
    let field = "";
    if (!looksHtml) {
      try {
        const parsed = JSON.parse(text) as { code?: unknown; error?: unknown; field?: unknown };
        if (typeof parsed?.code === "string") code = parsed.code;
        if (typeof parsed?.error === "string") detail = parsed.error;
        if (typeof parsed?.field === "string") field = parsed.field;
      } catch {
        /* non-JSON error body: keep raw text. */
      }
    }
    const err = new Error(detail || `HTTP ${res.status}`) as Error & { code?: string; field?: string };
    if (code) err.code = code;
    if (field) err.field = field;
    throw err;
  }
  return (await res.json()) as T;
}

// ── Client-side validation (mirrors the server rules in src/shared/setup.ts) ──

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const haUrlOk = computed(() => isHttpUrl(haUrl.value));
const haTokenOk = computed(() => haToken.value.trim() !== "");
const localUserOk = computed(() => isValidLocalUsername(localUsername.value));
const localPasswordOk = computed(() => isValidLocalPassword(localPassword.value));
const localConfirmOk = computed(() => localPasswordConfirm.value === localPassword.value && localPassword.value !== "");
const localAccountOk = computed(
  () => !needsLocalAccount.value || (localUserOk.value && localPasswordOk.value && localConfirmOk.value),
);
const extOk = computed(() => externalUrl.value.trim() === "" || isHttpUrl(externalUrl.value));
const trustOk = computed(() => isValidTrustedProxies(trustedProxies.value));

/**
 * Proxy candidate observed by the server (untrusted peer that sent
 * forwarding headers). Shown as a one-click suggestion — never applied
 * without the operator pressing it and saving.
 */
const trustSuggestion = computed(() => {
  const s = (props.initial.suggestedProxy ?? "").trim();
  if (!s) return null;
  const listed = trustedProxies.value
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (listed.includes(s.toLowerCase())) return null;
  return s;
});

function applyTrustSuggestion(): void {
  const s = trustSuggestion.value;
  if (!s) return;
  const cur = trustedProxies.value.trim().replace(/,\s*$/, "");
  trustedProxies.value = cur ? `${cur}, ${s}` : s;
  clearFieldError("trustedProxies");
}

function stepValid(s: Step): boolean {
  if (s === "account") return accountCreated.value || localAccountOk.value;
  if (s === "ha") return haUrlOk.value && haTokenOk.value;
  return extOk.value && trustOk.value;
}

/** Validate the current step for a Next/Save attempt; fills `fieldErrors`. */
function validateStep(s: Step): boolean {
  const next: Record<string, string> = {};
  if (s === "account" && needsLocalAccount.value && !accountCreated.value) {
    if (!localUserOk.value) next.localUsername = t("c.setup.err.localUsername");
    if (!localPasswordOk.value) next.localPassword = t("c.setup.err.localPassword");
    if (!localConfirmOk.value) next.localPasswordConfirm = t("c.setup.err.localPasswordConfirm");
  }
  if (s === "ha") {
    if (!haUrlOk.value) next.haUrl = t("c.setup.err.haUrl");
    if (!haTokenOk.value) next.haToken = t("c.setup.err.haToken");
  }
  if (s === "web") {
    if (!extOk.value) next.externalUrl = t("c.setup.err.extUrl");
    if (!trustOk.value) next.trustedProxies = t("c.setup.err.trustedProxies");
  }
  fieldErrors.value = next;
  error.value = "";
  return Object.keys(next).length === 0;
}

function clearFieldError(field: string): void {
  if (fieldErrors.value[field]) {
    const { [field]: _drop, ...rest } = fieldErrors.value;
    fieldErrors.value = rest;
  }
}

async function testHa(): Promise<void> {
  error.value = "";
  haVersion.value = "";
  if (!validateStep("ha")) return;
  haTesting.value = true;
  try {
    const r = await api<{ haVersion?: string }>("/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ haUrl: haUrl.value.trim(), haToken: haToken.value, dryRun: true }),
    });
    if (r.haVersion) haVersion.value = r.haVersion;
  } catch (e) {
    error.value = apiErrorText(e, t("c.setup.saveError", { error: String(e) }));
  } finally {
    haTesting.value = false;
  }
}

async function next(): Promise<void> {
  if (!validateStep(step.value)) return;
  if (step.value === "account" && !accountCreated.value) {
    // Step 1 persists the local account on the server RIGHT NOW (and the
    // response sets the local session cookie), before HA is even shown.
    // If the operator abandons here, signing in with these credentials
    // later reopens the wizard at the HA step — never the dashboard.
    creatingAccount.value = true;
    error.value = "";
    try {
      const createBody: Record<string, string> = {
        username: localUsername.value.trim(),
        password: localPassword.value,
      };
      if (setupToken.value.trim()) createBody.setupToken = setupToken.value.trim();
      await api("/api/giltza/auth/create-local-account", {
        method: "POST",
        body: JSON.stringify(createBody),
      });
      accountCreated.value = true;
      localCreated.value = true;
    } catch (e) {
      const err = e as Error & { code?: string; field?: string };
      if (err.field) {
        fieldErrors.value = { ...fieldErrors.value, [err.field]: apiErrorText(e, t("c.setup.saveError", { error: String(e) })) };
      } else {
        error.value = apiErrorText(e, t("c.setup.saveError", { error: String(e) }));
      }
      return;
    } finally {
      creatingAccount.value = false;
    }
    // The account step drops out of the flow; land on the HA step.
    const haIdx = steps.value.indexOf("ha");
    if (haIdx >= 0) stepIdx.value = haIdx;
    return;
  }
  if (stepIdx.value < steps.value.length - 1) stepIdx.value += 1;
}

function back(): void {
  error.value = "";
  if (stepIdx.value > 0) stepIdx.value -= 1;
}

/**
 * Jump to an already-visited step (or stay on the current one) from the
 * stepper. Forward jumps are ignored and no validation runs: validation
 * only applies when moving forward via next()/save().
 */
function goStep(i: number): void {
  if (i < 0 || i >= steps.value.length || i > stepIdx.value) return;
  error.value = "";
  stepIdx.value = i;
}

const canSave = computed(
  () =>
    (props.initial.managedByAddon || (haUrlOk.value && haTokenOk.value)) &&
    (!needsLocalAccount.value || accountCreated.value) &&
    extOk.value &&
    trustOk.value &&
    !saving.value &&
    !saved.value,
);

async function save(): Promise<void> {
  for (const s of steps.value) {
    if (!validateStep(s)) {
      stepIdx.value = steps.value.indexOf(s);
      return;
    }
  }
  error.value = "";
  saving.value = true;
  try {
    const body: Record<string, unknown> = {};
    if (!props.initial.managedByAddon) {
      if (haUrl.value.trim()) body.haUrl = haUrl.value.trim();
      if (haToken.value) body.haToken = haToken.value;
    }
    if (externalUrl.value.trim() !== props.initial.externalUrl) body.externalUrl = externalUrl.value.trim();
    // Always persist the URL step (even empty/unchanged): an empty body
    // would 400 with "Nothing to update" and the wizard could never finish
    // without a URL. Saving empty == explicitly leaving it unset.
    if (body.externalUrl === undefined) body.externalUrl = externalUrl.value.trim();
    if (trustedProxies.value.trim() !== props.initial.trustedProxies) body.trustedProxies = trustedProxies.value.trim();
    const r = await api<{ haVersion?: string }>("/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    if (r.haVersion) haVersion.value = r.haVersion;
    saved.value = true;
  } catch (e) {
    const err = e as Error & { code?: string; field?: string };
    if (err.field) {
      fieldErrors.value = { ...fieldErrors.value, [err.field]: apiErrorText(e, t("c.setup.saveError", { error: String(e) })) };
      const idx = steps.value.findIndex((s) => stepFields(s).includes(err.field as string));
      if (idx >= 0) stepIdx.value = idx;
    } else {
      error.value = apiErrorText(e, t("c.setup.saveError", { error: String(e) }));
    }
  } finally {
    saving.value = false;
  }
}

/** Explicitly skip the public URL: stores empty and finishes the wizard. */
async function skip(): Promise<void> {
  externalUrl.value = "";
  clearFieldError("externalUrl");
  trustedProxies.value = "";
  clearFieldError("trustedProxies");
  await save();
}

/* Modal focus trap (T24): the overlay is declared role=dialog aria-modal,
 * so it gets the shared trap — initial focus inside, Tab cycling, Escape
 * closes only when the wizard is dismissible (a forced first setup has no
 * close affordance and Escape must not dismiss it either). Focus returns
 * to the invoking element on unmount via release(). */
const overlayRef = ref<HTMLElement | null>(null);
let trap: ModalTrapHandle | null = null;
onMounted(async () => {
  await nextTick();
  const el = overlayRef.value;
  if (el) {
    trap = activateModalTrap(el, {
      onEscape: () => {
        if (props.dismissible) emit("close");
      },
    });
  }
});
onBeforeUnmount(() => {
  trap?.release();
  trap = null;
});

/** Which input fields belong to each step (to jump to server-reported errors). */
function stepFields(s: Step): string[] {
  if (s === "account") return ["localUsername", "localPassword", "localPasswordConfirm"];
  if (s === "ha") return ["haUrl", "haToken"];
  return ["externalUrl", "trustedProxies"];
}
</script>

<template>
  <div ref="overlayRef" tabindex="-1" class="setup-overlay fixed inset-0 z-50 grid place-items-center overflow-auto bg-muted p-4" role="dialog" aria-modal="true" :aria-label="t('c.setup.title')">
    <div class="setup-card relative grid w-full max-w-lg gap-5 rounded-2xl border bg-card p-6 shadow-sm">
      <Button v-if="dismissible" variant="ghost" size="icon" type="button" class="close-button setup-close absolute top-4 right-4" :aria-label="t('c.setup.close')" @click="emit('close')">
        <Icon name="x" :size="18" />
      </Button>
      <template v-if="!saved">
        <div>
          <p class="eyebrow m-0 text-xs text-muted-foreground">GILTZA <span>·</span> {{ t("c.setup.stepOf", { n: stepIdx + 1, total: steps.length }) }}</p>
          <h2 class="m-0 mt-1 text-2xl font-semibold tracking-tight">{{ t("c.setup.title") }}</h2>
          <p class="setup-sub mt-1 mb-0 text-sm text-muted-foreground">{{ t("c.setup.sub") }}</p>
        </div>
        <p v-if="stepIdx === 0" class="setup-note m-0 flex items-start gap-2 rounded-lg bg-secondary p-3 text-xs text-secondary-foreground">
          <Icon name="shield-check" :size="14" /> {{ t("c.setup.singleInstanceWarning") }}
        </p>
        <ol class="setup-steps m-0 flex list-none flex-wrap gap-2 p-0" aria-hidden="false">
          <li
            v-for="(s, i) in steps"
            :key="s"
            class="flex items-center gap-1.5 text-xs font-medium"
            :class="i === stepIdx ? 'current text-foreground' : i < stepIdx ? 'done text-muted-foreground' : 'text-muted-foreground'"
            :aria-current="i === stepIdx ? 'step' : undefined"
          >
            <span class="setup-step-num grid size-6 place-items-center rounded-full border text-[11px]" :class="i === stepIdx ? 'border-primary bg-primary text-primary-foreground' : i < stepIdx ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-muted text-muted-foreground'">
              <Icon v-if="i < stepIdx" name="check" :size="13" :stroke-width="2.5" />
              <template v-else>{{ i + 1 }}</template>
            </span>
            <Icon :name="stepIcons[s]" :size="14" />
            <span>{{ t(`c.setup.step.${s}`) }}</span>
          </li>
        </ol>
        <div class="flex gap-2" aria-hidden="true"><span v-for="(s, i) in steps" :key="s" class="h-1.5 flex-1 rounded-full" :class="i <= stepIdx ? 'bg-primary' : 'bg-muted'" /></div>

        <section v-if="step === 'account'" class="setup-pane grid gap-4">
          <div class="setup-pane-head flex items-center gap-3">
            <span class="lock-icon grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><Icon name="users" :size="16" /></span>
            <div>
              <strong class="text-base font-semibold">{{ t("c.setup.localSection") }}</strong>
              <p class="m-0 text-xs text-muted-foreground">{{ t("c.setup.localNote") }}</p>
            </div>
          </div>
          <p class="setup-note m-0 flex items-start gap-2 rounded-lg bg-secondary p-3 text-xs text-secondary-foreground">
            <Icon name="shield-check" :size="14" /> {{ t("c.setup.publishWarning") }}
          </p>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.username") }}
            <Input
              id="setup-local-username"
              v-model="localUsername"
              :aria-invalid="fieldErrors.localUsername ? 'true' : undefined"
              :aria-describedby="fieldErrors.localUsername ? 'setup-local-username-error' : undefined"
              type="text"
              autocomplete="username"
              spellcheck="false"
              @input="clearFieldError('localUsername')"
            />
          </label>
          <p v-if="fieldErrors.localUsername" id="setup-local-username-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.localUsername }}
          </p>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.password") }}
            <Input
              id="setup-local-password"
              v-model="localPassword"
              :aria-invalid="fieldErrors.localPassword ? 'true' : undefined"
              :aria-describedby="fieldErrors.localPassword ? 'setup-local-password-error' : undefined"
              type="password"
              autocomplete="new-password"
              @input="clearFieldError('localPassword')"
            />
          </label>
          <p v-if="fieldErrors.localPassword" id="setup-local-password-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.localPassword }}
          </p>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.auth.confirmPassword") }}
            <Input
              id="setup-local-password-confirm"
              v-model="localPasswordConfirm"
              :aria-invalid="fieldErrors.localPasswordConfirm ? 'true' : undefined"
              :aria-describedby="fieldErrors.localPasswordConfirm ? 'setup-local-password-confirm-error' : undefined"
              type="password"
              autocomplete="new-password"
              @input="clearFieldError('localPasswordConfirm')"
              @keyup.enter="next"
            />
          </label>
          <p v-if="fieldErrors.localPasswordConfirm" id="setup-local-password-confirm-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.localPasswordConfirm }}
          </p>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.setupToken") }}
            <Input
              id="setup-token"
              aria-describedby="setup-token-hint"
              v-model="setupToken"
              type="password"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <p id="setup-token-hint" class="setup-hint m-0 text-xs text-muted-foreground">{{ t("c.setup.setupTokenHint") }}</p>
        </section>

        <section v-if="step === 'ha'" class="setup-pane grid gap-4">
          <div class="setup-pane-head flex items-center gap-3">
            <span class="lock-icon grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><Icon name="link-2" :size="16" /></span>
            <div>
              <strong class="text-base font-semibold">{{ t("c.setup.step.ha") }}</strong>
              <p class="m-0 text-xs text-muted-foreground">{{ t("c.setup.haNote") }}</p>
            </div>
          </div>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.haUrlLabel") }}
            <Input
              id="setup-ha-url"
              v-model="haUrl"
              :aria-describedby="fieldErrors.haUrl ? 'setup-ha-url-error' : undefined"
              type="url"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('c.setup.haUrlPh')"
              :aria-invalid="fieldErrors.haUrl || (haUrl.trim() !== '' && !haUrlOk) ? 'true' : undefined"
              @input="clearFieldError('haUrl')"
            />
          </label>
          <p v-if="fieldErrors.haUrl" id="setup-ha-url-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.haUrl }}
          </p>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.haTokenLabel") }}
            <Input
              id="setup-ha-token"
              v-model="haToken"
              :aria-invalid="fieldErrors.haToken ? 'true' : undefined"
              :aria-describedby="fieldErrors.haToken ? 'setup-ha-token-error' : undefined"
              type="password"
              autocomplete="off"
              :placeholder="t('c.setup.haTokenPh')"
              @input="clearFieldError('haToken')"
            />
          </label>
          <p v-if="fieldErrors.haToken" id="setup-ha-token-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.haToken }}
          </p>
          <div class="setup-row flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              type="button"
              class="subtle-button"
              :disabled="!haUrlOk || !haTokenOk || haTesting"
              @click="testHa"
            >
              <Icon name="activity" :size="14" />
              {{ haTesting ? t("c.setup.haTesting") : t("c.setup.haTest") }}
            </Button>
            <span v-if="haVersion" class="setup-ok inline-flex items-center gap-1.5 text-xs text-green-700">
              <Icon name="check" :size="14" /> {{ t("c.setup.haOk", { version: haVersion }) }}
            </span>
            <span v-else-if="haUrlOk && haTokenOk" class="setup-hint text-xs text-muted-foreground">{{ t("c.setup.untestedNote") }}</span>
          </div>
          <p class="setup-note m-0 flex items-start gap-2 rounded-lg bg-secondary p-3 text-xs text-secondary-foreground">
            <Icon name="key-round" :size="14" /> {{ t("c.setup.haLoginNote") }}
          </p>
        </section>

        <section v-if="step === 'web'" class="setup-pane grid gap-4">
          <div class="setup-pane-head flex items-center gap-3">
            <span class="lock-icon grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><Icon name="external-link" :size="16" /></span>
            <div>
              <strong class="text-base font-semibold">{{ t("c.setup.step.web") }}</strong>
              <p class="m-0 text-xs text-muted-foreground">{{ t("c.setup.extNote") }}</p>
            </div>
          </div>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.extLabel") }}
            <Input
              id="setup-external-url"
              v-model="externalUrl"
              :aria-describedby="fieldErrors.externalUrl ? 'setup-external-url-error' : undefined"
              type="url"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('c.setup.extPh')"
              :aria-invalid="fieldErrors.externalUrl || (externalUrl.trim() !== '' && !extOk) ? 'true' : undefined"
              @input="clearFieldError('externalUrl')"
            />
          </label>
          <p v-if="fieldErrors.externalUrl" id="setup-external-url-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.externalUrl }}
          </p>
          <label class="setup-field grid gap-1.5 text-sm font-medium">{{ t("c.setup.trustLabel") }}
            <Input
              id="setup-trusted-proxies"
              v-model="trustedProxies"
              :aria-describedby="fieldErrors.trustedProxies ? 'setup-trusted-proxies-error' : undefined"
              type="text"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('c.setup.trustPh')"
              :aria-invalid="fieldErrors.trustedProxies || (trustedProxies.trim() !== '' && !trustOk) ? 'true' : undefined"
              @input="clearFieldError('trustedProxies')"
            />
          </label>
          <p v-if="fieldErrors.trustedProxies" id="setup-trusted-proxies-error" class="setup-error m-0 flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.trustedProxies }}
          </p>
          <div v-if="trustSuggestion" class="setup-suggest flex flex-wrap items-center gap-2">
            <p class="setup-hint m-0 text-xs text-muted-foreground">{{ t("c.setup.trustSuggest", { ip: trustSuggestion }) }}</p>
            <Button variant="outline" size="sm" type="button" class="subtle-button" @click="applyTrustSuggestion">
              <Icon name="plus" :size="14" /> {{ t("c.setup.trustUse", { ip: trustSuggestion }) }}
            </Button>
          </div>
          <p class="setup-hint m-0 text-xs text-muted-foreground">{{ t("c.setup.extHow") }}</p>
        </section>

        <p v-if="error" class="setup-error m-0 flex items-center gap-1.5 text-sm text-destructive" role="alert"><Icon name="x" :size="14" /> {{ error }}</p>

        <div class="setup-actions flex items-center justify-between gap-2">
          <Button variant="ghost" type="button" class="subtle-button" :disabled="stepIdx === 0" @click="back">
            {{ t("c.setup.back") }}
          </Button>
          <Button
            v-if="stepIdx < steps.length - 1"
            type="button"
            class="primary-button"
            :disabled="!stepValid(step) || creatingAccount"
            @click="next"
          >
            {{ creatingAccount ? t("c.auth.creating") : t("c.setup.next") }} <Icon name="arrow-up-right" :size="15" />
          </Button>
          <span v-else class="setup-actions-right flex gap-2">
            <Button variant="outline" type="button" class="subtle-button" :disabled="saving || saved" @click="skip">
              {{ t("c.setup.skip") }}
            </Button>
            <Button type="button" class="primary-button" :disabled="!canSave" @click="save">
              <Icon name="check" :size="15" />
              {{ saving ? t("c.setup.saving") : t("c.setup.save") }}
            </Button>
          </span>
        </div>
      </template>

      <template v-else>
        <div class="grid justify-items-center gap-3 text-center">
          <div class="setup-pane-head flex items-center gap-3">
            <span class="lock-icon lock-icon-ok soft grid size-14 place-items-center rounded-full"><Icon name="shield-check" :size="22" /></span>
          </div>
          <div>
            <h2 class="m-0 text-2xl font-semibold tracking-tight">{{ t("c.setup.doneTitle") }}</h2>
            <p class="setup-sub mt-1 mb-0 text-sm text-muted-foreground">{{ t("c.setup.doneSub") }}</p>
          </div>
        </div>
        <p v-if="haVersion" class="setup-ok m-0 flex items-center justify-center gap-1.5 text-sm text-green-700"><Icon name="check" :size="14" /> {{ t("c.setup.haOk", { version: haVersion }) }}</p>
        <p v-if="localCreated" class="setup-ok m-0 flex items-center justify-center gap-1.5 text-sm text-green-700"><Icon name="check" :size="14" /> {{ t("c.setup.localCreated") }}</p>
        <div class="setup-actions flex flex-wrap items-center justify-center gap-2">
          <Button type="button" class="primary-button" @click="emit('add-first-door')">
            {{ t("c.setup.addFirstDoor") }}
          </Button>
          <Button variant="ghost" type="button" class="subtle-button" @click="emit('done')">
            {{ t("c.setup.continue") }}
          </Button>
        </div>
      </template>
    </div>
  </div>
</template>
