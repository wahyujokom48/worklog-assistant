import { getDatabase } from "@netlify/database";
import { getEnv } from "./env.js";
import { getCurrentTimeStr, getTodayStr } from "./time.js";

export interface UserRow {
  id: number;
  telegram_id: string;
  full_name: string;
  username: string;
  folder_name: string;
  role: string;
  created_at: string;
}

export interface TaskRow {
  id: number;
  telegram_id: string;
  user_name: string;
  title: string;
  description: string;
  received_from: string;
  received_at: string;
  deadline: string | null;
  priority: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  reminded_2h: boolean;
}

export interface EvidenceRow {
  id: number;
  telegram_id: string;
  user_name: string;
  worklog_id: number | null;
  date: string;
  filename: string;
  original_name: string;
  file_type: string;
  file_size: number;
  caption: string;
  drive_file_id: string;
  drive_url: string;
  created_at: string;
}

export interface WorklogRow {
  id: number;
  telegram_id: string;
  user_name: string;
  task_id: number | null;
  date: string;
  start_time: string;
  end_time: string;
  activity_name: string;
  output: string;
  assigned_by: string;
  status: string;
  obstacles: string;
  drive_url: string;
  created_at: string;
  evidence_count?: number;
  evidences?: EvidenceRow[];
}

let cachedDb: ReturnType<typeof getDatabase> | null = null;

export function getDb() {
  if (!cachedDb) {
    const customUrl = getEnv("DATABASE_URL");
    cachedDb = customUrl ? getDatabase({ connectionString: customUrl }) : getDatabase();
  }
  return cachedDb;
}

// ----------------- Settings -----------------

export async function getSetting(key: string, defaultValue = ""): Promise<string> {
  const db = getDb();
  const rows = await db.sql<{ value: string }>`
    SELECT value FROM app_settings WHERE key = ${key} LIMIT 1
  `;
  return rows[0]?.value ?? defaultValue;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = getDb();
  await db.sql`
    INSERT INTO app_settings (key, value)
    VALUES (${key}, ${value})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
  `;
}

