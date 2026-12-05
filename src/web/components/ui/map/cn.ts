// Minimal `cn` helper for the vendored mapcn-vue components
// (upstream imports `cn` from `@/lib/utils`, backed by clsx + tailwind-merge).
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
