"""
Migrasi 1-klik: SQLite lokal (data/worklog.db) + file lokal (data/storage/)
ke Google Sheets (sebagai database utama Netlify) & Google Drive.

Cara pakai:
  1. Pastikan .env lokal berisi:
     GOOGLE_CLIENT_ID=...
     GOOGLE_CLIENT_SECRET=...
     GOOGLE_REFRESH_TOKEN=...
     GOOGLE_SPREADSHEET_ID=...
     (Opsional) GOOGLE_DRIVE_FOLDER_ID=...
  2. Jalankan:
     venv\\Scripts\\python.exe scripts\\migrate_local_to_google.py
"""

import json
import mimetypes
import os
import sqlite3
import sys
import urllib.parse
from pathlib import Path

import httpx
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = BASE_DIR / "data" / "worklog.db"
STORAGE_DIR = BASE_DIR / "data" / "storage"

load_dotenv(BASE_DIR / ".env")

CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
REFRESH_TOKEN = os.getenv("GOOGLE_REFRESH_TOKEN", "").strip()
SPREADSHEET_ID = os.getenv("GOOGLE_SPREADSHEET_ID", "").strip()
DRIVE_FOLDER_ID = os.getenv("GOOGLE_DRIVE_FOLDER_ID", "").strip()

SHEET_HEADERS = {
    "Laporan Harian": [
        "ID", "Tanggal", "Nama Pegawai", "Mulai", "Selesai", "Uraian Kegiatan",
        "Output / Hasil", "Pemberi Tugas", "Status", "Kendala", "Link Bukti Drive",
        "Telegram ID", "Task ID", "Created At",
    ],
    "Daftar Tugas": [
        "ID", "Nama Pegawai", "Judul Tugas", "Deskripsi", "Pemberi Tugas",
        "Diterima", "Deadline", "Prioritas", "Status", "Telegram ID",
        "Completed At", "Reminded 2H", "Created At",
    ],
    "Bukti Dukung": [
        "ID", "Worklog ID", "Tanggal", "Nama Pegawai", "Nama File", "Nama Asli",
        "Tipe", "Ukuran", "Caption", "Drive File ID", "Link Drive",
        "Telegram ID", "Created At",
    ],
    "Pegawai": [
        "ID", "Telegram ID", "Nama Lengkap", "Username", "Folder Drive",
        "Role", "Created At",
    ],
    "Pengaturan": ["Key", "Value"],
}


def get_access_token(client: httpx.Client) -> str:
    res = client.post(
        "https://oauth2.googleapis.com/token",
        data={
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "refresh_token": REFRESH_TOKEN,
            "grant_type": "refresh_token",
        },
    )
    res.raise_for_status()
    return res.json()["access_token"]


def ensure_sheets(client: httpx.Client, headers: dict):
    meta = client.get(
        f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}?fields=sheets.properties.title",
        headers=headers,
    )
    meta.raise_for_status()
    existing = {s["properties"]["title"] for s in meta.json().get("sheets", [])}
    missing = [t for t in SHEET_HEADERS if t not in existing]
    if missing:
        client.post(
            f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}:batchUpdate",
            headers=headers,
            json={"requests": [{"addSheet": {"properties": {"title": t}}} for t in missing]},
        ).raise_for_status()

    for title, cols in SHEET_HEADERS.items():
        rng = urllib.parse.quote(f"'{title}'!A1:N1")
        r = client.get(
            f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}/values/{rng}",
            headers=headers,
        )
        vals = r.json().get("values", []) if r.status_code == 200 else []
        if not vals:
            rng_put = urllib.parse.quote(f"'{title}'!A1")
            client.put(
                f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}/values/{rng_put}?valueInputOption=RAW",
                headers=headers,
                json={"values": [cols]},
            ).raise_for_status()


def get_existing_ids(client: httpx.Client, headers: dict, sheet_name: str) -> set[str]:
    rng = urllib.parse.quote(f"'{sheet_name}'!A:A")
    r = client.get(
        f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}/values/{rng}",
        headers=headers,
    )
    if r.status_code != 200:
        return set()
    rows = r.json().get("values", [])
    return {row[0].strip() for row in rows[1:] if row and row[0].strip()}


def append_rows(client: httpx.Client, headers: dict, sheet_name: str, rows: list[list[str]]):
    if not rows:
        return
    rng = urllib.parse.quote(f"'{sheet_name}'!A:N")
    res = client.post(
        f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}/values/{rng}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",
        headers=headers,
        json={"values": rows},
    )
    res.raise_for_status()


