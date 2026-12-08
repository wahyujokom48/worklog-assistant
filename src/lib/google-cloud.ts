import { getEnv } from "./env.js";
import { getSetting, setSetting, type TaskRow, type WorklogRow } from "./db.js";
import { formatDeadlineId } from "./time.js";

const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/spreadsheets",
].join(" ");

interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  spreadsheetId: string;
  driveFolderId: string;
}

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

export async function getGoogleConfig(): Promise<GoogleConfig> {
  const [dbRefresh, dbSheet, dbFolder] = await Promise.all([
    getSetting("google_refresh_token", ""),
    getSetting("google_spreadsheet_id", ""),
    getSetting("google_drive_folder_id", ""),
  ]);

  return {
    clientId: getEnv("GOOGLE_CLIENT_ID"),
    clientSecret: getEnv("GOOGLE_CLIENT_SECRET"),
    refreshToken: dbRefresh || getEnv("GOOGLE_REFRESH_TOKEN"),
    spreadsheetId: dbSheet || getEnv("GOOGLE_SPREADSHEET_ID"),
    driveFolderId: dbFolder || getEnv("GOOGLE_DRIVE_FOLDER_ID"),
  };
}

export async function isGoogleConfigured(): Promise<boolean> {
  const cfg = await getGoogleConfig();
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.refreshToken);
}

export function buildGoogleAuthUrl(redirectUri: string, state: string): string {
  const clientId = getEnv("GOOGLE_CLIENT_ID");
  if (!clientId) {
    throw new Error("GOOGLE_CLIENT_ID belum diatur di Environment Variables Netlify.");
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeCodeForTokens(
  code: string,
  redirectUri: string
): Promise<{ access_token: string; refresh_token?: string; expires_in: number }> {
  const clientId = getEnv("GOOGLE_CLIENT_ID");
  const clientSecret = getEnv("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    throw new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET belum diatur.");
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `OAuth error ${res.status}`);
  }

  if (data.refresh_token) {
    await setSetting("google_refresh_token", data.refresh_token);
  }
  cachedAccessToken = {
    token: data.access_token,
    expiresAt: Date.now() + ((data.expires_in || 3600) - 60) * 1000,
  };

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in || 3600,
  };
}

async function getAccessToken(): Promise<string | null> {
  const cfg = await getGoogleConfig();
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken) {
    return null;
  }
  if (cachedAccessToken && Date.now() < cachedAccessToken.expiresAt) {
    return cachedAccessToken.token;
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: "refresh_token",
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error("Failed to refresh Google OAuth2 access token:", errText);
    return null;
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedAccessToken = {
    token: data.access_token,
    expiresAt: Date.now() + ((data.expires_in || 3600) - 60) * 1000,
  };
  return data.access_token;
}

// ----------------- Google Drive API v3 -----------------

