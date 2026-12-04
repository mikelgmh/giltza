<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import activity from "lucide-static/icons/activity.svg?raw";
import arrowDownRight from "lucide-static/icons/arrow-down-right.svg?raw";
import arrowUpRight from "lucide-static/icons/arrow-up-right.svg?raw";
import check from "lucide-static/icons/check.svg?raw";
import chevronDown from "lucide-static/icons/chevron-down.svg?raw";
import circleHelp from "lucide-static/icons/circle-help.svg?raw";
import clock3 from "lucide-static/icons/clock-3.svg?raw";
import doorOpen from "lucide-static/icons/door-open.svg?raw";
import ellipsis from "lucide-static/icons/ellipsis.svg?raw";
import externalLink from "lucide-static/icons/external-link.svg?raw";
import keyRound from "lucide-static/icons/key-round.svg?raw";
import link2 from "lucide-static/icons/link-2.svg?raw";
import lockKeyhole from "lucide-static/icons/lock-keyhole.svg?raw";
import pencil from "lucide-static/icons/pencil.svg?raw";
import plus from "lucide-static/icons/plus.svg?raw";
import qrCode from "lucide-static/icons/qr-code.svg?raw";
import refreshCw from "lucide-static/icons/refresh-cw.svg?raw";
import search from "lucide-static/icons/search.svg?raw";
import send from "lucide-static/icons/send.svg?raw";
import settings from "lucide-static/icons/settings.svg?raw";
import shieldCheck from "lucide-static/icons/shield-check.svg?raw";
import shieldOff from "lucide-static/icons/shield-off.svg?raw";
import trash2 from "lucide-static/icons/trash-2.svg?raw";
import users from "lucide-static/icons/users.svg?raw";
import x from "lucide-static/icons/x.svg?raw";

const props = withDefaults(defineProps<{ name: string; size?: number; strokeWidth?: number }>(), {
  size: 24,
  strokeWidth: 2,
});

const sources: Record<string, string> = {
  activity,
  "arrow-down-right": arrowDownRight,
  "arrow-up-right": arrowUpRight,
  check,
  "chevron-down": chevronDown,
  "circle-help": circleHelp,
  "clock-3": clock3,
  "door-open": doorOpen,
  ellipsis,
  "external-link": externalLink,
  "key-round": keyRound,
  "link-2": link2,
  "lock-keyhole": lockKeyhole,
  pencil,
  plus,
  "qr-code": qrCode,
  "refresh-cw": refreshCw,
  search,
  send,
  settings,
  "shield-check": shieldCheck,
  "shield-off": shieldOff,
  "trash-2": trash2,
  users,
  x,
};

const svg = computed(() => {
  const raw = sources[props.name] ?? "";
  return raw
    .replace('width="24"', `width="${props.size}"`)
    .replace('height="24"', `height="${props.size}"`)
    .replace('stroke-width="2"', `stroke-width="${props.strokeWidth}"`);
});

// Render the bare <svg> (no wrapper) so the mock CSS child selectors
// (e.g. `.toast > svg`, `.home-switch > svg`) keep matching exactly.
const placeholder = ref<Element | null>(null);

function unwrap() {
  const node = placeholder.value;
  if (!node || !node.isConnected) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = svg.value.trim();
  const svgEl = tpl.content.firstElementChild;
  if (!svgEl) return;
  const extra = Array.from(node.classList).filter((c) => c !== "li");
  if (extra.length > 0) {
    svgEl.setAttribute("class", `${svgEl.getAttribute("class") ?? ""} ${extra.join(" ")}`.trim());
  }
  node.replaceWith(svgEl);
  placeholder.value = svgEl;
}

onMounted(unwrap);
</script>

<template>
  <span ref="placeholder" class="li" style="display: contents" v-html="svg"></span>
</template>
