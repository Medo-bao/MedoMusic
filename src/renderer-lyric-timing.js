// Shared parsing and playback-time lookup for the player and manual preview.

const { completeWordTimings, resolveYrcWordStart, parseLyricMetadataLine, parseLyricInformationLine } = window.MedoLyricsTiming;

const maximumLyricOffsetMs = 60000;
const lyricOffsets = new Map(Object.entries(loadJson("medo.lyricOffsets", {})));

function lyricOffsetMs(track) {
  const value = Number(lyricOffsets.get(normalizedWindowsPath(track?.path || track?.id)));
  return Number.isFinite(value) && Math.abs(value) <= maximumLyricOffsetMs ? value : 0;
}

function saveLyricOffset(key, offset) {
  if (!Number.isFinite(offset) || Math.abs(offset) > maximumLyricOffsetMs) return false;
  const nextOffsets = Object.fromEntries(lyricOffsets);
  if (offset) nextOffsets[key] = offset;
  else delete nextOffsets[key];
  if (!writeStoredValue("medo.lyricOffsets", JSON.stringify(nextOffsets), { sync: true })) return false;
  if (offset) lyricOffsets.set(key, offset);
  else lyricOffsets.delete(key);
  return true;
}

function parseLyrics(text, duration = 0) {
  let offset = 0;
  const lines = [];
  // Offline TTML carries syllable timing, background vocals and per-line
  // translations in one document; when it is present every other branch is
  // skipped because the parser already produced the final line list.
  const ttml = typeof window !== "undefined" && window.MedoTtml
    ? window.MedoTtml.parseTtml(text)
    : null;
  if (ttml) {
    lines.push(...ttml.lines.filter(line => line.text));
    return finishLyricLines(lines, duration, ttml);
  }
  for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    const information = parseLyricInformationLine(rawLine);
    if (information) {
      if (information.text) lines.push({ start: information.start + offset / 1000,
        text: information.text, information: true });
      continue;
    }
    const metadata = parseLyricMetadataLine(rawLine);
    if (metadata) {
      if (metadata.offset !== undefined && /^[+-]?\d+$/.test(metadata.offset.trim())) {
        offset = Number(metadata.offset) || 0;
      }
      continue;
    }
    const yrcLine = rawLine.match(/^\[(\d+),(\d+)\](.*)$/);
    if (yrcLine) {
      const rawLineStart = Number(yrcLine[1]) / 1000;
      const lineStart = rawLineStart + offset / 1000;
      // Parentheses in the lyrics (including an edition or backing vocal)
      // are ordinary text. Only numeric time markers delimit a word.
      let words = [...yrcLine[3].matchAll(/\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)/g)].map((word) => {
        const rawStart = Number(word[1]) / 1000;
        const start = resolveYrcWordStart(rawLineStart, rawStart, offset);
        return { start, end: start + Number(word[2]) / 1000, text: word[3] };
      }).filter((word) => word.text);
      if (!words.length) {
        let cursor = 0;
        words = [...yrcLine[3].matchAll(/\((\d+),(\d+)\)/g)].map((word) => {
          const text = yrcLine[3].slice(cursor, word.index);
          cursor = word.index + word[0].length;
          const start = Number(word[1]) / 1000 + offset / 1000;
          return { start, end: start + Number(word[2]) / 1000, text };
        }).filter((word) => word.text);
      }
      const lyric = words.map((word) => word.text).join("").trim();
      if (lyric) lines.push({ start: lineStart, text: lyric, words });
      continue;
    }
    const stamps = [...rawLine.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const content = rawLine.replace(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g, "").trim();
    const wordMatches = [...content.matchAll(/<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g)];
    const words = wordMatches.map((word) => ({
      start: Number(word[1]) * 60 + Number(word[2]) + (word[3] ? Number(word[3]) / (10 ** word[3].length) : 0) + offset / 1000,
      text: word[4]
    })).filter((word) => word.text);
    const lyric = words.length ? words.map((word) => word.text).join("") : content;
    if (!stamps.length) {
      if (lyric) lines.push({ start: null, text: lyric });
      continue;
    }
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(stamp[3]) / (10 ** stamp[3].length) : 0;
      lines.push({
        start: Number(stamp[1]) * 60 + Number(stamp[2]) + fraction + offset / 1000,
        text: lyric || "♪",
        words
      });
    }
  }
  return finishLyricLines(lines, duration);
}

// Shared tail of both parsers: estimate missing timelines, sort, fill word
// ends, then classify the file as plain/line/mixed/word.
function finishLyricLines(lines, duration = 0, metadata = null) {
  lines = lines.map(convertLyricLine);
  const synced = lines.some((line) => line.start !== null);
  if (!synced && Number.isFinite(duration) && duration > 20 && lines.length > 1) {
    const start = Math.min(12, duration * .06);
    const span = Math.max(1, duration - start - Math.min(8, duration * .04));
    const weights = lines.map((line) => Math.max(2.2, [...line.text].length + (/[，。！？,.!?]$/.test(line.text) ? 4 : 0)));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let elapsedWeight = 0;
    lines.forEach((line, index) => {
      line.start = start + span * elapsedWeight / totalWeight;
      line.estimated = true;
      elapsedWeight += weights[index];
    });
  }
  const hasTimeline = lines.some((line) => line.start !== null);
  if (hasTimeline) lines.sort((a, b) => (a.start ?? Number.MAX_VALUE) - (b.start ?? Number.MAX_VALUE));
  const timedLines = hasTimeline ? completeWordTimings(lines, duration) : lines;
  const level = window.MedoLyricSync
    ? window.MedoLyricSync.lyricSyncLevel(timedLines, hasTimeline)
    : (timedLines.some((line) => line.words?.length) ? "word" : hasTimeline ? "line" : "plain");
  const result = { synced: hasTimeline, level, lines: timedLines };
  if (metadata?.writers?.length) result.writers = metadata.writers;
  return result;
}

// Simplifies traditional Chinese and keeps per-line translation/background
// data in the shape the renderer and desktop lyric window consume.
function convertLyricLine(line) {
  const convert = (value) => typeof value === "string" && window.MedoZhConvert?.isTraditional(value)
    ? window.MedoZhConvert.toSimplified(value)
    : value;
  const converted = { ...line, text: convert(line.text) };
  if (Array.isArray(line.words)) {
    converted.words = line.words.map(word => ({ ...word, text: convert(word.text) }));
  }
  if (line.translations && typeof line.translations === "object") {
    converted.translations = Object.fromEntries(
      Object.entries(line.translations).map(([language, value]) => [language, convert(value)])
    );
  }
  if (line.subline) {
    converted.subline = {
      ...line.subline,
      text: convert(line.subline.text),
      ...(Array.isArray(line.subline.words)
        ? { words: line.subline.words.map(word => ({ ...word, text: convert(word.text) })) }
        : {})
    };
  }
  return converted;
}

function lyricIndexAtTime(lines, position) {
  let low = 0, high = lines.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((lines[middle].start ?? Infinity) <= position + .08) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
