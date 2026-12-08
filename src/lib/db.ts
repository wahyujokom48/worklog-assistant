import {
  appendSheetRow,
  batchReadSheets,
  deleteSheetRow,
  readSheetRows,
  SHEETS,
  updateSheetRow,
} from "./google-cloud.js";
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

// ----------------- Row Mappers -----------------

function nextId(rows: string[][]): number {
  let max = 0;
  for (let i = 1; i < rows.length; i++) {
    const n = Number.parseInt(rows[i]?.[0] || "", 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return max + 1;
}

function rowToUser(r: string[]): UserRow {
  return {
    id: Number.parseInt(r[0] || "0", 10) || 0,
    telegram_id: r[1] || "",
    full_name: r[2] || "",
    username: r[3] || "",
    folder_name: r[4] || "Umum",
    role: r[5] || "Staff",
    created_at: r[6] || "",
  };
}

function userToRow(u: UserRow): string[] {
  return [
    String(u.id),
    u.telegram_id,
    u.full_name,
    u.username,
    u.folder_name,
    u.role,
    u.created_at,
  ];
}

function rowToTask(r: string[]): TaskRow {
  return {
    id: Number.parseInt(r[0] || "0", 10) || 0,
    user_name: r[1] || "Umum",
    title: r[2] || "",
    description: r[3] || "",
    received_from: r[4] || "",
    received_at: r[5] || "",
    deadline: r[6] ? r[6] : null,
    priority: r[7] || "Sedang",
    status: r[8] || "Pending",
    telegram_id: r[9] || "",
    completed_at: r[10] ? r[10] : null,
    reminded_2h: r[11] === "TRUE" || r[11] === "1",
    created_at: r[12] || "",
  };
}

function taskToRow(t: TaskRow): string[] {
  return [
    String(t.id),
    t.user_name,
    t.title,
    t.description,
    t.received_from,
    t.received_at,
    t.deadline || "",
    t.priority,
    t.status,
    t.telegram_id,
    t.completed_at || "",
    t.reminded_2h ? "TRUE" : "FALSE",
    t.created_at,
  ];
}

function rowToWorklog(r: string[]): WorklogRow {
  const tid = Number.parseInt(r[12] || "", 10);
  return {
    id: Number.parseInt(r[0] || "0", 10) || 0,
    date: r[1] || "",
    user_name: r[2] || "Umum",
    start_time: r[3] || "",
    end_time: r[4] || "",
    activity_name: r[5] || "",
    output: r[6] || "",
    assigned_by: r[7] || "",
    status: r[8] || "Selesai",
    obstacles: r[9] || "",
    drive_url: r[10] || "",
    telegram_id: r[11] || "",
    task_id: Number.isNaN(tid) ? null : tid,
    created_at: r[13] || "",
  };
}

function worklogToRow(w: WorklogRow): string[] {
  return [
    String(w.id),
    w.date,
    w.user_name,
    w.start_time,
    w.end_time,
    w.activity_name,
    w.output,
    w.assigned_by,
    w.status,
    w.obstacles,
    w.drive_url,
    w.telegram_id,
    w.task_id != null ? String(w.task_id) : "",
    w.created_at,
  ];
}

function rowToEvidence(r: string[]): EvidenceRow {
  const wid = Number.parseInt(r[1] || "", 10);
  return {
    id: Number.parseInt(r[0] || "0", 10) || 0,
    worklog_id: Number.isNaN(wid) ? null : wid,
    date: r[2] || "",
    user_name: r[3] || "Umum",
    filename: r[4] || "",
    original_name: r[5] || "",
    file_type: r[6] || "file",
    file_size: Number.parseInt(r[7] || "0", 10) || 0,
    caption: r[8] || "",
    drive_file_id: r[9] || "",
    drive_url: r[10] || "",
    telegram_id: r[11] || "",
    created_at: r[12] || "",
  };
}

function evidenceToRow(e: EvidenceRow): string[] {
  return [
    String(e.id),
    e.worklog_id != null ? String(e.worklog_id) : "",
    e.date,
    e.user_name,
    e.filename,
    e.original_name,
    e.file_type,
    String(e.file_size || 0),
    e.caption,
    e.drive_file_id,
    e.drive_url,
    e.telegram_id,
    e.created_at,
  ];
}

// ----------------- Settings -----------------

export async function getSetting(key: string, defaultValue = ""): Promise<string> {
  try {
    const rows = await readSheetRows(SHEETS.SETTINGS);
    for (let i = 1; i < rows.length; i++) {
      if (rows[i]?.[0] === key) return rows[i]?.[1] ?? defaultValue;
    }
  } catch {
    // Allow fallback to env when Sheets is not yet connected
  }
  return defaultValue;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const rows = await readSheetRows(SHEETS.SETTINGS);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]?.[0] === key) {
      await updateSheetRow(SHEETS.SETTINGS, i + 1, [key, value]);
      return;
    }
  }
  await appendSheetRow(SHEETS.SETTINGS, [key, value]);
}

