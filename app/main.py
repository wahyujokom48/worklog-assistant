import os
import sys
import re
import shutil
import logging
import asyncio
import urllib.parse
from datetime import datetime
from pathlib import Path
from contextlib import asynccontextmanager
from typing import Optional, List

from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse, StreamingResponse, FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel

from app.config import (
    BASE_DIR, DATA_DIR, STORAGE_DIR, HOST, PORT,
    TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, REMINDER_MORNING, REMINDER_EVENING
)
from app.db import (
    init_db, get_db, get_tasks, create_task, get_task, update_task_status, delete_task,
    get_worklogs_by_date, create_worklog, get_worklog, delete_worklog,
    create_evidence, get_evidences_by_date, delete_evidence, get_evidence, update_evidence_worklog,
    get_setting, set_setting, update_evidence_drive_url, update_worklog_drive_url,
    get_all_users, get_or_create_user, get_user_by_name, delete_user,
    complete_task_and_create_worklog, consolidate_worklog_drive_urls, get_evidence_urls_for_worklog
)
from app.google_sync import (
    sync_task_to_google, sync_worklog_to_google, upload_evidence_to_google_drive, send_to_google,
    update_task_status_in_google, update_worklog_evidence_in_google
)
from app.export_service import (
    generate_daily_text_summary, generate_excel_report, generate_zip_bundle, format_date_id
)
from app.bot import build_telegram_app
from app.scheduler import start_scheduler, set_bot_reference, send_telegram_alert

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

# Telegram Bot application reference
telegram_app = None

async def start_telegram_bot(token: Optional[str] = None) -> bool:
    global telegram_app
    bot_token = token or get_setting("telegram_bot_token", TELEGRAM_BOT_TOKEN)
    if not bot_token:
        return False

    # Stop existing instance if running
    if telegram_app and telegram_app.updater and telegram_app.updater.running:
        try:
            await telegram_app.updater.stop()
            await telegram_app.stop()
            await telegram_app.shutdown()
            logger.info("Previous Telegram bot stopped.")
        except Exception as e:
            logger.error(f"Error stopping previous bot: {e}")

    try:
        telegram_app = build_telegram_app(bot_token)
        if telegram_app:
            await telegram_app.initialize()
            await telegram_app.start()
            await telegram_app.updater.start_polling()
            set_bot_reference(telegram_app.bot)
            logger.info("Telegram Bot started in polling mode and listening for updates.")
            return True
    except Exception as e:
        logger.error(f"Failed to start Telegram Bot: {e}")
        return False
    return False

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize DB
    init_db()

    # Start Telegram Bot if token exists
    await start_telegram_bot()

    # Start Scheduler
    start_scheduler()
    yield

    # Shutdown
    if telegram_app and telegram_app.updater and telegram_app.updater.running:
        await telegram_app.updater.stop()
        await telegram_app.stop()
        await telegram_app.shutdown()
        logger.info("Telegram Bot shut down.")

app = FastAPI(title="WorkLog & Evidence Assistant", lifespan=lifespan)

# Templates
templates_dir = BASE_DIR / "app" / "templates"
templates = Jinja2Templates(directory=str(templates_dir))

# Models
class TaskCreate(BaseModel):
    title: str
    description: Optional[str] = ""
    received_from: Optional[str] = ""
    received_at: Optional[str] = None
    deadline: Optional[str] = None
    priority: Optional[str] = "Sedang"
    user_name: Optional[str] = "Umum"
    telegram_id: Optional[str] = ""

class TaskStatusUpdate(BaseModel):
    status: str

class WorklogCreate(BaseModel):
    date: str
    activity_name: str
    output: Optional[str] = ""
    start_time: Optional[str] = ""
    end_time: Optional[str] = ""
    assigned_by: Optional[str] = ""
    status: Optional[str] = "Selesai"
    obstacles: Optional[str] = ""
    task_id: Optional[int] = None
    user_name: Optional[str] = "Umum"
    telegram_id: Optional[str] = ""

class UserCreate(BaseModel):
    full_name: str
    telegram_id: Optional[str] = ""
    username: Optional[str] = ""
    role: Optional[str] = "Staff"

