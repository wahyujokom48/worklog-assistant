import { getEnv } from "./env.js";

const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/spreadsheets",
].join(" ");

export const SHEETS = {
  WORKLOGS: "Laporan Harian",
  TASKS: "Daftar Tugas",
  EVIDENCES: "Bukti Dukung",
  USERS: "Pegawai",
  SETTINGS: "Pengaturan",
} as const;

export const SHEET_HEADERS: Record<string, string[]> = {
  [SHEETS.WORKLOGS]: [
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
    "Telegram ID",
    "Task ID",
    "Created At",
  ],
  [SHEETS.TASKS]: [
    "ID",
    "Nama Pegawai",
    "Judul Tugas",
    "Deskripsi",
    "Pemberi Tugas",
    "Diterima",
    "Deadline",
    "Prioritas",
    "Status",
    "Telegram ID",
    "Completed At",
    "Reminded 2H",
    "Created At",
  ],
  [SHEETS.EVIDENCES]: [
    "ID",
    "Worklog ID",
    "Tanggal",
    "Nama Pegawai",
    "Nama File",
    "Nama Asli",
    "Tipe",
    "Ukuran",
    "Caption",
    "Drive File ID",
    "Link Drive",
    "Telegram ID",
    "Created At",
  ],
  [SHEETS.USERS]: [
    "ID",
    "Telegram ID",
    "Nama Lengkap",
    "Username",
    "Folder Drive",
    "Role",
    "Created At",
  ],
  [SHEETS.SETTINGS]: ["Key", "Value"],
};

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  spreadsheetId: string;
  driveFolderId: string;
}

let cachedAccessToken: { token: string; expiresAt: number } | null = null;
let cachedSheetIds: Map<string, number> | null = null;
let cachedAutoSpreadsheetId: string | null = null;
let initPromise: Promise<void> | null = null;

const DEFAULT_SPREADSHEET_NAME = "WorkLog_Assistant_Database";

export function getGoogleConfig(): GoogleConfig {
  return {
    clientId: getEnv("GOOGLE_CLIENT_ID"),
    clientSecret: getEnv("GOOGLE_CLIENT_SECRET"),
    refreshToken: getEnv("GOOGLE_REFRESH_TOKEN"),
    spreadsheetId: getEnv("GOOGLE_SPREADSHEET_ID"),
    driveFolderId: getEnv("GOOGLE_DRIVE_FOLDER_ID"),
  };
}

export function isGoogleConfigured(): boolean {
  const cfg = getGoogleConfig();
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

export async function getAccessToken(): Promise<string> {
  const cfg = getGoogleConfig();
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken) {
    throw new Error(
      "Google OAuth2 belum lengkap. Pastikan GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, dan GOOGLE_REFRESH_TOKEN sudah diisi di Environment Variables Netlify."
    );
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
    throw new Error(`Gagal memperbarui Google Access Token (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedAccessToken = {
    token: data.access_token,
    expiresAt: Date.now() + ((data.expires_in || 3600) - 60) * 1000,
  };
  return data.access_token;
}

// ----------------- Google Sheets Core Engine -----------------

async function resolveSpreadsheetId(): Promise<string> {
  const configured = getGoogleConfig().spreadsheetId;
  if (configured) return configured;
  if (cachedAutoSpreadsheetId) return cachedAutoSpreadsheetId;

  const token = await getAccessToken();

  // 1. Search existing auto-created spreadsheet in Google Drive
  const q = `mimeType='application/vnd.google-apps.spreadsheet' and name='${DEFAULT_SPREADSHEET_NAME}' and trashed=false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&orderBy=createdTime&pageSize=1`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.ok) {
    const searchData = (await searchRes.json()) as { files?: Array<{ id: string }> };
    if (searchData.files && searchData.files[0]?.id) {
      cachedAutoSpreadsheetId = searchData.files[0].id;
      return cachedAutoSpreadsheetId;
    }
  }

  // 2. Auto-create a new Google Spreadsheet with all 5 tabs
  const createRes = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      properties: { title: DEFAULT_SPREADSHEET_NAME },
      sheets: Object.keys(SHEET_HEADERS).map((title) => ({
        properties: { title },
      })),
    }),
  });
  if (!createRes.ok) {
    throw new Error(
      `Gagal membuat Google Spreadsheet otomatis (${createRes.status}): ${await createRes.text()}`
    );
  }
  const created = (await createRes.json()) as { spreadsheetId: string };
  cachedAutoSpreadsheetId = created.spreadsheetId;

  // Move spreadsheet into root Laporan_Kerja folder so Drive stays organized
  try {
    const cfg = getGoogleConfig();
    const rootId = cfg.driveFolderId
      ? cfg.driveFolderId
      : await findOrCreateDriveFolder(token, "Laporan_Kerja");
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${cachedAutoSpreadsheetId}?addParents=${encodeURIComponent(rootId)}&fields=id`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      }
    );
  } catch {
    // Non-fatal: spreadsheet still works in Drive root
  }

  return cachedAutoSpreadsheetId;
}

