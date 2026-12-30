const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const TTS_MODEL = "gemini-3.8-flash-lite-tts";
const TTS_WORD_RE = /^[A-Za-z0-9\s'’\-.,!?\/]+$/;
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

const TTS_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Student-Pin",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function pinsEqual(a, b) {
  const sA = String(a || "");
  const sB = String(b || "");
  if (sA.length !== sB.length) return false;
  let diff = 0;
  for (let i = 0; i < sA.length; i++) {
    diff |= sA.charCodeAt(i) ^ sB.charCodeAt(i);
  }
  return diff === 0;
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function ensureWavBytes(bytes, sampleRate = 24000) {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46    // F
  ) {
    return { wavBytes: bytes, wrapped: false };
  }
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = bytes.length;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  wav.set(bytes, 44);
  return { wavBytes: wav, wrapped: true };
}

function wavResponse(wavBytes, cacheStatus) {
  return new Response(wavBytes, {
    status: 200,
    headers: {
      ...TTS_CORS_HEADERS,
      "Content-Type": "audio/wav",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-TTS-Cache": cacheStatus,
    },
  });
}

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

async function handleTts(request, env, url) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: TTS_CORS_HEADERS });
  }
  if (request.method !== "GET") {
    return jsonResponse({ error: { message: "Method not allowed" } }, 405);
  }

  const requiredPin = String(env.STUDENT_PIN || "").trim();
  if (requiredPin) {
    const providedPin = String(
      request.headers.get("x-student-pin") || url.searchParams.get("pin") || ""
    ).trim();
    if (!pinsEqual(providedPin, requiredPin)) {
      return jsonResponse({ error: { message: "Введите корректный код класса." } }, 401);
    }
  }

  const rawWord = String(url.searchParams.get("word") || "")
    .trim()
    .replace(/\s+/g, " ");
  if (rawWord.length < 1 || rawWord.length > 80 || !TTS_WORD_RE.test(rawWord)) {
    return jsonResponse({ error: { message: "Некорректное слово или фраза." } }, 400);
  }

  const accent = String(url.searchParams.get("accent") || "UK").trim().toUpperCase() === "US" ? "US" : "UK";
  const langCode = accent === "US" ? "en-US" : "en-GB";
  const voiceName = accent === "US" ? "Aoede" : "Kore";
  const cacheKey = `${accent}:${rawWord.toLowerCase()}`;

  if (env.TTS_DB) {
    try {
      const row = await env.TTS_DB.prepare(
        "SELECT audio_b64 FROM tts_cache WHERE cache_key = ?1"
      )
        .bind(cacheKey)
        .first();
      if (row && row.audio_b64) {
        const { wavBytes } = ensureWavBytes(base64ToBytes(row.audio_b64), 24000);
        return wavResponse(wavBytes, "HIT");
      }
    } catch {
      // Proceed to upstream TTS if D1 read fails
    }
  }

  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return jsonResponse(
      { error: { message: "GEMINI_API_KEY не задан в Cloudflare → Variables and Secrets." } },
      500
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);

  try {
    const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TTS_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(upstreamUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: rawWord }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
            languageCode: langCode,
          },
        },
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      return new Response(errText || JSON.stringify({ error: { message: `HTTP ${resp.status}` } }), {
        status: resp.status,
        headers: CORS_HEADERS,
      });
    }

    const data = await resp.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    let audioB64 = "";
    for (const p of parts) {
      const d = p?.inlineData?.data || p?.inline_data?.data;
      if (d) {
        audioB64 = d;
        break;
      }
    }
    if (!audioB64) {
      return jsonResponse({ error: { message: "Не удалось получить аудио." } }, 502);
    }

    const { wavBytes, wrapped } = ensureWavBytes(base64ToBytes(audioB64), 24000);
    const normalizedB64 = wrapped ? bytesToBase64(wavBytes) : audioB64;

    if (env.TTS_DB) {
      try {
        await env.TTS_DB.prepare(
          "INSERT OR IGNORE INTO tts_cache (cache_key, audio_b64, created_at) VALUES (?1, ?2, ?3)"
        )
          .bind(cacheKey, normalizedB64, Date.now())
          .run();
      } catch {
        // Ignore cache write errors so audio still returns
      }
    }

    return wavResponse(wavBytes, "MISS");
  } catch (err) {
    if (err && err.name === "AbortError") {
      return jsonResponse({ error: { message: "Превышено время ожидания озвучки." } }, 504);
    }
    return jsonResponse(
      { error: { message: err && err.message ? err.message : "Ошибка озвучки." } },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/tts") {
      return handleTts(request, env, url);
    }
    if (url.pathname === "/.netlify/functions/gemini" || url.pathname === "/api/gemini") {
      return handleGeminiProxy(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
