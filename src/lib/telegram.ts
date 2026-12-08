import { getDashboardUrl, getEnv } from "./env.js";
import {
  completeTaskAndCreateWorklog,
  consolidateWorklogDriveUrls,
  createEvidence,
  createTask,
  createWorklog,
  deleteTask,
  deleteWorklog,
  getEvidence,
  getOrCreateUser,
  getSetting,
  getTask,
  getTasks,
  getWorklog,
  getWorklogsByDate,
  moveTaskToWorklog,
  moveWorklogToTask,
  searchRecords,
  updateEvidenceWorklog,
  updateTask,
  updateWorklog,
  type UserRow,
} from "./db.js";
import { classifyMessage, parseNaturalFields } from "./classifier.js";
import {
  syncTaskToSheet,
  syncWorklogToSheet,
  uploadFileToGoogleDrive,
} from "./google-cloud.js";
import { generateDailyTextSummary } from "./export.js";
import {
  addDaysToDateStr,
  formatDateId,
  formatDeadlineId,
  getCurrentTimeStr,
  getNowParts,
  getTodayStr,
  parseDateInput,
  parseNaturalDeadline,
} from "./time.js";

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type?: string };
  text?: string;
  caption?: string;
  reply_to_message?: { text?: string; caption?: string };
  photo?: Array<{ file_id: string; file_size?: number }>;
  document?: {
    file_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

type InlineButton = { text: string; callback_data: string };

export async function getBotToken(): Promise<string> {
  const dbToken = await getSetting("telegram_bot_token", "");
  return dbToken || getEnv("TELEGRAM_BOT_TOKEN");
}

function escapeHtml(text: string): string {
  return (text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function tgApi<T = unknown>(
  method: string,
  payload: Record<string, unknown>,
  tokenOverride?: string
): Promise<T | null> {
  const token = tokenOverride || (await getBotToken());
  if (!token) return null;

  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    console.error(`Telegram API ${method} failed (${res.status}):`, await res.text());
    return null;
  }
  const data = (await res.json()) as { ok: boolean; result?: T };
  return data.ok ? (data.result ?? null) : null;
}

export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
  options?: {
    parseMode?: "HTML" | "Markdown";
    inlineKeyboard?: InlineButton[][];
  }
) {
  const payload: Record<string, unknown> = {
    chat_id: String(chatId),
    text,
    parse_mode: options?.parseMode || "HTML",
    disable_web_page_preview: true,
  };
  if (options?.inlineKeyboard && options.inlineKeyboard.length > 0) {
    payload.reply_markup = { inline_keyboard: options.inlineKeyboard };
  }
  return tgApi("sendMessage", payload);
}

async function editTelegramMessage(
  chatId: string | number,
  messageId: number,
  text: string,
  inlineKeyboard?: InlineButton[][]
) {
  const payload: Record<string, unknown> = {
    chat_id: String(chatId),
    message_id: messageId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (inlineKeyboard && inlineKeyboard.length > 0) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }
  return tgApi("editMessageText", payload);
}

export async function registerTelegramWebhook(
  webhookUrl: string,
  secretToken?: string
): Promise<{ ok: boolean; description?: string }> {
  const token = await getBotToken();
  if (!token) return { ok: false, description: "TELEGRAM_BOT_TOKEN belum diatur." };

  const body: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false,
  };
  if (secretToken) body.secret_token = secretToken;

  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await res.json()) as { ok: boolean; description?: string };
}

export async function getTelegramWebhookInfo(): Promise<Record<string, unknown> | null> {
  const token = await getBotToken();
  if (!token) return null;
  const res = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
  if (!res.ok) return null;
  const data = (await res.json()) as { ok: boolean; result?: Record<string, unknown> };
  return data.ok ? (data.result ?? null) : null;
}

async function downloadTelegramFile(fileId: string): Promise<{
  buffer: Uint8Array;
  filePath: string;
} | null> {
  const token = await getBotToken();
  if (!token) return null;

  const fileMeta = await tgApi<{ file_path?: string }>("getFile", { file_id: fileId }, token);
  if (!fileMeta?.file_path) return null;

  const fileRes = await fetch(
    `https://api.telegram.org/file/bot${token}/${fileMeta.file_path}`
  );
  if (!fileRes.ok) return null;
  const arr = new Uint8Array(await fileRes.arrayBuffer());
  return { buffer: arr, filePath: fileMeta.file_path };
}

function getFullName(from?: TelegramUser, chatId?: string): string {
  if (!from) return `User_${chatId || "unknown"}`;
  return [from.first_name, from.last_name].filter(Boolean).join(" ").trim() || `User_${from.id}`;
}

function isOwner(recordTelegramId: string | null | undefined, chatId: string): boolean {
  if (!recordTelegramId) return true; // legacy/web-created without telegram_id
  return String(recordTelegramId) === String(chatId);
}

// ----------------- Command Handlers -----------------

async function handleStart(chatId: string, user: UserRow) {
  const dashUrl = getDashboardUrl();
  const msg = [
    `👋 <b>Halo, ${escapeHtml(user.full_name)}!</b>`,
    `Akun Anda terdaftar otomatis di <b>WorkLog Assistant (24/7 Cloud)</b>.`,
    ``,
    `🧠 <b>Cukup ketik bebas seperti chat biasa — bot otomatis paham:</b>`,
    `• <b>Sudah dikerjakan:</b> <i>"Tadi jam 9-11 rapat anggaran sama Bu Kabid, hasilnya draft notulen"</i>`,
    `• <b>Sedang dikerjakan:</b> <i>"Lagi bikin bahan paparan dari jam 13.30"</i>`,
    `• <b>Deadline / Pengingat:</b> <i>"Deadline verifikasi SPJ Jumat jam 15.00 dari Pak Kepala"</i>`,
    `• <b>List mau dikerjakan:</b>`,
    `  <i>Mau ngerjain hari ini:\n  1. Cek email masuk\n  2. Revisi draft laporan</i>`,
    ``,
    `📸 <b>Bukti Dukung:</b> Langsung kirim foto/PDF — otomatis tersimpan di Google Drive folder <code>${escapeHtml(user.folder_name)}/</code>.`,
    ``,
    `⚡ <b>Perintah Cepat:</b> /agenda • /kegiatan • /rekap • /cari • /help`,
    `🌐 <b>Dashboard:</b> ${escapeHtml(dashUrl)}`,
  ].join("\n");
  await sendTelegramMessage(chatId, msg);
}

