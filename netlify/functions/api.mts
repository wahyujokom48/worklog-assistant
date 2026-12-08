import type { Config, Context } from "@netlify/functions";
import crypto from "node:crypto";
import JSZip from "jszip";
import {
  createSessionToken,
  isAuthEnabled,
  isRequestAuthenticated,
  makeClearCookieHeader,
  makeSessionCookieHeader,
  parseCookie,
  verifyPassword,
} from "../../src/lib/auth.js";
import { classifyMessage } from "../../src/lib/classifier.js";
import {
  completeTaskAndCreateWorklog,
  consolidateWorklogDriveUrls,
  createEvidence,
  createTask,
  createWorklog,
  deleteEvidence,
  deleteTask,
  deleteUser,
  deleteWorklog,
  getAllUsers,
  getEvidencesByDate,
  getOrCreateUser,
  getSetting,
  getTask,
  getTasks,
  getWorklog,
  getWorklogsByDate,
  setSetting,
  updateEvidenceWorklog,
  updateTask,
  updateWorklog,
} from "../../src/lib/db.js";
import { getDashboardUrl, getEnv } from "../../src/lib/env.js";
import { generateDailyTextSummary, generateExcelBuffer } from "../../src/lib/export.js";
import {
  buildGoogleAuthUrl,
  ensureSheetsInitialized,
  exchangeCodeForTokens,
  getGoogleConfig,
  isGoogleConfigured,
  syncTaskToSheet,
  syncWorklogToSheet,
  testGoogleConnection,
  uploadFileToGoogleDrive,
} from "../../src/lib/google-cloud.js";
import {
  getBotToken,
  getTelegramWebhookInfo,
  registerTelegramWebhook,
  sendTelegramMessage,
} from "../../src/lib/telegram.js";
import {
  formatDateId,
  getCurrentTimeStr,
  getNowParts,
  getTodayStr,
} from "../../src/lib/time.js";

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function getOrigin(req: Request): string {
  const url = new URL(req.url);
  const raw = getEnv("DASHBOARD_URL") || url.origin || getEnv("URL");
  return raw.replace(/\/+$/, "");
}