class LinkEvidenceRequest(BaseModel):
    worklog_id: int

class SettingsUpdate(BaseModel):
    telegram_bot_token: Optional[str] = None
    telegram_chat_id: Optional[str] = None
    reminder_morning: Optional[str] = None
    reminder_evening: Optional[str] = None
    google_webhook_url: Optional[str] = None

# Routes
@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    return Response(status_code=204)

@app.get("/", response_class=HTMLResponse)
async def serve_dashboard(request: Request):
    return templates.TemplateResponse(request=request, name="index.html")

@app.get("/api/stats")
async def get_stats():
    today_str = datetime.now().strftime("%Y-%m-%d")
    all_tasks = get_tasks()
    pending_tasks = [t for t in all_tasks if t["status"] in ["Pending", "In Progress"]]
    today_deadline_tasks = [t for t in pending_tasks if t.get("deadline") and t["deadline"].startswith(today_str)]
    
    today_worklogs = get_worklogs_by_date(today_str)
    today_evidences = get_evidences_by_date(today_str)

    bot_token = get_setting("telegram_bot_token", TELEGRAM_BOT_TOKEN)
    chat_id = get_setting("telegram_chat_id", TELEGRAM_CHAT_ID)
    google_url = get_setting("google_webhook_url", "")

    return {
        "today_date": today_str,
        "today_formatted": format_date_id(today_str),
        "total_active_tasks": len(pending_tasks),
        "tasks_due_today": len(today_deadline_tasks),
        "today_worklogs_count": len(today_worklogs),
        "today_evidences_count": len(today_evidences),
        "bot_configured": bool(bot_token),
        "chat_id_configured": bool(chat_id),
        "google_configured": bool(google_url)
    }

# Users API
@app.get("/api/users")
async def list_all_users_endpoint():
    return get_all_users()

@app.post("/api/users")
async def add_user_endpoint(payload: UserCreate):
    full_name = payload.full_name.strip()
    if not full_name:
        raise HTTPException(status_code=400, detail="Nama pegawai tidak boleh kosong")
    user = get_or_create_user(payload.telegram_id.strip() or f"manual_{int(datetime.now().timestamp())}", full_name, payload.username.strip())
    return {"success": True, "user": user}

@app.delete("/api/users/{user_id}")
async def delete_user_endpoint(user_id: int):
    delete_user(user_id)
    return {"success": True}

# Tasks APIs
@app.get("/api/tasks")
async def list_tasks(status: Optional[str] = None, user_name: Optional[str] = None):
    return get_tasks(status=status, user_name=user_name)

@app.post("/api/tasks")
async def add_task(payload: TaskCreate):
    task_id = create_task(
        title=payload.title,
        description=payload.description or "",
        received_from=payload.received_from or "",
        received_at=payload.received_at,
        deadline=payload.deadline,
        priority=payload.priority or "Sedang",
        user_name=payload.user_name or "Umum",
        telegram_id=payload.telegram_id or ""
    )
    # Sync to Google Sheets
    try:
        await sync_task_to_google({
            "id": task_id,
            "user_name": payload.user_name or "Umum",
            "title": payload.title,
            "description": payload.description or "",
            "received_from": payload.received_from or "",
            "received_at": payload.received_at or datetime.now().strftime("%Y-%m-%d %H:%M"),
            "deadline": payload.deadline or "",
            "priority": payload.priority or "Sedang",
            "status": "Pending"
        })
    except Exception as e:
        logger.debug(f"Google sync task error: {e}")

    return {"success": True, "task_id": task_id}

