// Supabase Edge Function: parse-daily-flow (MeGo AI Companion)
// Deploy path: supabase/functions/parse-daily-flow/index.ts
// Required Secret: GEMINI_API_KEY
// Optional Secrets:
//   - GEMINI_MODEL (default: auto-fallback starting from gemini-3.5-flash-lite)
//   - AI_DAILY_LIMIT (default: 30 calls/user/day)
//   - AI_GLOBAL_DAILY_LIMIT (default: 1000 calls/day for the whole app)
//   - AI_MIN_INTERVAL_SECONDS (default: 5 seconds between calls per user)
// Requires migration 20261229_ai_quota_burst_global.sql (falls back to consume_ai_quota if missing)

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const VALID_TONES = new Set(["amber", "blue", "coral", "sage", "lavender"]);
const VALID_SCOPES = new Set(["work", "personal"]);
const DEFAULT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-flash-latest",
];

interface ExistingDiaryInput {
  summary?: string;
  rawTexts?: string[];
}

interface RequestPayload {
  text?: string;
  date?: string;
  lang?: string;
  nowTime?: string;
  existingDiary?: ExistingDiaryInput | null;
}

interface ParsedItem {
  category: string;
  title: string;
  start: string;
  end: string;
  done: boolean;
  scope?: string;
  tone?: string;
}

interface QuotaResult {
  allowed: boolean;
  current_count: number;
  remaining: number;
  reason?: string;
  retry_after_seconds?: number | null;
}

// 프롬프트에 넣는 '이전 일기' 크기 제한 (요청 본문으로 큰 글을 보내 비용을 키우는 것 막기)
const MAX_PREV_SUMMARY_CHARS = 1000;
const MAX_PREV_ENTRIES = 10;
const MAX_PREV_ENTRY_CHARS = 1000;
const MAX_PREV_TOTAL_CHARS = 6000;

function capExistingDiary(input: unknown): ExistingDiaryInput | null {
  if (!input || typeof input !== "object") return null;
  const obj = input as ExistingDiaryInput;
  const summary = typeof obj.summary === "string" ? obj.summary.trim().slice(0, MAX_PREV_SUMMARY_CHARS) : "";
  const raw = Array.isArray(obj.rawTexts) ? obj.rawTexts : [];
  // 최근 것부터 담고, 전체 글자 수를 넘으면 멈춤
  const picked: string[] = [];
  let total = summary.length;
  for (let i = raw.length - 1; i >= 0 && picked.length < MAX_PREV_ENTRIES; i--) {
    const t = raw[i];
    if (typeof t !== "string" || !t.trim()) continue;
    const clipped = t.trim().slice(0, MAX_PREV_ENTRY_CHARS);
    if (total + clipped.length > MAX_PREV_TOTAL_CHARS) break;
    picked.unshift(clipped);
    total += clipped.length;
  }
  if (!summary && picked.length === 0) return null;
  return { summary, rawTexts: picked };
}

function intEnv(name: string, fallback: number, max: number): number {
  const n = Number(Deno.env.get(name) || String(fallback));
  return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.floor(n)) : fallback;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function normalizeTime(value: unknown, fallback = "09:00"): string {
  if (typeof value !== "string") return fallback;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const mi = Math.min(59, Math.max(0, Number(m[2])));
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

function toMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function fromMinutes(total: number): string {
  const clamped = Math.min(1439, Math.max(0, total));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

function getServerQuotaDate(): string {
  // Server-controlled UTC date prevents clients from bypassing quota via body.date
  return new Date().toISOString().slice(0, 10);
}

async function verifyAuthenticatedUser(
  req: Request,
  supabaseUrl: string,
  supabaseAnonKey: string
): Promise<{ id: string; email?: string } | null> {
  const authHeader = req.headers.get("Authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: supabaseAnonKey,
      },
    });
    if (!res.ok) return null;
    const user = (await res.json()) as { id?: string; email?: string; is_anonymous?: boolean };
    if (!user?.id || user.is_anonymous) return null;
    return { id: user.id, email: user.email };
  } catch (err) {
    console.error("Auth verification error:", err);
    return null;
  }
}