def find_or_create_folder(client: httpx.Client, headers: dict, name: str, parent_id: str | None = None) -> str:
    escaped = name.replace("'", "\\'")
    q = f"mimeType='application/vnd.google-apps.folder' and name='{escaped}' and trashed=false"
    if parent_id:
        q += f" and '{parent_id}' in parents"
    r = client.get(
        f"https://www.googleapis.com/drive/v3/files?q={urllib.parse.quote(q)}&fields=files(id)&pageSize=1",
        headers=headers,
    )
    if r.status_code == 200 and r.json().get("files"):
        return r.json()["files"][0]["id"]
    body = {"name": name, "mimeType": "application/vnd.google-apps.folder"}
    if parent_id:
        body["parents"] = [parent_id]
    c = client.post(
        "https://www.googleapis.com/drive/v3/files?fields=id",
        headers=headers,
        json=body,
    )
    c.raise_for_status()
    return c.json()["id"]


def upload_to_drive(client: httpx.Client, headers: dict, root_id: str, user_name: str, date_str: str, file_path: Path, original_name: str) -> tuple[str, str]:
    user_folder = find_or_create_folder(client, headers, user_name or "Umum", root_id)
    date_folder = find_or_create_folder(client, headers, date_str or "Tanpa_Tanggal", user_folder)
    mime_type, _ = mimetypes.guess_type(str(file_path))
    mime_type = mime_type or "application/octet-stream"

    boundary = "worklog_migrate_boundary"
    meta_json = json.dumps({"name": original_name, "parents": [date_folder]}).encode("utf-8")
    file_bytes = file_path.read_bytes()
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode()
        + meta_json
        + f"\r\n--{boundary}\r\nContent-Type: {mime_type}\r\n\r\n".encode()
        + file_bytes
        + f"\r\n--{boundary}--".encode()
    )
    up_headers = {
        **headers,
        "Content-Type": f"multipart/related; boundary={boundary}",
    }
    res = client.post(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
        headers=up_headers,
        content=body,
    )
    res.raise_for_status()
    data = res.json()
    fid = data["id"]
    return fid, data.get("webViewLink") or f"https://drive.google.com/file/d/{fid}/view"


DEFAULT_SPREADSHEET_NAME = "WorkLog_Assistant_Database"


def resolve_spreadsheet_id(client: httpx.Client, headers: dict, root_folder_id: str) -> str:
    global SPREADSHEET_ID
    if SPREADSHEET_ID:
        return SPREADSHEET_ID

    q = f"mimeType='application/vnd.google-apps.spreadsheet' and name='{DEFAULT_SPREADSHEET_NAME}' and trashed=false"
    r = client.get(
        f"https://www.googleapis.com/drive/v3/files?q={urllib.parse.quote(q)}&fields=files(id)&orderBy=createdTime&pageSize=1",
        headers=headers,
    )
    if r.status_code == 200 and r.json().get("files"):
        SPREADSHEET_ID = r.json()["files"][0]["id"]
        print(f"   -> Menggunakan Spreadsheet yang sudah ada: {SPREADSHEET_ID}")
        return SPREADSHEET_ID

    c = client.post(
        "https://sheets.googleapis.com/v4/spreadsheets",
        headers=headers,
        json={
            "properties": {"title": DEFAULT_SPREADSHEET_NAME},
            "sheets": [{"properties": {"title": t}} for t in SHEET_HEADERS],
        },
    )
    c.raise_for_status()
    SPREADSHEET_ID = c.json()["spreadsheetId"]
    print(f"   -> Spreadsheet baru otomatis dibuat: {DEFAULT_SPREADSHEET_NAME} ({SPREADSHEET_ID})")
    try:
        client.patch(
            f"https://www.googleapis.com/drive/v3/files/{SPREADSHEET_ID}?addParents={urllib.parse.quote(root_folder_id)}&fields=id",
            headers=headers,
        )
    except Exception:
        pass
    return SPREADSHEET_ID


