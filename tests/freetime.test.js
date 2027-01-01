// node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../mego-freetime.js");

const WORK = { on: true, start: "08:00", end: "18:00" };
// 김명규 님 평일 예시 (구현 계획 1단계 테스트 값)
const PROFILE = {
  wake: "06:30", sleep: "24:00", weekend: "same",
  zones: [
    { id: "z_commute_am", label: "출근", start: "07:00", end: "08:00", days: "weekdays", allows: "phone" },
    { id: "z_lunch", label: "점심", start: "12:00", end: "13:00", days: "weekdays", allows: "light" },
    { id: "z_commute_pm", label: "퇴근", start: "18:00", end: "19:00", days: "weekdays", allows: "phone" },
    { id: "z_kids", label: "육아", start: "19:00", end: "22:00", days: "all", allows: "none" }
  ],
  setupDoneAt: "2026-12-29T00:00:00.000Z", skipped: false
};
const PREFS = { minGapMin: 15, bufferMin: 5 };
const MON = "2026-12-28"; // 월요일
const SAT = "2027-01-02";
const fmt = C._util.fmt;
const show = slots => slots.map(s => `${fmt(s.start)}-${fmt(s.end)} ${s.allows} ${s.min}`);

test("평일 빈 틈: 설계 예시 그대로", () => {
  const zones = C.zonesForDate(PROFILE, WORK, MON, true);
  const slots = C.findFreeSlots([], zones, PREFS, null);
  assert.deepEqual(show(slots), [
    "06:30-07:00 free 30",
    "07:00-07:55 phone 55",
    "12:05-12:55 light 50",
    "18:05-19:00 phone 55",
    "22:00-24:00 free 120"
  ]);
  assert.equal(C.freeMinutesTotal(slots), 310);
});

test("휴무일(근무일 아님)에는 업무 시간과 평일 시간대가 빠짐", () => {
  const zones = C.zonesForDate(PROFILE, WORK, MON, false);
  const slots = C.findFreeSlots([], zones, PREFS, null);
  assert.deepEqual(show(slots), ["06:30-19:00 free 750", "22:00-24:00 free 120"]);
});

test("주말 '하루 종일 자유'면 시간대가 하나도 적용되지 않음", () => {
  const p = { ...PROFILE, weekend: "free" };
  const slots = C.findFreeSlots([], C.zonesForDate(p, WORK, SAT, false), PREFS, null);
  assert.deepEqual(show(slots), ["06:30-24:00 free 1050"]);
});

test("주말 '하루 종일 바쁨'이면 주말 빈 틈이 0개, 평일은 영향 없음", () => {
  const p = { ...PROFILE, weekend: "busy" };
  const satSlots = C.findFreeSlots([], C.zonesForDate(p, WORK, SAT, false), PREFS, null);
  assert.deepEqual(satSlots, []);
  const monSlots = C.findFreeSlots([], C.zonesForDate(p, WORK, MON, true), PREFS, null);
  assert.equal(C.freeMinutesTotal(monSlots), 310);
});

test("주말 '시간 따로 지정'이면 주말 전용 차단 시간대(육아 등)만 주말에 적용되고 평일은 영향 없음", () => {
  const p = {
    ...PROFILE,
    weekend: "custom",
    zones: [
      ...PROFILE.zones,
      { id: "z_wknd_block_1", label: "육아·가족", start: "08:00", end: "22:00", days: "weekends", allows: "none" }
    ]
  };
  const satSlots = C.findFreeSlots([], C.zonesForDate(p, WORK, SAT, false), PREFS, null);
  assert.deepEqual(show(satSlots), ["06:30-08:00 free 90", "22:00-24:00 free 120"]);
  const monSlots = C.findFreeSlots([], C.zonesForDate(p, WORK, MON, true), PREFS, null);
  assert.equal(C.freeMinutesTotal(monSlots), 310);
});

test("블록 앞뒤 5분 여유, 15분 미만 틈은 버림", () => {
  const zones = C.zonesForDate(PROFILE, WORK, SAT, false);
  const items = [
    { start: "13:00", end: "14:00" },
    { start: "14:20", end: "15:00" }, // 14:05-14:15 = 10분 -> 버림
    { start: "16:00", end: "17:00", deletedAt: "x" } // 지운 블록은 무시
  ];
  const slots = C.findFreeSlots(items, zones, PREFS, null);
  assert.ok(!slots.some(s => s.start === 14 * 60 + 5));
  assert.ok(slots.some(s => s.start === 15 * 60 + 5 && s.end === 19 * 60));
});

