const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkAppearance(page) {
  const destination = path.join(__dirname, 'artifacts', 'appearance');
  fs.mkdirSync(destination, { recursive: true });
  await page.evaluate(() => {
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    const art = (first, second, label) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 600 });
      const ctx = canvas.getContext('2d');
      const sky = ctx.createLinearGradient(0, 0, 200, 600);
      sky.addColorStop(0, first); sky.addColorStop(1, second);
      ctx.fillStyle = sky; ctx.fillRect(0, 0, 600, 600);
      ctx.fillStyle = '#fff8df'; ctx.beginPath(); ctx.arc(410, 185, 68, 0, Math.PI * 2); ctx.fill();
      for (let layer = 0; layer < 4; layer++) {
        ctx.fillStyle = ['#26374755', '#1c344977', '#192a4288', '#102033aa'][layer];
        ctx.beginPath(); ctx.moveTo(0, 290 + layer * 62);
        ctx.bezierCurveTo(160, 170 + layer * 72, 320, 400 + layer * 26, 600, 240 + layer * 62);
        ctx.lineTo(600, 600); ctx.lineTo(0, 600); ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = '#fff'; ctx.font = '30px Segoe UI'; ctx.fillText(label, 42, 510);
      ctx.font = '14px Segoe UI'; ctx.fillText('MEDOMUSIC / APPEARANCE STUDY', 44, 542);
      return canvas.toDataURL();
    };
    window.__appearanceArt = [art('#ba6151', '#f4c49b', 'T I D E S'), art('#2d7f98', '#a6ddc8', 'N I G H T F A L L'), art('#e7e3d4', '#f6f4e8', 'D A Y L I G H T')];
    const names = ['潮汐之间', '晚风经过', '街灯与远方', '漫长的夏日来信', '浮光', '最后一班电车'];
    tracks = Array.from({ length: 30 }, (_, i) => ({
      id: `appearance-${i}`, title: names[i % names.length], artist: ['海岸来信', '夜航电台', '南方回声'][i % 3],
      album: ['潮汐之间', '夜色手记', '晴日'][i % 3], cover: __appearanceArt[i % 3],
      duration: 246 + i, format: 'FLAC', metadataLoaded: true, playlists: ['夜航精选']
    }));
    playlists = [{ name: '夜航精选', trackIds: tracks.map(track => track.id) }];
    favorites = new Set([tracks[0].id, tracks[3].id]);
    playbackQueueIds = tracks.slice(0, 8).map(track => track.id);
    currentIndex = 0; currentPlaylist = null; currentCollection = null; currentView = 'library';
    currentSort = 'songs'; librarySort = 'added'; query = ''; selectedTrackIds.clear();
    detailTrackVisible = true; wideDetailQueueVisible = true; detailQueueDrawerOpen = false; syncDetailQueue();
    sidebarCollapsed = false; sidebarWidth = 220;
    document.querySelector('.app-shell').classList.remove('sidebar-collapsed');
    document.documentElement.style.setProperty('--sidebar-width', '220px');
    applyDisplayMode('thumbnail'); applyThemeColors('#2864ff', '#d934ff');
    lyricInspectionActive = false; activeLyricIndex = null; wordLyricsEnabled = true;
    const lines = ['沿着海岸，等一阵晚风', '让城市的灯火慢慢亮起', '你说远方，还有新的风景', '我们走过潮汐之间', '把今天写进明天的信', '听见每一个平凡的瞬间', '都在夜色里轻轻回应'];
    for (const track of tracks) lyricsCache.set(track.id, { synced: true, networkOnly: true, level: 'word', lines: lines.map((text, i) => ({ start: i * 8, text, words: [{ start: i * 8, end: (i + 1) * 8, text }] })) });
    Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: 28 });
    document.querySelector('#current-time').textContent = '0:28';
    document.querySelector('#duration').textContent = '4:06';
    progress.value = 28 / 246 * 100; updateRangeGradient(progress, 28 / 246);
    render(); updateNowPlaying(tracks[0]); updatePlayButtonState(true);
  });
  const settle = () => page.waitForTimeout(550);
  const shot = name => page.screenshot({ path: path.join(destination, `${name}.png`) });
  const assertPlayButtonFeedback = async () => {
    const play = page.locator('#play-button');
    const surface = () => play.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.color, style.backgroundImage];
    });
    await page.mouse.move(4, 4);
    const resting = await surface();
    await play.hover();
    assert.deepEqual(await surface(), resting, 'Hover keeps the playback icon readable over its gradient');
    await page.mouse.down();
    try {
      assert.deepEqual(await surface(), resting, 'Press keeps the icon and its gradient');
    } finally {
      await page.mouse.move(4, 4);
      await page.mouse.up();
    }
  };
  const assertLyricsVisible = async () => {
    assert.equal(await page.locator('.playback-detail').evaluate(el => getComputedStyle(el).opacity), '1', 'Real lyrics entry restores surface opacity after exit');
    assert.equal(await page.locator('.detail-layout').evaluate(el => getComputedStyle(el).opacity), '1');
    assert.ok(await page.locator('.lyric-line.active').isVisible());
  };
  await page.setViewportSize({ width: 1280, height: 820 });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { applyTheme(theme); currentView = 'library'; currentPlaylist = null; render(); }, theme);
    await settle(); await shot(`library-${theme}`);
    await assertPlayButtonFeedback();
    assert.ok(await page.evaluate(() => document.querySelector('.track-list').getBoundingClientRect().top - document.querySelector('.pivot-bar').getBoundingClientRect().bottom >= 12), 'Tabs and list have breathing room instead of touching borders');
    for (const mode of ['thumbnail', 'compact']) {
      for (const count of [1, 3, 0]) {
        const geometry = await page.evaluate(({ mode, count }) => {
          applyDisplayMode(mode); currentView = 'favorites';
          favorites = new Set(tracks.slice(0, count).map(track => track.id)); render();
          const list = document.querySelector('#track-list');
          const bounds = list.getBoundingClientRect();
          const rows = [...list.querySelectorAll('.track-row')].map(row => row.getBoundingClientRect());
          return { height: bounds.height, shadow: getComputedStyle(list).boxShadow,
            left: rows.length ? rows[0].left - bounds.left : 0,
            right: rows.length ? bounds.right - rows[0].right : 0,
            top: rows.length ? rows[0].top - bounds.top : 0,
            bottom: rows.length ? bounds.bottom - rows.at(-1).bottom : 0 };
        }, { mode, count });
        if (count) {
          assert.equal(geometry.top, 0, `${mode}: no top inset`);
          assert.equal(geometry.bottom, geometry.top, `${mode}: matching bottom inset`);
          assert.equal(geometry.left, geometry.top, `${mode}: matching left inset`);
          assert.equal(geometry.right, geometry.top, `${mode}: matching right inset`);
        } else {
          assert.equal(geometry.height, 0, 'Empty song list occupies no frame height');
          assert.equal(geometry.shadow, 'none', 'Removing the last song leaves no outline');
          assert.equal(await page.locator('#playlist-meta').textContent(), '0 首歌曲 · 0 分钟');
        }
        assert.equal(await page.locator('#playlist-play-all').isDisabled(), count === 0);
      }
    }
    await settle(); await shot(`empty-playlist-${theme}`);
    await page.evaluate(() => {
      window.__savedAppearancePlaylists = playlists;
      playlists = [playlists[0], ...Array.from({length: 5}, (_, i) => ({name: i === 0 ? 'LongPlaylistName'.repeat(15) : `精选歌单 ${i}`, trackIds: i ? [tracks[i].id] : []}))];
      applyDisplayMode('thumbnail'); currentView = 'library'; currentPlaylist = playlists[1].name; render();
    });
    assert.equal(await page.locator('#track-list').evaluate(el => el.getBoundingClientRect().height), 0, 'Named empty playlist also has no residual frame');
    await page.evaluate(() => { currentPlaylist = null; currentView = 'playlists'; render(); });
    assert.equal(await page.locator('#track-list').evaluate(el => getComputedStyle(el).boxShadow), 'none', 'Playlist overview has no enclosing outline');
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Long playlist names cannot widen the overview');
    assert.equal(await page.locator('.playlist-overview-item strong').nth(1).evaluate(el => getComputedStyle(el).textOverflow), 'ellipsis');
    await settle(); await shot(`playlist-overview-${theme}`);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.playlist-overview-item').first().hover();
    await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.playlist-overview-cover')).transform).m42 < -2.9);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => { playlists = window.__savedAppearancePlaylists; favorites = new Set([tracks[0].id, tracks[3].id]); currentView = 'library'; });
    await page.evaluate(() => { currentPlaylist = '夜航精选'; render(); });
    await settle(); await shot(`playlist-${theme}`);
    assert.equal(await page.locator('.track-title').first().evaluate(el => getComputedStyle(el).fontWeight), '450', 'Song names keep their original weight');
    const glass = await page.evaluate(() => {
      const root = document.documentElement, material = root.dataset.windowMaterial;
      root.dataset.windowMaterial = 'blur';
      const read = () => ({ background: getComputedStyle(document.querySelector('.glass-background-tint')).background,
        sidebar: getComputedStyle(document.querySelector('.sidebar'), '::before').maskImage,
        list: getComputedStyle(document.querySelector('.track-list')).boxShadow });
      const original = read();
      applyThemeColors('#008060', '#de8030'); const custom = read();
      applyThemeColors('#2864ff', '#d934ff');
      if (material === undefined) delete root.dataset.windowMaterial; else root.dataset.windowMaterial = material;
      return { original, custom };
    });
    assert.notEqual(glass.original.background, glass.custom.background, 'Desktop glass follows the selected theme colors');
    assert.equal((glass.original.sidebar.match(/linear-gradient/g) || []).length, 2, 'Sidebar top and right edges share a masked material fade');
    assert.match(glass.original.list, /inset/, 'List has a boundary without changing virtual row geometry');
    const edges = await page.evaluate(() => {
      const list = getComputedStyle(document.querySelector('.track-list'));
      const hero = getComputedStyle(document.querySelector('.playlist-hero'));
      const player = getComputedStyle(document.querySelector('.player'), '::before');
      return { list: list.boxShadow, hero: hero.boxShadow, listRadius: list.borderRadius, heroRadius: hero.borderRadius, playerFade: player.maskImage };
    });
    assert.equal(edges.list, edges.hero, 'Playlist and list share the same thin edge, highlight and soft shadow');
    assert.equal(edges.listRadius, edges.heroRadius, 'Playlist and list share the same corner radius');
    assert.match(edges.playerFade, /linear-gradient/, 'Player joins the page with the shared material fade');
    assert.equal(await page.locator('#search-input').getAttribute('placeholder'), '搜索此歌单');
    assert.equal(await page.locator('#search-input').getAttribute('aria-label'), '搜索此歌单');
    await page.evaluate(() => applyThemeColors('#f8d765', '#fff0b2'));
    const playAll = page.locator('#playlist-play-all');
    await playAll.hover();
    assert.ok(await playAll.evaluate(button => getComputedStyle(button.querySelector('.glyph')).color === getComputedStyle(button).color),
      'The play-all glyph follows the label on pale themes');
    await page.evaluate(() => applyThemeColors('#2864ff', '#d934ff'));
    const dividers = await page.evaluate(() => ['.playlist-favorite-slot', '.playlist-title'].map(selector => {
      const element = document.querySelector(selector);
      return { border: getComputedStyle(element).borderTopColor, image: getComputedStyle(element, '::before').backgroundImage };
    }));
    assert.equal(dividers[0].border, 'rgba(0, 0, 0, 0)');
    assert.deepEqual(dividers[1], dividers[0], 'Both favorite separators use the same material fade');
    assert.match(dividers[0].image, /linear-gradient.*rgba\(0, 0, 0, 0\)/, 'Separator ends fade into the background');
    const sharedMaterial = () => page.evaluate(() => ['body', '.window-titlebar', '.player'].map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return [style.backgroundColor, style.backgroundImage, style.borderBottomWidth];
    }));
    await settle();
    const libraryMaterial = await sharedMaterial();
    assert.equal(libraryMaterial[1][2], '0px', 'Titlebar has no separator');
    assert.equal(libraryMaterial[1][0], 'rgba(0, 0, 0, 0)', 'Titlebar shares the body glass without an extra tint');
    assert.equal(libraryMaterial[1][1], 'none');
    assert.equal(await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().top), 38, 'Sidebar material starts below the titlebar');
    await page.evaluate(() => { openPlaybackDetail(); updateLyricsAtTime(); });
    await settle(); await shot(`lyrics-${theme}`);
    await assertPlayButtonFeedback();
    await assertLyricsVisible();
    assert.deepEqual(await sharedMaterial(), libraryMaterial, 'Lyrics and library share the background, titlebar and player material');
    assert.equal(await page.locator('.playback-detail').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator('.sidebar').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    await page.evaluate(() => {
      viewBeforePlayer = 'library';
      // Generated bitmap fixtures exceed localStorage; exercise only the transition.
      const save = persist; persist = () => {};
      window.__materialExit = closePlaybackDetail().finally(() => { persist = save; });
    });
    assert.equal(await page.locator('.window-titlebar').evaluate(el => getComputedStyle(el).borderBottomWidth), '0px', 'No line flashes during exit');
    await page.evaluate(() => window.__materialExit);
    assert.deepEqual(await sharedMaterial(), libraryMaterial);
    await page.evaluate(() => { openPlaybackDetail(); updateLyricsAtTime(); });
    await settle();
    const lyricPalette = await page.locator('.lyric-line.active').evaluate(line => {
      const fixture = document.createElement('div');
      fixture.hidden = true;
      fixture.innerHTML = '<div class="lyric-line active">逐行歌词<span class="lyric-translation">当前译文</span><span class="lyric-subline">和声</span></div>' +
        '<div class="lyric-line active"><span class="lyric-karaoke"><span class="lyric-karaoke-base">逐字歌词</span><span class="lyric-karaoke-fill">逐字歌词</span></span><span class="lyric-subline">和声</span></div><span></span>';
      line.parentElement.append(fixture);
      const swatch = fixture.lastElementChild;
      swatch.style.backgroundImage = 'var(--accent-gradient)';
      const original = getComputedStyle(swatch).backgroundImage;
      swatch.style.backgroundImage = 'linear-gradient(90deg, color-mix(in srgb, var(--accent-secondary) 52%, white), color-mix(in srgb, var(--accent) 56%, white))';
      const wordBase = getComputedStyle(fixture.querySelector('.lyric-karaoke-base'));
      const palette = {
        original,
        originalWordBase: getComputedStyle(swatch).backgroundImage,
        wordBase: wordBase.backgroundImage,
        wordBaseClip: wordBase.backgroundClip,
        gradients: [line.querySelector('.lyric-karaoke-fill') || line,
          fixture.firstElementChild, fixture.querySelector('.lyric-translation'),
          fixture.querySelector('.lyric-karaoke-fill')].map(element => getComputedStyle(element).backgroundImage),
        opacity: getComputedStyle(line).opacity
      };
      const [plain, karaoke] = fixture.querySelectorAll('.lyric-line');
      const stage = line.closest('.lyrics-stage');
      const inspecting = stage.classList.contains('inspecting');
      stage.classList.add('inspecting');
      palette.browsingInk = getComputedStyle(plain).color;
      stage.classList.toggle('inspecting', inspecting);
      plain.classList.add('selected');
      karaoke.classList.add('selected');
      swatch.style.color = 'var(--detail-text)';
      palette.selection = {
        plainGradient: getComputedStyle(plain).backgroundImage,
        clip: getComputedStyle(plain).backgroundClip,
        wordBase: getComputedStyle(karaoke.querySelector('.lyric-karaoke-base')).backgroundImage,
        translation: getComputedStyle(plain.querySelector('.lyric-translation')).backgroundImage,
        harmony: getComputedStyle(karaoke.querySelector('.lyric-subline')).color,
        expectedHarmony: getComputedStyle(swatch).color
      };
      fixture.remove();
      return palette;
    });
    assert.deepEqual(lyricPalette.gradients, Array(4).fill(lyricPalette.original), 'Active lyrics and translations use the original theme gradient');
    assert.equal(lyricPalette.browsingInk, 'rgba(0, 0, 0, 0)', 'Manual browsing must not paint over the current line gradient');
    assert.equal(lyricPalette.wordBase, lyricPalette.originalWordBase);
    assert.equal(lyricPalette.wordBaseClip, 'text');
    assert.equal(lyricPalette.selection.plainGradient, lyricPalette.original + ', none');
    assert.equal(lyricPalette.selection.clip, 'text, border-box');
    assert.equal(lyricPalette.selection.wordBase, lyricPalette.originalWordBase);
    assert.equal(lyricPalette.selection.translation, lyricPalette.original);
    assert.equal(lyricPalette.selection.harmony, lyricPalette.selection.expectedHarmony);
    assert.equal(lyricPalette.opacity, '1');
    await require('./custom-background-lyrics')(page);
    const controls = await page.evaluate(() => {
      const swatch = document.createElement('span');
      swatch.hidden = true;
      document.body.append(swatch);
      const gradient = name => {
        swatch.style.backgroundImage = `var(${name})`;
        return getComputedStyle(swatch).backgroundImage;
      };
      const expected = { icon: gradient('--accent-icon-gradient'), rim: gradient('--accent-gradient'), glass: gradient('--selected-glass') };
      swatch.remove();
      const readButton = (button, icon) => {
        const border = getComputedStyle(button, '::before');
        return { id: button.id, icon: getComputedStyle(icon).backgroundImage, clip: getComputedStyle(icon).backgroundClip,
          glass: getComputedStyle(button).backgroundImage, radius: getComputedStyle(button).borderRadius,
          rim: border.backgroundImage, ring: border.maskComposite.includes('exclude') };
      };
      const player = ['desktop-lyrics-button', 'toggle-detail-track', 'toggle-detail-queue', 'lyric-translation-toggle'].map(id => {
        const button = document.getElementById(id);
        const active = button.classList.contains('active');
        button.classList.add('active');
        const result = readButton(button, button.querySelector('.button-icon'));
        button.classList.toggle('active', active);
        return result;
      });
      const savedMode = playMode;
      const button = document.querySelector('#play-mode-button');
      const modeIcons = { sequence: '.mode-list', shuffle: '.mode-shuffle', 'repeat-one': '.mode-one', 'list-once': '.mode-list' };
      const modes = Object.entries(modeIcons).map(([mode, selector]) => {
        playMode = mode;
        updatePlayModeButton();
        const icon = button.querySelector(selector);
        return { mode, ...readButton(button, icon), badge: getComputedStyle(button, '::after').backgroundImage };
      });
      playMode = savedMode;
      updatePlayModeButton();
      return { expected, player, modes };
    });
    for (const control of [...controls.player, ...controls.modes.slice(0, 3)]) {
      assert.equal(control.icon, controls.expected.icon, `${control.id} uses the theme gradient for its icon`);
      assert.equal(control.clip, 'text');
      assert.equal(control.glass, controls.expected.glass);
    }
    for (const control of controls.player) {
      assert.equal(control.radius, '10px');
      assert.equal(control.rim, controls.expected.rim);
      assert.equal(control.ring, true);
    }
    for (const control of controls.modes) {
      assert.equal(control.radius, '50%');
      assert.equal(control.rim, 'none', `${control.mode} has no decorative rim`);
      assert.equal(control.ring, false);
    }
    assert.match(controls.modes[2].badge, /linear-gradient/);
    assert.equal(controls.modes[3].icon, 'none', 'Play-once stays the neutral mode');
    assert.equal(await page.locator('.detail-glow').first().evaluate(el => getComputedStyle(el).animationPlayState), 'running');
    await page.evaluate(() => updatePlayButtonState(false));
    assert.equal(await page.locator('.detail-glow').first().evaluate(el => getComputedStyle(el).animationPlayState), 'paused');
    await page.evaluate(() => updatePlayButtonState(true));
    await page.evaluate(() => { currentView = 'settings'; render(); });
    const activeOptions = await page.evaluate(() => {
      const active = [...document.querySelectorAll('.settings-panel button[role="radio"][aria-checked="true"], .settings-index button[aria-current]')];
      return active.map(button => ({ label: button.textContent.trim(), fill: getComputedStyle(button).backgroundImage,
        rim: getComputedStyle(button, '::before').backgroundImage }));
    });
    assert.ok(activeOptions.length > 10, 'The settings check covers all active option types');
    for (const option of activeOptions) {
      assert.ok(option.fill.includes(controls.expected.glass), option.label);
      assert.equal(option.rim, controls.expected.rim, option.label);
    }
    const sliderColors = await page.evaluate(() => {
      const swatch = document.createElement('span');
      swatch.hidden = true;
      document.body.append(swatch);
      const palette = ['--accent', '--accent-secondary'].map(stop => {
        swatch.style.color = `var(${stop})`;
        return getComputedStyle(swatch).color;
      });
      swatch.remove();
      const usesThemeColors = element => {
        const gradient = getComputedStyle(element).backgroundImage;
        return palette.every(stop => gradient.includes(stop));
      };
      const playback = [progress, volume].every(usesThemeColors);
      const navigation = usesThemeColors(document.querySelector('.nav-motion-trail'));
      const inputs = [...document.querySelectorAll('.settings-panel input[type="range"]')];
      const results = inputs.map(input => {
        const ratio = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
        updateRangeGradient(progress, ratio);
        const style = getComputedStyle(input);
        return { id: input.id, appearance: style.appearance, height: style.height, hitHeight: input.clientHeight,
          gradient: style.backgroundImage === getComputedStyle(progress).backgroundImage,
          fill: Math.abs(parseFloat(input.style.getPropertyValue('--range-progress')) - ratio * 100) };
      });
      updateRangeGradient(progress, audio.duration ? audio.currentTime / audio.duration : 0);
      return { palette, playback, navigation, settings: results };
    });
    assert.ok(sliderColors.playback && sliderColors.navigation, 'Player ranges and the navigation trail use the theme colors');
    assert.deepEqual(sliderColors.settings.map(slider => slider.id), ['background-transparency','background-image-clarity','background-image-blur','detail-lyric-size','desktop-lyric-size']);
    for (const slider of sliderColors.settings) {
      assert.equal(slider.appearance, 'none', `${slider.id}: custom player-style slider`);
      assert.equal(slider.height, '4px');
      assert.ok(slider.hitHeight >= 22, `${slider.id}: track padding is clickable`);
      assert.ok(slider.gradient && slider.fill < .01, `${slider.id}: theme gradient and filled length match the player`);
    }
    await settle(); await shot(`settings-${theme}`);
    await page.locator('#open-sound-settings').click();
    const soundColors = await page.evaluate(() => {
      const dialog = document.querySelector('#sound-dialog');
      const sliders = [...dialog.querySelectorAll('.sound-control input[type="range"]')];
      const gradients = [...dialog.querySelectorAll('linearGradient:has(.sound-gradient-start)')];
      return {
        sliders: sliders.map(slider => getComputedStyle(slider).backgroundImage),
        stops: gradients.map(gradient => [...gradient.querySelectorAll('stop')].map(stop => getComputedStyle(stop).stopColor))
      };
    });
    assert.ok(soundColors.sliders.length && soundColors.sliders.every(gradient =>
      sliderColors.palette.every(stop => gradient.includes(stop))), 'Sound sliders use the theme colors');
    assert.ok(soundColors.stops.length > 1, 'The equalizer and frequency knobs both expose gradient stops');
    for (const stops of soundColors.stops) assert.deepEqual(stops, sliderColors.palette);
    await settle(); await shot(`sound-${theme}`);
    const select = await page.locator('#sound-preset').evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    assert.notEqual(select.color, select.background);
    await page.locator('#close-sound-settings').click();
  }

  // Enough surrounding lines expose an off-center follow anchor at every window size.
  await page.evaluate(() => {
    window.__balancedLyricFixture = { lyrics: lyricsCache.get(tracks[0].id), translation: lyricTranslationEnabled };
    lyricTranslationEnabled = false;
    const lines = Array.from({ length: 32 }, (_, i) => {
      const start = i * 8;
      const text = `歌词 第 ${i + 1} 行`;
      return { start, text, words: [{ start, end: start + 8, text }] };
    });
    lyricsCache.set(tracks[0].id, { synced: true, networkOnly: true, level: 'word', lines });
    audio.currentTime = 120; lyricInspectionActive = false; activeLyricIndex = null;
    currentView = 'library'; render(); openPlaybackDetail();
  });
  for (const viewport of [{ width: 960, height: 640 }, { width: 1280, height: 820 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    for (const size of [26, 38]) {
      await page.evaluate(size => applyDetailLyricSize(size), size);
      await settle();
      const balance = await page.evaluate(() => {
        const viewport = document.querySelector('.lyrics-viewport').getBoundingClientRect();
        const active = document.querySelector('.lyric-line.active').getBoundingClientRect();
        const center = active.top + active.height / 2;
        const rows = [...document.querySelectorAll('.lyric-line')].filter(row => !row.classList.contains('active'))
          .map(row => { const rect = row.getBoundingClientRect(); return rect.top + rect.height / 2; })
          .filter(y => y >= viewport.top + viewport.height * .08 && y <= viewport.bottom - viewport.height * .08);
        return { delta: Math.abs(center - viewport.top - viewport.height / 2), above: rows.filter(y => y < center).length, below: rows.filter(y => y > center).length };
      });
      assert.ok(balance.delta < 1, `Playing lyric stays centered after resize/font adjustment: ${JSON.stringify({ viewport, size, balance })}`);
      assert.ok(balance.above > 0 && balance.above === balance.below, `Equal surrounding lyric counts: ${JSON.stringify({ viewport, size, balance })}`);
    }
    await shot(`lyrics-balanced-${viewport.width}`);
  }
  await page.evaluate(() => {
    lyricsCache.set(tracks[0].id, __balancedLyricFixture.lyrics);
    lyricTranslationEnabled = __balancedLyricFixture.translation; audio.currentTime = 28;
    applyDetailLyricSize(26); renderLyrics(tracks[0]);
  });

  // Geometry checks use the actual supported minimum client area and largest lyrics.
  await page.setViewportSize({ width: 1060, height: 720 });
  await page.evaluate(() => {
    currentView = 'library'; currentPlaylist = '夜航精选';
    document.documentElement.style.setProperty('--sidebar-width', '360px'); render();
  });
  await settle();
  const playlistButtons = await page.locator('.playlist-actions').evaluate(el => {
    const container = el.getBoundingClientRect();
    return [...el.querySelectorAll('button:not([hidden])')].map(button => {
      const box = button.getBoundingClientRect();
      return { id: button.id, height: box.height, top: box.top, fits: box.left >= container.left && box.right <= container.right + 1 };
    });
  });
  assert.ok(playlistButtons.every(button => button.height === 38 && button.fits), 'Narrow hero keeps every action label on one line inside the card');
  assert.deepEqual(playlistButtons.map(button => button.id),
    ['playlist-play-all', 'playlist-shuffle', 'playlist-add-songs', 'playlist-export', 'playlist-rename', 'playlist-delete']);
  assert.ok(new Set(playlistButtons.map(button => button.top)).size > 1, 'Actions wrap as whole buttons with a wide sidebar');
  await shot('playlist-actions-narrow');
  await page.evaluate(() => document.documentElement.style.setProperty('--sidebar-width', '220px'));
  await page.setViewportSize({ width: 960, height: 640 });
  for (const mode of ['thumbnail', 'compact']) {
    await page.evaluate(mode => { applyDisplayMode(mode); currentView = 'library'; currentPlaylist = null; render(); }, mode);
    await settle();
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1), `Minimum window ${mode} list fits`);
  }
  await page.locator('.menu-button').click();
  await settle();
  assert.ok(await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width <= 73), 'Collapsed sidebar remains usable');
  await shot('library-collapsed');
  await page.locator('.menu-button').click();
  await page.evaluate(() => { applyDetailLyricSize(38); openPlaybackDetail(); updateLyricsAtTime(); });
  await settle();
  const bounds = await page.evaluate(() => ['.detail-cover-frame', '.lyrics-stage', '.player-right', '.controls'].map(selector => {
    const r = document.querySelector(selector).getBoundingClientRect();
    return { selector, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }));
  for (const box of bounds) assert.ok(box.left >= 0 && box.right <= 961 && box.top >= 0 && box.bottom <= 641, JSON.stringify(box));
  assert.ok(bounds[0].right <= bounds[1].left && bounds[1].right - bounds[1].left > 550, 'Compact lyrics get the space outside the cover');
  const queue = page.locator('#detail-queue');
  assert.ok(await queue.evaluate(el => el.inert && getComputedStyle(el).visibility === 'hidden'));
  assert.ok(await page.locator('#lyric-quick-search').isVisible());
  assert.ok(await page.locator('#lyric-quick-refresh').isVisible());
  await page.locator('#toggle-detail-queue').press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'close-detail-queue');
  assert.ok(await queue.evaluate(el => !el.inert));
  const lyricWidth = await page.locator('.lyrics-stage').evaluate(el => el.clientWidth);
  assert.ok(Math.abs(lyricWidth - (bounds[1].right - bounds[1].left)) <= 1, 'The drawer leaves the lyric column stable');
  await settle();
  const textBox = await page.locator('.lyrics-viewport').boundingBox();
  assert.ok(textBox.x + textBox.width <= (await queue.boundingBox()).x, 'Lyrics stay clear of the translucent queue');
  assert.ok(await page.locator('.lyric-actions').isHidden());
  assert.deepEqual(await queue.locator('.detail-queue-meta button:visible').evaluateAll(buttons => buttons.map(button => button.id)),
    ['detail-search-lyrics', 'detail-refresh-lyrics', 'detail-clear-queue', 'close-detail-queue']);
  await page.keyboard.press('Escape');
  assert.ok(await queue.evaluate(el => el.inert));
  assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle-detail-queue');
  await settle();
  assert.ok(Math.abs((await page.locator('.lyrics-viewport').boundingBox()).width - lyricWidth) <= 1);
  await shot('lyrics-minimum-light');
  await assertLyricsVisible();
  const longTitle = '我们曾在海岸边等过一整夜的夏天（电影《潮声》片尾曲）';
  const parts = await page.evaluate(title => {
    renderDetailTitle(title);
    const heading = document.querySelector('#detail-title'), edition = document.querySelector('#detail-edition');
    return { full: heading.title, main: heading.textContent, edition: edition.innerText,
      fits: heading.scrollHeight <= heading.clientHeight + 1 && edition.scrollWidth <= edition.clientWidth + 1 };
  }, longTitle);
  assert.deepEqual(parts, { full: longTitle, main: '我们曾在海岸边等过一整夜的夏天', edition: '（电影《潮声》片尾曲）', fits: true });
  for (const title of ['A very long song title '.repeat(6), '长歌曲名字测试'.repeat(18), 'LongUnbrokenTitle'.repeat(12)]) {
    const titleBounds = await page.evaluate(title => {
      renderDetailTitle(title);
      const heading = document.querySelector('#detail-title');
      const box = heading.getBoundingClientRect(), style = getComputedStyle(heading);
      const track = document.querySelector('.detail-track').getBoundingClientRect();
      const layout = document.querySelector('.detail-layout').getBoundingClientRect();
      return { height: box.height, lineHeight: parseFloat(style.lineHeight), fits: box.left >= track.left && box.right <= track.right + 1, overflow: style.overflow,
        trackBottom: track.bottom, layoutBottom: layout.bottom };
    }, title);
    assert.ok(titleBounds.height <= 2 * titleBounds.lineHeight + 1, 'Long song title occupies at most two lines');
    assert.ok(titleBounds.fits && titleBounds.overflow === 'hidden', 'Clamped title remains clipped inside its column');
    assert.ok(titleBounds.trackBottom <= titleBounds.layoutBottom + 1, 'Artist, album and format remain inside the visible lyrics layout');
  }
  await shot('lyrics-long-title-minimum');
  await page.evaluate(() => renderDetailTitle(tracks[0].title));
  assert.ok(await page.locator('#detail-edition').isHidden());
  await page.evaluate(() => {
    const track = tracks[0]; window.__appearanceLyrics = lyricsCache.get(track.id);
    const text = 'We carry the light through the city, until the morning finds us';
    const original = __appearanceLyrics.lines;
    lyricsCache.set(track.id, { synced:true, networkOnly:true, level:'word', lines:original.map(line=>({...line,text,words:[{start:line.start,end:line.start+8,text}]})) });
    lyricTranslations.set(track.id, original.map(line=>line.text)); lyricTranslationEnabled = true;
    renderLyrics(track);
  });
  await settle(); await shot('lyrics-bilingual-minimum');
  assert.ok(await page.locator('.lyric-line.active').evaluate(el=>el.scrollWidth <= el.clientWidth + 1), 'Long bilingual lyrics wrap inside the stage');
  await page.evaluate(() => { lyricsCache.set(tracks[0].id,__appearanceLyrics); lyricTranslations.delete(tracks[0].id); renderLyrics(tracks[0]); });
  await page.evaluate(() => applyTheme('dark')); await settle(); await shot('lyrics-minimum-dark');
  await page.evaluate(() => { currentView = 'settings'; render(); document.querySelector('#sound-dialog').showModal(); });
  await settle();
  assert.ok(await page.locator('#sound-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Minimum window sound panel fits horizontally');
  const outputDocked = await page.locator('#sound-dialog').evaluate(dialog => {
    const scroll = dialog.querySelector('.sound-scroll');
    const output = dialog.querySelector('#sound-volume-leveling');
    const top = output.getBoundingClientRect().top;
    scroll.scrollTop = scroll.scrollHeight;
    const result = output.getBoundingClientRect();
    scroll.scrollTop = 0;
    return Math.abs(top - result.top) < 1 && result.bottom <= dialog.getBoundingClientRect().bottom;
  });
  assert.ok(outputDocked, 'Sound output controls stay in view while scrolling the effects');
  await shot('sound-minimum');
  await page.locator('#close-sound-settings').click();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.evaluate(() => { applyDetailLyricSize(26); openPlaybackDetail(); });
  await settle(); await shot('lyrics-maximized');

  // The latest decode wins, and interrupted fades keep only two bitmap layers.
  const race = await page.evaluate(async () => {
    const originalDecode = HTMLImageElement.prototype.decode;
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    const lateCover = __appearanceArt[2];
    HTMLImageElement.prototype.decode = async function() {
      if (this.src === lateCover) await slow;
      return originalDecode.call(this);
    };
    try {
      tracks[0].cover = lateCover;
      const late = applyCoverTheme(lateCover);
      tracks[0].cover = __appearanceArt[1];
      await applyCoverTheme(tracks[0].cover);
      const latest = document.documentElement.style.getPropertyValue('--cover-tone');
      release(); await late;
      const afterLate = document.documentElement.style.getPropertyValue('--cover-tone');
      for (const cover of [__appearanceArt[0], __appearanceArt[1], __appearanceArt[2], __appearanceArt[1]]) {
        tracks[0].cover = cover; await applyCoverTheme(cover);
      }
      return { latest, afterLate, layers: document.querySelector('#detail-backdrop').children.length,
        animations: document.querySelector('.detail-artwork-incoming').getAnimations().length };
    } finally { HTMLImageElement.prototype.decode = originalDecode; }
  });
  assert.equal(race.latest, race.afterLate, 'Late artwork must not replace the current atmosphere');
  assert.equal(race.layers, 2); assert.ok(race.animations <= 1);
  const continuity = await page.evaluate(async () => {
    const layer = document.querySelector('.detail-artwork-incoming');
    const readBlend = async () => {
      const c = Object.assign(document.createElement('canvas'), {width:96,height:96});
      const ctx = c.getContext('2d');
      for (const el of [document.querySelector('.detail-artwork-base'), layer]) {
        if (el.style.backgroundImage === 'none') continue;
        const image = new Image(); image.src = JSON.parse(el.style.backgroundImage.slice(4,-1)); await image.decode();
        ctx.globalAlpha = Number(getComputedStyle(el).opacity); ctx.drawImage(image,0,0,96,96);
      }
      return ctx.getImageData(0,0,96,96).data;
    };
    tracks[0].cover = __appearanceArt[0]; await applyCoverTheme(tracks[0].cover);
    const first = layer.getAnimations()[0]; first.pause(); first.currentTime = 220;
    const before = await readBlend();
    tracks[0].cover = __appearanceArt[2]; await applyCoverTheme(tracks[0].cover);
    const second = layer.getAnimations()[0]; second.pause(); second.currentTime = 0;
    const after = await readBlend();
    let maxDelta = 0; for (let i=0; i<before.length; i++) maxDelta = Math.max(maxDelta,Math.abs(before[i]-after[i]));
    second.play(); return maxDelta;
  });
  assert.ok(continuity <= 2, `Interrupted background must preserve the visible blend, delta=${continuity}`);
  await settle();
  await page.evaluate(async () => { tracks[0].cover = null; await applyCoverTheme(missingArt); });
  await settle();
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--cover-tone')), 'var(--ambient-fallback)');
  await shot('lyrics-no-cover');
  const fallbackChecks = await page.evaluate(async () => {
    const solid = color => {
      const c = Object.assign(document.createElement('canvas'), {width: 12, height: 12});
      const ctx = c.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 12, 12); return c.toDataURL();
    };
    const results = [];
    for (const color of ['#080808', '#fdfdfd', '#888888']) {
      tracks[0].cover = solid(color); await applyCoverTheme(tracks[0].cover);
      results.push(document.documentElement.style.getPropertyValue('--cover-tone'));
    }
    const originalDecode = HTMLImageElement.prototype.decode;
    const broken = solid('#ff00ff');
    HTMLImageElement.prototype.decode = function() { return this.src === broken ? Promise.reject(new Error('decode fixture')) : originalDecode.call(this); };
    try {
      tracks[0].cover = broken; await applyCoverTheme(broken);
      results.push(document.documentElement.style.getPropertyValue('--cover-tone'));
      results.push(document.querySelector('#detail-cover').getAttribute('src') === missingArt);
    } finally { HTMLImageElement.prototype.decode = originalDecode; }
    return results;
  });
  assert.deepEqual(fallbackChecks, Array(4).fill('var(--ambient-fallback)').concat(true));

  // Extreme user accents remain legible on both reading bases without changing settings.
  const ink = await page.evaluate(() => {
    const results = [];
    const luminance = rgb => rgb.map(n => n / 255).reduce((sum, c, i) => sum + (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4) * [.2126,.7152,.0722][i], 0);
    for (const themeName of ['light', 'dark']) for (const color of ['#ffff99', '#99ff99', '#000000', '#ffffff']) {
      applyTheme(themeName); applyThemeColors(color, color);
      const foreground = luminance(document.documentElement.style.getPropertyValue('--accent-readable').match(/[\d.]+/g).map(Number));
      const background = luminance(themeName === 'light' ? [237,241,247] : [27,34,48]);
      const styles = document.documentElement.style;
      const colorChannels = value => value.match(/[\da-f]{2}/gi).map(pair => parseInt(pair, 16));
      const label = luminance(colorChannels(styles.getPropertyValue('--on-accent')));
      const stops = [...styles.getPropertyValue('--primary-action-gradient').matchAll(/rgb\((\d+) (\d+) (\d+)\)/g)];
      const actionRatios = stops.map(([, r, g, b]) => {
        const tone = luminance([Number(r), Number(g), Number(b)]);
        return (Math.max(tone, label) + .05) / (Math.min(tone, label) + .05);
      });
      const iconRatios = ['--accent-icon-start', '--accent-icon-end'].map(name => {
        const tone = luminance(styles.getPropertyValue(name).match(/\d+/g).map(Number));
        return (Math.max(tone, background) + .05) / (Math.min(tone, background) + .05);
      });
      results.push({ themeName, color, ratio: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05), actionRatios, iconRatios, saved: themePrimaryColor });
    }
    return results;
  });
  for (const value of ink) {
    assert.ok(value.ratio >= 5.2, JSON.stringify(value));
    assert.equal(value.saved, value.color);
    assert.ok(value.actionRatios.length === 2 && value.actionRatios.every(ratio => ratio >= 4.6), JSON.stringify(value));
    assert.ok(value.iconRatios.every(ratio => ratio >= 3.2), JSON.stringify(value));
  }
  await page.evaluate(() => { applyThemeColors('#2864ff', '#d934ff'); applyTheme('light'); });
  await page.emulateMedia({ reducedMotion: 'reduce', contrast: 'more' });
  assert.equal(await page.locator('.glass-background').evaluate(el => getComputedStyle(el).display), 'none');
  await shot('lyrics-reduced-motion-contrast');
  await page.emulateMedia({ reducedMotion: 'no-preference', contrast: 'no-preference' });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-transparency',value:'reduce'}]});
  assert.equal(await page.locator('.detail-atmosphere').evaluate(el=>getComputedStyle(el).display),'none');
  assert.equal(await page.locator('.player').evaluate(el=>getComputedStyle(el).backdropFilter),'none');
  await session.send('Emulation.setEmulatedMedia', {features:[]});
  for (const scale of [1.25, 1.5]) {
    await session.send('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:scale,mobile:false});
    assert.equal(await page.evaluate(()=>devicePixelRatio),scale);
    assert.ok(await page.locator('.lyrics-stage').evaluate(el=>el.getBoundingClientRect().right <= innerWidth));
  }
  await session.send('Emulation.clearDeviceMetricsOverride'); await session.detach();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.locator('.detail-glow').first().evaluate(el => getComputedStyle(el).animationPlayState), 'paused');
  assert.equal(await page.locator('.detail-artwork-incoming').evaluate(el => el.getAnimations().length), 0);
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  await page.evaluate(async () => {
    window.__windowVisibility(false);
    tracks[0].cover = __appearanceArt[0]; await applyCoverTheme(tracks[0].cover);
  });
  assert.equal(await page.locator('.detail-glow').first().evaluate(el => getComputedStyle(el).animationPlayState), 'paused');
  assert.equal(await page.locator('.detail-artwork-incoming').evaluate(el => el.getAnimations().length), 0, 'Native hidden windows do not start new fades');
  await page.evaluate(() => window.__windowVisibility(true));
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.evaluate(() => { applyDisplayMode('thumbnail'); applyTheme('dark'); updatePlayButtonState(false); });
  fs.writeFileSync(path.join(destination, 'checks.json'), JSON.stringify({ race, continuity, ink, bounds, fallbackChecks }, null, 2));
  console.log('Appearance passed: dark/light scenes, minimum/maximized geometry, latest-cover races, bounded fades, no-art fallback, accent contrast, pause/background/reduced motion');
};

