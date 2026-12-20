// Mixed-sync classification.
//
// The app models four lyric sync states like Lyricify's SyncTypes: plain,
// line, mixed and word. Credit/info rows do not change the synchronization
// level of the actual lyrics; estimated word intervals never count as native.
function hasNativeLineTiming(line) {
  return !line?.information && !line?.approximateWords && Array.isArray(line?.words) &&
    line.words.some(word => word.approximate !== true);
}

function lyricSyncLevel(lines = [], hasTimeline = false) {
  if (!hasTimeline) return "plain";
  const timed = lines.filter(line => !line.information);
  if (!timed.length) return "line";
  const worded = timed.filter(hasNativeLineTiming).length;
  if (worded === 0) return "line";
  if (worded === timed.length) return "word";
  return "mixed";
}

function hasWordLevelLines(lines = []) {
  return lines.some(hasNativeLineTiming);
}

const wordMetrics = new WeakMap();

// Both windows share the same character weighting and 40 ms visual lead.
function wordProgress(words, position) {
  if (!words?.length) return 0;
  let metrics = wordMetrics.get(words);
  if (!metrics) {
    const lengths = words.map(word => [...word.text].length);
    metrics = { lengths, total: Math.max(1, lengths.reduce((sum, value) => sum + value, 0)) };
    wordMetrics.set(words, metrics);
  }
  let completed = 0;
  for (let i = 0; i < words.length; i++) {
    const start = Number(words[i].start) || 0;
    const next = Number(words[i + 1]?.start);
    const end = Number(words[i].end) > start ? Number(words[i].end) : Number.isFinite(next) ? next : start + .48;
    const fraction = Math.max(0, Math.min(1, (position + .04 - start) / Math.max(.08, end - start)));
    completed += metrics.lengths[i] * fraction;
    if (fraction < 1) break;
  }
  return completed / metrics.total * 100;
}

const SYNC_API = { lyricSyncLevel, hasWordLevelLines, hasNativeLineTiming, wordProgress };
if (typeof module === "object" && module.exports) module.exports = SYNC_API;
if (typeof window !== "undefined") window.MedoLyricSync = SYNC_API;