async function handleHelp(chatId: string) {
  const dashUrl = getDashboardUrl();
  const msg = [
    `📚 <b>PANDUAN WORKLOG ASSISTANT</b>`,
    ``,
    `1️⃣ <b>Chat Bebas (AI + Smart Parser)</b>`,
    `Langsung ketik aktivitas tanpa perlu command:`,
    `• <i>"Sudah kirim surat undangan jam 09.00"</i> → Laporan Selesai`,
    `• <i>"Sedang input data neraca"</i> → Sedang Dikerjakan`,
    `• <i>"Deadline laporan Q3 besok jam 15.00 urgent"</i> → Tugas + Pengingat H-2 jam`,
    `• <i>"List kerjaan:\n- Cek SPJ\n- Balas surat"</i> → Multi-item Tugas`,
    `<i>Kalau tebakan bot meleset, tinggal klik tombol koreksi di bawah balasan bot!</i>`,
    ``,
    `2️⃣ <b>Kirim Bukti Dukung (Foto / PDF / Dokumen)</b>`,
    `• Kirim foto + caption kegiatan → otomatis masuk Google Drive & Google Sheets.`,
    `• Untuk bukti susulan: <b>Reply</b> pesan kegiatan, atau tulis <code>#ID</code> di caption (mis. <code>#12</code>).`,
    ``,
    `3️⃣ <b>Daftar Perintah</b>`,
    `• <code>/agenda</code> — Lihat tugas aktif (Pending & Sedang Dikerjakan)`,
    `• <code>/kegiatan [kemarin|YYYY-MM-DD]</code> — Daftar kegiatan harian & ID`,
    `• <code>/rekap [kemarin|YYYY-MM-DD]</code> — Rekap siap salin (e-Kinerja/Ringkas/Tabel)`,
    `• <code>/tugas Judul | Deadline | Prioritas | Pemberi</code> — Tambah tugas manual`,
    `• <code>/lapor Waktu | Uraian | Output | Pemberi</code> — Tambah laporan manual`,
    `• <code>/selesai [ID]</code> — Selesaikan tugas & catat ke laporan harian`,
    `• <code>/cari [kata kunci]</code> — Cari riwayat kegiatan & tugas Anda`,
    ``,
    `🌐 <b>Web Dashboard:</b> ${escapeHtml(dashUrl)}`,
  ].join("\n");
  await sendTelegramMessage(chatId, msg);
}

async function handleAgenda(chatId: string, user: UserRow) {
  // FIX: includes BOTH Pending and In Progress!
  const tasks = await getTasks({ activeOnly: true, telegram_id: chatId });
  if (tasks.length === 0) {
    await sendTelegramMessage(
      chatId,
      `🎉 <b>Tidak ada tugas aktif untuk ${escapeHtml(user.full_name)}!</b>\nKetik rencana/deadline tugas Anda langsung di chat, atau pakai <code>/tugas</code>.`
    );
    return;
  }

  const nowMs = Date.now();
  const lines = [`📋 <b>AGENDA & TUGAS AKTIF (${escapeHtml(user.full_name)})</b>`, ""];
  const keyboard: InlineButton[][] = [];

  for (const t of tasks.slice(0, 12)) {
    let icon = t.status === "In Progress" ? "🔵 PROSES" : "🟢";
    const deadlineText = formatDeadlineId(t.deadline);
    if (t.deadline) {
      const dMs = new Date(t.deadline).getTime();
      if (!Number.isNaN(dMs)) {
        if (dMs < nowMs) icon = "🔴 TERLEWAT";
        else if (dMs - nowMs <= 86_400_000) icon = "🟡 SEGERA";
      }
    }
    const prio = t.priority ? `[${escapeHtml(t.priority)}]` : "";
    lines.push(`${icon} <b>#${t.id} ${escapeHtml(t.title)}</b> ${prio}`);
    lines.push(`   ⏰ Batas Waktu: <code>${escapeHtml(deadlineText)}</code>`);
    if (t.received_from) lines.push(`   👤 Dari: ${escapeHtml(t.received_from)}`);
    lines.push("");

    const rowBtns: InlineButton[] = [];
    if (t.status !== "In Progress") {
      rowBtns.push({ text: `▶️ Mulai #${t.id}`, callback_data: `tstart_${t.id}` });
    }
    rowBtns.push({ text: `✅ Selesai #${t.id}`, callback_data: `tdone_${t.id}` });
    keyboard.push(rowBtns);
  }

  lines.push(`<i>Tekan tombol di bawah atau ketik <code>/selesai [ID]</code>.</i>`);
  await sendTelegramMessage(chatId, lines.join("\n"), {
    inlineKeyboard: keyboard.slice(0, 8),
  });
}

