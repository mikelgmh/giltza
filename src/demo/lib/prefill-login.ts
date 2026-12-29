// Demo-only login prefill: fills the (production) AccessConsole login
// inputs with the fake demo credentials once they appear, so a demo
// visitor lands ready to submit. Installed only by the demo layout on
// the login/console pages; the production build never includes it.
const DEMO_USERNAME = "demo-admin";
const DEMO_PASSWORD = "DemoAdmin1!";

function setInputValue(input: HTMLInputElement, value: string): void {
  // Native value setter + input/change events keep Vue's v-model state
  // (loginUsername/loginPassword) in sync, exactly as if typed.
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

export function installDemoLoginPrefill(): void {
  let filled = false;
  const tryFill = (): boolean => {
    if (filled) return true;
    const username = document.getElementById("login-username") as HTMLInputElement | null;
    const password = document.getElementById("login-password") as HTMLInputElement | null;
    if (!username || !password) return false;
    // Fill-once: only empty fields, and never again after the first pass
    // so a visitor who clears/types their own value is never fought.
    filled = true;
    if (username.value === "") setInputValue(username, DEMO_USERNAME);
    if (password.value === "") setInputValue(password, DEMO_PASSWORD);
    return true;
  };
  if (tryFill()) return;
  const observer = new MutationObserver(() => {
    if (tryFill()) observer.disconnect();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
