const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { YoutubeTranscript } = require("youtube-transcript");
const { parseVttOrSrt } = require("./vttParser");

const execFileAsync = promisify(execFile);
const CACHE_TTL_MS = 10 * 60 * 1000;
const memoryCache = new Map();

function resolveYtDlpCommand() {
  const envPath = process.env.YTDLP_PATH;
  if (envPath && fsSync.existsSync(envPath)) return envPath;

  const localToolsPath = path.join(
    __dirname,
    "..",
    "tools",
    process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp"
  );
  if (fsSync.existsSync(localToolsPath)) return localToolsPath;

  if (process.platform === "win32") {
    const wingetPath = path.join(
      os.homedir(),
      "AppData",
      "Local",
      "Microsoft",
      "WinGet",
      "Packages",
      "yt-dlp.yt-dlp_Microsoft.Winget.Source_8wekyb3d8bbwe",
      "yt-dlp.exe"
    );
    if (fsSync.existsSync(wingetPath)) return wingetPath;
  }

  return "yt-dlp";
}

function nowIso() {
  return new Date().toISOString();
}

function makeCacheKey(videoId, lang) {
  return `${videoId || "unknown"}::${lang || "auto"}`;
}

function readCache(videoId, lang) {
  const key = makeCacheKey(videoId, lang);
  const item = memoryCache.get(key);
  if (!item) return null;
  if (Date.now() - item.cachedAt > CACHE_TTL_MS) {
    memoryCache.delete(key);
    return null;
  }
  return item.payload;
}

function writeCache(videoId, lang, payload) {
  memoryCache.set(makeCacheKey(videoId, lang), {
    cachedAt: Date.now(),
    payload,
  });
}

function extractVideoId(inputUrl) {
  if (!inputUrl || typeof inputUrl !== "string") return null;
  const trimmed = inputUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./, "");
  if (host === "youtube.com" || host === "m.youtube.com") {
    const v = parsed.searchParams.get("v");
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    if (parsed.pathname.startsWith("/shorts/")) {
      const id = parsed.pathname.split("/")[2];
      if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
  }
  if (host === "youtu.be") {
    const id = parsed.pathname.replace("/", "").split("/")[0];
    if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
  }
  return null;
}

function normalizeLangCandidates(requestedLang) {
  const out = [];
  if (requestedLang && typeof requestedLang === "string" && requestedLang.trim()) {
    out.push(requestedLang.trim().toLowerCase());
  }
  for (const fallback of ["tr", "en"]) {
    if (!out.includes(fallback)) out.push(fallback);
  }
  return out;
}

function isBlockedText(value) {
  const text = String(value || "").toLowerCase();
  return (
    text.includes("captcha") ||
    text.includes("unusual traffic") ||
    text.includes("verify you are human") ||
    text.includes("consent") ||
    text.includes("http error 429") ||
    text.includes("forbidden") ||
    text.includes("http error 403")
  );
}

function toBlockedError(message) {
  return {
    code: "BLOCKED",
    message: message || "Captcha/consent/rate limit detected",
  };
}

function buildResponse(base) {
  return {
    status: base.status,
    videoId: base.videoId || null,
    title: base.title || null,
    uploader: base.uploader || null,
    lang: base.lang || null,
    transcriptText: base.transcriptText || "",
    segments: Array.isArray(base.segments) ? base.segments : [],
    source: base.source || "none",
    fetchedAt: nowIso(),
    isStale: false,
    ...(base.error ? { error: base.error } : {}),
  };
}

