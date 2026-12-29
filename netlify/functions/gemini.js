// Netlify Function proxy for Gemini API with 10s-safe timeout & fallback
const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
];

async function callWithTimeout(url, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: controller.signal,
    });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, text };
  } finally {
    clearTimeout(timer);
  }
}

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
      maxOutputTokens: 1536,
      temperature: 0.25,
    };

    const queue = FALLBACK_MODELS.includes(requestedModel)
      ? [requestedModel, ...FALLBACK_MODELS.filter((m) => m !== requestedModel)]
      : [...FALLBACK_MODELS];
payload.systemInstruction = {
      parts: [{
        text: "IMPORTANT: Write ALL feedback, explanations, notes, tips, and summaries STRICTLY in Russian (на русском языке). Keep English ONLY for JSON keys, transcript, band8_sample, and quoted student words inside fixes."
      }]
    };
    const bodyStr = JSON.stringify(payload);
    let lastStatus = 503;
    let lastText = JSON.stringify({
      error: { message: "Сервер Google отвечает слишком долго. Попробуй ещё раз через пару секунд." },
    });

    for (let i = 0; i < queue.length; i++) {
      const model = queue[i];
      const timeoutMs = i === 0 ? 4000 : 4500;
      const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      try {
        const res = await callWithTimeout(upstreamUrl, bodyStr, timeoutMs);
        if (res.ok) {
          return { statusCode: res.status, headers: cors, body: res.text };
        }
        lastStatus = res.status;
        lastText = res.text;
        if (res.status !== 503 && res.status !== 429 && res.status !== 500) {
          break;
        }
      } catch (e) {
        // Timeout on attempt 1 -> immediately fall back to model 2
        continue;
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
