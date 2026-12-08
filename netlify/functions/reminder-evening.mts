import type { Config } from "@netlify/functions";
import { getAllUsers, getSetting, getWorklogsByDate } from "../../src/lib/db.js";
import { getEnv } from "../../src/lib/env.js";
import { sendTelegramMessage } from "../../src/lib/telegram.js";
import { getTodayStr } from "../../src/lib/time.js";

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
    const logs = await getWorklogsByDate(todayStr, {
      telegram_id: u.telegram_id,
      user_name: u.full_name,
    });
    const inProgress = logs.filter((l) => l.status === "Sedang Dikerjakan");

    const lines = [
      `📝 <b>Pengingat Laporan Harian (${u.full_name})</b>`,
      `Waktu kerja hampir berakhir. Jangan lupa cek catatan kerja hari ini!`,
      ``,
      `📊 Total aktivitas tercatat hari ini: <b>${logs.length} kegiatan</b>.`,
    ];
    if (inProgress.length > 0) {
      lines.push(`\n⏳ <b>Masih berstatus Sedang Dikerjakan (${inProgress.length}):</b>`);
      for (const l of inProgress.slice(0, 5)) {
        lines.push(`• #${l.id} ${l.activity_name}`);
      }
      lines.push(`<i>Ketik <code>/kegiatan</code> untuk menandai selesai.</i>`);
    }
    lines.push(
      ``,
      `Ketik <code>/rekap</code> untuk mengambil teks rekap siap salin, atau kirim foto bukti dukung hari ini.`
    );

    await sendTelegramMessage(u.telegram_id, lines.join("\n"));
  }
};

// 17:00 WIB (UTC+7) = 10:00 UTC, Senin-Sabtu
export const config: Config = {
  schedule: "0 10 * * 1-6",
};
