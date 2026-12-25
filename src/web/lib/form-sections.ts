/**
 * A11-B: mapping from a guest-form field id to the collapsed advanced
 * section that contains it. When validateForm() reports an error in a
 * collapsed section, the form opens that section before moving focus to
 * the field (focusFirstInvalidField in AccessConsole.vue). Pure and
 * DOM-free so the mapping is unit-testable without mounting the SFC.
 *
 * Field ids follow the existing A04 conventions in the template:
 *   schedule inputs  guest-sch-*     (range + weekday picker)
 *   per-device limit guest-limit-<deviceId>
 *   multi password   guest-multi-*   (guest-multi-password[-confirm])
 *   geofencing       guest-geo-*     (lat/lng/radius)
 * Essential fields (guest-name-input, guest-devices, ...) and ids from
 * other surfaces (settings-*) map to null: they are never collapsed.
 */
export type AdvSectionId = "schedule" | "limits" | "multi" | "geo";

export function sectionForFieldId(id: string): AdvSectionId | null {
  if (id.startsWith("guest-sch-")) return "schedule";
  if (id.startsWith("guest-limit-")) return "limits";
  if (id.startsWith("guest-multi-")) return "multi";
  if (id.startsWith("guest-geo-")) return "geo";
  return null;
}
