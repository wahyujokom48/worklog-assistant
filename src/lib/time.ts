import { getTimezone } from "./env.js";

const MONTHS_ID = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];

const DAYS_ID = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

const DAY_NAME_MAP: Record<string, number> = {
  minggu: 0,
  ahad: 0,
  senin: 1,
  selasa: 2,
  rabu: 3,
  kamis: 4,
  jumat: 5,
  "jum'at": 5,
  sabtu: 6,
};

/**
 * Returns local date/time components in configured timezone (default Asia/Jakarta / WIB).
 */
export function getNowParts(date = new Date(), tz = getTimezone()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value])
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(hour),
    minute: Number(parts.minute),
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${hour}:${parts.minute}`,
    timePrefix: `${hour}${parts.minute}${parts.second}`,
  };
}

export function getTodayStr(date = new Date()): string {
  return getNowParts(date).dateStr;
}

export function getCurrentTimeStr(date = new Date()): string {
  return getNowParts(date).timeStr;
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function formatDateId(dateStr: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr || "";
  const [y, m, d] = dateStr.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayName = DAYS_ID[dt.getUTCDay()];
  const monthName = MONTHS_ID[m - 1] || "";
  return `${dayName}, ${d} ${monthName} ${y}`;
}

export function formatDeadlineId(isoOrStr: string | null | undefined): string {
  if (!isoOrStr) return "Tanpa deadline";
  const dt = new Date(isoOrStr);
  if (Number.isNaN(dt.getTime())) return isoOrStr;
  const p = getNowParts(dt);
  return `${String(p.day).padStart(2, "0")}-${String(p.month).padStart(2, "0")}-${p.year} ${p.timeStr}`;
}

/**
 * Converts local WIB dateStr + HH:MM to ISO-8601 string with +07:00 offset.
 */
export function localDateTimeToIso(dateStr: string, hhmm = "17:00"): string {
  const cleanTime = /^\d{2}:\d{2}$/.test(hhmm) ? hhmm : "17:00";
  return `${dateStr}T${cleanTime}:00+07:00`;
}

export function formatHHMM(
  hourStr: string,
  minuteStr?: string | null,
  period?: string | null
): string {
  let h = Number.parseInt(hourStr, 10);
  const m = minuteStr ? Number.parseInt(minuteStr, 10) : 0;
  const p = (period || "").toLowerCase().trim();
  if (p === "siang" && h >= 1 && h <= 4) {
    h += 12;
  } else if ((p === "sore" || p === "malam" || p === "petang") && h >= 1 && h <= 11) {
    h += 12;
  }
  if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
  return "";
}

export function parseDateInput(text: string, refDate = new Date()): string {
  const lower = (text || "").trim().toLowerCase();
  const today = getTodayStr(refDate);
  if (lower === "kemarin" || lower === "yesterday") {
    return addDaysToDateStr(today, -1);
  }
  if (lower === "besok" || lower === "tomorrow") {
    return addDaysToDateStr(today, 1);
  }
  if (lower === "lusa") {
    return addDaysToDateStr(today, 2);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) {
    return lower;
  }
  return today;
}

/**
 * Parses natural Indonesian deadline expressions into ISO-8601 (+07:00).
 * Supports: "hari ini 16:00", "besok jam 2 sore", "lusa pagi", "jumat jam 15.00",
 * "tgl 20 jam 10", "2026-12-15 14:00", "2026-12-15".
 */
export function parseNaturalDeadline(text: string, refDate = new Date()): string | null {
  const raw = (text || "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const nowParts = getNowParts(refDate);
  const today = nowParts.dateStr;

  // Extract time if mentioned
  let timeStr = "17:00";
  const timeRegex =
    /(?:\b(?:jam|pukul|pkl\.?)\s*)?(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam|petang)?\b/i;
  const explicitTimeRegex =
    /(?:\b(?:jam|pukul|pkl\.?)\s+(\d{1,2})(?:[:.](\d{2}))?|\b(\d{1,2})[:.](\d{2}))(?:\s*(pagi|siang|sore|malam|petang))?\b/i;

  const tm = explicitTimeRegex.exec(lower);
  if (tm) {
    const h = tm[1] || tm[3];
    const min = tm[2] || tm[4];
    const per = tm[5];
    const formatted = formatHHMM(h, min, per);
    if (formatted) timeStr = formatted;
  } else if (lower.includes("pagi")) {
    timeStr = "09:00";
  } else if (lower.includes("siang")) {
    timeStr = "13:00";
  } else if (lower.includes("sore")) {
    timeStr = "16:00";
  } else if (lower.includes("malam")) {
    timeStr = "20:00";
  }

  // 1. Standard YYYY-MM-DD [HH:MM]
  const isoDateMatch = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2})[:.](\d{2}))?/.exec(raw);
  if (isoDateMatch) {
    const dStr = isoDateMatch[1];
    if (isoDateMatch[2]) {
      const f = formatHHMM(isoDateMatch[2], isoDateMatch[3]);
      if (f) timeStr = f;
    }
    return localDateTimeToIso(dStr, timeStr);
  }

  // 2. Relative days: hari ini, besok, lusa, minggu depan
  if (/\b(hari ini|hr ini|today|nanti)\b/.test(lower)) {
    return localDateTimeToIso(today, timeStr);
  }
  if (/\b(besok|bsk|tomorrow)\b/.test(lower)) {
    return localDateTimeToIso(addDaysToDateStr(today, 1), timeStr);
  }
  if (/\blusa\b/.test(lower)) {
    return localDateTimeToIso(addDaysToDateStr(today, 2), timeStr);
  }

  // 3. Day of week: senin..minggu (+ optional "depan")
  const dayMatch = /\b(senin|selasa|rabu|kamis|jum'?at|sabtu|minggu|ahad)(?:\s+depan)?\b/i.exec(lower);
  if (dayMatch) {
    const targetDow = DAY_NAME_MAP[dayMatch[1].toLowerCase()];
    if (targetDow !== undefined) {
      const [y, m, d] = today.split("-").map(Number);
      const currentDow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      let diff = (targetDow - currentDow + 7) % 7;
      if (diff === 0 || lower.includes("depan")) {
        diff = diff === 0 ? 7 : diff + (lower.includes("depan") && diff < 7 ? 7 : 0);
      }
      return localDateTimeToIso(addDaysToDateStr(today, diff), timeStr);
    }
  }

  // 4. "tgl 15" / "tanggal 20"
  const tglMatch = /\b(?:tgl\.?|tanggal)\s+(\d{1,2})\b/i.exec(lower);
  if (tglMatch) {
    const dayNum = Number.parseInt(tglMatch[1], 10);
    if (dayNum >= 1 && dayNum <= 31) {
      let y = nowParts.year;
      let m = nowParts.month;
      if (dayNum < nowParts.day) {
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
      }
      const dStr = `${y}-${String(m).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
      return localDateTimeToIso(dStr, timeStr);
    }
  }

  // 5. Fallback: if only a time was given alongside deadline context
  const simpleTm = timeRegex.exec(lower);
  if (tm || (simpleTm && /\b(jam|pukul|pkl)\b/.test(lower))) {
    return localDateTimeToIso(today, timeStr);
  }

  return null;
}
