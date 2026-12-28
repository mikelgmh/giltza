/**
 * Shared modal focus trap (A03): initial focus inside the dialog, Tab /
 * Shift+Tab cycling, Escape routed from `document` (independent of where
 * focus currently sits), and focus restoration to the invoking element on
 * close. Nested dialogs stack: only the topmost trap handles keys.
 *
 * Intended reuse (prepared, applied by the GuestView owner): the guest geo
 * alertdialog gets the same treatment — initial focus on its primary
 * "Entendido" action, Escape closes, focus returns to whichever control
 * opened it; its two "Entendido" buttons need distinct accessible names
 * (see the A03 report for the proposed labels).
 */

export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Index of the next focusable element, wrapping at both ends.
 * `currentIndex` is the index of the focused element (-1 when focus is
 * outside the list); `count` is the number of focusable elements.
 * Returns -1 when there is nothing to focus.
 */
export function nextTrapIndex(currentIndex: number, count: number, shiftKey: boolean): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) return shiftKey ? count - 1 : 0;
  return shiftKey ? (currentIndex - 1 + count) % count : (currentIndex + 1) % count;
}

/**
 * Índice siguiente cuando el elemento enfocado NO está en la lista de
 * focusables (p. ej. un destino tabindex=-1 como el fieldset de
 * dispositivos o el grupo de días, que recibe foco al validar).
 * `followingIndex` es el índice del primer focusable DESPUÉS del
 * elemento activo en orden DOM (-1 si no hay ninguno detrás).
 * Tab continúa hacia ese siguiente en orden DOM (no salta al primero);
 * Shift+Tab va al anterior (con wrap en los extremos).
 */
export function trapIndexAfterExternalFocus(followingIndex: number, count: number, shiftKey: boolean): number {
  if (count <= 0) return -1;
  if (!shiftKey) return followingIndex < 0 ? 0 : followingIndex;
  return followingIndex < 0 ? count - 1 : (followingIndex - 1 + count) % count;
}

/** Visible, enabled focusable descendants of `container`, in DOM order. */
export function collectFocusable(container: HTMLElement): HTMLElement[] {
  const found = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return found.filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
}

export type InitialFocusTarget = HTMLElement | string | (() => HTMLElement | null | undefined) | undefined;

export interface ModalTrapOptions {
  /** Called on Escape while this trap is topmost. Closing (and thus focus
   *  restoration) is the caller's job: typically it flips the state that
   *  renders the dialog, whose watcher then calls `release()`. */
  onEscape?: () => void;
  /** Element to focus on activation. Defaults to "[data-focus-initial]",
   *  then the first focusable element, then the container itself. */
  initialFocus?: InitialFocusTarget;
  /** Element refocused by `release()`. Defaults to whatever held focus when
   *  the trap was activated — capture earlier (before the invoker unmounts,
   *  e.g. a menu item) and pass it explicitly when needed. */
  returnTo?: HTMLElement | null;
}

export interface ModalTrapHandle {
  release: () => void;
}

interface TrapEntry {
  container: HTMLElement;
  onEscape?: () => void;
  returnTo: HTMLElement | null;
}

const stack: TrapEntry[] = [];
let listening = false;

function resolveInitial(el: InitialFocusTarget, container: HTMLElement): HTMLElement | null {
  if (typeof el === "function") return el() ?? null;
  if (typeof el === "string") return container.querySelector<HTMLElement>(el);
  return el ?? null;
}

function onDocumentKeydown(e: KeyboardEvent): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  if (e.key === "Escape") {
    // Un picker de <select> abierto consume el Escape (comportamiento
    // UA: cierra solo el menú). Sin esta guardia el trap cerraba el
    // diálogo (o abría su confirmación) en fase burbuja, antes de que
    // el navegador procesara el cierre del picker. No se llama a
    // preventDefault: el cierre del picker es la acción por defecto.
    const openSelect = Array.from(top.container.querySelectorAll("select")).find((el) => {
      try {
        return el.matches(":open");
      } catch {
        return false;
      }
    });
    if (openSelect) {
      // Headless Chromium does not always apply the UA popup-close on
      // Escape when a document-level listener saw the keydown first;
      // blur closes the popup deterministically, then focus returns.
      openSelect.blur();
      openSelect.focus({ preventScroll: true });
      return;
    }
    top.onEscape?.();
    return;
  }
  if (e.key !== "Tab") return;
  const focusables = collectFocusable(top.container);
  e.preventDefault();
  if (focusables.length === 0) {
    top.container.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  const current = active ? focusables.indexOf(active) : -1;
  let next: number;
  if (current >= 0) {
    next = nextTrapIndex(current, focusables.length, e.shiftKey);
  } else if (active && top.container.contains(active)) {
    // Foco en un tabindex=-1 dentro del diálogo (validación): seguir en
    // orden DOM desde su posición, no saltar al primer focusable.
    const following = focusables.findIndex(
      (el) => !!(active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    next = trapIndexAfterExternalFocus(following, focusables.length, e.shiftKey);
  } else {
    next = nextTrapIndex(current, focusables.length, e.shiftKey);
  }
  // Sin preventScroll: el UA desplaza los contenedores scrollables
  // (panel, listas acotadas) para revelar el elemento enfocado, como
  // hace un Tab nativo. El revelado es instantáneo (sin animación
  // suave introducida), así que reduced-motion queda respetado por
  // construcción. El foco inicial/de retorno sí usa preventScroll:
  // el diálogo acaba de montar o el scroll de página está congelado.
  focusables[next]?.focus();
}

/**
 * Activate a trap on a rendered dialog container. The container should carry
 * `tabindex="-1"` so it can receive focus when nothing inside is focusable.
 * Idempotent release: restores focus to the invoker if still in the document.
 */
export function activateModalTrap(container: HTMLElement, options: ModalTrapOptions = {}): ModalTrapHandle {
  const entry: TrapEntry = {
    container,
    onEscape: options.onEscape,
    returnTo: options.returnTo !== undefined ? options.returnTo : (document.activeElement as HTMLElement | null),
  };
  stack.push(entry);
  if (!listening) {
    // Bubble phase: an inner control may stopPropagation on Escape (e.g. a
    // combobox closing its listbox) and keep the dialog open.
    document.addEventListener("keydown", onDocumentKeydown);
    listening = true;
  }

  const initial =
    resolveInitial(options.initialFocus, container) ??
    container.querySelector<HTMLElement>("[data-focus-initial]") ??
    collectFocusable(container)[0] ??
    container;
  initial.focus({ preventScroll: true });

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const at = stack.indexOf(entry);
      if (at >= 0) stack.splice(at, 1);
      if (stack.length === 0 && listening) {
        document.removeEventListener("keydown", onDocumentKeydown);
        listening = false;
      }
      const target = entry.returnTo;
      if (target && document.contains(target)) {
        target.focus({ preventScroll: true });
      }
    },
  };
}
