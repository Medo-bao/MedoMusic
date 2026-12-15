// Shares renderer.js state, like the other renderer feature scripts.
const manualLyricDialog = document.querySelector("#lyric-search-dialog");
const manualLyricForm = document.querySelector("#lyric-search-form");
const manualLyricResults = document.querySelector("#lyric-search-results");
const manualLyricPreview = document.querySelector("#lyric-search-preview");
const manualLyricStatus = document.querySelector("#lyric-search-status");
const manualLyricApply = document.querySelector("#lyric-search-apply");
const manualLyricReset = document.querySelector("#lyric-search-reset");
const manualLyricSubmit = document.querySelector("#lyric-search-submit");
const manualLyricProvider = document.querySelector("#lyric-search-provider");
const manualLyricSearchAll = document.querySelector("#lyric-search-all");
const calibrationOutput = document.querySelector("#lyric-offset-value");
const calibrationLine = document.querySelector("#lyric-calibration-line");
const calibrationError = document.querySelector("#lyric-calibration-error");
const calibrationActions = document.querySelector(".lyric-calibration-actions");
const maximumLyricOffsetMs = 60000;
const lyricOffsets = new Map(Object.entries(loadJson("medo.lyricOffsets", {})));
let manualLyricsTrackId = null;
let manualLyricsGeneration = 0;
let manualLyricsCandidateKey = null;
let manualLyricsPreviewResult = null;
let manualLyricsSelectionPending = false;

function lyricOffsetMs(track) {
  const value = Number(lyricOffsets.get(normalizedWindowsPath(track?.path || track?.id)));
  return Number.isFinite(value) && Math.abs(value) <= maximumLyricOffsetMs ? value : 0;
}

function renderLyricCalibration(track, lyrics) {
  if (!manualLyricDialog.open || track?.id !== manualLyricsTrackId) return;
  const available = Boolean(lyrics?.synced && lyrics.lines.length);
  const offset = lyricOffsetMs(track);
  const offsetText = offset ? `${offset > 0 ? "提前" : "延后"} ${(Math.abs(offset) / 1000).toFixed(1)} 秒` : "已对齐原时间";
  const value = available ? offsetText : "";
  if (calibrationOutput.value !== value) calibrationOutput.value = value;
  for (const button of calibrationActions.children) {
    const step = Number(button.dataset.lyricStep);
    button.disabled = !available || (step ? Math.abs(offset + step) > maximumLyricOffsetMs : offset === 0);
  }
  if (!available) calibrationLine.textContent = lyrics ? "使用带时间轴的歌词后即可校准" : "正在读取当前歌曲的歌词…";
}

function renderLyricCalibrationLine(track, line) {
  if (!manualLyricDialog.open || track.id !== manualLyricsTrackId) return;
  const text = line ? `正在播放 · ${line.text}` : "等待第一句歌词…";
  if (calibrationLine.textContent !== text) calibrationLine.textContent = text;
}

calibrationActions.addEventListener("click", event => {
  const button = event.target.closest("[data-lyric-step]");
  const track = tracks[currentIndex];
  if (!manualLyricDialog.open || !track || track.id !== manualLyricsTrackId || !button || button.disabled) return;
  const lyrics = lyricsCache.get(track.id);
  if (!lyrics?.synced || !lyrics.lines.length) return;
  const key = normalizedWindowsPath(track.path || track.id);
  const step = Number(button.dataset.lyricStep);
  const offset = step ? lyricOffsetMs(track) + step : 0;
  const nextOffsets = Object.fromEntries(lyricOffsets);
  if (offset) nextOffsets[key] = offset;
  else delete nextOffsets[key];
  try {
    writeStoredValue("medo.lyricOffsets", JSON.stringify(nextOffsets));
  } catch {
    calibrationError.hidden = false;
    return;
  }
  calibrationError.hidden = true;
  if (offset) lyricOffsets.set(key, offset);
  else lyricOffsets.delete(key);
  renderLyricCalibration(track, lyrics);
  updateLyricsAtTime();
});

function closeManualLyricSearch() {
  manualLyricsGeneration++;
  manualLyricsTrackId = null;
  manualLyricsCandidateKey = null;
  manualLyricsPreviewResult = null;
  window.medo.cancelManualLyrics();
  if (manualLyricDialog.open) manualLyricDialog.close();
}

