<script setup lang="ts">
import Icon from "./Icon.vue";
import { useI18n } from "../lib/i18n";

export interface Device {
  id: number;
  name: string;
  entity_id: string;
  domain: string;
  service: string;
  state: string;
  guestCount: number;
}

withDefaults(defineProps<{ device: Device; detailed?: boolean }>(), { detailed: false });

defineEmits<{ (e: "remove", device: Device): void }>();

const { t } = useI18n();
</script>

<template>
  <div :class="`device-row${detailed ? ' device-row-detailed' : ''}`">
    <div class="device-main">
      <span :class="`device-glyph${device.domain === 'lock' ? ' muted-glyph' : ''}`">
        <Icon :name="device.domain === 'lock' ? 'lock-keyhole' : 'door-open'" :size="device.domain === 'lock' ? 18 : 19" />
      </span>
      <div>
        <strong>{{ device.name }}</strong>
        <small>{{ device.entity_id }} · {{ device.domain }}</small>
      </div>
    </div>
    <span class="device-status"><span class="live-dot" /> {{ device.state }}</span>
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