def main():
    missing = [k for k, v in {
        "GOOGLE_CLIENT_ID": CLIENT_ID,
        "GOOGLE_CLIENT_SECRET": CLIENT_SECRET,
        "GOOGLE_REFRESH_TOKEN": REFRESH_TOKEN,
    }.items() if not v]

    if missing:
        print(f"[ERROR] Env var berikut belum diisi di .env lokal: {', '.join(missing)}")
        sys.exit(1)

    if not DB_PATH.exists():
        print(f"[ERROR] File SQLite tidak ditemukan di {DB_PATH}")
        sys.exit(1)

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    with httpx.Client(timeout=60.0) as client:
        print("1. Mengambil Google OAuth2 Access Token...")
        token = get_access_token(client)
        headers = {"Authorization": f"Bearer {token}"}

        root_folder_id = DRIVE_FOLDER_ID or find_or_create_folder(client, headers, "Laporan_Kerja")
        resolve_spreadsheet_id(client, headers, root_folder_id)

        print("2. Memastikan 5 tab Google Sheets siap...")
        ensure_sheets(client, headers)

        # 1. Pegawai
        existing_users = get_existing_ids(client, headers, "Pegawai")
        user_rows = []
        for r in cur.execute("SELECT * FROM users ORDER BY id ASC"):
            if str(r["id"]) in existing_users:
                continue
            user_rows.append([
                str(r["id"]), r["telegram_id"] or "", r["full_name"] or "",
                r["username"] or "", r["folder_name"] or "Umum",
                r["role"] or "Staff", r["created_at"] or "",
            ])
        append_rows(client, headers, "Pegawai", user_rows)
        print(f"   -> Pegawai dipindahkan: {len(user_rows)} baris")

        # 2. Daftar Tugas
        existing_tasks = get_existing_ids(client, headers, "Daftar Tugas")
        task_rows = []
        for r in cur.execute("SELECT * FROM tasks ORDER BY id ASC"):
            if str(r["id"]) in existing_tasks:
                continue
            task_rows.append([
                str(r["id"]), r["user_name"] or "Umum", r["title"] or "",
                r["description"] or "", r["received_from"] or "",
                r["received_at"] or "", r["deadline"] or "",
                r["priority"] or "Sedang", r["status"] or "Pending",
                r["telegram_id"] or "", r["completed_at"] or "",
                "TRUE" if r["reminded_2h"] else "FALSE", r["created_at"] or "",
            ])
        append_rows(client, headers, "Daftar Tugas", task_rows)
        print(f"   -> Daftar Tugas dipindahkan: {len(task_rows)} baris")

        # 3. Bukti Dukung (upload ke Drive jika belum ada drive_url)
        existing_ev = get_existing_ids(client, headers, "Bukti Dukung")
        ev_rows = []
        wl_drive_map: dict[int, list[str]] = {}
        for r in cur.execute("SELECT * FROM evidence_files ORDER BY id ASC"):
            drive_url = (r["drive_url"] or "").strip()
            drive_file_id = ""
            if not drive_url:
                local_candidates = [
                    Path(r["file_path"]) if r["file_path"] else None,
                    STORAGE_DIR / (r["filename"] or ""),
                ]
                local_file = next((p for p in local_candidates if p and p.exists() and p.is_file()), None)
                if local_file:
                    print(f"   -> Mengunggah bukti lokal ke Drive: {r['original_name']}...")
                    try:
                        drive_file_id, drive_url = upload_to_drive(
                            client, headers, root_folder_id,
                            r["user_name"] or "Umum", r["date"] or "",
                            local_file, r["original_name"] or local_file.name,
                        )
                    except Exception as e:
                        print(f"      [WARN] Gagal unggah {r['original_name']}: {e}")

            if r["worklog_id"] and drive_url:
                wl_drive_map.setdefault(int(r["worklog_id"]), []).append(drive_url)

            if str(r["id"]) in existing_ev:
                continue
            ev_rows.append([
                str(r["id"]),
                str(r["worklog_id"]) if r["worklog_id"] is not None else "",
                r["date"] or "", r["user_name"] or "Umum",
                r["filename"] or "", r["original_name"] or "",
                r["file_type"] or "file", str(r["file_size"] or 0),
                r["caption"] or "", drive_file_id, drive_url,
                r["telegram_id"] or "", r["created_at"] or "",
            ])
        append_rows(client, headers, "Bukti Dukung", ev_rows)
        print(f"   -> Bukti Dukung dipindahkan: {len(ev_rows)} baris")

        # 4. Laporan Harian
        existing_wl = get_existing_ids(client, headers, "Laporan Harian")
        wl_rows = []
        for r in cur.execute("SELECT * FROM worklogs ORDER BY id ASC"):
            if str(r["id"]) in existing_wl:
                continue
            existing_url = (r["drive_url"] or "").strip()
            merged_urls = list(dict.fromkeys(
                ([existing_url] if existing_url else []) + wl_drive_map.get(int(r["id"]), [])
            ))
            wl_rows.append([
                str(r["id"]), r["date"] or "", r["user_name"] or "Umum",
                r["start_time"] or "", r["end_time"] or "",
                r["activity_name"] or "", r["output"] or "",
                r["assigned_by"] or "", r["status"] or "Selesai",
                r["obstacles"] or "", "\n".join(merged_urls),
                r["telegram_id"] or "",
                str(r["task_id"]) if r["task_id"] is not None else "",
                r["created_at"] or "",
            ])
        append_rows(client, headers, "Laporan Harian", wl_rows)
        print(f"   -> Laporan Harian dipindahkan: {len(wl_rows)} baris")

    conn.close()
    print("\n✅ Selesai! Semua data lokal berhasil dipindahkan ke Google Sheets & Google Drive.")


if __name__ == "__main__":
    main()
