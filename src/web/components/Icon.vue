<script setup lang="ts">
import { computed } from "vue";
import activity from "lucide-static/icons/activity.svg?raw";
import bot from "lucide-static/icons/bot.svg?raw";
import house from "lucide-static/icons/house.svg?raw";
import calendarDays from "lucide-static/icons/calendar-days.svg?raw";
import arrowDownRight from "lucide-static/icons/arrow-down-right.svg?raw";
import arrowUpRight from "lucide-static/icons/arrow-up-right.svg?raw";
import arrowLeft from "lucide-static/icons/arrow-left.svg?raw";
import check from "lucide-static/icons/check.svg?raw";
import chevronDown from "lucide-static/icons/chevron-down.svg?raw";
import chevronLeft from "lucide-static/icons/chevron-left.svg?raw";
import chevronsLeft from "lucide-static/icons/chevrons-left.svg?raw";
import chevronsRight from "lucide-static/icons/chevrons-right.svg?raw";
import panelLeft from "lucide-static/icons/panel-left.svg?raw";
import arrowRight from "lucide-static/icons/arrow-right.svg?raw";
import bell from "lucide-static/icons/bell.svg?raw";
import database from "lucide-static/icons/database.svg?raw";
import chevronRight from "lucide-static/icons/chevron-right.svg?raw";
import chevronsUpDown from "lucide-static/icons/chevrons-up-down.svg?raw";
import circleHelp from "lucide-static/icons/circle-help.svg?raw";
import clock3 from "lucide-static/icons/clock-3.svg?raw";
import copy from "lucide-static/icons/copy.svg?raw";
import doorClosed from "lucide-static/icons/door-closed.svg?raw";
import doorOpen from "lucide-static/icons/door-open.svg?raw";
import download from "lucide-static/icons/download.svg?raw";
import ellipsis from "lucide-static/icons/ellipsis.svg?raw";
import externalLink from "lucide-static/icons/external-link.svg?raw";
import eye from "lucide-static/icons/eye.svg?raw";
import eyeOff from "lucide-static/icons/eye-off.svg?raw";
import gauge from "lucide-static/icons/gauge.svg?raw";
import hourglass from "lucide-static/icons/hourglass.svg?raw";
import keyRound from "lucide-static/icons/key-round.svg?raw";
import link2 from "lucide-static/icons/link-2.svg?raw";
import lockKeyhole from "lucide-static/icons/lock-keyhole.svg?raw";
import lockOpen from "lucide-static/icons/lock-open.svg?raw";
import ban from "lucide-static/icons/ban.svg?raw";
import calendarClock from "lucide-static/icons/calendar-clock.svg?raw";
import loaderCircle from "lucide-static/icons/loader-circle.svg?raw";
import logIn from "lucide-static/icons/log-in.svg?raw";
import logOut from "lucide-static/icons/log-out.svg?raw";
import mapPin from "lucide-static/icons/map-pin.svg?raw";
import menu from "lucide-static/icons/menu.svg?raw";
import mousePointerClick from "lucide-static/icons/mouse-pointer-click.svg?raw";
import pencil from "lucide-static/icons/pencil.svg?raw";
import play from "lucide-static/icons/play.svg?raw";
import plus from "lucide-static/icons/plus.svg?raw";
import power from "lucide-static/icons/power.svg?raw";
import printer from "lucide-static/icons/printer.svg?raw";
import qrCode from "lucide-static/icons/qr-code.svg?raw";
import refreshCw from "lucide-static/icons/refresh-cw.svg?raw";
import search from "lucide-static/icons/search.svg?raw";
import scrollText from "lucide-static/icons/scroll-text.svg?raw";
import send from "lucide-static/icons/send.svg?raw";
import settings from "lucide-static/icons/settings.svg?raw";
import shieldCheck from "lucide-static/icons/shield-check.svg?raw";
import shieldOff from "lucide-static/icons/shield-off.svg?raw";
import smartphone from "lucide-static/icons/smartphone.svg?raw";
import sparkles from "lucide-static/icons/sparkles.svg?raw";
import toggleLeft from "lucide-static/icons/toggle-left.svg?raw";
import trash2 from "lucide-static/icons/trash-2.svg?raw";
import users from "lucide-static/icons/users.svg?raw";
import x from "lucide-static/icons/x.svg?raw";
import zap from "lucide-static/icons/zap.svg?raw";
import wifi from "lucide-static/icons/wifi.svg?raw";
import wifiOff from "lucide-static/icons/wifi-off.svg?raw";

const props = withDefaults(defineProps<{ name: string; size?: number; strokeWidth?: number }>(), {
  size: 24,
  strokeWidth: 2,
});

const sources: Record<string, string> = {
  activity,
  "arrow-down-right": arrowDownRight,
  "arrow-up-right": arrowUpRight,
  "arrow-left": arrowLeft,
  bot,
  check,
  "chevron-down": chevronDown,
  house,
  "calendar-days": calendarDays,
  "chevron-left": chevronLeft,
  "chevrons-left": chevronsLeft,
  "chevrons-right": chevronsRight,
  "panel-left": panelLeft,
  "arrow-right": arrowRight,
  bell,
  database,
  "chevron-right": chevronRight,
  "chevrons-up-down": chevronsUpDown,
  "circle-help": circleHelp,
  "clock-3": clock3,
  copy,
  "door-closed": doorClosed,
  "door-open": doorOpen,
  download,
  ellipsis,
  "external-link": externalLink,
  eye,
  "eye-off": eyeOff,
  gauge,
  hourglass,
  "key-round": keyRound,
  "link-2": link2,
  "lock-keyhole": lockKeyhole,
  "lock-open": lockOpen,
  ban,
  "calendar-clock": calendarClock,
  "loader-circle": loaderCircle,
  "log-in": logIn,
  "log-out": logOut,
  "map-pin": mapPin,
  "mouse-pointer-click": mousePointerClick,
  menu,
  pencil,
  play,
  plus,
  power,
  printer,
  "qr-code": qrCode,
  "refresh-cw": refreshCw,
  search,
  "scroll-text": scrollText,
  send,
  settings,
  "shield-check": shieldCheck,
  "shield-off": shieldOff,
  smartphone,
  sparkles,
  "toggle-left": toggleLeft,
  "trash-2": trash2,
  users,
  x,
  zap,
  wifi,
  "wifi-off": wifiOff,
};

// Inner markup of the lucide file (paths/shapes only). Rendered declaratively
// as a real <svg> root so Vue always owns the node: the previous version
// surgically replaced its placeholder with plain DOM APIs, leaving Vue with
// stale element references that crashed patching (insertBefore on null)
// whenever a subtree containing icons mounted, moved or unmounted.
const inner = computed(() => {
  const raw = sources[props.name] ?? "";
  const start = raw.indexOf(">");
  const end = raw.lastIndexOf("</svg>");
  if (start < 0 || end < 0 || end <= start) return "";
  return raw.slice(start + 1, end);
});
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    v-html="inner"
  ></svg>
</template>