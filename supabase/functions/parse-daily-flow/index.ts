// Supabase Edge Function: parse-daily-flow
// Deploy path: supabase/functions/parse-daily-flow/index.ts
// Required Secret: GEMINI_API_KEY
// Optional Secret: GEMINI_MODEL (default: auto-fallback starting from gemini-3.5-flash-lite)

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
        : "Daily Flow";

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

  return `You are the AI assistant for "Daily Flow", a 24-hour time-blocking & daily journal app.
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
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
    );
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
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    return jsonResponse(
      { error: "GEMINI_API_KEY secret is not configured on Supabase." },
      500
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

  const date =
    typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
      ? body.date
      : new Date().toISOString().slice(0, 10);
  const lang = body.lang === "en" ? "en" : "ko";
  const nowTime = normalizeTime(body.nowTime, "09:00");
  const preferredModel = Deno.env.get("GEMINI_MODEL")?.trim() || undefined;

  const prompt = buildPrompt({
    text,
    date,
    lang,
    nowTime,
    existingDiary: body.existingDiary,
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
      let detail = "";
      try {
        const parsedErr = JSON.parse(errText);
        detail = parsedErr?.error?.message ? ` - ${parsedErr.error.message}` : "";
      } catch {
        // ignore parse error
      }
      return jsonResponse(
        { error: `Gemini API failed (${geminiRes.status}, ${usedModel})${detail}` },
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
    });
  } catch (err) {
    console.error("parse-daily-flow error:", err);
    return jsonResponse(
      { error: "Failed to parse daily flow input." },
      500
    );
  }
});
