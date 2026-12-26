// Shares AppState with renderer.js, like the other renderer feature scripts.
const manualLyricForm = document.querySelector("#lyric-search-form");
const manualLyricResults = document.querySelector("#lyric-search-results");
const manualLyricPreview = document.querySelector("#lyric-search-preview");
const manualLyricKind = document.querySelector("#lyric-preview-kind");
const manualLyricFollow = document.querySelector("#lyric-preview-follow");
const manualLyricCount = document.querySelector("#lyric-result-count");
const manualLyricFilters = document.querySelector("#lyric-result-filters");
const manualLyricFilter = document.querySelector("#lyric-result-filter");
const manualLyricFilterEmpty = document.querySelector("#lyric-filter-empty");
const lyricAudioToggle = document.querySelector("#lyric-audio-toggle");
const lyricAudioSeek = document.querySelector("#lyric-audio-seek");
const lyricAudioPosition = document.querySelector("#lyric-audio-position");
const lyricAudioDuration = document.querySelector("#lyric-audio-duration");
const manualLyricStatus = document.querySelector("#lyric-search-status");
const manualLyricApply = document.querySelector("#lyric-search-apply");
const manualLyricReset = document.querySelector("#lyric-search-reset");
const manualLyricSubmit = document.querySelector("#lyric-search-submit");
const manualLyricProvider = document.querySelector("#lyric-search-provider");
const manualLyricSearchAll = document.querySelector("#lyric-search-all");
const manualLyricShortcuts = document.querySelector("#lyric-source-shortcuts");
const calibrationOutput = document.querySelector("#lyric-offset-value");
const calibrationLine = document.querySelector("#lyric-calibration-line");
const calibrationError = document.querySelector("#lyric-calibration-error");
const calibrationActions = document.querySelector(".lyric-calibration-actions");
const maximumLyricOffsetMs = 60000;
const lyricOffsets = new Map(Object.entries(loadJson("medo.lyricOffsets", {})));
let manualLyricsGeneration = 0;
let manualLyricsCandidateKey = null;
let manualLyricsPreviewResult = null;
let manualLyricsPreviewIndex = -1;
let manualLyricsSelectionPending = false;

function lyricOffsetMs(track) {
  const value = Number(lyricOffsets.get(normalizedWindowsPath(track?.path || track?.id)));
  return Number.isFinite(value) && Math.abs(value) <= maximumLyricOffsetMs ? value : 0;
}

function renderLyricCalibration(track, lyrics) {
  if (!AppState.manualLyricDialog.open || track?.id !== AppState.manualLyricsTrackId) return;
  const available = Boolean(lyrics?.synced && lyrics.lines.length);
  const offset = lyricOffsetMs(track);
  const offsetText = offset ? `${offset > 0 ? "提前" : "延后"} ${(Math.abs(offset) / 1000).toFixed(1)} 秒` : "已对齐原时间";
  const value = available ? offsetText : "";
  if (calibrationOutput.value !== value) calibrationOutput.value = value;
  for (const button of calibrationActions.children) {
    const step = Number(button.dataset.lyricStep);
    button.disabled = !available || (step ? Math.abs(offset + step) > maximumLyricOffsetMs : offset === 0);
  }
  if (!available) calibrationLine.title = calibrationLine.textContent = lyrics ? "使用带时间轴的歌词后即可校准" : "正在读取当前歌曲的歌词…";
}

function renderLyricCalibrationLine(track, line) {
  if (!AppState.manualLyricDialog.open || track.id !== AppState.manualLyricsTrackId) return;
  const text = line?.text || "等待第一句歌词…";
  if (calibrationLine.textContent !== text) calibrationLine.title = calibrationLine.textContent = text;
}

// The modal makes the main player inert. These controls operate that same audio element.
function updateLyricAudioToggle(playing) {
  const label = playing ? "暂停当前歌曲" : "播放当前歌曲";
  lyricAudioToggle.title = label;
  lyricAudioToggle.setAttribute("aria-label", label);
}

