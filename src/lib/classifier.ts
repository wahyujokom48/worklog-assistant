import { GoogleGenAI } from "@google/genai";
import { getEnv } from "./env.js";
import {
  formatDateId,
  formatHHMM,
  getNowParts,
  parseNaturalDeadline,
} from "./time.js";

export type MessageIntent =
  | "worklog_done"
  | "worklog_in_progress"
  | "task_deadline"
  | "task_todo"
  | "greeting_or_help";

export interface ClassifiedItem {
  title: string;
  start_time: string;
  end_time: string;
  output: string;
  assigned_by: string;
  deadline_iso: string | null;
  priority: "Tinggi" | "Sedang" | "Rendah";
  obstacles: string;
}

export interface ClassificationResult {
  intent: MessageIntent;
  items: ClassifiedItem[];
  source: "gemini" | "rule-based";
}

// ----------------- Natural Language Helpers -----------------

export function parseNaturalTimeAndActivity(text: string): {
  start_time: string;
  end_time: string;
  cleaned: string;
} {
  if (!text) return { start_time: "", end_time: "", cleaned: "" };
  let start_time = "";
  let end_time = "";
  let cleaned = text.trim();

  const rangePattern =
    /(?:\b(?:untuk|dari|mulai|pada|sekitar)\s+)?(?:\b(?:jam|pukul|pkl\.?)\s*)?(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam|petang)?\s*(?:sampai(?:\s+dengan)?|hingga|s\/d|sd\.?|s\.d\.?|-|–|—|ke)\s*(?:\b(?:jam|pukul|pkl\.?)\s*)?(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam|petang)?\b/i;

  const m = rangePattern.exec(cleaned);
  if (m) {
    const [, h1, m1, p1Raw, h2, m2, p2] = m;
    const p1 = p1Raw || p2;
    const s = formatHHMM(h1, m1, p1);
    const e = formatHHMM(h2, m2, p2);
    if (s && e) {
      start_time = s;
      end_time = e;
      cleaned = (cleaned.slice(0, m.index) + " " + cleaned.slice(m.index + m[0].length)).trim();
    }
  } else {
    const singlePattern =
      /(?:\b(?:untuk|dari|mulai|pada|sekitar)\s+)?(?:\b(?:jam|pukul|pkl\.?)\s+(\d{1,2})(?:[:.](\d{2}))?|\b(\d{1,2})[:.](\d{2}))(?:\s*(pagi|siang|sore|malam|petang))?\b/i;
    const m2 = singlePattern.exec(cleaned);
    if (m2) {
      const h1 = m2[1] || m2[3];
      const min1 = m2[2] || m2[4];
      const p1 = m2[5];
      const s = formatHHMM(h1, min1, p1);
      if (s) {
        start_time = s;
        cleaned = (cleaned.slice(0, m2.index) + " " + cleaned.slice(m2.index + m2[0].length)).trim();
      }
    }
  }

  cleaned = cleaned.replace(/\s{2,}/g, " ").replace(/^[\s,;\-:|]+|[\s,;\-:|]+$/g, "");
  if (!cleaned) cleaned = text.trim();
  return { start_time, end_time, cleaned };
}

export function parseNaturalFields(text: string): {
  start_time: string;
  end_time: string;
  title: string;
  assigned_by: string;
  output: string;
  priority: "Tinggi" | "Sedang" | "Rendah";
} {
  const { start_time, end_time, cleaned } = parseNaturalTimeAndActivity(text);
  let remaining = cleaned;
  let output = "";
  let assigned_by = "";

  // Priority detection
  let priority: "Tinggi" | "Sedang" | "Rendah" = "Sedang";
  if (/\b(urgent|mendesak|penting|segera|prioritas\s+tinggi|asap|darurat)\b/i.test(text)) {
    priority = "Tinggi";
  } else if (/\b(santai|prioritas\s+rendah|low|kapan-kapan)\b/i.test(text)) {
    priority = "Rendah";
  }

  // Output detection
  const outPattern =
    /(?:,|\s|^)\b(?:output|hasilnya|hasil|menghasilkan)\s*[:\-]?\s*([^,|;\n]+?)(?=\s+\b(?:dari|oleh|arahan|instruksi|disposisi|permintaan|perintah)\b|,|\||;|$)/i;
  const mOut = outPattern.exec(remaining);
  if (mOut) {
    output = mOut[1].trim().replace(/^[\s,;\-:]+|[\s,;\-:]+$/g, "");
    remaining = (remaining.slice(0, mOut.index) + " " + remaining.slice(mOut.index + mOut[0].length)).trim();
  }

  // Assigned-by detection
  const assignPattern =
    /(?:,|\s|^)\b(?:atas\s+arahan|arahan|instruksi|disposisi|perintah|permintaan|diminta\s+oleh|ditugaskan\s+oleh|tugas\s+dari|kerjaan\s+dari|dari|oleh)\s+(?:dari\s+)?([^,|;\n]+?)(?=\s+\b(?:untuk|pada|tentang|mengenai|terkait|output|hasil|menghasilkan|deadline|besok|lusa|hari\s+ini|senin|selasa|rabu|kamis|jumat|sabtu|minggu)\b|,|\||;|$)/i;
  const mAss = assignPattern.exec(remaining);
  if (mAss) {
    const candidate = mAss[1].trim().replace(/^[\s,;\-:]+|[\s,;\-:]+$/g, "");
    if (candidate.length >= 2 && !/^\d+$/.test(candidate)) {
      assigned_by = candidate;
      remaining = (remaining.slice(0, mAss.index) + " " + remaining.slice(mAss.index + mAss[0].length)).trim();
    }
  }

  const title = remaining.replace(/\s{2,}/g, " ").replace(/^[\s,;\-:|]+|[\s,;\-:|]+$/g, "") || text.trim();
  return { start_time, end_time, title, assigned_by, output, priority };
}