test("오늘은 지금 이후만", () => {
  const zones = C.zonesForDate(PROFILE, WORK, MON, true);
  const slots = C.findFreeSlots([], zones, PREFS, 12 * 60 + 20);
  assert.deepEqual(show(slots)[0], "12:20-12:55 light 35");
});

test("취침이 자정을 넘으면 24:00에서 자름", () => {
  const p = { ...PROFILE, zones: [], sleep: "01:00" };
  const slots = C.findFreeSlots([], C.zonesForDate(p, WORK, SAT, false), PREFS, null);
  assert.equal(slots[slots.length - 1].end, 1440);
});

test("dayProfile 없으면 기본 07:00-23:00", () => {
  const slots = C.findFreeSlots([], C.zonesForDate(null, WORK, SAT, false), PREFS, null);
  assert.deepEqual(show(slots), ["07:00-23:00 free 960"]);
});

test("parseTodoQuick: 보고서 정리 30분 금요일까지", () => {
  const r = C.parseTodoQuick("보고서 정리 30분 금요일까지", MON);
  assert.equal(r.title, "보고서 정리");
  assert.equal(r.estimateMin, 30);
  assert.equal(r.due, "2027-01-01");
  assert.equal(r.important, false);
});

test("parseTodoQuick: 장보기 -> 시간·마감 없음", () => {
  assert.deepEqual(C.parseTodoQuick("장보기", MON), { title: "장보기", estimateMin: null, due: null, important: false });
});

test("parseTodoQuick: 1시간 30분, 내일, 중요(!)", () => {
  const r = C.parseTodoQuick("세금 서류 정리 1시간 30분 내일 !", MON);
  assert.equal(r.title, "세금 서류 정리");
  assert.equal(r.estimateMin, 90);
  assert.equal(r.due, "2026-12-29");
  assert.equal(r.important, true);
});

test("parseTodoQuick: 다음 주 월요일", () => {
  assert.equal(C.parseTodoQuick("치과 예약 다음 주 월요일", MON).due, "2027-01-04");
});

function baseState() {
  return {
    todos: [], habits: [], suggestLog: [],
    recordsByDate: {}
  };
}
const FREE60 = { start: 22 * 60, end: 23 * 60, min: 60, allows: "free" };
const PHONE55 = { start: 7 * 60, end: 7 * 60 + 55, min: 55, allows: "phone" };

test("마감 지난 할 일이 오늘 안 한 습관보다 먼저", () => {
  const st = baseState();
  st.todos.push({ id: "t1", title: "보고서", estimateMin: 30, due: "2026-12-27" });
  st.habits.push({ id: "h1", title: "스트레칭", logs: {}, logUpdatedAt: {} });
  const cands = C.collectCandidates(st, MON);
  const top = C.suggestForSlot(FREE60, cands, { todayKey: MON, otherCounts: {} });
  assert.equal(top[0].cand.key, "todo:t1");
  assert.equal(top[0].reason.code, "overdue");
});

test("폰 시간대에는 needs가 phone인 것만", () => {
  const st = baseState();
  st.habits.push({ id: "h1", title: "운동 40분", durationMin: 40, logs: {} });
  st.habits.push({ id: "h2", title: "전자책", durationMin: 20, needs: "phone", logs: {} });
  st.todos.push({ id: "t1", title: "종이책", estimateMin: 10, needs: "light" });
  const top = C.suggestForSlot(PHONE55, C.collectCandidates(st, MON), { todayKey: MON });
  assert.deepEqual(top.map(t => t.cand.key), ["habit:h2"]);
});

test("업무 할 일은 어디서도 추천하지 않음", () => {
  const st = baseState();
  st.todos.push({ id: "t1", title: "메일", estimateMin: 10, scope: "work" });
  assert.equal(C.suggestForSlot(FREE60, C.collectCandidates(st, MON), { todayKey: MON }).length, 0);
});

test("50분 틈에 60분 할 일은 안 나옴", () => {
  const st = baseState();
  st.todos.push({ id: "t1", title: "긴 일", estimateMin: 60 });
  const slot = { start: 600, end: 650, min: 50, allows: "free" };
  assert.equal(C.suggestForSlot(slot, C.collectCandidates(st, MON), { todayKey: MON }).length, 0);
});

