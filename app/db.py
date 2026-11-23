import sqlite3
import re
from datetime import datetime
from typing import List, Dict, Any, Optional
from app.config import DB_PATH

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_db()
    cursor = conn.cursor()

    # Users Table (Multi-User support)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT UNIQUE,
        full_name TEXT NOT NULL,
        username TEXT,
        folder_name TEXT NOT NULL,
        role TEXT DEFAULT 'Staff',
        created_at TEXT
    )
    """)

    # Tasks Table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT,
        user_name TEXT,
        title TEXT NOT NULL,
        description TEXT,
        received_from TEXT,
        received_at TEXT,
        deadline TEXT,
        priority TEXT DEFAULT 'Sedang',
        status TEXT DEFAULT 'Pending',
        created_at TEXT,
        completed_at TEXT,
        reminded_2h INTEGER DEFAULT 0
    )
    """)

    # Worklogs Table (Daily Activity Logs)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS worklogs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT,
        user_name TEXT,
        task_id INTEGER,
        date TEXT NOT NULL,
        start_time TEXT,
        end_time TEXT,
        activity_name TEXT NOT NULL,
        output TEXT,
        assigned_by TEXT,
        status TEXT DEFAULT 'Selesai',
        obstacles TEXT,
        created_at TEXT,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
    )
    """)

    # Evidence Files Table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS evidence_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT,
        user_name TEXT,
        worklog_id INTEGER,
        date TEXT NOT NULL,
        filename TEXT NOT NULL,
        original_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_type TEXT,
        file_size INTEGER,
        caption TEXT,
        created_at TEXT,
        FOREIGN KEY (worklog_id) REFERENCES worklogs(id) ON DELETE SET NULL
    )
    """)

    # App Settings
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT
    )
    """)

    # Migrations for drive_url and multi-user fields if not exist
    for col in ["drive_url", "telegram_id", "user_name"]:
        for tbl in ["evidence_files", "worklogs", "tasks"]:
            try:
                cursor.execute(f"ALTER TABLE {tbl} ADD COLUMN {col} TEXT")
            except Exception:
                pass

    conn.commit()
    conn.close()

# ----------------- Helper Functions -----------------

def dict_from_row(row: sqlite3.Row) -> Dict[str, Any]:
    if row is None:
        return None
    return dict(row)

# ----------------- Users CRUD (Multi-User) -----------------

def get_or_create_user(telegram_id: str, full_name: str, username: str = "") -> Dict[str, Any]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE telegram_id = ?", (str(telegram_id),))
    row = cursor.fetchone()
    if row:
        user = dict_from_row(row)
        # Update name if changed
        if user["full_name"] != full_name or user.get("username") != username:
            cursor.execute("UPDATE users SET full_name = ?, username = ? WHERE id = ?", (full_name, username, user["id"]))
            conn.commit()
            user["full_name"] = full_name
            user["username"] = username
        conn.close()
        return user

    # Create folder name (sanitized full_name, e.g. Budi_Santoso)
    clean_folder = re.sub(r"[^\w\.-]", "_", full_name.strip()).strip("_")
    if not clean_folder:
        clean_folder = f"User_{telegram_id}"

    now = datetime.now().isoformat()
    cursor.execute("""
        INSERT INTO users (telegram_id, full_name, username, folder_name, role, created_at)
        VALUES (?, ?, ?, ?, 'Staff', ?)
    """, (str(telegram_id), full_name, username, clean_folder, now))
    user_id = cursor.lastrowid
    conn.commit()

    cursor.execute("SELECT * FROM users WHERE id = ?", (user_id,))
    new_user = dict_from_row(cursor.fetchone())
    conn.close()
    return new_user

def get_all_users() -> List[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users ORDER BY full_name ASC")
    rows = cursor.fetchall()
    conn.close()
    return [dict_from_row(r) for r in rows]

def get_user_by_telegram_id(telegram_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE telegram_id = ?", (str(telegram_id),))
    row = cursor.fetchone()
    conn.close()
    return dict_from_row(row)

def get_user_by_name(full_name: str) -> Optional[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE full_name = ?", (full_name,))
    row = cursor.fetchone()
    conn.close()
    return dict_from_row(row)

def delete_user(user_id: int):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM users WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()

# Tasks CRUD
def create_task(title: str, description: str = "", received_from: str = "",
                received_at: str = None, deadline: str = None, priority: str = "Sedang",
                telegram_id: str = "", user_name: str = "") -> int:
    conn = get_db()
    cursor = conn.cursor()
    now = datetime.now().isoformat()
    if not received_at:
        received_at = now

    if user_name and not telegram_id:
        u = get_user_by_name(user_name)
        if u and u.get("telegram_id"):
            telegram_id = u["telegram_id"]
    elif telegram_id and not user_name:
        u = get_user_by_telegram_id(telegram_id)
        if u and u.get("full_name"):
            user_name = u["full_name"]

    cursor.execute("""
        INSERT INTO tasks (title, description, received_from, received_at, deadline, priority, status, created_at, telegram_id, user_name)
        VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?)
    """, (title, description, received_from, received_at, deadline, priority, now, telegram_id, user_name))
    task_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return task_id

def get_tasks(status: Optional[str] = None, telegram_id: Optional[str] = None, user_name: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    query = "SELECT * FROM tasks WHERE 1=1"
    params = []

    if status and status != "All":
        query += " AND status = ?"
        params.append(status)
    if telegram_id and user_name:
        query += " AND (telegram_id = ? OR user_name = ?)"
        params.extend([str(telegram_id), user_name])
    elif telegram_id:
        query += " AND telegram_id = ?"
        params.append(str(telegram_id))
    elif user_name:
        query += " AND user_name = ?"
        params.append(user_name)

    query += " ORDER BY CASE WHEN status='Pending' THEN 1 WHEN status='In Progress' THEN 2 ELSE 3 END, deadline ASC, id DESC"
    cursor.execute(query, tuple(params))
    rows = cursor.fetchall()
    conn.close()
    return [dict_from_row(r) for r in rows]

def get_task(task_id: int) -> Optional[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
    row = cursor.fetchone()
    conn.close()
    return dict_from_row(row)

def update_task_status(task_id: int, status: str):
    conn = get_db()
    cursor = conn.cursor()
    completed_at = datetime.now().isoformat() if status == "Selesai" else None
    cursor.execute("""
        UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?
    """, (status, completed_at, task_id))
    conn.commit()
    conn.close()

def delete_task(task_id: int):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    conn.commit()
    conn.close()

# Worklogs CRUD
def create_worklog(date: str, activity_name: str, output: str = "", start_time: str = "",
                   end_time: str = "", assigned_by: str = "", status: str = "Selesai",
                   obstacles: str = "", task_id: Optional[int] = None,
                   telegram_id: str = "", user_name: str = "") -> int:
    conn = get_db()
    cursor = conn.cursor()
    now = datetime.now().isoformat()

    if user_name and not telegram_id:
        u = get_user_by_name(user_name)
        if u and u.get("telegram_id"):
            telegram_id = u["telegram_id"]
    elif telegram_id and not user_name:
        u = get_user_by_telegram_id(telegram_id)
        if u and u.get("full_name"):
            user_name = u["full_name"]

    cursor.execute("""
        INSERT INTO worklogs (task_id, date, start_time, end_time, activity_name, output, assigned_by, status, obstacles, created_at, telegram_id, user_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (task_id, date, start_time, end_time, activity_name, output, assigned_by, status, obstacles, now, telegram_id, user_name))
    log_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return log_id

