import { expireExpiredGuests } from "@/shared/giltza";
import { APP_VERSION } from "@/env";

export function startExpiryCron(intervalMs = 60_000) {
  async function checkExpired() {
    // Guest links expired by expires_at: deactivate, never delete.
    // (Recurring schedules are evaluated per request, not by the cron.)
    try {
      const deactivated = await expireExpiredGuests(new Date());
      if (deactivated.length > 0) {
        console.log(`⏰ Cron: ${deactivated.length} expired guest(s) deactivated`);
      }
    } catch (e) {
      console.warn(`⚠️  Guest expiry check failed: ${(e as Error).message || e}`);
    }
  }

  setInterval(checkExpired, intervalMs);
  void checkExpired();

  console.log("⏰ Expiration cron started (every 60s)");
}

// Standalone process (`bun run src/cron.ts` from run.sh next to the web
// server): guest-link expiry only, no bot involved.
if (import.meta.main) {
  console.log(`🔑 Giltza cron — v${APP_VERSION}`);
  startExpiryCron();
}