function parseYtDlpMetadata(stdoutText) {
  const lines = String(stdoutText || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  // We print id, title, uploader in this order.
  return {
    videoId: lines[0] || null,
    title: lines[1] || null,
    uploader: lines[2] || null,
  };
}

function buildCaptionCandidatesFromDump(info, langCandidates) {
  const subtitles = info?.subtitles || {};
  const auto = info?.automatic_captions || {};
  const allKeys = Array.from(new Set([...Object.keys(subtitles), ...Object.keys(auto)]));
  const out = [];
  const seen = new Set();

  function pickPreferred(pool) {
    return pool.find((x) => x?.ext === "vtt") || pool.find((x) => x?.ext === "srt") || pool[0] || null;
  }
  function pushCandidate(lang, item) {
    if (!item?.url || seen.has(item.url)) return;
    seen.add(item.url);
    out.push({ lang, item });
  }

  for (const lang of langCandidates) {
    // 1) Exact language match.
    const exactPool = [
      ...(Array.isArray(subtitles[lang]) ? subtitles[lang] : []),
      ...(Array.isArray(auto[lang]) ? auto[lang] : []),
    ];
    const exactPreferred = pickPreferred(exactPool);
    pushCandidate(lang, exactPreferred);

    // 2) Prefix match (en -> en-US, tr -> tr-TR).
    const prefixedKeys = allKeys.filter((k) => k.toLowerCase().startsWith(`${lang.toLowerCase()}-`));
    for (const key of prefixedKeys) {
      const prefixedPool = [
        ...(Array.isArray(subtitles[key]) ? subtitles[key] : []),
        ...(Array.isArray(auto[key]) ? auto[key] : []),
      ];
      const prefixedPreferred = pickPreferred(prefixedPool);
      pushCandidate(key, prefixedPreferred);
    }
  }

  // 3) Final fallback to any automatic caption track, then manual.
  for (const key of Object.keys(auto)) {
    const preferred = pickPreferred(Array.isArray(auto[key]) ? auto[key] : []);
    pushCandidate(key, preferred);
  }
  for (const key of Object.keys(subtitles)) {
    const preferred = pickPreferred(Array.isArray(subtitles[key]) ? subtitles[key] : []);
    pushCandidate(key, preferred);
  }
  return out;
}

function pickSubtitleFile(files, videoId, langCandidates) {
  const subtitleExtRank = { srt: 1, vtt: 2 };
  const candidates = [];

  for (const file of files) {
    const ext = path.extname(file).toLowerCase().replace(".", "");
    if (!(ext in subtitleExtRank)) continue;

    const fileName = path.basename(file).toLowerCase();
    if (videoId && !fileName.includes(videoId.toLowerCase())) continue;

    let lang = null;
    for (const l of langCandidates) {
      if (fileName.includes(`.${l}.`) || fileName.endsWith(`.${l}.${ext}`)) {
        lang = l;
        break;
      }
    }

    candidates.push({
      file,
      ext,
      lang,
      rank: subtitleExtRank[ext],
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    // Prefer requested/fallback language match first, then extension quality.
    const aLangScore = a.lang ? 0 : 1;
    const bLangScore = b.lang ? 0 : 1;
    if (aLangScore !== bLangScore) return aLangScore - bLangScore;
    return a.rank - b.rank;
  });

  return candidates[0];
}

async function listFilesRecursive(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = await listFilesRecursive(full);
      out.push(...nested);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function tryYtDlpExec(cmd, args) {
  return execFileAsync(cmd, args, {
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

async function tryYtDlp({ url, langCandidates }) {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "yt-tx-"));
  const ytdlpCmd = resolveYtDlpCommand();
  try {
    const args = [
      "--skip-download",
      "--write-auto-subs",
      "--write-subs",
      "--js-runtimes",
      "node",
      "--sub-lang",
      langCandidates.join(","),
      "--sub-format",
      "vtt",
      "--paths",
      tmpRoot,
      "--output",
      "%(id)s.%(ext)s",
      "--print",
      "%(id)s",
      "--print",
      "%(title)s",
      "--print",
      "%(uploader)s",
      url,
    ];

    let stdout = "";
    let stderr = "";
    try {
      const execResult = await tryYtDlpExec(ytdlpCmd, args);
      stdout = execResult.stdout || "";
      stderr = execResult.stderr || "";
    } catch (error) {
      const allText = `${error?.stdout || ""}\n${error?.stderr || ""}\n${error?.message || ""}`;
      if (error?.code === "ENOENT") {
        return {
          ok: false,
          code: "YTDLP_NOT_FOUND",
          message: "yt-dlp binary not found",
          blocked: false,
        };
      }
      if (isBlockedText(allText)) {
        return {
          ok: false,
          code: "BLOCKED",
          message: "yt-dlp detected blocked/captcha/consent/429/403",
          blocked: true,
        };
      }
      return {
        ok: false,
        code: "YTDLP_EXEC_ERROR",
        message: String(error?.message || "yt-dlp execution failed"),
        blocked: false,
      };
    }

    if (isBlockedText(`${stdout}\n${stderr}`)) {
      return {
        ok: false,
        code: "BLOCKED",
        message: "yt-dlp output indicates blocked/captcha/consent/429/403",
        blocked: true,
      };
    }

    const meta = parseYtDlpMetadata(stdout);
    const videoId = meta.videoId || extractVideoId(url);
    const allFiles = await listFilesRecursive(tmpRoot);
    const picked = pickSubtitleFile(allFiles, videoId, langCandidates);

    if (!picked) {
      // Fallback: use yt-dlp JSON caption URLs directly when files are not emitted.
      try {
        const dump = await tryYtDlpExec(ytdlpCmd, ["--skip-download", "--dump-json", "--js-runtimes", "node", url]);
        const info = JSON.parse(String(dump.stdout || "{}"));
        const candidates = buildCaptionCandidatesFromDump(info, langCandidates);
        let blockedCount = 0;
        for (const selected of candidates) {
          const captionResp = await fetch(selected.item.url, {
            headers: { "User-Agent": "Mozilla/5.0" },
          });
          if (captionResp.status === 403 || captionResp.status === 429) {
            blockedCount += 1;
            continue;
          }
          if (captionResp.ok) {
            const body = await captionResp.text();
            const segments = parseVttOrSrt(body);
            if (segments.length > 0) {
              return {
                ok: true,
                hasTranscript: true,
                videoId: info.id || videoId,
                title: info.title || meta.title,
                uploader: info.uploader || meta.uploader,
                lang: selected.lang,
                segments,
                transcriptText: segments.map((s) => s.text).join(" ").trim(),
                source: "yt-dlp",
              };
            }
          }
        }
        if (candidates.length > 0 && blockedCount === candidates.length) {
          return {
            ok: false,
            code: "BLOCKED",
            message: "All caption tracks returned 403/429",
            blocked: true,
          };
        }
      } catch {
        // Ignore dump-json fallback errors and continue as NO_TRANSCRIPT.
      }

      return {
        ok: true,
        hasTranscript: false,
        videoId,
        title: meta.title,
        uploader: meta.uploader,
        lang: null,
      };
    }

    const content = await fs.readFile(picked.file, "utf8");
    const segments = parseVttOrSrt(content);
    if (segments.length === 0) {
      return {
        ok: true,
        hasTranscript: false,
        videoId,
        title: meta.title,
        uploader: meta.uploader,
        lang: picked.lang,
      };
    }

    return {
      ok: true,
      hasTranscript: true,
      videoId,
      title: meta.title,
      uploader: meta.uploader,
      lang: picked.lang || langCandidates[0] || null,
      segments,
      transcriptText: segments.map((s) => s.text).join(" ").trim(),
      source: "yt-dlp",
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

function mapNpmError(error) {
  const text = String(error?.message || "");
  const lower = text.toLowerCase();
  if (isBlockedText(lower)) {
    return {
      status: "BLOCKED",
      error: toBlockedError(text),
    };
  }
  if (
    lower.includes("no transcripts are available") ||
    lower.includes("transcript is disabled") ||
    lower.includes("subtitles are disabled") ||
    lower.includes("not available")
  ) {
    return {
      status: "NO_TRANSCRIPT",
      error: {
        code: "NO_TRANSCRIPT",
        message: text || "Transcript not available",
      },
    };
  }
  return {
    status: "FAILED",
    error: {
      code: "NPM_TRANSCRIPT_ERROR",
      message: text || "youtube-transcript failed",
    },
  };
}

async function tryNpmTranscript({ url, langCandidates, fallbackMeta }) {
  const videoId = extractVideoId(url);
  for (const lang of langCandidates) {
    try {
      const rows = await YoutubeTranscript.fetchTranscript(videoId || url, { lang });
      const segments = (rows || [])
        .map((r) => ({
          start: Number(r.offset ?? r.start ?? 0) || 0,
          duration: Number(r.duration ?? 0) || 0,
          text: String(r.text || "").trim(),
        }))
        .filter((s) => s.text);

      if (segments.length === 0) {
        continue;
      }

      return buildResponse({
        status: "OK",
        videoId,
        title: fallbackMeta?.title || null,
        uploader: fallbackMeta?.uploader || null,
        lang,
        transcriptText: segments.map((s) => s.text).join(" ").trim(),
        segments,
        source: "npm",
      });
    } catch (error) {
      const mapped = mapNpmError(error);
      if (mapped.status === "BLOCKED") {
        return buildResponse({
          status: "BLOCKED",
          videoId,
          title: fallbackMeta?.title || null,
          uploader: fallbackMeta?.uploader || null,
          lang,
          source: "npm",
          error: mapped.error,
        });
      }
      // Continue trying next lang only for NO_TRANSCRIPT.
      if (mapped.status === "FAILED") {
        return buildResponse({
          status: "FAILED",
          videoId,
          title: fallbackMeta?.title || null,
          uploader: fallbackMeta?.uploader || null,
          lang,
          source: "npm",
          error: mapped.error,
        });
      }
    }
  }

  return buildResponse({
    status: "NO_TRANSCRIPT",
    videoId,
    title: fallbackMeta?.title || null,
    uploader: fallbackMeta?.uploader || null,
    lang: null,
    source: "npm",
    error: {
      code: "NO_TRANSCRIPT",
      message: "Transcript not found in requested languages",
    },
  });
}

async function getTranscript({ url, lang }) {
  const videoId = extractVideoId(url);
  if (!videoId) {
    return buildResponse({
      status: "FAILED",
      videoId: null,
      title: null,
      uploader: null,
      lang: lang || null,
      source: "none",
      error: {
        code: "INVALID_URL",
        message: "Invalid YouTube URL or video id",
      },
    });
  }

  const cacheHit = readCache(videoId, lang || "auto");
  if (cacheHit) {
    return { ...cacheHit, source: `${cacheHit.source}:cache`, isStale: false };
  }

  const langCandidates = normalizeLangCandidates(lang);
  const ytDlp = await tryYtDlp({ url, langCandidates });

  // A) yt-dlp first, and BLOCKED should short-circuit.
  if (!ytDlp.ok) {
    if (ytDlp.blocked) {
      const blockedResp = buildResponse({
        status: "BLOCKED",
        videoId,
        title: null,
        uploader: null,
        lang: null,
        source: "yt-dlp",
        error: toBlockedError(ytDlp.message),
      });
      writeCache(videoId, lang || "auto", blockedResp);
      return blockedResp;
    }

    // B) yt-dlp failed (not found/execution error) => npm fallback.
    const npmResp = await tryNpmTranscript({ url, langCandidates, fallbackMeta: null });
    if (npmResp.status === "FAILED") {
      const failed = buildResponse({
        status: "FAILED",
        videoId,
        title: null,
        uploader: null,
        lang: null,
        source: "none",
        error: {
          code: npmResp.error?.code || ytDlp.code || "FAILED",
          message: npmResp.error?.message || ytDlp.message || "All strategies failed",
        },
      });
      writeCache(videoId, lang || "auto", failed);
      return failed;
    }
    writeCache(videoId, lang || "auto", npmResp);
    return npmResp;
  }

  if (!ytDlp.hasTranscript) {
    const noTranscript = buildResponse({
      status: "NO_TRANSCRIPT",
      videoId: ytDlp.videoId || videoId,
      title: ytDlp.title || null,
      uploader: ytDlp.uploader || null,
      lang: ytDlp.lang || null,
      source: "yt-dlp",
      error: {
        code: "NO_TRANSCRIPT",
        message: "Subtitle file not found or empty",
      },
    });
    writeCache(videoId, lang || "auto", noTranscript);
    return noTranscript;
  }

  const ok = buildResponse({
    status: "OK",
    videoId: ytDlp.videoId || videoId,
    title: ytDlp.title || null,
    uploader: ytDlp.uploader || null,
    lang: ytDlp.lang || null,
    transcriptText: ytDlp.transcriptText,
    segments: ytDlp.segments,
    source: "yt-dlp",
  });
  writeCache(videoId, lang || "auto", ok);
  return ok;
}

module.exports = {
  getTranscript,
};
