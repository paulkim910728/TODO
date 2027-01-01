/* MeGo core: 화면과 상관없는 순수 함수 모음 (브라우저: window.MegoCore, Node: module.exports)
 * 0단계 동기화 기반 정리: 병합 도우미.
 * 규칙
 *  - 시각 비교는 문자열이 아니라 Date.parse 숫자로 한다 ("…Z"와 "…+00:00"이 섞여도 맞게).
 *  - 같은 시각이면 이 기기(local)가 이긴다 (기존 동작 유지).
 *  - 기록 값(logs)은 절대 true/false로 바꾸지 않는다. "skip" 같은 값도 그대로 둔다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MegoCore = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DAY_MS = 24 * 60 * 60 * 1000;

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  // ISO 시각 문자열 → 숫자(ms). 없거나 잘못되면 0.
  function tsNum(v) {
    if (!v) return 0;
    const n = Date.parse(v);
    return isNaN(n) ? 0 : n;
  }

  // 객체의 대표 시각: updatedAt, 없으면 deletedAt
  function entityTs(obj) {
    return tsNum(obj && (obj.updatedAt || obj.deletedAt));
  }

  /**
   * 최상위 값 하나를 "…UpdatedAt" 시각으로 비교해 고른다.
   * 예: mergeLww(lSt, cSt, "work") → { value, ts }
   * 두 쪽 모두 시각이 없으면 이 기기 값(local)을 쓴다 (예전 데이터 호환).
   */
  function mergeLww(localSt, cloudSt, key, tsKey) {
    const tk = tsKey || key + "UpdatedAt";
    const l = localSt || {};
    const c = cloudSt || {};
    const lTs = tsNum(l[tk]);
    const cTs = tsNum(c[tk]);
    const lHas = l[key] !== undefined;
    const cHas = c[key] !== undefined;
    let useLocal;
    if (lTs || cTs) useLocal = lTs >= cTs;
    else useLocal = lHas || !cHas;
    const src = useLocal ? l : c;
    return { value: clone(src[key]), ts: src[tk] || (useLocal ? c[tk] : l[tk]) || "" };
  }

  /** 두 객체 중 updatedAt(없으면 deletedAt)이 나중인 쪽. 같으면 local. */
  function pickNewer(localObj, cloudObj, legacyFallback) {
    const lTs = entityTs(localObj);
    const cTs = entityTs(cloudObj);
    if (lTs && cTs) return lTs >= cTs ? clone(localObj) : clone(cloudObj);
    if (lTs) return clone(localObj);
    if (cTs) return clone(cloudObj);
    return legacyFallback ? legacyFallback(localObj, cloudObj) : clone(localObj);
  }

  /**
   * id로 배열 병합 (routines, todos 등). updatedAt 최신 우선, 삭제는 deletedAt 표시로 남긴다.
   * 한쪽에만 있는 항목은 그대로 남는다.
   */
  function mergeById(localArr, cloudArr, legacyFallback) {
    const map = new Map();
    (Array.isArray(cloudArr) ? cloudArr : []).forEach(it => {
      if (it && it.id != null) map.set(it.id, clone(it));
    });
    (Array.isArray(localArr) ? localArr : []).forEach(it => {
      if (!it || it.id == null) return;
      map.set(it.id, map.has(it.id) ? pickNewer(it, map.get(it.id), legacyFallback) : clone(it));
    });
    return [...map.values()];
  }

  /**
   * 기록(로그) 배열 병합: id로 합치고 같은 id는 하나만. maxAgeDays보다 오래된 것은 버린다.
   * 각 항목은 { id, at: ISO } 를 가진다고 본다.
   */
  function mergeLog(localArr, cloudArr, maxAgeDays, nowMs) {
    const now = nowMs || Date.now();
    const map = new Map();
    [...(Array.isArray(cloudArr) ? cloudArr : []), ...(Array.isArray(localArr) ? localArr : [])].forEach(it => {
      if (it && it.id != null && !map.has(it.id)) map.set(it.id, clone(it));
    });
    let out = [...map.values()];
    if (maxAgeDays) {
      out = out.filter(it => {
        const t = tsNum(it.at);
        return !t || now - t <= maxAgeDays * DAY_MS;
      });
    }
    return out.sort((a, b) => tsNum(a.at) - tsNum(b.at));
  }

  /**
   * 습관 하나의 날짜별 기록 병합. 값은 그대로 둔다 (true/false/"skip"/숫자 모두).
   * logUpdatedAt[날짜]가 나중인 쪽이 이긴다. 둘 다 시각이 없으면 예전 규칙(하나라도 체크면 true).
   */
  function mergeHabitLogs(lh, ch) {
    const lLogs = (lh && lh.logs) || {};
    const cLogs = (ch && ch.logs) || {};
    const lAt = (lh && lh.logUpdatedAt) || {};
    const cAt = (ch && ch.logUpdatedAt) || {};
    const logs = {};
    const logUpdatedAt = {};
    const dates = new Set([...Object.keys(cLogs), ...Object.keys(lLogs), ...Object.keys(cAt), ...Object.keys(lAt)]);
    dates.forEach(d => {
      const lTs = tsNum(lAt[d]);
      const cTs = tsNum(cAt[d]);
      if (lTs || cTs) {
        const useLocal = lTs >= cTs;
        const srcLogs = useLocal ? lLogs : cLogs;
        if (d in srcLogs) logs[d] = clone(srcLogs[d]);
        logUpdatedAt[d] = useLocal ? lAt[d] : cAt[d];
      } else if (d in lLogs || d in cLogs) {
        const lv = lLogs[d];
        const cv = cLogs[d];
        if (lv === true || cv === true) logs[d] = true;
        else if (d in lLogs) logs[d] = clone(lv);
        else logs[d] = clone(cv);
      }
    });
    return { logs, logUpdatedAt };
  }

  /** 습관 배열 병합: 이름·삭제는 updatedAt 최신 우선, 기록은 날짜별로 따로. */
  function mergeHabits(localArr, cloudArr) {
    const map = new Map();
    (Array.isArray(cloudArr) ? cloudArr : []).forEach(h => {
      if (h && h.id != null) map.set(h.id, clone(h));
    });
    (Array.isArray(localArr) ? localArr : []).forEach(lh => {
      if (!lh || lh.id == null) return;
      if (!map.has(lh.id)) { map.set(lh.id, clone(lh)); return; }
      const ch = map.get(lh.id);
      const winner = pickNewer(lh, ch);
      const merged = mergeHabitLogs(lh, ch);
      winner.logs = merged.logs;
      winner.logUpdatedAt = merged.logUpdatedAt;
      map.set(lh.id, winner);
    });
    return [...map.values()];
  }

  /** 날짜별 휴무일 병합 (offDaysUpdatedAt). 값은 그대로 둔다. */
  function mergeOffDays(lSt, cSt) {
    const lOff = (lSt && lSt.offDays) || {};
    const cOff = (cSt && cSt.offDays) || {};
    const lAt = (lSt && lSt.offDaysUpdatedAt) || {};
    const cAt = (cSt && cSt.offDaysUpdatedAt) || {};
    const offDays = {};
    const offDaysUpdatedAt = {};
    const dates = new Set([...Object.keys(cOff), ...Object.keys(lOff), ...Object.keys(cAt), ...Object.keys(lAt)]);
    dates.forEach(d => {
      const lTs = tsNum(lAt[d]);
      const cTs = tsNum(cAt[d]);
      if (lTs || cTs) {
        const useLocal = lTs >= cTs;
        offDays[d] = clone((useLocal ? lOff : cOff)[d]) ?? false;
        offDaysUpdatedAt[d] = useLocal ? lAt[d] : cAt[d];
      } else if (lOff[d] || cOff[d]) {
        offDays[d] = lOff[d] || cOff[d];
      }
    });
    return { offDays, offDaysUpdatedAt };
  }

  /** 일기 병합: entries는 id로 합치고, 요약은 updatedAt 최신 우선. */
  function mergeDiaries(lMap, cMap) {
    const l = lMap || {};
    const c = cMap || {};
    const out = {};
    new Set([...Object.keys(c), ...Object.keys(l)]).forEach(dateKey => {
      const cRec = c[dateKey];
      const lRec = l[dateKey];
      if (!cRec) { out[dateKey] = clone(lRec); return; }
      if (!lRec) { out[dateKey] = clone(cRec); return; }
      const entryMap = new Map();
      [...(Array.isArray(cRec.entries) ? cRec.entries : []), ...(Array.isArray(lRec.entries) ? lRec.entries : [])]
        .forEach(en => { if (en && en.id) entryMap.set(en.id, clone(en)); });
      const entries = [...entryMap.values()].sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      const useLocal = tsNum(lRec.updatedAt) >= tsNum(cRec.updatedAt);
      out[dateKey] = {
        summary: (useLocal ? lRec.summary : cRec.summary) || lRec.summary || cRec.summary || "",
        rawText: entries.map(e => e.rawText).join("\n\n") || lRec.rawText || cRec.rawText || "",
        entries,
        updatedAt: useLocal ? (lRec.updatedAt || cRec.updatedAt || "") : (cRec.updatedAt || lRec.updatedAt || "")
      };
    });
    return out;
  }

  /**
   * 앱 상태 전체 병합. index.html의 mergeStates가 이 함수를 부른다.
   * 새 최상위 키를 더하면 여기 병합 규칙도 같이 더한다.
   * 규칙이 없는 키는 클라우드 값 우선, 클라우드에 없으면 이 기기 값 (예전처럼 통째로 사라지지 않게).
   */
  function mergeAppStates(lSt, cSt) {
    const merged = { ...lSt, ...cSt };

    // 기기 화면 설정: 이 기기 값 유지
    merged.dark = Boolean(lSt.dark);
    merged.lang = lSt.lang || cSt.lang || "ko";

    // 업무 시간·하루 시간대·추천 설정: 시각 최신 우선
    [["work", "workUpdatedAt"], ["dayProfile", "dayProfileUpdatedAt"], ["suggestPrefs", "suggestPrefsUpdatedAt"]]
      .forEach(([key, tk]) => {
        const r = mergeLww(lSt, cSt, key, tk);
        if (r.value !== undefined) merged[key] = r.value;
        if (r.ts) merged[tk] = r.ts; else delete merged[tk];
      });

    const off = mergeOffDays(lSt, cSt);
    merged.offDays = off.offDays;
    merged.offDaysUpdatedAt = off.offDaysUpdatedAt;

    merged.routines = mergeById(lSt.routines, cSt.routines);
    merged.habits = mergeHabits(lSt.habits, cSt.habits);
    merged.todos = mergeById(lSt.todos, cSt.todos);
    merged.suggestLog = mergeLog(lSt.suggestLog, cSt.suggestLog, 30);

    merged.recordsByDate = {};
    new Set([...Object.keys(cSt.recordsByDate || {}), ...Object.keys(lSt.recordsByDate || {})]).forEach(dateKey => {
      merged.recordsByDate[dateKey] = mergeById(
        (lSt.recordsByDate || {})[dateKey],
        (cSt.recordsByDate || {})[dateKey],
        (l, c) => ({ ...clone(c), ...clone(l), done: Boolean(c.done || l.done) })
      );
    });

    merged.diariesByDate = mergeDiaries(lSt.diariesByDate, cSt.diariesByDate);
    merged.schemaVersion = Math.max(Number(lSt.schemaVersion) || 0, Number(cSt.schemaVersion) || 0, 2);
    return merged;
  }

  /** 오래된 삭제 표시·기록 정리. 할 일: 삭제 30일, 완료 90일. suggestLog: 30일. */
  function pruneState(st, nowMs, tombstoneDays) {
    if (!st || typeof st !== "object") return st;
    const now = nowMs || Date.now();
    const ttl = (tombstoneDays || 30) * DAY_MS;
    const expired = o => o && o.deletedAt && tsNum(o.deletedAt) && now - tsNum(o.deletedAt) > ttl;
    if (Array.isArray(st.routines)) st.routines = st.routines.filter(r => !expired(r));
    if (Array.isArray(st.habits)) st.habits = st.habits.filter(h => !expired(h));
    if (st.recordsByDate && typeof st.recordsByDate === "object") {
      Object.keys(st.recordsByDate).forEach(k => {
        if (Array.isArray(st.recordsByDate[k])) st.recordsByDate[k] = st.recordsByDate[k].filter(it => !expired(it));
      });
    }
    if (Array.isArray(st.todos)) {
      st.todos = st.todos.filter(t => !expired(t) && !(t && t.doneAt && tsNum(t.doneAt) && now - tsNum(t.doneAt) > 90 * DAY_MS));
    }
    if (Array.isArray(st.suggestLog)) {
      st.suggestLog = st.suggestLog.filter(e => !(e && tsNum(e.at) && now - tsNum(e.at) > 30 * DAY_MS));
    }
    return st;
  }

  return { tsNum, mergeLww, pickNewer, mergeById, mergeLog, mergeHabitLogs, mergeHabits, mergeOffDays, mergeDiaries, mergeAppStates, pruneState };
});
