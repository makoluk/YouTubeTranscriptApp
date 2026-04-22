const urlInput = document.getElementById("urlInput");
const fetchBtn = document.getElementById("fetchBtn");
const copyBtn = document.getElementById("copyBtn");
const transcriptOutput = document.getElementById("transcriptOutput");
const jsonOutput = document.getElementById("jsonOutput");
const meta = document.getElementById("meta");

async function fetchTranscript() {
  const url = (urlInput.value || "").trim();

  if (!url) {
    meta.textContent = "Video URL gerekli.";
    return;
  }

  fetchBtn.disabled = true;
  copyBtn.disabled = true;
  meta.textContent = "Yukleniyor...";
  transcriptOutput.value = "";
  jsonOutput.textContent = "{}";

  try {
    const response = await fetch("/transcript", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await response.json();
    jsonOutput.textContent = JSON.stringify(data, null, 2);

    if (!response.ok || data.status !== "OK") {
      const code = data?.error?.code || data?.status || response.status;
      const message = data?.error?.message || "Bilinmeyen hata";
      meta.textContent = `Hata: ${code} - ${message}`;
      return;
    }

    transcriptOutput.value = data.transcriptText || "";
    copyBtn.disabled = !transcriptOutput.value;
    meta.textContent =
      `Durum: ${data.status} | videoId=${data.videoId} | lang=${data.lang || "-"} | source=${data.source}` +
      (data.title ? ` | title=${data.title}` : "");
  } catch (error) {
    meta.textContent = `Istek hatasi: ${error.message}`;
  } finally {
    fetchBtn.disabled = false;
  }
}

async function copyTranscript() {
  const text = transcriptOutput.value || "";
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
    meta.textContent = "Transcript panoya kopyalandi.";
  } catch (error) {
    meta.textContent = `Kopyalama hatasi: ${error.message}`;
  }
}

fetchBtn.addEventListener("click", fetchTranscript);
copyBtn.addEventListener("click", copyTranscript);
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") fetchTranscript();
});