function openManualLyricSearch() {
  const track = tracks[currentIndex];
  if (!track) return;
  closeManualLyricSearch();
  manualLyricsTrackId = track.id;
  document.querySelector("#lyric-search-target").textContent = `为「${track.title || "当前歌曲"}」选择或校准歌词`;
  document.querySelector("#lyric-search-title").value = track.title || "";
  document.querySelector("#lyric-search-artist").value = track.artist === "未知艺术家" ? "" : track.artist || "";
  const remembered = lyricsCache.get(track.id);
  manualLyricProvider.value = remembered?.manual ? remembered.source.split("-")[0] : "auto";
  manualLyricSearchAll.hidden = false;
  manualLyricResults.replaceChildren();
  manualLyricPreview.textContent = "选择左侧结果预览歌词";
  document.querySelector("#lyric-preview-kind").textContent = "";
  manualLyricStatus.textContent = "输入歌名，搜索后选择结果预览";
  manualLyricApply.disabled = true;
  manualLyricReset.disabled = manualLyricsSelectionPending || !lyricsCache.get(track.id)?.manual;
  manualLyricSubmit.disabled = false;
  manualLyricSubmit.textContent = "搜索";
  calibrationError.hidden = true;
  manualLyricDialog.showModal();
  renderLyricCalibration(track, remembered);
  updateLyricsAtTime();
  runManualLyricSearch({ initial: true });
}

const manualLyricProviderNames = { qq: "QQ 音乐", netease: "网易云音乐", lrclib: "LRCLIB" };

function describeManualLyricSources(provider, { candidates, failedSources, titleOnlySources }) {
  const counts = new Map();
  for (const candidate of candidates) counts.set(candidate.provider, (counts.get(candidate.provider) || 0) + 1);
  const sources = provider === "all" ? Object.keys(manualLyricProviderNames) : [provider];
  return sources.map(source => {
    const name = manualLyricProviderNames[source];
    if (failedSources.includes(source)) return `${name} 暂不可用`;
    const count = counts.get(source);
    if (!count) return `${name} 无结果`;
    return `${name} ${count} 条${titleOnlySources.includes(source) ? "（仅按歌名）" : ""}`;
  }).join(" · ");
}

async function previewManualLyric(candidate, button) {
  const generation = ++manualLyricsGeneration;
  manualLyricsCandidateKey = candidate.key;
  manualLyricsPreviewResult = null;
  manualLyricApply.disabled = true;
  for (const item of manualLyricResults.children) item.setAttribute("aria-selected", String(item === button));
  manualLyricPreview.textContent = "正在获取歌词…";
  document.querySelector("#lyric-preview-kind").textContent = "";
  try {
    const result = await window.medo.previewLyricsCandidate(candidate.key);
    if (generation !== manualLyricsGeneration || !manualLyricDialog.open) return;
    if (result?.cancelled) return;
    if (result?.error || !result?.text) {
      manualLyricPreview.textContent = result?.error === "no-lyrics" ? "这条结果没有可用歌词，请选择其他版本" : "歌词获取失败，请重试或选择其他结果";
      return;
    }
    const parsed = parseLyrics(result.text, candidate.duration || tracks[currentIndex]?.duration);
    manualLyricPreview.textContent = parsed.lines.map(line => line.text).join("\n") || "这条结果没有可用歌词";
    document.querySelector("#lyric-preview-kind").textContent = ({word:"逐字歌词",mixed:"混合歌词",line:"逐行歌词",plain:"纯文本歌词"})[parsed.level] || "歌词";
    manualLyricsPreviewResult = parsed.lines.length ? result : null;
    manualLyricApply.disabled = manualLyricsSelectionPending || !manualLyricsPreviewResult;
  } catch {
    if (generation === manualLyricsGeneration) manualLyricPreview.textContent = "歌词获取失败，请重试";
  }
}

