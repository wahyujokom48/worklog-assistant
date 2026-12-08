import os
import re
import html
import logging
from typing import Optional
from datetime import datetime, timedelta
from pathlib import Path
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import (
    Application, CommandHandler, MessageHandler, CallbackQueryHandler,
    ContextTypes, filters
)
from app.config import TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, STORAGE_DIR
from app.db import (
    create_task, get_tasks, update_task_status, get_task,
    create_worklog, create_evidence, get_worklogs_by_date, get_worklog, delete_worklog,
    get_evidence, update_evidence_worklog,
    set_setting, get_setting, update_evidence_drive_url, update_worklog_drive_url,
    get_or_create_user, get_all_users, get_user_by_telegram_id,
    complete_task_and_create_worklog, consolidate_worklog_drive_urls, get_evidence_urls_for_worklog
)
from app.google_sync import (
    sync_task_to_google, sync_worklog_to_google, upload_evidence_to_google_drive,
    update_task_status_in_google, update_worklog_evidence_in_google
)
from app.export_service import generate_daily_text_summary, format_date_id

logger = logging.getLogger(__name__)

def _format_hhmm(hour_str: str, minute_str: Optional[str] = None, period: Optional[str] = None) -> str:
    """Format jam & menit ke HH:MM dengan dukungan keterangan pagi/siang/sore/malam."""
    h = int(hour_str)
    m = int(minute_str) if minute_str else 0
    p = (period or "").lower().strip()
    if p == "siang" and 1 <= h <= 4:
        h += 12
    elif p in ("sore", "malam", "petang") and 1 <= h <= 11:
        h += 12
    if 0 <= h <= 23 and 0 <= m <= 59:
        return f"{h:02d}:{m:02d}"
    return ""

def parse_natural_time_and_activity(text: str):
    """
    Mendeteksi & menerjemahkan jam dari kalimat bebas bahasa Indonesia.
    Contoh:
      - 'kerjaan A untuk jam 10 sampai jam 11' -> ('10:00', '11:00', 'kerjaan A')
      - 'rapat tim jam 08.30 - 10.00' -> ('08:30', '10:00', 'rapat tim')
      - 'dari pukul 1 siang s/d 3 sore verifikasi' -> ('13:00', '15:00', 'verifikasi')
      - 'apel pagi jam 7.30' -> ('07:30', '', 'apel pagi')
    Returns: (start_time, end_time, cleaned_activity)
    """
    if not text:
        return "", "", ""

    start_t, end_t = "", ""
    cleaned = text.strip()

    # Pattern 1: Rentang waktu (misal: "untuk jam 10 sampai jam 11", "dari 08.30 s/d 10.00", "10:00-11:30")
    range_pattern = re.compile(
        r"(?:\b(?:untuk|dari|mulai|pada|sekitar)\s+)?"
        r"(?:\b(?:jam|pukul|pkl\.?)\s*)?"
        r"(\d{1,2})(?:[:.](\d{2}))?\s*"
        r"(pagi|siang|sore|malam|petang)?\s*"
        r"(?:sampai(?:\s+dengan)?|hingga|s/d|sd\.?|s\.d\.?|-|–|—|ke)\s*"
        r"(?:\b(?:jam|pukul|pkl\.?)\s*)?"
        r"(\d{1,2})(?:[:.](\d{2}))?\s*"
        r"(pagi|siang|sore|malam|petang)?\b",
        re.IGNORECASE
    )

    m = range_pattern.search(cleaned)
    if m:
        h1, m1, p1, h2, m2, p2 = m.groups()
        # Jika hanya periode akhir yg disebut (misal: "jam 2 sampai 4 sore"), terapkan juga ke jam awal jika masuk akal
        if not p1 and p2:
            p1 = p2
        s = _format_hhmm(h1, m1, p1)
        e = _format_hhmm(h2, m2, p2)
        if s and e:
            start_t, end_t = s, e
            cleaned = (cleaned[:m.start()] + " " + cleaned[m.end():]).strip()
    else:
        # Pattern 2: Satu waktu saja (wajib diawali jam/pukul/pkl atau format HH:MM / HH.MM)
        single_pattern = re.compile(
            r"(?:\b(?:untuk|dari|mulai|pada|sekitar)\s+)?"
            r"(?:\b(?:jam|pukul|pkl\.?)\s+(\d{1,2})(?:[:.](\d{2}))?|\b(\d{1,2})[:.](\d{2}))"
            r"(?:\s*(pagi|siang|sore|malam|petang))?\b",
            re.IGNORECASE
        )
        m2 = single_pattern.search(cleaned)
        if m2:
            h1 = m2.group(1) or m2.group(3)
            min1 = m2.group(2) or m2.group(4)
            p1 = m2.group(5)
            s = _format_hhmm(h1, min1, p1)
            if s:
                start_t = s
                cleaned = (cleaned[:m2.start()] + " " + cleaned[m2.end():]).strip()

    # Rapikan sisa spasi dan tanda baca di tepi
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" ,;-:|")
    if not cleaned:
        cleaned = text.strip()

    return start_t, end_t, cleaned

