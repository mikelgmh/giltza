/** Y02: respeta `prefers-reduced-motion` en animaciones JS (el CSS se
 *  detiene con la media query homóloga en giltza.css). */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function smoothBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

/** Duración 0 (salto instantáneo) si el sistema pide reducir movimiento. */
export function motionDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}