// ----------------- Users -----------------

export async function getOrCreateUser(
  telegramId: string,
  fullName: string,
  username = ""
): Promise<UserRow> {
  const tid = String(telegramId).trim();
  const cleanName = fullName.trim() || `User_${tid}`;
  const cleanUser = username.trim();

  const rows = await readSheetRows(SHEETS.USERS);
  for (let i = 1; i < rows.length; i++) {
    const u = rowToUser(rows[i]);
    if (u.telegram_id === tid) {
      if (u.full_name !== cleanName || u.username !== cleanUser) {
        const updated: UserRow = { ...u, full_name: cleanName, username: cleanUser };
        await updateSheetRow(SHEETS.USERS, i + 1, userToRow(updated));
        return updated;
      }
      return u;
    }
  }

  const folderName =
    cleanName.replace(/[^\w.-]/g, "_").replace(/^_+|_+$/g, "") || `User_${tid}`;
  const newUser: UserRow = {
    id: nextId(rows),
    telegram_id: tid,
    full_name: cleanName,
    username: cleanUser,
    folder_name: folderName,
    role: "Staff",
    created_at: new Date().toISOString(),
  };
  await appendSheetRow(SHEETS.USERS, userToRow(newUser));
  return newUser;
}

export async function getAllUsers(): Promise<UserRow[]> {
  const rows = await readSheetRows(SHEETS.USERS);
  return rows
    .slice(1)
    .filter((r) => r[0])
    .map(rowToUser)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

export async function getUserByTelegramId(telegramId: string): Promise<UserRow | null> {
  const users = await getAllUsers();
  return users.find((u) => u.telegram_id === String(telegramId)) ?? null;
}

export async function getUserByName(fullName: string): Promise<UserRow | null> {
  const users = await getAllUsers();
  return users.find((u) => u.full_name === fullName) ?? null;
}

export async function deleteUser(userId: number): Promise<void> {
  const rows = await readSheetRows(SHEETS.USERS);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === userId) {
      await deleteSheetRow(SHEETS.USERS, i + 1);
      return;
    }
  }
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

  const rows = await readSheetRows(SHEETS.TASKS);
  const now = new Date().toISOString();
  const task: TaskRow = {
    id: nextId(rows),
    telegram_id: tgId,
    user_name: uName,
    title: input.title.trim(),
    description: (input.description || "").trim(),
    received_from: (input.received_from || "").trim(),
    received_at: input.received_at || now,
    deadline: input.deadline || null,
    priority: input.priority || "Sedang",
    status: input.status || "Pending",
    created_at: now,
    completed_at: null,
    reminded_2h: false,
  };
  await appendSheetRow(SHEETS.TASKS, taskToRow(task));
  return task;
}

