# MeGo v3.3.3 (Open Beta)

24시간 원형 타임 다이얼, 데일리 습관 트래커, AI 대화형 기록을 결합한 **Local-first PWA** 일정 관리 웹 앱입니다.

## 배포 주소

- **웹 앱 (GitHub Pages):** https://paulkim910728.github.io/TODO/
- **저장소:** https://github.com/paulkim910728/TODO

## 핵심 기능

### 1. AI 대화형 기록 (일기 + 일정 동시 저장)
- 자연어 또는 음성 입력으로 하루에 한 일을 말하면 Supabase Edge Function(`parse-daily-flow`)을 통해 Gemini API가 **오늘의 일기 요약**과 **타임블록 일정**을 동시에 분석합니다.
- 미리보기 화면에서 일기 요약 수정 및 반영할 일정 선택 후 **`저장 / 반영`**으로 안전하게 저장합니다.
- 같은 날 여러 번 기록하면 원문(`entries`)이 시간순으로 누적되고, 일기 요약도 누적된 내용을 반영해 정리됩니다.
- `GEMINI_API_KEY`는 Supabase Secrets에서만 관리되어 프론트엔드에 노출되지 않습니다.

### 2. 24시간 타임 다이얼
- 하루 24시간을 원형 SVG 다이얼로 시각화하여 일정 분포와 여유 시간을 한눈에 확인합니다.
- 자연어 빠른 입력(예: `내일 오후 3시 팀 회의 1시간`)과 타임블록 일정 추가·수정·반복(매일/평일), 개인/업무 필터링을 지원합니다.
- 주간 타임테이블, 월간 기록 달력, 시간대별(새벽·아침·오후·저녁) 리듬 분석을 제공합니다.

### 3. 습관 트래커
- 주간(월~일) 도트 매트릭스로 데일리 습관 달성 현황을 간편하게 기록합니다.
- 오늘의 완료율, 집중 시간, 연속 달성 일수(Streak)를 자동으로 집계합니다.

### 4. Google 로그인 & Supabase 클라우드 동기화
- 기본적으로 브라우저 `localStorage`에 즉시 저장되는 Local-first 방식으로 동작합니다.
- 상단 **`로그인`** 버튼에서 **Google 계정(또는 이메일)**으로 로그인하면 Supabase Auth + RLS(`mego_user_state`)로 본인 계정 전용 클라우드 동기화가 활성화됩니다.
- 기존 Sync ID(`daily_flow_sync`) 사용자는 첫 로그인 시 자동 또는 1클릭으로 기존 데이터를 안전하게 계정에 이전할 수 있습니다.

### 5. PWA (Progressive Web App)
- `manifest.json`과 Service Worker(`sw.js`)를 통해 오프라인 환경에서도 실행할 수 있습니다.
- 데스크톱·모바일 브라우저에서 **앱 설치** 또는 **홈 화면에 추가**로 네이티브 앱처럼 사용할 수 있습니다.

## 파일 구성

- `index.html`: 앱 UI, 스타일, 로직 및 Supabase 동기화/AI 호출 통합 파일
- `manifest.json`: PWA 앱 메타데이터 및 아이콘 설정
- `sw.js`: 오프라인 캐싱용 Service Worker (`mego-v3.3.3`, HTML Network-first)
- `icon.svg`: 앱 아이콘
- `supabase/functions/parse-daily-flow/index.ts`: Gemini 연동 Supabase Edge Function
- `supabase/migrations/20261226_mego_auth_rls.sql`: 인증 기반 클라우드 동기화 테이블 및 RLS 마이그레이션