def parse_natural_worklog(text: str) -> dict:
    """
    Parser pintar bahasa natural Indonesia untuk catatan kegiatan.
    Otomatis mendeteksi:
      - Waktu mulai & selesai (jam/pukul, pagi/siang/sore/malam)
      - Pihak pemberi kerjaan (dari ..., oleh ..., arahan ..., instruksi ..., disposisi ..., permintaan ...)
      - Output / hasil (output ..., hasil ..., menghasilkan ...)
      - Uraian kegiatan yang bersih
    """
    start_t, end_t, remaining = parse_natural_time_and_activity(text)
    assigned_by = ""
    output = ""

    # 1. Deteksi Output / Hasil jika disebutkan
    out_pattern = re.compile(
        r"(?:,|\s|^)\b(?:output|hasilnya|hasil|menghasilkan)\s*[:\-]?\s*([^,|;\n]+?)(?=\s+\b(?:dari|oleh|arahan|instruksi|disposisi|permintaan|perintah)\b|,|\||;|$)",
        re.IGNORECASE
    )
    m_out = out_pattern.search(remaining)
    if m_out:
        output = m_out.group(1).strip(" ,;-:")
        remaining = (remaining[:m_out.start()] + " " + remaining[m_out.end():]).strip()

    # 2. Deteksi Pihak Pemberi Kerjaan (misal: "dari Bu Kabid", "arahan Pak Kepala", "diminta oleh Tim Neraca")
    assign_pattern = re.compile(
        r"(?:,|\s|^)\b(?:atas\s+arahan|arahan|instruksi|disposisi|perintah|permintaan|diminta\s+oleh|ditugaskan\s+oleh|tugas\s+dari|kerjaan\s+dari|dari|oleh)\s+(?:dari\s+)?([^,|;\n]+?)(?=\s+\b(?:untuk|pada|tentang|mengenai|terkait|output|hasil|menghasilkan)\b|,|\||;|$)",
        re.IGNORECASE
    )
    m_ass = assign_pattern.search(remaining)
    if m_ass:
        candidate = m_ass.group(1).strip(" ,;-:")
        # Hindari salah tangkap jika terlalu pendek atau hanya angka
        if len(candidate) >= 2 and not candidate.isdigit():
            assigned_by = candidate
            remaining = (remaining[:m_ass.start()] + " " + remaining[m_ass.end():]).strip()

    activity = re.sub(r"\s{2,}", " ", remaining).strip(" ,;-:|")
    if not activity:
        activity = text.strip()

    return {
        "start_time": start_t,
        "end_time": end_t,
        "activity": activity,
        "assigned_by": assigned_by,
        "output": output
    }

def parse_date_input(text: str) -> str:
    """Helper to parse Indonesian natural dates like 'kemarin', 'hari ini', or YYYY-MM-DD"""
    text = text.strip().lower()
    now = datetime.now()
    if text in ["kemarin", "yesterday"]:
        return (now - timedelta(days=1)).strftime("%Y-%m-%d")
    elif text in ["hari ini", "today", ""]:
        return now.strftime("%Y-%m-%d")
    elif text in ["besok", "tomorrow"]:
        return (now + timedelta(days=1)).strftime("%Y-%m-%d")
    elif len(text) == 10 and "-" in text:
        return text
    return now.strftime("%Y-%m-%d")

def parse_deadline_input(text: str) -> str:
    """Helper to parse Indonesian natural deadlines like 'besok 15:00', 'hari ini 17:00', or YYYY-MM-DD HH:MM"""
    text = text.strip()
    now = datetime.now()
    try:
        lower = text.lower()
        if "hari ini" in lower:
            time_part = re.search(r"(\d{1,2})[:.](\d{2})", text)
            if time_part:
                h, m = int(time_part.group(1)), int(time_part.group(2))
                return now.replace(hour=h, minute=m, second=0).isoformat()
            return now.replace(hour=17, minute=0, second=0).isoformat()
        
        elif "besok" in lower:
            tmrw = now + timedelta(days=1)
            time_part = re.search(r"(\d{1,2})[:.](\d{2})", text)
            if time_part:
                h, m = int(time_part.group(1)), int(time_part.group(2))
                return tmrw.replace(hour=h, minute=m, second=0).isoformat()
            return tmrw.replace(hour=17, minute=0, second=0).isoformat()
        
        elif "lusa" in lower:
            lusa = now + timedelta(days=2)
            time_part = re.search(r"(\d{1,2})[:.](\d{2})", text)
            if time_part:
                h, m = int(time_part.group(1)), int(time_part.group(2))
                return lusa.replace(hour=h, minute=m, second=0).isoformat()
            return lusa.replace(hour=17, minute=0, second=0).isoformat()

        # Try standard YYYY-MM-DD HH:MM
        if len(text) == 16 and " " in text:
            dt = datetime.strptime(text, "%Y-%m-%d %H:%M")
            return dt.isoformat()
        if len(text) == 10 and "-" in text:
            dt = datetime.strptime(text, "%Y-%m-%d")
            return dt.replace(hour=17, minute=0).isoformat()

    except Exception as e:
        logger.debug(f"Failed to parse deadline '{text}': {e}")
    return text

# Handlers
async def start_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    username = update.effective_user.username or ""
    
    # Auto-register / update user
    user = get_or_create_user(chat_id, full_name, username)

    welcome_text = (
        f"👋 *Halo, {user['full_name']}!*\n"
        f"Selamat datang di WorkLog Assistant (Sistem Multi-User).\n\n"
        f"✅ *Akun Anda telah terdaftar otomatis!*\n"
        f"👤 *Nama:* {user['full_name']}\n"
        f"📱 *ID Telegram:* `{chat_id}`\n"
        f"📁 *Folder Bukti Anda:* `{user['folder_name']}/`\n\n"
        f"⚡ *Cara Cepat Menggunakan:* \n"
        f"1. *Kirim Foto/Dokumen Bukti:* Langsung kirim foto/file dengan caption. File Anda akan otomatis masuk ke folder Google Drive & local atas nama Anda sendiri.\n"
        f"2. *Tambah Tugas:* `/tugas Judul | Deadline | Prioritas`\n"
        f"3. *Lihat Tugas Anda:* `/agenda`\n"
        f"4. *Catat Kegiatan Manual:* `/lapor 09:00-11:00 | Uraian | Output`\n"
        f"5. *Ambil Rekap Siap Salin:* `/rekap`\n\n"
        f"Ketik `/help` untuk panduan lengkap."
    )
    await update.message.reply_text(welcome_text, parse_mode="Markdown")

