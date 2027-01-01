/*
 * MeGo 빈 시간 추천 계산 (화면과 상관없는 순수 함수만)
 * - 브라우저: window.MegoFreetime (index.html 이 씀), window.MegoCore 에도 합쳐 둠
 * - Node:    module.exports (tests/freetime.test.js 에서 node --test 로 확인)
 * 구현 계획 1~4단계: zonesForDate, findFreeSlots, freeMinutesTotal, parseTodoQuick,
 *                   collectCandidates, scoreCandidate, usualMinute, suggestForSlot
 */
(function (root) {
  "use strict";

  const DAY_MIN = 1440;
  const DN = "일월화수목금토";

  // ---------- 작은 도우미 ----------
  function toMin(t) {
    if (typeof t !== "string" || !t.includes(":")) return null;
    const [h, m] = t.split(":").map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m; // "24:00" -> 1440
  }
  function fmt(m) {
    const h = Math.floor(m / 60), mi = m % 60;
    return String(h).padStart(2, "0") + ":" + String(mi).padStart(2, "0");
  }
  function dateKeyOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function parseKey(k) {
    const [y, m, d] = String(k).split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  function addDaysKey(k, n) {
    const d = parseKey(k);
    d.setDate(d.getDate() + n);
    return dateKeyOf(d);
  }
  function dayDiff(fromKey, toKey) {
    return Math.round((parseKey(toKey) - parseKey(fromKey)) / 86400000);
  }
  function dowOf(k) { return parseKey(k).getDay(); }

  // ---------- 기본값 ----------
  const DEFAULT_PREFS = { minGapMin: 15, bufferMin: 5, toastOn: true, toastPerDay: 3 };

  function defaultDayProfile(work) {
    return {
      wake: "07:00",
      sleep: "23:00",
      weekend: "same",
      zones: [],
      setupDoneAt: null,
      skipped: true
    };
  }

  // 시간대의 allows -> 추천해도 되는 needs.
  // any(필요한 것을 안 고름)는 자유·가벼운 것 시간대에만. 업무 할 일은 어디서도 추천하지 않음.
  const ALLOWS_NEEDS = {
    free: ["phone", "light", "home", "any"],
    light: ["phone", "light", "any"],
    phone: ["phone"],
    work: [],
    none: []
  };
  function needsFit(needs, allows) {
    const list = ALLOWS_NEEDS[allows] || [];
    return list.includes(needs || "any");
  }

  // ---------- 1단계: 시간대와 빈 틈 ----------
  /**
   * 그날 깨어 있는 시간을 조각으로 나눠 allows 를 붙인다.
   * 우선순위: 직접 정한 시간대 > 업무 시간(근무일만) > 자유.
   * @returns [{start, end, allows, label}]  (분 단위, start < end, 겹치지 않음, 시간순)
   */
  function zonesForDate(dayProfile, work, dateKey, isWorkDay) {
    const p = dayProfile || defaultDayProfile(work);
    let wake = toMin(p.wake);
    let sleep = toMin(p.sleep);
    if (wake === null) wake = 7 * 60;
    if (sleep === null) sleep = 23 * 60;
    // 취침이 자정을 넘으면 이번 계획에서는 24:00 에서 자름 (하루가 바뀌는 시각 결정 뒤 늘림)
    if (sleep <= wake || sleep > DAY_MIN) sleep = DAY_MIN;

    const cells = new Array(DAY_MIN).fill(null);
    for (let m = wake; m < sleep; m++) cells[m] = { allows: "free", label: "" };

    const dow = dowOf(dateKey);
    const weekend = dow === 0 || dow === 6;
    const weekendFree = weekend && p.weekend === "free";
    const weekendBusy = weekend && p.weekend === "busy";

    if (weekendBusy) {
      for (let m = wake; m < sleep; m++) cells[m] = { allows: "none", label: "weekend_busy" };
    } else {
      if (isWorkDay && work && work.on !== false) {
        const ws = toMin(work.start), we = toMin(work.end);
        if (ws !== null && we !== null && we > ws) {
          for (let m = Math.max(ws, wake); m < Math.min(we, sleep); m++) cells[m] = { allows: "work", label: "work" };
        }
      }

      if (!weekendFree) {
        (p.zones || []).forEach(z => {
          const applies = z.days === "all"
            ? true
            : z.days === "weekdays"
              ? Boolean(isWorkDay)
              : z.days === "weekends"
                ? (weekend && p.weekend === "custom")
                : true;
          if (!applies) return;
          const zs = toMin(z.start), ze = toMin(z.end);
          if (zs === null || ze === null || ze <= zs) return;
          for (let m = Math.max(zs, wake); m < Math.min(ze, sleep); m++) {
            cells[m] = { allows: z.allows || "free", label: z.label || "" };
          }
        });
      }
    }

    const out = [];
    for (let m = 0; m < DAY_MIN; m++) {
      const c = cells[m];
      if (!c) continue;
      const last = out[out.length - 1];
      if (last && last.end === m && last.allows === c.allows && last.label === c.label) last.end = m + 1;
      else out.push({ start: m, end: m + 1, allows: c.allows, label: c.label });
    }
    return out;
  }

  /**
   * 빈 틈 찾기. 타임블록과 업무 시간 앞뒤로 bufferMin 을 비우고, 시간대 경계에서 자르며,
   * work·none 조각과 minGapMin 미만 틈은 버린다.
   * @param items  그날 타임블록 (deletedAt 없는 것, 완료한 블록도 바쁜 시간)
   * @param zones  zonesForDate 결과
   * @param prefs  { minGapMin, bufferMin }
   * @param nowMin 오늘이면 지금 분, 아니면 null
   * @returns [{start, end, min, allows, label}]
   */
  function findFreeSlots(items, zones, prefs, nowMin) {
    const pr = Object.assign({}, DEFAULT_PREFS, prefs || {});
    const buf = Math.max(0, Number(pr.bufferMin) || 0);
    const minGap = Math.max(1, Number(pr.minGapMin) || 15);

    const cells = new Array(DAY_MIN).fill(null);
    (zones || []).forEach(z => {
      for (let m = z.start; m < z.end; m++) cells[m] = z;
    });

    const busy = [];
    (items || []).forEach(it => {
      if (!it || it.deletedAt) return;
      const s = toMin(it.start);
      let e = toMin(it.end);
      if (s === null || e === null) return;
      if (e <= s) e = s + 30;
      busy.push([s, e]);
    });
    (zones || []).forEach(z => { if (z.allows === "work") busy.push([z.start, z.end]); });
    busy.forEach(([s, e]) => {
      for (let m = Math.max(0, s - buf); m < Math.min(DAY_MIN, e + buf); m++) cells[m] = null;
    });

    if (typeof nowMin === "number") {
      for (let m = 0; m < Math.min(DAY_MIN, nowMin); m++) cells[m] = null;
    }

    const slots = [];
    let cur = null;
    for (let m = 0; m <= DAY_MIN; m++) {
      const c = m < DAY_MIN ? cells[m] : null;
      const usable = c && c.allows !== "work" && c.allows !== "none";
      if (cur && (!usable || c.allows !== cur.allows || c.label !== cur.label)) {
        if (cur.end - cur.start >= minGap) slots.push(cur);
        cur = null;
      }
      if (usable) {
        if (!cur) cur = { start: m, end: m + 1, allows: c.allows, label: c.label };
        else cur.end = m + 1;
      }
    }
    return slots.map(s => ({ start: s.start, end: s.end, min: s.end - s.start, allows: s.allows, label: s.label }));
  }

  function freeMinutesTotal(slots) {
    return (slots || []).reduce((acc, s) => acc + (s.min || 0), 0);
  }

  // ---------- 2단계: 시간 미정 할 일 빠른 추가 ----------
  /**
   * "보고서 정리 30분 금요일까지 !" -> { title, estimateMin, due, important }
   * 예상 시간: "30분", "1시간", "1.5시간", "1시간 30분". 마감: 오늘·내일·모레·(이번 주|다음 주) X요일(까지).
   */
  function parseTodoQuick(raw, todayKey) {
    let s = " " + String(raw || "").trim() + " ";
    let m;
    const cut = re => { const r = s.match(re); if (r) s = s.replace(re, " "); return r; };

    let important = false;
    if (cut(/\s!+\s|!+\s*$|^\s*!+/)) important = true;
    if (cut(/\s중요\s/)) important = true;

    let estimateMin = null;
    if ((m = cut(/(\d+(?:\.\d+)?)\s*시간\s*(?:(\d+)\s*분)?/))) {
      estimateMin = Math.round(Number(m[1]) * 60) + (m[2] ? Number(m[2]) : 0);
    } else if ((m = cut(/(\d+)\s*분/))) {
      estimateMin = Number(m[1]);
    }

    let due = null;
    if (cut(/오늘\s*(?:까지)?/)) due = todayKey;
    else if (cut(/내일\s*(?:까지)?/)) due = addDaysKey(todayKey, 1);
    else if (cut(/모레\s*(?:까지)?/)) due = addDaysKey(todayKey, 2);
    else if ((m = cut(/(다음\s*주|이번\s*주)?\s*([일월화수목금토])요일\s*(?:까지)?/))) {
      const t = DN.indexOf(m[2]);
      const d0 = dowOf(todayKey);
      due = addDaysKey(todayKey, (t - d0 + 7) % 7 + (m[1] && /다음/.test(m[1]) ? 7 : 0));
    }

    const title = s.replace(/\s+/g, " ").trim();
    return { title: title || String(raw || "").trim(), estimateMin, due, important };
  }

  // ---------- 3단계: 후보와 점수 ----------
  function isHabitDoneOn(h, dateKey) {
    const v = h && h.logs ? h.logs[dateKey] : undefined;
    return v === true || v === "done";
  }

  /**
   * 최근 14일 동안 습관을 체크한 시각(logUpdatedAt)의 중앙값(분). 그날 체크한 기록만 셈.
   */
  function usualMinute(habit, todayKey) {
    if (!habit || !habit.logUpdatedAt) return null;
    const mins = [];
    for (let i = 1; i <= 14; i++) {
      const k = addDaysKey(todayKey, -i);
      if (!isHabitDoneOn(habit, k)) continue;
      const iso = habit.logUpdatedAt[k];
      if (!iso) continue;
      const d = new Date(iso);
      if (isNaN(d)) continue;
      if (dateKeyOf(d) !== k) continue; // 나중에 몰아서 체크한 날은 뺌
      mins.push(d.getHours() * 60 + d.getMinutes());
    }
    if (!mins.length) return null;
    mins.sort((a, b) => a - b);
    const mid = Math.floor(mins.length / 2);
    return mins.length % 2 ? mins[mid] : Math.round((mins[mid - 1] + mins[mid]) / 2);
  }

  /** 습관 이름의 "40분", "1시간" 을 걸리는 시간으로 (durationMin 이 없을 때만) */
  function minutesFromTitle(title) {
    const t = String(title || "");
    let m;
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*시간/))) return Math.round(Number(m[1]) * 60);
    if ((m = t.match(/(\d+)\s*분/))) return Number(m[1]);
    return null;
  }

  function loggedToday(suggestLog, todayKey, kind, refId, action) {
    return (suggestLog || []).some(l => l && l.date === todayKey && l.kind === kind && l.refId === refId && l.action === action);
  }

  /**
   * 오늘 추천 후보를 모은다.
   * - 끝나지 않은 할 일(todos): 삭제·완료·오늘은 안 함 제외
   * - 지난 7일 안에 못 끝낸 직접 만든 블록: 반복 일정·추천으로 넣은 블록·이미 옮긴 블록 제외, 같은 제목이 오늘 있으면 제외
   * - 오늘 체크 안 한 습관: '오늘은 안 함' 제외
   */
  function collectCandidates(st, todayKey) {
    const out = [];
    const log = st.suggestLog || [];

    (st.todos || []).forEach(t => {
      if (!t || t.deletedAt || t.doneAt) return;
      if (t.skipToday === todayKey) return;
      if (loggedToday(log, todayKey, "todo", t.id, "notToday")) return;
      out.push({
        key: "todo:" + t.id, kind: "todo", refId: t.id, title: t.title,
        min: Number(t.estimateMin) > 0 ? Number(t.estimateMin) : 30,
        needs: t.scope === "work" ? "work" : (t.needs || "any"),
        due: t.due || null, important: Boolean(t.important), tone: "amber"
      });
    });

    const todayTitles = new Set(
      ((st.recordsByDate || {})[todayKey] || []).filter(i => !i.deletedAt).map(i => i.title)
    );
    for (let i = 1; i <= 7; i++) {
      const k = addDaysKey(todayKey, -i);
      ((st.recordsByDate || {})[k] || []).forEach(it => {
        if (!it || it.deletedAt || it.done || it.rolledOver) return;
        if (it.routineId || String(it.id || "").startsWith("rt_")) return;
        if (it.fromSuggestion) return; // 할 일 블록은 할 일 목록에 남고, 습관 블록은 이월하지 않음
        if (todayTitles.has(it.title)) return;
        if (loggedToday(log, todayKey, "block", it.id, "notToday")) return;
        const s = toMin(it.start), e = toMin(it.end);
        const len = s !== null && e !== null && e > s ? e - s : 30;
        out.push({
          key: "block:" + it.id, kind: "block", refId: it.id, title: it.title,
          min: len, needs: it.scope === "work" ? "work" : "any",
          sourceDate: k, carryDays: i, tone: it.tone || "amber"
        });
      });
    }

    (st.habits || []).forEach(h => {
      if (!h || h.deletedAt) return;
      if (isHabitDoneOn(h, todayKey)) return;
      if (loggedToday(log, todayKey, "habit", h.id, "notToday")) return;
      out.push({
        key: "habit:" + h.id, kind: "habit", refId: h.id, title: h.title,
        min: Number(h.durationMin) > 0 ? Number(h.durationMin) : (minutesFromTitle(h.title) || 15),
        needs: h.needs || "any", usualMin: usualMinute(h, todayKey), tone: "sage"
      });
    });
    return out;
  }

  /** 최근 7일 동안 '다른 것'을 누른 횟수: { "habit:h2": 2, ... } */
  function otherCounts(suggestLog, todayKey) {
    const from = addDaysKey(todayKey, -6);
    const map = {};
    (suggestLog || []).forEach(l => {
      if (!l || l.action !== "other" || !l.date) return;
      if (l.date < from || l.date > todayKey) return;
      const k = l.kind + ":" + l.refId;
      map[k] = (map[k] || 0) + 1;
    });
    return map;
  }

  /**
   * 설계 문서의 점수표. 이유는 가장 점수가 큰 긍정 기준 하나를 code 로 돌려줌.
   * reason: { code: "overdue"|"dueToday"|"dueTomorrow"|"dueThisWeek"|"important"|"carry"|"habitToday"|"usualTime"|"fit"|"none", ... }
   */
  function scoreCandidate(c, slot, ctx) {
    const todayKey = ctx.todayKey;
    const parts = [];
    if (c.due) {
      const dd = dayDiff(todayKey, c.due);
      if (dd < 0) parts.push({ pts: 50, code: "overdue" });
      else if (dd === 0) parts.push({ pts: 40, code: "dueToday" });
      else if (dd === 1) parts.push({ pts: 25, code: "dueTomorrow" });
      else if (dd <= 6) parts.push({ pts: 10, code: "dueThisWeek", dow: dowOf(c.due) });
    }
    if (c.kind === "habit") parts.push({ pts: 20, code: "habitToday" });
    if (c.kind === "habit" && typeof c.usualMin === "number" && Math.abs(c.usualMin - slot.start) <= 90) {
      parts.push({ pts: 15, code: "usualTime" });
    }
    if (c.important) parts.push({ pts: 20, code: "important" });
    if (c.kind === "block") {
      const days = Math.max(1, c.carryDays || 1);
      parts.push({ pts: Math.min(25, 15 + 5 * (days - 1)), code: "carry", days });
    }
    const fit = slot.min > 0 ? c.min / slot.min : 0;
    if (fit >= 0.5 && fit <= 1) parts.push({ pts: 10, code: "fit", min: c.min, slotMin: slot.min });

    let score = parts.reduce((a, p) => a + p.pts, 0);
    const others = (ctx.otherCounts || {})[c.key] || 0;
    score -= Math.min(30, others * 10);

    const best = parts.slice().sort((a, b) => b.pts - a.pts)[0];
    const reason = best ? Object.assign({}, best) : { code: "none" };
    delete reason.pts;
    return { score, reason };
  }

  function kindGroup(c) { return c.kind === "habit" ? "habit" : "todo"; }

  /**
   * 한 틈에 맞는 후보 상위 3개. needs 가 틈의 allows 에 맞고 걸리는 시간이 틈 이하인 것만.
   * 동점이면 짧은 것 먼저. 셋이 모두 같은 종류면 3등을 다른 종류 최고점으로 바꿈.
   * @returns [{ cand, score, reason }]
   */
  function suggestForSlot(slot, candidates, ctx) {
    const exclude = new Set((ctx && ctx.excludeKeys) || []);
    const scored = (candidates || [])
      .filter(c => !exclude.has(c.key))
      .filter(c => needsFit(c.needs, slot.allows) && c.min <= slot.min)
      .map(c => Object.assign({ cand: c }, scoreCandidate(c, slot, ctx)))
      .sort((a, b) => (b.score - a.score) || (a.cand.min - b.cand.min) || String(a.cand.title).localeCompare(String(b.cand.title)));
    const top = scored.slice(0, 3);
    if (top.length === 3) {
      const g = kindGroup(top[0].cand);
      if (top.every(t => kindGroup(t.cand) === g)) {
        const alt = scored.slice(3).find(t => kindGroup(t.cand) !== g);
        if (alt) top[2] = alt;
      }
    }
    return top;
  }

  const api = {
    DEFAULT_PREFS, ALLOWS_NEEDS,
    defaultDayProfile, needsFit, minutesFromTitle,
    zonesForDate, findFreeSlots, freeMinutesTotal,
    parseTodoQuick,
    usualMinute, collectCandidates, otherCounts, scoreCandidate, suggestForSlot,
    _util: { toMin, fmt, addDaysKey, dayDiff, dateKeyOf }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    // index.html 은 MegoFreetime 으로 씀. 0단계의 mego-core.js 가 나중에 MegoCore 를 새로 만들어도 영향 없게.
    root.MegoFreetime = api;
    root.MegoCore = Object.assign(root.MegoCore || {}, api);
  }
})(typeof window !== "undefined" ? window : null);
