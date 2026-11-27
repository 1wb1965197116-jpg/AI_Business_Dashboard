import express from "express";
import fetch from "node-fetch";
import cors from "cors";
import sqlite3 from "sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = Number(process.env.PORT || 10000);

app.disable("x-powered-by");
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",").map(v => v.trim()) : false }));
app.use(express.json({ limit: "1mb" }));

const dbPath = path.join(__dirname, "history.db");
const db = new sqlite3.Database(dbPath, error => {
  if (error) console.error("SQLite open failed:", error.message);
});
db.run(`CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prompt TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

const buckets = new Map();
function rateLimit(max = 8, windowMs = 15 * 60 * 1000) {
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || "unknown";
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) bucket = { count: 0, resetAt: now + windowMs };
    bucket.count += 1;
    buckets.set(key, bucket);
    if (bucket.count > max) return res.status(429).json({ error: "Too many AI requests. Please wait and try again." });
    next();
  };
}

app.get("/", (_req, res) => res.json({ name: "AI Business Dashboard API", status: "online" }));
app.get("/health", (_req, res) => res.status(200).json({ ok: true, database: "sqlite", service: "ai-business-dashboard" }));

app.post("/ask", rateLimit(8), async (req, res) => {
  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (!prompt) return res.status(400).json({ error: "A prompt is required" });
  if (prompt.length > 10000) return res.status(413).json({ error: "Prompt is too long" });
  if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: "OPENAI_API_KEY is not configured on the server" });

  try {
    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        max_tokens: 1500,
        messages: [{ role: "user", content: prompt }]
      })
    });
    const data = await aiRes.json();
    if (!aiRes.ok) return res.status(aiRes.status).json({ error: data?.error?.message || "AI provider request failed" });
    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply !== "string") return res.status(502).json({ error: "AI provider returned an unexpected response" });

    db.run("INSERT INTO history(prompt,response) VALUES(?,?)", [prompt, reply], err => {
      if (err) console.error("History save failed:", err.message);
    });
    res.json({ reply });
  } catch (err) {
    console.error("AI request failed:", err.message);
    res.status(502).json({ error: "AI request failed" });
  }
});

app.get("/history", (req, res) => {
  const expected = process.env.DASHBOARD_ADMIN_TOKEN || "";
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (expected.length < 32 || !token || token !== expected) {
    return res.status(401).json({ error: "Administrator authentication is required." });
  }
  db.all("SELECT * FROM history ORDER BY id DESC LIMIT 100", [], (err, rows) => {
    if (err) return res.status(500).json({ error: "Unable to read history" });
    res.json(rows);
  });
});

app.listen(PORT, "0.0.0.0", () => console.log(`AI Business Dashboard listening on ${PORT}`));
