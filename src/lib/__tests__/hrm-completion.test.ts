import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  admsAck,
  admsHandshake,
  foldPunches,
  generateDeviceSecret,
  hashSecret,
  normalizePunchTime,
  parseAttlog,
  punchesFromCsvRows,
  punchesFromJson,
  validSerial,
} from "../biometric";
import { parseCsv } from "../csv";
import {
  buildObjectiveTree,
  krProgress,
  objectiveProgress,
  objectiveStatus,
  suggestKrStatus,
  validParent,
} from "../okrs";
import {
  computeShiftMetrics,
  formatMinutes,
  isOvernight,
  mondayOf,
  parseRosterCells,
  reportCsvRows,
  resolveShiftId,
  shiftLength,
  summarizeReportRows,
  toCsv,
  validateShift,
  weekDates,
} from "../shifts";
import {
  buildQuestions,
  choiceStats,
  enpsStats,
  inAudience,
  parseQuestionLines,
  publishableGroups,
  ratingStats,
  responseRate,
  surveyPhase,
  validateAnswers,
} from "../surveys";

const DAY = { startTime: "09:00", endTime: "18:00", breakMinutes: 60, graceMinutes: 10 };
const NIGHT = { startTime: "22:00", endTime: "06:00", breakMinutes: 30, graceMinutes: 10 };

describe("shift metrics: day shift", () => {
  it("is on time within grace", () => {
    const m = computeShiftMetrics(DAY, "09:08", "18:00");
    assert.deepEqual(m, { late: 0, early: 0, overtime: 0, worked: 472 });
  });
  it("counts full lateness once grace is exceeded", () => {
    const m = computeShiftMetrics(DAY, "09:25", "18:05");
    assert.equal(m.late, 25);
    assert.equal(m.overtime, 0); // 5 min past the end is below the overtime threshold
  });
  it("counts early leave beyond grace and ignores small early exits", () => {
    assert.equal(computeShiftMetrics(DAY, "09:00", "17:00").early, 60);
    assert.equal(computeShiftMetrics(DAY, "09:00", "17:55").early, 0);
  });
  it("counts overtime from the 15 minute threshold", () => {
    assert.equal(computeShiftMetrics(DAY, "09:00", "18:14").overtime, 0);
    assert.equal(computeShiftMetrics(DAY, "09:00", "19:30").overtime, 90);
  });
  it("subtracts the break from worked minutes", () => {
    assert.equal(computeShiftMetrics(DAY, "09:00", "18:00").worked, 480);
  });
  it("early arrival is never late", () => {
    assert.equal(computeShiftMetrics(DAY, "08:30", "18:00").late, 0);
  });
  it("with only a check-in reports lateness and no worked time", () => {
    assert.deepEqual(computeShiftMetrics(DAY, "09:40", null), { late: 40, early: 0, overtime: 0, worked: null });
  });
  it("ignores malformed times", () => {
    assert.deepEqual(computeShiftMetrics(DAY, "9:40", "18:00"), { late: 0, early: 0, overtime: 0, worked: null });
  });
});

describe("shift metrics: overnight shift", () => {
  it("detects overnight and length", () => {
    assert.equal(isOvernight("22:00", "06:00"), true);
    assert.equal(isOvernight("09:00", "18:00"), false);
    assert.equal(shiftLength("22:00", "06:00"), 480);
  });
  it("on-time overnight shift", () => {
    const m = computeShiftMetrics(NIGHT, "21:55", "06:02");
    assert.equal(m.late, 0);
    assert.equal(m.early, 0);
    assert.equal(m.overtime, 0);
    assert.equal(m.worked, 487 - 30);
  });
  it("late arrival after midnight is measured from shift start", () => {
    assert.equal(computeShiftMetrics(NIGHT, "22:30", "06:00").late, 30);
    assert.equal(computeShiftMetrics(NIGHT, "00:30", "06:00").late, 150);
  });
  it("early leave and overtime across midnight", () => {
    assert.equal(computeShiftMetrics(NIGHT, "22:00", "04:00").early, 120);
    assert.equal(computeShiftMetrics(NIGHT, "22:00", "07:00").overtime, 60);
  });
});