export async function getAllSettings(): Promise<Record<string, string>> {
  const db = getDb();
  const rows = await db.sql<{ key: string; value: string }>`
    SELECT key, value FROM app_settings
  `;
  const out: Record<string, string> = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

// ----------------- Users -----------------

export async function getOrCreateUser(
  telegramId: string,
  fullName: string,
  username = ""
): Promise<UserRow> {
  const db = getDb();
  const tid = String(telegramId).trim();
  const cleanName = fullName.trim() || `User_${tid}`;
  const cleanUser = username.trim();

  const existing = await db.sql<UserRow>`
    SELECT * FROM users WHERE telegram_id = ${tid} LIMIT 1
  `;
  if (existing[0]) {
    const u = existing[0];
    if (u.full_name !== cleanName || u.username !== cleanUser) {
      const updated = await db.sql<UserRow>`
        UPDATE users
        SET full_name = ${cleanName}, username = ${cleanUser}
        WHERE id = ${u.id}
        RETURNING *
      `;
      return updated[0] ?? u;
    }
    return u;
  }

  const folderName =
    cleanName.replace(/[^\w.-]/g, "_").replace(/^_+|_+$/g, "") || `User_${tid}`;

  const inserted = await db.sql<UserRow>`
    INSERT INTO users (telegram_id, full_name, username, folder_name, role)
    VALUES (${tid}, ${cleanName}, ${cleanUser}, ${folderName}, 'Staff')
    RETURNING *
  `;
  return inserted[0];
}

export async function getAllUsers(): Promise<UserRow[]> {
  const db = getDb();
  return await db.sql<UserRow>`SELECT * FROM users ORDER BY full_name ASC`;
}

export async function getUserByTelegramId(telegramId: string): Promise<UserRow | null> {
  const db = getDb();
  const rows = await db.sql<UserRow>`
    SELECT * FROM users WHERE telegram_id = ${String(telegramId)} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function getUserByName(fullName: string): Promise<UserRow | null> {
  const db = getDb();
  const rows = await db.sql<UserRow>`
    SELECT * FROM users WHERE full_name = ${fullName} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function deleteUser(userId: number): Promise<void> {
  const db = getDb();
  await db.sql`DELETE FROM users WHERE id = ${userId}`;
}

// ----------------- Tasks -----------------

export async function createTask(input: {
  title: string;
  description?: string;
  received_from?: string;
  received_at?: string | null;
  deadline?: string | null;
  priority?: string;
  status?: string;
  telegram_id?: string;
  user_name?: string;
}): Promise<TaskRow> {
  const db = getDb();
  let tgId = (input.telegram_id || "").trim();
  let uName = (input.user_name || "").trim();

  if (uName && !tgId) {
    const u = await getUserByName(uName);
    if (u?.telegram_id) tgId = u.telegram_id;
  } else if (tgId && !uName) {
    const u = await getUserByTelegramId(tgId);
    if (u?.full_name) uName = u.full_name;
  }
  if (!uName) uName = "Umum";

  const rows = await db.sql<TaskRow>`
    INSERT INTO tasks (
      title, description, received_from, received_at, deadline,
      priority, status, telegram_id, user_name
    )
    VALUES (
      ${input.title.trim()},
      ${(input.description || "").trim()},
      ${(input.received_from || "").trim()},
      COALESCE(${input.received_at ?? null}::timestamptz, NOW()),
      ${input.deadline ?? null}::timestamptz,
      ${input.priority || "Sedang"},
      ${input.status || "Pending"},
      ${tgId},
      ${uName}
    )
    RETURNING *
  `;
  return rows[0];
}

export async function getTasks(filters?: {
  status?: string | null;
  activeOnly?: boolean;
  telegram_id?: string | null;
  user_name?: string | null;
}): Promise<TaskRow[]> {
  const db = getDb();
  const conditions: string[] = ["1=1"];
  const params: unknown[] = [];
  let idx = 1;

  if (filters?.activeOnly) {
    conditions.push(`status IN ('Pending', 'In Progress')`);
  } else if (filters?.status && filters.status !== "All") {
    conditions.push(`status = $${idx++}`);
    params.push(filters.status);
  }

  if (filters?.telegram_id && filters?.user_name) {
    conditions.push(`(telegram_id = $${idx++} OR user_name = $${idx++})`);
    params.push(String(filters.telegram_id), filters.user_name);
  } else if (filters?.telegram_id) {
    conditions.push(`telegram_id = $${idx++}`);
    params.push(String(filters.telegram_id));
  } else if (filters?.user_name) {
    conditions.push(`user_name = $${idx++}`);
    params.push(filters.user_name);
  }

  const query = `
    SELECT * FROM tasks
    WHERE ${conditions.join(" AND ")}
    ORDER BY
      CASE WHEN status = 'In Progress' THEN 1 WHEN status = 'Pending' THEN 2 ELSE 3 END,
      deadline ASC NULLS LAST,
      id DESC
  `;
  return (await db.sql.unsafe(query, params)) as TaskRow[];
}

export async function getTask(taskId: number): Promise<TaskRow | null> {
  const db = getDb();
  const rows = await db.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId} LIMIT 1`;
  return rows[0] ?? null;
}

export async function updateTask(
  taskId: number,
  patch: Partial<{
    title: string;
    description: string;
    received_from: string;
    deadline: string | null;
    priority: string;
    status: string;
    user_name: string;
  }>
): Promise<TaskRow | null> {
  const current = await getTask(taskId);
  if (!current) return null;

  const nextStatus = patch.status ?? current.status;
  const completedAt =
    nextStatus === "Selesai"
      ? current.completed_at || new Date().toISOString()
      : null;

  const db = getDb();
  const rows = await db.sql<TaskRow>`
    UPDATE tasks
    SET
      title = ${patch.title !== undefined ? patch.title.trim() : current.title},
      description = ${patch.description !== undefined ? patch.description.trim() : current.description},
      received_from = ${patch.received_from !== undefined ? patch.received_from.trim() : current.received_from},
      deadline = ${patch.deadline !== undefined ? patch.deadline : current.deadline}::timestamptz,
      priority = ${patch.priority ?? current.priority},
      status = ${nextStatus},
      user_name = ${patch.user_name ?? current.user_name},
      completed_at = ${completedAt}::timestamptz
    WHERE id = ${taskId}
    RETURNING *
  `;
  return rows[0] ?? null;
}

export async function markTaskReminded2h(taskId: number): Promise<void> {
  const db = getDb();
  await db.sql`UPDATE tasks SET reminded_2h = TRUE WHERE id = ${taskId}`;
}

export async function deleteTask(taskId: number): Promise<boolean> {
  const db = getDb();
  const rows = await db.sql<{ id: number }>`
    DELETE FROM tasks WHERE id = ${taskId} RETURNING id
  `;
  return rows.length > 0;
}

// ----------------- Worklogs -----------------

export async function createWorklog(input: {
  date?: string;
  activity_name: string;
  output?: string;
  start_time?: string;
  end_time?: string;
  assigned_by?: string;
  status?: string;
  obstacles?: string;
  task_id?: number | null;
  telegram_id?: string;
  user_name?: string;
  drive_url?: string;
}): Promise<WorklogRow> {
  const db = getDb();
  let tgId = (input.telegram_id || "").trim();
  let uName = (input.user_name || "").trim();

  if (uName && !tgId) {
    const u = await getUserByName(uName);
    if (u?.telegram_id) tgId = u.telegram_id;
  } else if (tgId && !uName) {
    const u = await getUserByTelegramId(tgId);
    if (u?.full_name) uName = u.full_name;
  }
  if (!uName) uName = "Umum";

  const rows = await db.sql<WorklogRow>`
    INSERT INTO worklogs (
      task_id, date, start_time, end_time, activity_name, output,
      assigned_by, status, obstacles, drive_url, telegram_id, user_name
    )
    VALUES (
      ${input.task_id ?? null},
      ${input.date || getTodayStr()},
      ${(input.start_time || "").trim()},
      ${(input.end_time || "").trim()},
      ${input.activity_name.trim()},
      ${(input.output || "").trim()},
      ${(input.assigned_by || "").trim()},
      ${input.status || "Selesai"},
      ${(input.obstacles || "").trim()},
      ${(input.drive_url || "").trim()},
      ${tgId},
      ${uName}
    )
    RETURNING *
  `;
  return { ...rows[0], evidences: [], evidence_count: 0 };
}

/**
 * Fetches worklogs for a date with all linked evidences in just 2 queries (no N+1!).
 */
export async function getWorklogsByDate(
  dateStr: string,
  filters?: { telegram_id?: string | null; user_name?: string | null }
): Promise<WorklogRow[]> {
  const db = getDb();
  const conditions: string[] = ["date = $1"];
  const params: unknown[] = [dateStr];
  let idx = 2;

  if (filters?.telegram_id && filters?.user_name) {
    conditions.push(`(telegram_id = $${idx++} OR user_name = $${idx++})`);
    params.push(String(filters.telegram_id), filters.user_name);
  } else if (filters?.telegram_id) {
    conditions.push(`telegram_id = $${idx++}`);
    params.push(String(filters.telegram_id));
  } else if (filters?.user_name) {
    conditions.push(`user_name = $${idx++}`);
    params.push(filters.user_name);
  }

  const logs = (await db.sql.unsafe(
    `SELECT * FROM worklogs WHERE ${conditions.join(" AND ")} ORDER BY start_time ASC, id ASC`,
    params
  )) as WorklogRow[];

  if (logs.length === 0) return [];

  const ids = logs.map((l) => l.id);
  const evidences = await db.sql<EvidenceRow>`
    SELECT * FROM evidence_files
    WHERE worklog_id = ANY(${ids}::int[])
    ORDER BY id ASC
  `;

  const evByLog = new Map<number, EvidenceRow[]>();
  for (const ev of evidences) {
    if (ev.worklog_id == null) continue;
    const arr = evByLog.get(ev.worklog_id) || [];
    arr.push(ev);
    evByLog.set(ev.worklog_id, arr);
  }

  return logs.map((l) => {
    const evs = evByLog.get(l.id) || [];
    return { ...l, evidences: evs, evidence_count: evs.length };
  });
}

export async function getWorklog(logId: number): Promise<WorklogRow | null> {
  const db = getDb();
  const rows = await db.sql<WorklogRow>`
    SELECT * FROM worklogs WHERE id = ${logId} LIMIT 1
  `;
  if (!rows[0]) return null;
  const evidences = await db.sql<EvidenceRow>`
    SELECT * FROM evidence_files WHERE worklog_id = ${logId} ORDER BY id ASC
  `;
  return { ...rows[0], evidences, evidence_count: evidences.length };
}

export async function updateWorklog(
  logId: number,
  patch: Partial<{
    date: string;
    start_time: string;
    end_time: string;
    activity_name: string;
    output: string;
    assigned_by: string;
    status: string;
    obstacles: string;
    drive_url: string;
    user_name: string;
  }>
): Promise<WorklogRow | null> {
  const current = await getWorklog(logId);
  if (!current) return null;

  const db = getDb();
  const rows = await db.sql<WorklogRow>`
    UPDATE worklogs
    SET
      date = ${patch.date ?? current.date},
      start_time = ${patch.start_time !== undefined ? patch.start_time.trim() : current.start_time},
      end_time = ${patch.end_time !== undefined ? patch.end_time.trim() : current.end_time},
      activity_name = ${patch.activity_name !== undefined ? patch.activity_name.trim() : current.activity_name},
      output = ${patch.output !== undefined ? patch.output.trim() : current.output},
      assigned_by = ${patch.assigned_by !== undefined ? patch.assigned_by.trim() : current.assigned_by},
      status = ${patch.status ?? current.status},
      obstacles = ${patch.obstacles !== undefined ? patch.obstacles.trim() : current.obstacles},
      drive_url = ${patch.drive_url !== undefined ? patch.drive_url.trim() : current.drive_url},
      user_name = ${patch.user_name ?? current.user_name}
    WHERE id = ${logId}
    RETURNING *
  `;
  return rows[0] ? { ...rows[0], evidences: current.evidences || [], evidence_count: current.evidence_count || 0 } : null;
}

export async function deleteWorklog(logId: number): Promise<boolean> {
  const db = getDb();
  await db.sql`DELETE FROM evidence_files WHERE worklog_id = ${logId}`;
  const rows = await db.sql<{ id: number }>`
    DELETE FROM worklogs WHERE id = ${logId} RETURNING id
  `;
  return rows.length > 0;
}

// ----------------- Evidence -----------------

export async function createEvidence(input: {
  date: string;
  filename: string;
  original_name: string;
  file_type: string;
  file_size: number;
  caption?: string;
  worklog_id?: number | null;
  telegram_id?: string;
  user_name?: string;
  drive_file_id?: string;
  drive_url?: string;
}): Promise<EvidenceRow> {
  const db = getDb();
  const rows = await db.sql<EvidenceRow>`
    INSERT INTO evidence_files (
      worklog_id, date, filename, original_name, file_type, file_size,
      caption, drive_file_id, drive_url, telegram_id, user_name
    )
    VALUES (
      ${input.worklog_id ?? null},
      ${input.date},
      ${input.filename},
      ${input.original_name},
      ${input.file_type},
      ${input.file_size},
      ${input.caption || ""},
      ${input.drive_file_id || ""},
      ${input.drive_url || ""},
      ${input.telegram_id || ""},
      ${input.user_name || "Umum"}
    )
    RETURNING *
  `;
  return rows[0];
}

export async function getEvidence(evId: number): Promise<EvidenceRow | null> {
  const db = getDb();
  const rows = await db.sql<EvidenceRow>`
    SELECT * FROM evidence_files WHERE id = ${evId} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function getEvidencesByDate(
  dateStr: string,
  filters?: { telegram_id?: string | null; user_name?: string | null }
): Promise<EvidenceRow[]> {
  const db = getDb();
  const conditions: string[] = ["date = $1"];
  const params: unknown[] = [dateStr];
  let idx = 2;

  if (filters?.telegram_id && filters?.user_name) {
    conditions.push(`(telegram_id = $${idx++} OR user_name = $${idx++})`);
    params.push(String(filters.telegram_id), filters.user_name);
  } else if (filters?.telegram_id) {
    conditions.push(`telegram_id = $${idx++}`);
    params.push(String(filters.telegram_id));
  } else if (filters?.user_name) {
    conditions.push(`user_name = $${idx++}`);
    params.push(filters.user_name);
  }

  return (await db.sql.unsafe(
    `SELECT * FROM evidence_files WHERE ${conditions.join(" AND ")} ORDER BY id ASC`,
    params
  )) as EvidenceRow[];
}

export async function updateEvidenceWorklog(evId: number, worklogId: number): Promise<void> {
  const db = getDb();
  await db.sql`UPDATE evidence_files SET worklog_id = ${worklogId} WHERE id = ${evId}`;
}

export async function deleteEvidence(evId: number): Promise<EvidenceRow | null> {
  const db = getDb();
  const rows = await db.sql<EvidenceRow>`
    DELETE FROM evidence_files WHERE id = ${evId} RETURNING *
  `;
  return rows[0] ?? null;
}

export async function consolidateWorklogDriveUrls(worklogId: number): Promise<string> {
  const db = getDb();
  const rows = await db.sql<{ drive_url: string }>`
    SELECT drive_url FROM evidence_files
    WHERE worklog_id = ${worklogId} AND drive_url IS NOT NULL AND drive_url <> ''
    ORDER BY id ASC
  `;
  const uniqueUrls = [...new Set(rows.map((r) => r.drive_url.trim()).filter(Boolean))];
  const combined = uniqueUrls.join("\n");
  await db.sql`UPDATE worklogs SET drive_url = ${combined} WHERE id = ${worklogId}`;
  return combined;
}

// ----------------- Workflow Helpers -----------------

export async function completeTaskAndCreateWorklog(
  taskId: number,
  userName = "",
  telegramId = ""
): Promise<{
  task: TaskRow;
  worklog: WorklogRow;
  isNewWorklog: boolean;
} | null> {
  const task = await getTask(taskId);
  if (!task) return null;

  const updatedTask = await updateTask(taskId, { status: "Selesai" });
  if (!updatedTask) return null;

  const ownerName = userName || task.user_name || "Umum";
  const ownerTg = telegramId || task.telegram_id || "";
  const todayStr = getTodayStr();
  const nowTime = getCurrentTimeStr();

  const db = getDb();
  const existing = await db.sql<{ id: number }>`
    SELECT id FROM worklogs WHERE task_id = ${taskId} AND date = ${todayStr} LIMIT 1
  `;

  if (existing[0]) {
    const wl = (await getWorklog(existing[0].id))!;
    return { task: updatedTask, worklog: wl, isNewWorklog: false };
  }

  const outputDesc = task.description
    ? `Penyelesaian tugas: ${task.title} (${task.description})`
    : `Penyelesaian tugas: ${task.title}`;

  const worklog = await createWorklog({
    date: todayStr,
    activity_name: `Menyelesaikan tugas: ${task.title}`,
    output: outputDesc,
    start_time: nowTime,
    end_time: "",
    assigned_by: task.received_from || "",
    status: "Selesai",
    task_id: taskId,
    telegram_id: ownerTg,
    user_name: ownerName,
  });

  return { task: updatedTask, worklog, isNewWorklog: true };
}

export async function moveWorklogToTask(logId: number): Promise<TaskRow | null> {
  const wl = await getWorklog(logId);
  if (!wl) return null;
  const task = await createTask({
    title: wl.activity_name,
    description: wl.output,
    received_from: wl.assigned_by,
    priority: "Sedang",
    status: wl.status === "Sedang Dikerjakan" ? "In Progress" : "Pending",
    telegram_id: wl.telegram_id,
    user_name: wl.user_name,
  });
  await deleteWorklog(logId);
  return task;
}

export async function moveTaskToWorklog(
  taskId: number,
  status: "Selesai" | "Sedang Dikerjakan" = "Selesai"
): Promise<WorklogRow | null> {
  const task = await getTask(taskId);
  if (!task) return null;
  const wl = await createWorklog({
    date: getTodayStr(),
    activity_name: task.title,
    output: task.description,
    start_time: getCurrentTimeStr(),
    assigned_by: task.received_from,
    status,
    telegram_id: task.telegram_id,
    user_name: task.user_name,
  });
  await deleteTask(taskId);
  return wl;
}

export async function searchRecords(
  query: string,
  telegramId?: string
): Promise<{ worklogs: WorklogRow[]; tasks: TaskRow[] }> {
  const db = getDb();
  const pattern = `%${query.trim()}%`;

  const worklogs = telegramId
    ? await db.sql<WorklogRow>`
        SELECT * FROM worklogs
        WHERE telegram_id = ${telegramId}
          AND (activity_name ILIKE ${pattern} OR output ILIKE ${pattern} OR assigned_by ILIKE ${pattern})
        ORDER BY date DESC, id DESC
        LIMIT 8
      `
    : await db.sql<WorklogRow>`
        SELECT * FROM worklogs
        WHERE activity_name ILIKE ${pattern} OR output ILIKE ${pattern} OR assigned_by ILIKE ${pattern}
        ORDER BY date DESC, id DESC
        LIMIT 8
      `;

  const tasks = telegramId
    ? await db.sql<TaskRow>`
        SELECT * FROM tasks
        WHERE telegram_id = ${telegramId}
          AND (title ILIKE ${pattern} OR description ILIKE ${pattern} OR received_from ILIKE ${pattern})
        ORDER BY id DESC
        LIMIT 8
      `
    : await db.sql<TaskRow>`
        SELECT * FROM tasks
        WHERE title ILIKE ${pattern} OR description ILIKE ${pattern} OR received_from ILIKE ${pattern}
        ORDER BY id DESC
        LIMIT 8
      `;

  return { worklogs, tasks };
}