async function consumeDailyQuota(
  supabaseUrl: string,
  serviceRoleKey: string,
  userId: string,
  usageDate: string,
  limit: number
): Promise<QuotaResult> {
  // 새 함수(연속 호출·앱 전체 상한 포함)를 먼저 쓰고, 아직 없으면 예전 함수로
  const v2 = await fetch(`${supabaseUrl}/rest/v1/rpc/consume_ai_quota_v2`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_user_id: userId,
      p_usage_date: usageDate,
      p_limit: limit,
      p_global_limit: intEnv("AI_GLOBAL_DAILY_LIMIT", 1000, 100000),
      p_min_interval_seconds: intEnv("AI_MIN_INTERVAL_SECONDS", 5, 600),
    }),
  });
  if (v2.ok) {
    const rows = (await v2.json()) as QuotaResult[];
    const row = Array.isArray(rows) ? rows[0] : (rows as unknown as QuotaResult);
    if (!row || typeof row.allowed !== "boolean") throw new Error("Unexpected quota RPC response");
    return row;
  }
  if (v2.status !== 404) {
    throw new Error(`Quota RPC v2 failed (${v2.status}): ${await v2.text()}`);
  }
  await v2.text();

  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/consume_ai_quota`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_user_id: userId,
      p_usage_date: usageDate,
      p_limit: limit,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Quota RPC failed (${res.status}): ${errText}`);
  }

  const rows = (await res.json()) as QuotaResult[];
  const row = Array.isArray(rows) ? rows[0] : (rows as unknown as QuotaResult);
  if (!row || typeof row.allowed !== "boolean") {
    throw new Error("Unexpected quota RPC response");
  }
  return row;
}

function sanitizeItems(rawItems: unknown, fallbackNow = "09:00"): ParsedItem[] {
  if (!Array.isArray(rawItems)) return [];
  const results: ParsedItem[] = [];

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!title) continue;

    const start = normalizeTime(obj.start, fallbackNow);
    let end = normalizeTime(obj.end, fromMinutes(toMinutes(start) + 60));
    if (toMinutes(end) <= toMinutes(start)) {
      end = fromMinutes(toMinutes(start) + 30);
    }

    const category =
      typeof obj.category === "string" && obj.category.trim()
        ? obj.category.trim().slice(0, 40)
        : "MeGo";

    const scope =
      typeof obj.scope === "string" && VALID_SCOPES.has(obj.scope)
        ? obj.scope
        : undefined;

    const tone =
      typeof obj.tone === "string" && VALID_TONES.has(obj.tone)
        ? obj.tone
        : undefined;

    results.push({
      category,
      title: title.slice(0, 120),
      start,
      end,
      done: Boolean(obj.done),
      ...(scope ? { scope } : {}),
      ...(tone ? { tone } : {}),
    });
  }

  return results;
}