async def help_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    help_text = (
        "📚 *PANDUAN LENGKAP WORKLOG ASSISTANT*\n\n"
        "1️⃣ *Kirim Bukti Dukung (Foto / Dokumen / PDF)*\n"
        "Kirim langsung file bukti dari kamera atau galeri HP Anda.\n"
        "• *Dengan Caption:* Tulis uraian kegiatan di caption foto.\n"
        "  _Contoh caption:_ `Rapat koordinasi anggaran | Output: Draft notulensi`\n"
        "• Sistem otomatis menyimpan file ke folder `data/storage/YYYY-MM-DD/` dan mencatatnya ke log kerja!\n\n"
        "2️⃣ *Pencatatan Tugas & Deadline*\n"
        "• `/tugas [Judul] | [Deadline] | [Prioritas]`\n"
        "  _Contoh:_ `/tugas Verifikasi SPJ Bagian Keuangan | besok 15:00 | Tinggi`\n"
        "• `/agenda` : Melihat daftar tugas aktif & status deadline.\n"
        "• `/selesai [NomorID]` : Menandai tugas telah selesai.\n\n"
        "3️⃣ *Pencatatan Kerja Harian Manual*\n"
        "• `/lapor [Waktu] | [Uraian Kegiatan] | [Output]`\n"
        "  _Contoh:_ `/lapor 08:30-10:00 | Menyusun paparan pimpinan | Slide bahan tayang PPT`\n\n"
        "4️⃣ *Rekap Laporan Harian (Siap Copy)*\n"
        "• `/rekap` : Mengambil rekap teks untuk disalin ke portal kantor.\n\n"
        "🌐 *Web Dashboard:* Akses di browser laptop Anda untuk tampilan visual lengkap!"
    )
    await update.message.reply_text(help_text, parse_mode="Markdown")

async def task_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

    args_text = " ".join(context.args) if context.args else ""
    if not args_text:
        msg = (
            "📌 *Format Tambah Tugas:*\n"
            "`/tugas [Judul Tugas] | [Deadline] | [Prioritas] | [Pemberi Tugas]`\n\n"
            "*Contoh:* \n"
            "`/tugas Menyusun Laporan Keuangan Q3 | besok 15:00 | Tinggi | Bu Kabid`\n\n"
            "_Catatan: Deadline bisa berupa 'besok 14:00', 'hari ini 16:30', atau '2026-11-25 10:00'_"
        )
        await update.message.reply_text(msg, parse_mode="Markdown")
        return

    parts = [p.strip() for p in args_text.split("|")]
    title = parts[0]
    deadline_raw = parts[1] if len(parts) > 1 else ""
    priority = parts[2] if len(parts) > 2 else "Sedang"
    assigned_by = parts[3] if len(parts) > 3 else ""

    deadline_iso = parse_deadline_input(deadline_raw) if deadline_raw else None
    
    # Normalize priority
    if priority.lower() in ["tinggi", "urgent", "high"]:
        priority = "Tinggi"
    elif priority.lower() in ["rendah", "low"]:
        priority = "Rendah"
    else:
        priority = "Sedang"

    task_id = create_task(
        title=title,
        received_from=assigned_by,
        deadline=deadline_iso,
        priority=priority,
        telegram_id=chat_id,
        user_name=user["full_name"]
    )

    deadline_display = deadline_iso if deadline_iso else "Tidak ada"
    if deadline_iso and "T" in deadline_iso:
        try:
            dt = datetime.fromisoformat(deadline_iso)
            deadline_display = dt.strftime("%d-%m-%Y pukul %H:%M")
        except Exception:
            pass

    # Sync to Google Sheets
    try:
        await sync_task_to_google({
            "id": task_id,
            "user_name": user["full_name"],
            "title": title,
            "received_from": assigned_by,
            "received_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "deadline": deadline_display,
            "priority": priority,
            "status": "Pending"
        })
    except Exception as e:
        logger.debug(f"Google sync task error: {e}")

    reply = (
        f"✅ *Tugas Berhasil Dicatat! (ID: #{task_id})*\n\n"
        f"👤 *Pegawai:* {user['full_name']}\n"
        f"📋 *Judul:* {title}\n"
        f"⏰ *Deadline:* {deadline_display}\n"
        f"⚡ *Prioritas:* {priority}\n"
        + (f"👤 *Dari:* {assigned_by}\n" if assigned_by else "")
        + f"\nSistem akan mengirimkan pengingat menjelang batas waktu ke akun Anda."
    )
    await update.message.reply_text(reply, parse_mode="Markdown")

async def agenda_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

    # Only show this user's active tasks
    tasks = get_tasks(status="Pending", telegram_id=chat_id)
    if not tasks:
        await update.message.reply_text(
            f"🎉 *Tidak ada tugas pending untuk {user['full_name']}!*\n"
            f"Semua tugas Anda telah selesai atau belum ada tugas baru. Ketik `/tugas` untuk menambah.",
            parse_mode="Markdown"
        )
        return

    now = datetime.now()
    lines = [f"📋 *AGENDA & TUGAS AKTIF ({user['full_name']})*\n"]

    keyboard = []
    for t in tasks:
        icon = "🟢"
        deadline_text = "Tanpa deadline"
        if t.get("deadline"):
            try:
                d_dt = datetime.fromisoformat(t["deadline"])
                deadline_text = d_dt.strftime("%d-%m-%Y %H:%M")
                if d_dt < now:
                    icon = "🔴 TERLEWAT"
                elif (d_dt - now).total_seconds() <= 86400:
                    icon = "🟡 SEGERA"
            except Exception:
                deadline_text = t["deadline"]

        prio_tag = f"[{t['priority']}]" if t.get("priority") else ""
        lines.append(f"{icon} *#{t['id']} {t['title']}* {prio_tag}")
        lines.append(f"   ⏰ Batas Waktu: `{deadline_text}`")
        if t.get("received_from"):
            lines.append(f"   👤 Instruksi: {t['received_from']}")
        lines.append("")

        keyboard.append([
            InlineKeyboardButton(f"✅ Selesaikan #{t['id']}", callback_data=f"done_{t['id']}")
        ])

    lines.append("_Tekan tombol di bawah atau ketik `/selesai [id]` untuk menyelesaikan._")
    reply_markup = InlineKeyboardMarkup(keyboard[:8])
    await update.message.reply_text("\n".join(lines), parse_mode="Markdown", reply_markup=reply_markup)