export async function getTasks(filters?: {
  status?: string | null;
  activeOnly?: boolean;
  telegram_id?: string | null;
  user_name?: string | null;
}): Promise<TaskRow[]> {
  const rows = await readSheetRows(SHEETS.TASKS);
  let tasks = rows.slice(1).filter((r) => r[0]).map(rowToTask);

  if (filters?.activeOnly) {
    tasks = tasks.filter((t) => t.status === "Pending" || t.status === "In Progress");
  } else if (filters?.status && filters.status !== "All") {
    tasks = tasks.filter((t) => t.status === filters.status);
  }

  if (filters?.telegram_id && filters?.user_name) {
    const tid = String(filters.telegram_id);
    tasks = tasks.filter((t) => t.telegram_id === tid || t.user_name === filters.user_name);
  } else if (filters?.telegram_id) {
    const tid = String(filters.telegram_id);
    tasks = tasks.filter((t) => t.telegram_id === tid);
  } else if (filters?.user_name) {
    tasks = tasks.filter((t) => t.user_name === filters.user_name);
  }

  const rank = (s: string) => (s === "In Progress" ? 1 : s === "Pending" ? 2 : 3);
  return tasks.sort((a, b) => {
    const rDiff = rank(a.status) - rank(b.status);
    if (rDiff !== 0) return rDiff;
    if (a.deadline && b.deadline) return a.deadline.localeCompare(b.deadline);
    if (a.deadline) return -1;
    if (b.deadline) return 1;
    return b.id - a.id;
  });
}

export async function getTask(taskId: number): Promise<TaskRow | null> {
  const rows = await readSheetRows(SHEETS.TASKS);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === taskId) {
      return rowToTask(rows[i]);
    }
  }
  return null;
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
    reminded_2h: boolean;
  }>
): Promise<TaskRow | null> {
  const rows = await readSheetRows(SHEETS.TASKS);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === taskId) {
      const current = rowToTask(rows[i]);
      const nextStatus = patch.status ?? current.status;
      const updated: TaskRow = {
        ...current,
        title: patch.title !== undefined ? patch.title.trim() : current.title,
        description: patch.description !== undefined ? patch.description.trim() : current.description,
        received_from: patch.received_from !== undefined ? patch.received_from.trim() : current.received_from,
        deadline: patch.deadline !== undefined ? patch.deadline : current.deadline,
        priority: patch.priority ?? current.priority,
        status: nextStatus,
        user_name: patch.user_name ?? current.user_name,
        reminded_2h: patch.reminded_2h ?? current.reminded_2h,
        completed_at:
          nextStatus === "Selesai"
            ? current.completed_at || new Date().toISOString()
            : null,
      };
      await updateSheetRow(SHEETS.TASKS, i + 1, taskToRow(updated));
      return updated;
    }
  }
  return null;
}

export async function markTaskReminded2h(taskId: number): Promise<void> {
  await updateTask(taskId, { reminded_2h: true });
}

export async function deleteTask(taskId: number): Promise<boolean> {
  const rows = await readSheetRows(SHEETS.TASKS);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === taskId) {
      await deleteSheetRow(SHEETS.TASKS, i + 1);
      return true;
    }
  }
  return false;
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

  const rows = await readSheetRows(SHEETS.WORKLOGS);
  const wl: WorklogRow = {
    id: nextId(rows),
    telegram_id: tgId,
    user_name: uName,
    task_id: input.task_id ?? null,
    date: input.date || getTodayStr(),
    start_time: (input.start_time || "").trim(),
    end_time: (input.end_time || "").trim(),
    activity_name: input.activity_name.trim(),
    output: (input.output || "").trim(),
    assigned_by: (input.assigned_by || "").trim(),
    status: input.status || "Selesai",
    obstacles: (input.obstacles || "").trim(),
    drive_url: (input.drive_url || "").trim(),
    created_at: new Date().toISOString(),
    evidences: [],
    evidence_count: 0,
  };
  await appendSheetRow(SHEETS.WORKLOGS, worklogToRow(wl));
  return wl;
}

