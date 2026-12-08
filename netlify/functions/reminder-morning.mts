import type { Config } from "@netlify/functions";
import { getAllUsers, getSetting, getTasks } from "../../src/lib/db.js";
import { getEnv } from "../../src/lib/env.js";
import { sendTelegramMessage } from "../../src/lib/telegram.js";
import { formatDateId, getTodayStr } from "../../src/lib/time.js";

export default async () => {
  const todayStr = getTodayStr();
  let users = await getAllUsers();
  if (users.length === 0) {
    const defChat = (await getSetting("telegram_chat_id", "")) || getEnv("TELEGRAM_CHAT_ID");
    if (defChat) {
      users = [{ id: 0, telegram_id: defChat, full_name: "Rekan", username: "", folder_name: "Umum", role: "Staff", created_at: "" }];
    }
  }

  for (const u of users) {
    if (!u.telegram_id || u.telegram_id.startsWith("manual_")) continue;
    // Active tasks include BOTH Pending and In Progress
    const tasks = await getTasks({ activeOnly: true, telegram_id: u.telegram_id });
    const todayTasks = tasks.filter((t) => t.deadline && t.deadline.startsWith(todayStr));
    const urgentTasks = tasks.filter((t) => t.priority === "Tinggi");

    const lines = [
      `☀️ <b>Selamat Pagi, ${u.full_name}!</b>`,
      `Agenda Kerja: ${formatDateId(todayStr)}`,
      "------------------------------------",
    ];
    if (tasks.length === 0) {
      lines.push("🎉 Tidak ada tugas aktif saat ini. Semangat memulai hari!");
    } else {
      lines.push(`📌 Anda memiliki <b>${tasks.length} tugas aktif</b>.`);
      if (todayTasks.length > 0) {
        lines.push(`\n🔥 <b>Deadline Hari Ini (${todayTasks.length}):</b>`);
        for (const t of todayTasks.slice(0, 5)) lines.push(`• #${t.id} ${t.title}`);
      }
      if (urgentTasks.length > 0) {
        lines.push(`\n⚡ <b>Prioritas Tinggi (${urgentTasks.length}):</b>`);
        for (const t of urgentTasks.slice(0, 3)) lines.push(`• #${t.id} ${t.title}`);
      }
      lines.push(`\nKetik <code>/agenda</code> untuk melihat daftar lengkap.`);
    }

    await sendTelegramMessage(u.telegram_id, lines.join("\n"));
  }
};

// 08:00 WIB (UTC+7) = 01:00 UTC, Senin-Sabtu
export const config: Config = {
  schedule: "0 1 * * 1-6",
};
