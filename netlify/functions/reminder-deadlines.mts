import type { Config } from "@netlify/functions";
import { getTasks, markTaskReminded2h } from "../../src/lib/db.js";
import { sendTelegramMessage } from "../../src/lib/telegram.js";
import { formatDeadlineId } from "../../src/lib/time.js";

export default async () => {
  // Check BOTH Pending and In Progress tasks
  const tasks = await getTasks({ activeOnly: true });
  const nowMs = Date.now();
  const twoHoursMs = nowMs + 2 * 60 * 60 * 1000;

  for (const t of tasks) {
    if (!t.deadline || t.reminded_2h || !t.telegram_id || t.telegram_id.startsWith("manual_")) {
      continue;
    }
    const deadlineMs = new Date(t.deadline).getTime();
    if (Number.isNaN(deadlineMs)) continue;

    if (deadlineMs >= nowMs && deadlineMs <= twoHoursMs) {
      const diffMins = Math.max(1, Math.round((deadlineMs - nowMs) / 60_000));
      const hoursLeft = Math.floor(diffMins / 60);
      const minsLeft = diffMins % 60;

      const msg = [
        `⚠️ <b>PENGINGAT DEADLINE SEGERA!</b>`,
        `📌 Tugas: <b>#${t.id} ${t.title}</b>`,
        `⏰ Batas Waktu: <code>${formatDeadlineId(t.deadline)}</code>`,
        `⏳ Sisa Waktu: <b>± ${hoursLeft} jam ${minsLeft} menit</b>`,
        ``,
        `Segera selesaikan atau unggah bukti dukungnya!`,
      ].join("\n");

      await sendTelegramMessage(t.telegram_id, msg, {
        inlineKeyboard: [
          [{ text: `✅ Selesaikan #${t.id}`, callback_data: `tdone_${t.id}` }],
        ],
      });
      await markTaskReminded2h(t.id);
    }
  }
};

// Cek setiap 15 menit (UTC)
export const config: Config = {
  schedule: "*/15 * * * *",
};