async function handleListKegiatan(chatId: string, user: UserRow, args: string[]) {
  const dateStr = args[0] ? parseDateInput(args[0]) : getTodayStr();
  const dateFormatted = formatDateId(dateStr);
  const logs = await getWorklogsByDate(dateStr, {
    telegram_id: chatId,
    user_name: user.full_name,
  });

  if (logs.length === 0) {
    await sendTelegramMessage(
      chatId,
      `📝 <b>Aktivitas Kerja (${escapeHtml(user.full_name)})</b>\n📅 ${escapeHtml(dateFormatted)}\n\nBelum ada catatan kegiatan untuk tanggal ini.`
    );
    return;
  }

  const lines = [
    `📝 <b>DAFTAR KEGIATAN (${escapeHtml(user.full_name)})</b>`,
    `📅 ${escapeHtml(dateFormatted)}`,
    "------------------------------------",
  ];
  const keyboard: InlineButton[][] = [];

  logs.forEach((l, idx) => {
    const tStr =
      l.start_time || l.end_time
        ? `[${l.start_time || "..."} - ${l.end_time || "..."}] `
        : "";
    const statusIcon = l.status === "Sedang Dikerjakan" ? "⏳" : "✅";
    const evCount = l.evidences?.length || 0;
    const evStatus = evCount > 0 ? `📎 ${evCount} bukti` : "⚠️ <i>Belum ada bukti</i>";

    lines.push(
      `${statusIcon} <b>${idx + 1}. #${l.id}</b> ${escapeHtml(tStr)}<b>${escapeHtml(l.activity_name)}</b>`
    );
    if (l.output) lines.push(`   📦 Output: ${escapeHtml(l.output)}`);
    lines.push(`   ${evStatus}`);
    lines.push("");

    if (l.status === "Sedang Dikerjakan") {
      keyboard.push([
        { text: `✅ Selesaikan #${l.id}`, callback_data: `wfinish_${l.id}` },
      ]);
    }
  });

  lines.push(`💡 <i>Kirim bukti susulan: kirim foto dengan caption <code>#ID</code> (mis. <code>#5</code>) atau reply pesan kegiatan.</i>`);
  await sendTelegramMessage(chatId, lines.join("\n"), {
    inlineKeyboard: keyboard.slice(0, 6),
  });
}

async function handleRekap(
  chatId: string,
  user: UserRow,
  dateStr: string,
  formatType: "ekinerja" | "ringkas" | "tabel" = "ekinerja",
  editMessageId?: number
) {
  const logs = await getWorklogsByDate(dateStr, {
    telegram_id: chatId,
    user_name: user.full_name,
  });
  const summary = generateDailyTextSummary(dateStr, logs, formatType, user.full_name);
  const dateFormatted = formatDateId(dateStr);
  const todayStr = getTodayStr();
  const yesterdayStr = addDaysToDateStr(todayStr, -1);
  const dashUrl = getDashboardUrl();

  const keyboard: InlineButton[][] = [
    [
      { text: "📋 e-Kinerja" + (formatType === "ekinerja" ? " ✅" : ""), callback_data: `rekap_${dateStr}_ekinerja` },
      { text: "📝 Ringkas" + (formatType === "ringkas" ? " ✅" : ""), callback_data: `rekap_${dateStr}_ringkas` },
      { text: "📊 Tabel" + (formatType === "tabel" ? " ✅" : ""), callback_data: `rekap_${dateStr}_tabel` },
    ],
    [
      { text: "📅 Hari Ini" + (dateStr === todayStr ? " 📍" : ""), callback_data: `rekap_${todayStr}_${formatType}` },
      { text: "⏪ Kemarin" + (dateStr === yesterdayStr ? " 📍" : ""), callback_data: `rekap_${yesterdayStr}_${formatType}` },
    ],
  ];

  const truncated =
    summary.length > 3400
      ? summary.slice(0, 3400) + "\n...(terpotong, buka dashboard untuk lengkapnya)"
      : summary;

  const fullMsg = [
    `📋 <b>REKAP PEKERJAAN (${escapeHtml(user.full_name)})</b>`,
    `📅 ${escapeHtml(dateFormatted)}`,
    `<i>Tap kotak di bawah untuk langsung menyalin:</i>`,
    ``,
    `<pre>${escapeHtml(truncated)}</pre>`,
    ``,
    `🌐 <i>Dashboard: ${escapeHtml(dashUrl)}</i>`,
  ].join("\n");

  if (editMessageId) {
    await editTelegramMessage(chatId, editMessageId, fullMsg, keyboard);
  } else {
    await sendTelegramMessage(chatId, fullMsg, { inlineKeyboard: keyboard });
  }
}

async function handleSearch(chatId: string, user: UserRow, queryText: string) {
  if (!queryText.trim()) {
    await sendTelegramMessage(
      chatId,
      `🔍 Ketik kata kunci pencarian. Contoh: <code>/cari SPJ</code> atau <code>/cari rapat</code>`
    );
    return;
  }

  const { worklogs, tasks } = await searchRecords(queryText, chatId);
  if (worklogs.length === 0 && tasks.length === 0) {
    await sendTelegramMessage(
      chatId,
      `🔍 Tidak ditemukan catatan atau tugas dengan kata kunci "<b>${escapeHtml(queryText)}</b>" untuk ${escapeHtml(user.full_name)}.`
    );
    return;
  }

  const lines = [`🔍 <b>Hasil Pencarian: "${escapeHtml(queryText)}"</b>`, ""];
  if (tasks.length > 0) {
    lines.push(`<b>📌 Tugas (${tasks.length}):</b>`);
    for (const t of tasks) {
      lines.push(`• <b>#${t.id}</b> [${escapeHtml(t.status)}] ${escapeHtml(t.title)}`);
    }
    lines.push("");
  }
  if (worklogs.length > 0) {
    lines.push(`<b>📝 Laporan Kerja (${worklogs.length}):</b>`);
    for (const w of worklogs) {
      lines.push(`• <b>#${w.id}</b> (${escapeHtml(w.date)}) ${escapeHtml(w.activity_name)}`);
    }
  }
  await sendTelegramMessage(chatId, lines.join("\n"));
}

