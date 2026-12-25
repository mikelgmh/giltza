<script setup lang="ts">
import { computed, ref } from "vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import Icon from "./Icon.vue";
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
      await api("/api/giltza/auth/create-local-account", {
        method: "POST",
        body: JSON.stringify({ username: localUsername.value.trim(), password: localPassword.value }),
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

/** Which input fields belong to each step (to jump to server-reported errors). */
function stepFields(s: Step): string[] {
  if (s === "account") return ["localUsername", "localPassword", "localPasswordConfirm"];
  if (s === "ha") return ["haUrl", "haToken"];
  return ["externalUrl", "trustedProxies"];
}
</script>

<template>
  <div class="setup-overlay" role="dialog" aria-modal="true" :aria-label="t('c.setup.title')">
    <div class="setup-card">
      <button v-if="dismissible" type="button" class="close-button setup-close" :aria-label="t('c.setup.close')" @click="emit('close')">
        <Icon name="x" :size="18" />
      </button>
      <template v-if="!saved">
        <p class="eyebrow">GILTZA <span>·</span> {{ t("c.setup.stepOf", { n: stepIdx + 1, total: steps.length }) }}</p>
        <h2>{{ t("c.setup.title") }}</h2>
        <p class="setup-sub">{{ t("c.setup.sub") }}</p>
        <ol class="setup-steps">
          <li
            v-for="(s, i) in steps"
            :key="s"
            :class="i === stepIdx ? 'current' : i < stepIdx ? 'done' : ''"
            :aria-current="i === stepIdx ? 'step' : undefined"
          >
            <span class="setup-step-num">
              <Icon v-if="i < stepIdx" name="check" :size="13" :stroke-width="2.5" />
              <template v-else>{{ i + 1 }}</template>
            </span>
            <Icon :name="stepIcons[s]" :size="14" />
            <span>{{ t(`c.setup.step.${s}`) }}</span>
          </li>
        </ol>

        <!-- Step 1: local administrator account (standalone, first run) -->
        <section v-if="step === 'account'" class="setup-pane">
          <div class="setup-pane-head">
            <span class="lock-icon"><Icon name="users" :size="16" /></span>
            <div>
              <strong>{{ t("c.setup.localSection") }}</strong>
              <p>{{ t("c.setup.localNote") }}</p>
            </div>
          </div>
          <p class="setup-note">
            <Icon name="shield-check" :size="14" /> {{ t("c.setup.publishWarning") }}
          </p>
          <label class="setup-field">{{ t("c.auth.username") }}
            <input
              v-model="localUsername"
              type="text"
              autocomplete="username"
              spellcheck="false"
              @input="clearFieldError('localUsername')"
            />
          </label>
          <p v-if="fieldErrors.localUsername" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.localUsername }}
          </p>
          <label class="setup-field">{{ t("c.auth.password") }}
            <input
              v-model="localPassword"
              type="password"
              autocomplete="new-password"
              @input="clearFieldError('localPassword')"
            />
          </label>
          <p v-if="fieldErrors.localPassword" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.localPassword }}
          </p>
          <label class="setup-field">{{ t("c.auth.confirmPassword") }}
            <input
              v-model="localPasswordConfirm"
              type="password"
              autocomplete="new-password"
              @input="clearFieldError('localPasswordConfirm')"
              @keyup.enter="next"
            />
          </label>
          <p v-if="fieldErrors.localPasswordConfirm" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.localPasswordConfirm }}
          </p>
        </section>

        <!-- Home Assistant (standalone only) -->
        <section v-if="step === 'ha'" class="setup-pane">
          <div class="setup-pane-head">
            <span class="lock-icon"><Icon name="link-2" :size="16" /></span>
            <div>
              <strong>{{ t("c.setup.step.ha") }}</strong>
              <p>{{ t("c.setup.haNote") }}</p>
            </div>
          </div>
          <label class="setup-field">{{ t("c.setup.haUrlLabel") }}
            <input
              v-model="haUrl"
              type="url"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('c.setup.haUrlPh')"
              :aria-invalid="haUrl.trim() !== '' && !haUrlOk ? 'true' : undefined"
              @input="clearFieldError('haUrl')"
            />
          </label>
          <p v-if="fieldErrors.haUrl" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.haUrl }}
          </p>
          <label class="setup-field">{{ t("c.setup.haTokenLabel") }}
            <input
              v-model="haToken"
              type="password"
              autocomplete="off"
              :placeholder="t('c.setup.haTokenPh')"
              @input="clearFieldError('haToken')"
            />
          </label>
          <p v-if="fieldErrors.haToken" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.haToken }}
          </p>
          <div class="setup-row">
            <button
              type="button"
              class="subtle-button"
              :disabled="!haUrlOk || !haTokenOk || haTesting"
              @click="testHa"
            >
              <Icon name="activity" :size="14" />
              {{ haTesting ? t("c.setup.haTesting") : t("c.setup.haTest") }}
            </button>
            <span v-if="haVersion" class="setup-ok">
              <Icon name="check" :size="14" /> {{ t("c.setup.haOk", { version: haVersion }) }}
            </span>
            <span v-else-if="haUrlOk && haTokenOk" class="setup-hint">{{ t("c.setup.untestedNote") }}</span>
          </div>
          <p class="setup-note">
            <Icon name="key-round" :size="14" /> {{ t("c.setup.haLoginNote") }}
          </p>
        </section>

        <!-- Public URL -->
        <section v-if="step === 'web'" class="setup-pane">
          <div class="setup-pane-head">
            <span class="lock-icon"><Icon name="external-link" :size="16" /></span>
            <div>
              <strong>{{ t("c.setup.step.web") }}</strong>
              <p>{{ t("c.setup.extNote") }}</p>
            </div>
          </div>
          <label class="setup-field">{{ t("c.setup.extLabel") }}
            <input
              v-model="externalUrl"
              type="url"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('c.setup.extPh')"
              :aria-invalid="externalUrl.trim() !== '' && !extOk ? 'true' : undefined"
              @input="clearFieldError('externalUrl')"
            />
          </label>
          <p v-if="fieldErrors.externalUrl" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.externalUrl }}
          </p>
          <label class="setup-field">{{ t("c.setup.trustLabel") }}
            <input
              v-model="trustedProxies"
              type="text"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('c.setup.trustPh')"
              :aria-invalid="trustedProxies.trim() !== '' && !trustOk ? 'true' : undefined"
              @input="clearFieldError('trustedProxies')"
            />
          </label>
          <p v-if="fieldErrors.trustedProxies" class="setup-error" role="alert">
            <Icon name="x" :size="14" /> {{ fieldErrors.trustedProxies }}
          </p>
          <div v-if="trustSuggestion" class="setup-suggest">
            <p class="setup-hint">{{ t("c.setup.trustSuggest", { ip: trustSuggestion }) }}</p>
            <button type="button" class="subtle-button" @click="applyTrustSuggestion">
              <Icon name="plus" :size="14" /> {{ t("c.setup.trustUse", { ip: trustSuggestion }) }}
            </button>
          </div>
          <p class="setup-hint">{{ t("c.setup.extHow") }}</p>
        </section>

        <p v-if="error" class="setup-error" role="alert"><Icon name="x" :size="14" /> {{ error }}</p>

        <div class="setup-actions">
          <button type="button" class="subtle-button" :disabled="stepIdx === 0" @click="back">
            {{ t("c.setup.back") }}
          </button>
          <button
            v-if="stepIdx < steps.length - 1"
            type="button"
            class="primary-button"
            :disabled="!stepValid(step) || creatingAccount"
            @click="next"
          >
            {{ creatingAccount ? t("c.auth.creating") : t("c.setup.next") }} <Icon name="arrow-up-right" :size="15" />
          </button>
          <span v-else class="setup-actions-right">
            <button type="button" class="subtle-button" :disabled="saving || saved" @click="skip">
              {{ t("c.setup.skip") }}
            </button>
            <button type="button" class="primary-button" :disabled="!canSave" @click="save">
              <Icon name="check" :size="15" />
              {{ saving ? t("c.setup.saving") : t("c.setup.save") }}
            </button>
          </span>
        </div>
      </template>

      <!-- Post-save -->
      <template v-else>
        <div class="setup-pane-head">
          <span class="lock-icon lock-icon-ok"><Icon name="shield-check" :size="16" /></span>
          <div>
            <h2>{{ t("c.setup.doneTitle") }}</h2>
            <p class="setup-sub">{{ t("c.setup.doneSub") }}</p>
          </div>
        </div>
        <p v-if="haVersion" class="setup-ok"><Icon name="check" :size="14" /> {{ t("c.setup.haOk", { version: haVersion }) }}</p>
        <p v-if="localCreated" class="setup-ok"><Icon name="check" :size="14" /> {{ t("c.setup.localCreated") }}</p>
        <div class="setup-actions">
          <span />
          <span class="setup-actions-right">
            <button type="button" class="primary-button" @click="emit('add-first-door')">
              {{ t("c.setup.addFirstDoor") }}
            </button>
            <button type="button" class="subtle-button" @click="emit('done')">
              {{ t("c.setup.continue") }}
            </button>
          </span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.setup-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgb(15 18 25 / 0.55);
  backdrop-filter: blur(6px);
}
.setup-card {
  position: relative;
  width: min(36rem, 100%);
  max-height: min(90vh, 52rem);
  overflow: auto;
  background: var(--card, #fff);
  color: var(--foreground, #131B2B);
  border: 1px solid var(--border, #D8E1E8);
  border-radius: 12px;
  padding: 1.5rem;
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.25);
}
.setup-card .setup-close {
  position: absolute;
  top: 0.75rem;
  right: 0.75rem;
}
.setup-card .eyebrow {
  color: #82908a;
  letter-spacing: 1.1px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  margin: 0 0 0.35rem;
}
.setup-card .eyebrow span {
  color: #b4bfba;
  padding: 0 5px;
}
.setup-card h2 {
  margin: 0 0 0.25rem;
  font-size: 22px;
  letter-spacing: -0.5px;
  line-height: 1.2;
  font-weight: 700;
}
.setup-sub {
  margin: 0 0 1rem;
  color: #7c8783;
  font-size: 13px;
}
.setup-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  list-style: none;
  margin: 0 0 1.25rem;
  padding: 0;
}
.setup-steps li {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 11px;
  font-weight: 600;
  color: #85908b;
  padding: 0.35rem 0.7rem 0.35rem 0.35rem;
  border-radius: 999px;
  border: 1px solid var(--border, #D8E1E8);
  background: #F3F7FA;
}
.setup-steps li svg {
  color: #7A8A99;
}
.setup-step-num {
  display: inline-grid;
  place-items: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 50%;
  background: #E8EDF1;
  color: #85908b;
  font-size: 11px;
  font-weight: 700;
}
.setup-steps li.current {
  color: #2F4A63;
  border-color: #2F4A63;
  background: #fff;
  font-weight: 700;
}
.setup-steps li.current svg {
  color: #2F4A63;
}
.setup-steps li.current .setup-step-num {
  background: #2F4A63;
  color: #fff;
}
.setup-steps li.done {
  color: #2F4A63;
  border-color: #C9D6E2;
  background: #EFF3F6;
}
.setup-steps li.done svg {
  color: #2F4A63;
}
.setup-steps li.done .setup-step-num {
  background: #5B91A3;
  color: #fff;
}
.setup-pane {
  display: grid;
  gap: 0.75rem;
  margin-bottom: 1.25rem;
  padding: 1rem;
  border: 1px solid var(--border, #D8E1E8);
  border-radius: 9px;
  background: #fff;
}
.setup-pane-head {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.setup-pane-head > div {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.setup-pane-head strong {
  font-size: 13px;
}
.setup-pane-head p {
  margin: 0.1rem 0 0;
  font-size: 11px;
  color: #7c8783;
}
.setup-pane-head .lock-icon {
  flex-shrink: 0;
}
.setup-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: #4A5A6E;
  font-weight: 600;
  font-size: 11px;
}
.setup-field input {
  height: 38px;
  padding: 0 10px;
  border: 1px solid #D8E1E8;
  border-radius: 6px;
  background: #fff;
  color: #34433d;
  font-size: 13px;
  font-weight: 400;
  width: 100%;
  box-sizing: border-box;
}
.setup-field input[aria-invalid="true"] {
  border-color: #b42318;
  background: #fffafa;
}
.setup-field input:disabled {
  background: #EFF3F6;
  color: #7A8A99;
}
.setup-hint {
  margin: 0;
  font-size: 11px;
  color: #7c8783;
}
.setup-suggest {
  display: grid;
  gap: 0.4rem;
  justify-items: start;
}
.setup-hint a {
  color: #2F4A63;
  font-weight: 600;
}
.setup-note {
  margin: 0;
  font-size: 12px;
  padding: 0.6rem 0.75rem;
  border-radius: 6px;
  background: #E8EDF1;
  color: #2F4A63;
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.setup-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}
.setup-ok {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 12px;
  font-weight: 600;
  color: #2F4A63;
}
.setup-error {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: #b42318;
  background: #fdf0ef;
  border: 1px solid #f3c7c2;
  border-radius: 6px;
  padding: 0.5rem 0.65rem;
}
.setup-actions {
  display: flex;
  justify-content: space-between;
  gap: 0.6rem;
  margin-top: 0.25rem;
}
.setup-actions-right {
  display: flex;
  gap: 0.6rem;
}
.setup-actions .primary-button:disabled,
.setup-row .subtle-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.lock-icon-ok {
  background: #E8EDF1;
  color: #2F4A63;
}
.panel-spacer {
  flex: 1;
}
</style>