function buildPrompt(params: {
  text: string;
  date: string;
  lang: string;
  nowTime: string;
  existingDiary?: ExistingDiaryInput | null;
}): string {
  const { text, date, lang, nowTime, existingDiary } = params;
  const outputLang = lang === "en" ? "English" : "Korean";

  const previousRawList = Array.isArray(existingDiary?.rawTexts)
    ? existingDiary!.rawTexts.filter((t) => typeof t === "string" && t.trim())
    : [];
  const hasExisting =
    Boolean(existingDiary?.summary?.trim()) || previousRawList.length > 0;

  const existingSection = hasExisting
    ? [
        `[Existing diary context already recorded earlier on ${date}]`,
        existingDiary?.summary?.trim()
          ? `- Previous summary: ${existingDiary.summary.trim()}`
          : "",
        previousRawList.length
          ? `- Previous raw entries:\n${previousRawList.map((r, i) => `  ${i + 1}. ${r}`).join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "[Existing diary context]: None (first entry of the day)";

  return `You are the AI companion for "MeGo", a 24-hour time-blocking & daily journal app.
Parse the user's natural language voice/text log for ${date} (current local time: ${nowTime}).

${existingSection}

[New user input to process]
${text}

Instructions:
1. "diary.summary": Write a warm, concise 1 to 3 sentence daily journal summary in ${outputLang}.
   - If existing diary context is present, integrate BOTH the previous entries/summary and the new input into one cohesive updated summary for the whole day.
2. "diary.rawText": Return the exact new user input verbatim.
3. "items": Extract ONLY newly mentioned concrete schedules, tasks, meetings, or routines from [New user input to process].
   - Do NOT re-extract tasks from [Existing diary context].
   - If the new input contains no concrete tasks or time-blocks (e.g., pure mood/reflection), return an empty array [].
   - Format "start" and "end" strictly as 24-hour "HH:MM" (00:00 ~ 23:59).
   - If duration/end time is omitted, infer a reasonable duration (typically 30 to 60 minutes).
   - If exact clock time is omitted, infer a sensible time from context words (아침=08:00, 오전=10:00, 점심=12:00, 오후=14:00, 저녁=19:00, 밤=21:00) or ${nowTime}.
   - Set "done" to true for completed past actions ("~했다", "끝냈다", "갔다 왔다", "마쳤다") and false for upcoming plans ("~할 예정", "~해야 함", "~하기로", "내일", "등원").
   - Set "category" to a short clear label (e.g., "Deep Work", "Team Sync", "Health", "Personal", "Study", "Routine").
   - Set "scope" to "work" or "personal".
   - Set "tone" to one of: "amber" (Deep Work), "blue" (Meeting/Sync), "coral" (Review/Design/Errand), "sage" (Health/Focus/Habit), "lavender" (Evening/Reading/Rest).
   - Write "title" concisely in ${outputLang}.`;
}

async function discoverFlashModel(apiKey: string): Promise<string | null> {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
      headers: { "x-goog-api-key": apiKey },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const candidates = (data.models || [])
      .filter((m) => {
        const name = (m.name || "").toLowerCase();
        const methods = m.supportedGenerationMethods || [];
        return (
          methods.includes("generateContent") &&
          name.includes("gemini") &&
          !/(embedding|imagen|veo|tts|audio|image|robotics|computer-use|aqa)/i.test(name)
        );
      })
      .map((m) => (m.name || "").replace(/^models\//, ""));

    const flash = candidates.find((n) => n.includes("flash"));
    return flash || candidates[0] || null;
  } catch {
    return null;
  }
}

async function callGeminiWithFallback(
  apiKey: string,
  preferredModel: string | undefined,
  requestBody: Record<string, unknown>
): Promise<{ res: Response; model: string }> {
  const modelsToTry = preferredModel
    ? [preferredModel, ...DEFAULT_MODELS.filter((m) => m !== preferredModel)]
    : [...DEFAULT_MODELS];

  let lastRes: Response | null = null;
  let lastModel = modelsToTry[0];

  for (const model of modelsToTry) {
    lastModel = model;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(requestBody),
    });
    lastRes = res;
    if (res.status !== 404 && res.status !== 503 && res.status !== 429) {
      return { res, model };
    }
  }

  const discovered = await discoverFlashModel(apiKey);
  if (discovered && !modelsToTry.includes(discovered)) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      discovered
    )}:generateContent`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(requestBody),
    });
    return { res, model: discovered };
  }

  return { res: lastRes!, model: lastModel };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = Deno.env.get("GEMINI_API_KEY");

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonResponse(
      { error: "Supabase runtime environment variables are not configured." },
      500
    );
  }

  if (!apiKey) {
    return jsonResponse(
      { error: "GEMINI_API_KEY secret is not configured on Supabase." },
      500
    );
  }

  // 1. Require a genuine logged-in user (rejects anonymous/anon-key callers)
  const user = await verifyAuthenticatedUser(req, supabaseUrl, supabaseAnonKey);
  if (!user) {
    return jsonResponse(
      {
        error: "AI 분석은 로그인 후 이용할 수 있습니다. 상단 '로그인' 버튼으로 Google 로그인해 주세요.",
        code: "AUTH_REQUIRED",
      },
      401
    );
  }

  let body: RequestPayload;
  try {
    body = (await req.json()) as RequestPayload;
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return jsonResponse({ error: "Input text is required." }, 400);
  }
  if (text.length > 3000) {
    return jsonResponse(
      { error: "Input text is too long (max 3000 characters)." },
      400
    );
  }

  const lang = body.lang === "en" ? "en" : "ko";
  const dailyLimitRaw = Number(Deno.env.get("AI_DAILY_LIMIT") || "30");
  const dailyLimit = Number.isFinite(dailyLimitRaw) && dailyLimitRaw > 0
    ? Math.min(500, Math.floor(dailyLimitRaw))
    : 30;

  // 2. Enforce server-side per-user daily rate limit
  let quota: QuotaResult;
  try {
    quota = await consumeDailyQuota(
      supabaseUrl,
      serviceRoleKey,
      user.id,
      getServerQuotaDate(),
      dailyLimit
    );
  } catch (err) {
    console.error("Quota check error:", err);
    return jsonResponse(
      { error: "Failed to check daily AI quota." },
      500
    );
  }

  if (!quota.allowed) {
    if (quota.reason === "too_fast") {
      const wait = quota.retry_after_seconds || 5;
      return jsonResponse(
        {
          error: lang === "en" ? `Please wait ${wait}s and try again.` : `${wait}초 뒤에 다시 시도해 주세요.`,
          code: "TOO_FAST",
        },
        429
      );
    }
    if (quota.reason === "global_limit") {
      return jsonResponse(
        {
          error: lang === "en"
            ? "AI analysis is busy today. Please try again tomorrow."
            : "오늘은 AI 분석 사용량이 많아 잠시 멈췄어요. 내일 다시 이용해 주세요.",
          code: "GLOBAL_LIMIT",
        },
        429
      );
    }
    const limitMsg = lang === "en"
      ? `Daily AI limit (${dailyLimit}/day) reached. Please try again tomorrow.`
      : `오늘 AI 분석 한도(${dailyLimit}회)를 모두 사용했습니다. 내일 다시 이용해 주세요.`;
    return jsonResponse(
      {
        error: limitMsg,
        code: "DAILY_LIMIT_EXCEEDED",
        quota: { used: quota.current_count, limit: dailyLimit, remaining: 0 },
      },
      429
    );
  }

  const date =
    typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
      ? body.date
      : new Date().toISOString().slice(0, 10);
  const nowTime = normalizeTime(body.nowTime, "09:00");
  const preferredModel = Deno.env.get("GEMINI_MODEL")?.trim() || undefined;

  const prompt = buildPrompt({
    text,
    date,
    lang,
    nowTime,
    existingDiary: capExistingDiary(body.existingDiary),
  });

  const responseSchema = {
    type: "OBJECT",
    properties: {
      diary: {
        type: "OBJECT",
        properties: {
          summary: { type: "STRING" },
          rawText: { type: "STRING" },
        },
        required: ["summary", "rawText"],
      },
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            category: { type: "STRING" },
            title: { type: "STRING" },
            start: { type: "STRING" },
            end: { type: "STRING" },
            done: { type: "BOOLEAN" },
            scope: { type: "STRING", enum: ["work", "personal"] },
            tone: {
              type: "STRING",
              enum: ["amber", "blue", "coral", "sage", "lavender"],
            },
          },
          required: ["category", "title", "start", "end", "done"],
        },
      },
    },
    required: ["diary", "items"],
  };

  try {
    const { res: geminiRes, model: usedModel } = await callGeminiWithFallback(
      apiKey,
      preferredModel,
      {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
          responseSchema,
        },
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      console.error("Gemini API error:", usedModel, geminiRes.status, errText);
      // 자세한 오류는 서버 로그에만 남기고 사용자에게는 짧게
      return jsonResponse(
        { error: `AI 분석에 실패했어요. 잠시 뒤 다시 시도해 주세요. (Gemini ${geminiRes.status})` },
        502
      );
    }

    const geminiData = await geminiRes.json();
    const rawContent =
      geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";

    if (!rawContent) {
      return jsonResponse({ error: "Empty response from Gemini." }, 502);
    }

    const cleaned = rawContent
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    const parsed = JSON.parse(cleaned) as {
      diary?: { summary?: string; rawText?: string };
      items?: unknown;
    };

    const summary =
      typeof parsed?.diary?.summary === "string" && parsed.diary.summary.trim()
        ? parsed.diary.summary.trim()
        : text;

    const items = sanitizeItems(parsed?.items, nowTime);

    return jsonResponse({
      diary: {
        summary,
        rawText: text,
      },
      items,
      model: usedModel,
      quota: {
        used: quota.current_count,
        limit: dailyLimit,
        remaining: quota.remaining,
      },
    });
  } catch (err) {
    console.error("parse-daily-flow error:", err);
    return jsonResponse(
      { error: "Failed to parse MeGo input." },
      500
    );
  }
});