export async function ensureSheetsInitialized(): Promise<void> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const token = await getAccessToken();
    const spreadsheetId = await resolveSpreadsheetId();

    const metaRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title)`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!metaRes.ok) {
      throw new Error(`Gagal membaca Spreadsheet (${metaRes.status}): ${await metaRes.text()}`);
    }

    const meta = (await metaRes.json()) as {
      sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
    };

    const sheetIdMap = new Map<string, number>();
    for (const s of meta.sheets || []) {
      if (s.properties?.title && typeof s.properties.sheetId === "number") {
        sheetIdMap.set(s.properties.title, s.properties.sheetId);
      }
    }

    const missingTitles = Object.keys(SHEET_HEADERS).filter((t) => !sheetIdMap.has(t));
    if (missingTitles.length > 0) {
      const addRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            requests: missingTitles.map((title) => ({
              addSheet: { properties: { title } },
            })),
          }),
        }
      );
      if (addRes.ok) {
        const addData = (await addRes.json()) as {
          replies?: Array<{ addSheet?: { properties?: { sheetId?: number; title?: string } } }>;
        };
        for (const r of addData.replies || []) {
          const props = r.addSheet?.properties;
          if (props?.title && typeof props.sheetId === "number") {
            sheetIdMap.set(props.title, props.sheetId);
          }
        }
      }
    }
    cachedSheetIds = sheetIdMap;

    // Batch-check headers in 1 request
    const headerRanges = Object.keys(SHEET_HEADERS).map((t) => `'${t}'!A1:N1`);
    const q = headerRanges.map((r) => `ranges=${encodeURIComponent(r)}`).join("&");
    const checkRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?${q}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    const updates: Array<{ range: string; values: string[][] }> = [];
    if (checkRes.ok) {
      const checkData = (await checkRes.json()) as {
        valueRanges?: Array<{ values?: string[][] }>;
      };
      const titles = Object.keys(SHEET_HEADERS);
      titles.forEach((title, idx) => {
        const existing = checkData.valueRanges?.[idx]?.values;
        if (!existing || existing.length === 0 || !existing[0]?.length) {
          updates.push({
            range: `'${title}'!A1`,
            values: [SHEET_HEADERS[title]],
          });
        }
      });
    }

    if (updates.length > 0) {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            valueInputOption: "RAW",
            data: updates,
          }),
        }
      );
    }
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

export async function readSheetRows(sheetName: string): Promise<string[][]> {
  await ensureSheetsInitialized();
  const token = await getAccessToken();
  const spreadsheetId = await resolveSpreadsheetId();

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${sheetName}'!A:N`)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    throw new Error(`Sheets read error (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { values?: string[][] };
  return data.values || [];
}

export async function batchReadSheets(
  sheetNames: string[]
): Promise<Record<string, string[][]>> {
  await ensureSheetsInitialized();
  const token = await getAccessToken();
  const spreadsheetId = await resolveSpreadsheetId();

  const q = sheetNames
    .map((s) => `ranges=${encodeURIComponent(`'${s}'!A:N`)}`)
    .join("&");
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?${q}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    throw new Error(`Sheets batchGet error (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as {
    valueRanges?: Array<{ values?: string[][] }>;
  };
  const out: Record<string, string[][]> = {};
  sheetNames.forEach((name, idx) => {
    out[name] = data.valueRanges?.[idx]?.values || [];
  });
  return out;
}

export async function appendSheetRow(
  sheetName: string,
  values: string[]
): Promise<void> {
  await ensureSheetsInitialized();
  const token = await getAccessToken();
  const spreadsheetId = await resolveSpreadsheetId();

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${sheetName}'!A:N`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: [values] }),
    }
  );
  if (!res.ok) {
    throw new Error(`Sheets append error (${res.status}): ${await res.text()}`);
  }
}

