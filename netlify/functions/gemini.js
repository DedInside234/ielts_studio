// Netlify Function proxy for Gemini API (keeps GEMINI_API_KEY secret on the server)
const ALLOWED_MODELS = new Set([
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
  "gemini-2.0-flash",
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
        error: { message: "GEMINI_API_KEY не задан в Netlify → Environment variables." },
      }),
    };
  }

  const requiredPin = (process.env.STUDENT_PIN || "").trim();
  if (requiredPin) {
    const providedPin = (
      event.headers["x-student-pin"] ||
      event.headers["X-Student-Pin"] ||
      ""
    ).trim();
    if (providedPin !== requiredPin) {
      return {
        statusCode: 401,
        headers: cors,
        body: JSON.stringify({ error: { message: "Неверный код доступа (STUDENT_PIN)." } }),
      };
    }
  }

  try {
    const parsed = JSON.parse(event.body || "{}");
    const requestedModel = String(parsed.model || "gemini-2.5-flash").trim();
    const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : "gemini-2.5-flash";
    const payload = parsed.payload;

    if (!payload || !Array.isArray(payload.contents)) {
      return {
        statusCode: 400,
        headers: cors,
        body: JSON.stringify({ error: { message: "Некорректный формат запроса (missing contents)." } }),
      };
    }

    const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(upstreamUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const text = await resp.text();
    return {
      statusCode: resp.status,
      headers: cors,
      body: text,
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: cors,
      body: JSON.stringify({ error: { message: String(err.message || err) } }),
    };
  }
};
