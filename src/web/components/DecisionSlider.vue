<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { useI18n } from "../lib/i18n";
import { motionDuration } from "../lib/reduced-motion";

/**
 * Approve/reject slider for open requests (owner prototype): two idle
 * halves — approve (slides right) and reject (slides left) — arm on tap,
 * then a drag (or the arrow/End keys, 25% per press) must pass the 90%
 * threshold before `decide` fires. Cancelling (Cancel button, Escape, or
 * 8 s idle) disarms without deciding; the non-armed side is inert while
 * armed. The parent owns the actual API call; `reset()` re-arms the idle
 * halves after a failed decision so the control never stays stuck done.
 */
type Kind = "approve" | "deny";

const props = withDefaults(defineProps<{ suggested?: Kind | null; disabled?: boolean }>(), {
  suggested: null,
  disabled: false,
});
const emit = defineEmits<{ decide: [Kind] }>();
const { t } = useI18n();

const armed = ref<Kind | "">("");
const p = ref(0);
const drag = ref(false);
const done = ref(false);
const track = ref<HTMLElement>();
const knobEls = ref<Partial<Record<Kind, HTMLElement | null>>>({});
let startX = 0;
let idle = 0;
let send = 0;

const color = computed(() => (armed.value === "deny" ? "var(--destructive)" : "var(--primary)"));

function focusKnob(kind: Kind): void {
  nextTick(() => {
    try {
      knobEls.value[kind]?.focus();
    } catch {
      /* element gone (state changed): nothing to focus. */
    }
  });
}

function cancel(): void {
  if (done.value) return;
  const was = armed.value as Kind | "";
  armed.value = "";
  p.value = 0;
  if (was) focusKnob(was);
}

function reset(): void {
  window.clearTimeout(send);
  armed.value = "";
  p.value = 0;
  drag.value = false;
  done.value = false;
}
defineExpose({ reset });

// Untouched for 8 s, the two idle buttons come back.
watch([armed, p, drag], () => {
  window.clearTimeout(idle);
  if (armed.value && !drag.value && !done.value) idle = window.setTimeout(cancel, 8000);
});
onUnmounted(() => {
  window.clearTimeout(idle);
  window.clearTimeout(send);
});

const travel = () => Math.max(0, (track.value?.clientWidth ?? 68) - 68);
const dir = () => (armed.value === "deny" ? -1 : 1);

function finish(v: number): void {
  drag.value = false;
  if (v < 0.9) {
    p.value = 0;
    return;
  }
  p.value = 1;
  done.value = true;
  try {
    navigator.vibrate?.(30);
  } catch {
    /* vibration unavailable: continue silently. */
  }
  const kind = armed.value as Kind;
  // The done pause itself respects prefers-reduced-motion (0 ms then).
  send = window.setTimeout(() => emit("decide", kind), motionDuration(900));
}

function arm(k: Kind): void {
  if (armed.value || done.value || props.disabled) return;
  armed.value = k;
  focusKnob(k);
}

function down(e: PointerEvent, k: Kind): void {
  if (armed.value !== k || done.value || props.disabled) return;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  startX = e.clientX - dir() * p.value * travel();
  drag.value = true;
}

function move(e: PointerEvent): void {
  if (!drag.value) return;
  const t = travel();
  if (t <= 0) return;
  p.value = Math.min(1, Math.max(0, (dir() * (e.clientX - startX)) / t));
}

function key(e: KeyboardEvent): void {
  if (!armed.value || done.value || props.disabled) return;
  if (e.key === "Escape") return cancel();
  const forward = armed.value === "deny" ? "ArrowLeft" : "ArrowRight";
  const v = e.key === "End" ? 1 : e.key === forward ? p.value + 0.25 : null;
  if (v === null) return;
  e.preventDefault();
  if (v >= 0.9) finish(v);
  else p.value = v;
}

function style(k: Kind) {
  if (!armed.value) return { left: k === "approve" ? "0px" : "calc(50% + 4px)", width: "calc(50% - 4px)", top: "4px" };
  const x = k === "approve" ? p.value : 1 - p.value;
  if (armed.value !== k) return { left: k === "approve" ? "0px" : "100%", width: "0px", top: "4px", opacity: 0 };
  return {
    left: `calc(6px + ${x} * (100% - 68px))`,
    width: "56px",
    top: "4px",
    background: done.value ? "white" : color.value,
    color: done.value ? color.value : "white",
  };
}

function setKnobRef(k: Kind, el: unknown): void {
  knobEls.value[k] = (el as HTMLElement | null) ?? null;
}
</script>

<template>
  <div>
    <div
      ref="track"
      class="relative h-16 overflow-hidden rounded-full transition-colors select-none"
      :class="drag ? 'duration-0' : 'duration-500'"
      :style="{ background: armed ? `color-mix(in oklab, ${color} ${Math.round(p * 100)}%, var(--muted))` : 'transparent' }"
    >
      <span
        v-if="armed"
        class="absolute inset-0 grid place-items-center text-sm font-medium animate-in fade-in"
        :class="[p > 0.5 ? 'text-white' : 'text-foreground', armed === 'deny' ? 'pr-12' : 'pl-12']"
        role="status"
      >
        {{ done ? (armed === "approve" ? t("decision.opening") : t("decision.rejected")) : armed === "approve" ? t("decision.slideApprove") : t("decision.slideDeny") }}
      </span>
      <button
        v-for="k in (['approve', 'deny'] as Kind[])"
        :key="k"
        type="button"
        class="absolute flex h-14 touch-none items-center justify-center gap-2 overflow-hidden rounded-full text-sm font-medium whitespace-nowrap shadow-sm outline-none focus-visible:ring-4 focus-visible:ring-ring/40"
        :class="[
          !drag && 'transition-all duration-500 ease-[cubic-bezier(.3,1.4,.5,1)]',
          k === 'approve' ? 'bg-primary text-primary-foreground' : 'border-transparent bg-peach text-destructive',
          armed === k && 'cursor-grab active:scale-105',
          !armed && suggested === k && (k === 'approve' ? 'ring-2 ring-primary ring-offset-2' : 'ring-2 ring-destructive ring-offset-2'),
        ]"
        :style="style(k)"
        :ref="(el) => setKnobRef(k, el)"
        :inert="!!armed && armed !== k"
        :disabled="disabled"
        :aria-label="armed === k ? (k === 'approve' ? t('decision.slideApprove') : t('decision.slideDeny')) : undefined"
        @click="!armed && arm(k)"
        @pointerdown="down($event, k)"
        @pointermove="move"
        @pointerup="drag && finish(p)"
        @pointercancel="drag && finish(0)"
        @keydown="key"
      >
        <template v-if="!armed">
          <Icon v-if="k === 'approve'" name="door-open" :size="16" /><Icon v-else name="x" :size="16" />{{ k === "approve" ? t("c.sec.approve") : t("c.sec.deny") }}
        </template>
        <Icon v-else-if="done" name="check" :size="16" class="animate-in zoom-in" /><Icon v-else-if="k === 'approve'" name="arrow-right" :size="16" /><Icon v-else name="arrow-left" :size="16" />
      </button>
    </div>
    <button
      v-if="armed && !done"
      type="button"
      class="mx-auto mt-1 block text-xs text-muted-foreground hover:underline animate-in fade-in slide-in-from-top-2"
      :disabled="disabled"
      @click="cancel"
    >
      {{ t("g.slideCancel") }}
    </button>
  </div>
</template>