def get_worklogs_by_date(date_str: str, telegram_id: Optional[str] = None, user_name: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    query = """
        SELECT w.*, 
               (SELECT COUNT(*) FROM evidence_files e WHERE e.worklog_id = w.id) as evidence_count
        FROM worklogs w 
        WHERE w.date = ?
    """
    params = [date_str]
    if telegram_id and user_name:
        query += " AND (w.telegram_id = ? OR w.user_name = ?)"
        params.extend([str(telegram_id), user_name])
    elif telegram_id:
        query += " AND w.telegram_id = ?"
        params.append(str(telegram_id))
    elif user_name:
        query += " AND w.user_name = ?"
        params.append(user_name)

    query += " ORDER BY w.start_time ASC, w.id ASC"
    cursor.execute(query, tuple(params))
    rows = cursor.fetchall()
    result = []
    for r in rows:
        d = dict_from_row(r)
        # Fetch associated evidence
        cursor.execute("SELECT * FROM evidence_files WHERE worklog_id = ?", (d["id"],))
        d["evidences"] = [dict_from_row(ev) for ev in cursor.fetchall()]
        result.append(d)
    conn.close()
    return result

def get_worklog(log_id: int) -> Optional[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM worklogs WHERE id = ?", (log_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        return None
    d = dict_from_row(row)
    cursor.execute("SELECT * FROM evidence_files WHERE worklog_id = ?", (log_id,))
    d["evidences"] = [dict_from_row(ev) for ev in cursor.fetchall()]
    conn.close()
    return d

def delete_worklog(log_id: int):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM evidence_files WHERE worklog_id = ?", (log_id,))
    cursor.execute("DELETE FROM worklogs WHERE id = ?", (log_id,))
    conn.commit()
    conn.close()

# Evidence CRUD
def create_evidence(date_str: str, filename: str, original_name: str, file_path: str,
                    file_type: str, file_size: int, caption: str = "", worklog_id: Optional[int] = None,
                    telegram_id: str = "", user_name: str = "") -> int:
    conn = get_db()
    cursor = conn.cursor()
    now = datetime.now().isoformat()

    if user_name and not telegram_id:
        u = get_user_by_name(user_name)
        if u and u.get("telegram_id"):
            telegram_id = u["telegram_id"]
    elif telegram_id and not user_name:
        u = get_user_by_telegram_id(telegram_id)
        if u and u.get("full_name"):
            user_name = u["full_name"]

    cursor.execute("""
        INSERT INTO evidence_files (worklog_id, date, filename, original_name, file_path, file_type, file_size, caption, created_at, telegram_id, user_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (worklog_id, date_str, filename, original_name, file_path, file_type, file_size, caption, now, telegram_id, user_name))
    ev_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return ev_id

def get_evidences_by_date(date_str: str, telegram_id: Optional[str] = None, user_name: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    query = "SELECT * FROM evidence_files WHERE date = ?"
    params = [date_str]
    if telegram_id and user_name:
        query += " AND (telegram_id = ? OR user_name = ?)"
        params.extend([str(telegram_id), user_name])
    elif telegram_id:
        query += " AND telegram_id = ?"
        params.append(str(telegram_id))
    elif user_name:
        query += " AND user_name = ?"
        params.append(user_name)
    query += " ORDER BY id ASC"
    cursor.execute(query, tuple(params))
    rows = cursor.fetchall()
    conn.close()
    return [dict_from_row(r) for r in rows]

def delete_evidence(ev_id: int) -> Optional[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM evidence_files WHERE id = ?", (ev_id,))
    row = cursor.fetchone()
    if row:
        ev = dict_from_row(row)
        cursor.execute("DELETE FROM evidence_files WHERE id = ?", (ev_id,))
        conn.commit()
        conn.close()
        return ev
    conn.close()
    return None

def get_evidence(ev_id: int) -> Optional[Dict[str, Any]]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM evidence_files WHERE id = ?", (ev_id,))
    row = cursor.fetchone()
    conn.close()
    return dict_from_row(row)

def update_evidence_worklog(ev_id: int, worklog_id: int):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("UPDATE evidence_files SET worklog_id = ? WHERE id = ?", (worklog_id, ev_id))
    conn.commit()
    conn.close()

def update_evidence_drive_url(ev_id: int, drive_url: str):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("UPDATE evidence_files SET drive_url = ? WHERE id = ?", (drive_url, ev_id))
    conn.commit()
    conn.close()

def update_worklog_drive_url(log_id: int, drive_url: str):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("UPDATE worklogs SET drive_url = ? WHERE id = ?", (drive_url, log_id))
    conn.commit()
    conn.close()

def get_evidence_urls_for_worklog(worklog_id: int) -> List[str]:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT drive_url FROM evidence_files WHERE worklog_id = ? AND drive_url IS NOT NULL AND drive_url != ''", (worklog_id,))
    rows = cursor.fetchall()
    conn.close()
    urls = []
    for r in rows:
        u = r["drive_url"].strip()
        if u and u not in urls:
            urls.append(u)
    return urls

def consolidate_worklog_drive_urls(worklog_id: int) -> str:
    urls = get_evidence_urls_for_worklog(worklog_id)
    combined = "\n".join(urls) if urls else ""
    update_worklog_drive_url(worklog_id, combined)
    return combined

def complete_task_and_create_worklog(task_id: int, user_name: str = "", telegram_id: str = "") -> Optional[Dict[str, Any]]:
    task = get_task(task_id)
    if not task:
        return None

    update_task_status(task_id, "Selesai")
    
    # Resolve owner
    owner_name = user_name or task.get("user_name") or "Umum"
    owner_tg = telegram_id or task.get("telegram_id") or ""
    if not owner_name or owner_name == "Umum":
        if owner_tg:
            u = get_user_by_telegram_id(owner_tg)
            if u:
                owner_name = u["full_name"]

    now = datetime.now()
    today_str = now.strftime("%Y-%m-%d")
    current_time_str = now.strftime("%H:%M")

    # Check if a worklog for this task already exists today
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id FROM worklogs WHERE task_id = ? AND date = ?", (task_id, today_str))
    existing_log = cursor.fetchone()
    conn.close()

    if existing_log:
        log_id = existing_log["id"]
        is_new = False
    else:
        task_desc = (task.get("description") or "").strip()
        output_desc = f"Penyelesaian tugas: {task['title']}"
        if task_desc:
            output_desc += f" ({task_desc})"

        log_id = create_worklog(
            date=today_str,
            activity_name=f"Menyelesaikan tugas: {task['title']}",
            output=output_desc,
            start_time=current_time_str,
            end_time="",
            assigned_by=task.get("received_from") or "",
            status="Selesai",
            task_id=task_id,
            telegram_id=owner_tg,
            user_name=owner_name
        )
        is_new = True

    updated_task = get_task(task_id)
    worklog = get_worklog(log_id)
    return {
        "task": updated_task,
        "worklog": worklog,
        "worklog_id": log_id,
        "is_new_worklog": is_new,
        "user_name": owner_name,
        "date": today_str
    }

# Settings Helpers
def get_setting(key: str, default: str = "") -> str:
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT value FROM app_settings WHERE key = ?", (key,))
    row = cursor.fetchone()
    conn.close()
    return row["value"] if row else default

def set_setting(key: str, value: str):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", (key, str(value)))
    conn.commit()
    conn.close()
