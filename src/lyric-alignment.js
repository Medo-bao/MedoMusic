const { parseLyricInformationLine, parseLyricMetadataLine } = require("./lyrics-timing");
const { textSimilarity } = require("./lyrics-matching");
const { toSimplified } = require("./zh-convert");

// Keep empty timestamps and credits in the same positions as the renderer.
// Only the text is used for matching. Word timing stays with the original.
function providerRows(text) {
  const rows = [];
  let offset = 0;
  for (const raw of String(text || "").trim().split(/\r\n?|\n/)) {
    const meta = parseLyricMetadataLine(raw);
    if (meta) {
      if (/^[+-]?\d+$/.test(meta.offset)) offset = Number(meta.offset) / 1000;
      continue;
    }
    const info = parseLyricInformationLine(raw);
    if (info) {
      if (info.text) rows.push({ start: info.start + offset, text: "" });
      continue;
    }
    const word = raw.match(/^\[(\d+),\d+\](.*)$/);
    if (word) {
      const content = word[2].replace(/\(\d+,\d+(?:,\d+)?\)/g, "").trim();
      if (content) rows.push({ start: Number(word[1]) / 1000 + offset, text: content });
      continue;
    }
    const stamp = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const content = raw.replace(stamp, "").replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, "").trim();
    for (const match of raw.matchAll(stamp)) {
      rows.push({ start: Number(match[1]) * 60 + Number(match[2]) + Number("0." + (match[3] || "0")) + offset, text: content });
    }
  }
  return rows.sort((left, right) => left.start - right.start);
}

function pairByTime(original, translated, tolerance = .35) {
  const result = original.map(() => "");
  const rows = original.map((row, index) => ({ ...row, index }))
    .filter(row => Number.isFinite(row.start) && row.text !== "");
  let cursor = 0;
  for (let row = 0; row < rows.length; row++) {
    const { start, index } = rows[row];
    while (cursor < translated.length && translated[cursor].start < start - tolerance) cursor++;
    let match = -1;
    for (let i = cursor; i < translated.length && translated[i].start <= start + tolerance; i++) {
      const candidate = translated[i];
      if (!candidate.text) continue;
      if (match < 0 || Math.abs(candidate.start - start) < Math.abs(translated[match].start - start)) match = i;
      if (candidate.start >= start) break;
    }
    if (match < 0) continue;
    // A short gap can place a lone translation inside two timing windows.
    // Reserve it for the closer row and consume each timestamp only once.
    const next = rows[row + 1]?.start;
    const stamp = translated[match].start;
    const following = translated[match + 1];
    if (next != null && Math.abs(stamp - next) < Math.abs(stamp - start) &&
        !(following?.text && Math.abs(following.start - next) <= Math.abs(stamp - next))) continue;
    result[index] = translated[match].text;
    cursor = match + 1;
  }
  return result;
}

function lineKey(text) {
  return toSimplified(text).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function cleanTranslation(value, original) {
  const text = String(value || "").trim();
  return /\p{Script=Han}/u.test(text) && lineKey(text) !== lineKey(original) ? text : "";
}

function groupKey(rows, index, count) {
  let key = "";
  for (let n = 0; n < count; n++) {
    const row = rows[index + n];
    if (!row?.key || row.translation === "") return "";
    key += row.key;
  }
  return key;
}

function similarLyrics(a, b, distance) {
  const shortest = Math.min(a.length, b.length), longest = Math.max(a.length, b.length);
  if (distance > 1.5 || shortest < 5 || longest > 160) return false;
  // Near-identical Japanese lines may spell a word in kana on one service
  // and in kanji on the other. Require close timestamps and enough context.
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const alternateSpelling = distance <= .6 && shortest >= 7 && kana.test(a) && kana.test(b) &&
    (a.match(/\p{Script=Han}/gu) || []).length !== (b.match(/\p{Script=Han}/gu) || []).length;
  const threshold = alternateSpelling ? 75 : 85;
  return shortest * 100 >= longest * threshold && textSimilarity(a, b) >= threshold;
}

// Compare short, contiguous runs of original lyrics on both timelines. The
// Chinese text itself is never split by character count or used as a time cue.
function alignTranslation(target, original, translations) {
  const result = target.map(() => "");
  const lines = target.map(row => ({ ...row, key: lineKey(row.text) }));
  const source = original.map((row, i) => ({
    ...row, key: lineKey(row.text), translation: cleanTranslation(translations[i], row.text)
  })).filter(row => row.key);
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].key) continue;
    if (Number.isFinite(lines[i].start)) {
      while (cursor < source.length && source[cursor].start < lines[i].start - 8) cursor++;
    }
    let best = null;
    for (let j = cursor; j < source.length; j++) {
      const timed = Number.isFinite(lines[i].start) && Number.isFinite(source[j].start);
      const delta = timed ? source[j].start - lines[i].start : 0;
      if (delta > 8) break;
      const distance = Math.abs(delta);
      if (!source[j].translation) {
        // An untranslated repeat is still a timing anchor. Do not take the
        // translation from the next occurrence of the same line.
        if (timed && distance < .001 && source[j].key === lines[i].key && best?.score !== 100) {
          best = { j, count: 1, used: 1, score: 100 };
          break;
        }
        continue;
      }
      for (const [count, used] of [[1, 1], [1, 2], [2, 1], [2, 2], [1, 3], [3, 1], [3, 3]]) {
        const a = groupKey(lines, i, count), b = groupKey(source, j, used);
        if (!a || !b) continue;
        const exact = a === b;
        if (!exact && (!timed || count > 1 && used > 1 || !similarLyrics(a, b, distance))) continue;
        const score = (exact ? 100 : 80) - distance - (count + used - 2) * 2;
        if (!best || score > best.score) best = { j, count, used, score };
        if (exact) break;
      }
    }
    if (!best) continue;
    cursor = best.j + best.used;
    if (best.count === best.used) {
      // The same passage can break at different words. Keep the translation
      // sequence intact when the joined originals agree across the boundary.
      for (let k = 0; k < best.count; k++) result[i + k] = source[best.j + k].translation;
    } else {
      // Keep a shared sentence visible across its entire karaoke group.
      const text = source.slice(best.j, cursor).map(row => row.translation).join(" ");
      result.fill(text, i, i + best.count);
    }
    i += best.count - 1;
  }
  return result;
}

function neteaseTranslation(payload, target) {
  const translated = providerRows(payload?.tlyric?.lyric);
  const wordTranslated = providerRows(payload?.ytlrc?.lyric);
  if (!translated.length && !wordTranslated.length) return null;
  const original = providerRows(payload?.lrc?.lyric);
  const words = providerRows(payload?.yrc?.lyric);
  const rows = typeof target === "string" ? providerRows(target) : target;
  const match = (source, values) => {
    if (!values.length) return [];
    if (!source.length) return pairByTime(rows, values, .9);
    return alignTranslation(rows, source, pairByTime(source, values));
  };
  const primary = match(words, wordTranslated);
  const secondary = match(original, translated);
  return rows.map((row, i) => cleanTranslation(primary[i], row.text) || cleanTranslation(secondary[i], row.text));
}

module.exports = { providerRows, pairByTime, cleanTranslation, alignTranslation, neteaseTranslation };
