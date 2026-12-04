<script setup lang="ts">
import { computed, ref } from "vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { SetupValues } from "@/shared/setup";

const props = defineProps<{ initial: SetupValues; dismissible?: boolean }>();
const emit = defineEmits<{ done: []; close: [] }>();

const { t } = useI18n();

type Step = "bot" | "admin" | "ha" | "web";
const steps = computed<Step[]>(() => [
  "bot",
  "admin",
  ...(props.initial.managedByAddon ? [] : (["ha"] as Step[])),
  "web",
]);
const stepIdx = ref(0);
const step = computed(() => steps.value[stepIdx.value] ?? "admin");

// Step 1: Telegram (optional). The toggle lives inside the step, not as its own step.
const skipTelegram = ref(!props.initial.telegramEnabled && !props.initial.botTokenSet);
const botToken = ref("");
const botUsername = ref("");
const botTesting = ref(false);
// Step 2: admin
const adminId = ref(props.initial.adminId);
// Step 3: HA (standalone only)
const haUrl = ref(props.initial.haUrl);
const haToken = ref("");
const haVersion = ref("");
const haTesting = ref(false);
// Step 4: public URL
const externalUrl = ref(props.initial.externalUrl);

const error = ref("");
const saving = ref(false);
const saved = ref(false);
const restartState = ref<"idle" | "working" | "requested" | "manual" | "error">("idle");
const restartError = ref("");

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

async function testBot(): Promise<void> {
  error.value = "";
  botUsername.value = "";
  if (!botToken.value.trim()) return;
  botTesting.value = true;
  try {
    const r = await api<{ botUsername?: string }>("/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ botToken: botToken.value.trim(), dryRun: true }),
    });
    if (r.botUsername) botUsername.value = r.botUsername;
  } catch (e) {
    error.value = apiErrorText(e, t("c.setup.saveError", { error: String(e) }));
  } finally {
    botTesting.value = false;
  }
}