export async function updateSheetRow(
  sheetName: string,
  rowNumber: number,
  values: string[]
): Promise<void> {
  await ensureSheetsInitialized();
  const token = await getAccessToken();
  const spreadsheetId = await resolveSpreadsheetId();

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${sheetName}'!A${rowNumber}:N${rowNumber}`)}?valueInputOption=RAW`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: [values] }),
    }
  );
  if (!res.ok) {
    throw new Error(`Sheets update error (${res.status}): ${await res.text()}`);
  }
}

export async function deleteSheetRow(
  sheetName: string,
  rowNumber: number
): Promise<void> {
  await ensureSheetsInitialized();
  const token = await getAccessToken();
  const spreadsheetId = await resolveSpreadsheetId();
  const sheetId = cachedSheetIds?.get(sheetName);
  if (sheetId === undefined) return;

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId,
                dimension: "ROWS",
                startIndex: rowNumber - 1,
                endIndex: rowNumber,
              },
            },
          },
        ],
      }),
    }
  );
  if (!res.ok) {
    throw new Error(`Sheets delete row error (${res.status}): ${await res.text()}`);
  }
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
  const cfg = getGoogleConfig();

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

// No-ops kept for compatibility (db.ts now writes directly to Google Sheets)
export async function syncWorklogToSheet(_worklog?: unknown): Promise<void> {}
export async function syncTaskToSheet(_task?: unknown): Promise<void> {}

export async function testGoogleConnection(): Promise<{
  ok: boolean;
  message: string;
  spreadsheetTitle?: string;
  driveFolderName?: string;
}> {
  const cfg = getGoogleConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    return {
      ok: false,
      message: "GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET belum diatur di Environment Variables Netlify.",
    };
  }
  if (!cfg.refreshToken) {
    return {
      ok: false,
      message:
        "GOOGLE_REFRESH_TOKEN belum diisi. Klik 'Hubungkan Google Drive & Sheets', salin Refresh Token yang muncul, lalu masukkan ke Environment Variables Netlify.",
    };
  }

  try {
    const token = await getAccessToken();
    const spreadsheetId = await resolveSpreadsheetId();

    const sRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=properties.title`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!sRes.ok) {
      return {
        ok: false,
        message: `OAuth2 aktif, tetapi gagal membuka Spreadsheet ID (${sRes.status}). Periksa GOOGLE_SPREADSHEET_ID.`,
      };
    }
    const sData = (await sRes.json()) as { properties?: { title?: string } };
    const spreadsheetTitle = sData.properties?.title || spreadsheetId;
    initPromise = null;
    await ensureSheetsInitialized();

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
      message: `Terhubung ke Google Sheets & Drive! Spreadsheet: "${spreadsheetTitle}", Folder Drive: "${driveFolderName}".`,
      spreadsheetTitle,
      driveFolderName,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Gagal terhubung ke Google Cloud.",
    };
  }
}