async function findOrCreateDriveFolder(
  token: string,
  folderName: string,
  parentId?: string
): Promise<string> {
  const escaped = folderName.replace(/'/g, "\\'");
  const parentFilter = parentId ? ` and '${parentId}' in parents` : "";
  const q = `mimeType='application/vnd.google-apps.folder' and name='${escaped}' and trashed=false${parentFilter}`;

  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.ok) {
    const searchData = (await searchRes.json()) as { files?: Array<{ id: string }> };
    if (searchData.files && searchData.files[0]?.id) {
      return searchData.files[0].id;
    }
  }

  const metadata: Record<string, unknown> = {
    name: folderName,
    mimeType: "application/vnd.google-apps.folder",
  };
  if (parentId) metadata.parents = [parentId];

  const createRes = await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(metadata),
  });
  if (!createRes.ok) {
    throw new Error(`Drive create folder failed (${createRes.status}): ${await createRes.text()}`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function uploadFileToGoogleDrive(params: {
  dateStr: string;
  filename: string;
  buffer: Uint8Array;
  mimeType: string;
  userName: string;
}): Promise<{ fileId: string; webViewLink: string } | null> {
  const token = await getAccessToken();
  if (!token) return null;

  const cfg = await getGoogleConfig();
  const rootId = cfg.driveFolderId
    ? cfg.driveFolderId
    : await findOrCreateDriveFolder(token, "Laporan_Kerja");

  const safeUser = (params.userName || "Umum").trim() || "Umum";
  const userFolderId = await findOrCreateDriveFolder(token, safeUser, rootId);
  const dateFolderId = await findOrCreateDriveFolder(token, params.dateStr, userFolderId);

  const boundary = `worklog_${Date.now()}`;
  const metadata = JSON.stringify({
    name: params.filename,
    parents: [dateFolderId],
  });

  const encoder = new TextEncoder();
  const part1 = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${params.mimeType || "application/octet-stream"}\r\n\r\n`
  );
  const part3 = encoder.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(part1.length + params.buffer.length + part3.length);
  body.set(part1, 0);
  body.set(params.buffer, part1.length);
  body.set(part3, part1.length + params.buffer.length);

  const uploadRes = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  if (!uploadRes.ok) {
    console.error("Google Drive upload failed:", uploadRes.status, await uploadRes.text());
    return null;
  }

  const uploaded = (await uploadRes.json()) as { id: string; webViewLink?: string };
  return {
    fileId: uploaded.id,
    webViewLink: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
  };
}

// ----------------- Google Sheets API v4 -----------------

const WORKLOG_SHEET = "Laporan Harian";
const TASK_SHEET = "Daftar Tugas";

const WORKLOG_HEADERS = [
  "ID",
  "Tanggal",
  "Nama Pegawai",
  "Mulai",
  "Selesai",
  "Uraian Kegiatan",
  "Output / Hasil",
  "Pemberi Tugas",
  "Status",
  "Kendala",
  "Link Bukti Drive",
];

const TASK_HEADERS = [
  "ID",
  "Nama Pegawai",
  "Judul Tugas",
  "Deskripsi",
  "Pemberi Tugas",
  "Diterima",
  "Deadline",
  "Prioritas",
  "Status",
];

export async function ensureSheetsInitialized(): Promise<boolean> {
  const token = await getAccessToken();
  const cfg = await getGoogleConfig();
  if (!token || !cfg.spreadsheetId) return false;

  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}?fields=sheets.properties.title`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!metaRes.ok) return false;

  const meta = (await metaRes.json()) as {
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  const existingTitles = new Set(
    (meta.sheets || []).map((s) => s.properties?.title || "")
  );

  const requests: unknown[] = [];
  if (!existingTitles.has(WORKLOG_SHEET)) {
    requests.push({ addSheet: { properties: { title: WORKLOG_SHEET } } });
  }
  if (!existingTitles.has(TASK_SHEET)) {
    requests.push({ addSheet: { properties: { title: TASK_SHEET } } });
  }

  if (requests.length > 0) {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}:batchUpdate`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ requests }),
      }
    );
  }

  // Ensure headers on row 1 if empty
  for (const [sheetName, headers] of [
    [WORKLOG_SHEET, WORKLOG_HEADERS],
    [TASK_SHEET, TASK_HEADERS],
  ] as const) {
    const checkRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(`'${sheetName}'!A1:K1`)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const checkData = checkRes.ok
      ? ((await checkRes.json()) as { values?: string[][] })
      : {};
    if (!checkData.values || checkData.values.length === 0) {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(`'${sheetName}'!A1`)}?valueInputOption=USER_ENTERED`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ values: [headers] }),
        }
      );
    }
  }

  return true;
}

async function findRowById(
  token: string,
  spreadsheetId: string,
  sheetName: string,
  id: number
): Promise<number | null> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${sheetName}'!A:A`)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) return null;
  const data = (await res.json()) as { values?: string[][] };
  const rows = data.values || [];
  const target = String(id);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]?.[0]?.trim() === target) {
      return i + 1; // 1-based row number in Sheets
    }
  }
  return null;
}