function cleanIntentPrefixes(text: string): string {
  return text
    .replace(
      /^(?:tolong\s+)?(?:ingatkan(?:\s+saya)?|ingetin(?:\s+saya)?|reminder|deadline|dl|tugas|todo|to-do|list(?:\s+(?:kerjaan|tugas|pekerjaan))?(?:\s+hari\s+ini)?|rencana(?:\s+hari\s+ini)?|mau\s+(?:ngerjain|kerjain|mengerjakan)|akan\s+(?:mengerjakan|ngerjain)|sedang\s+|lagi\s+|lg\s+|masih\s+|sudah\s+|udah\s+|telah\s+|barusan\s+|tadi\s+|selesai\s+)\s*[:\-]?\s*/i,
      ""
    )
    .trim();
}

function splitListLines(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length <= 1) return [text.trim()];

  // Check if lines after optional header are bulleted/numbered
  const bulletRegex = /^(?:[-*•▪▸]|\d+[.)])\s+(.+)$/;
  const extracted: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = bulletRegex.exec(lines[i]);
    if (m) {
      extracted.push(m[1].trim());
    } else if (i === 0 && /[:：]$/.test(lines[i])) {
      // Header line like "List kerjaan hari ini:" — skip as item
      continue;
    } else if (i === 0 && /\b(list|daftar|todo|to-do|rencana|mau\s+(?:ngerjain|kerjain|mengerjakan)|tugas)\b/i.test(lines[i]) && lines.length >= 2) {
      continue;
    } else {
      extracted.push(lines[i]);
    }
  }

  return extracted.length > 0 ? extracted : [text.trim()];
}

// ----------------- Rule-Based Fallback Classifier -----------------

const GREETINGS = new Set([
  "halo", "hai", "hi", "hello", "p", "tes", "test", "ok", "oke", "okay",
  "siap", "makasih", "terima kasih", "thanks", "thank you", "pagi", "siang", "sore", "malam",
]);