async function runManualLyricSearch({ initial = false } = {}) {
  const track = tracks[currentIndex];
  if (!track || track.id !== manualLyricsTrackId) return;
  const title = document.querySelector("#lyric-search-title").value.trim();
  if (!title) return;
  const generation = ++manualLyricsGeneration;
  manualLyricsCandidateKey = null;
  manualLyricsPreviewResult = null;
  manualLyricApply.disabled = true;
  manualLyricSubmit.disabled = true;
  manualLyricSubmit.textContent = "搜索中…";
  manualLyricResults.replaceChildren();
  manualLyricPreview.textContent = "选择左侧结果预览歌词";
  document.querySelector("#lyric-preview-kind").textContent = "";
  const provider = manualLyricProvider.value;
  manualLyricStatus.textContent = provider === "all" ? "正在查询 QQ 音乐、网易云音乐和 LRCLIB…" : "正在搜索网络歌词…";
  let preferredCandidate = null, preferredButton = null;
  try {
    if (initial && (!track.metadataLoaded || !track.duration)) {
      const previousArtist = document.querySelector("#lyric-search-artist").value;
      await loadMetadata(track);
      if (generation !== manualLyricsGeneration || !manualLyricDialog.open) return;
      if (document.querySelector("#lyric-search-title").value.trim() === title) document.querySelector("#lyric-search-title").value = track.title || title;
      if (document.querySelector("#lyric-search-artist").value === previousArtist) document.querySelector("#lyric-search-artist").value = track.artist === "未知艺术家" ? "" : track.artist || "";
    }
    const result = await window.medo.searchLyricsCandidates({
      title: document.querySelector("#lyric-search-title").value.trim(),
      artist: document.querySelector("#lyric-search-artist").value.trim(),
      album: track.album || "", duration: track.duration || 0,
      provider, initial, filePath: track.path, requireWordTiming: wordLyricsEnabled });
    if (generation !== manualLyricsGeneration || !manualLyricDialog.open || result?.cancelled) return;
    const candidates = result?.candidates || [];
    const fragment = document.createDocumentFragment();
    for (const candidate of candidates) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "lyric-search-result";
      button.setAttribute("role", "option"); button.setAttribute("aria-selected", "false");
      const title = document.createElement("strong"), artist = document.createElement("span"), detail = document.createElement("span");
      title.textContent = candidate.title;
      title.title = title.textContent;
      artist.className = "lyric-result-credits";
      artist.textContent = [candidate.artist, candidate.album].filter(Boolean).join(" · ") || "歌曲信息未提供";
      artist.title = artist.textContent;
      detail.className = "lyric-result-source";
      detail.textContent = [manualLyricProviderNames[candidate.provider], candidate.duration ? formatTime(candidate.duration) : ""].filter(Boolean).join(" · ");
      button.append(title, artist, detail);
      button.addEventListener("click", () => previewManualLyric(candidate, button));
      fragment.append(button);
      if (candidate.key === result.preferredKey) { preferredCandidate = candidate; preferredButton = button; }
    }
    manualLyricResults.append(fragment);
    if (initial && result.provider && manualLyricProvider.value === provider) {
      manualLyricProvider.value = result.provider;
    }
    if (result.remembered) {
      manualLyricReset.disabled = manualLyricsSelectionPending;
      manualLyricStatus.textContent = `已记住 ${manualLyricProviderNames[result.provider]} 的歌词，可重新搜索或恢复自动匹配`;
    } else if (result.error) {
      manualLyricStatus.textContent = "搜索失败，请检查网络后重试";
    } else if (provider === "auto") {
      manualLyricStatus.textContent = candidates.length ? "自动匹配找到 1 条结果" : "自动匹配无结果，可调整歌名、歌手或查询全部来源";
    } else {
      manualLyricStatus.textContent = describeManualLyricSources(provider, result);
    }
  } catch {
    if (generation === manualLyricsGeneration) manualLyricStatus.textContent = "搜索失败，请检查网络后重试";
  } finally {
    if (generation === manualLyricsGeneration && manualLyricDialog.open) { manualLyricSubmit.disabled = false; manualLyricSubmit.textContent = "搜索"; }
  }
  if (generation === manualLyricsGeneration && preferredCandidate) await previewManualLyric(preferredCandidate, preferredButton);
}