describe("roster helpers", () => {
  it("resolves roster entry first, then default on working days", () => {
    assert.equal(resolveShiftId({ assignment: { shiftId: 3 }, defaultShiftId: 1, weekend: true }), 3);
    assert.equal(resolveShiftId({ assignment: { shiftId: null }, defaultShiftId: 1, weekend: false }), null);
    assert.equal(resolveShiftId({ assignment: undefined, defaultShiftId: 1, weekend: false }), 1);
    assert.equal(resolveShiftId({ assignment: undefined, defaultShiftId: 1, weekend: true }), null);
  });
  it("finds Monday and the seven dates of a week", () => {
    assert.equal(mondayOf("2026-12-01"), "2026-11-30");
    assert.equal(mondayOf("2026-11-29"), "2026-11-23"); // Sunday belongs to the previous week
    assert.equal(mondayOf("2026-11-30"), "2026-11-30");
    assert.deepEqual(weekDates("2026-11-30"), ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  });
  it("parses roster cells and ignores foreign dates and junk", () => {
    const valid = new Set(["2026-11-30", "2026-12-01"]);
    const cells = parseRosterCells(
      [
        ["cell_5_2026-11-30", "7"],
        ["cell_5_2026-12-01", "off"],
        ["cell_6_2026-11-30", ""],
        ["cell_6_2026-12-09", "7"],
        ["cell_x_2026-11-30", "7"],
        ["cell_7_2026-11-30", "abc"],
        ["week", "2026-11-30"],
      ],
      valid,
    );
    assert.deepEqual(cells, [
      { employeeId: 5, date: "2026-11-30", shiftId: 7 },
      { employeeId: 5, date: "2026-12-01", shiftId: null },
      { employeeId: 6, date: "2026-11-30", shiftId: "clear" },
    ]);
  });
  it("validates shift definitions", () => {
    assert.deepEqual(validateShift({ name: "General", ...DAY }), {});
    assert.ok(validateShift({ name: "G", ...DAY }).name);
    assert.ok(validateShift({ name: "Same", startTime: "09:00", endTime: "09:00", breakMinutes: 0, graceMinutes: 0 }).endTime);
    assert.ok(validateShift({ name: "Long break", startTime: "09:00", endTime: "10:00", breakMinutes: 90, graceMinutes: 0 }).breakMinutes);
    assert.deepEqual(validateShift({ name: "Night", ...NIGHT }), {});
  });
  it("formats minutes", () => {
    assert.equal(formatMinutes(0), "0m");
    assert.equal(formatMinutes(95), "1h 35m");
    assert.equal(formatMinutes(120), "2h");
    assert.equal(formatMinutes(null), "—");
  });
});

describe("attendance report", () => {
  const rows = [
    { status: "present", lateMinutes: 20, earlyMinutes: 0, overtimeMinutes: 0, workedMinutes: 480 },
    { status: "wfh", lateMinutes: 0, earlyMinutes: 30, overtimeMinutes: 45, workedMinutes: 450 },
    { status: "half_day", lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0, workedMinutes: 240 },
    { status: "absent", lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0, workedMinutes: null },
    { status: "leave", lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0, workedMinutes: null },
  ];
  it("summarises days and variance", () => {
    const s = summarizeReportRows(rows);
    assert.equal(s.present, 2.5);
    assert.equal(s.absent, 1);
    assert.equal(s.leave, 1);
    assert.equal(s.lateDays, 1);
    assert.equal(s.lateMinutes, 20);
    assert.equal(s.earlyDays, 1);
    assert.equal(s.overtimeMinutes, 45);
    assert.equal(s.workedMinutes, 1170);
  });
  it("exports CSV with escaping and formula protection", () => {
    const csv = toCsv([{ name: 'Smith, "Al"', note: "=SUM(A1)", n: 3 }]);
    assert.equal(csv, 'name,note,n\n"Smith, ""Al""",\'=SUM(A1),3');
    assert.equal(toCsv([]), "");
    const out = reportCsvRows([{ employeeId: 1, code: "EMP-1", name: "A", department: null, ...summarizeReportRows([]), workedMinutes: 90 }]);
    assert.equal(out[0].worked_hours, "1.50");
  });
});

describe("ZKTeco ADMS handshake and ATTLOG", () => {
  it("answers the handshake in the plain-text option format", () => {
    const body = admsHandshake("CQK8211260045", null);
    assert.ok(body.startsWith("GET OPTION FROM: CQK8211260045\n"));
    assert.ok(body.includes("ATTLOGStamp=None\n"));
    assert.ok(body.includes("Stamp=None\n"));
    assert.ok(body.includes("Realtime=1\n"));
    assert.ok(body.endsWith("\n"));
    assert.ok(admsHandshake("X1X", "9999").includes("ATTLOGStamp=9999\n"));
    assert.ok(admsHandshake("X1X", "bad stamp!").includes("ATTLOGStamp=None\n"));
  });
  it("acknowledges tables", () => {
    assert.equal(admsAck(3), "OK:3");
    assert.equal(admsAck(null), "OK");
  });
  it("validates serial numbers", () => {
    assert.equal(validSerial("CQK8211260045"), true);
    assert.equal(validSerial("ab"), false);
    assert.equal(validSerial("bad serial"), false);
    assert.equal(validSerial(null), false);
  });
  it("parses tab-separated ATTLOG lines", () => {
    const body = "1001\t2026-12-01 09:02:11\t0\t1\t0\t0\t0\r\n1002\t2026-12-01 18:31:00\t1\t15\r\n\r\n";
    const { punches, invalid } = parseAttlog(body);
    assert.equal(invalid, 0);
    assert.deepEqual(punches, [
      { pin: "1001", time: "2026-12-01 09:02:11", state: 0, verify: 1 },
      { pin: "1002", time: "2026-12-01 18:31:00", state: 1, verify: 15 },
    ]);
  });
  it("tolerates space separated lines, missing seconds and counts junk", () => {
    const { punches, invalid } = parseAttlog("7 2026-12-01 09:05 0 1\nnot a punch\n8\t2026-13-45 99:99:99\t0");
    assert.equal(punches.length, 1);
    assert.deepEqual(punches[0], { pin: "7", time: "2026-12-01 09:05:00", state: 0, verify: 1 });
    assert.equal(invalid, 2);
  });
});

describe("punch time handling", () => {
  it("keeps workspace wall-clock times", () => {
    assert.equal(normalizePunchTime("2026-12-01 09:02", "Asia/Kolkata"), "2026-12-01 09:02:00");
    assert.equal(normalizePunchTime("2026-12-01T09:02:11", "Asia/Kolkata"), "2026-12-01 09:02:11");
  });
  it("converts offset timestamps into the workspace timezone", () => {
    assert.equal(normalizePunchTime("2026-12-01T09:02:11+05:30", "Asia/Dubai"), "2026-12-01 07:32:11");
    assert.equal(normalizePunchTime("2026-12-01T04:00:00Z", "Asia/Kolkata"), "2026-12-01 09:30:00");
  });
  it("reads day-first dates", () => {
    assert.equal(normalizePunchTime("01/12/2026 9:05", "Asia/Kolkata"), "2026-12-01 09:05:00");
    assert.equal(normalizePunchTime("31/02/2026 09:00", "Asia/Kolkata"), null);
  });
  it("rejects garbage", () => {
    assert.equal(normalizePunchTime("", "UTC"), null);
    assert.equal(normalizePunchTime("yesterday", "UTC"), null);
  });
});

describe("punch sources", () => {
  it("reads CSV punch logs", () => {
    const { rows } = parseCsv("PIN,Timestamp,Status\n1001,2026-12-01 09:02:11,0\n1002,01/12/2026 18:00,1\n,2026-12-01 10:00,0\n1003,nonsense,0\n");
    const { punches, invalid } = punchesFromCsvRows(rows, "Asia/Kolkata");
    assert.equal(punches.length, 2);
    assert.equal(punches[1].time, "2026-12-01 18:00:00");
    assert.equal(invalid, 2);
  });
  it("reads date + time columns", () => {
    const { rows } = parseCsv("user_id,date,time\n55,2026-12-02,08:59:00\n");
    assert.deepEqual(punchesFromCsvRows(rows, "UTC").punches, [{ pin: "55", time: "2026-12-02 08:59:00", state: null, verify: null }]);
  });
  it("reads the JSON push body in its accepted shapes", () => {
    const a = punchesFromJson({ punches: [{ pin: "1001", timestamp: "2026-12-01T09:02:11+05:30", status: 0 }, { pin: 1002, time: "2026-12-01 09:10:00" }, { nope: true }] }, "Asia/Kolkata");
    assert.equal(a.punches.length, 2);
    assert.equal(a.punches[0].time, "2026-12-01 09:02:11");
    assert.equal(a.punches[1].pin, "1002");
    assert.equal(a.invalid, 1);
    assert.equal(punchesFromJson([{ userId: "5", timestamp: "2026-12-01 09:00:00" }], "UTC").punches.length, 1);
    assert.equal(punchesFromJson({ hello: 1 }, "UTC").punches.length, 0);
  });
  it("generates unguessable secrets that hash deterministically", () => {
    const s = generateDeviceSecret();
    assert.match(s, /^hrmdev_[0-9a-f]{48}$/);
    assert.notEqual(s, generateDeviceSecret());
    assert.equal(hashSecret(s), hashSecret(s));
    assert.notEqual(hashSecret(s), s);
  });
});

describe("folding punches into days", () => {
  const dayShift = () => ({ startTime: "09:00", endTime: "18:00", overnight: false });
  const nightFor = (d: string) => (d === "2026-12-01" || d === "2026-12-02" ? { startTime: "22:00", endTime: "06:00", overnight: true } : null);

  it("uses first punch as check-in and last as check-out", () => {
    const days = foldPunches(["2026-12-01 13:00:05", "2026-12-01 09:02:11", "2026-12-01 18:31:00", "2026-12-02 09:00:00"], dayShift);
    assert.deepEqual(days, [
      { date: "2026-12-01", checkIn: "09:02", checkOut: "18:31", punches: 3 },
      { date: "2026-12-02", checkIn: "09:00", checkOut: null, punches: 1 },
    ]);
  });
  it("treats a double tap as a single punch", () => {
    const days = foldPunches(["2026-12-01 09:00:00", "2026-12-01 09:01:00"], dayShift);
    assert.equal(days[0].checkOut, null);
  });
  it("de-duplicates identical timestamps", () => {
    const days = foldPunches(["2026-12-01 09:00:00", "2026-12-01 09:00:00"], dayShift);
    assert.equal(days[0].punches, 1);
  });
  it("assigns early-morning punches to the previous overnight shift", () => {
    const days = foldPunches(["2026-12-01 21:58:00", "2026-12-02 06:04:00", "2026-12-02 21:55:00", "2026-12-03 06:01:00"], nightFor);
    assert.deepEqual(days, [
      { date: "2026-12-01", checkIn: "21:58", checkOut: "06:04", punches: 2 },
      { date: "2026-12-02", checkIn: "21:55", checkOut: "06:01", punches: 2 },
    ]);
  });
  it("doesn't glue a later evening check-in onto the overnight window", () => {
    const days = foldPunches(["2026-12-02 06:00:00", "2026-12-02 22:00:00"], nightFor);
    assert.equal(days.length, 2);
    assert.equal(days[0].date, "2026-12-01");
    assert.equal(days[1].date, "2026-12-02");
  });
  it("folded times feed the shift metrics (overnight, late)", () => {
    const [day] = foldPunches(["2026-12-01 22:20:00", "2026-12-02 06:30:00"], nightFor);
    const m = computeShiftMetrics(NIGHT, day.checkIn, day.checkOut);
    assert.equal(m.late, 20);
    assert.equal(m.overtime, 30);
  });
});

describe("surveys", () => {
  it("parses the question editor", () => {
    const { questions, errors } = parseQuestionLines("rating: I like my job\nenps: Would you recommend us?\nchoice: Work mode | Office | Hybrid | Remote\ntext: Anything else?\nPlain question");
    assert.deepEqual(errors, []);
    assert.deepEqual(questions.map((q) => q.type), ["rating", "enps", "choice", "text", "rating"]);
    assert.deepEqual(questions[2].options, ["Office", "Hybrid", "Remote"]);
    assert.equal(questions[3].required, false);
  });
  it("reports malformed questions", () => {
    assert.equal(parseQuestionLines("choice: Only one | A").errors.length, 1);
    assert.equal(parseQuestionLines("rating:").errors.length, 1);
  });
  it("fills in templates by kind", () => {
    assert.equal(buildQuestions("pulse", []).length, 5);
    assert.equal(buildQuestions("enps", [])[0].type, "enps");
    const withEnps = buildQuestions("enps", [{ type: "text", text: "Why?", options: [], required: false }]);
    assert.equal(withEnps[0].type, "enps");
    assert.equal(withEnps.length, 2);
    assert.equal(buildQuestions("custom", []).length, 0);
  });
  it("derives the survey phase from status and dates", () => {
    const s = { opensOn: "2026-12-01", closesOn: "2026-12-10" };
    assert.equal(surveyPhase({ status: "draft", ...s }, "2026-12-05"), "draft");
    assert.equal(surveyPhase({ status: "open", ...s }, "2026-11-30"), "scheduled");
    assert.equal(surveyPhase({ status: "open", ...s }, "2026-12-10"), "open");
    assert.equal(surveyPhase({ status: "open", ...s }, "2026-12-11"), "closed");
    assert.equal(surveyPhase({ status: "closed", ...s }, "2026-12-05"), "closed");
  });
  it("matches the audience", () => {
    assert.equal(inAudience({ audience: "all", departmentIds: "[]" }, null), true);
    assert.equal(inAudience({ audience: "departments", departmentIds: "[2,3]" }, 3), true);
    assert.equal(inAudience({ audience: "departments", departmentIds: "[2,3]" }, 4), false);
    assert.equal(inAudience({ audience: "departments", departmentIds: "[2,3]" }, null), false);
  });
  it("computes eNPS from promoters and detractors", () => {
    // 4 promoters (9,10,10,9), 2 passives (7,8), 4 detractors (0,3,6,5) of 10 → 0
    assert.deepEqual(enpsStats([9, 10, 10, 9, 7, 8, 0, 3, 6, 5]), { total: 10, promoters: 4, passives: 2, detractors: 4, score: 0 });
    assert.equal(enpsStats([10, 10, 9, 8]).score, 75);
    assert.equal(enpsStats([0, 1, 2]).score, -100);
    assert.equal(enpsStats([]).score, null);
  });
  it("computes rating and choice aggregates", () => {
    assert.deepEqual(ratingStats([5, 4, 4, 3, 1, 9]), { n: 5, avg: 3.4, dist: [1, 0, 1, 2, 1] });
    assert.equal(ratingStats([]).avg, null);
    assert.deepEqual(choiceStats(["A", "B", "A", "Z"], ["A", "B", "C"]), [{ option: "A", n: 2 }, { option: "B", n: 1 }, { option: "C", n: 0 }]);
    assert.equal(responseRate(3, 12), 25);
    assert.equal(responseRate(0, 0), null);
  });
  it("validates answers", () => {
    const qs = [
      { id: 1, type: "rating" as const, text: "r", options: [], required: true },
      { id: 2, type: "enps" as const, text: "e", options: [], required: true },
      { id: 3, type: "choice" as const, text: "c", options: ["A", "B"], required: true },
      { id: 4, type: "text" as const, text: "t", options: [], required: false },
    ];
    const ok = validateAnswers(qs, { 1: "4", 2: "10", 3: "B", 4: " great " });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.deepEqual(ok.answers[3], { questionId: 4, valueNum: null, valueText: "great" });
    const bad = validateAnswers(qs, { 1: "6", 2: "", 3: "Z" });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.deepEqual(Object.keys(bad.errors).sort(), ["1", "2", "3"]);
    assert.equal(validateAnswers(qs, { 1: "0", 2: "11", 3: "A" }).ok, false);
    assert.equal(validateAnswers(qs, { 1: "3", 2: "0", 3: "A" }).ok, true);
  });
  it("withholds groups under the anonymity threshold", () => {
    const groups = [
      { key: "1", label: "Eng", values: [5, 4, 4, 3] },
      { key: "2", label: "Sales", values: [3, 4] },
      { key: "3", label: "Ops", values: [2] },
      { key: "4", label: "HR", values: [5, 5, 5] },
    ];
    const out = publishableGroups(groups);
    assert.deepEqual(out.map((g) => g.label), ["Eng", "HR", "Other (small teams)"]);
    assert.equal(out[2].values.length, 3);
    // Small groups that still total under 3 are dropped altogether.
    const few = publishableGroups([{ key: "1", label: "Eng", values: [1, 2, 3] }, { key: "2", label: "Ops", values: [5] }, { key: "3", label: "HR", values: [4] }]);
    assert.deepEqual(few.map((g) => g.label), ["Eng"]);
  });
});

describe("OKRs", () => {
  it("computes key result progress for increasing and decreasing targets", () => {
    assert.equal(krProgress(0, 100, 40), 40);
    assert.equal(krProgress(30, 45, 37.5), 50);
    assert.equal(krProgress(8, 4, 6), 50); // churn 8% → 4%
    assert.equal(krProgress(0, 100, 150), 100);
    assert.equal(krProgress(10, 20, 5), 0);
    assert.equal(krProgress(5, 5, 5), 100);
    assert.equal(krProgress(0, 10, Number.NaN), 0);
  });
  it("rolls progress up from key results, else from aligned children", () => {
    assert.equal(objectiveProgress([100, 50, 0]), 50);
    assert.equal(objectiveProgress([], [80, 40]), 60);
    assert.equal(objectiveProgress([], []), 0);
    assert.equal(objectiveProgress([30], [90]), 30);
  });
  it("takes the worst key result status", () => {
    assert.equal(objectiveStatus([]), null);
    assert.equal(objectiveStatus(["on_track", "at_risk"]), "at_risk");
    assert.equal(objectiveStatus(["on_track", "at_risk", "off_track"]), "off_track");
    assert.equal(objectiveStatus(["on_track"]), "on_track");
  });
  it("suggests status against elapsed time", () => {
    assert.equal(suggestKrStatus(100, "2026-12-31", "2026-10-01", "2026-12-15"), "on_track");
    assert.equal(suggestKrStatus(10, "2026-12-31", "2026-10-01", "2027-01-02"), "off_track");
    assert.equal(suggestKrStatus(40, "2026-12-31", "2026-10-01", "2026-11-15"), "on_track"); // ~49% elapsed
    assert.equal(suggestKrStatus(20, "2026-12-31", "2026-10-01", "2026-11-15"), "at_risk");
    assert.equal(suggestKrStatus(5, "2026-12-31", "2026-10-01", "2026-11-15"), "off_track");
  });
  it("builds the alignment tree and survives cycles", () => {
    const tree = buildObjectiveTree([
      { id: 1, parentId: null },
      { id: 2, parentId: 1 },
      { id: 3, parentId: 2 },
      { id: 4, parentId: 99 },
      { id: 5, parentId: 6 },
      { id: 6, parentId: 5 },
    ]);
    assert.deepEqual(tree.map((n) => n.id).sort(), [1, 4, 5, 6]);
    assert.equal(tree.find((n) => n.id === 1)!.children[0].children[0].id, 3);
  });
  it("only allows alignment to a higher level without loops", () => {
    const objs = [
      { id: 1, parentId: null, level: "company" as const },
      { id: 2, parentId: 1, level: "department" as const },
      { id: 3, parentId: 2, level: "individual" as const },
    ];
    assert.equal(validParent(objs, null, "individual", 2), true);
    assert.equal(validParent(objs, null, "department", 1), true);
    assert.equal(validParent(objs, null, "department", 2), false); // same level
    assert.equal(validParent(objs, null, "company", 1), false);
    assert.equal(validParent(objs, null, "individual", 99), false);
  });
});