async def callback_query_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data

    if data.startswith("done_"):
        task_id = int(data.split("_")[1])
        chat_id = str(update.effective_chat.id)
        full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
        user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

        res = complete_task_and_create_worklog(task_id, user_name=user["full_name"], telegram_id=chat_id)
        if res:
            task = res["task"]
            worklog_id = res["worklog_id"]
            try:
                await update_task_status_in_google(task_id, "Selesai", user["full_name"])
                if res.get("is_new_worklog") and res.get("worklog"):
                    await sync_worklog_to_google(res["worklog"])
            except Exception as e:
                logger.debug(f"Google sync on done error: {e}")

            msg = (
                f"🎉 *Hebat! Tugas #{task_id} Berhasil Selesai!*\n"
                f"📌 `{task['title']}`\n\n"
                f"✅ *Otomatis Tercatat ke Laporan Harian:* ID #{worklog_id}\n"
                f"👤 *Pegawai:* {user['full_name']}\n\n"
                f"📸 *Lampirkan Bukti Dukung:*\n"
                f"Kirim foto/dokumen sekarang dan tulis `#{worklog_id}` di caption (atau reply pesan ini), bukti akan otomatis tersimpan rapi sesuai nama & tugas Anda!"
            )
            await query.edit_message_text(msg, parse_mode="Markdown")
        else:
            await query.edit_message_text(f"❌ Data tugas #{task_id} tidak ditemukan.")

    elif data.startswith("linkev_"):
        parts = data.split("_")
        if len(parts) >= 3 and parts[1] == "keep":
            await query.edit_message_text("✅ *Tersimpan!*\nBerkas bukti tetap tercatat sebagai kegiatan mandiri.", parse_mode="Markdown")
            return
        
        if len(parts) >= 3:
            ev_id = int(parts[1])
            target_log_id = int(parts[2])

            ev = get_evidence(ev_id)
            target_log = get_worklog(target_log_id)
            if not ev or not target_log:
                await query.edit_message_text("❌ Data bukti atau kegiatan tidak ditemukan.")
                return

            old_log_id = ev.get("worklog_id")

            # Link evidence to target worklog
            update_evidence_worklog(ev_id, target_log_id)

            # Consolidate all drive URLs for this worklog
            combined_urls = consolidate_worklog_drive_urls(target_log_id)

            # Update Google Sheet row with consolidated drive URLs
            chat_id = str(update.effective_chat.id)
            user = get_user_by_telegram_id(chat_id)
            u_name = user["full_name"] if user else (target_log.get("user_name") or "Umum")
            try:
                await update_worklog_evidence_in_google(
                    worklog_id=target_log_id,
                    activity_name=target_log["activity_name"],
                    date=target_log["date"],
                    user_name=u_name,
                    drive_url=combined_urls
                )
            except Exception as e:
                logger.debug(f"Google sync evidence link error: {e}")

            # Delete the temporary redundant worklog created for this evidence
            if old_log_id and old_log_id != target_log_id:
                delete_worklog(old_log_id)

            await query.edit_message_text(
                f"✅ *Bukti Berhasil Ditautkan & Digabungkan!*\n\n"
                f"📄 Berkas: `{ev['original_name']}`\n"
                f"📋 Terhubung ke kegiatan: *#{target_log_id} {target_log['activity_name']}*\n"
                f"☁️ Google Drive & Sheet telah diperbarui rapi atas nama *{u_name}*.\n\n"
                f"_Bukti telah digabungkan ke catatan kegiatan Anda._",
                parse_mode="Markdown"
            )

    elif data.startswith("rekap_"):
        parts = data.split("_")
        if len(parts) >= 3:
            date_str = parts[1]
            fmt = parts[2]
            chat_id = str(update.effective_chat.id)
            full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
            user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")
            await send_rekap_message(update, context, chat_id, user, date_str, fmt)

