<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import Icon from "./Icon.vue";
import { useI18n } from "../lib/i18n";
import { presentDevice } from "../lib/device-presentation";

export interface Device {
  id: number;
  name: string;
  entity_id: string;
  domain: string;
  service: string;
  state: string;
  guestCount: number;
}

const props = withDefaults(defineProps<{ device: Device; detailed?: boolean }>(), { detailed: false });

const emit = defineEmits<{ (e: "remove", device: Device): void; (e: "rename", device: Device, name: string): void }>();

const { t } = useI18n();

/** G08: etiqueta/icono/punto por dominio+estado desde el mapper centralizado. */
const pres = computed(() => presentDevice(props.device));

const editing = ref(false);
const draft = ref("");
const nameInput = ref<HTMLInputElement | null>(null);

function startEdit(): void {
  draft.value = props.device.name;
  editing.value = true;
  void nextTick(() => {
    nameInput.value?.focus();
    nameInput.value?.select();
  });
}

function cancelEdit(): void {
  editing.value = false;
}

function saveEdit(): void {
  if (!editing.value) return;
  editing.value = false;
  const name = draft.value.trim();
  if (name && name !== props.device.name) {
    emit("rename", props.device, name);
  }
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
          @blur="saveEdit"
        />
        <small :title="device.entity_id">{{ pres.domainLabelKey ? t(pres.domainLabelKey) : device.domain }}</small>
      </div>
    </div>
    <span class="device-status"><span class="live-dot" :class="{ 'is-unknown': !pres.knownState }" /> {{ t(pres.labelKey) }}</span>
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
