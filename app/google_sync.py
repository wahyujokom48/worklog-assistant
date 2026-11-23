import os
import base64
import logging
import mimetypes
import httpx
from typing import Dict, Any, Optional
from app.db import get_setting

logger = logging.getLogger(__name__)

def get_google_webhook_url() -> str:
    return get_setting("google_webhook_url", "").strip()

async def send_to_google(payload: Dict[str, Any]) -> Dict[str, Any]:
    webhook_url = get_google_webhook_url()
    if not webhook_url:
        logger.debug("Google Webhook URL is not configured. Skipping Google sync.")
        return {"status": "skipped", "message": "Google Webhook belum dikonfigurasi"}

    try:
        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
            resp = await client.post(webhook_url, json=payload)
            if resp.status_code == 200:
                try:
                    return resp.json()
                except Exception:
                    if "<!DOCTYPE html>" in resp.text:
                        return {
                            "status": "error",
                            "message": "Apps Script meminta otentikasi login akun. Pastikan saat Deploy: 'Execute as' dipilih 'Me' dan 'Who has access' dipilih 'Anyone'."
                        }
                    return {"status": "success", "raw": resp.text}
            elif resp.status_code in [401, 403]:
                return {
                    "status": "error",
                    "code": resp.status_code,
                    "message": "Akses Ditolak (401/403). Di pengaturan Apps Script: ubah 'Execute as' menjadi 'Me' (Saya), dan 'Who has access' menjadi 'Anyone' (Siapa saja)."
                }
            else:
                logger.error(f"Google Webhook returned status {resp.status_code}: {resp.text}")
                return {"status": "error", "code": resp.status_code, "message": f"Status HTTP {resp.status_code}"}
    except Exception as e:
        logger.error(f"Error syncing with Google: {e}")
        return {"status": "error", "error": str(e)}

async def sync_worklog_to_google(worklog: Dict[str, Any], drive_url: str = ""):
    webhook_url = get_google_webhook_url()
    if not webhook_url:
        return
    payload = {
        "action": "add_worklog",
        "id": worklog.get("id", ""),
        "user_name": worklog.get("user_name", "Umum"),
        "date": worklog.get("date", ""),
        "start_time": worklog.get("start_time", ""),
        "end_time": worklog.get("end_time", ""),
        "activity_name": worklog.get("activity_name", ""),
        "output": worklog.get("output", ""),
        "assigned_by": worklog.get("assigned_by", ""),
        "status": worklog.get("status", "Selesai"),
        "obstacles": worklog.get("obstacles", ""),
        "drive_url": drive_url
    }
    return await send_to_google(payload)

async def update_worklog_evidence_in_google(worklog_id: int, activity_name: str, date: str, user_name: str, drive_url: str):
    webhook_url = get_google_webhook_url()
    if not webhook_url:
        return
    payload = {
        "action": "update_worklog_evidence",
        "worklog_id": worklog_id,
        "user_name": user_name or "Umum",
        "date": date or "",
        "activity_name": activity_name or "",
        "drive_url": drive_url or ""
    }
    return await send_to_google(payload)

async def update_task_status_in_google(task_id: int, status: str, user_name: str = "Umum"):
    webhook_url = get_google_webhook_url()
    if not webhook_url:
        return
    payload = {
        "action": "update_task_status",
        "id": task_id,
        "user_name": user_name or "Umum",
        "status": status
    }
    return await send_to_google(payload)

async def sync_task_to_google(task: Dict[str, Any]):
    webhook_url = get_google_webhook_url()
    if not webhook_url:
        return
    payload = {
        "action": "add_task",
        "id": task.get("id", ""),
        "user_name": task.get("user_name", "Umum"),
        "title": task.get("title", ""),
        "description": task.get("description", ""),
        "received_from": task.get("received_from", ""),
        "received_at": task.get("received_at", ""),
        "deadline": task.get("deadline", ""),
        "priority": task.get("priority", "Sedang"),
        "status": task.get("status", "Pending")
    }
    return await send_to_google(payload)

async def upload_evidence_to_google_drive(date_str: str, filename: str, file_path: str, caption: str = "", user_name: str = "Umum") -> Optional[str]:
    webhook_url = get_google_webhook_url()
    if not webhook_url:
        return None

    if not os.path.exists(file_path):
        logger.error(f"File {file_path} does not exist for Google Drive backup.")
        return None

    try:
        # Read and encode file bytes to base64
        with open(file_path, "rb") as f:
            file_bytes = f.read()
        base64_data = base64.b64encode(file_bytes).decode("utf-8")

        mime_type, _ = mimetypes.guess_type(file_path)
        if not mime_type:
            mime_type = "application/octet-stream"

        payload = {
            "action": "upload_evidence",
            "user_name": user_name,
            "date": date_str,
            "filename": filename,
            "mime_type": mime_type,
            "base64_data": base64_data,
            "caption": caption
        }

        res = await send_to_google(payload)
        if res.get("status") == "success" and res.get("file_url"):
            logger.info(f"File {filename} backed up to Google Drive: {res.get('file_url')}")
            return res.get("file_url")
        return None
    except Exception as e:
        logger.error(f"Failed to upload evidence to Google Drive: {e}")
        return None