@app.patch("/api/tasks/{task_id}/status")
async def update_task_status_endpoint(task_id: int, payload: TaskStatusUpdate):
    if payload.status == "Selesai":
        res = complete_task_and_create_worklog(task_id)
        if res:
            try:
                await update_task_status_in_google(task_id, "Selesai", res["user_name"])
                if res.get("is_new_worklog") and res.get("worklog"):
                    await sync_worklog_to_google(res["worklog"])
            except Exception as e:
                logger.debug(f"Google sync task completion error: {e}")
            return {
                "success": True,
                "completed": True,
                "worklog_id": res["worklog_id"],
                "message": f"Tugas #{task_id} selesai & otomatis dicatat ke Laporan Harian (#{res['worklog_id']})"
            }

    update_task_status(task_id, payload.status)
    task = get_task(task_id)
    if task:
        try:
            await update_task_status_in_google(task_id, payload.status, task.get("user_name") or "Umum")
        except Exception:
            pass
    return {"success": True}

@app.delete("/api/tasks/{task_id}")
async def remove_task(task_id: int):
    delete_task(task_id)
    return {"success": True}

# Worklogs APIs
@app.get("/api/worklogs")
async def list_worklogs(date: Optional[str] = None, user_name: Optional[str] = None):
    target_date = date or datetime.now().strftime("%Y-%m-%d")
    return {
        "date": target_date,
        "date_formatted": format_date_id(target_date),
        "user_name": user_name,
        "worklogs": get_worklogs_by_date(target_date, user_name=user_name)
    }

@app.post("/api/worklogs")
async def add_worklog(payload: WorklogCreate):
    user_name = payload.user_name or "Umum"
    log_id = create_worklog(
        date=payload.date,
        activity_name=payload.activity_name,
        output=payload.output or "",
        start_time=payload.start_time or "",
        end_time=payload.end_time or "",
        assigned_by=payload.assigned_by or "",
        status=payload.status or "Selesai",
        obstacles=payload.obstacles or "",
        task_id=payload.task_id,
        user_name=user_name,
        telegram_id=payload.telegram_id or ""
    )

    # Sync to Google Sheets
    try:
        await sync_worklog_to_google({
            "user_name": user_name,
            "date": payload.date,
            "activity_name": payload.activity_name,
            "output": payload.output or "",
            "start_time": payload.start_time or "",
            "end_time": payload.end_time or "",
            "assigned_by": payload.assigned_by or "",
            "status": payload.status or "Selesai",
            "obstacles": payload.obstacles or ""
        })
    except Exception as e:
        logger.debug(f"Google sync worklog error: {e}")

    return {"success": True, "worklog_id": log_id}

@app.delete("/api/worklogs/{log_id}")
async def remove_worklog(log_id: int):
    delete_worklog(log_id)
    return {"success": True}

