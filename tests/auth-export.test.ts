import { describe, expect, it } from "vitest";
import { createSessionToken, verifyPassword, verifySessionToken } from "../src/lib/auth.js";
import { generateDailyTextSummary, generateExcelBuffer } from "../src/lib/export.js";
import type { WorklogRow } from "../src/lib/db.js";

describe("Auth Session Helpers", () => {
  it("signs and verifies session token when DASHBOARD_PASSWORD is set", () => {
    process.env.DASHBOARD_PASSWORD = "secret-password-123";
    process.env.SESSION_SECRET = "signing-key-xyz";

    expect(verifyPassword("secret-password-123")).toBe(true);
    expect(verifyPassword("wrong")).toBe(false);

    const token = createSessionToken();
    expect(verifySessionToken(token)).toBe(true);
    expect(verifySessionToken(token + "tampered")).toBe(false);

    delete process.env.DASHBOARD_PASSWORD;
    delete process.env.SESSION_SECRET;
  });
});

describe("Export Service", () => {
  const sampleLogs: WorklogRow[] = [
    {
      id: 1,
      telegram_id: "111",
      user_name: "Budi Santoso",
      task_id: null,
      date: "2026-12-08",
      start_time: "09:00",
      end_time: "11:00",
      activity_name: "Rapat koordinasi anggaran",
      output: "Draft notulensi",
      assigned_by: "Bu Kabid",
      status: "Selesai",
      obstacles: "",
      drive_url: "https://drive.google.com/file/d/abc/view",
      created_at: "2026-12-08T09:00:00Z",
      evidences: [],
    },
  ];

  it("generates e-Kinerja, ringkas, and tabel summaries", () => {
    const ekin = generateDailyTextSummary("2026-12-08", sampleLogs, "ekinerja", "Budi Santoso");
    expect(ekin).toContain("REKAPITULASI DETAIL LAPORAN KINERJA HARIAN");
    expect(ekin).toContain("Rapat koordinasi anggaran");

    const ringkas = generateDailyTextSummary("2026-12-08", sampleLogs, "ringkas", "Budi Santoso");
    expect(ringkas).toContain("09:00 - 11:00: Rapat koordinasi anggaran");

    const tabel = generateDailyTextSummary("2026-12-08", sampleLogs, "tabel");
    expect(tabel).toContain("| 1 | Budi Santoso | 09:00 - 11:00 |");
  });

  it("generates a valid Excel (.xlsx) buffer", async () => {
    const buf = await generateExcelBuffer("2026-12-08", sampleLogs, "Budi Santoso");
    // XLSX files are ZIP archives starting with PK (0x50, 0x4B)
    expect(buf.byteLength).toBeGreaterThan(1000);
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
  });
});