export async function getWorklogsByDate(
  dateStr: string,
  filters?: { telegram_id?: string | null; user_name?: string | null }
): Promise<WorklogRow[]> {
  // Single batchGet call for BOTH worklogs & evidences (zero N+1!)
  const data = await batchReadSheets([SHEETS.WORKLOGS, SHEETS.EVIDENCES]);
  let logs = (data[SHEETS.WORKLOGS] || [])
    .slice(1)
    .filter((r) => r[0])
    .map(rowToWorklog)
    .filter((w) => w.date === dateStr);

  if (filters?.telegram_id && filters?.user_name) {
    const tid = String(filters.telegram_id);
    logs = logs.filter((w) => w.telegram_id === tid || w.user_name === filters.user_name);
  } else if (filters?.telegram_id) {
    const tid = String(filters.telegram_id);
    logs = logs.filter((w) => w.telegram_id === tid);
  } else if (filters?.user_name) {
    logs = logs.filter((w) => w.user_name === filters.user_name);
  }

  const allEv = (data[SHEETS.EVIDENCES] || [])
    .slice(1)
    .filter((r) => r[0])
    .map(rowToEvidence);

  const evByLog = new Map<number, EvidenceRow[]>();
  for (const ev of allEv) {
    if (ev.worklog_id == null) continue;
    const arr = evByLog.get(ev.worklog_id) || [];
    arr.push(ev);
    evByLog.set(ev.worklog_id, arr);
  }

  return logs
    .map((l) => {
      const evs = evByLog.get(l.id) || [];
      return { ...l, evidences: evs, evidence_count: evs.length };
    })
    .sort((a, b) => {
      const tDiff = (a.start_time || "").localeCompare(b.start_time || "");
      return tDiff !== 0 ? tDiff : a.id - b.id;
    });
}

export async function getWorklog(logId: number): Promise<WorklogRow | null> {
  const data = await batchReadSheets([SHEETS.WORKLOGS, SHEETS.EVIDENCES]);
  const wlRows = data[SHEETS.WORKLOGS] || [];
  let found: WorklogRow | null = null;
  for (let i = 1; i < wlRows.length; i++) {
    if (Number.parseInt(wlRows[i]?.[0] || "", 10) === logId) {
      found = rowToWorklog(wlRows[i]);
      break;
    }
  }
  if (!found) return null;

  const evs = (data[SHEETS.EVIDENCES] || [])
    .slice(1)
    .filter((r) => r[0])
    .map(rowToEvidence)
    .filter((e) => e.worklog_id === logId);

  return { ...found, evidences: evs, evidence_count: evs.length };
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
  const rows = await readSheetRows(SHEETS.WORKLOGS);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === logId) {
      const current = rowToWorklog(rows[i]);
      const updated: WorklogRow = {
        ...current,
        date: patch.date ?? current.date,
        start_time: patch.start_time !== undefined ? patch.start_time.trim() : current.start_time,
        end_time: patch.end_time !== undefined ? patch.end_time.trim() : current.end_time,
        activity_name: patch.activity_name !== undefined ? patch.activity_name.trim() : current.activity_name,
        output: patch.output !== undefined ? patch.output.trim() : current.output,
        assigned_by: patch.assigned_by !== undefined ? patch.assigned_by.trim() : current.assigned_by,
        status: patch.status ?? current.status,
        obstacles: patch.obstacles !== undefined ? patch.obstacles.trim() : current.obstacles,
        drive_url: patch.drive_url !== undefined ? patch.drive_url.trim() : current.drive_url,
        user_name: patch.user_name ?? current.user_name,
      };
      await updateSheetRow(SHEETS.WORKLOGS, i + 1, worklogToRow(updated));
      return updated;
    }
  }
  return null;
}

export async function deleteWorklog(logId: number): Promise<boolean> {
  const rows = await readSheetRows(SHEETS.WORKLOGS);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === logId) {
      await deleteSheetRow(SHEETS.WORKLOGS, i + 1);
      return true;
    }
  }
  return false;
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
  const rows = await readSheetRows(SHEETS.EVIDENCES);
  const ev: EvidenceRow = {
    id: nextId(rows),
    worklog_id: input.worklog_id ?? null,
    date: input.date,
    user_name: input.user_name || "Umum",
    filename: input.filename,
    original_name: input.original_name,
    file_type: input.file_type,
    file_size: input.file_size,
    caption: input.caption || "",
    drive_file_id: input.drive_file_id || "",
    drive_url: input.drive_url || "",
    telegram_id: input.telegram_id || "",
    created_at: new Date().toISOString(),
  };
  await appendSheetRow(SHEETS.EVIDENCES, evidenceToRow(ev));
  return ev;
}

