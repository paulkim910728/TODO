// node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../mego-core.js");

const T1 = "2026-12-28T09:00:00.000Z";
const T2 = "2026-12-28T10:00:00.000Z";
const T3 = "2026-12-28T11:00:00.000Z";

function base(extra = {}) {
  return { dark: false, lang: "ko", work: { on: true, start: "08:00", end: "17:00" }, offDays: {}, offDaysUpdatedAt: {},
    routines: [], habits: [], recordsByDate: {}, diariesByDate: {}, todos: [], suggestLog: [], ...extra };
}

test("습관 기록 값 'skip'은 병합 뒤에도 'skip' 그대로", () => {
  const l = [{ id: "h1", title: "독서", updatedAt: T1, logs: { "2026-12-28": "skip" }, logUpdatedAt: { "2026-12-28": T2 } }];
  const c = [{ id: "h1", title: "독서", updatedAt: T1, logs: { "2026-12-28": false }, logUpdatedAt: { "2026-12-28": T1 } }];
  const m = C.mergeHabits(l, c);
  assert.equal(m[0].logs["2026-12-28"], "skip");
});

test("클라우드 쪽 기록이 더 나중이면 클라우드 값 (숫자도 그대로)", () => {
  const l = [{ id: "h1", updatedAt: T1, logs: { d: true }, logUpdatedAt: { d: T1 } }];
  const c = [{ id: "h1", updatedAt: T1, logs: { d: 3 }, logUpdatedAt: { d: T2 } }];
  assert.equal(C.mergeHabits(l, c)[0].logs.d, 3);
});

test("기록 체크는 다른 기기에서 한 습관 삭제를 되돌리지 않음", () => {
  // A기기: 예전 이름, 오늘 체크(logUpdatedAt만 새로움). B기기(클라우드): 나중에 삭제
  const a = [{ id: "h1", title: "운동", updatedAt: T1, logs: { d: true }, logUpdatedAt: { d: T3 } }];
  const b = [{ id: "h1", title: "운동", updatedAt: T2, deletedAt: T2, logs: {}, logUpdatedAt: {} }];
  const m = C.mergeHabits(a, b);
  assert.equal(m[0].deletedAt, T2);
  assert.equal(m[0].logs.d, true);
});

test("한쪽에만 있는 할 일(todos)이 병합 뒤 남음", () => {
  const m = C.mergeAppStates(base({ todos: [{ id: "td1", title: "보고서", updatedAt: T1 }] }), base());
  assert.equal(m.todos.length, 1);
});

test("양쪽에서 고치면 updatedAt이 나중인 쪽이 이김", () => {
  const m = C.mergeById([{ id: "td1", title: "A", updatedAt: T1 }], [{ id: "td1", title: "B", updatedAt: T2 }]);
  assert.equal(m[0].title, "B");
});

test("삭제 표시가 되살아나지 않음", () => {
  const m = C.mergeById([{ id: "td1", title: "A", updatedAt: T1 }], [{ id: "td1", title: "A", updatedAt: T2, deletedAt: T2 }]);
  assert.equal(m[0].deletedAt, T2);
});

test("업무 시간은 workUpdatedAt이 나중인 쪽", () => {
  const l = base({ work: { on: true, start: "08:00", end: "17:00" }, workUpdatedAt: T1 });
  const c = base({ work: { on: true, start: "08:00", end: "18:00" }, workUpdatedAt: T2 });
  assert.equal(C.mergeAppStates(l, c).work.end, "18:00");
});

test("workUpdatedAt이 양쪽 다 없으면 예전처럼 이 기기 값", () => {
  const l = base({ work: { on: true, start: "09:00", end: "17:00" } });
  const c = base({ work: { on: true, start: "08:00", end: "18:00" } });
  assert.equal(C.mergeAppStates(l, c).work.start, "09:00");
});

test("규칙 없는 새 키도 이 기기에만 있으면 사라지지 않음", () => {
  const m = C.mergeAppStates(base({ futureKey: { a: 1 } }), base());
  assert.deepEqual(m.futureKey, { a: 1 });
});

test("dayProfile은 통째로 최신 우선", () => {
  const l = base({ dayProfile: { wake: "06:30" }, dayProfileUpdatedAt: T2 });
  const c = base({ dayProfile: { wake: "07:00" }, dayProfileUpdatedAt: T1 });
  assert.equal(C.mergeAppStates(l, c).dayProfile.wake, "06:30");
});

test("suggestLog는 id로 합치고 같은 id는 하나", () => {
  const now = Date.parse(T3);
  const m = C.mergeLog([{ id: "s1", at: T1 }, { id: "s2", at: T2 }], [{ id: "s1", at: T1 }], 30, now);
  assert.equal(m.length, 2);
});

test("시각 형식이 섞여도(Z vs +00:00) 숫자로 비교", () => {
  const m = C.mergeById([{ id: "x", v: "local", updatedAt: "2026-12-28T10:00:00.5Z" }],
                        [{ id: "x", v: "cloud", updatedAt: "2026-12-28T10:00:00.123+00:00" }]);
  assert.equal(m[0].v, "local");
});

test("휴무일 값도 시각 최신 우선, 끈 것이 이기면 false", () => {
  const l = base({ offDays: { d: true }, offDaysUpdatedAt: { d: T1 } });
  const c = base({ offDays: { d: false }, offDaysUpdatedAt: { d: T2 } });
  assert.equal(C.mergeAppStates(l, c).offDays.d, false);
});

test("정리: 삭제 30일, 할 일 완료 90일, suggestLog 30일", () => {
  const now = Date.parse("2027-04-01T00:00:00Z");
  const st = C.pruneState({
    todos: [{ id: "a", deletedAt: "2027-01-01T00:00:00Z" }, { id: "b", doneAt: "2026-12-01T00:00:00Z" }, { id: "c" }],
    suggestLog: [{ id: "s", at: "2027-01-01T00:00:00Z" }, { id: "t", at: "2027-03-25T00:00:00Z" }]
  }, now, 30);
  assert.deepEqual(st.todos.map(t => t.id), ["c"]);
  assert.deepEqual(st.suggestLog.map(e => e.id), ["t"]);
});