export async function syncWorklogToSheet(worklog: WorklogRow): Promise<void> {
  const token = await getAccessToken();
  const cfg = await getGoogleConfig();
  if (!token || !cfg.spreadsheetId) return;

  const rowValues = [
    String(worklog.id),
    worklog.date || "",
    worklog.user_name || "Umum",
    worklog.start_time || "",
    worklog.end_time || "",
    worklog.activity_name || "",
    worklog.output || "",
    worklog.assigned_by || "",
    worklog.status || "Selesai",
    worklog.obstacles || "",
    worklog.drive_url || "",
  ];

  const existingRow = await findRowById(token, cfg.spreadsheetId, WORKLOG_SHEET, worklog.id);
  if (existingRow) {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(`'${WORKLOG_SHEET}'!A${existingRow}:K${existingRow}`)}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
      }
    );
  } else {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(`'${WORKLOG_SHEET}'!A:K`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
      }
    );
  }
}

export async function syncTaskToSheet(task: TaskRow): Promise<void> {
  const token = await getAccessToken();
  const cfg = await getGoogleConfig();
  if (!token || !cfg.spreadsheetId) return;

  const rowValues = [
    String(task.id),
    task.user_name || "Umum",
    task.title || "",
    task.description || "",
    task.received_from || "",
    formatDeadlineId(task.received_at),
    formatDeadlineId(task.deadline),
    task.priority || "Sedang",
    task.status || "Pending",
  ];

  const existingRow = await findRowById(token, cfg.spreadsheetId, TASK_SHEET, task.id);
  if (existingRow) {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(`'${TASK_SHEET}'!A${existingRow}:I${existingRow}`)}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
      }
    );
  } else {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(`'${TASK_SHEET}'!A:I`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
      }
    );
  }
}

export async function testGoogleConnection(): Promise<{
  ok: boolean;
  message: string;
  spreadsheetTitle?: string;
  driveFolderName?: string;
}> {
  const cfg = await getGoogleConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    return {
      ok: false,
      message: "GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET belum diatur di Environment Variables Netlify.",
    };
  }
  if (!cfg.refreshToken) {
    return {
      ok: false,
      message: "Akun Google belum dihubungkan. Klik tombol 'Hubungkan Google Drive & Sheets' terlebih dahulu.",
    };
  }

  const token = await getAccessToken();
  if (!token) {
    return {
      ok: false,
      message: "Gagal memperbarui OAuth2 Access Token. Coba hubungkan ulang akun Google Anda.",
    };
  }

  let spreadsheetTitle = "(Belum diisi)";
  if (cfg.spreadsheetId) {
    const sRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}?fields=properties.title`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!sRes.ok) {
      return {
        ok: false,
        message: `OAuth2 aktif, tetapi gagal membuka Spreadsheet ID (${sRes.status}). Periksa GOOGLE_SPREADSHEET_ID.`,
      };
    }
    const sData = (await sRes.json()) as { properties?: { title?: string } };
    spreadsheetTitle = sData.properties?.title || cfg.spreadsheetId;
    await ensureSheetsInitialized();
  }

  let driveFolderName = "Laporan_Kerja (otomatis)";
  if (cfg.driveFolderId) {
    const dRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${cfg.driveFolderId}?fields=name`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!dRes.ok) {
      return {
        ok: false,
        message: `OAuth2 aktif, tetapi gagal membuka Folder Drive ID (${dRes.status}). Periksa GOOGLE_DRIVE_FOLDER_ID.`,
      };
    }
    const dData = (await dRes.json()) as { name?: string };
    driveFolderName = dData.name || cfg.driveFolderId;
  }

  return {
    ok: true,
    message: `Terhubung ke Google Cloud! Spreadsheet: "${spreadsheetTitle}", Folder Drive: "${driveFolderName}".`,
    spreadsheetTitle,
    driveFolderName,
  };
}