async function testHa(): Promise<void> {
  error.value = "";
  haVersion.value = "";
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

function next(): void {
  error.value = "";
  if (stepIdx.value < steps.value.length - 1) stepIdx.value += 1;
}

function back(): void {
  error.value = "";
  if (stepIdx.value > 0) stepIdx.value -= 1;
}

const canSave = computed(() => adminId.value.trim() !== "" && !saving.value && !saved.value);

async function save(): Promise<void> {
  error.value = "";
  saving.value = true;
  try {
    const body: Record<string, unknown> = {};
    if (skipTelegram.value) {
      body.telegramEnabled = false;
    } else if (botToken.value.trim()) {
      body.botToken = botToken.value.trim();
    }
    if (adminId.value.trim()) body.adminId = adminId.value.trim();
    if (!props.initial.managedByAddon) {
      if (haUrl.value.trim()) body.haUrl = haUrl.value.trim();
      if (haToken.value) body.haToken = haToken.value;
    }
    if (externalUrl.value.trim() !== props.initial.externalUrl) body.externalUrl = externalUrl.value.trim();
    const r = await api<{ botUsername?: string }>("/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    if (r.botUsername) botUsername.value = r.botUsername;
    saved.value = true;
  } catch (e) {
    error.value = apiErrorText(e, t("c.setup.saveError", { error: String(e) }));
  } finally {
    saving.value = false;
  }
}

async function restart(): Promise<void> {
  restartState.value = "working";
  restartError.value = "";
  try {
    await api("/api/giltza/setup/restart", { method: "POST" });
    restartState.value = "requested";
  } catch (e) {
    const err = e as Error & { code?: string };
    if (err?.code === "manual_restart") {
      restartState.value = "manual";
    } else {
      restartState.value = "error";
      restartError.value = apiErrorText(e, t("c.setup.saveError", { error: String(e) }));
    }
  }
}
</script>

<template>
  <div class="setup-overlay" role="dialog" aria-modal="true" :aria-label="t('c.setup.title')">
    <div class="setup-card">
      <button v-if="dismissible" type="button" class="close-button setup-close" :aria-label="t('c.setup.close')" @click="emit('close')">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <template v-if="!saved">
        <p class="setup-eyebrow">{{ t("c.setup.stepOf", { n: stepIdx + 1, total: steps.length }) }}</p>
        <h2>{{ t("c.setup.title") }}</h2>
        <p class="setup-sub">{{ t("c.setup.sub") }}</p>
        <ol class="setup-steps">
          <li
            v-for="(s, i) in steps"
            :key="s"
            :class="i === stepIdx ? 'current' : i < stepIdx ? 'done' : ''"
          >
            {{ t(`c.setup.step.${s}`) }}
          </li>
        </ol>

        <!-- Step 1: Telegram token (optional, skippable in place) -->
        <section v-if="step === 'bot'" class="setup-pane">
          <div class="setup-toggle-row">
            <strong>{{ t("c.setup.step.bot") }}</strong>
            <button
              type="button"
              class="setup-toggle"
              :aria-pressed="skipTelegram"
              @click="skipTelegram = !skipTelegram"
            >
              {{ skipTelegram ? t("c.setup.botUse") : t("c.setup.botSkip") }}
            </button>
          </div>
          <template v-if="!skipTelegram">
            <label>{{ t("c.setup.botLabel") }}
              <input
                v-model="botToken"
                type="text"
                autocomplete="off"
                spellcheck="false"
                :placeholder="t('c.setup.botPh')"
              />
            </label>
            <p class="setup-hint">
              <a href="https://t.me/botfather" target="_blank" rel="noreferrer">BotFather</a>
              · {{ t("c.setup.botHint") }}
            </p>
            <div class="setup-row">
              <button type="button" class="subtle-button" :disabled="!botToken.trim() || botTesting" @click="testBot">
                {{ botTesting ? t("c.setup.botTesting") : t("c.setup.botTest") }}
              </button>
              <span v-if="botUsername" class="setup-ok">{{ t("c.setup.botOk", { name: botUsername }) }}</span>
            </div>
          </template>
          <p v-else class="setup-note">{{ t("c.setup.botSkipNote") }}</p>
        </section>

        <!-- Step 2: admin ID -->
        <section v-if="step === 'admin'" class="setup-pane">
          <label>{{ t("c.setup.adminLabel") }}
            <input v-model="adminId" type="text" inputmode="numeric" autocomplete="off" :placeholder="t('c.setup.adminPh')" />
          </label>
          <p class="setup-hint">
            <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer">@userinfobot</a>
            · {{ t("c.setup.adminHelp") }}
          </p>
        </section>

        <!-- Step 3: Home Assistant (standalone only) -->
        <section v-if="step === 'ha'" class="setup-pane">
          <label>{{ t("c.setup.haUrlLabel") }}
            <input v-model="haUrl" type="url" autocomplete="off" spellcheck="false" :placeholder="t('c.setup.haUrlPh')" />
          </label>
          <label>{{ t("c.setup.haTokenLabel") }}
            <input v-model="haToken" type="password" autocomplete="off" :placeholder="t('c.setup.haTokenPh')" />
          </label>
          <div class="setup-row">
            <button type="button" class="subtle-button" :disabled="haTesting" @click="testHa">
              {{ haTesting ? t("c.setup.haTesting") : t("c.setup.haTest") }}
            </button>
            <span v-if="haVersion" class="setup-ok">{{ t("c.setup.haOk", { version: haVersion }) }}</span>
          </div>
        </section>

        <!-- Step 4: public URL -->
        <section v-if="step === 'web'" class="setup-pane">
          <label>{{ t("c.setup.extLabel") }}
            <input v-model="externalUrl" type="url" autocomplete="off" spellcheck="false" :placeholder="t('c.setup.extPh')" />
          </label>
          <p class="setup-hint">{{ t("c.setup.extNote") }}</p>
        </section>

        <p v-if="error" class="setup-error" role="alert">{{ error }}</p>

        <div class="setup-actions">
          <button type="button" class="subtle-button" :disabled="stepIdx === 0" @click="back">
            {{ t("c.setup.back") }}
          </button>
          <button
            v-if="stepIdx < steps.length - 1"
            type="button"
            class="primary-button"
            @click="next"
          >
            {{ t("c.setup.next") }}
          </button>
          <button v-else type="button" class="primary-button" :disabled="!canSave" @click="save">
            {{ saving ? t("c.setup.saving") : t("c.setup.save") }}
          </button>
        </div>
      </template>

      <!-- Post-save: restart -->
      <template v-else>
        <h2>{{ t("c.setup.doneTitle") }}</h2>
        <p class="setup-sub">{{ t("c.setup.doneSub") }}</p>
        <p v-if="botUsername" class="setup-ok">{{ t("c.setup.botOk", { name: botUsername }) }}</p>
        <p v-if="restartState === 'manual'" class="setup-note">{{ t("c.setup.restartManual") }}</p>
        <p v-if="restartState === 'error'" class="setup-error" role="alert">{{ restartError }}</p>
        <div class="setup-actions">
          <button
            v-if="restartState === 'idle' || restartState === 'error'"
            type="button"
            class="primary-button"
            :disabled="restartState === 'working'"
            @click="restart"
          >
            {{ t("c.setup.restart") }}
          </button>
          <span v-if="restartState === 'working'" class="setup-note">{{ t("c.setup.restarting") }}</span>
          <span v-if="restartState === 'requested'" class="setup-ok">{{ t("c.setup.restarting") }}</span>
          <button type="button" class="subtle-button" @click="emit('done')">
            {{ t("c.setup.continue") }}
          </button>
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
  background: rgb(15 18 25 / 0.72);
  backdrop-filter: blur(6px);
}
.setup-card {
  position: relative;
  width: min(34rem, 100%);
  max-height: min(90vh, 52rem);
  overflow: auto;
  background: var(--card, #fff);
  color: inherit;
  border-radius: 1rem;
  padding: 1.5rem;
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.35);
}
.setup-card .setup-close {
  position: absolute;
  top: 0.75rem;
  right: 0.75rem;
}
.setup-eyebrow {
  font-size: 0.75rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.65;
  margin: 0 0 0.25rem;
}
.setup-card h2 {
  margin: 0 0 0.25rem;
  font-size: 1.4rem;
}
.setup-sub {
  margin: 0 0 1rem;
  opacity: 0.75;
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
  font-size: 0.8rem;
  padding: 0.25rem 0.65rem;
  border-radius: 999px;
  border: 1px solid currentcolor;
  opacity: 0.5;
}
.setup-steps li.current {
  opacity: 1;
  font-weight: 700;
}
.setup-steps li.done {
  opacity: 0.85;
}
.setup-pane {
  display: grid;
  gap: 0.75rem;
  margin-bottom: 1rem;
}
.setup-pane label {
  display: grid;
  gap: 0.35rem;
  font-weight: 600;
}
.setup-pane input {
  font: inherit;
  font-weight: 400;
  padding: 0.55rem 0.7rem;
  border-radius: 0.55rem;
  border: 1px solid rgb(127 127 127 / 0.45);
  background: transparent;
  color: inherit;
  width: 100%;
  box-sizing: border-box;
}
.setup-hint {
  margin: 0;
  font-size: 0.85rem;
  opacity: 0.75;
}
.setup-note {
  margin: 0;
  font-size: 0.9rem;
  padding: 0.6rem 0.75rem;
  border-radius: 0.55rem;
  background: rgb(127 127 127 / 0.12);
}
.setup-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}
.setup-ok {
  font-size: 0.9rem;
  font-weight: 600;
  color: #1a7f37;
}
.setup-error {
  font-size: 0.9rem;
  font-weight: 600;
  color: #b42318;
}
.setup-actions {
  display: flex;
  justify-content: space-between;
  gap: 0.6rem;
  margin-top: 0.5rem;
}
.setup-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
}
.setup-toggle {
  font: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  padding: 0.4rem 0.8rem;
  border-radius: 999px;
  border: 1px solid currentcolor;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.setup-toggle[aria-pressed="true"] {
  background: rgb(127 127 127 / 0.18);
}
</style>