# Evidence Upload & Management
@app.post("/api/upload-evidence")
async def upload_evidence(
    file: UploadFile = File(...),
    date: str = Form(...),
    caption: Optional[str] = Form(""),
    worklog_id: Optional[int] = Form(None),
    user_name: Optional[str] = Form("Umum")
):
    target_date = date or datetime.now().strftime("%Y-%m-%d")
    clean_user = re.sub(r"[^\w\.-]", "_", (user_name or "Umum").strip()).strip("_") or "Umum"
    user_date_dir = STORAGE_DIR / clean_user / target_date
    user_date_dir.mkdir(parents=True, exist_ok=True)

    time_prefix = datetime.now().strftime("%H%M%S")
    clean_filename = f"{time_prefix}_{file.filename}"
    file_path = user_date_dir / clean_filename

    # Save to disk
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    file_size = os.path.getsize(file_path)
    file_type = "image" if file.content_type and "image" in file.content_type else "document"

    # If no worklog is linked and caption is provided, optionally create a worklog
    assigned_worklog_id = worklog_id
    if not assigned_worklog_id:
        act_name = caption.strip() or f"Bukti dukung: {file.filename}"
        assigned_worklog_id = create_worklog(
            date=target_date,
            activity_name=act_name,
            output="Terlampir berkas bukti fisik/digital",
            start_time=datetime.now().strftime("%H:%M"),
            user_name=user_name or "Umum"
        )
    else:
        existing_log = get_worklog(assigned_worklog_id)
        act_name = existing_log["activity_name"] if existing_log else "Lampiran Bukti"

    ev_id = create_evidence(
        date_str=target_date,
        filename=f"{clean_user}/{target_date}/{clean_filename}",
        original_name=file.filename,
        file_path=str(file_path),
        file_type=file_type,
        file_size=file_size,
        caption=caption or "",
        worklog_id=assigned_worklog_id,
        user_name=user_name or "Umum"
    )

    # Backup to Google Drive & Sync to Google Sheets
    drive_url = ""
    try:
        drive_url = await upload_evidence_to_google_drive(
            date_str=target_date,
            filename=file.filename,
            file_path=str(file_path),
            caption=caption or "",
            user_name=user_name or "Umum"
        )
        if drive_url:
            update_evidence_drive_url(ev_id, drive_url)
        
        # Consolidate all evidence drive urls for this worklog
        combined_urls = consolidate_worklog_drive_urls(assigned_worklog_id)

        # If this is follow-up evidence for an existing worklog, update the Google Sheet row!
        if worklog_id:
            await update_worklog_evidence_in_google(
                worklog_id=assigned_worklog_id,
                activity_name=act_name,
                date=target_date,
                user_name=user_name or "Umum",
                drive_url=combined_urls or drive_url
            )
        else:
            # Standalone worklog created from evidence
            await sync_worklog_to_google({
                "id": assigned_worklog_id,
                "user_name": user_name or "Umum",
                "date": target_date,
                "activity_name": act_name,
                "output": "Terlampir berkas bukti fisik/digital",
                "start_time": datetime.now().strftime("%H:%M"),
                "status": "Selesai"
            }, drive_url=combined_urls or drive_url or "")
    except Exception as e:
        logger.debug(f"Google Drive upload / sync error: {e}")

    return {
        "success": True,
        "evidence_id": ev_id,
        "worklog_id": assigned_worklog_id,
        "filename": clean_filename,
        "drive_url": drive_url
    }

@app.patch("/api/evidences/{ev_id}/link")
async def link_evidence_endpoint(ev_id: int, payload: LinkEvidenceRequest):
    update_evidence_worklog(ev_id, payload.worklog_id)
    combined_url = consolidate_worklog_drive_urls(payload.worklog_id)
    target_log = get_worklog(payload.worklog_id)
    if target_log:
        try:
            await update_worklog_evidence_in_google(
                worklog_id=payload.worklog_id,
                activity_name=target_log["activity_name"],
                date=target_log["date"],
                user_name=target_log.get("user_name") or "Umum",
                drive_url=combined_url
            )
        except Exception as e:
            logger.debug(f"Google sync evidence link error: {e}")
    return {"success": True, "combined_drive_url": combined_url}

@app.get("/api/evidences")
async def list_evidences(date: Optional[str] = None, user_name: Optional[str] = None):
    target_date = date or datetime.now().strftime("%Y-%m-%d")
    return get_evidences_by_date(target_date, user_name=user_name)

@app.delete("/api/evidences/{ev_id}")
async def remove_evidence(ev_id: int):
    ev = delete_evidence(ev_id)
    if ev and os.path.exists(ev["file_path"]):
        try:
            os.remove(ev["file_path"])
        except Exception as e:
            logger.error(f"Failed to delete file from disk: {e}")
    return {"success": True}

