# GEMINI.md — MeGo (저장소 paulkim910728/TODO)

이 파일은 Google Antigravity(Gemini)가 이 저장소에서 일할 때 먼저 읽는 안내입니다. 2027-01-01 Claude에서 넘겨받은 내용 기준이며, 같은 규칙이 `CLAUDE.md`에도 있습니다(둘이 다르면 소유자에게 물어볼 것).

## 프로젝트
- MeGo: 24시간 원형 타임 다이얼 + 습관 트래커 + AI 대화형 일기·일정 기록을 합친 Local-first PWA. 영어/한국어.
- 배포: https://paulkim910728.github.io/TODO/ (main → GitHub Pages 자동 배포)
- 백엔드: Supabase "Daily flow"(ref `alghyflcgmmkshpdszil`). Gamer's secret(gs_* 테이블)과 같이 씀. **gs_ 테이블은 건드리지 말 것.**

## 구조
- `index.html` — 앱 전체(HTML+CSS+JS, vanilla, 빌드 없음)
- `sw.js` — 서비스 워커, `manifest.json`, 아이콘
- `supabase/functions/parse-daily-flow/index.ts` — JWT 확인 후 Gemini 호출(키는 Supabase Secrets `GEMINI_API_KEY`)
- `supabase/migrations/` — RLS·AI 한도 SQL
- 브랜치 `fix/sync-security`에만 있는 것: `mego-core.js`(병합 도우미 `MegoCore`), `mego-freetime.js`(빈 시간 계산 `MegoFreetime`), `tests/`, SQL 2개(`20261229_mego_state_revision.sql`, `20261229_ai_quota_burst_global.sql`)

## 지금 상태 (2027-01-01)
- main = v3.2.0 (`c465b3e`). `fix/sync-security` = 동기화·보안 패치 4개 + 빈 시간 추천 1~4단계 + 캐시 v3.3.1, **미병합**. `node --test` 37개 통과.
- Supabase: `mego_user_state` 0행, `revision` 칸 없음(SQL 미실행). `parse-daily-flow` v6(패치 04 미배포).
- 실제 폰 화면은 아직 아무도 확인하지 않음.

## 꼭 지킬 것
1. localStorage 키 `daily_flow_todo_v1_1`, 백업 키 `daily_flow_prev`, 계정별 동기화 격리, LWW 삭제 표시(tombstone), 결정적 루틴 ID를 바꾸지 말 것.
2. 병합 규칙은 `mego-core.js`의 `mergeAppStates`에 더할 것. index.html의 mergeStates를 직접 고치지 말 것. 습관 기록 값은 true/false.
3. `index.html`·`manifest.json`·아이콘을 고치면 `sw.js`의 `CACHE_NAME`을 올리고 README 버전도 맞출 것. 새 JS 파일은 `ASSETS`에 추가.
4. 비밀값을 프런트엔드에 넣지 말 것. (프런트의 Supabase anon 키는 공개용이라 괜찮음.)
5. 영어·한국어 i18n 키를 항상 둘 다 채울 것.
6. 테스트는 `node --test` (폴더 이름 없이).

## 일하는 방식 (저장소 소유자가 정한 규칙)
- 작업 전 `git status`, `git diff --stat`으로 다른 에이전트의 미커밋 변경 확인.
- 구현 전 3줄 정리: 목표 / 수정 파일 / 검증 방법.
- main에 직접 커밋·push 금지. 브랜치에 커밋하고 소유자가 확인 후 병합.
- Supabase SQL 실행, 함수 배포, 인증·Google 설정 변경, 데이터 삭제는 하지 말고 소유자에게 요청.
- 완료 보고는 구글 문서 "[AI 오피스] Antigravity 작업함"에(한 줄 요약 / 변경 파일 / 확인 방법 / 다음 액션).

## 다음 작업
1. (소유자) `fix/sync-security` 병합 → SQL 2개 실행 → `parse-daily-flow` 재배포 → Supabase Redirect URLs에 `https://paulkim910728.github.io/TODO/**`, `http://localhost:3000/**` 추가.
2. 첫 클라우드 동기화 검증(작업함 작업 #2): localhost:3000 또는 배포 주소에서 구글 로그인 → 일정·습관 변경 → `mego_user_state` 1행 생성 확인 → 다른 브라우저에서 같은 데이터 확인.
3. 모바일 UI 수정(390px): 습관 제목 잘림(2단 스택), AI textarea min-height 64px, 부제목 대비, `word-break: keep-all`, 다이얼 헤더·KPI 줄바꿈.
4. 빈 시간 추천 5·6단계, 구글 캘린더 양방향 연동(전용 "MeGo" 캘린더), 반복 주기·건너뛰기 — 설계 문서는 소유자의 구글 드라이브 인수인계 폴더에 있음.