async def complete_task_command(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text("Ketik `/selesai [nomor ID tugas]`. Contoh: `/selesai 1`", parse_mode="Markdown")
        return
    try:
        task_id = int(context.args[0].replace("#", ""))
        chat_id = str(update.effective_chat.id)
        full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
        user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

        res = complete_task_and_create_worklog(task_id, user_name=user["full_name"], telegram_id=chat_id)
        if not res:
            await update.message.reply_text(f"❌ Tugas #{task_id} tidak ditemukan.", parse_mode="Markdown")
            return

        task = res["task"]
        worklog_id = res["worklog_id"]
        try:
            await update_task_status_in_google(task_id, "Selesai", user["full_name"])
            if res.get("is_new_worklog") and res.get("worklog"):
                await sync_worklog_to_google(res["worklog"])
        except Exception as e:
            logger.debug(f"Google sync on /selesai error: {e}")

        msg = (
            f"🎉 *Hebat! Tugas #{task_id} Berhasil Selesai!*\n"
            f"📌 `{task['title']}`\n\n"
            f"✅ *Otomatis Tercatat ke Laporan Harian:* ID #{worklog_id}\n"
            f"👤 *Pegawai:* {user['full_name']}\n\n"
            f"📸 *Lampirkan Bukti Dukung:*\n"
            f"Kirim foto/dokumen sekarang dan tulis `#{worklog_id}` di caption (atau reply pesan ini), bukti akan langsung tersimpan rapi sesuai nama & tugas Anda!"
        )
        await update.message.reply_text(msg, parse_mode="Markdown")
    except ValueError:
        await update.message.reply_text("ID tugas harus berupa angka. Contoh: `/selesai 1`", parse_mode="Markdown")

async def list_kegiatan_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

    today_str = datetime.now().strftime("%Y-%m-%d")
    date_arg = parse_date_input(context.args[0]) if context.args else today_str
    date_formatted = format_date_id(date_arg)

    logs = get_worklogs_by_date(date_arg, telegram_id=chat_id, user_name=user["full_name"])

    if not logs:
        msg = (
            f"📝 *Aktivitas Kerja ({user['full_name']})*\n"
            f"📅 Tanggal: {date_formatted}\n\n"
            f"Belum ada catatan kegiatan untuk tanggal ini.\n\n"
            f"Ketik `/lapor [Waktu] | [Uraian] | [Output]` untuk mencatat kegiatan pagi."
        )
        await update.message.reply_text(msg, parse_mode="Markdown")
        return

    lines = [
        f"📝 *DAFTAR KEGIATAN ({user['full_name']})*",
        f"📅 Tanggal: {date_formatted}",
        "------------------------------------",
    ]
    for idx, l in enumerate(logs, 1):
        t_str = f"[{l['start_time']} - {l['end_time']}] " if (l['start_time'] or l['end_time']) else ""
        ev_count = len(l.get("evidences", []))
        ev_status = f"📎 {ev_count} file bukti" if ev_count > 0 else "⚠️ _Belum ada bukti (Menyusul)_"
        lines.append(f"*{idx}. #{l['id']}* {t_str}*{l['activity_name']}*")
        if l.get("output"):
            lines.append(f"   📦 Output: {l['output']}")
        lines.append(f"   {ev_status}")
        lines.append("")

    lines.append("💡 *Cara kirim bukti susulan:*")
    lines.append("Kirim foto/file dari kamera HP dengan caption `#[NomorID]` (contoh: `#5`), atau balas (reply) pesan kegiatan.")
    await update.message.reply_text("\n".join(lines), parse_mode="Markdown")

async def log_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

    args_text = " ".join(context.args) if context.args else ""
    if not args_text:
        today_str = datetime.now().strftime("%Y-%m-%d")
        logs = get_worklogs_by_date(today_str, telegram_id=chat_id, user_name=user["full_name"])
        lines = [
            "📝 *PENCATATAN KEGIATAN HARIAN*",
            "",
            "*Format Tambah Kegiatan:*",
            "`/lapor [Waktu] | [Uraian Aktivitas] | [Output Hasil] | [Pemberi Tugas]`",
            "",
            "*Contoh:*",
            "`/lapor 08:30-10:00 | Rapat Koordinasi Tim | Notulensi & Draft | Kepala Bagian`",
            ""
        ]
        if logs:
            lines.append("📋 *Kegiatan Anda Hari Ini:*")
            for l in logs:
                t_str = f"[{l['start_time']} - {l['end_time']}] " if (l['start_time'] or l['end_time']) else ""
                has_ev = len(l.get("evidences", [])) > 0
                ev_tag = "📎 Ada bukti" if has_ev else "⚠️ _Belum ada bukti_"
                lines.append(f"• *#{l['id']}* {t_str}{l['activity_name']} ({ev_tag})")
            lines.append("")
            lines.append("💡 *Kirim bukti susulan:* Kirim foto dengan caption nomor ID-nya (contoh: `#5`) atau balas (reply) pesan kegiatan.")
        else:
            lines.append("💡 _Anda belum mencatat kegiatan hari ini. Ketik `/lapor ...` di pagi hari, dan bukti dukung bisa dikirim menyusul nanti siang/sore._")

        await update.message.reply_text("\n".join(lines), parse_mode="Markdown")
        return

    parts = [p.strip() for p in args_text.split("|")]
    start_t, end_t = "", ""
    output = ""
    assigned_by = ""

    if len(parts) == 1:
        # Format bebas / natural language
        parsed = parse_natural_worklog(parts[0])
        start_t = parsed["start_time"]
        end_t = parsed["end_time"]
        activity = parsed["activity"]
        assigned_by = parsed["assigned_by"]
        output = parsed["output"]
    else:
        # Cek apakah bagian pertama adalah waktu (misal "08:30-10:00" atau "jam 10 sampai jam 11")
        s_first, e_first, rem_first = parse_natural_time_and_activity(parts[0])
        if s_first and (rem_first == parts[0] or len(rem_first) <= 2 or not rem_first):
            # Bagian pertama murni waktu: Waktu | Aktivitas | Output | Pemberi Tugas
            start_t, end_t = s_first, e_first
            parsed_act = parse_natural_worklog(parts[1])
            activity = parsed_act["activity"]
            output = parts[2] if len(parts) > 2 else parsed_act["output"]
            assigned_by = parts[3] if len(parts) > 3 else parsed_act["assigned_by"]
        else:
            # Bagian pertama berisi aktivitas (+ mungkin jam & pemberi tugas): Aktivitas | Output | Pemberi Tugas
            parsed = parse_natural_worklog(parts[0])
            start_t, end_t = parsed["start_time"], parsed["end_time"]
            activity = parsed["activity"]
            output = parts[1] if len(parts) > 1 else parsed["output"]
            assigned_by = parts[2] if len(parts) > 2 else parsed["assigned_by"]

    today_str = datetime.now().strftime("%Y-%m-%d")
    log_id = create_worklog(
        date=today_str,
        activity_name=activity,
        output=output,
        start_time=start_t,
        end_time=end_t,
        assigned_by=assigned_by,
        telegram_id=chat_id,
        user_name=user["full_name"]
    )

    # Sync to Google Sheets
    try:
        await sync_worklog_to_google({
            "id": log_id,
            "user_name": user["full_name"],
            "date": today_str,
            "activity_name": activity,
            "output": output,
            "start_time": start_t,
            "end_time": end_t,
            "assigned_by": assigned_by,
            "status": "Selesai"
        })
    except Exception as e:
        logger.debug(f"Google sync worklog error: {e}")

    reply = (
        f"✅ *Catatan Pekerjaan Disimpan! (ID: #{log_id})*\n\n"
        f"👤 *Pegawai:* {user['full_name']}\n"
        f"📅 *Tanggal:* {today_str}\n"
        + (f"⏰ *Waktu:* {start_t} - {end_t}\n" if start_t else "")
        + f"📋 *Uraian:* {activity}\n"
        + (f"📦 *Output:* {output}\n" if output else "")
        + f"\n💡 *Ingin kirim bukti dukung menyusul nanti siang?*\n"
        f"Cukup kirim foto/dokumen dengan caption `#{log_id}` atau balas (reply) pesan ini kapan saja!"
    )
    await update.message.reply_text(reply, parse_mode="Markdown")

async def file_evidence_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handles both photos and documents/PDFs/Word sent by user."""
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")
    folder_name = user["folder_name"]
    user_name = user["full_name"]

    today_str = datetime.now().strftime("%Y-%m-%d")
    user_date_dir = STORAGE_DIR / folder_name / today_str
    user_date_dir.mkdir(parents=True, exist_ok=True)

    message = update.message
    caption = (message.caption or "").strip()
    time_prefix = datetime.now().strftime("%H%M%S")

    file_obj = None
    original_name = ""
    file_type = "file"

    if message.photo:
        photo = message.photo[-1] # Largest resolution
        file_obj = await photo.get_file()
        original_name = f"foto_bukti_{time_prefix}.jpg"
        file_type = "image"
    elif message.document:
        doc = message.document
        file_obj = await doc.get_file()
        original_name = doc.file_name or f"dokumen_{time_prefix}"
        file_type = "document"

    if not file_obj:
        return

    # Check for target worklog linking
    target_worklog_id = None
    target_worklog = None

    # 1. Check if user replied to a worklog message
    if message.reply_to_message and message.reply_to_message.text:
        replied_text = message.reply_to_message.text
        m = re.search(r"ID:\s*#?(\d+)", replied_text, re.IGNORECASE)
        if not m:
            m = re.search(r"#(\d+)", replied_text)
        if m:
            try:
                candidate_id = int(m.group(1))
                w = get_worklog(candidate_id)
                if w:
                    target_worklog_id = candidate_id
                    target_worklog = w
            except Exception:
                pass

    # 2. Check if caption has #ID or starts with ID (e.g. #5 or 5 | ...)
    clean_caption = caption
    if not target_worklog_id and caption:
        m = re.search(r"#(\d+)", caption)
        if not m:
            m = re.match(r"^(\d+)\s*(\||\:|\s|$)", caption)
        if m:
            try:
                candidate_id = int(m.group(1))
                w = get_worklog(candidate_id)
                if w:
                    target_worklog_id = candidate_id
                    target_worklog = w
                    clean_caption = re.sub(r"#\d+", "", caption).strip()
                    clean_caption = re.sub(r"^\d+\s*(\||\:)?\s*", "", clean_caption).strip()
            except Exception:
                pass

    # Sanitize filename
    clean_name = re.sub(r"[^\w\.-]", "_", original_name)
    save_filename = f"{time_prefix}_{clean_name}"
    save_path = user_date_dir / save_filename

    # Download file
    await file_obj.download_to_drive(custom_path=str(save_path))
    file_size = os.path.getsize(save_path)
    relative_filename = f"{folder_name}/{today_str}/{save_filename}"

    # Backup to Google Drive (Multi-User)
    drive_url = ""
    try:
        drive_url = await upload_evidence_to_google_drive(
            date_str=today_str,
            filename=original_name,
            file_path=str(save_path),
            caption=caption,
            user_name=user_name
        )
    except Exception as e:
        logger.debug(f"Google Drive sync error: {e}")

    # Case A: Linked to an existing worklog (Follow-up evidence)
    if target_worklog_id and target_worklog:
        ev_id = create_evidence(
            date_str=today_str,
            filename=relative_filename,
            original_name=original_name,
            file_path=str(save_path),
            file_type=file_type,
            file_size=file_size,
            caption=clean_caption or f"Bukti susulan: {original_name}",
            worklog_id=target_worklog_id,
            telegram_id=chat_id,
            user_name=user_name
        )
        if drive_url:
            update_evidence_drive_url(ev_id, drive_url)

        combined_drive_url = consolidate_worklog_drive_urls(target_worklog_id)

        # Sync update to Google Sheets row
        try:
            await update_worklog_evidence_in_google(
                worklog_id=target_worklog_id,
                activity_name=target_worklog["activity_name"],
                date=target_worklog["date"],
                user_name=user_name,
                drive_url=combined_drive_url or drive_url
            )
        except Exception as e:
            logger.debug(f"Google sync update evidence error: {e}")

        reply = (
            f"📎 *Bukti Dukung Berhasil Ditautkan & Digabungkan! (ID: #{target_worklog_id})*\n\n"
            f"👤 *Pegawai:* {user_name}\n"
            f"📋 *Kegiatan:* {target_worklog['activity_name']}\n"
            f"📄 *Berkas:* `{original_name}`\n"
            f"📂 *Folder:* `Laporan_Kerja/{user_name}/{today_str}/`\n"
            + (f"☁️ *Google Drive:* [Buka File di Drive]({drive_url})\n" if drive_url else "")
            + f"\n_Berkas bukti ini telah digabungkan ke catatan kegiatan di Google Drive & Google Sheet Anda._"
        )
        await message.reply_text(reply, parse_mode="Markdown")
        return

    # Case B: No ID specified, create a new worklog entry
    activity_name = caption
    output_val = ""
    assigned_val = ""
    start_t_ev, end_t_ev = "", ""
    if caption and "|" in caption:
        parts = [p.strip() for p in caption.split("|")]
        parsed = parse_natural_worklog(parts[0])
        start_t_ev, end_t_ev = parsed["start_time"], parsed["end_time"]
        activity_name = parsed["activity"]
        output_val = parts[1] if len(parts) > 1 else parsed["output"]
        assigned_val = parts[2] if len(parts) > 2 else parsed["assigned_by"]
    elif caption:
        parsed = parse_natural_worklog(caption)
        start_t_ev, end_t_ev = parsed["start_time"], parsed["end_time"]
        activity_name = parsed["activity"]
        output_val = parsed["output"]
        assigned_val = parsed["assigned_by"]
    else:
        activity_name = f"Bukti dukung kegiatan: {original_name}"

    current_time_str = start_t_ev or datetime.now().strftime("%H:%M")
    worklog_id = create_worklog(
        date=today_str,
        activity_name=activity_name,
        output=output_val or "Terdokumentasi dalam berkas bukti",
        start_time=current_time_str,
        end_time=end_t_ev,
        assigned_by=assigned_val,
        telegram_id=chat_id,
        user_name=user_name
    )

    ev_id = create_evidence(
        date_str=today_str,
        filename=relative_filename,
        original_name=original_name,
        file_path=str(save_path),
        file_type=file_type,
        file_size=file_size,
        caption=caption,
        worklog_id=worklog_id,
        telegram_id=chat_id,
        user_name=user_name
    )

    if drive_url:
        update_evidence_drive_url(ev_id, drive_url)

    combined_drive_url = consolidate_worklog_drive_urls(worklog_id)

    try:
        await sync_worklog_to_google({
            "id": worklog_id,
            "user_name": user_name,
            "date": today_str,
            "activity_name": activity_name,
            "output": output_val or "Terdokumentasi dalam berkas bukti",
            "start_time": current_time_str,
            "assigned_by": assigned_val,
            "status": "Selesai"
        }, drive_url=combined_drive_url or drive_url or "")
    except Exception as e:
        logger.debug(f"Google sync worklog error: {e}")

    # Check if user has other earlier worklogs today: offer inline buttons to link!
    existing_today_logs = get_worklogs_by_date(today_str, telegram_id=chat_id, user_name=user_name)
    prior_logs = [l for l in existing_today_logs if l["id"] != worklog_id]

    keyboard = []
    if prior_logs:
        for l in prior_logs[-3:]: # Show up to 3 most recent
            label = l["activity_name"][:24] + ("..." if len(l["activity_name"]) > 24 else "")
            keyboard.append([
                InlineKeyboardButton(f"📎 Tautkan ke #{l['id']} {label}", callback_data=f"linkev_{ev_id}_{l['id']}")
            ])
        keyboard.append([
            InlineKeyboardButton("➕ Tetap Sebagai Kegiatan Baru", callback_data=f"linkev_keep_{ev_id}")
        ])

    reply_markup = InlineKeyboardMarkup(keyboard) if keyboard else None

    prompt_extra = "\n\n🔗 *Ingin menautkan bukti ini ke kegiatan tadi pagi?*\n_Tekan tombol di bawah untuk menggabungkannya:_" if keyboard else ""
    reply = (
        f"📁 *Bukti Dukung Disimpan!*\n\n"
        f"👤 *Pegawai:* {user_name}\n"
        f"📄 *File:* `{original_name}`\n"
        f"📂 *Folder:* `Laporan_Kerja/{user_name}/{today_str}/`\n"
        + (f"☁️ *Google Drive:* [Buka File di Drive]({drive_url})\n" if drive_url else "")
        + f"📋 *Aktivitas:* {activity_name}\n"
        + (f"📦 *Output:* {output_val}\n" if output_val else "")
        + prompt_extra
    )
    await message.reply_text(reply, parse_mode="Markdown", reply_markup=reply_markup)

async def send_rekap_message(update_or_query, context, chat_id: str, user: dict, date_str: str, format_type: str = "ekinerja"):
    summary_text = generate_daily_text_summary(date_str, format_type=format_type, telegram_id=chat_id, user_name=user["full_name"])
    date_formatted = format_date_id(date_str)

    today_str = datetime.now().strftime("%Y-%m-%d")
    yesterday_str = (datetime.now() - timedelta(days=1)).strftime("%Y-%m-%d")

    keyboard = [
        [
            InlineKeyboardButton("📋 e-Kinerja" + (" ✅" if format_type == "ekinerja" else ""), callback_data=f"rekap_{date_str}_ekinerja"),
            InlineKeyboardButton("📝 Ringkas" + (" ✅" if format_type == "ringkas" else ""), callback_data=f"rekap_{date_str}_ringkas"),
            InlineKeyboardButton("📊 Tabel" + (" ✅" if format_type == "tabel" else ""), callback_data=f"rekap_{date_str}_tabel"),
        ],
        [
            InlineKeyboardButton("📅 Hari Ini" + (" 📍" if date_str == today_str else ""), callback_data=f"rekap_{today_str}_{format_type}"),
            InlineKeyboardButton("⏪ Kemarin" + (" 📍" if date_str == yesterday_str else ""), callback_data=f"rekap_{yesterday_str}_{format_type}"),
        ]
    ]
    reply_markup = InlineKeyboardMarkup(keyboard)

    header = (
        f"📋 <b>REKAP PEKERJAAN ({html.escape(user['full_name'])})</b>\n"
        f"📅 Tanggal: {html.escape(date_formatted)}\n"
        f"<i>Tap teks di dalam kotak di bawah untuk langsung menyalin:</i>\n\n"
    )
    code_block = f"<pre>{html.escape(summary_text)}</pre>\n\n🌐 <i>Dashboard: http://localhost:8000</i>"
    full_msg = header + code_block

    try:
        if hasattr(update_or_query, "callback_query") and update_or_query.callback_query:
            await update_or_query.callback_query.edit_message_text(full_msg, parse_mode="HTML", reply_markup=reply_markup)
        elif hasattr(update_or_query, "message") and update_or_query.message:
            await update_or_query.message.reply_text(full_msg, parse_mode="HTML", reply_markup=reply_markup)
        else:
            await context.bot.send_message(chat_id=chat_id, text=full_msg, parse_mode="HTML", reply_markup=reply_markup)
    except Exception as e:
        logger.error(f"Error sending rekap in HTML mode: {e}")
        plain_msg = f"📋 REKAP PEKERJAAN ({user['full_name']}) - {date_formatted}\n\n{summary_text}"
        if len(plain_msg) > 4000:
            plain_msg = plain_msg[:3900] + "\n...(terpotong, buka dashboard untuk rekap lengkap)"
        if hasattr(update_or_query, "message") and update_or_query.message:
            await update_or_query.message.reply_text(plain_msg)
        else:
            await context.bot.send_message(chat_id=chat_id, text=plain_msg)

async def rekap_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

    now = datetime.now()
    today_str = now.strftime("%Y-%m-%d")

    date_input = today_str
    format_type = "ekinerja"

    if context.args:
        raw_arg = context.args[0].lower().strip()
        if raw_arg in ["kemarin", "yesterday"]:
            date_input = (now - timedelta(days=1)).strftime("%Y-%m-%d")
        elif raw_arg in ["hari ini", "today"]:
            date_input = today_str
        elif len(raw_arg) == 10 and "-" in raw_arg:
            date_input = raw_arg

    if len(context.args) > 1:
        raw_fmt = context.args[1].lower().strip()
        if raw_fmt in ["ringkas", "chat", "wa"]:
            format_type = "ringkas"
        elif raw_fmt in ["tabel", "table"]:
            format_type = "tabel"

    await send_rekap_message(update, context, chat_id, user, date_input, format_type)

async def free_text_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Menangani pesan teks bebas (tanpa /lapor), otomatis membaca jam & mencatat kegiatan."""
    text = (update.message.text or "").strip()
    if not text:
        return

    # Abaikan sapaan singkat agar tidak dianggap laporan
    greetings = {"halo", "hai", "hi", "hello", "p", "tes", "test", "ok", "oke", "siap", "makasih", "terima kasih", "thanks"}
    if text.lower() in greetings or len(text) < 4:
        await update.message.reply_text(
            "👋 Halo! Anda bisa langsung menulis kegiatan Anda di sini.\n"
            "Contoh: `Rapat koordinasi jam 10 sampai jam 11`\n"
            "Atau ketik `/help` untuk panduan lengkap.",
            parse_mode="Markdown"
        )
        return

    chat_id = str(update.effective_chat.id)
    full_name = update.effective_user.full_name or update.effective_user.first_name or f"User_{chat_id}"
    user = get_or_create_user(chat_id, full_name, update.effective_user.username or "")

    parts = [p.strip() for p in text.split("|")]
    parsed = parse_natural_worklog(parts[0])
    start_t = parsed["start_time"]
    end_t = parsed["end_time"]
    activity = parsed["activity"]
    output = parts[1] if len(parts) > 1 else parsed["output"]
    assigned_by = parts[2] if len(parts) > 2 else parsed["assigned_by"]

    today_str = datetime.now().strftime("%Y-%m-%d")
    log_id = create_worklog(
        date=today_str,
        activity_name=activity,
        output=output,
        start_time=start_t,
        end_time=end_t,
        assigned_by=assigned_by,
        telegram_id=chat_id,
        user_name=user["full_name"]
    )

    try:
        await sync_worklog_to_google({
            "id": log_id,
            "user_name": user["full_name"],
            "date": today_str,
            "activity_name": activity,
            "output": output,
            "start_time": start_t,
            "end_time": end_t,
            "assigned_by": assigned_by,
            "status": "Selesai"
        })
    except Exception as e:
        logger.debug(f"Google sync free text worklog error: {e}")

    time_display = f"{start_t} - {end_t}" if (start_t and end_t) else (start_t or "Tidak disebutkan")
    reply = (
        f"✅ *Catatan Pekerjaan Disimpan Otomatis! (ID: #{log_id})*\n\n"
        f"👤 *Pegawai:* {user['full_name']}\n"
        f"📅 *Tanggal:* {today_str}\n"
        f"⏰ *Waktu:* {time_display}\n"
        f"📋 *Uraian:* {activity}\n"
        + (f"🏛️ *Pemberi Tugas:* {assigned_by}\n" if assigned_by else "")
        + (f"📦 *Output:* {output}\n" if output else "")
        + f"\n📸 _Kirim foto bukti dengan caption `#{log_id}` atau reply pesan ini jika ada bukti menyusul._"
    )
    await update.message.reply_text(reply, parse_mode="Markdown")

def build_telegram_app(token: Optional[str] = None) -> Optional[Application]:
    active_token = token or get_setting("telegram_bot_token", TELEGRAM_BOT_TOKEN)
    if not active_token:
        logger.warning("No Telegram Bot token configured. Bot will not connect.")
        return None

    app = Application.builder().token(active_token).build()

    # Commands
    app.add_handler(CommandHandler("start", start_handler))
    app.add_handler(CommandHandler("help", help_handler))
    app.add_handler(CommandHandler("tugas", task_handler))
    app.add_handler(CommandHandler("agenda", agenda_handler))
    app.add_handler(CommandHandler("todolist", agenda_handler))
    app.add_handler(CommandHandler("selesai", complete_task_command))
    app.add_handler(CommandHandler("lapor", log_handler))
    app.add_handler(CommandHandler("kegiatan", list_kegiatan_handler))
    app.add_handler(CommandHandler("aktivitas", list_kegiatan_handler))
    app.add_handler(CommandHandler("rekap", rekap_handler))

    # Callback Query
    app.add_handler(CallbackQueryHandler(callback_query_handler))

    # Media messages
    app.add_handler(MessageHandler(filters.PHOTO | filters.Document.ALL, file_evidence_handler))

    # Free text messages (Natural language worklog)
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, free_text_handler))

    return app
