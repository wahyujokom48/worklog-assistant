import { describe, expect, it } from "vitest";
import { classifyWithRules } from "../src/lib/classifier.js";
import { parseNaturalDeadline } from "../src/lib/time.js";

// Reference time: Tuesday, 2026-12-08 10:00 WIB (+07:00)
const REF_DATE = new Date("2026-12-08T10:00:00+07:00");

describe("Hybrid Classifier (Rule-Based Engine)", () => {
  it("detects completed worklog with time range, assigned_by, and output", () => {
    const res = classifyWithRules(
      "Tadi rapat koordinasi anggaran jam 9 sampai jam 11 dari Bu Kabid, output draft notulensi",
      REF_DATE
    );
    expect(res.intent).toBe("worklog_done");
    expect(res.items).toHaveLength(1);
    expect(res.items[0].start_time).toBe("09:00");
    expect(res.items[0].end_time).toBe("11:00");
    expect(res.items[0].assigned_by).toContain("Bu Kabid");
    expect(res.items[0].output).toContain("draft notulensi");
  });

  it("detects in-progress worklog", () => {
    const res = classifyWithRules("Lagi ngerjain bahan paparan pimpinan dari jam 10", REF_DATE);
    expect(res.intent).toBe("worklog_in_progress");
    expect(res.items).toHaveLength(1);
    expect(res.items[0].start_time).toBe("10:00");
  });

  it("detects deadline task with natural Indonesian date & urgent priority", () => {
    const res = classifyWithRules(
      "Deadline verifikasi SPJ besok jam 2 sore urgent dari Pak Kepala",
      REF_DATE
    );
    expect(res.intent).toBe("task_deadline");
    expect(res.items).toHaveLength(1);
    expect(res.items[0].priority).toBe("Tinggi");
    expect(res.items[0].deadline_iso).toBe("2026-12-09T14:00:00+07:00");
    expect(res.items[0].assigned_by).toContain("Pak Kepala");
  });

  it("detects multi-item to-do list", () => {
    const res = classifyWithRules(
      "Mau ngerjain hari ini:\n1. Cek email masuk\n2. Revisi draft laporan\n3. Kirim surat undangan",
      REF_DATE
    );
    expect(res.intent).toBe("task_todo");
    expect(res.items).toHaveLength(3);
    expect(res.items[0].title).toBe("Cek email masuk");
    expect(res.items[1].title).toBe("Revisi draft laporan");
    expect(res.items[2].title).toBe("Kirim surat undangan");
  });

  it("ignores short greetings", () => {
    expect(classifyWithRules("Halo", REF_DATE).intent).toBe("greeting_or_help");
    expect(classifyWithRules("ok", REF_DATE).intent).toBe("greeting_or_help");
  });
});

describe("Natural Deadline Parser", () => {
  it("parses day-of-week deadlines (Jumat jam 15.00 from Tuesday 2026-12-08)", () => {
    expect(parseNaturalDeadline("Jumat jam 15.00", REF_DATE)).toBe("2026-12-11T15:00:00+07:00");
  });

  it("parses date-of-month deadlines (tgl 20 pagi)", () => {
    expect(parseNaturalDeadline("tgl 20 pagi", REF_DATE)).toBe("2026-12-20T09:00:00+07:00");
  });

  it("parses explicit YYYY-MM-DD HH:MM", () => {
    expect(parseNaturalDeadline("2026-12-25 13:30", REF_DATE)).toBe("2026-12-25T13:30:00+07:00");
  });
});
