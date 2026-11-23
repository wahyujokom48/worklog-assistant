import asyncio
import logging
from datetime import datetime, timedelta
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from app.config import TELEGRAM_CHAT_ID, REMINDER_MORNING, REMINDER_EVENING, TIMEZONE
from app.db import get_tasks, get_setting, get_db, get_all_users

logger = logging.getLogger(__name__)
scheduler = AsyncIOScheduler(timezone=TIMEZONE)
telegram_bot_ref = None

def set_bot_reference(bot):
    global telegram_bot_ref
    telegram_bot_ref = bot

async def send_telegram_alert(message: str, chat_id: str = None):
    global telegram_bot_ref
    target_chat = chat_id or get_setting("telegram_chat_id", TELEGRAM_CHAT_ID)
    if not telegram_bot_ref or not target_chat:
        return
    try:
        await telegram_bot_ref.send_message(chat_id=target_chat, text=message, parse_mode="Markdown")
    except Exception as e:
        logger.error(f"Failed to send Telegram alert to {target_chat}: {e}")

async def morning_briefing():
    logger.info("Running morning briefing for all users...")
    users = get_all_users()
    today_str = datetime.now().strftime("%Y-%m-%d")

    # If no users registered yet, check default chat_id
    if not users:
        def_chat = get_setting("telegram_chat_id", TELEGRAM_CHAT_ID)
        if def_chat:
            users = [{"telegram_id": def_chat, "full_name": "Rekan"}]

    for u in users:
        chat_id = u["telegram_id"]
        if not chat_id:
            continue
        tasks = get_tasks(status="Pending", telegram_id=chat_id)
        today_tasks = [t for t in tasks if t.get("deadline") and t["deadline"].startswith(today_str)]
        urgent_tasks = [t for t in tasks if t.get("priority") == "Tinggi"]

        msg = [
            f"☀️ *Selamat Pagi, {u['full_name']}!*",
            f"Agenda Kerja Hari ini: {datetime.now().strftime('%d %B %Y')}",
            "------------------------------------",
        ]
        if not tasks:
            msg.append("🎉 Tidak ada tugas aktif Anda saat ini. Semangat memulai hari!")
        else:
            msg.append(f"📌 Anda memiliki *{len(tasks)} tugas aktif*.")
            if today_tasks:
                msg.append(f"\n*🔥 Batas Waktu Hari Ini ({len(today_tasks)}):*")
                for t in today_tasks[:5]:
                    msg.append(f"• {t['title']}")
            if urgent_tasks:
                msg.append(f"\n*⚡ Prioritas Tinggi ({len(urgent_tasks)}):*")
                for t in urgent_tasks[:3]:
                    msg.append(f"• {t['title']}")
            msg.append("\nKetik `/agenda` untuk melihat daftar lengkap tugas Anda.")

        await send_telegram_alert("\n".join(msg), chat_id=chat_id)

async def evening_reminder():
    logger.info("Running evening reminder for all users...")
    users = get_all_users()
    today_str = datetime.now().strftime("%Y-%m-%d")

    if not users:
        def_chat = get_setting("telegram_chat_id", TELEGRAM_CHAT_ID)
        if def_chat:
            users = [{"telegram_id": def_chat, "full_name": "Rekan"}]

    conn = get_db()
    cursor = conn.cursor()

    for u in users:
        chat_id = u["telegram_id"]
        if not chat_id:
            continue
        cursor.execute("SELECT COUNT(*) as cnt FROM worklogs WHERE date = ? AND (telegram_id = ? OR user_name = ?)", (today_str, chat_id, u["full_name"]))
        row = cursor.fetchone()
        count = row["cnt"] if row else 0

        msg = [
            f"📝 *Pengingat Laporan Harian ({u['full_name']})*",
            "Waktu kerja telah berakhir. Jangan lupa memeriksa catatan kerja Anda!",
            "",
            f"📊 Anda telah mencatat *{count} aktivitas* hari ini.",
            "",
            "Ketik `/rekap` untuk mengambil teks rekap siap salin, atau kirimkan foto bukti dukung kegiatan hari ini."
        ]
        await send_telegram_alert("\n".join(msg), chat_id=chat_id)

    conn.close()

async def check_deadlines():
    """Checks for tasks approaching deadline within 2 hours."""
    tasks = get_tasks(status="Pending")
    now = datetime.now()
    two_hours_later = now + timedelta(hours=2)

    conn = get_db()
    cursor = conn.cursor()

    for task in tasks:
        deadline_str = task.get("deadline")
        if not deadline_str or task.get("reminded_2h") == 1:
            continue
        try:
            deadline_dt = datetime.fromisoformat(deadline_str)
            if now <= deadline_dt <= two_hours_later:
                hours_left = max(0, int((deadline_dt - now).total_seconds() / 3600))
                mins_left = max(1, int((deadline_dt - now).total_seconds() / 60) % 60)
                
                alert_msg = (
                    f"⚠️ *PENGINGAT DEADLINE SEGERA!*\n"
                    f"Tugas: *{task['title']}*\n"
                    f"Batas Waktu: `{deadline_dt.strftime('%d-%m-%Y %H:%M')}`\n"
                    f"Sisa Waktu: *± {hours_left} jam {mins_left} menit*\n\n"
                    f"Segera selesaikan dan unggah bukti dukungnya!"
                )
                target_chat = task.get("telegram_id")
                await send_telegram_alert(alert_msg, chat_id=target_chat)
                cursor.execute("UPDATE tasks SET reminded_2h = 1 WHERE id = ?", (task["id"],))
                conn.commit()
        except Exception as e:
            logger.debug(f"Error parsing deadline: {e}")
            continue

    conn.close()

def start_scheduler():
    try:
        morning_h, morning_m = [int(x) for x in REMINDER_MORNING.split(":")]
        evening_h, evening_m = [int(x) for x in REMINDER_EVENING.split(":")]

        # Morning reminder Mon-Sat
        scheduler.add_job(morning_briefing, 'cron', hour=morning_h, minute=morning_m, day_of_week='mon-sat')
        # Evening reminder Mon-Sat
        scheduler.add_job(evening_reminder, 'cron', hour=evening_h, minute=evening_m, day_of_week='mon-sat')
        # Check deadlines every 15 minutes
        scheduler.add_job(check_deadlines, 'interval', minutes=15)

        scheduler.start()
        logger.info("Scheduler started successfully.")
    except Exception as e:
        logger.error(f"Error starting scheduler: {e}")
