import os
import zipfile
from io import BytesIO
from datetime import datetime
from typing import Dict, Any, List
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, PatternFill, Border, Side
from app.db import get_worklogs_by_date, get_evidences_by_date
from app.config import STORAGE_DIR

def format_date_id(date_str: str) -> str:
    try:
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        months = [
            "Januari", "Februari", "Maret", "April", "Mei", "Juni",
            "Juli", "Agustus", "September", "Oktober", "November", "Desember"
        ]
        days = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"]
        day_name = days[dt.weekday()]
        return f"{day_name}, {dt.day} {months[dt.month - 1]} {dt.year}"
    except Exception:
        return date_str

def generate_daily_text_summary(date_str: str, format_type: str = "ekinerja",
                                telegram_id: str = None, user_name: str = None) -> str:
    worklogs = get_worklogs_by_date(date_str, telegram_id=telegram_id, user_name=user_name)
    date_formatted = format_date_id(date_str)

    if not worklogs:
        user_info = f" untuk {user_name}" if user_name else ""
        return f"Belum ada catatan aktivitas{user_info} untuk tanggal {date_formatted}."

    if format_type == "ekinerja":
        lines = [
            f"REKAPITULASI DETAIL LAPORAN KINERJA HARIAN",
            f"Hari/Tanggal : {date_formatted}",
        ]
        if user_name:
            lines.append(f"Nama Pegawai : {user_name}")
        lines.extend([
            f"=" * 60,
            ""
        ])
        for idx, item in enumerate(worklogs, 1):
            time_span = f"[{item['start_time']} - {item['end_time']}]" if (item['start_time'] or item['end_time']) else "[Jam Fleksibel]"
            user_tag = f" ({item['user_name']})" if (not user_name and item.get('user_name')) else ""
            lines.append(f"{idx}. {time_span} {item['activity_name']}{user_tag}")
            if item.get('output'):
                lines.append(f"   - Hasil / Output : {item['output']}")
            if item.get('assigned_by'):
                lines.append(f"   - Pemberi Tugas  : {item['assigned_by']}")
            if item.get('status'):
                lines.append(f"   - Status         : {item['status']}")
            if item.get('obstacles'):
                lines.append(f"   - Kendala/Catatan: {item['obstacles']}")
            
            ev_list = item.get('evidences', [])
            if ev_list:
                ev_names = ", ".join([e['original_name'] for e in ev_list])
                lines.append(f"   - Bukti Dukung   : {ev_names}")
            lines.append("")
        return "\n".join(lines)

    elif format_type == "ringkas":
        user_header = f" - {user_name}" if user_name else ""
        lines = [
            f"📋 *Laporan Kegiatan Hari Ini ({date_formatted}){user_header}*",
            ""
        ]
        for idx, item in enumerate(worklogs, 1):
            time_span = f"{item['start_time']} - {item['end_time']}: " if item['start_time'] else ""
            output_str = f" (Hasil: {item['output']})" if item.get('output') else ""
            user_tag = f" [{item['user_name']}]" if (not user_name and item.get('user_name')) else ""
            lines.append(f"• {time_span}{item['activity_name']}{output_str}{user_tag}")
        return "\n".join(lines)

    elif format_type == "tabel":
        header = "| No | Pegawai | Waktu | Uraian Kegiatan | Output/Hasil | Status | Bukti Dukung |"
        sep = "|---|---|---|---|---|---|---|"
        rows = [header, sep]
        for idx, item in enumerate(worklogs, 1):
            time_span = f"{item['start_time'] or ''} - {item['end_time'] or ''}"
            output = item['output'] or "-"
            status = item['status'] or "Selesai"
            pegawai = item.get('user_name') or "Umum"
            ev_list = item.get('evidences', [])
            ev_count = f"{len(ev_list)} file" if ev_list else "-"
            rows.append(f"| {idx} | {pegawai} | {time_span} | {item['activity_name']} | {output} | {status} | {ev_count} |")
        return "\n".join(rows)

    return ""

