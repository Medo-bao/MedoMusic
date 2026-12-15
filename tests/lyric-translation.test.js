const assert = require("node:assert/strict");
const { test } = require("node:test");
const { providerRows, alignTranslation, neteaseTranslation } = require("../src/lyric-alignment");
const { translateLyrics } = require("../src/lyric-translation");
const { fetchNeteaseLyrics } = require("../src/netease-eapi");
const { readManualLyrics } = require("../src/manual-lyrics");

const track = { title: "Fixture", artist: "Singer", duration: 90 };
const netease = {
  lrc: { lyric: "[00:01]Come home\n[00:08]Watch the sky\n[00:11]Under the moon" },
  tlyric: { lyric: "[00:01]回家吧\n[00:08]仰望天空\n[00:11]月光之下" }
};

test("original text aligns split and joined karaoke rows without borrowing a neighbouring translation", () => {
  const rows = providerRows("[00:01]Come\n[00:04]home!\n[00:08]Watch the sky, under the moon\n[00:15]Another song");
  assert.deepEqual(neteaseTranslation(netease, rows), ["回家吧", "回家吧", "仰望天空 月光之下", ""]);
  const moved = providerRows("[00:08]Watch the sky under\n[00:14]the moon");
  assert.deepEqual(neteaseTranslation(netease, moved), ["仰望天空", "月光之下"]);
  const spelling = providerRows("[00:02.30]この花のにおいがする");
  assert.deepEqual(alignTranslation(spelling, providerRows("[00:02]この花の匂いがする"), ["闻到花香"]), ["闻到花香"]);
  assert.deepEqual(alignTranslation(spelling, providerRows("[00:05]この花の匂いがする"), ["闻到花香"]), [""]);
  const repeated = providerRows("[00:02][00:10]鐘の音\n[00:15]Good night");
  const shifted = providerRows("[00:04]钟の音\n[00:12]鐘の音\n[00:15]Good morning");
  assert.deepEqual(alignTranslation(shifted, repeated, ["第一次钟声", "第二次钟声", "晚安"]),
    ["第一次钟声", "第二次钟声", ""]);
});

test("manual and automatic NetEase picks retain inline translations with YRC metadata", async () => {
  const payload = { ...netease, yrc: { lyric: '{"t":0,"c":[{"tx":"演唱"}]}\n[1000,4000](1000,1500,0)Come\n[4000,4000](4000,2700,0)home' } };
  const fetchImplementation = async (_url, init) => init.method === "POST" ? Response.json(payload)
    : Response.json({ result: { songs: [{ id: 8, name: track.title, ar: [{ name: track.artist }], dt: 90000 }] } });
  const auto = await fetchNeteaseLyrics(track, fetchImplementation);
  const manual = await readManualLyrics({ ...track, provider: "netease", id: 8 }, { fetchImplementation });
  for (const result of [auto, manual]) {
    assert.equal(result.source, "netease-word");
    assert.deepEqual(result.translation, ["", "回家吧", "回家吧"]);
    assert.equal(result.text, payload.yrc.lyric);
  }
});

test("QQ and NetEase fill gaps in order, leaving unmatched lines untranslated", async () => {
  const calls = [], progress = [];
  const fetchImplementation = async input => {
    const url = new URL(input);
    calls.push(url.hostname);
    if (url.hostname === "c.y.qq.com") {
      assert.equal(url.searchParams.get("songmid"), "qq-recording");
      const encode = text => Buffer.from(text).toString("base64");
      return new Response("MusicJsonCallback_lrc(" + JSON.stringify({ code: 0,
        lyric: encode(netease.lrc.lyric), trans: encode("[00:01]回来吧\n[00:08]//") }) + ")");
    }
    if (url.pathname.includes("cloudsearch")) {
      return Response.json({ result: { songs: [{ id: 8, name: track.title, ar: [{ name: track.artist }], dt: 90000 }] } });
    }
    if (url.pathname.includes("song/lyric")) return Response.json(netease);
    throw new Error("Unexpected request");
  };
  const values = await translateLyrics({ ...track, source: "qq-word", translationId: "qq-recording",
    lines: ["Come home", "Watch the sky", "Look ahead", "Already saved"], starts: [1, 8, 18, 21]
  }, { cached: ["", "", "", "已有译文"], fetchImplementation, onProgress: rows => progress.push(rows) });
  assert.deepEqual(values, ["回来吧", "仰望天空", "", "已有译文"]);
  assert.deepEqual(progress.at(-1), ["回来吧", "仰望天空", "", "已有译文"]);
  assert.deepEqual(calls, ["c.y.qq.com", "music.163.com", "music.163.com"]);
});

test("provider failures preserve known rows and never submit missing lyrics to another service", async () => {
  const calls = [];
  const result = await translateLyrics({ ...track, lines: ["One", "Two", "Three", "Two"], starts: [1, 3, 5, 7] }, {
    cached: ["一", "", "三", ""],
    fetchImplementation: async (input, init) => {
      const url = new URL(input);
      calls.push([url.hostname, url.search + (init.body || "")]);
      throw new Error("provider unavailable");
    }
  });
  assert.deepEqual(result, ["一", "", "三", ""]);
  assert.deepEqual(calls.map(([host]) => host), ["music.163.com", "u6.y.qq.com"]);
  for (const [, query] of calls) assert.doesNotMatch(query, /Two/);
});

test("long provider translations keep their indices past 240 even when the middle is missing", async () => {
  const lines = Array.from({ length: 257 }, (_, i) => "Verse " + i);
  const starts = lines.map((_, i) => i * 3);
  const stamp = i => `[${Math.floor(starts[i] / 60)}:${String(starts[i] % 60).padStart(2, "0")}]`;
  const calls = [];
  const values = await translateLyrics({ ...track, lines, starts, source: "netease-word", translationId: 8 }, {
    fetchImplementation: async input => {
      const url = new URL(input);
      calls.push(url.hostname);
      if (url.pathname !== "/api/song/lyric") throw new Error("offline");
      return Response.json({
        lrc: { lyric: lines.map((line, i) => stamp(i) + line).join("\n") },
        tlyric: { lyric: lines.map((_, i) => i >= 24 && i < 48 ? "" : stamp(i) + "歌词 " + i).join("\n") }
      });
    }
  });
  assert.deepEqual(calls, ["music.163.com", "u6.y.qq.com"]);
  assert.deepEqual(values, lines.map((line, i) => i >= 24 && i < 48 ? "" : line.replace("Verse", "歌词")));
});