export function classifyWithRules(text: string, refDate = new Date()): ClassificationResult {
  const trimmed = (text || "").trim();
  const lower = trimmed.toLowerCase();

  if (!trimmed || trimmed.length < 3 || GREETINGS.has(lower)) {
    return { intent: "greeting_or_help", items: [], source: "rule-based" };
  }

  // Split pipe-delimited single worklog/task first
  const lines = splitListLines(trimmed);
  const isMultiItem = lines.length > 1;

  // Detect intent
  const hasDeadlineWord =
    /\b(deadline|dl|tenggat|batas\s+waktu|paling\s+lambat|maksimal|max\s+jam|ingatkan|ingetin|reminder|harus\s+selesai|harus\s+kumpul|dikumpulkan|kumpul\s+(?:besok|lusa|hari\s+ini|senin|selasa|rabu|kamis|jumat|sabtu|minggu|tgl|tanggal))\b/i.test(
      lower
    );

  const hasTodoWord =
    /\b(mau\s+(?:ngerjain|kerjain|mengerjakan|bikin|buat|cek|kirim|rapat|revisi|verifikasi|input)|akan\s+(?:mengerjakan|ngerjain|bikin|buat|kirim|rapat)|rencana|list\s+(?:kerjaan|pekerjaan|tugas)|daftar\s+(?:kerjaan|pekerjaan|tugas)|todo|to-do|to\s+do|target\s+(?:hari\s+ini|besok)|nanti\s+mau|besok\s+mau|belum\s+(?:selesai|dikerjakan|sempat))\b/i.test(
      lower
    );

  const hasInProgressWord =
    /\b(sedang|lagi|lg|masih\s+(?:ngerjain|mengerjakan|proses|rapat|verifikasi|input|revisi)|on\s*-?\s*progress|sementara\s+(?:mengerjakan|ngerjain|proses)|mulai\s+(?:mengerjakan|ngerjain))\b/i.test(
      lower
    );

  const hasDoneWord =
    /\b(sudah|udah|telah|selesai|barusan|tadi|habis\s+(?:rapat|meeting|kirim|verifikasi|input))\b/i.test(
      lower
    );

  let intent: MessageIntent = "worklog_done";

  if (hasDeadlineWord) {
    intent = "task_deadline";
  } else if (hasTodoWord || (isMultiItem && !hasDoneWord && !hasInProgressWord)) {
    intent = "task_todo";
  } else if (hasInProgressWord && !hasDoneWord) {
    intent = "worklog_in_progress";
  } else {
    // Check if there is a future relative date like "besok" or "senin depan" without past words
    const hasFutureDate = /\b(besok|lusa|senin|selasa|rabu|kamis|jum'?at|sabtu|minggu|tgl\.?\s*\d+|tanggal\s+\d+)\b/i.test(lower);
    if (hasFutureDate && !hasDoneWord) {
      intent = "task_deadline";
    } else {
      intent = "worklog_done";
    }
  }

  const items: ClassifiedItem[] = lines.map((line) => {
    const pipeParts = line.split("|").map((p) => p.trim());
    const mainText = pipeParts[0] || line;
    const parsed = parseNaturalFields(mainText);
    const cleanedTitle = cleanIntentPrefixes(parsed.title) || parsed.title;

    let deadlineIso: string | null = null;
    if (intent === "task_deadline" || intent === "task_todo") {
      deadlineIso = parseNaturalDeadline(pipeParts[1] || line, refDate);
    }

    return {
      title: cleanedTitle,
      start_time: intent === "worklog_done" || intent === "worklog_in_progress" ? parsed.start_time : "",
      end_time: intent === "worklog_done" || intent === "worklog_in_progress" ? parsed.end_time : "",
      output: pipeParts[1] && (intent === "worklog_done" || intent === "worklog_in_progress") ? pipeParts[1] : parsed.output,
      assigned_by: pipeParts[2] || parsed.assigned_by,
      deadline_iso: deadlineIso,
      priority: parsed.priority,
      obstacles: "",
    };
  });

  return { intent, items, source: "rule-based" };
}

// ----------------- Hybrid Gemini AI Classifier -----------------

const CLASSIFICATION_SCHEMA = {
  type: "object",
  properties: {
    intent: {
      type: "string",
      enum: [
        "worklog_done",
        "worklog_in_progress",
        "task_deadline",
        "task_todo",
        "greeting_or_help",
      ],
      description:
        "worklog_done: pekerjaan yang sudah dilakukan/diselesaikan; worklog_in_progress: pekerjaan yang sedang dikerjakan saat ini; task_deadline: tugas/pekerjaan yang punya tenggat waktu/deadline/pengingat; task_todo: rencana atau daftar (list) pekerjaan yang mau dikerjakan; greeting_or_help: hanya sapaan singkat atau pertanyaan bantuan.",
    },
    items: {
      type: "array",
      description:
        "Daftar item pekerjaan/tugas yang diekstrak. Bisa 1 item, atau banyak item jika pengguna menulis daftar/list beberapa pekerjaan sekaligus.",
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Uraian kegiatan atau judul tugas yang ringkas dan jelas (tanpa kata pengantar seperti 'tadi saya', 'tolong ingatkan', 'mau ngerjain').",
          },
          start_time: {
            type: "string",
            description: "Jam mulai format HH:MM (24 jam) jika disebut untuk worklog, atau string kosong.",
          },
          end_time: {
            type: "string",
            description: "Jam selesai format HH:MM (24 jam) jika disebut untuk worklog, atau string kosong.",
          },
          output: {
            type: "string",
            description: "Hasil/output pekerjaan jika disebut, atau string kosong.",
          },
          assigned_by: {
            type: "string",
            description: "Pemberi tugas/arahan (mis. 'Bu Kabid', 'Pak Kepala') jika disebut, atau string kosong.",
          },
          deadline_iso: {
            type: "string",
            description:
              "Format ISO-8601 dengan offset +07:00 (contoh: 2026-12-09T15:00:00+07:00) jika ada tenggat waktu/jadwal target. Kosongkan (string kosong) jika tidak ada deadline.",
          },
          priority: {
            type: "string",
            enum: ["Tinggi", "Sedang", "Rendah"],
            description: "Prioritas tugas. Default 'Sedang', 'Tinggi' jika mendesak/urgent/penting/segera.",
          },
          obstacles: {
            type: "string",
            description: "Kendala atau catatan tambahan jika ada, atau string kosong.",
          },
        },
        required: [
          "title",
          "start_time",
          "end_time",
          "output",
          "assigned_by",
          "deadline_iso",
          "priority",
          "obstacles",
        ],
      },
    },
  },
  required: ["intent", "items"],
};

