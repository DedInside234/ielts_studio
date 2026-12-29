// Netlify Function proxy for Gemini API with automatic fallback on 503/429
const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
];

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

  try {
    const parsed = JSON.parse(event.body || "{}");
    const requestedModel = String(parsed.model || "").trim();
    const payload = parsed.payload;

    if (!payload || !Array.isArray(payload.contents)) {
      return {
        statusCode: 400,
        headers: cors,
        body: JSON.stringify({ error: { message: "Некорректный формат запроса (missing contents)." } }),
      };
    }

    payload.generationConfig = {
      ...(payload.generationConfig || {}),
      responseMimeType: "application/json",
      maxOutputTokens: 2048,
      temperature: 0.25,
    };

    // Put requested model first if it's in our allowed list
    const queue = FALLBACK_MODELS.includes(requestedModel)
      ? [requestedModel, ...FALLBACK_MODELS.filter((m) => m !== requestedModel)]
      : [...FALLBACK_MODELS];

    let lastStatus = 500;
    let lastText = JSON.stringify({ error: { message: "Все модели временно недоступны." } });

    for (const model of queue) {
      const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(upstreamUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const text = await resp.text();
      if (resp.ok) {
        return { statusCode: resp.status, headers: cors, body: text };
      }
      lastStatus = resp.status;
      lastText = text;
      // Retry next model only on temporary overload/rate-limit
      if (resp.status !== 503 && resp.status !== 429 && resp.status !== 500) {
        break;
      }
    }

    return { statusCode: lastStatus, headers: cors, body: lastText };
  } catch (err) {
    return {
      statusCode: 500,
      headers: cors,
      body: JSON.stringify({ error: { message: String(err.message || err) } }),
    };
  }
};