manualLyricForm.addEventListener("submit", event => { event.preventDefault(); runManualLyricSearch(); });
manualLyricProvider.addEventListener("change", () => {
  manualLyricSearchAll.hidden = manualLyricProvider.value === "all";
});
manualLyricSearchAll.addEventListener("click", () => {
  manualLyricProvider.value = "all";
  manualLyricSearchAll.hidden = true;
  manualLyricProvider.focus({ preventScroll: true });
  manualLyricForm.requestSubmit();
});

manualLyricApply.addEventListener("click", async () => {
  const track = tracks[currentIndex];
  if (!track || track.id !== manualLyricsTrackId || !manualLyricsPreviewResult || manualLyricApply.disabled || manualLyricsSelectionPending) return;
  manualLyricsSelectionPending = true;
  manualLyricApply.disabled = true;
  manualLyricReset.disabled = true;
  try {
    const result = await window.medo.applyLyricsCandidate({ filePath: track.path, key: manualLyricsCandidateKey });
    if (result?.error || !result?.text) {
      if (manualLyricDialog.open && manualLyricsTrackId === track.id) manualLyricStatus.textContent = "歌词保存失败，请重试";
      return;
    }
    lyricsCache.delete(track.id);
    if (tracks[currentIndex]?.id !== track.id) return;
    cancelPendingLyrics();
    storeTrackLyrics(track, result, parseLyrics(result.text, track.duration), wordLyricsEnabled);
    renderedLyricsState = null; activeLyricIndex = null;
    sendLyricsWindowState({title:track.title,artist:track.artist,album:track.album,noLyrics:false,playing:!audio.paused});
    if (currentView === "player") renderLyrics(track);
    updateLyricsAtTime();
    showActionFeedback("已使用所选歌词，并为这首歌曲记住选择");
  } catch {
    if (manualLyricDialog.open && manualLyricsTrackId === track.id) manualLyricStatus.textContent = "歌词保存失败，请重试";
  } finally {
    manualLyricsSelectionPending = false;
    if (manualLyricDialog.open) {
      manualLyricApply.disabled = !manualLyricsPreviewResult;
      manualLyricReset.disabled = !lyricsCache.get(manualLyricsTrackId)?.manual;
    }
  }
});

manualLyricReset.addEventListener("click", async () => {
  const track = tracks[currentIndex];
  if (!track || track.id !== manualLyricsTrackId || manualLyricsSelectionPending) return;
  manualLyricsSelectionPending = true;
  manualLyricReset.disabled = true;
  manualLyricApply.disabled = true;
  try {
    const result = await window.medo.clearLyricsSelection(track.path);
    if (!result?.ok) throw new Error("selection-not-cleared");
    // A completed storage change belongs to the song, not the preview request.
    // Invalidate it even if the user previewed another result or changed songs.
    lyricsCache.delete(track.id);
    if (tracks[currentIndex]?.id !== track.id) return;
    cancelPendingLyrics();
    ensureLyrics(track);
    if (currentView === "player") renderLyrics(track);
    showActionFeedback("已恢复自动匹配歌词");
  } catch {
    if (manualLyricDialog.open && manualLyricsTrackId === track.id) manualLyricStatus.textContent = "恢复自动匹配失败，请重试";
  } finally {
    manualLyricsSelectionPending = false;
    if (manualLyricDialog.open) {
      manualLyricApply.disabled = !manualLyricsPreviewResult;
      manualLyricReset.disabled = !lyricsCache.get(manualLyricsTrackId)?.manual;
    }
  }
});

manualLyricResults.addEventListener("keydown", event => {
  if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
  const buttons = [...manualLyricResults.children];
  if (!buttons.length) return;
  event.preventDefault();
  const index = buttons.indexOf(document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
  buttons[next].focus(); buttons[next].click();
});
manualLyricDialog.addEventListener("keydown", event => event.stopPropagation());
manualLyricDialog.addEventListener("cancel", event => { event.preventDefault(); closeManualLyricSearch(); });
document.querySelector("#lyric-search-close").addEventListener("click", closeManualLyricSearch);
document.querySelector("#detail-search-lyrics").addEventListener("click", openManualLyricSearch);
document.querySelector("#lyric-quick-search").addEventListener("click", openManualLyricSearch);
