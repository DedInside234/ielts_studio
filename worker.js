const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const ALLOWED_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Student-Pin",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: CORS_HEADERS,
  });
}

async function handleGeminiProxy(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: { message: "Method not allowed" } }, 405);
  }

  const requiredPin = String(env.STUDENT_PIN || "").trim();
  if (requiredPin) {
    const providedPin = String(request.headers.get("x-student-pin") || "").trim();
    if (providedPin !== requiredPin) {
      return jsonResponse({ error: { message: "Введите корректный код класса." } }, 401);
    }
  }

  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return jsonResponse(
      { error: { message: "GEMINI_API_KEY не задан в Cloudflare → Variables and Secrets." } },
      500
    );
  }

  let parsed;
  try {
    parsed = await request.json();
  } catch {
    return jsonResponse({ error: { message: "Некорректный JSON в запросе." } }, 400);
  }

  const requestedModel = String(parsed.model || DEFAULT_MODEL).trim();
  const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_MODEL;
  const payload = parsed.payload;

  if (!payload || !Array.isArray(payload.contents)) {
    return jsonResponse(
      { error: { message: "Некорректный формат запроса (missing contents)." } },
      400
    );
  }

  payload.systemInstruction = {
    parts: [
      {
        text: "You are a strict, thorough Senior IELTS Examiner. Write ALL feedback, notes, explanations, tips, and summaries STRICTLY in Russian (на русском языке). Give specific, concrete, actionable critiques (cite exact phrases from the student's answer and explain why they lose marks and how to reach Band 8.0). Provide at least 4–6 concrete 'Было -> Стало' fixes in fixes_ru. Keep English ONLY for JSON keys, transcript, band8_sample, and quoted student words.",
      },
    ],
  };

  payload.generationConfig = {
    ...(payload.generationConfig || {}),
    responseMimeType: "application/json",
    maxOutputTokens: 4096,
    temperature: 0.25,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);

  try {
    const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(upstreamUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const text = await resp.text();
    return new Response(text, { status: resp.status, headers: CORS_HEADERS });
  } catch (err) {
    if (err && err.name === "AbortError") {
      return jsonResponse(
        { error: { message: "Запрос превысил 35 сек — попробуй ещё раз." } },
        504
      );
    }
    return jsonResponse(
      { error: { message: err && err.message ? err.message : "Ошибка соединения с сервером проверки." } },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/.netlify/functions/gemini" || url.pathname === "/api/gemini") {
      return handleGeminiProxy(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
