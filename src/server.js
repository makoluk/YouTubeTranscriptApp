const path = require("path");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { getTranscript } = require("./transcriptService");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "1mb" }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: "RATE_LIMITED",
    error: { reason: "Too many requests. Try again in a minute." },
  },
});

app.use("/transcript", limiter);
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "youtube-transcript-app",
    now: new Date().toISOString(),
  });
});

app.post("/transcript", async (req, res) => {
  const start = Date.now();
  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown";
  const { url, lang } = req.body || {};

  try {
    const result = await getTranscript({ url, lang });
    const elapsedMs = Date.now() - start;
    console.log(
      `[POST /transcript] ip=${ip} status=${result.status} videoId=${result.videoId || "-"} lang=${
        result.lang || "-"
      } source=${result.source} elapsedMs=${elapsedMs}`
    );

    if (result.status === "BLOCKED") {
      return res.status(403).json(result);
    }
    if (result.status === "NO_TRANSCRIPT") {
      return res.status(404).json(result);
    }
    if (result.status === "FAILED") {
      return res.status(502).json(result);
    }
    if (result.status !== "OK") {
      return res.status(500).json(result);
    }

    return res.json(result);
  } catch (error) {
    const elapsedMs = Date.now() - start;
    console.error(`[POST /transcript] ip=${ip} status=ERROR elapsedMs=${elapsedMs} error=${error.message}`);
    return res.status(500).json({
      status: "ERROR",
      error: { reason: "Internal server error" },
      fetchedAt: new Date().toISOString(),
    });
  }
});

app.listen(PORT, () => {
  console.log(`[server] Listening on http://localhost:${PORT}`);
});