async function handleManualTaskCommand(chatId: string, user: UserRow, argsText: string) {
  if (!argsText) {
    await sendTelegramMessage(
      chatId,
      `📌 <b>Format Tambah Tugas:</b>\n<code>/tugas Judul | Deadline | Prioritas | Pemberi</code>\n\nContoh:\n<code>/tugas Verifikasi SPJ Q3 | besok 15:00 | Tinggi | Bu Kabid</code>`
    );
    return;
  }
  const parts = argsText.split("|").map((p) => p.trim());
  const title = parts[0];
  const deadlineIso = parts[1] ? parseNaturalDeadline(parts[1]) : null;
  const prioRaw = (parts[2] || "Sedang").toLowerCase();
  const priority =
    ["tinggi", "urgent", "high"].includes(prioRaw)
      ? "Tinggi"
      : ["rendah", "low"].includes(prioRaw)
        ? "Rendah"
        : "Sedang";
  const receivedFrom = parts[3] || "";

  const task = await createTask({
    title,
    received_from: receivedFrom,
    deadline: deadlineIso,
    priority,
    telegram_id: chatId,
    user_name: user.full_name,
  });
  await syncTaskToSheet(task).catch((e) => console.error("Sheet sync task error:", e));

  await sendTelegramMessage(
    chatId,
    [
      `📌 <b>Tugas Berhasil Dicatat! (ID: #${task.id})</b>`,
      `📋 <b>Judul:</b> ${escapeHtml(task.title)}`,
      `⏰ <b>Deadline:</b> ${escapeHtml(formatDeadlineId(task.deadline))}`,
      `⚡ <b>Prioritas:</b> ${escapeHtml(task.priority)}`,
      receivedFrom ? `👤 <b>Dari:</b> ${escapeHtml(receivedFrom)}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    {
      inlineKeyboard: [
        [
          { text: "▶️ Mulai Kerjakan", callback_data: `tstart_${task.id}` },
          { text: "✅ Selesaikan", callback_data: `tdone_${task.id}` },
        ],
        [
          { text: "🔄 Pindah ke Laporan", callback_data: `t2w_${task.id}` },
          { text: "🗑️ Hapus", callback_data: `tdel_${task.id}` },
        ],
      ],
    }
  );
}

async function handleManualLaporCommand(chatId: string, user: UserRow, argsText: string) {
  if (!argsText) {
    await handleListKegiatan(chatId, user, []);
    return;
  }
  const parts = argsText.split("|").map((p) => p.trim());
  const parsed = parseNaturalFields(parts[0]);
  const hasExplicitTimeOnly =
    parts.length >= 2 &&
    Boolean(parsed.start_time) &&
    (parsed.title === parts[0] || parsed.title.length <= 2);

  let start_time = parsed.start_time;
  let end_time = parsed.end_time;
  let activity_name = parsed.title;
  let output = "";
  let assigned_by = "";

  if (hasExplicitTimeOnly) {
    const p2 = parseNaturalFields(parts[1]);
    activity_name = p2.title;
    output = parts[2] || p2.output;
    assigned_by = parts[3] || p2.assigned_by;
  } else {
    output = parts[1] || parsed.output;
    assigned_by = parts[2] || parsed.assigned_by;
  }

  const wl = await createWorklog({
    date: getTodayStr(),
    activity_name,
    output,
    start_time: start_time || getCurrentTimeStr(),
    end_time,
    assigned_by,
    status: "Selesai",
    telegram_id: chatId,
    user_name: user.full_name,
  });
  await syncWorklogToSheet(wl).catch((e) => console.error("Sheet sync worklog error:", e));

  await sendTelegramMessage(
    chatId,
    [
      `✅ <b>Laporan Kerja Disimpan! (ID: #${wl.id})</b>`,
      `📅 <b>Tanggal:</b> ${escapeHtml(wl.date)}`,
      `⏰ <b>Waktu:</b> ${escapeHtml([wl.start_time, wl.end_time].filter(Boolean).join(" - ") || "-")}`,
      `📋 <b>Uraian:</b> ${escapeHtml(wl.activity_name)}`,
      wl.output ? `📦 <b>Output:</b> ${escapeHtml(wl.output)}` : "",
      wl.assigned_by ? `👤 <b>Dari:</b> ${escapeHtml(wl.assigned_by)}` : "",
      ``,
      `📸 <i>Kirim foto bukti dengan caption <code>#${wl.id}</code> atau reply pesan ini.</i>`,
    ]
      .filter(Boolean)
      .join("\n"),
    {
      inlineKeyboard: [
        [
          { text: "⏳ Sedang Dikerjakan", callback_data: `wprog_${wl.id}` },
          { text: "🔄 Pindah ke Tugas", callback_data: `w2t_${wl.id}` },
        ],
        [{ text: "🗑️ Hapus", callback_data: `wdel_${wl.id}` }],
      ],
    }
  );
}

async function handleCompleteTaskCommand(chatId: string, user: UserRow, args: string[]) {
  const idNum = Number.parseInt((args[0] || "").replace("#", ""), 10);
  if (Number.isNaN(idNum)) {
    await sendTelegramMessage(chatId, `Ketik <code>/selesai [ID tugas]</code>. Contoh: <code>/selesai 5</code>`);
    return;
  }
  const existing = await getTask(idNum);
  if (!existing) {
    await sendTelegramMessage(chatId, `❌ Tugas #${idNum} tidak ditemukan.`);
    return;
  }
  if (!isOwner(existing.telegram_id, chatId)) {
    await sendTelegramMessage(chatId, `⛔ Tugas #${idNum} bukan milik akun Telegram Anda.`);
    return;
  }

  const res = await completeTaskAndCreateWorklog(idNum, user.full_name, chatId);
  if (!res) return;
  await Promise.allSettled([
    syncTaskToSheet(res.task),
    syncWorklogToSheet(res.worklog),
  ]);

  await sendTelegramMessage(
    chatId,
    [
      `🎉 <b>Tugas #${res.task.id} Selesai!</b>`,
      `📌 ${escapeHtml(res.task.title)}`,
      ``,
      `✅ Otomatis tercatat ke <b>Laporan Harian #${res.worklog.id}</b>.`,
      `📸 <i>Reply pesan ini dengan foto/dokumen (atau caption <code>#${res.worklog.id}</code>) untuk melampirkan bukti.</i>`,
    ].join("\n")
  );
}

// ----------------- Smart Free Text (Hybrid Gemini AI) -----------------

async function handleFreeText(chatId: string, user: UserRow, text: string) {
  const result = await classifyMessage(text);
  const badge = result.source === "gemini" ? "🤖 AI" : "⚡ Smart Parser";

  if (result.intent === "greeting_or_help" || result.items.length === 0) {
    await sendTelegramMessage(
      chatId,
      [
        `👋 Halo <b>${escapeHtml(user.full_name)}</b>! Langsung tulis saja:`,
        `• Pekerjaan selesai: <i>"Tadi rapat jam 9-11 hasil notulen"</i>`,
        `• Sedang dikerjakan: <i>"Lagi verifikasi SPJ"</i>`,
        `• Deadline: <i>"Deadline laporan besok jam 15.00"</i>`,
        `• List tugas: <i>"Mau ngerjain:\n1. Cek email\n2. Kirim surat"</i>`,
        ``,
        `Ketik <code>/help</code> untuk panduan lengkap.`,
      ].join("\n")
    );
    return;
  }

  // Case 1 & 2: Worklog (Selesai or Sedang Dikerjakan)
  if (result.intent === "worklog_done" || result.intent === "worklog_in_progress") {
    const status = result.intent === "worklog_in_progress" ? "Sedang Dikerjakan" : "Selesai";
    const created = [];
    for (const item of result.items) {
      const wl = await createWorklog({
        date: getTodayStr(),
        activity_name: item.title,
        output: item.output,
        start_time: item.start_time || getCurrentTimeStr(),
        end_time: item.end_time,
        assigned_by: item.assigned_by,
        status,
        obstacles: item.obstacles,
        telegram_id: chatId,
        user_name: user.full_name,
      });
      await syncWorklogToSheet(wl).catch((e) => console.error("Sheet sync error:", e));
      created.push(wl);
    }

    if (created.length === 1) {
      const wl = created[0];
      const header =
        status === "Sedang Dikerjakan"
          ? `⏳ <b>Dicatat: Sedang Dikerjakan! (ID: #${wl.id})</b>`
          : `✅ <b>Dicatat: Laporan Kerja Selesai! (ID: #${wl.id})</b>`;
      const timeDisp = [wl.start_time, wl.end_time].filter(Boolean).join(" - ") || "-";
      const buttons: InlineButton[][] =
        status === "Sedang Dikerjakan"
          ? [
              [
                { text: "✅ Tandai Selesai", callback_data: `wfinish_${wl.id}` },
                { text: "🔄 Pindah ke Tugas", callback_data: `w2t_${wl.id}` },
              ],
              [{ text: "🗑️ Hapus", callback_data: `wdel_${wl.id}` }],
            ]
          : [
              [
                { text: "⏳ Ubah Sedang Dikerjakan", callback_data: `wprog_${wl.id}` },
                { text: "🔄 Pindah ke Tugas", callback_data: `w2t_${wl.id}` },
              ],
              [{ text: "🗑️ Hapus", callback_data: `wdel_${wl.id}` }],
            ];

      await sendTelegramMessage(
        chatId,
        [
          header,
          `<i>Terdeteksi oleh ${badge}</i>`,
          ``,
          `📋 <b>Uraian:</b> ${escapeHtml(wl.activity_name)}`,
          `⏰ <b>Waktu:</b> ${escapeHtml(timeDisp)}`,
          wl.assigned_by ? `👤 <b>Dari:</b> ${escapeHtml(wl.assigned_by)}` : "",
          wl.output ? `📦 <b>Output:</b> ${escapeHtml(wl.output)}` : "",
          ``,
          `📸 <i>Reply pesan ini dengan foto/dokumen (atau caption <code>#${wl.id}</code>) untuk melampirkan bukti.</i>`,
        ]
          .filter(Boolean)
          .join("\n"),
        { inlineKeyboard: buttons }
      );
    } else {
      const lines = [
        `✅ <b>${created.length} Kegiatan Dicatat (${escapeHtml(status)})</b> <i>[${badge}]</i>`,
        ``,
      ];
      for (const wl of created) {
        lines.push(`• <b>#${wl.id}</b> ${escapeHtml(wl.activity_name)}`);
      }
      lines.push(``, `Ketik <code>/kegiatan</code> untuk melihat detail & kirim bukti.`);
      await sendTelegramMessage(chatId, lines.join("\n"));
    }
    return;
  }

  // Case 3 & 4: Task Deadline or To-Do List (single or multi-item!)
  const createdTasks = [];
  for (const item of result.items) {
    const task = await createTask({
      title: item.title,
      description: item.output,
      received_from: item.assigned_by,
      deadline: item.deadline_iso,
      priority: item.priority,
      status: "Pending",
      telegram_id: chatId,
      user_name: user.full_name,
    });
    await syncTaskToSheet(task).catch((e) => console.error("Sheet sync task error:", e));
    createdTasks.push(task);
  }

  if (createdTasks.length === 1) {
    const t = createdTasks[0];
    const header =
      result.intent === "task_deadline"
        ? `⏰ <b>Dicatat: Tugas & Deadline! (ID: #${t.id})</b>`
        : `📝 <b>Dicatat: Daftar Mau Dikerjakan! (ID: #${t.id})</b>`;

    await sendTelegramMessage(
      chatId,
      [
        header,
        `<i>Terdeteksi oleh ${badge}</i>`,
        ``,
        `📋 <b>Tugas:</b> ${escapeHtml(t.title)}`,
        `⏰ <b>Deadline:</b> ${escapeHtml(formatDeadlineId(t.deadline))}`,
        `⚡ <b>Prioritas:</b> ${escapeHtml(t.priority)}`,
        t.received_from ? `👤 <b>Dari:</b> ${escapeHtml(t.received_from)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      {
        inlineKeyboard: [
          [
            { text: "▶️ Mulai Kerjakan", callback_data: `tstart_${t.id}` },
            { text: "✅ Selesaikan", callback_data: `tdone_${t.id}` },
          ],
          [
            { text: "🔄 Pindah ke Laporan", callback_data: `t2w_${t.id}` },
            { text: "🗑️ Hapus", callback_data: `tdel_${t.id}` },
          ],
        ],
      }
    );
  } else {
    const lines = [
      `📝 <b>${createdTasks.length} Item Masuk Daftar Tugas!</b> <i>[${badge}]</i>`,
      ``,
    ];
    const keyboard: InlineButton[][] = [];
    for (const t of createdTasks) {
      const dl = t.deadline ? ` (⏰ ${formatDeadlineId(t.deadline)})` : "";
      lines.push(`• <b>#${t.id}</b> ${escapeHtml(t.title)}${escapeHtml(dl)}`);
      keyboard.push([
        { text: `▶️ Mulai #${t.id}`, callback_data: `tstart_${t.id}` },
        { text: `✅ Selesai #${t.id}`, callback_data: `tdone_${t.id}` },
      ]);
    }
    lines.push(``, `Ketik <code>/agenda</code> kapan saja untuk melihat seluruh tugas aktif.`);
    await sendTelegramMessage(chatId, lines.join("\n"), {
      inlineKeyboard: keyboard.slice(0, 6),
    });
  }
}

// ----------------- Photo / Document Evidence Handler -----------------

async function handleMediaMessage(chatId: string, user: UserRow, msg: TelegramMessage) {
  const todayStr = getTodayStr();
  const timePrefix = getNowParts().timePrefix;
  const caption = (msg.caption || "").trim();

  let fileId = "";
  let originalName = "";
  let fileType = "file";
  let mimeType = "application/octet-stream";

  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    fileId = largest.file_id;
    originalName = `foto_bukti_${timePrefix}.jpg`;
    fileType = "image";
    mimeType = "image/jpeg";
  } else if (msg.document) {
    fileId = msg.document.file_id;
    originalName = msg.document.file_name || `dokumen_${timePrefix}`;
    fileType = "document";
    mimeType = msg.document.mime_type || "application/octet-stream";
  }
  if (!fileId) return;

  // 1. Resolve target worklog via reply or STRICT #ID in caption (fixes "2 berkas" bug!)
  let targetWorklog = null;
  let cleanCaption = caption;

  const replyText = msg.reply_to_message?.text || msg.reply_to_message?.caption || "";
  if (replyText) {
    const m = /ID:\s*#?(\d+)/i.exec(replyText) || /#(\d+)/.exec(replyText);
    if (m) {
      const candidate = await getWorklog(Number.parseInt(m[1], 10));
      if (candidate && isOwner(candidate.telegram_id, chatId)) {
        targetWorklog = candidate;
      }
    }
  }

  if (!targetWorklog && caption) {
    const m = /#(\d+)\b/.exec(caption);
    if (m) {
      const candidate = await getWorklog(Number.parseInt(m[1], 10));
      if (candidate && isOwner(candidate.telegram_id, chatId)) {
        targetWorklog = candidate;
        cleanCaption = caption.replace(/#\d+\b/, "").trim();
      }
    }
  }

  // Download file from Telegram & upload to Google Drive
  const downloaded = await downloadTelegramFile(fileId);
  if (!downloaded) {
    await sendTelegramMessage(chatId, "❌ Gagal mengunduh file dari Telegram.");
    return;
  }

  const driveResult = await uploadFileToGoogleDrive({
    dateStr: todayStr,
    filename: originalName,
    buffer: downloaded.buffer,
    mimeType,
    userName: user.full_name,
  });

  const driveUrl = driveResult?.webViewLink || "";
  const driveFileId = driveResult?.fileId || "";

  // Case A: Linked to existing worklog
  if (targetWorklog) {
    await createEvidence({
      date: todayStr,
      filename: `${user.folder_name}/${todayStr}/${timePrefix}_${originalName}`,
      original_name: originalName,
      file_type: fileType,
      file_size: downloaded.buffer.length,
      caption: cleanCaption || `Bukti susulan: ${originalName}`,
      worklog_id: targetWorklog.id,
      telegram_id: chatId,
      user_name: user.full_name,
      drive_file_id: driveFileId,
      drive_url: driveUrl,
    });

    const combinedUrl = await consolidateWorklogDriveUrls(targetWorklog.id);
    const updatedWl = await getWorklog(targetWorklog.id);
    if (updatedWl) {
      await syncWorklogToSheet({ ...updatedWl, drive_url: combinedUrl }).catch((e) =>
        console.error("Sheet sync evidence error:", e)
      );
    }

    await sendTelegramMessage(
      chatId,
      [
        `📎 <b>Bukti Dukung Ditautkan! (ID: #${targetWorklog.id})</b>`,
        `📋 <b>Kegiatan:</b> ${escapeHtml(targetWorklog.activity_name)}`,
        `📄 <b>Berkas:</b> <code>${escapeHtml(originalName)}</code>`,
        driveUrl ? `☁️ <b>Google Drive:</b> <a href="${escapeHtml(driveUrl)}">Buka File</a>` : "⚠️ <i>Google Drive belum terhubung</i>",
      ].join("\n")
    );
    return;
  }

  // Case B: New worklog from media
  const parsed = caption ? parseNaturalFields(caption) : null;
  const activityName = parsed?.title || `Bukti dukung: ${originalName}`;
  const wl = await createWorklog({
    date: todayStr,
    activity_name: activityName,
    output: parsed?.output || "Terdokumentasi dalam berkas bukti",
    start_time: parsed?.start_time || getCurrentTimeStr(),
    end_time: parsed?.end_time || "",
    assigned_by: parsed?.assigned_by || "",
    status: "Selesai",
    drive_url: driveUrl,
    telegram_id: chatId,
    user_name: user.full_name,
  });

  const ev = await createEvidence({
    date: todayStr,
    filename: `${user.folder_name}/${todayStr}/${timePrefix}_${originalName}`,
    original_name: originalName,
    file_type: fileType,
    file_size: downloaded.buffer.length,
    caption,
    worklog_id: wl.id,
    telegram_id: chatId,
    user_name: user.full_name,
    drive_file_id: driveFileId,
    drive_url: driveUrl,
  });

  await syncWorklogToSheet(wl).catch((e) => console.error("Sheet sync media error:", e));

  // Offer inline buttons to link to earlier worklogs today
  const todayLogs = await getWorklogsByDate(todayStr, {
    telegram_id: chatId,
    user_name: user.full_name,
  });
  const priorLogs = todayLogs.filter((l) => l.id !== wl.id).slice(-3);
  const keyboard: InlineButton[][] = [];
  if (priorLogs.length > 0) {
    for (const l of priorLogs) {
      const label =
        l.activity_name.length > 26
          ? l.activity_name.slice(0, 26) + "..."
          : l.activity_name;
      keyboard.push([
        { text: `📎 Gabung ke #${l.id} ${label}`, callback_data: `linkev_${ev.id}_${l.id}` },
      ]);
    }
    keyboard.push([
      { text: "➕ Tetap Kegiatan Baru", callback_data: `linkev_keep_${ev.id}` },
    ]);
  }

  await sendTelegramMessage(
    chatId,
    [
      `📁 <b>Bukti Dukung Disimpan! (ID: #${wl.id})</b>`,
      `📄 <b>File:</b> <code>${escapeHtml(originalName)}</code>`,
      `📋 <b>Aktivitas:</b> ${escapeHtml(wl.activity_name)}`,
      driveUrl ? `☁️ <b>Google Drive:</b> <a href="${escapeHtml(driveUrl)}">Buka File</a>` : "⚠️ <i>Google Drive belum terhubung</i>",
      keyboard.length > 0 ? `\n🔗 <i>Ingin menggabungkan bukti ini ke kegiatan tadi?</i>` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    { inlineKeyboard: keyboard }
  );
}

// ----------------- Callback Query Handler -----------------

async function handleCallbackQuery(cb: TelegramCallbackQuery) {
  await tgApi("answerCallbackQuery", { callback_query_id: cb.id });
  const data = cb.data || "";
  const chatId = String(cb.message?.chat.id || cb.from.id);
  const msgId = cb.message?.message_id;
  if (!msgId) return;

  const user = await getOrCreateUser(
    chatId,
    getFullName(cb.from, chatId),
    cb.from.username || ""
  );

  // Task actions
  if (data.startsWith("tstart_")) {
    const id = Number.parseInt(data.slice(7), 10);
    const t = await getTask(id);
    if (!t || !isOwner(t.telegram_id, chatId)) {
      await editTelegramMessage(chatId, msgId, "❌ Tugas tidak ditemukan atau bukan milik Anda.");
      return;
    }
    const updated = await updateTask(id, { status: "In Progress" });
    if (updated) await syncTaskToSheet(updated).catch(() => {});
    await editTelegramMessage(
      chatId,
      msgId,
      `🔵 <b>Tugas #${id} Sedang Dikerjakan!</b>\n📌 ${escapeHtml(t.title)}`,
      [[{ text: `✅ Selesaikan #${id}`, callback_data: `tdone_${id}` }]]
    );
    return;
  }

  if (data.startsWith("tdone_")) {
    const id = Number.parseInt(data.slice(6), 10);
    const t = await getTask(id);
    if (!t || !isOwner(t.telegram_id, chatId)) {
      await editTelegramMessage(chatId, msgId, "❌ Tugas tidak ditemukan atau bukan milik Anda.");
      return;
    }
    const res = await completeTaskAndCreateWorklog(id, user.full_name, chatId);
    if (!res) return;
    await Promise.allSettled([
      syncTaskToSheet(res.task),
      syncWorklogToSheet(res.worklog),
    ]);
    await editTelegramMessage(
      chatId,
      msgId,
      [
        `🎉 <b>Tugas #${id} Selesai!</b>`,
        `📌 ${escapeHtml(res.task.title)}`,
        `✅ Otomatis tercatat ke <b>Laporan Harian #${res.worklog.id}</b>.`,
        `📸 <i>Reply pesan ini dengan foto/dokumen (atau caption <code>#${res.worklog.id}</code>) untuk bukti dukung.</i>`,
      ].join("\n")
    );
    return;
  }

  if (data.startsWith("tdel_")) {
    const id = Number.parseInt(data.slice(5), 10);
    const t = await getTask(id);
    if (!t || !isOwner(t.telegram_id, chatId)) return;
    await deleteTask(id);
    await editTelegramMessage(chatId, msgId, `🗑️ Tugas <b>#${id}</b> (${escapeHtml(t.title)}) telah dihapus.`);
    return;
  }

  if (data.startsWith("t2w_")) {
    const id = Number.parseInt(data.slice(4), 10);
    const t = await getTask(id);
    if (!t || !isOwner(t.telegram_id, chatId)) return;
    const wl = await moveTaskToWorklog(id, "Selesai");
    if (wl) {
      await syncWorklogToSheet(wl).catch(() => {});
      await editTelegramMessage(
        chatId,
        msgId,
        `🔄 <b>Dipindahkan ke Laporan Kerja Selesai! (ID: #${wl.id})</b>\n📋 ${escapeHtml(wl.activity_name)}`
      );
    }
    return;
  }

  // Worklog actions
  if (data.startsWith("wfinish_")) {
    const id = Number.parseInt(data.slice(8), 10);
    const wl = await getWorklog(id);
    if (!wl || !isOwner(wl.telegram_id, chatId)) return;
    const updated = await updateWorklog(id, {
      status: "Selesai",
      end_time: wl.end_time || getCurrentTimeStr(),
    });
    if (updated) await syncWorklogToSheet(updated).catch(() => {});
    await editTelegramMessage(
      chatId,
      msgId,
      `✅ <b>Kegiatan #${id} Ditandai Selesai!</b>\n📋 ${escapeHtml(wl.activity_name)}\n⏰ Selesai pukul ${escapeHtml(updated?.end_time || getCurrentTimeStr())}`
    );
    return;
  }

  if (data.startsWith("wprog_")) {
    const id = Number.parseInt(data.slice(6), 10);
    const wl = await getWorklog(id);
    if (!wl || !isOwner(wl.telegram_id, chatId)) return;
    const updated = await updateWorklog(id, { status: "Sedang Dikerjakan" });
    if (updated) await syncWorklogToSheet(updated).catch(() => {});
    await editTelegramMessage(
      chatId,
      msgId,
      `⏳ <b>Status Diubah ke Sedang Dikerjakan (#${id})</b>\n📋 ${escapeHtml(wl.activity_name)}`,
      [[{ text: "✅ Tandai Selesai", callback_data: `wfinish_${id}` }]]
    );
    return;
  }

  if (data.startsWith("w2t_")) {
    const id = Number.parseInt(data.slice(4), 10);
    const wl = await getWorklog(id);
    if (!wl || !isOwner(wl.telegram_id, chatId)) return;
    const task = await moveWorklogToTask(id);
    if (task) {
      await syncTaskToSheet(task).catch(() => {});
      await editTelegramMessage(
        chatId,
        msgId,
        `🔄 <b>Dipindahkan ke Daftar Tugas! (ID: #${task.id})</b>\n📌 ${escapeHtml(task.title)}`,
        [[{ text: "✅ Selesaikan", callback_data: `tdone_${task.id}` }]]
      );
    }
    return;
  }

  if (data.startsWith("wdel_")) {
    const id = Number.parseInt(data.slice(5), 10);
    const wl = await getWorklog(id);
    if (!wl || !isOwner(wl.telegram_id, chatId)) return;
    await deleteWorklog(id);
    await editTelegramMessage(chatId, msgId, `🗑️ Laporan kerja <b>#${id}</b> (${escapeHtml(wl.activity_name)}) telah dihapus.`);
    return;
  }

  // Link evidence
  if (data.startsWith("linkev_")) {
    const parts = data.split("_");
    if (parts[1] === "keep") {
      await editTelegramMessage(chatId, msgId, "✅ Berkas bukti tetap tersimpan sebagai kegiatan mandiri.");
      return;
    }
    const evId = Number.parseInt(parts[1], 10);
    const targetLogId = Number.parseInt(parts[2], 10);
    const ev = await getEvidence(evId);
    const target = await getWorklog(targetLogId);
    if (!ev || !target || !isOwner(target.telegram_id, chatId)) {
      await editTelegramMessage(chatId, msgId, "❌ Data bukti atau kegiatan tidak ditemukan.");
      return;
    }
    const oldLogId = ev.worklog_id;
    await updateEvidenceWorklog(evId, targetLogId);
    const combined = await consolidateWorklogDriveUrls(targetLogId);
    const updatedTarget = await getWorklog(targetLogId);
    if (updatedTarget) {
      await syncWorklogToSheet({ ...updatedTarget, drive_url: combined }).catch(() => {});
    }
    if (oldLogId && oldLogId !== targetLogId) {
      await deleteWorklog(oldLogId);
    }
    await editTelegramMessage(
      chatId,
      msgId,
      `✅ <b>Bukti Digabungkan!</b>\n📄 <code>${escapeHtml(ev.original_name)}</code> → <b>#${targetLogId} ${escapeHtml(target.activity_name)}</b>`
    );
    return;
  }

  // Rekap format/date switch
  if (data.startsWith("rekap_")) {
    const parts = data.split("_");
    if (parts.length >= 3) {
      const dateStr = parts[1];
      const fmt = (parts[2] as "ekinerja" | "ringkas" | "tabel") || "ekinerja";
      await handleRekap(chatId, user, dateStr, fmt, msgId);
    }
  }
}

// ----------------- Main Webhook Entry Point -----------------

export async function processTelegramUpdate(update: TelegramUpdate): Promise<void> {
  if (update.callback_query) {
    await handleCallbackQuery(update.callback_query);
    return;
  }

  const msg = update.message;
  if (!msg) return;

  const chatId = String(msg.chat.id);
  const user = await getOrCreateUser(
    chatId,
    getFullName(msg.from, chatId),
    msg.from?.username || ""
  );

  if (msg.photo || msg.document) {
    await handleMediaMessage(chatId, user, msg);
    return;
  }

  const text = (msg.text || "").trim();
  if (!text) return;

  if (text.startsWith("/")) {
    const [rawCmd, ...rest] = text.split(/\s+/);
    const cmd = rawCmd.split("@")[0].toLowerCase();
    const argsText = rest.join(" ").trim();

    switch (cmd) {
      case "/start":
        await handleStart(chatId, user);
        return;
      case "/help":
        await handleHelp(chatId);
        return;
      case "/agenda":
      case "/todolist":
        await handleAgenda(chatId, user);
        return;
      case "/kegiatan":
      case "/aktivitas":
        await handleListKegiatan(chatId, user, rest);
        return;
      case "/tugas":
        await handleManualTaskCommand(chatId, user, argsText);
        return;
      case "/lapor":
        await handleManualLaporCommand(chatId, user, argsText);
        return;
      case "/selesai":
        await handleCompleteTaskCommand(chatId, user, rest);
        return;
      case "/cari":
      case "/search":
        await handleSearch(chatId, user, argsText);
        return;
      case "/rekap": {
        const dateStr = rest[0] ? parseDateInput(rest[0]) : getTodayStr();
        const fmtArg = (rest[1] || "ekinerja").toLowerCase();
        const fmt =
          fmtArg === "ringkas" || fmtArg === "wa"
            ? "ringkas"
            : fmtArg === "tabel" || fmtArg === "table"
              ? "tabel"
              : "ekinerja";
        await handleRekap(chatId, user, dateStr, fmt);
        return;
      }
      default:
        await sendTelegramMessage(
          chatId,
          `Perintah <code>${escapeHtml(cmd)}</code> tidak dikenal. Ketik <code>/help</code> untuk melihat daftar perintah.`
        );
        return;
    }
  }

  await handleFreeText(chatId, user, text);
}
