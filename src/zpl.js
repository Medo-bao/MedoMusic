const path = require("node:path");
const fs = require("node:fs/promises");
const { decodeTextBuffer } = require("./text-decoder");

function decodePlaylist(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return buffer.toString("utf8").replace(/^\uFEFF/, "");
}

function decodeXml(value) {
  const named = { amp: "&", quot: "\"", apos: "'", lt: "<", gt: ">" };
  return value.replace(/&(#(?:x[\da-f]+|\d+)|amp|quot|apos|lt|gt);/gi, (source, token) => {
    const entity = token.toLowerCase();
    if (!entity.startsWith("#")) return named[entity];
    const hexadecimal = entity.startsWith("#x");
    const point = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
      ? String.fromCodePoint(point)
      : source;
  });
}

function resolvePlaylistPath(source, playlistPath, xml = true) {
  let decoded = xml ? decodeXml(source.trim()) : source.trim();
  if (/^file:/i.test(decoded)) {
    let url;
    try {
      url = new URL(decoded);
      decoded = decodeURIComponent(url.pathname)
        .replace(/^\/([A-Za-z]:)/, "$1")
        .replace(/\//g, path.sep);
    } catch {
      throw new Error("invalid-playlist-path");
    }
    if (url.host && url.hostname.toLowerCase() !== "localhost") throw new Error("remote-playlist-path");
  }
  const normalized = decoded.replace(/[\\/]/g, path.sep);
  if (/^(?:\\\\|\\\?\\|\\\.\\|\\\?\?\\)/.test(normalized)) throw new Error("remote-playlist-path");
  return path.isAbsolute(normalized)
    ? path.normalize(normalized)
    : path.resolve(path.dirname(playlistPath), normalized);
}

async function parseZpl(playlistPath, trackFactory = (filePath) => ({ path: filePath })) {
  const text = decodePlaylist(await fs.readFile(playlistPath)).replace(/<!--[\s\S]*?-->/g, "");
  const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const name = titleMatch?.[1]?.trim()
    ? decodeXml(titleMatch[1].trim())
    : path.basename(playlistPath, path.extname(playlistPath));
  const tracks = [];
  const mediaPattern = /<(?:media|ref)(?=\s|\/?>)[^>]*?\s+src\s*=\s*(["'])(.*?)\1[^>]*>/gi;
  for (const [, , source] of text.matchAll(mediaPattern)) {
    if (!source.trim()) continue;
    const track = trackFactory(resolvePlaylistPath(source, playlistPath));
    track.playlists = [name];
    tracks.push(track);
  }
  return { name, path: playlistPath, tracks };
}

async function parseM3u(playlistPath, trackFactory, audioExtensions) {
  const text = decodeTextBuffer(await fs.readFile(playlistPath)).replace(/^\uFEFF/, "");
  let name = path.basename(playlistPath, path.extname(playlistPath));
  const tracks = [];
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (/^#PLAYLIST:/i.test(line)) name = line.slice(10).trim() || name;
    if (!line || line.startsWith("#") || /^(?!file:)[a-z][\w+.-]+:/i.test(line)) continue;
    let file;
    try { file = resolvePlaylistPath(line, playlistPath, false); } catch { continue; }
    if (audioExtensions.has(path.extname(file).toLowerCase())) tracks.push(trackFactory(file));
  }
  for (const track of tracks) track.playlists = [name];
  return { name, path: playlistPath, tracks };
}

function formatM3u(playlistPath, name, tracks) {
  const lines = ["#EXTM3U", "#PLAYLIST:" + String(name).replace(/[\r\n]/g, " ")];
  for (const track of tracks) {
    if (!path.isAbsolute(track.path) || /[\r\n]/.test(track.path)) throw new Error("无效的歌曲路径");
    const display = [track.artist, track.title].filter(Boolean).join(" - ").replace(/[\r\n]/g, " ");
    lines.push("#EXTINF:" + (Math.round(track.duration) || -1) + "," + display);
    let relative = path.relative(path.dirname(playlistPath), track.path).replaceAll("\\", "/");
    if (/^[#\s]/.test(relative)) relative = "./" + relative;
    lines.push(relative);
  }
  return lines.join("\r\n") + "\r\n";
}

module.exports = { decodePlaylist, decodeXml, resolvePlaylistPath, parseZpl, parseM3u, formatM3u };
