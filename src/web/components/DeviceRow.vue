<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { useI18n } from "../lib/i18n";
import { presentDevice } from "../lib/device-presentation";
import { prettyDevicePayload, validateDevicePayloadText } from "../lib/device-payload";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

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
  <tr :class="`device-row${detailed ? ' device-row-detailed' : ''} border-t max-[700px]:block max-[700px]:border-b max-[700px]:py-2`">
    <td class="px-4 py-3 max-[700px]:block">
      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.dev.colDevice") }}</span>
      <div class="flex items-center gap-3">
        <span :class="`grid size-10 shrink-0 place-items-center rounded-xl ${pres.tone === 'muted' ? 'bg-muted text-muted-foreground' : 'soft'}`">
          <Icon :name="pres.icon" :size="18" />
        </span>
        <div class="min-w-0 flex-1">
          <strong v-if="!editing" class="block truncate text-sm font-medium" :title="device.name">{{ device.name }}</strong>
          <Input
            v-else
            ref="nameInput"
            v-model="draft"
            class="device-name-input"
            :aria-label="t('c.dev.rename')"
            @keydown.enter="saveEdit"
            @keydown.escape="cancelEdit"
            @blur="onNameBlur"
          />
          <small class="block truncate text-xs text-muted-foreground" :title="device.entity_id">{{
            pres.domainLabelKey ? t(pres.domainLabelKey) : device.domain
          }}</small>
        </div>
      </div>
    </td>
    <td class="px-4 py-3 max-[700px]:block">
      <span class="cell-field-label cell-field-label-sr sr-only">{{ t("c.dev.colStatus") }}</span>
      <span class="device-status inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span class="live-dot" :class="{ 'is-unknown': !pres.knownState }" />{{ t(pres.labelKey) }}
      </span>
    </td>
    <td class="px-4 py-3 max-[700px]:block">
      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.dev.colPeople") }}</span>
      <span class="device-access flex items-center gap-2 text-xs text-muted-foreground">
        {{ device.guestCount === 0 ? t("c.dev.noPerms") : device.guestCount === 1 ? t("c.dev.people.one") : t("c.dev.people.many", { n: device.guestCount }) }}
        <span v-if="device.guestCount === 0" class="mini-avatars"><i>—</i></span>
      </span>
    </td>
    <td class="px-4 py-3 max-[700px]:block">
      <span class="cell-field-label mb-1 block text-[10px] font-medium tracking-wide text-muted-foreground uppercase min-[701px]:hidden">{{ t("c.dev.colConnection") }}</span>
      <span v-if="detailed" class="device-connection inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span class="live-dot" /> {{ t("c.dev.connected") }}</span>
    </td>
    <td class="px-4 py-3 max-[700px]:block">
      <div class="flex items-center justify-end gap-1">
        <Button
          v-if="!editing"
          variant="ghost"
          size="icon"
          class="more-action"
          type="button"
          :title="`${t('c.dev.rename')}: ${device.name}`"
          :aria-label="`${t('c.dev.rename')}: ${device.name}`"
          @click="startEdit"
        >
          <Icon name="pencil" :size="16" />
        </Button>
        <Button
          v-else
          variant="ghost"
          size="icon"
          class="more-action"
          type="button"
          :title="t('c.dev.saveName')"
          :aria-label="t('c.dev.saveName')"
          @click="saveEdit"
        >
          <Icon name="check" :size="16" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          class="more-action text-muted-foreground hover:text-destructive"
          type="button"
          :title="t('c.dev.remove')"
          :aria-label="`${t('c.dev.remove')}: ${device.name}`"
          @click="$emit('remove', device)"
        >
          <Icon name="trash-2" :size="16" />
        </Button>
      </div>
    </td>
  </tr>
  <tr v-if="editing" class="device-payload-row border-t bg-muted/40">
    <td colspan="5" class="px-4 py-3">
      <div class="device-payload-edit grid gap-1.5">
        <label class="text-sm font-medium"
          >{{ t("c.dev.payloadLabel") }}<Textarea
            v-model="payloadDraft"
            class="device-payload-input mt-1.5 font-mono"
            rows="3"
            spellcheck="false"
            :placeholder="t('c.dev.payloadPh')"
            :aria-invalid="payloadError ? 'true' : undefined"
            @input="payloadError = null"
            @blur="onPayloadBlur"
        /></label>
        <p v-if="payloadError" class="field-error m-0 text-xs text-destructive" role="alert">
          {{ t(`c.dev.payloadErr.${payloadError}`) }}
        </p>
        <small class="field-hint text-xs text-muted-foreground">{{ t("c.dev.payloadNote") }}</small>
      </div>
    </td>
  </tr>
</template>