export async function classifyMessage(
  text: string,
  refDate = new Date()
): Promise<ClassificationResult> {
  const trimmed = (text || "").trim();
  const lower = trimmed.toLowerCase();

  if (!trimmed || trimmed.length < 3 || GREETINGS.has(lower)) {
    return { intent: "greeting_or_help", items: [], source: "rule-based" };
  }

  const apiKey = getEnv("GEMINI_API_KEY");
  if (!apiKey) {
    return classifyWithRules(trimmed, refDate);
  }

  const model = getEnv("GEMINI_MODEL", "gemini-3.5-flash-lite");
  const nowParts = getNowParts(refDate);
  const todayReadable = formatDateId(nowParts.dateStr);

  const systemInstruction = [
    "Anda adalah asisten klasifikasi catatan kerja bahasa Indonesia yang akurat dan ringkas.",
    `Waktu sekarang (WIB / UTC+7): ${todayReadable}, tanggal ${nowParts.dateStr}, pukul ${nowParts.timeStr}.`,
    "Klasifikasikan pesan pengguna ke salah satu dari 5 intent:",
    "1. worklog_done: pekerjaan yang SUDAH dilaksanakan/selesai (mis. 'tadi rapat jam 9-11', 'sudah kirim surat', 'verifikasi SPJ selesai').",
    "2. worklog_in_progress: pekerjaan yang SEDANG dikerjakan sekarang (mis. 'lagi bikin paparan dari jam 10', 'sedang input data', 'masih rapat').",
    "3. task_deadline: tugas yang memiliki DEADLINE / tenggat waktu / pengingat di masa depan (mis. 'deadline SPJ besok jam 3 sore', 'ingatkan Jumat pagi kirim laporan').",
    "4. task_todo: RENCANA atau LIST pekerjaan yang MAU dikerjakan tanpa menekankan sudah selesai (mis. 'mau ngerjain: 1. cek email 2. buat draft', 'rencana hari ini mau revisi laporan').",
    "5. greeting_or_help: hanya sapaan singkat atau pertanyaan yang bukan catatan kerja/tugas.",
    "Aturan penting:",
    "- Jika pengguna mengirim daftar bernomor/bullet atau beberapa baris pekerjaan, pecah menjadi beberapa objek di array items.",
    "- Konversi semua ekspresi tanggal/jam relatif ('besok', 'lusa', 'Jumat sore', 'tgl 15') ke deadline_iso format YYYY-MM-DDTHH:MM:00+07:00 berdasarkan waktu sekarang.",
    "- Jika jam tidak disebut pada deadline, gunakan default 17:00 (pagi=09:00, siang=13:00, sore=16:00, malam=20:00).",
    "- Bersihkan judul dari kata pengantar ('tadi saya', 'tolong ingatkan', 'mau ngerjain').",
  ].join("\n");

  try {
    const ai = new GoogleGenAI({ apiKey });
    const interaction = await ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: trimmed,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: CLASSIFICATION_SCHEMA,
      },
    });

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      return classifyWithRules(trimmed, refDate);
    }

    const parsed = JSON.parse(rawJson) as {
      intent?: MessageIntent;
      items?: Array<Partial<ClassifiedItem>>;
    };

    const validIntents: MessageIntent[] = [
      "worklog_done",
      "worklog_in_progress",
      "task_deadline",
      "task_todo",
      "greeting_or_help",
    ];
    if (!parsed.intent || !validIntents.includes(parsed.intent)) {
      return classifyWithRules(trimmed, refDate);
    }

    const items: ClassifiedItem[] = (parsed.items || [])
      .filter((it) => it && typeof it.title === "string" && it.title.trim().length > 0)
      .map((it) => ({
        title: it.title!.trim(),
        start_time: (it.start_time || "").trim(),
        end_time: (it.end_time || "").trim(),
        output: (it.output || "").trim(),
        assigned_by: (it.assigned_by || "").trim(),
        deadline_iso:
          it.deadline_iso && it.deadline_iso.trim().length >= 10
            ? it.deadline_iso.trim()
            : null,
        priority:
          it.priority === "Tinggi" || it.priority === "Rendah" ? it.priority : "Sedang",
        obstacles: (it.obstacles || "").trim(),
      }));

    if (parsed.intent !== "greeting_or_help" && items.length === 0) {
      return classifyWithRules(trimmed, refDate);
    }

    return {
      intent: parsed.intent,
      items,
      source: "gemini",
    };
  } catch (err) {
    console.warn("Gemini classification failed, falling back to rule-based:", err);
    return classifyWithRules(trimmed, refDate);
  }
}