test("최근 7일 '다른 것' 두 번이면 20점 깎임", () => {
  const st = baseState();
  st.habits.push({ id: "h1", title: "명상", durationMin: 15, logs: {} });
  const c = C.collectCandidates(st, MON)[0];
  st.suggestLog = [
    { id: "a", date: "2026-12-27", kind: "habit", refId: "h1", action: "other" },
    { id: "b", date: "2026-12-26", kind: "habit", refId: "h1", action: "other" },
    { id: "c", date: "2026-12-10", kind: "habit", refId: "h1", action: "other" } // 7일 밖
  ];
  const base = C.scoreCandidate(c, FREE60, { todayKey: MON, otherCounts: {} }).score;
  const cut = C.scoreCandidate(c, FREE60, { todayKey: MON, otherCounts: C.otherCounts(st.suggestLog, MON) }).score;
  assert.equal(base - cut, 20);
});

test("1~3등이 모두 같은 종류가 아님", () => {
  const st = baseState();
  ["a", "b", "c", "d"].forEach((id, i) => st.todos.push({ id, title: "할 일 " + id, estimateMin: 20, due: "2026-12-27", important: i === 0 }));
  st.habits.push({ id: "h1", title: "물 마시기", durationMin: 5, logs: {} });
  const top = C.suggestForSlot(FREE60, C.collectCandidates(st, MON), { todayKey: MON });
  assert.equal(top.length, 3);
  assert.ok(top.some(t => t.cand.kind === "habit"));
});

test("반복 일정·추천 블록은 못 끝낸 일정 후보가 아님, 직접 만든 블록은 후보", () => {
  const st = baseState();
  st.recordsByDate["2026-12-27"] = [
    { id: "rt_r1_2026-12-27", routineId: "r1", title: "아침 운동", start: "06:00", end: "06:30", done: false },
    { id: "t_s", title: "추천 블록", start: "22:00", end: "22:30", done: false, fromSuggestion: { kind: "habit", refId: "h1" } },
    { id: "t_x", title: "택배 반품", start: "20:00", end: "20:20", done: false },
    { id: "t_y", title: "끝낸 일", start: "20:00", end: "20:20", done: true }
  ];
  const keys = C.collectCandidates(st, MON).map(c => c.key);
  assert.deepEqual(keys, ["block:t_x"]);
});

test("오늘은 안 함: 할 일 skipToday와 습관 suggestLog", () => {
  const st = baseState();
  st.todos.push({ id: "t1", title: "a", skipToday: MON });
  st.todos.push({ id: "t2", title: "b", skipToday: "2026-12-27" });
  st.habits.push({ id: "h1", title: "c", logs: {} });
  st.suggestLog.push({ id: "x", date: MON, kind: "habit", refId: "h1", action: "notToday" });
  assert.deepEqual(C.collectCandidates(st, MON).map(c => c.key), ["todo:t2"]);
});

test("오늘 체크한 습관은 후보가 아님 (true·'done' 모두)", () => {
  const st = baseState();
  st.habits.push({ id: "h1", title: "a", logs: { [MON]: true } });
  st.habits.push({ id: "h2", title: "b", logs: { [MON]: "done" } });
  st.habits.push({ id: "h3", title: "c", logs: { [MON]: "skip" } }); // 건너뜀은 아직 후보 (반복 주기 때 다시 정함)
  assert.deepEqual(C.collectCandidates(st, MON).map(c => c.key), ["habit:h3"]);
});

test("usualMinute: 최근 14일 체크 시각 중앙값, 몰아서 체크한 날은 뺌", () => {
  const at = (k, hh, mm) => { const d = new Date(k + "T00:00:00"); d.setHours(hh, mm); return d.toISOString(); };
  const h = { logs: {}, logUpdatedAt: {} };
  [["2026-12-27", 22, 0], ["2026-12-26", 22, 30], ["2026-12-25", 21, 40]].forEach(([k, hh, mm]) => {
    h.logs[k] = true; h.logUpdatedAt[k] = at(k, hh, mm);
  });
  h.logs["2026-12-24"] = true; h.logUpdatedAt["2026-12-24"] = at("2026-12-27", 9, 0); // 다른 날 체크
  assert.equal(C.usualMinute(h, MON), 22 * 60);
});

test("평소 시간대 ±90분이면 '보통 이 시간' 이유", () => {
  const c = { key: "habit:h", kind: "habit", min: 15, usualMin: 22 * 60 + 30 };
  const r = C.scoreCandidate(c, FREE60, { todayKey: MON });
  assert.equal(r.score, 20 + 15);
});

test("습관 걸리는 시간: durationMin, 없으면 이름의 '40분', 그것도 없으면 15분", () => {
  const st = baseState();
  st.habits.push({ id: "a", title: "운동 40분", logs: {} });
  st.habits.push({ id: "b", title: "독서 30분", durationMin: 20, logs: {} });
  st.habits.push({ id: "c", title: "명상", logs: {} });
  assert.deepEqual(C.collectCandidates(st, MON).map(c => c.min), [40, 20, 15]);
});
