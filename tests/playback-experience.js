const assert = require("node:assert/strict");

// Runs in the UI smoke page after its normal checks, with isolated in-memory tracks.
module.exports = async function checkPlaybackExperience(page) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const functional = await page.evaluate(async () => {
    const make = (id, folder = "Y") => ({
      id, path: id, title: id, artist: "Artist", album: "Album", duration: 180,
      metadataLoaded: true, playlists: [], sourceDirectory: folder
    });
    const reports = {};
    const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
    currentView = "library";
    currentPlaylist = null;
    currentCollection = null;
    musicFolders = ["X", "Y"];
    tracks = [make("A", "X"), make("B"), make("C")];
    currentIndex = 1;
    playbackQueueIds = ["A", "B", "C"];
    updateNowPlaying(tracks[1]);
    removeFolder("X");
    reports.removal = { current: tracks[currentIndex]?.id, saved: JSON.parse(localStorage.getItem("medo.playbackState")).trackId };
    reorderTrack("C", "B");
    reports.reorder = tracks[currentIndex]?.id;

    tracks = [make("A"), make("B"), make("C")];
    currentIndex = 1;
    playbackQueueIds = ["A", "B", "C"];
    applyFolderScan({ folder: "Y", tracks: [make("B"), make("C")] });
    reports.scan = { current: tracks[currentIndex]?.id, queue: [...playbackQueueIds] };
    removeFolder("Y");
    reports.removedCurrent = { index: currentIndex, source: audio.getAttribute("src"), title: document.querySelector("#now-title").textContent };

    tracks = ["A", "B", "C"].map((id) => make(id));
    playbackQueueIds = ["A", "B", "C"];
    playbackFailedIds.clear();
    const originalPlay = audio.play;
    let rejectOld;
    let playCalls = 0;
    audio.play = () => {
      playCalls += 1;
      return playCalls === 1 ? new Promise((_resolve, reject) => { rejectOld = reject; }) : Promise.resolve();
    };
    await playTrack(0, true);
    await playTrack(2, true);
    rejectOld(new Error("late decoder failure"));
    await tick();
    reports.staleFailure = { current: tracks[currentIndex]?.id, playCalls };

    let rejectCleared;
    audio.play = () => new Promise((_resolve, reject) => { rejectCleared = reject; });
    await playTrack(0, true);
    clearCurrentPlayback();
    rejectCleared(new Error("failure after clearing playback"));
    await tick();
    reports.clearedFailure = { index: currentIndex, source: audio.getAttribute("src") };

    // A genuine failure of the current request must still recover.
    playbackFailedIds.clear();
    playCalls = 0;
    audio.play = () => ++playCalls === 1 ? Promise.reject(new Error("decoder failure")) : Promise.resolve();
    await playTrack(0, true);
    await tick();
    reports.currentFailure = tracks[currentIndex]?.id;

    // Fix the draw so this checks the first song and a complete shuffled round without chance.
    const originalRandom = Math.random;
    try {
      Math.random = () => 0;
      audio.play = () => Promise.resolve();
      tracks = ["A", "B", "C", "Outside"].map((id, i) => ({ ...make(id), trackNumber: i + 1 }));
      tracks[3].albumArtist = "Different artist";
      playlists = [{ name: "Mix", trackIds: ["C", "A", "B"] }, { name: "Empty", trackIds: [] }];
      openPlaylistView("Mix");
      playMode = "repeat-one";
      playNextIds = ["Outside"];
      const button = document.querySelector("#playlist-shuffle");
      button.click();
      await tick();
      const played = [tracks[currentIndex].id];
      await nextTrack(); played.push(tracks[currentIndex].id);
      await nextTrack(); played.push(tracks[currentIndex].id);
      reports.playlistShuffle = { played, queue: [...playbackQueueIds], mode: playMode, scheduled: [...playNextIds] };
      openPlaylistView("Empty");
      reports.emptyShuffle = !button.hidden && button.disabled;
      currentPlaylist = null;
      currentCollection = { type: "albums", name: "Album", albumArtist: "Artist" };
      render();
      button.click();
      await tick();
      reports.albumShuffle = { queue: [...playbackQueueIds], first: tracks[currentIndex].id };
    } finally {
      Math.random = originalRandom;
      currentPlaylist = null;
      currentCollection = null;
    }

    tracks = [make("Solo")];
    currentIndex = 0;
    playbackQueueIds = ["Solo"];
    playMode = "shuffle";
    shuffleQueueSignature = "";
    playCalls = 0;
    audio.play = () => { playCalls += 1; return Promise.resolve(); };
    audio.dispatchEvent(new Event("ended"));
    await tick();
    reports.singleShuffle = playCalls;
    audio.play = originalPlay;
    // A real cached entry carries metadataKey/retryAt/networkOnly; without them
    // ensureLyrics() treats the seed as stale and replaces it mid-assertion.
    const soloTrack = tracks[0];
    lyricsCache.set("Solo", {
      synced: true,
      networkOnly: true,
      level: "line",
      metadataKey: lyricMetadataKey(soloTrack),
      retryAt: Date.now() + 3600000,
      lines: Array.from({ length: 30 }, (_, i) => ({ start: i, text: `阅读歌词 ${i}` }))
    });
    renderedLyricsState = null;
    currentView = "player";
    render();
    audio.currentTime = 15;
    activeLyricIndex = -1;
    updateLyricsAtTime();
    // Pause at an exact intermediate frame so the interruption assertion is deterministic.
    lyricFollowAnimation.pause();
    lyricFollowAnimation.currentTime = 60;
    const y = () => new DOMMatrixReadOnly(getComputedStyle(lyricsLines).transform).m42;
    const live = y();
    lyricsStage.dispatchEvent(new WheelEvent("wheel", { deltaY: 1, cancelable: true }));
    reports.interruptionDelta = y() - live;
    lyricsStage.dispatchEvent(new WheelEvent("wheel", { deltaY: 350, cancelable: true }));
    const inspected = y();
    const firstLine = lyricsLines.firstElementChild;
    renderPlaybackDetail();
    reports.rerender = { delta: y() - inspected, sameNode: firstLine === lyricsLines.firstElementChild, inspecting: lyricInspectionActive };
    lyricsStage.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    scheduleLyricFollowRestore();
    return reports;
  });
  assert.deepEqual(functional.removal, { current: "B", saved: "B" });
  assert.equal(functional.reorder, "B");
  assert.deepEqual(functional.scan, { current: "B", queue: ["B", "C"] });
  assert.deepEqual(functional.removedCurrent, { index: -1, source: null, title: "未选择歌曲" });
  assert.deepEqual(functional.staleFailure, { current: "C", playCalls: 2 });
  assert.deepEqual(functional.clearedFailure, { index: -1, source: null });
  assert.equal(functional.currentFailure, "B");
  assert.deepEqual(functional.playlistShuffle, { played: ["A", "B", "C"], queue: ["C", "A", "B"], mode: "shuffle", scheduled: [] });
  assert.equal(functional.emptyShuffle, true);
  assert.deepEqual(functional.albumShuffle, { queue: ["A", "B", "C"], first: "B" });
  assert.equal(functional.singleShuffle, 1);
  assert.ok(Math.abs(functional.interruptionDelta) < .1, "Wheel scrolling must begin at the visible pose without jumping");
  assert.deepEqual(functional.rerender, { delta: 0, sameNode: true, inspecting: true });
  const wheelMotion = await page.evaluate(() => {
    const y = () => new DOMMatrixReadOnly(getComputedStyle(lyricsLines).transform).m42;
    const wheel = (deltaY, deltaMode = 0) => lyricsStage.dispatchEvent(new WheelEvent("wheel", { deltaY, deltaMode, cancelable: true }));
    freezeLyricFollow();
    lyricInspectionOffset = clampLyricInspectionOffset(-700);
    lyricsLines.style.transform = `translateY(${lyricInspectionOffset}px)`;
    const start = y();
    wheel(120);
    const target = lyricInspectionOffset;
    lyricFollowAnimation.pause();
    lyricFollowAnimation.currentTime = 70;
    const middle = y();
    wheel(-40);
    const reverseStart = y();
    const reverseTarget = lyricInspectionOffset;
    lyricFollowAnimation.finish();
    const lineStart = y();
    wheel(1, 1);
    const lineDelta = lyricInspectionOffset - lineStart;
    lyricFollowAnimation.finish();
    return { start, target, middle, reverseStart, reverseTarget, lineDelta };
  });
  assert.ok(wheelMotion.middle < wheelMotion.start && wheelMotion.middle > wheelMotion.target);
  assert.ok(Math.abs(wheelMotion.reverseStart - wheelMotion.middle) < .1);
  assert.ok(wheelMotion.reverseTarget > wheelMotion.middle, "Reverse wheel input must immediately reverse direction");
  assert.ok(Math.abs(wheelMotion.lineDelta + 32 * .72) < .1, "Line-mode wheels must normalize their units");
  await page.waitForTimeout(5100);
  assert.equal(await page.evaluate(() => lyricInspectionActive), true, "Hovering readers must retain their place");
  await page.locator("#restore-lyric-follow").click();
  assert.equal(await page.evaluate(() => lyricInspectionActive), false);

  await page.locator('.lyric-line[data-start="15"]').click();
  await page.waitForTimeout(400);
  const selectedState = await page.locator('.lyric-line.selected').evaluate((line) => ({
    color: getComputedStyle(line).color, opacity: getComputedStyle(line).opacity,
    animation: getComputedStyle(line).animationName
  }));
  assert.notEqual(selectedState.color, "rgba(0, 0, 0, 0)");
  assert.equal(selectedState.opacity, "1");
  assert.equal(selectedState.animation, "none");
  const neighbour = page.locator('.lyric-line[data-start="16"]');
  const opacityBefore = await neighbour.evaluate(line => getComputedStyle(line).opacity);
  await page.locator('.lyric-line[data-start="14"]').hover();
  await page.waitForTimeout(250);
  assert.equal(await neighbour.evaluate(line => getComputedStyle(line).opacity), opacityBefore,
    "Hovering a lyric must not fade unrelated lyrics");
  const restoreMask = await page.locator('#restore-lyric-follow').evaluate(button => {
    const masks = [];
    for (let element = button; element; element = element.parentElement) masks.push(getComputedStyle(element).maskImage);
    return masks;
  });
  assert.ok(restoreMask.every(mask => mask === "none"), "Return button must remain outside the changing lyric mask");
  const restoreLayout = await page.locator('#restore-lyric-follow').evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const viewport = document.querySelector('.lyrics-viewport').getBoundingClientRect();
    const stage = button.parentElement.getBoundingClientRect();
    return { gap: bounds.top - viewport.bottom, bottomSpace: stage.bottom - bounds.bottom };
  });
  assert.ok(restoreLayout.gap >= 4 && restoreLayout.bottomSpace >= 4,
    'Return button occupies its own space below the clipped lyric viewport');
  await page.locator('#restore-lyric-follow').click();

  const motion = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const button = document.querySelector("#volume-button");
    const activeRow = document.querySelector(".queue-item.active");
    activeRow.focus();
    renderPlaybackDetail();
    const keptQueueFocus = activeRow === document.activeElement && activeRow.getAttribute("aria-current") === "true";
    animatePlayerToolButton(button);
    await wait(70);
    const previous = getComputedStyle(button).transform;
    animatePlayerToolButton(button);
    const restart = button.getAnimations().find((animation) => animation.effect.target === button).effect.getKeyframes()[0].transform;
    for (let i = 0; i < 6; i += 1) {
      document.querySelector("#toggle-detail-queue").click();
      await wait(45);
    }
    await wait(420);
    const queue = document.querySelector(".detail-queue");
    const queueState = { visible: getComputedStyle(queue).visibility, opacity: getComputedStyle(queue).opacity, width: queue.style.width };
    const closing = closePlaybackDetail();
    await wait(60);
    openPlaybackDetail();
    await closing;
    await wait(430);
    return { previous, restart, queueState, keptQueueFocus, view: currentView,
      closingClass: document.querySelector("main").classList.contains("playback-detail-closing"),
      exitingClass: document.body.classList.contains("playback-detail-exiting") };
  });
  assert.equal(motion.restart, motion.previous, "Repeated effects must continue from the visible pose");
  assert.deepEqual(motion.queueState, { visible: "visible", opacity: "1", width: "" });
  assert.equal(motion.view, "player");
  assert.ok(motion.keptQueueFocus, "Refreshing the playback detail should retain the focused queue row");
  assert.equal(motion.closingClass, false);
  assert.equal(motion.exitingClass, false);

  const immediateReopen = await page.evaluate(async () => {
    const exit = closePlaybackDetail();
    openPlaybackDetail();
    await exit;
    await new Promise((resolve) => setTimeout(resolve, 450));
    return { view: currentView, opacity: getComputedStyle(document.querySelector("#playback-detail")).opacity,
      expanded: document.querySelector("#open-playback-detail").getAttribute("aria-expanded") };
  });
  assert.deepEqual(immediateReopen, { view: "player", opacity: "1", expanded: "true" }, "Same-frame reopen must not run a stale exit animation");
  await page.evaluate(() => closePlaybackDetail());
  const cover = page.locator("#open-playback-detail");
  await cover.hover();
  await page.waitForTimeout(350);
  assert.equal(await cover.locator(".mini-cover-overlay").evaluate((element) => getComputedStyle(element).opacity), "1");
  await cover.focus();
  await page.keyboard.press("Enter");
  assert.equal(await cover.getAttribute("aria-expanded"), "true");
  assert.equal(await cover.getAttribute("aria-label"), "返回上一页");
  await page.waitForTimeout(450);
  await page.screenshot({ path: require("node:path").join(__dirname, "artifacts", "cover-hover.png") });

  await page.evaluate(() => {
    lyricsStage.dispatchEvent(new WheelEvent("wheel", { deltaY: 200, cancelable: true }));
    animatePlayerToolButton(document.querySelector("#volume-button"));
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: require("node:path").join(__dirname, "artifacts", "experience-detail.png") });

  await page.emulateMedia({ reducedMotion: "reduce" });
  const motionWithSystemPreference = await page.evaluate(async () => {
    const exit = closePlaybackDetail();
    const flight = document.querySelector(".detail-cover-flight");
    const animation = flight.getAnimations()[0];
    animation.pause();
    animation.currentTime = 95;
    const main = document.querySelector("main");
    const sidebar = document.querySelector(".sidebar");
    const layers = [main, sidebar, document.querySelector("#playback-detail"), document.querySelector(".lyrics-viewport")];
    for (const el of layers) {
      const effect = el.getAnimations().find(a => a.id === "detail-page-switch");
      effect.pause();
      effect.currentTime = 160;
    }
    const layerOpacities = () => layers.map(el => Number(getComputedStyle(el).opacity));
    const exitingOpacities = layerOpacities();
    const before = flight.getBoundingClientRect();
    openPlaybackDetail();
    const after = flight.getBoundingClientRect();
    const enteringOpacities = layerOpacities();
    const movement = flight.getAnimations()[0].effect.getKeyframes();
    const returning = flight.getAnimations()[0];
    const returnTime = returning.effect.getTiming().duration - returning.currentTime;
    const title = document.querySelector("#detail-title");
    const revealed = title.getAnimations().some(effect => effect.effect.getKeyframes().some(frame => frame.transform?.includes("translate")));
    await exit;
    await Promise.all(flight.getAnimations().map(effect => effect.finished));
    const button = document.querySelector("#volume-button");
    animatePlayerToolButton(button);
    return { reversedInPlace: Math.max(Math.abs(before.x - after.x), Math.abs(before.y - after.y), Math.abs(before.width - after.width)) < 1,
      continuousLayers: exitingOpacities.every((opacity, i) => Math.abs(opacity - enteringOpacities[i]) < .025),
      visibleUnderlay: exitingOpacities[0] > 0 && exitingOpacities[0] < 1 && main.inert && sidebar.inert,
      moving: movement[0].transform !== movement.at(-1).transform, shorterReturn: returnTime < returning.effect.getTiming().duration, revealed,
      toolMovement: button.getAnimations().some(effect => effect.effect.getKeyframes().some(frame => frame.transform?.includes("scale"))),
      clean: !document.querySelector(".detail-cover-flight") && !document.body.classList.contains("cover-in-transit") };
  });
  assert.deepEqual(motionWithSystemPreference, { reversedInPlace: true, continuousLayers: true, visibleUnderlay: true,
    moving: true, shorterReturn: true, revealed: true, toolMovement: true, clean: true });
  await page.evaluate(() => closePlaybackDetail());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log("Playback and experience regressions passed: identity, stale requests, single shuffle, lyric reading, interruptible motion");
};
