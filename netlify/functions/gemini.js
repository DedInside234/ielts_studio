// Netlify Function proxy for Gemini API — fast rich Russian feedback
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const ALLOWED_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
]);

exports.handler = async (event) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, X-Student-Pin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: cors, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: cors,
      body: JSON.stringify({ error: { message: "Method not allowed" } }),
    };
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return {
      statusCode: 500,
      headers: cors,
      body: JSON.stringify({
        error: { message: "GEMINI_API_KEY не задан в Netlify → Keys." },
      }),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const parsed = JSON.parse(event.body || "{}");
    const requestedModel = String(parsed.model || DEFAULT_MODEL).trim();
    const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_MODEL;
    const payload = parsed.payload;

    if (!payload || !Array.isArray(payload.contents)) {
      return {
        statusCode: 400,
        headers: cors,
        body: JSON.stringify({ error: { message: "Некорректный формат запроса (missing contents)." } }),
      };
    }

    payload.systemInstruction = {
      parts: [{
        text: "You are a strict, thorough Senior IELTS Examiner. Write ALL feedback, notes, explanations, tips, and summaries STRICTLY in Russian (на русском языке). Give specific, concrete, actionable critiques (cite exact phrases from the student's answer and explain why they lose marks and how to reach Band 8.0). Provide at least 4–6 concrete 'Было -> Стало' fixes in fixes_ru. Keep English ONLY for JSON keys, transcript, band8_sample, and quoted student words."
      }]
    };

    payload.generationConfig = {
      ...(payload.generationConfig || {}),
      responseMimeType: "application/json",
      maxOutputTokens: 2048,
      temperature: 0.25,
    };

    const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(upstreamUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const text = await resp.text();
    return { statusCode: resp.status, headers: cors, body: text };
  } catch (err) {
    return {
      statusCode: 504,
      headers: cors,
      body: JSON.stringify({
        error: { message: "Запрос превысил 9 сек — нажми кнопку ещё раз." },
      }),
    };
  } finally {
    clearTimeout(timer);
  }
};