function updateLyricAudioProgress(available, ratio, current, end) {
  lyricAudioSeek.disabled = !available;
  lyricAudioSeek.value = ratio * 100;
  updateRangeGradient(lyricAudioSeek, ratio);
  if (lyricAudioPosition.textContent !== current || lyricAudioDuration.textContent !== end) {
    lyricAudioPosition.textContent = current;
    lyricAudioDuration.textContent = end;
    lyricAudioSeek.setAttribute("aria-valuetext", current + " / " + end);
  }
}
lyricAudioToggle.addEventListener("click", togglePlayback);
lyricAudioSeek.addEventListener("input", () => {
  if (lyricAudioSeek.disabled || !Number.isFinite(AppState.audio.duration)) return;
  manualLyricFollow.hidden = true;
  seekPlaybackTo(Number(lyricAudioSeek.value) / 100 * AppState.audio.duration);
  updateProgressDisplay();
  syncManualLyricPreview(AppState.tracks[AppState.currentIndex], true);
});

calibrationActions.addEventListener("click", event => {
  const button = event.target.closest("[data-lyric-step]");
  const track = AppState.tracks[AppState.currentIndex];
  if (!AppState.manualLyricDialog.open || !track || track.id !== AppState.manualLyricsTrackId || !button || button.disabled) return;
  const lyrics = AppState.lyricsCache.get(track.id);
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

function updateManualLyricTarget(track) {
  const target = document.querySelector("#lyric-search-target");
  target.title = target.textContent = [track.title || "当前歌曲", track.artist].filter(Boolean).join(" · ");
  document.querySelector(".lyric-search-art img").src = track.cover || AppState.missingArt;
}

function showManualLyricMessage(state, message, retry) {
  AppState.manualLyricsTimeline = null;
  manualLyricsPreviewIndex = -1;
  manualLyricFollow.hidden = true;
  manualLyricKind.textContent = "";
  manualLyricPreview.removeAttribute("aria-busy");
  manualLyricPreview.dataset.state = state;
  manualLyricPreview.textContent = message;
  if (state === "error" && retry !== false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lyric-retry";
    button.textContent = retry ? "重新获取歌词" : "重新搜索";
    button.addEventListener("click", retry || (() => manualLyricForm.requestSubmit()));
    manualLyricPreview.append(button);
  }
  manualLyricPreview.scrollTop = 0;
}

// Candidates have independent timestamps. Never replace the playing song's
// lines or seek its audio while the user is comparing versions.
function syncManualLyricPreview(track, jump = false) {
  if (!AppState.manualLyricsTimeline) return;
  const index = lyricIndexAtTime(AppState.manualLyricsTimeline, AppState.audio.currentTime + lyricOffsetMs(track) / 1000);
  if (!jump && index === manualLyricsPreviewIndex) return;
  const rows = manualLyricPreview.firstElementChild.children;
  rows[manualLyricsPreviewIndex]?.removeAttribute("aria-current");
  manualLyricsPreviewIndex = index;
  const active = rows[index];
  active?.setAttribute("aria-current", "true");
  if (!manualLyricFollow.hidden) return;
  const top = active ? active.parentElement.offsetTop + active.offsetTop - (manualLyricPreview.clientHeight - active.offsetHeight) / 2 : 0;
  manualLyricPreview.scrollTo({ top, behavior: jump || AppState.reduceMotion.matches ? "instant" : "smooth" });
}

function inspectManualLyricPreview() {
  if (AppState.manualLyricsTimeline && manualLyricPreview.scrollHeight > manualLyricPreview.clientHeight) manualLyricFollow.hidden = false;
}
manualLyricPreview.addEventListener("wheel", inspectManualLyricPreview, { passive: true });
manualLyricPreview.addEventListener("pointerdown", event => {
  const bounds = manualLyricPreview.getBoundingClientRect();
  if (event.clientX >= bounds.left + manualLyricPreview.clientWidth) inspectManualLyricPreview();
});
manualLyricPreview.addEventListener("touchmove", inspectManualLyricPreview, { passive: true });
manualLyricPreview.addEventListener("pointermove", event => {
  if (event.buttons === 1 && !window.getSelection().isCollapsed) inspectManualLyricPreview();
});
new ResizeObserver(() => {
  if (AppState.manualLyricDialog.open && manualLyricFollow.hidden && AppState.manualLyricsTimeline) {
    syncManualLyricPreview(AppState.tracks[AppState.currentIndex], true);
  }
}).observe(manualLyricPreview);
manualLyricPreview.addEventListener("keydown", event => {
  if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End", " "].includes(event.key)) inspectManualLyricPreview();
});
manualLyricFollow.addEventListener("click", () => {
  manualLyricFollow.hidden = true;
  manualLyricPreview.focus({ preventScroll: true });
  syncManualLyricPreview(AppState.tracks[AppState.currentIndex], true);
});

function renderManualLyricPreview(parsed) {
  const timed = parsed.lines.some(line => Number.isFinite(line.start) && !line.estimated);
  const level = timed ? parsed.level : "plain";
  manualLyricKind.textContent = ({word:"逐字歌词", mixed:"混合歌词", line:"逐行歌词", plain:"纯文本歌词"})[level] || "歌词";
  const lines = document.createElement("div");
  lines.className = "lyric-preview-lines";
  for (const line of parsed.lines) {
    const row = document.createElement("div");
    row.className = "lyric-preview-line";
    if (line.information) row.dataset.info = "";
    if (timed && Number.isFinite(line.start)) row.dataset.time = formatTime(Math.max(0, line.start)).padStart(5, "0");
    const text = document.createElement("span");
    text.textContent = line.text;
    row.append(text);
    lines.append(row, "\n");
  }
  delete manualLyricPreview.dataset.state;
  manualLyricPreview.removeAttribute("aria-busy");
  manualLyricPreview.replaceChildren(lines);
  manualLyricPreview.scrollTop = 0;
  if (timed) {
    AppState.manualLyricsTimeline = parsed.lines;
    syncManualLyricPreview(AppState.tracks[AppState.currentIndex], true);
  }
}

function closeManualLyricSearch() {
  manualLyricsGeneration++;
  AppState.manualLyricsTrackId = null;
  manualLyricsCandidateKey = null;
  manualLyricsPreviewResult = null;
  AppState.manualLyricsTimeline = null;
  window.medo.cancelManualLyrics();
  if (AppState.manualLyricDialog.open) AppState.manualLyricDialog.close();
}

let manualLyricSearchReady = false;

function openManualLyricSearch() {
  ensureManualLyricSearchReady();
  const track = AppState.tracks[AppState.currentIndex];
  if (!track) return;
  closeManualLyricSearch();
  AppState.manualLyricsTrackId = track.id;
  updateManualLyricTarget(track);
  document.querySelector("#lyric-search-title").value = track.title || "";
  document.querySelector("#lyric-search-artist").value = track.artist === "未知艺术家" ? "" : track.artist || "";
  const remembered = AppState.lyricsCache.get(track.id);
  manualLyricProvider.value = remembered?.manual ? remembered.source.split("-")[0] : "auto";
  manualLyricSearchAll.hidden = false;
  manualLyricReset.disabled = manualLyricsSelectionPending || !AppState.lyricsCache.get(track.id)?.manual;
  manualLyricSubmit.disabled = false;
  manualLyricSubmit.lastElementChild.textContent = "搜索";
  calibrationError.hidden = true;
  AppState.manualLyricDialog.showModal();
  updateLyricAudioToggle(document.body.classList.contains("is-playing"));
  updateProgressDisplay();
  renderLyricCalibration(track, remembered);
  updateLyricsAtTime();
  runManualLyricSearch({ initial: true });
}

const manualLyricProviderNames = { qq: "QQ 音乐", netease: "网易云音乐", lrclib: "LRCLIB" };

function resetManualLyricResults() {
  manualLyricsCandidateKey = null;
  manualLyricsPreviewResult = null;
  manualLyricApply.disabled = true;
  manualLyricResults.replaceChildren();
  manualLyricFilters.replaceChildren();
  manualLyricFilters.hidden = true;
  manualLyricShortcuts.hidden = true;
  manualLyricFilter.value = "";
  manualLyricFilter.parentElement.hidden = true;
  manualLyricFilterEmpty.hidden = true;
  manualLyricCount.hidden = false;
  manualLyricCount.textContent = "匹配结果";
  manualLyricCount.removeAttribute("title");
  manualLyricStatus.textContent = "";
}

// Filter the returned versions in place. Only an explicit search replaces the
// network candidate set, and only a visible selection may be applied.
function filterManualLyricResults() {
  const provider = manualLyricFilters.querySelector('[aria-pressed="true"]')?.dataset.provider;
  const terms = manualLyricFilter.value.toLowerCase().split(/\s+/).filter(Boolean);
  const counts = new Map([["", 0]]);
  const visible = [];
  for (const row of manualLyricResults.children) {
    const matches = terms.every(term => row.dataset.search.includes(term));
    const source = row.dataset.provider;
    if (matches) {
      counts.set("", counts.get("") + 1);
      counts.set(source, (counts.get(source) || 0) + 1);
    }
    row.hidden = !matches || Boolean(provider && provider !== source);
    row.tabIndex = -1;
    if (!row.hidden) {
      visible.push(row);
      row.dataset.position = visible.length;
    }
  }
  for (const button of manualLyricFilters.children) {
    button.lastElementChild.textContent = counts.get(button.dataset.provider) || 0;
  }
  manualLyricCount.textContent = `匹配结果 · ${visible.length}`;
  manualLyricFilterEmpty.hidden = visible.length > 0;
  manualLyricResults.scrollTop = 0;
  const selected = manualLyricResults.querySelector('[aria-selected="true"]');
  if (selected?.hidden) {
    ++manualLyricsGeneration;
    selected.setAttribute("aria-selected", "false");
    manualLyricsCandidateKey = null;
    manualLyricsPreviewResult = null;
    manualLyricApply.disabled = true;
    showManualLyricMessage("empty", "选择一个版本，预览歌词");
  }
  if (visible.length) {
    const active = selected && !selected.hidden ? selected : visible[0];
    active.tabIndex = 0;
    active.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
}

function setupManualLyricFilters(candidates) {
  manualLyricFilter.parentElement.hidden = candidates.length < 8;
  const sources = new Set(candidates.map(item => item.provider));
  if (sources.size < 2) return;
  manualLyricCount.hidden = true;
  manualLyricFilters.hidden = false;
  for (const source of ["", ...Object.keys(manualLyricProviderNames).filter(id => sources.has(id))]) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.provider = source;
    button.setAttribute("aria-pressed", String(!source));
    button.append(manualLyricProviderNames[source] || "全部", document.createElement("span"));
    button.addEventListener("click", () => {
      for (const item of manualLyricFilters.children) item.setAttribute("aria-pressed", String(item === button));
      filterManualLyricResults();
    });
    manualLyricFilters.append(button);
  }
  filterManualLyricResults();
}

manualLyricFilter.addEventListener("input", filterManualLyricResults);
manualLyricFilter.addEventListener("keydown", event => {
  if (event.isComposing || !["ArrowDown", "Enter"].includes(event.key)) return;
  event.preventDefault();
  const first = manualLyricResults.querySelector(".lyric-search-result:not([hidden])");
  first?.focus();
  first?.click();
});
manualLyricFilterEmpty.querySelector("button").addEventListener("click", () => {
  manualLyricFilter.value = "";
  if (manualLyricFilters.firstElementChild) manualLyricFilters.firstElementChild.click();
  else filterManualLyricResults();
  manualLyricFilter.focus();
});

function describeManualLyricSources(provider, { candidates, failedSources = [], titleOnlySources = [] }) {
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
  if (manualLyricsCandidateKey === candidate.key && manualLyricsPreviewResult) return;
  const generation = ++manualLyricsGeneration;
  manualLyricsCandidateKey = candidate.key;
  manualLyricsPreviewResult = null;
  manualLyricApply.disabled = true;
  for (const item of manualLyricResults.querySelectorAll('[aria-selected="true"], [tabindex="0"]')) {
    if (item === button) continue;
    item.setAttribute("aria-selected", "false");
    item.tabIndex = -1;
  }
  button.setAttribute("aria-selected", "true");
  button.tabIndex = 0;
  button.scrollIntoView({ block: "nearest", behavior: "instant" });
  const retry = () => { button.focus({ preventScroll: true }); button.click(); };
  // Keep fast cache hits in the same frame. A pending version cannot be applied.
  AppState.manualLyricsTimeline = null;
  manualLyricsPreviewIndex = -1;
  manualLyricFollow.hidden = true;
  const showLoading = () => {
    if (generation === manualLyricsGeneration) showManualLyricMessage("loading", "正在获取歌词…");
  };
  let loading;
  if (manualLyricPreview.dataset.state) showLoading();
  else {
    manualLyricPreview.setAttribute("aria-busy", "true");
    manualLyricKind.textContent = "正在获取…";
    loading = setTimeout(showLoading, 120);
  }
  try {
    const result = await window.medo.previewLyricsCandidate(candidate.key);
    if (generation !== manualLyricsGeneration || !AppState.manualLyricDialog.open) return;
    if (result?.cancelled) return showManualLyricMessage("empty", "选择一个版本，预览歌词");
    if (result?.error || !result?.text) {
      if (result?.error === "no-lyrics") showManualLyricMessage("error", "这条结果没有可用歌词，请选择其他版本", false);
      else showManualLyricMessage("error", "歌词获取失败，请重试或选择其他结果", retry);
      return;
    }
    const parsed = parseLyrics(result.text, candidate.duration || AppState.tracks[AppState.currentIndex]?.duration);
    if (parsed.lines.length) renderManualLyricPreview(parsed);
    else showManualLyricMessage("empty", "这条结果没有可用歌词");
    manualLyricsPreviewResult = parsed.lines.length ? result : null;
    manualLyricApply.disabled = manualLyricsSelectionPending || !manualLyricsPreviewResult;
  } catch {
    if (generation === manualLyricsGeneration) showManualLyricMessage("error", "歌词获取失败，请重试", retry);
  } finally {
    clearTimeout(loading);
  }
}

async function runManualLyricSearch({ initial = false } = {}) {
  const track = AppState.tracks[AppState.currentIndex];
  if (!track || track.id !== AppState.manualLyricsTrackId) return;
  const title = document.querySelector("#lyric-search-title").value.trim();
  const generation = ++manualLyricsGeneration;
  resetManualLyricResults();
  if (!title) {
    manualLyricSubmit.disabled = false;
    manualLyricSubmit.lastElementChild.textContent = "搜索";
    showManualLyricMessage("empty", "输入歌名搜索歌词");
    return;
  }
  manualLyricSubmit.disabled = true;
  manualLyricSubmit.lastElementChild.textContent = "搜索中";
  showManualLyricMessage("loading", "正在匹配歌词…");
  const provider = manualLyricProvider.value;
  manualLyricStatus.textContent = provider === "all" ? "正在查询 QQ 音乐、网易云音乐和 LRCLIB…" : "正在搜索网络歌词…";
  let preferredCandidate = null, preferredButton = null;
  try {
    if (initial && (!track.metadataLoaded || !track.duration)) {
      const previousArtist = document.querySelector("#lyric-search-artist").value;
      await loadMetadata(track);
      if (generation !== manualLyricsGeneration || !AppState.manualLyricDialog.open) return;
      updateManualLyricTarget(track);
      if (document.querySelector("#lyric-search-title").value.trim() === title) document.querySelector("#lyric-search-title").value = track.title || title;
      if (document.querySelector("#lyric-search-artist").value === previousArtist) document.querySelector("#lyric-search-artist").value = track.artist === "未知艺术家" ? "" : track.artist || "";
    }
    const result = await window.medo.searchLyricsCandidates({
      title: document.querySelector("#lyric-search-title").value.trim(),
      artist: document.querySelector("#lyric-search-artist").value.trim(),
      album: track.album || "", duration: track.duration || 0,
      provider, initial, filePath: track.path, requireWordTiming: AppState.wordLyricsEnabled });
    if (generation !== manualLyricsGeneration || !AppState.manualLyricDialog.open || result?.cancelled) return;
    const candidates = result?.candidates || [];
    const fragment = document.createDocumentFragment();
    for (const [index, candidate] of candidates.entries()) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "lyric-search-result";
      button.tabIndex = index ? -1 : 0;
      button.dataset.position = index + 1;
      button.dataset.provider = candidate.provider;
      button.dataset.search = [candidate.title, candidate.artist, candidate.album].join(" ").toLowerCase();
      button.setAttribute("role", "option"); button.setAttribute("aria-selected", "false");
      const title = document.createElement("strong"), artist = document.createElement("span"), detail = document.createElement("span");
      title.textContent = candidate.title;
      title.title = title.textContent;
      artist.className = "lyric-result-credits";
      artist.textContent = [candidate.artist, candidate.album].filter(Boolean).join(" · ") || "歌曲信息未提供";
      artist.title = artist.textContent;
      detail.className = "lyric-result-source";
      detail.textContent = manualLyricProviderNames[candidate.provider];
      const duration = document.createElement("span");
      duration.className = "lyric-result-duration";
      duration.textContent = candidate.duration ? formatTime(candidate.duration) : "";
      button.append(title, artist, detail, duration);
      button.addEventListener("click", () => previewManualLyric(candidate, button));
      fragment.append(button);
      if (candidate.key === result.preferredKey) { preferredCandidate = candidate; preferredButton = button; }
    }
    manualLyricResults.append(fragment);
    manualLyricResults.scrollTop = 0;
    manualLyricCount.textContent = result.remembered ? "已选歌词" : `匹配结果 · ${candidates.length}`;
    setupManualLyricFilters(candidates);
    manualLyricShortcuts.hidden = candidates.length > 1 || provider === "all";
    if (!preferredCandidate) showManualLyricMessage("empty", candidates.length
      ? "选择一个版本，预览歌词" : "没有匹配的歌词，试试修改歌名或切换来源");
    if (initial && result.provider && manualLyricProvider.value === provider) {
      manualLyricProvider.value = result.provider;
    }
    if (result.remembered) {
      manualLyricReset.disabled = manualLyricsSelectionPending;
      manualLyricStatus.textContent = "";
    } else if (result.error) {
      manualLyricStatus.textContent = "搜索失败，请检查网络后重试";
      showManualLyricMessage("error", "暂时无法连接歌词源");
    } else if (provider === "auto") {
      manualLyricStatus.textContent = candidates.length ? "" : "自动匹配无结果，可查询全部来源";
    } else {
      const summary = describeManualLyricSources(provider, result);
      manualLyricCount.title = summary;
      manualLyricStatus.textContent = !candidates.length || result.failedSources?.length || result.titleOnlySources?.length ? summary : "";
      if (!candidates.length && result.failedSources?.length === (provider === "all" ? Object.keys(manualLyricProviderNames).length : 1)) {
        showManualLyricMessage("error", "暂时无法连接歌词源，请稍后重试");
      }
    }
  } catch {
    if (generation === manualLyricsGeneration) {
      manualLyricStatus.textContent = "搜索失败，请检查网络后重试";
      showManualLyricMessage("error", "暂时无法连接歌词源");
    }
  } finally {
    if (generation === manualLyricsGeneration && AppState.manualLyricDialog.open) {
      manualLyricSubmit.disabled = false;
      manualLyricSubmit.lastElementChild.textContent = "搜索";
    }
  }
  if (generation === manualLyricsGeneration && preferredCandidate) await previewManualLyric(preferredCandidate, preferredButton);
}

manualLyricForm.addEventListener("submit", event => { event.preventDefault(); runManualLyricSearch(); });
function invalidateManualLyricSearch(message) {
  manualLyricSearchAll.hidden = manualLyricProvider.value === "all";
  ++manualLyricsGeneration;
  resetManualLyricResults();
  manualLyricSubmit.disabled = false;
  manualLyricSubmit.lastElementChild.textContent = "搜索";
  showManualLyricMessage("empty", message);
}
manualLyricProvider.addEventListener("change", () => invalidateManualLyricSearch("已切换来源，点击搜索获取歌词"));
for (const input of manualLyricForm.querySelectorAll("#lyric-search-title, #lyric-search-artist")) {
  input.addEventListener("input", () => {
    if (!manualLyricSubmit.disabled && !manualLyricResults.childElementCount && !manualLyricStatus.textContent) return;
    invalidateManualLyricSearch("按回车或点击搜索获取歌词");
  });
}
function searchManualLyricProvider(provider) {
  manualLyricProvider.value = provider;
  manualLyricSearchAll.hidden = provider === "all";
  manualLyricProvider.focus({ preventScroll: true });
  manualLyricForm.requestSubmit();
}
function ensureManualLyricSearchReady() {
  if (manualLyricSearchReady) return;
  manualLyricSearchReady = true;
  manualLyricSearchAll.addEventListener("click", () => searchManualLyricProvider("all"));
  for (const [source, name] of Object.entries(manualLyricProviderNames)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.provider = source;
    const label = document.createElement("span");
    label.className = "lyric-result-source";
    label.textContent = name;
    const arrow = document.createElement("span");
    arrow.className = "glyph";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "\uE76C";
    button.append(label, arrow);
    button.addEventListener("click", () => searchManualLyricProvider(source));
    manualLyricShortcuts.append(button);
  }

  manualLyricApply.addEventListener("click", async () => {
    const track = AppState.tracks[AppState.currentIndex];
    if (!track || track.id !== AppState.manualLyricsTrackId || !manualLyricsPreviewResult || manualLyricApply.disabled || manualLyricsSelectionPending) return;
    manualLyricsSelectionPending = true;
    manualLyricApply.disabled = true;
    manualLyricReset.disabled = true;
    try {
      const result = await window.medo.applyLyricsCandidate({ filePath: track.path, key: manualLyricsCandidateKey });
      if (result?.error || !result?.text) {
        if (AppState.manualLyricDialog.open && AppState.manualLyricsTrackId === track.id) manualLyricStatus.textContent = "歌词保存失败，请重试";
        return;
      }
      AppState.lyricsCache.delete(track.id);
      if (AppState.tracks[AppState.currentIndex]?.id !== track.id) return;
      cancelPendingLyrics();
      storeTrackLyrics(track, result, parseLyrics(result.text, track.duration), AppState.wordLyricsEnabled);
      AppState.renderedLyricsState = null; AppState.activeLyricIndex = null;
      sendLyricsWindowState({title:track.title,artist:track.artist,album:track.album,noLyrics:false,playing:!AppState.audio.paused});
      if (AppState.currentView === "player") renderLyrics(track);
      updateLyricsAtTime();
      AppEvents.emit("feedback:show", "已使用所选歌词，并为这首歌曲记住选择");
    } catch {
      if (AppState.manualLyricDialog.open && AppState.manualLyricsTrackId === track.id) manualLyricStatus.textContent = "歌词保存失败，请重试";
    } finally {
      manualLyricsSelectionPending = false;
      if (AppState.manualLyricDialog.open) {
        manualLyricApply.disabled = !manualLyricsPreviewResult;
        manualLyricReset.disabled = !AppState.lyricsCache.get(AppState.manualLyricsTrackId)?.manual;
      }
    }
  });

  manualLyricReset.addEventListener("click", async () => {
    const track = AppState.tracks[AppState.currentIndex];
    if (!track || track.id !== AppState.manualLyricsTrackId || manualLyricsSelectionPending) return;
    manualLyricsSelectionPending = true;
    manualLyricReset.disabled = true;
    manualLyricApply.disabled = true;
    try {
      const result = await window.medo.clearLyricsSelection(track.path);
      if (!result?.ok) throw new Error("selection-not-cleared");
      // A completed storage change belongs to the song, not the preview request.
      // Invalidate it even if the user previewed another result or changed songs.
      AppState.lyricsCache.delete(track.id);
      if (AppState.tracks[AppState.currentIndex]?.id !== track.id) return;
      cancelPendingLyrics();
      ensureLyrics(track);
      if (AppState.currentView === "player") renderLyrics(track);
      AppEvents.emit("feedback:show", "已恢复自动匹配歌词");
    } catch {
      if (AppState.manualLyricDialog.open && AppState.manualLyricsTrackId === track.id) manualLyricStatus.textContent = "恢复自动匹配失败，请重试";
    } finally {
      manualLyricsSelectionPending = false;
      if (AppState.manualLyricDialog.open) {
        manualLyricApply.disabled = !manualLyricsPreviewResult;
        manualLyricReset.disabled = !AppState.lyricsCache.get(AppState.manualLyricsTrackId)?.manual;
      }
    }
  });

  manualLyricResults.addEventListener("keydown", event => {
    if (!["ArrowDown","ArrowUp","Home","End","PageDown","PageUp"].includes(event.key)) return;
    const buttons = [...manualLyricResults.children].filter(button => !button.hidden);
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement);
    const page = Math.max(1, Math.floor(manualLyricResults.clientHeight / buttons[0].offsetHeight));
    const target = { Home: 0, End: buttons.length - 1, ArrowUp: index - 1, ArrowDown: index + 1,
      PageUp: index - page, PageDown: index + page }[event.key];
    const next = Math.max(0, Math.min(buttons.length - 1, target));
    if (next === index && buttons[next].getAttribute("aria-selected") === "true") return;
    buttons[next].focus(); buttons[next].click();
  });
  AppState.manualLyricDialog.addEventListener("keydown", event => event.stopPropagation());
  AppState.manualLyricDialog.addEventListener("cancel", event => { event.preventDefault(); closeManualLyricSearch(); });
  document.querySelector("#lyric-search-close").addEventListener("click", closeManualLyricSearch);
}
document.querySelector("#detail-search-lyrics").addEventListener("click", openManualLyricSearch);
document.querySelector("#lyric-quick-search").addEventListener("click", openManualLyricSearch);