export default async (req: Request, _context: Context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method.toUpperCase();

  try {
    // ----------------- Public Auth & OAuth Callback Routes -----------------

    if (path === "/api/auth/status" && method === "GET") {
      return json({
        auth_enabled: isAuthEnabled(),
        authenticated: isRequestAuthenticated(req),
      });
    }

    if (path === "/api/auth/login" && method === "POST") {
      const body = (await req.json()) as { password?: string };
      if (!verifyPassword(body.password || "")) {
        return json({ success: false, error: "Password salah." }, 401);
      }
      const token = createSessionToken();
      return json(
        { success: true },
        200,
        { "set-cookie": makeSessionCookieHeader(token, req) }
      );
    }

    if (path === "/api/auth/logout" && method === "POST") {
      return json(
        { success: true },
        200,
        { "set-cookie": makeClearCookieHeader(req) }
      );
    }

    if (path === "/api/google/oauth-callback" && method === "GET") {
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");
      const state = url.searchParams.get("state") || "";
      const savedState = parseCookie(req, "google_oauth_state") || "";

      if (error) {
        return new Response(
          `<html><body style="font-family:sans-serif;padding:32px;max-width:640px;margin:auto"><h2>Otorisasi Google Dibatalkan</h2><p>${error}</p><a href="/">Kembali ke Dashboard</a></body></html>`,
          { status: 400, headers: { "content-type": "text/html; charset=utf-8" } }
        );
      }
      if (!code || (savedState && state !== savedState)) {
        return new Response(
          `<html><body style="font-family:sans-serif;padding:32px;max-width:640px;margin:auto"><h2>OAuth State Tidak Valid</h2><p>Silakan ulangi dari Dashboard.</p><a href="/">Kembali ke Dashboard</a></body></html>`,
          { status: 400, headers: { "content-type": "text/html; charset=utf-8" } }
        );
      }

      const redirectUri = `${getOrigin(req)}/api/google/oauth-callback`;
      const tokens = await exchangeCodeForTokens(code, redirectUri);
      const refreshToken = tokens.refresh_token || "";

      const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Google OAuth2 Berhasil</title>
<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;padding:32px 16px}.card{max-width:640px;margin:auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;box-shadow:0 4px 12px rgba(0,0,0,.05)}code{display:block;background:#0f172a;color:#38bdf8;padding:12px;border-radius:10px;word-break:break-all;font-size:13px;margin:12px 0}button,a.btn{display:inline-block;background:#2563eb;color:#fff;border:none;padding:10px 16px;border-radius:8px;font-weight:600;text-decoration:none;cursor:pointer;font-size:13px;margin-right:8px}</style>
</head><body><div class="card">
<h2>✅ Otorisasi Google Berhasil!</h2>
<p>Salin <b>Refresh Token</b> di bawah ini lalu simpan ke <b>Netlify Dashboard → Environment Variables</b> dengan nama key <code>GOOGLE_REFRESH_TOKEN</code>, kemudian lakukan <b>Redeploy</b>:</p>
<code id="rt">${refreshToken || "(Google tidak mengirim refresh_token baru — hapus akses app di myaccount.google.com/permissions lalu ulangi)"}</code>
<button onclick="navigator.clipboard.writeText(document.getElementById('rt').textContent);this.textContent='Tersalin!'">Salin Refresh Token</button>
<a class="btn" style="background:#0f172a" href="/?tab=settings">Kembali ke Dashboard</a>
</div></body></html>`;

      return new Response(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": "google_oauth_state=; Path=/; HttpOnly; Max-Age=0",
        },
      });
    }

    // ----------------- Auth Gate for All Protected APIs -----------------

    if (!isRequestAuthenticated(req)) {
      return json({ error: "Silakan login terlebih dahulu." }, 401);
    }

    // ----------------- Stats -----------------

    if (path === "/api/stats" && method === "GET") {
      const todayStr = getTodayStr();
      const googleReady = isGoogleConfigured();
      const botToken = await getBotToken();

      if (!googleReady) {
        return json({
          today_date: todayStr,
          today_formatted: formatDateId(todayStr),
          total_active_tasks: 0,
          tasks_due_today: 0,
          today_worklogs_count: 0,
          today_in_progress_count: 0,
          today_evidences_count: 0,
          bot_configured: Boolean(botToken),
          gemini_configured: Boolean(getEnv("GEMINI_API_KEY")),
          google_configured: false,
          auth_enabled: isAuthEnabled(),
          dashboard_url: getDashboardUrl(),
        });
      }

      const [activeTasks, todayWorklogs, todayEvidences] = await Promise.all([
        getTasks({ activeOnly: true }),
        getWorklogsByDate(todayStr),
        getEvidencesByDate(todayStr),
      ]);

      const dueToday = activeTasks.filter(
        (t) => t.deadline && t.deadline.startsWith(todayStr)
      );
      const inProgressWorklogs = todayWorklogs.filter(
        (w) => w.status === "Sedang Dikerjakan"
      );

      return json({
        today_date: todayStr,
        today_formatted: formatDateId(todayStr),
        total_active_tasks: activeTasks.length,
        tasks_due_today: dueToday.length,
        today_worklogs_count: todayWorklogs.length,
        today_in_progress_count: inProgressWorklogs.length,
        today_evidences_count: todayEvidences.length,
        bot_configured: Boolean(botToken),
        gemini_configured: Boolean(getEnv("GEMINI_API_KEY")),
        google_configured: true,
        auth_enabled: isAuthEnabled(),
        dashboard_url: getDashboardUrl(),
      });
    }

    // ----------------- Users -----------------

    if (path === "/api/users" && method === "GET") {
      if (!isGoogleConfigured()) return json([]);
      return json(await getAllUsers());
    }

    if (path === "/api/users" && method === "POST") {
      const body = (await req.json()) as {
        full_name?: string;
        telegram_id?: string;
        username?: string;
      };
      const fullName = (body.full_name || "").trim();
      if (!fullName) return json({ error: "Nama pegawai tidak boleh kosong." }, 400);
      const tgId = (body.telegram_id || "").trim() || `manual_${Date.now()}`;
      const user = await getOrCreateUser(tgId, fullName, body.username || "");
      return json({ success: true, user }, 201);
    }

    const userIdMatch = /^\/api\/users\/(\d+)$/.exec(path);
    if (userIdMatch && method === "DELETE") {
      await deleteUser(Number.parseInt(userIdMatch[1], 10));
      return json({ success: true });
    }

    // ----------------- Tasks -----------------

    if (path === "/api/tasks" && method === "GET") {
      if (!isGoogleConfigured()) return json([]);
      const status = url.searchParams.get("status");
      const userName = url.searchParams.get("user_name");
      const activeOnly = status === "Active";
      const tasks = await getTasks({
        status: activeOnly ? null : status,
        activeOnly,
        user_name: userName,
      });
      return json(tasks);
    }

    if (path === "/api/tasks" && method === "POST") {
      const body = (await req.json()) as {
        title?: string;
        description?: string;
        received_from?: string;
        received_at?: string;
        deadline?: string | null;
        priority?: string;
        user_name?: string;
        telegram_id?: string;
      };
      if (!body.title?.trim()) return json({ error: "Judul tugas wajib diisi." }, 400);

      const task = await createTask({
        title: body.title,
        description: body.description,
        received_from: body.received_from,
        received_at: body.received_at || null,
        deadline: body.deadline || null,
        priority: body.priority || "Sedang",
        user_name: body.user_name || "Umum",
        telegram_id: body.telegram_id || "",
      });
      await syncTaskToSheet(task).catch((e) => console.error("Sheet sync task error:", e));
      return json({ success: true, task_id: task.id, task }, 201);
    }

    const taskStatusMatch = /^\/api\/tasks\/(\d+)\/status$/.exec(path);
    if (taskStatusMatch && method === "PATCH") {
      const taskId = Number.parseInt(taskStatusMatch[1], 10);
      const body = (await req.json()) as { status?: string };
      if (!body.status) return json({ error: "Status wajib diisi." }, 400);

      if (body.status === "Selesai") {
        const res = await completeTaskAndCreateWorklog(taskId);
        if (!res) return json({ error: "Tugas tidak ditemukan." }, 404);
        await Promise.allSettled([
          syncTaskToSheet(res.task),
          syncWorklogToSheet(res.worklog),
        ]);
        return json({
          success: true,
          completed: true,
          worklog_id: res.worklog.id,
          message: `Tugas #${taskId} selesai & otomatis dicatat ke Laporan Harian (#${res.worklog.id})`,
        });
      }

      const updated = await updateTask(taskId, { status: body.status });
      if (!updated) return json({ error: "Tugas tidak ditemukan." }, 404);
      await syncTaskToSheet(updated).catch(() => {});
      return json({ success: true, task: updated });
    }

    const taskIdMatch = /^\/api\/tasks\/(\d+)$/.exec(path);
    if (taskIdMatch) {
      const taskId = Number.parseInt(taskIdMatch[1], 10);
      if (method === "PATCH" || method === "PUT") {
        const body = (await req.json()) as Partial<{
          title: string;
          description: string;
          received_from: string;
          deadline: string | null;
          priority: string;
          status: string;
          user_name: string;
        }>;
        const updated = await updateTask(taskId, body);
        if (!updated) return json({ error: "Tugas tidak ditemukan." }, 404);
        await syncTaskToSheet(updated).catch(() => {});
        return json({ success: true, task: updated });
      }
      if (method === "DELETE") {
        await deleteTask(taskId);
        return json({ success: true });
      }
    }

    // ----------------- Worklogs -----------------

    if (path === "/api/worklogs" && method === "GET") {
      const targetDate = url.searchParams.get("date") || getTodayStr();
      const userName = url.searchParams.get("user_name");
      const worklogs = isGoogleConfigured()
        ? await getWorklogsByDate(targetDate, { user_name: userName })
        : [];
      return json({
        date: targetDate,
        date_formatted: formatDateId(targetDate),
        user_name: userName,
        worklogs,
      });
    }

    if (path === "/api/worklogs" && method === "POST") {
      const body = (await req.json()) as {
        date?: string;
        activity_name?: string;
        output?: string;
        start_time?: string;
        end_time?: string;
        assigned_by?: string;
        status?: string;
        obstacles?: string;
        task_id?: number | null;
        user_name?: string;
        telegram_id?: string;
      };
      if (!body.activity_name?.trim()) {
        return json({ error: "Uraian kegiatan wajib diisi." }, 400);
      }
      const wl = await createWorklog({
        date: body.date || getTodayStr(),
        activity_name: body.activity_name,
        output: body.output,
        start_time: body.start_time,
        end_time: body.end_time,
        assigned_by: body.assigned_by,
        status: body.status || "Selesai",
        obstacles: body.obstacles,
        task_id: body.task_id ?? null,
        user_name: body.user_name || "Umum",
        telegram_id: body.telegram_id || "",
      });
      await syncWorklogToSheet(wl).catch((e) => console.error("Sheet sync worklog error:", e));
      return json({ success: true, worklog_id: wl.id, worklog: wl }, 201);
    }

    const worklogIdMatch = /^\/api\/worklogs\/(\d+)$/.exec(path);
    if (worklogIdMatch) {
      const logId = Number.parseInt(worklogIdMatch[1], 10);
      if (method === "PATCH" || method === "PUT") {
        const body = (await req.json()) as Partial<{
          date: string;
          start_time: string;
          end_time: string;
          activity_name: string;
          output: string;
          assigned_by: string;
          status: string;
          obstacles: string;
          user_name: string;
        }>;
        const updated = await updateWorklog(logId, body);
        if (!updated) return json({ error: "Catatan kerja tidak ditemukan." }, 404);
        await syncWorklogToSheet(updated).catch(() => {});
        return json({ success: true, worklog: updated });
      }
      if (method === "DELETE") {
        await deleteWorklog(logId);
        return json({ success: true });
      }
    }

    // ----------------- Evidence Upload & Management -----------------

    if (path === "/api/upload-evidence" && method === "POST") {
      const formData = await req.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return json({ error: "File bukti wajib diunggah." }, 400);
      }

      const targetDate = String(formData.get("date") || getTodayStr());
      const caption = String(formData.get("caption") || "").trim();
      const userName = String(formData.get("user_name") || "Umum").trim() || "Umum";
      const rawWlId = formData.get("worklog_id");
      const providedWlId = rawWlId ? Number.parseInt(String(rawWlId), 10) : null;

      const buffer = new Uint8Array(await file.arrayBuffer());
      const timePrefix = getNowParts().timePrefix;
      const cleanUser = userName.replace(/[^\w.-]/g, "_").replace(/^_+|_+$/g, "") || "Umum";
      const fileType = file.type.startsWith("image/") ? "image" : "document";

      const driveRes = await uploadFileToGoogleDrive({
        dateStr: targetDate,
        filename: file.name,
        buffer,
        mimeType: file.type || "application/octet-stream",
        userName,
      });

      const driveUrl = driveRes?.webViewLink || "";
      const driveFileId = driveRes?.fileId || "";

      let assignedWlId = providedWlId;
      if (!assignedWlId) {
        const wl = await createWorklog({
          date: targetDate,
          activity_name: caption || `Bukti dukung: ${file.name}`,
          output: "Terlampir berkas bukti digital",
          start_time: getCurrentTimeStr(),
          status: "Selesai",
          drive_url: driveUrl,
          user_name: userName,
        });
        assignedWlId = wl.id;
      }

      const ev = await createEvidence({
        date: targetDate,
        filename: `${cleanUser}/${targetDate}/${timePrefix}_${file.name}`,
        original_name: file.name,
        file_type: fileType,
        file_size: buffer.length,
        caption,
        worklog_id: assignedWlId,
        user_name: userName,
        drive_file_id: driveFileId,
        drive_url: driveUrl,
      });

      const combinedUrl = await consolidateWorklogDriveUrls(assignedWlId);
      const updatedWl = await getWorklog(assignedWlId);
      if (updatedWl) {
        await syncWorklogToSheet({ ...updatedWl, drive_url: combinedUrl }).catch(() => {});
      }

      return json(
        {
          success: true,
          evidence_id: ev.id,
          worklog_id: assignedWlId,
          filename: file.name,
          drive_url: driveUrl,
        },
        201
      );
    }

    const evLinkMatch = /^\/api\/evidences\/(\d+)\/link$/.exec(path);
    if (evLinkMatch && method === "PATCH") {
      const evId = Number.parseInt(evLinkMatch[1], 10);
      const body = (await req.json()) as { worklog_id?: number };
      if (!body.worklog_id) return json({ error: "worklog_id wajib diisi." }, 400);
      await updateEvidenceWorklog(evId, body.worklog_id);
      const combinedUrl = await consolidateWorklogDriveUrls(body.worklog_id);
      const target = await getWorklog(body.worklog_id);
      if (target) await syncWorklogToSheet({ ...target, drive_url: combinedUrl }).catch(() => {});
      return json({ success: true, combined_drive_url: combinedUrl });
    }

    const evIdMatch = /^\/api\/evidences\/(\d+)$/.exec(path);
    if (evIdMatch && method === "DELETE") {
      await deleteEvidence(Number.parseInt(evIdMatch[1], 10));
      return json({ success: true });
    }

    // ----------------- Export Endpoints -----------------

    if (path === "/api/export/summary" && method === "GET") {
      const dateStr = url.searchParams.get("date") || getTodayStr();
      const fmt = (url.searchParams.get("format") || "ekinerja") as
        | "ekinerja"
        | "ringkas"
        | "tabel";
      const userName = url.searchParams.get("user_name");
      const logs = isGoogleConfigured()
        ? await getWorklogsByDate(dateStr, { user_name: userName })
        : [];
      const summary = generateDailyTextSummary(dateStr, logs, fmt, userName);
      return json({ date: dateStr, format: fmt, user_name: userName, summary });
    }

    if (path === "/api/export/excel" && method === "GET") {
      const dateStr = url.searchParams.get("date") || getTodayStr();
      const userName = url.searchParams.get("user_name");
      const logs = await getWorklogsByDate(dateStr, { user_name: userName });
      const excelBytes = await generateExcelBuffer(dateStr, logs, userName);
      const tag = userName ? `_${userName.replace(/[^\w.-]/g, "_")}` : "";
      const filename = `Rekap_Laporan_Kerja${tag}_${dateStr}.xlsx`;
      return new Response(Buffer.from(excelBytes), {
        status: 200,
        headers: {
          "content-type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    if (path === "/api/export/zip" && method === "GET") {
      const dateStr = url.searchParams.get("date") || getTodayStr();
      const userName = url.searchParams.get("user_name");
      const logs = await getWorklogsByDate(dateStr, { user_name: userName });
      const evidences = await getEvidencesByDate(dateStr, { user_name: userName });

      const zip = new JSZip();
      const tag = userName ? `${userName.replace(/[^\w.-]/g, "_")}_` : "";
      zip.file(
        `rekap_pekerjaan_${tag}${dateStr}.txt`,
        generateDailyTextSummary(dateStr, logs, "ekinerja", userName)
      );
      zip.file(
        `rekap_pekerjaan_${tag}${dateStr}.xlsx`,
        await generateExcelBuffer(dateStr, logs, userName)
      );

      const driveLinks = evidences
        .map((e, i) => `${i + 1}. [${e.user_name}] ${e.original_name} -> ${e.drive_url || "(tidak ada link Drive)"}`)
        .join("\n");
      zip.file(
        `daftar_link_bukti_drive_${dateStr}.txt`,
        driveLinks || "Belum ada bukti dukung pada tanggal ini."
      );

      const zipBytes = await zip.generateAsync({ type: "uint8array" });
      return new Response(Buffer.from(zipBytes), {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="Paket_Laporan_${tag}${dateStr}.zip"`,
        },
      });
    }

    // ----------------- Settings, Telegram Webhook, Google OAuth2, AI Test -----------------

    if (path === "/api/settings" && method === "GET") {
      const [gCfg, botToken, chatId, webhookInfo] = await Promise.all([
        getGoogleConfig(),
        getBotToken(),
        getSetting("telegram_chat_id", getEnv("TELEGRAM_CHAT_ID")),
        getTelegramWebhookInfo(),
      ]);

      return json({
        telegram_bot_configured: Boolean(botToken),
        telegram_chat_id: chatId,
        telegram_webhook_url: (webhookInfo?.url as string) || "",
        telegram_pending_updates: (webhookInfo?.pending_update_count as number) || 0,
        gemini_configured: Boolean(getEnv("GEMINI_API_KEY")),
        gemini_model: getEnv("GEMINI_MODEL", "gemini-3.5-flash-lite"),
        google_client_configured: Boolean(gCfg.clientId && gCfg.clientSecret),
        google_connected: Boolean(gCfg.refreshToken),
        google_spreadsheet_id: gCfg.spreadsheetId,
        google_drive_folder_id: gCfg.driveFolderId,
        auth_enabled: isAuthEnabled(),
        dashboard_url: getDashboardUrl(),
        oauth_redirect_uri: `${getOrigin(req)}/api/google/oauth-callback`,
      });
    }

    if (path === "/api/settings" && method === "POST") {
      const body = (await req.json()) as {
        telegram_chat_id?: string;
        google_spreadsheet_id?: string;
        google_drive_folder_id?: string;
      };
      if (body.telegram_chat_id !== undefined) {
        await setSetting("telegram_chat_id", body.telegram_chat_id.trim());
      }
      if (body.google_spreadsheet_id !== undefined) {
        await setSetting("google_spreadsheet_id", body.google_spreadsheet_id.trim());
      }
      if (body.google_drive_folder_id !== undefined) {
        await setSetting("google_drive_folder_id", body.google_drive_folder_id.trim());
      }
      return json({ success: true, message: "Pengaturan berhasil disimpan." });
    }

    if (path === "/api/telegram/setup-webhook" && method === "POST") {
      const origin = getOrigin(req);
      if (!origin.startsWith("https://")) {
        return json(
          {
            ok: false,
            description:
              "Telegram Webhook wajib menggunakan HTTPS. Deploy ke Netlify terlebih dahulu lalu klik tombol ini dari URL HTTPS Netlify Anda.",
          },
          400
        );
      }
      const webhookUrl = `${origin}/api/telegram/webhook`;
      const secret = getEnv("TELEGRAM_WEBHOOK_SECRET");
      const res = await registerTelegramWebhook(webhookUrl, secret || undefined);
      return json({ ...res, webhook_url: webhookUrl });
    }

    if (path === "/api/test-reminder" && method === "POST") {
      const chatId =
        (await getSetting("telegram_chat_id", "")) || getEnv("TELEGRAM_CHAT_ID");
      if (!chatId) {
        return json({ success: false, error: "TELEGRAM_CHAT_ID belum diisi." }, 400);
      }
      await sendTelegramMessage(
        chatId,
        `🔔 <b>Uji Coba Notifikasi WorkLog Assistant (Netlify 24/7)</b>\n\nBot Telegram berhasil terhubung dengan Dashboard Cloud Anda!`
      );
      return json({ success: true, message: "Pesan uji coba terkirim ke Telegram." });
    }

    if (path === "/api/google/auth-url" && method === "GET") {
      const state = crypto.randomBytes(16).toString("hex");
      const redirectUri = `${getOrigin(req)}/api/google/oauth-callback`;
      const authUrl = buildGoogleAuthUrl(redirectUri, state);
      const isHttps = req.url.startsWith("https://");
      const stateCookie = `google_oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? "; Secure" : ""}`;
      return json({ auth_url: authUrl, redirect_uri: redirectUri }, 200, {
        "set-cookie": stateCookie,
      });
    }

    if (path === "/api/google/test" && method === "POST") {
      const result = await testGoogleConnection();
      return json(result, result.ok ? 200 : 400);
    }

    if (path === "/api/ai/test" && method === "POST") {
      const body = (await req.json()) as { text?: string };
      if (!body.text?.trim()) return json({ error: "Teks uji coba wajib diisi." }, 400);
      const result = await classifyMessage(body.text);
      return json(result);
    }

    return json({ error: `Endpoint tidak ditemukan: ${method} ${path}` }, 404);
  } catch (err) {
    console.error(`API error on ${method} ${path}:`, err);
    return json(
      { error: err instanceof Error ? err.message : "Terjadi kesalahan server." },
      500
    );
  }
};

export const config: Config = {
  path: "/api/*",
  excludedPath: ["/api/telegram/webhook"],
};
