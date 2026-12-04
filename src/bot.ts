import { Bot } from "grammy";
import type { MyContext } from "@/types";
import { commands } from "@/handlers";
import { BOT_MODE, PORT, WEBHOOK_URL, DATABASE_PROVIDER, DATABASE_URL, APP_VERSION } from "@/env";
import { getAllUsers, ensureAdminUser } from "@/db";
import { fetchHaVersion } from "@/shared/giltza";
import { getEffectiveConfig } from "@/shared/setup";
import { startExpiryCron } from "@/expiry";
import { i18n } from "@/i18n";

// Effective config: explicit operator config (env vars / add-on options)
// wins; the SQLite config table (first-run wizard) fills the gaps.
const effective = await getEffectiveConfig();
const BOT_TOKEN = effective.botToken;
const ADMIN_ID = effective.adminId ?? 0;
const HA_URL = effective.haUrl;
const HA_TOKEN = effective.haToken;

console.log("=".repeat(50));
console.log("🔑 Giltza — Starting up...");
console.log(`📌 Version: ${APP_VERSION}`);
console.log("=".repeat(50));

console.log(`📋 Environment variables:`);
console.log(`   BOT_TOKEN: ${BOT_TOKEN ? `✅ configured (${BOT_TOKEN.slice(0, 8)}...)` : "❌ MISSING"}`);
console.log(`   HA_TOKEN: ${HA_TOKEN ? `✅ configured (${HA_TOKEN.slice(0, 8)}...)` : "❌ MISSING"}`);
console.log(`   HA_URL: ${HA_URL || "⚠️  not set"}`);
console.log(`   BOT_MODE: ${BOT_MODE}`);
console.log(`   DATABASE_PROVIDER: ${DATABASE_PROVIDER}`);
console.log(`   DATABASE_URL: ${DATABASE_URL}`);
if (BOT_MODE === "webhook") {
  console.log(`   WEBHOOK_URL: ${WEBHOOK_URL || "❌ MISSING"}`);
  console.log(`   PORT: ${PORT}`);
}
console.log(`   ADMIN_ID: ${ADMIN_ID || "not set"}`);
console.log(`   TELEGRAM: ${effective.telegramEnabled ? (BOT_TOKEN ? "enabled" : "enabled but token missing") : "disabled --- web-only mode"}`);

if (!HA_TOKEN) {
  console.warn("⚠️  HA_TOKEN is missing — Home Assistant functions will not work");
}

// ── Database check ──

try {
  const userCount = (await getAllUsers()).length;
  if (effective.adminId) await ensureAdminUser(effective.adminId);
  console.log(`🗄️  — ${userCount} registered user(s)`);
} catch (e) {
  console.error("❌ Error opening database:", e);
  process.exit(1);
}

// ── Home Assistant connection test ──

if (HA_TOKEN) {
  fetchHaVersion(HA_URL, HA_TOKEN).then((version) => {
    const r = version
      ? { success: true as const }
      : { success: false as const, error: "unreachable or invalid token" };
    if (r.success) {
      console.log(`🔌 Home Assistant: ✅ connection OK`);
    } else {
      console.log(`🔌 Home Assistant: ⚠️  ${r.error}`);
      console.log(`   ℹ️  Check that HA_URL is correct and HA_TOKEN is valid`);
      console.log(`   ℹ️  Current HA_URL: "${HA_URL}"`);
    }
  });
}

// ── Bot init (skip if missing token) ──

if (!effective.telegramEnabled || !BOT_TOKEN) {
  console.warn(effective.telegramEnabled ? "BOT_TOKEN not configured --- bot disabled. Set it in the add-on Configuration tab or run the web setup wizard." : "Telegram disabled (web-only mode) --- bot will not start. The web console works the same.");
} else {
  const bot = new Bot<MyContext>(BOT_TOKEN);

  bot.use(i18n.middleware());
  bot.use(commands);

  bot.catch((err) => {
    console.error("💥 Bot error:", err.error);
    if (err.error instanceof Error && err.error.stack) {
      console.error(err.error.stack);
    }
  });

  try {
    await bot.init();
    console.log(`🤖 Bot: @${bot.botInfo.username} (ID: ${bot.botInfo.id})`);
  } catch (e) {
    console.error("❌ Could not connect to Telegram. Invalid token?", e);
    process.exit(1);
  }

  // ── Expiry cron ──

  if (ADMIN_ID) {
    startExpiryCron(bot);
  } else {
    console.warn("⚠️  ADMIN_ID not configured — expiry cron disabled");
  }

  // ── Start mode ──

  if (BOT_MODE === "webhook") {
    if (!WEBHOOK_URL) {
      console.error("❌ WEBHOOK_URL environment variable is missing");
      process.exit(1);
    }

    const fullUrl = `${WEBHOOK_URL.replace(/\/+$/, "")}/webhook`;

    try {
      console.log("📡 Cleaning up previous webhook...");
      await bot.api.deleteWebhook({ drop_pending_updates: true });
      console.log("✅ Previous webhook removed");
    } catch (e) {
      console.error("❌ Error cleaning up previous webhook:", e);
    }

    console.log(`🌐 Starting HTTP server on port ${PORT}...`);

    Bun.serve({
      port: parseInt(PORT),
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/webhook" && req.method === "POST") {
          try {
            const body = await req.text();
            const update = JSON.parse(body);
            bot.handleUpdate(update).catch((err) => {
              console.error("💥 Error processing update:", err);
            });
            return new Response("OK");
          } catch (e) {
            console.error("❌ Error in webhook request:", e);
            return new Response("Bad request", { status: 400 });
          }
        }
        return new Response("Not found", { status: 404 });
      },
    });

    console.log(`✅ HTTP server listening on port ${PORT}`);

    try {
      console.log("📡 Registering webhook with Telegram...");
      const result = await bot.api.setWebhook(fullUrl, {
        allowed_updates: ["message", "callback_query"],
      });
      if (result) {
        console.log(`✅ Webhook registered: ${fullUrl}`);
      } else {
        console.error("❌ Telegram rejected the webhook registration");
        process.exit(1);
      }
    } catch (e) {
      console.error("❌ Error registering webhook with Telegram:", e);
      console.log("");
      console.log("   📋 Possible causes:");
      console.log("   • The URL must be HTTPS (Telegram only accepts HTTPS)");
      console.log("   • The domain must point to this server (DNS)");
      console.log("   • Port 443 must be reachable from the internet");
      console.log("   • The firewall must not block incoming connections");
      console.log("");
      process.exit(1);
    }

    try {
      const info = await bot.api.getWebhookInfo();
      console.log(`📡 Webhook info:`);
      console.log(`   URL:              ${info.url}`);
      console.log(`   Pending updates:  ${info.pending_update_count}`);
      console.log(`   Last error:       ${info.last_error_message ?? "none"}`);
      console.log(`   Max connections:  ${info.max_connections ?? "40"}`);
      if (info.last_error_message) {
        console.log(`   ⚠️  Telegram reports a webhook error:`);
        console.log(`      ${info.last_error_message}`);
      }
      if (info.url !== fullUrl) {
        console.log(`   ⚠️  Registered URL does not match expected URL`);
        console.log(`      Expected: ${fullUrl}`);
        console.log(`      Actual:   ${info.url}`);
      }
    } catch (e) {
      console.error("❌ Could not verify webhook:", e);
    }
  } else {
    console.log("🔄 Bot in polling mode — listening for updates...");
    bot.start({ drop_pending_updates: true });
  }
}

console.log("=".repeat(50));
