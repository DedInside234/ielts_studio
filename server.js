const express = require("express");
const path = require("path");
const geminiFunction = require("./netlify/functions/gemini");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const ROOT_DIR = __dirname;

app.use(express.json({ limit: "20mb" }));

// Route Netlify Function path directly to the existing handler
app.all("/.netlify/functions/gemini", async (req, res) => {
  try {
    const event = {
      httpMethod: req.method,
      headers: req.headers,
      body:
        req.method === "OPTIONS" || req.method === "GET"
          ? ""
          : JSON.stringify(req.body || {}),
    };

    const result = await geminiFunction.handler(event);
    const headers = result.headers || {};
    Object.entries(headers).forEach(([key, value]) => {
      res.setHeader(key, value);
    });
    res.status(result.statusCode || 200).send(result.body || "");
  } catch (err) {
    console.error("Gemini proxy error:", err);
    res.status(500).json({ error: { message: "Internal proxy error" } });
  }
});

// Prevent exposing server/config files from the project root
const BLOCKED_PATHS = new Set([
  "/server.js",
  "/package.json",
  "/package-lock.json",
  "/netlify.toml",
  "/metadata.json",
]);

app.use((req, res, next) => {
  const reqPath = req.path;
  if (
    BLOCKED_PATHS.has(reqPath) ||
    reqPath.startsWith("/netlify/") ||
    reqPath.startsWith("/node_modules/") ||
    /(^|\/)\./.test(reqPath)
  ) {
    return res.status(404).end();
  }
  next();
});

app.use(
  express.static(ROOT_DIR, {
    dotfiles: "ignore",
    index: "index.html",
  })
);

app.use((req, res) => {
  res.sendFile(path.join(ROOT_DIR, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`IELTS Mastery Studio listening on http://${HOST}:${PORT}`);
});