export async function getEvidence(evId: number): Promise<EvidenceRow | null> {
  const rows = await readSheetRows(SHEETS.EVIDENCES);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === evId) {
      return rowToEvidence(rows[i]);
    }
  }
  return null;
}

export async function getEvidencesByDate(
  dateStr: string,
  filters?: { telegram_id?: string | null; user_name?: string | null }
): Promise<EvidenceRow[]> {
  const rows = await readSheetRows(SHEETS.EVIDENCES);
  let evs = rows
    .slice(1)
    .filter((r) => r[0])
    .map(rowToEvidence)
    .filter((e) => e.date === dateStr);

  if (filters?.telegram_id && filters?.user_name) {
    const tid = String(filters.telegram_id);
    evs = evs.filter((e) => e.telegram_id === tid || e.user_name === filters.user_name);
  } else if (filters?.telegram_id) {
    const tid = String(filters.telegram_id);
    evs = evs.filter((e) => e.telegram_id === tid);
  } else if (filters?.user_name) {
    evs = evs.filter((e) => e.user_name === filters.user_name);
  }
  return evs;
}

export async function updateEvidenceWorklog(evId: number, worklogId: number): Promise<void> {
  const rows = await readSheetRows(SHEETS.EVIDENCES);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === evId) {
      const current = rowToEvidence(rows[i]);
      await updateSheetRow(SHEETS.EVIDENCES, i + 1, evidenceToRow({ ...current, worklog_id: worklogId }));
      return;
    }
  }
}

export async function deleteEvidence(evId: number): Promise<EvidenceRow | null> {
  const rows = await readSheetRows(SHEETS.EVIDENCES);
  for (let i = 1; i < rows.length; i++) {
    if (Number.parseInt(rows[i]?.[0] || "", 10) === evId) {
      const ev = rowToEvidence(rows[i]);
      await deleteSheetRow(SHEETS.EVIDENCES, i + 1);
      return ev;
    }
  }
  return null;
}

export async function consolidateWorklogDriveUrls(worklogId: number): Promise<string> {
  const rows = await readSheetRows(SHEETS.EVIDENCES);
  const urls = rows
    .slice(1)
    .filter((r) => r[0])
    .map(rowToEvidence)
    .filter((e) => e.worklog_id === worklogId && e.drive_url)
    .map((e) => e.drive_url.trim());

  const combined = [...new Set(urls)].join("\n");
  await updateWorklog(worklogId, { drive_url: combined });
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

  const todayLogs = await getWorklogsByDate(todayStr);
  const existing = todayLogs.find((l) => l.task_id === taskId);
  if (existing) {
    return { task: updatedTask, worklog: existing, isNewWorklog: false };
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
  searchQuery: string,
  telegramId?: string
): Promise<{ worklogs: WorklogRow[]; tasks: TaskRow[] }> {
  const q = searchQuery.trim().toLowerCase();
  const data = await batchReadSheets([SHEETS.WORKLOGS, SHEETS.TASKS]);

  const worklogs = (data[SHEETS.WORKLOGS] || [])
    .slice(1)
    .filter((r) => r[0])
    .map(rowToWorklog)
    .filter(
      (w) =>
        (!telegramId || w.telegram_id === telegramId) &&
        (w.activity_name.toLowerCase().includes(q) ||
          w.output.toLowerCase().includes(q) ||
          w.assigned_by.toLowerCase().includes(q))
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
    .slice(0, 8);

  const tasks = (data[SHEETS.TASKS] || [])
    .slice(1)
    .filter((r) => r[0])
    .map(rowToTask)
    .filter(
      (t) =>
        (!telegramId || t.telegram_id === telegramId) &&
        (t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.received_from.toLowerCase().includes(q))
    )
    .sort((a, b) => b.id - a.id)
    .slice(0, 8);

  return { worklogs, tasks };
}
