<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { useI18n } from "../lib/i18n";
import { presentDevice } from "../lib/device-presentation";
import { prettyDevicePayload, validateDevicePayloadText } from "../lib/device-payload";

export interface Device {
  id: number;
  name: string;
  entity_id: string;
  domain: string;
  service: string;
  /** B10: serialized JSON object string, or null when no payload is stored. */
  payload?: string | null;
  state: string;
  guestCount: number;
}

const props = withDefaults(defineProps<{ device: Device; detailed?: boolean }>(), { detailed: false });

// rename payload arg: undefined = untouched (PUT omits the field, server
// leaves it alone), null = clear it, string = set it (already validated).
const emit = defineEmits<{
  (e: "remove", device: Device): void;
  (e: "rename", device: Device, name: string, payload?: string | null): void;
}>();

const { t } = useI18n();

/** G08: etiqueta/icono/punto por dominio+estado desde el mapper centralizado. */
const pres = computed(() => presentDevice(props.device));

const editing = ref(false);
const draft = ref("");
const nameInput = ref<HTMLInputElement | null>(null);
const payloadDraft = ref("");
const payloadInitial = ref("");
const payloadError = ref<"not_json" | "not_object" | "too_large" | null>(null);
const pendingSave = ref(false);

// Close the edit only once the parent reloads devices after a successful
// PUT (new device object). On failure the parent does not reload, so the
// edit stays open with its error visible via the parent notice.
watch(
  () => props.device,
  () => {
    if (pendingSave.value) {
      pendingSave.value = false;
      editing.value = false;
    }
  },
);

function startEdit(): void {
  draft.value = props.device.name;
  payloadDraft.value = prettyDevicePayload(props.device.payload);
  payloadInitial.value = payloadDraft.value;
  payloadError.value = null;
  pendingSave.value = false;
  editing.value = true;
  void nextTick(() => {
    nameInput.value?.focus();
    nameInput.value?.select();
  });
}

function cancelEdit(): void {
  pendingSave.value = false;
  editing.value = false;
}

function saveEdit(): void {
  if (!editing.value || pendingSave.value) return;
  const name = draft.value.trim();
  const payloadTouched = payloadDraft.value !== payloadInitial.value;
  let payload: string | null | undefined;
  if (payloadTouched) {
    // Same criterion as the server, caught BEFORE any API call: on failure
    // stay in edit with the error next to the field and persist nothing.
    const check = validateDevicePayloadText(payloadDraft.value);
    if (!check.ok) {
      payloadError.value = check.reason;
      return;
    }
    payload = check.value;
  }
  payloadError.value = null;
  if (!name || (name === props.device.name && payload === undefined)) {
    editing.value = false;
    return;
  }
  pendingSave.value = true;
  emit("rename", props.device, name, payload);
}

/** Moving focus into the payload editor must not trigger the name blur-save. */
function onNameBlur(e: FocusEvent): void {
  const to = e.relatedTarget as HTMLElement | null;
  if (to && to.closest(".device-payload-edit")) return;
  saveEdit();
}

function onPayloadBlur(e: FocusEvent): void {
  const to = e.relatedTarget as HTMLElement | null;
  if (to && to.closest(".device-row")) return; // save via check button instead
  saveEdit();
}
</script>

<template>
  <div :class="`device-row${detailed ? ' device-row-detailed' : ''}`">
    <div class="device-main">
      <span :class="`device-glyph${pres.tone === 'muted' ? ' muted-glyph' : ''}`">
        <Icon :name="pres.icon" :size="18" />
      </span>
      <div>
        <strong v-if="!editing">{{ device.name }}</strong>
        <input
          v-else
          ref="nameInput"
          v-model="draft"
          class="device-name-input"
          :aria-label="t('c.dev.rename')"
          @keydown.enter="saveEdit"
          @keydown.escape="cancelEdit"
          @blur="onNameBlur"
        />
        <small :title="device.entity_id">{{ pres.domainLabelKey ? t(pres.domainLabelKey) : device.domain }}</small>
      </div>
    </div>
    <span class="device-status"><span class="live-dot" :class="{ 'is-unknown': !pres.knownState }" /> {{ t(pres.labelKey) }}</span>
    <div v-if="editing" class="device-payload-edit">
      <label
        >{{ t("c.dev.payloadLabel") }}<textarea
          v-model="payloadDraft"
          class="device-payload-input"
          rows="3"
          spellcheck="false"
          :placeholder="t('c.dev.payloadPh')"
          :aria-invalid="payloadError ? 'true' : undefined"
          @input="payloadError = null"
          @blur="onPayloadBlur"
      /></label>
      <p v-if="payloadError" class="field-error" role="alert">{{ t(`c.dev.payloadErr.${payloadError}`) }}</p>
      <small class="field-hint">{{ t("c.dev.payloadNote") }}</small>
    </div>
    <div class="device-access">
      <span>{{
        device.guestCount === 0
          ? t("c.dev.noPerms")
          : device.guestCount === 1
            ? t("c.dev.people.one")
            : t("c.dev.people.many", { n: device.guestCount })
      }}</span>
      <div v-if="device.guestCount === 0" class="mini-avatars"><i>—</i></div>
    </div>
    <span v-if="detailed" class="device-connection"><span class="live-dot" /> {{ t("c.dev.connected") }}</span>
    <button
      v-if="!editing"
      class="more-action"
      type="button"
      :title="`${t('c.dev.rename')}: ${device.name}`"
      :aria-label="`${t('c.dev.rename')}: ${device.name}`"
      @click="startEdit"
    >
      <Icon name="pencil" :size="16" />
    </button>
    <button
      v-else
      class="more-action"
      type="button"
      :title="t('c.dev.saveName')"
      :aria-label="t('c.dev.saveName')"
      @click="saveEdit"
    >
      <Icon name="check" :size="16" />
    </button>
    <button
      class="more-action"
      type="button"
      :title="t('c.dev.remove')"
      :aria-label="`${t('c.dev.remove')}: ${device.name}`"
      @click="$emit('remove', device)"
    >
      <Icon name="trash-2" :size="16" />
    </button>
  </div>
</template>