@app.get("/api/evidence-file/{file_path:path}")
async def view_evidence_file(file_path: str):
    decoded_path = urllib.parse.unquote(file_path)

    # 1. Check direct path under STORAGE_DIR
    target = STORAGE_DIR / decoded_path
    if target.exists() and target.is_file():
        return FileResponse(target)

    # 2. Check by filename or original_name from DB
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT file_path FROM evidence_files 
        WHERE filename = ? OR filename = ? OR original_name = ? OR original_name = ?
    """, (file_path, decoded_path, file_path, decoded_path))
    row = cursor.fetchone()
    conn.close()

    if row and row["file_path"] and Path(row["file_path"]).exists():
        return FileResponse(row["file_path"])

    # 3. Recursive fallback in STORAGE_DIR
    base_name = Path(decoded_path).name
    for found in STORAGE_DIR.rglob(base_name):
        if found.is_file():
            return FileResponse(found)

    raise HTTPException(status_code=404, detail="File tidak ditemukan")

# Export Endpoints
@app.get("/api/export/summary")
async def export_summary_text(date: str = Query(...), format: str = Query("ekinerja"), user_name: Optional[str] = Query(None)):
    text = generate_daily_text_summary(date, format_type=format, user_name=user_name)
    return {"date": date, "format": format, "user_name": user_name, "summary": text}

@app.get("/api/export/excel")
async def export_excel(date: str = Query(...), user_name: Optional[str] = Query(None)):
    buffer = generate_excel_report(date, user_name=user_name)
    user_tag = f"_{user_name}" if user_name else ""
    filename = f"Rekap_Laporan_Kerja{user_tag}_{date}.xlsx"
    return StreamingResponse(
        buffer,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@app.get("/api/export/zip")
async def export_zip(date: str = Query(...), user_name: Optional[str] = Query(None)):
    buffer = generate_zip_bundle(date, user_name=user_name)
    user_tag = f"_{user_name}" if user_name else ""
    filename = f"Berkas_Laporan_dan_Bukti{user_tag}_{date}.zip"
    return StreamingResponse(
        buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

# Windows Local Folder Opener
@app.post("/api/open-folder")
async def open_local_folder(date: Optional[str] = None, user_name: Optional[str] = None):
    target_date = date or datetime.now().strftime("%Y-%m-%d")
    if user_name:
        clean_user = re.sub(r"[^\w\.-]", "_", user_name.strip()).strip("_")
        folder_path = STORAGE_DIR / clean_user / target_date
    else:
        folder_path = STORAGE_DIR

    folder_path.mkdir(parents=True, exist_ok=True)
    
    if sys.platform == "win32":
        try:
            os.startfile(folder_path)
            return {"success": True, "path": str(folder_path)}
        except Exception as e:
            return {"success": False, "error": str(e), "path": str(folder_path)}
    else:
        return {"success": True, "path": str(folder_path)}

# Settings APIs
@app.get("/api/settings")
async def get_settings_endpoint():
    return {
        "telegram_bot_token": get_setting("telegram_bot_token", TELEGRAM_BOT_TOKEN),
        "telegram_chat_id": get_setting("telegram_chat_id", TELEGRAM_CHAT_ID),
        "reminder_morning": get_setting("reminder_morning", REMINDER_MORNING),
        "reminder_evening": get_setting("reminder_evening", REMINDER_EVENING),
        "google_webhook_url": get_setting("google_webhook_url", ""),
        "storage_dir": str(STORAGE_DIR)
    }

@app.post("/api/settings")
async def save_settings_endpoint(payload: SettingsUpdate):
    token_changed = False
    if payload.telegram_bot_token is not None:
        new_token = payload.telegram_bot_token.strip()
        old_token = get_setting("telegram_bot_token", "")
        if new_token != old_token or not telegram_app:
            set_setting("telegram_bot_token", new_token)
            token_changed = True
    if payload.telegram_chat_id is not None:
        set_setting("telegram_chat_id", payload.telegram_chat_id.strip())
    if payload.reminder_morning is not None:
        set_setting("reminder_morning", payload.reminder_morning.strip())
    if payload.reminder_evening is not None:
        set_setting("reminder_evening", payload.reminder_evening.strip())
    if payload.google_webhook_url is not None:
        set_setting("google_webhook_url", payload.google_webhook_url.strip())

    if token_changed:
        await start_telegram_bot()

    return {"success": True, "message": "Pengaturan berhasil disimpan"}

@app.post("/api/test-google-sync")
async def test_google_sync():
    res = await send_to_google({"action": "test"})
    return res

@app.post("/api/test-reminder")
async def test_reminder():
    await send_telegram_alert(
        "🔔 *Uji Coba Notifikasi WorkLog Assistant*\n\n"
        "Halo! Bot Telegram Anda berhasil terhubung dengan sistem Web Dashboard dan siap mengirimkan notifikasi pengingat tugas & laporan kerja harian Anda."
    )
    return {"success": True, "message": "Pesan uji coba telah dikirim ke Telegram"}
