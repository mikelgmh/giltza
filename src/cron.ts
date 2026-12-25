import { expireExpiredGuests } from "@/shared/giltza";
import { notifyExpiringSoon } from "@/shared/admin-notify";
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
    try {
      // B08: expiry-soon admin warnings (persisted marker => once per guest
      // per expiry, never every minute). Best effort by contract.
      const warned = await notifyExpiringSoon(new Date());
      if (warned > 0) {
        console.log(`⏰ Cron: ${warned} expiring-soon notification(s) sent`);
      }
    } catch (e) {
      console.warn(`⚠️  Expiry-soon notification check failed: ${(e as Error).message || e}`);
    }
  }

  setInterval(checkExpired, intervalMs);
  void checkExpired();

  console.log("⏰ Expiration cron started (every 60s)");
}

// Standalone process (`bun run src/cron.ts` from run.sh next to the web
// server): guest-link expiry only, no bot involved.
if (import.meta.main) {
  // M6: loud fail-fast when the dev admin bypass is armed in production.
  // (The bypass itself is additionally hard-disabled in code when
  // NODE_ENV=production — see `devBypass` in `@/shared/admin-auth`.)
  if (process.env.ALLOW_DEV_ADMIN === "1" && process.env.NODE_ENV === "production") {
    console.error(
      "FATAL: ALLOW_DEV_ADMIN=1 is set while NODE_ENV=production. Unset it — " +
        "the dev admin bypass is disabled in production and the console would be unreachable.",
    );
    process.exit(1);
  }
  console.log(`🔑 Giltza cron — v${APP_VERSION}`);
  startExpiryCron();
}
