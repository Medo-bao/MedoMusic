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

    // Queue edits can arrive before the new media source resolves, while C is still displayed.
    replacePlaybackQueue(["B", "A"]);
    const switching = playTrack(1, true);
    const added = enqueueTracks(["B", "C"], true);
    await switching;
    reports.switchQueue = { current: tracks[currentIndex]?.id, added, queue: [...playbackQueueIds], next: [...playNextIds] };
    replacePlaybackQueue(["A", "B", "C"]);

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

    tracks = [make("A"), make("Unreadable")];
    currentIndex = 0;
    playbackQueueIds = ["Unreadable"];
    playMode = "sequence";
    updateNowPlaying(tracks[0]);
    const originalLoad = audio.load;
    audio.load = () => queueMicrotask(() => audio.dispatchEvent(new Event("error")));
    try {
      await playTrack(1, true);
      const toast = document.querySelector("#playback-error-toast");
      toast.classList.remove("visible");
      await playTrack(1, true);
      reports.terminalFailure = {
        selected: tracks[currentIndex]?.id, shown: document.querySelector("#now-title").textContent,
        reportedOnRetry: toast.classList.contains("visible")
      };
    } finally {
      audio.load = originalLoad;
    }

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
    activeLyricIndex = null;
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
  assert.deepEqual(functional.switchQueue, { current: "B", added: 1, queue: ["B", "C", "A"], next: ["C"] });
  assert.deepEqual(functional.terminalFailure, { selected: "Unreadable", shown: "Unreadable", reportedOnRetry: true });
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
  const selectedState = await page.locator('.lyric-line.active.selected').evaluate(line => {
    const style = getComputedStyle(line);
    return {
      gradient: style.backgroundImage, selection: style.backgroundColor, clip: style.backgroundClip,
      opacity: style.opacity, animation: style.animationName
    };
  });
  assert.match(selectedState.gradient, /linear-gradient/);
  assert.notEqual(selectedState.selection, "rgba(0, 0, 0, 0)");
  assert.equal(selectedState.clip, "text, border-box");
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

  const prelude = await page.evaluate(async () => {
    const track = tracks[currentIndex];
    const originalLyrics = lyricsCache.get(track.id);
    const originalWordLyrics = wordLyricsEnabled;
    const lines = originalLyrics.lines.map((line, index) => {
      const start = 5 + index * 2;
      return { ...line, start, words: [{ start, end: start + 2, text: line.text }] };
    });
    const seek = seconds => {
      seekPlaybackTo(seconds);
      audio.dispatchEvent(new Event("timeupdate"));
    };
    const snapshot = () => ({
      near: lyricsLines.firstElementChild.classList.contains("near"),
      active: lyricsLines.querySelector(".lyric-line.active")?.dataset.start ?? null,
      offset: new DOMMatrixReadOnly(getComputedStyle(lyricsLines).transform).m42
    });
    try {
      wordLyricsEnabled = true;
      audio.currentTime = 2;
      lyricsCache.set(track.id, { ...originalLyrics, level: "word", lines });
      renderLyrics(track);
      const opened = snapshot();
      seek(35);
      await lyricFollowAnimation?.finished;
      const verse = snapshot();
      seek(2);
      await lyricFollowAnimation?.finished;
      const returned = snapshot();

      lyricsStage.dispatchEvent(new WheelEvent("wheel", { deltaY: 350, cancelable: true }));
      await lyricFollowAnimation?.finished;
      const browsing = snapshot();
      seek(35.7);
      const active = lyricsLines.querySelector(".lyric-line.active");
      const inspectedSeek = { ...snapshot(), fill: parseFloat(active.style.getPropertyValue("--line-progress")) };
      seek(2);
      document.querySelector("#restore-lyric-follow").click();
      await lyricFollowAnimation?.finished;
      const restored = snapshot();
      return { opened, verse, returned, browsing, inspectedSeek, restored };
    } finally {
      wordLyricsEnabled = originalWordLyrics;
      audio.currentTime = 15;
      lyricsCache.set(track.id, originalLyrics);
      renderLyrics(track);
    }
  });
  assert.deepEqual(prelude.opened, { near: true, active: null, offset: 0 });
  assert.equal(prelude.verse.active, "35");
  assert.ok(prelude.verse.offset < -100);
  assert.deepEqual(prelude.returned, prelude.opened, "Seeking into the introduction restores the initial lyric position");
  assert.ok(prelude.browsing.offset < -100);
  assert.equal(prelude.inspectedSeek.offset, prelude.browsing.offset, "Seeking does not interrupt manual browsing");
  assert.equal(prelude.inspectedSeek.active, "35");
  assert.ok(Math.abs(prelude.inspectedSeek.fill - 37) < .1, "A paused seek immediately updates the word fill during browsing");
  assert.deepEqual(prelude.restored, prelude.opened, "Restoring follow while in the introduction returns to the first lyric");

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
    const animation = coverFlight.animation;
    animation.pause();
    animation.currentTime = 95;
    const main = document.querySelector("main");
    const sidebar = document.querySelector(".sidebar");
    const layers = [main, sidebar, document.querySelector(".lyrics-stage"), document.querySelector(".lyrics-viewport")];
    const effects = layers.map(el => el.getAnimations().find(a => a.id === "detail-page-switch"));
    for (const effect of effects) effect.pause();
    const layerOpacities = () => layers.map(el => Number(getComputedStyle(el).opacity));
    for (const time of [60, 120, 200, 260, 300]) {
      for (const effect of effects) effect.currentTime = time;
      const [library, , stage, lyrics] = layerOpacities();
      if (library * stage * lyrics > .001) throw new Error("Library and lyric text overlap during the handoff");
    }
    for (const effect of effects) effect.currentTime = 160;
    const exitingOpacities = layerOpacities();
    const before = flight.getBoundingClientRect();
    openPlaybackDetail();
    const after = flight.getBoundingClientRect();
    const enteringOpacities = layerOpacities();
    const frame = document.querySelector(".detail-track .detail-cover-frame");
    const sameCoverMaterial = getComputedStyle(flight).boxShadow === getComputedStyle(frame).boxShadow &&
      getComputedStyle(flight, "::before").opacity === getComputedStyle(frame, "::before").opacity;
    const stableQueueBackdrop = getComputedStyle(document.querySelector("#playback-detail")).opacity === "1" &&
      getComputedStyle(document.querySelector(".detail-layout")).opacity === "1";
    const returning = coverFlight.animation;
    const movement = returning.effect.getKeyframes();
    const returnTime = returning.effect.getTiming().duration - returning.currentTime;
    const title = document.querySelector("#detail-title");
    const revealed = title.getAnimations().some(effect => effect.effect.getKeyframes().some(frame => frame.transform?.includes("translate")));
    await exit;
    await returning.finished;
    const button = document.querySelector("#volume-button");
    animatePlayerToolButton(button);
    return { reversedInPlace: Math.max(Math.abs(before.x - after.x), Math.abs(before.y - after.y), Math.abs(before.width - after.width)) < 1,
      continuousLayers: exitingOpacities.every((opacity, i) => Math.abs(opacity - enteringOpacities[i]) < .025),
      visibleUnderlay: exitingOpacities[0] > 0 && exitingOpacities[0] < 1 && main.inert && sidebar.inert,
      moving: movement[0].transform !== movement.at(-1).transform, shorterReturn: returnTime < returning.effect.getTiming().duration, revealed,
      sameCoverMaterial, stableQueueBackdrop,
      toolMovement: button.getAnimations().some(effect => effect.effect.getKeyframes().some(frame => frame.transform?.includes("scale"))),
      clean: !document.querySelector(".detail-cover-flight") && !document.body.classList.contains("cover-in-transit") };
  });
  assert.deepEqual(motionWithSystemPreference, { reversedInPlace: true, continuousLayers: true, visibleUnderlay: true,
    moving: true, shorterReturn: true, revealed: true, sameCoverMaterial: true, stableQueueBackdrop: true, toolMovement: true, clean: true });
  await page.evaluate(() => {
    tracks = Array.from({ length: 35 }, (_, index) => ({
      id: `queue-menu-${index}`, path: `E:/Queue-${index}.wav`, title: `队列歌曲 ${index}`,
      artist: "Artist", album: "Album", duration: 80, metadataLoaded: true, playlists: []
    }));
    replacePlaybackQueue(tracks.map(track => track.id));
    playlists = [{ name: "队列验证歌单", trackIds: [] }];
    currentIndex = 0;
    wideDetailQueueVisible = true;
    detailQueueDrawerOpen = false;
    syncDetailQueue();
    updateNowPlaying(tracks[0]);
  });
  const queue = page.locator("#detail-queue-list");
  const row = index => queue.locator(`.queue-item[data-track-id="queue-menu-${index}"]`);
  const menu = page.locator(".glass-menu");
  const item = name => menu.getByRole("menuitem", { name, exact: true });
  const rightClick = index => row(index).click({ button: "right" });
  await rightClick(0);
  assert.equal(await item("移至下一首").isDisabled(), true);
  assert.equal(await item("删除").count(), 0);
  await page.keyboard.press("Escape");

  await row(3).press("Shift+F10");
  await item("移至下一首").click();
  assert.equal(await row(3).evaluate(button => document.activeElement === button), true);
  assert.deepEqual(await page.evaluate(() => ({
    current: tracks[currentIndex].id, first: playbackQueueIds.slice(0, 3), next: playNextIds
  })), { current: "queue-menu-0", first: ["queue-menu-0", "queue-menu-3", "queue-menu-1"], next: ["queue-menu-3"] });
  await rightClick(3);
  await item("添加到").hover();
  await item("队列验证歌单").click();
  await rightClick(3);
  await item("收藏").click();

  await row(3).press("Shift+F10");
  await item("从播放队列移除").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await row(3).evaluate(button => document.activeElement === button), true);
  await row(3).press("Shift+F10");
  await item("从播放队列移除").click();
  await row(3).waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => ({
    current: tracks[currentIndex].id, next: playNextIds, keptLibrary: tracks.some(track => track.id === "queue-menu-3"),
    members: playlists[0].trackIds, favorite: favorites.has("queue-menu-3"), focus: document.activeElement.dataset.trackId
  })), {
    current: "queue-menu-0", next: [], keptLibrary: true, members: ["queue-menu-3"], favorite: true, focus: "queue-menu-1"
  });

  await rightClick(1);
  await item("播放").click();
  await page.waitForFunction(() => tracks[currentIndex]?.id === "queue-menu-1" && !pendingTrackPlayback);
  assert.deepEqual(await page.evaluate(() => playbackQueueIds.slice(0, 3)), ["queue-menu-0", "queue-menu-1", "queue-menu-2"]);
  const playCalls = await page.evaluate(() => window.__mediaPlayCalls);
  await rightClick(1);
  await item("从播放队列移除").click();
  await page.waitForFunction(() => tracks[currentIndex]?.id === "queue-menu-2" && !pendingTrackPlayback);
  assert.equal(await page.evaluate(() => window.__mediaPlayCalls), playCalls, "Removing the paused current song stays paused");

  const wideViewport = page.viewportSize();
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForFunction(() => compactPlaybackDetail.matches && !closeDetailQueueButton.hidden);
  const queueToggle = page.locator("#toggle-detail-queue");
  await queueToggle.focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => document.activeElement.id === "close-detail-queue");
  await queue.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await rightClick(34);
  await item("从播放队列移除").waitFor();
  const bounds = await menu.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width &&
    bounds.y + bounds.height <= viewport.height, "The menu stays in bounds on a virtualized row in the compact drawer");
  await queue.evaluate(element => { element.scrollTop = 0; });
  await menu.waitFor({ state: "detached" });
  await page.locator("#close-detail-queue").focus();
  await page.setViewportSize(wideViewport);
  await page.waitForFunction(() => closeDetailQueueButton.hidden);
  assert.equal(await queueToggle.evaluate(button => button === document.activeElement), true,
    "Widening the window returns focus from the compact close button to the queue toggle");
  await page.evaluate(() => {
    replacePlaybackQueue([tracks[currentIndex].id]);
    renderPlaybackDetail();
  });
  await rightClick(2);
  await item("从播放队列移除").click();
  await page.waitForFunction(() => currentView !== "player" && currentIndex === -1 && !playbackQueueIds.length);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log("Playback and experience regressions passed: playback errors, queue actions and keyboard focus, lyric reading and interruptible motion");
};
