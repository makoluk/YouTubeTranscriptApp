function parseTimeToSeconds(raw) {
  const value = String(raw || "").trim().replace(",", ".");
  const parts = value.split(":");
  if (parts.length < 2 || parts.length > 3) return null;

  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => Number.isNaN(n))) return null;

  if (parts.length === 3) {
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }
  return nums[0] * 60 + nums[1];
}

function normalizeText(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function parseCueBlock(lines) {
  const cueLineIndex = lines.findIndex((line) => line.includes("-->"));
  if (cueLineIndex === -1) return null;

  const [startRaw, endRaw] = lines[cueLineIndex].split("-->").map((v) => v.trim().split(" ")[0]);
  const start = parseTimeToSeconds(startRaw);
  const end = parseTimeToSeconds(endRaw);
  if (start == null || end == null || end < start) return null;

  const text = normalizeText(lines.slice(cueLineIndex + 1).join(" "));
  if (!text) return null;

  return {
    start,
    duration: Math.max(0, end - start),
    text,
  };
}

function parseVttOrSrt(content) {
  const blocks = String(content || "")
    .replace(/\r/g, "")
    .split(/\n\s*\n/g)
    .map((b) => b.split("\n").map((line) => line.trim()))
    .filter((arr) => arr.length > 0);

  const segments = [];
  for (const block of blocks) {
    const cue = parseCueBlock(block);
    if (cue) segments.push(cue);
  }
  return segments;
}

module.exports = {
  parseVttOrSrt,
};
