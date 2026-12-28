import { computed, ref, watch, type Ref } from "vue";

/**
 * Local replacement for reka-ui's (removed in v2) `useVModel` helper:
 * a writable computed bound to a prop, with an uncontrolled fallback
 * value when the parent does not bind it.
 */
export function useModelValue<P extends Record<string, unknown>>(
  props: P,
  key: keyof P & string,
  emits: (e: string, ...args: any[]) => void,
  defaultValue?: unknown,
): Ref<any> {
  const local = ref<any>(props[key] !== undefined ? props[key] : defaultValue);
  watch(
    () => props[key],
    (v) => {
      if (v !== undefined) local.value = v;
    },
  );
  return computed<any>({
    get: () => (props[key] !== undefined ? props[key] : local.value),
    set: (v: any) => {
      local.value = v;
      emits(`update:${key}`, v);
    },
  }) as Ref<any>;
}