def generate_excel_report(date_str: str, telegram_id: str = None, user_name: str = None) -> BytesIO:
    worklogs = get_worklogs_by_date(date_str, telegram_id=telegram_id, user_name=user_name)
    date_formatted = format_date_id(date_str)

    wb = Workbook()
    ws = wb.active
    ws.title = "Laporan Harian"

    # Styling definitions
    title_font = Font(name="Calibri", size=14, bold=True, color="1E3A8A")
    subtitle_font = Font(name="Calibri", size=11, italic=True)
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    header_fill = PatternFill(start_color="1E40AF", end_color="1E40AF", fill_type="solid")
    regular_font = Font(name="Calibri", size=10)
    center_align = Alignment(horizontal="center", vertical="center", wrap_text=True)
    left_align = Alignment(horizontal="left", vertical="center", wrap_text=True)
    thin_border_side = Side(border_style="thin", color="CBD5E1")
    cell_border = Border(left=thin_border_side, right=thin_border_side, top=thin_border_side, bottom=thin_border_side)

    # Title
    ws.merge_cells("A1:H1")
    ws["A1"] = "LAPORAN DETAIL KINERJA & AKTIVITAS HARIAN"
    ws["A1"].font = title_font
    ws["A1"].alignment = Alignment(horizontal="left", vertical="center")

    ws.merge_cells("A2:H2")
    user_subtitle = f" | Pegawai: {user_name}" if user_name else " | Semua Pegawai"
    ws["A2"] = f"Hari/Tanggal: {date_formatted}{user_subtitle}"
    ws["A2"].font = subtitle_font
    ws["A2"].alignment = Alignment(horizontal="left", vertical="center")

    ws.row_dimensions[1].height = 25
    ws.row_dimensions[2].height = 20
    ws.row_dimensions[4].height = 26

    # Headers
    headers = [
        ("No", 6, center_align),
        ("Nama Pegawai", 22, left_align),
        ("Waktu (Jam)", 16, center_align),
        ("Uraian Aktivitas / Kegiatan", 38, left_align),
        ("Output / Hasil Pekerjaan", 32, left_align),
        ("Pemberi Tugas", 22, left_align),
        ("Status", 14, center_align),
        ("Bukti Dukung Terlampir", 30, left_align)
    ]

    for col_idx, (header_text, width, align) in enumerate(headers, 1):
        cell = ws.cell(row=4, column=col_idx, value=header_text)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = center_align
        cell.border = cell_border
        col_letter = chr(64 + col_idx)
        ws.column_dimensions[col_letter].width = width

    # Rows
    current_row = 5
    for idx, item in enumerate(worklogs, 1):
        time_span = f"{item['start_time'] or ''} - {item['end_time'] or ''}".strip(" -")
        ev_list = item.get('evidences', [])
        ev_text = ", ".join([e['original_name'] for e in ev_list]) if ev_list else "-"

        row_values = [
            (idx, center_align),
            (item.get('user_name') or "Umum", left_align),
            (time_span or "-", center_align),
            (item['activity_name'], left_align),
            (item['output'] or "-", left_align),
            (item['assigned_by'] or "-", left_align),
            (item['status'] or "Selesai", center_align),
            (ev_text, left_align)
        ]

        ws.row_dimensions[current_row].height = 24
        for col_idx, (val, align) in enumerate(row_values, 1):
            c = ws.cell(row=current_row, column=col_idx, value=val)
            c.font = regular_font
            c.alignment = align
            c.border = cell_border
            if current_row % 2 == 0:
                c.fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")

        current_row += 1

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer

def generate_zip_bundle(date_str: str, telegram_id: str = None, user_name: str = None) -> BytesIO:
    evidences = get_evidences_by_date(date_str, telegram_id=telegram_id, user_name=user_name)
    text_summary = generate_daily_text_summary(date_str, format_type="ekinerja", telegram_id=telegram_id, user_name=user_name)

    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
        prefix = f"{user_name}_" if user_name else ""
        # Add summary text file
        zip_file.writestr(f"rekap_pekerjaan_{prefix}{date_str}.txt", text_summary)

        # Add Excel report
        excel_buffer = generate_excel_report(date_str, telegram_id=telegram_id, user_name=user_name)
        zip_file.writestr(f"rekap_pekerjaan_{prefix}{date_str}.xlsx", excel_buffer.getvalue())

        # Add all evidence files
        for ev in evidences:
            file_path = ev.get("file_path", "")
            target_file = None
            if file_path and os.path.exists(file_path):
                target_file = file_path
            elif (STORAGE_DIR / ev["filename"]).exists():
                target_file = str(STORAGE_DIR / ev["filename"])
            elif (STORAGE_DIR / ev["date"] / ev["original_name"]).exists():
                target_file = str(STORAGE_DIR / ev["date"] / ev["original_name"])

            if target_file and os.path.exists(target_file):
                user_folder = ev.get('user_name') or "Umum"
                arcname = f"bukti_dukung/{user_folder}/{ev['original_name']}"
                zip_file.write(target_file, arcname=arcname)

    buffer.seek(0)
    return buffer
