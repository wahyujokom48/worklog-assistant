import type { Config, Context } from "@netlify/functions";
import { getEnv } from "../../src/lib/env.js";
import { processTelegramUpdate, type TelegramUpdate } from "../../src/lib/telegram.js";

export default async (req: Request, _context: Context) => {
  if (req.method !== "POST") {
    return Response.json({ ok: true, message: "Telegram Webhook is active" });
  }

  const expectedSecret = getEnv("TELEGRAM_WEBHOOK_SECRET");
  if (expectedSecret) {
    const incomingSecret = req.headers.get("x-telegram-bot-api-secret-token") || "";
    if (incomingSecret !== expectedSecret) {
      return Response.json({ ok: false, error: "Unauthorized webhook secret" }, { status: 401 });
    }
  }

  try {
    const update = (await req.json()) as TelegramUpdate;
    await processTelegramUpdate(update);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("Telegram webhook error:", err);
    // Always return 200 to Telegram after logging so it doesn't retry endlessly on bad payload
    return Response.json({ ok: true, handled_error: true });
  }
};

export const config: Config = {
  path: "/api/telegram/webhook",
};
