import ExcelJS from "exceljs";
import type { WorklogRow } from "./db.js";
import { formatDateId } from "./time.js";

export function generateDailyTextSummary(
  dateStr: string,
  worklogs: WorklogRow[],
  formatType: "ekinerja" | "ringkas" | "tabel" = "ekinerja",
  userName?: string | null
): string {
  const dateFormatted = formatDateId(dateStr);

  if (!worklogs.length) {
    const userInfo = userName ? ` untuk ${userName}` : "";
    return `Belum ada catatan aktivitas${userInfo} untuk tanggal ${dateFormatted}.`;
  }

  if (formatType === "ekinerja") {
    const lines = [
      "REKAPITULASI DETAIL LAPORAN KINERJA HARIAN",
      `Hari/Tanggal : ${dateFormatted}`,
    ];
    if (userName) lines.push(`Nama Pegawai : ${userName}`);
    lines.push("=".repeat(60), "");

    worklogs.forEach((item, idx) => {
      const timeSpan =
        item.start_time || item.end_time
          ? `[${item.start_time || "..."} - ${item.end_time || "..."}]`
          : "[Jam Fleksibel]";
      const userTag = !userName && item.user_name ? ` (${item.user_name})` : "";
      lines.push(`${idx + 1}. ${timeSpan} ${item.activity_name}${userTag}`);
      if (item.output) lines.push(`   - Hasil / Output : ${item.output}`);
      if (item.assigned_by) lines.push(`   - Pemberi Tugas  : ${item.assigned_by}`);
      if (item.status) lines.push(`   - Status         : ${item.status}`);
      if (item.obstacles) lines.push(`   - Kendala/Catatan: ${item.obstacles}`);
      const evList = item.evidences || [];
      if (evList.length > 0) {
        lines.push(`   - Bukti Dukung   : ${evList.map((e) => e.original_name).join(", ")}`);
      }
      if (item.drive_url) {
        lines.push(`   - Link Drive     : ${item.drive_url.split("\n")[0]}`);
      }
      lines.push("");
    });
    return lines.join("\n");
  }

  if (formatType === "ringkas") {
    const userHeader = userName ? ` - ${userName}` : "";
    const lines = [`📋 Laporan Kegiatan Hari Ini (${dateFormatted})${userHeader}`, ""];
    for (const item of worklogs) {
      const timeSpan = item.start_time
        ? `${item.start_time}${item.end_time ? ` - ${item.end_time}` : ""}: `
        : "";
      const outputStr = item.output ? ` (Hasil: ${item.output})` : "";
      const statusTag = item.status && item.status !== "Selesai" ? ` [${item.status}]` : "";
      const userTag = !userName && item.user_name ? ` [${item.user_name}]` : "";
      lines.push(`• ${timeSpan}${item.activity_name}${outputStr}${statusTag}${userTag}`);
    }
    return lines.join("\n");
  }

  // tabel (Markdown)
  const rows = [
    "| No | Pegawai | Waktu | Uraian Kegiatan | Output/Hasil | Status | Bukti Dukung |",
    "|---|---|---|---|---|---|---|",
  ];
  worklogs.forEach((item, idx) => {
    const timeSpan = [item.start_time, item.end_time].filter(Boolean).join(" - ") || "-";
    const evCount = item.evidences?.length ? `${item.evidences.length} file` : "-";
    rows.push(
      `| ${idx + 1} | ${item.user_name || "Umum"} | ${timeSpan} | ${item.activity_name} | ${item.output || "-"} | ${item.status || "Selesai"} | ${evCount} |`
    );
  });
  return rows.join("\n");
}

export async function generateExcelBuffer(
  dateStr: string,
  worklogs: WorklogRow[],
  userName?: string | null
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Laporan Harian");
  const dateFormatted = formatDateId(dateStr);

  ws.mergeCells("A1:I1");
  ws.getCell("A1").value = "LAPORAN DETAIL KINERJA & AKTIVITAS HARIAN";
  ws.getCell("A1").font = { name: "Calibri", size: 14, bold: true, color: { argb: "FF1E3A8A" } };
  ws.getRow(1).height = 25;

  ws.mergeCells("A2:I2");
  const userSubtitle = userName ? ` | Pegawai: ${userName}` : " | Semua Pegawai";
  ws.getCell("A2").value = `Hari/Tanggal: ${dateFormatted}${userSubtitle}`;
  ws.getCell("A2").font = { name: "Calibri", size: 11, italic: true };
  ws.getRow(2).height = 20;

  const headers = [
    { header: "No", width: 6 },
    { header: "Nama Pegawai", width: 22 },
    { header: "Waktu (Jam)", width: 16 },
    { header: "Uraian Aktivitas / Kegiatan", width: 38 },
    { header: "Output / Hasil Pekerjaan", width: 30 },
    { header: "Pemberi Tugas", width: 20 },
    { header: "Status", width: 18 },
    { header: "Bukti Dukung", width: 26 },
    { header: "Link Google Drive", width: 36 },
  ];

  const headerRow = ws.getRow(4);
  headerRow.height = 26;
  headers.forEach((h, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = h.header;
    cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E40AF" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    ws.getColumn(i + 1).width = h.width;
  });

  worklogs.forEach((item, idx) => {
    const row = ws.getRow(5 + idx);
    row.height = 24;
    const timeSpan = [item.start_time, item.end_time].filter(Boolean).join(" - ") || "-";
    const evText = item.evidences?.length
      ? item.evidences.map((e) => e.original_name).join(", ")
      : "-";

    const vals = [
      idx + 1,
      item.user_name || "Umum",
      timeSpan,
      item.activity_name,
      item.output || "-",
      item.assigned_by || "-",
      item.status || "Selesai",
      evText,
      item.drive_url || "-",
    ];

    vals.forEach((v, i) => {
      const cell = row.getCell(i + 1);
      cell.value = v;
      cell.font = { name: "Calibri", size: 10 };
      cell.alignment = {
        horizontal: i === 0 || i === 2 || i === 6 ? "center" : "left",
        vertical: "middle",
        wrapText: true,
      };
      if (idx % 2 === 1) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      }
    });
  });

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}
