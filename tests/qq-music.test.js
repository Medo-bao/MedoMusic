const assert = require("node:assert/strict");
const { encryptQrc } = require("qrc-decoder");
const { decodeQqLyricJsonp, decodeQqLyricText, alignQqTranslation, extractQrcLyric, searchSongsFromPayload, fetchQqMusicLyrics } = require("../src/qq-music");
const { createOnlineLyricsSearch } = require("../src/lyrics-search");
const { searchManualLyrics, readManualLyrics } = require("../src/manual-lyrics");

const callback = "MusicJsonCallback_lrc";
const lyric = "[00:01.00]测试歌词";
const payload = Buffer.from(lyric, "utf8").toString("base64");
const decoded = decodeQqLyricJsonp(`${callback}(${JSON.stringify({ code: 0, lyric: payload })})`, callback);
assert.equal(decoded.lyric, lyric);
assert.deepEqual(decodeQqLyricText(`${callback}(${JSON.stringify({ code: 0, lyric: payload })})`, callback), lyric);
assert.equal(decodeQqLyricJsonp("invalid", callback), null);
assert.equal(decodeQqLyricText("invalid", callback), null);

// Translation alignment keeps only lines that share a timestamp (+-0.35 s).
const translationLrc = "[00:01.00]转写歌词\n[00:03.50]第二句翻译";
const aligned = alignQqTranslation(lyric + "\n[00:03.50]第二句", translationLrc);
assert.deepEqual(aligned, ["转写歌词", "第二句翻译"]);
assert.equal(alignQqTranslation(lyric, ""), null);
const unaligned = alignQqTranslation("[00:10.00]只有一句", "[00:01.00]错位翻译");
assert.deepEqual(unaligned, [""], "A distant translation never becomes a line");
const translatedPayload = Buffer.from(translationLrc, "utf8").toString("base64");
const withTrans = decodeQqLyricJsonp(`${callback}(${JSON.stringify({ code: 0, lyric: payload, trans: translatedPayload })})`, callback);
assert.equal(withTrans.translation, translationLrc);

const qrcText = "[1000,1000]逐(1000,500)字(1500,500)";
const qrcXml = `<?xml version="1.0"?><QrcInfos><LyricInfo><Lyric_1 LyricType="1" LyricContent="${qrcText}"/></LyricInfo></QrcInfos>`;
const qrcResponse = `<!--<lyric><content type="file"><![CDATA[${encryptQrc(qrcXml)}]]></content></lyric>-->`;
assert.equal(extractQrcLyric(qrcResponse), qrcText);
assert.equal(extractQrcLyric("<content><![CDATA[invalid]]></content>"), null);

const song = { id: 1, mid: "demo-mid", name: "测试歌曲", interval: 180, singer: [{ name: "测试歌手" }] };
const searchModule = "music.search.SearchCgiService";
const mobilePayload = songs => ({ code: 0, [searchModule]: { code: 0, data: { body: { item_song: songs } } } });
const searchPayload = mobilePayload([song]);
assert.deepEqual(searchSongsFromPayload(searchPayload), [song]);
assert.deepEqual(searchSongsFromPayload({ req_1: { data: { body: { song: { list: [song] } } } } }), [song]);

(async () => {
  const qrcFetch = async url => url.includes("musicu.fcg")
    ? { ok: true, json: async () => searchPayload }
    : { ok: true, text: async () => qrcResponse };
  const qrc = await fetchQqMusicLyrics({ title: "测试歌曲", artist: "测试歌手", duration: 180 }, qrcFetch);
  assert.equal(qrc.source, "qq-word");
  assert.equal(qrc.text, qrcText);

  let calls = 0;
  const ordinaryFetch = async () => {
    calls += 1;
    if (calls === 1) return { ok: true, json: async () => searchPayload };
    if (calls === 2) return { ok: true, text: async () => "<lyric></lyric>" };
    return { ok: true, text: async () => `${callback}(${JSON.stringify({ code: 0, lyric: Buffer.from(lyric).toString("base64") })})` };
  };
  const ordinary = await fetchQqMusicLyrics({ title: "测试歌曲", artist: "测试歌手", duration: 180 }, ordinaryFetch);
  assert.equal(ordinary.source, "qq-line");
  assert.equal(calls, 3);

  const liveQueries = [];
  const liveFallbackFetch = async (url, options) => {
    if (url.includes("musicu.fcg")) {
      const query = JSON.parse(options.body)[searchModule].param.query;
      liveQueries.push(query);
      return {
        ok: true,
        json: async () => query.includes("Live")
          ? mobilePayload([])
          : searchPayload
      };
    }
    return { ok: true, text: async () => qrcResponse };
  };
  const searchLive = createOnlineLyricsSearch({ getCache: async () => ({}), fetchImplementation: async (url, request) =>
    url.includes('lrclib') ? { ok: true, json: async () => [] } : liveFallbackFetch(url, request) });
  const liveFallback = await searchLive({ title: "测试歌曲 (Live)", artist: "测试歌手", duration: 180, mode: "qq" });
  assert.equal(liveFallback.source, "qq-word");
  assert.deepEqual(liveQueries, ["测试歌曲 (Live) 测试歌手", "测试歌曲 (Live)", "测试歌曲 测试歌手"]);
  const mismatched = await fetchQqMusicLyrics({ title: "测试歌曲", artist: "其他歌手", duration: 180 }, qrcFetch);
  assert.equal(mismatched, null, "An exact title and duration cannot override an unrelated artist");
  const wrongDuration = await fetchQqMusicLyrics({ title: "测试歌曲", artist: "测试歌手", duration: 300 }, qrcFetch);
  assert.equal(wrongDuration, null);
  const unknownArtist = await fetchQqMusicLyrics({ title: "测试歌曲", duration: 180 }, qrcFetch);
  assert.equal(unknownArtist.source, "qq-word");

  const liveSong = { ...song, id: 2, title: `${song.name} (Live)`, interval: 240, grp: [song] };
  const previewOptions = { provider: "qq", title: song.name, artist: "测试歌手", duration: 180 };
  const manual = await searchManualLyrics(previewOptions, { fetchImplementation: async (url, init) => {
    assert.equal(new URL(url).hostname, "u6.y.qq.com");
    const request = JSON.parse(init.body)[searchModule];
    assert.equal(request.method, "DoSearchForQQMusicMobile");
    assert.equal(request.param.query, "测试歌曲 测试歌手");
    return { ok: true, json: async () => mobilePayload([liveSong]) };
  } });
  assert.deepEqual(manual.failedSources, []);
  assert.deepEqual(manual.candidates.map(({ id, title }) => [id, title]), [["1", song.name], ["2", liveSong.title]]);
  let previewCalls = 0;
  const preview = await readManualLyrics(manual.candidates[0], { fetchImplementation: async url => {
    assert.match(url, /lyric_download/);
    if (++previewCalls === 1) return { ok: false, status: 503 };
    return { ok: true, text: async () => qrcResponse };
  } });
  assert.equal(preview?.source, "qq-word");
  assert.equal(previewCalls, 2);
  console.log("QQ Music tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
