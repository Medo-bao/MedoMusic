const assert = require('node:assert/strict');
module.exports = async function checkSelectionPlaylists(page) {
  await page.evaluate(() => {
    tracks = ['a', 'b', 'c'].map(id => ({id, title:id, artist:'Artist', album:'Album', duration:180, metadataLoaded:true, playlists:['Source']}));
    playlists = [{name:'Source',trackIds:['a','b','c']},{name:'Target <safe>',trackIds:['a']}];
    currentView = 'library'; currentPlaylist = 'Source'; currentCollection = null; query = ''; currentSort = 'songs';
    playbackQueueIds = ['c']; currentIndex = 2;
    selectedTrackIds = new Set(['a','b']); multiSelectionMode = true; render();
  });
  const rowA = page.locator('.track-row[data-track-id="a"] .row-leading');
  const rowB = page.locator('.track-row[data-track-id="b"] .row-leading');
  assert.deepEqual(await page.locator('.track-row.active .track-title-line .row-actions button')
    .evaluateAll(buttons => buttons.map(button => button.title)), ['播放', '添加到播放列表']);
  const markers = await page.evaluate(() => {
    const playing = document.querySelector('.track-row.active');
    const selected = document.querySelector('.track-row.selected');
    return {
      playingRail: getComputedStyle(playing, '::after').backgroundImage,
      selectionRail: getComputedStyle(selected, '::after').backgroundImage,
      playingFill: getComputedStyle(playing, '::before').opacity,
      selectionFill: getComputedStyle(selected, '::before').opacity
    };
  });
  assert.match(markers.playingRail, /linear-gradient/);
  assert.equal(markers.selectionRail, 'none');
  assert.equal(markers.playingFill, '0');
  assert.equal(markers.selectionFill, '1');
  await rowA.click();
  assert.deepEqual(await page.evaluate(() => ({selected:[...selectedTrackIds], mode:multiSelectionMode})), {selected:['b'], mode:true});
  assert.equal(await page.locator('#selection-actions').isVisible(), true, 'Selection toolbar must remain visible while one song is selected');
  assert.equal(
    await page.locator('#append-selected .glyph').textContent(),
    await page.locator('#queue-selected .glyph').textContent(),
    'Add-to-queue and add-to-playlist commands must use the same plus icon'
  );
  await rowB.click();
  assert.deepEqual(await page.evaluate(() => ({size:selectedTrackIds.size, mode:multiSelectionMode})), {size:0, mode:false}, 'Deselecting the final song must leave selection mode immediately');
  assert.equal(await page.locator('#selection-actions').evaluate(element => element.classList.contains('visible')), false, 'Selection toolbar must begin leaving immediately');
  await page.waitForTimeout(230);
  assert.equal(await page.locator('#selection-actions').isVisible(), false, 'Selection toolbar must hide after its exit animation');
  await page.evaluate(() => {multiSelectionMode = false; selectedTrackIds.clear(); render();});
  const playsBefore = await page.evaluate(() => window.__mediaPlayCalls);
  await rowA.click();
  assert.deepEqual(await page.evaluate(() => ({selected:[...selectedTrackIds], mode:multiSelectionMode})), {selected:['a'], mode:true}, 'The first checkbox click must select the song and enter selection mode');
  assert.equal(await page.locator('#selection-actions').isVisible(), true);
  await rowA.click();
  assert.deepEqual(await page.evaluate(() => ({size:selectedTrackIds.size, mode:multiSelectionMode})), {size:0, mode:false});
  await rowA.dispatchEvent('dblclick', {bubbles:true});
  assert.equal(await page.evaluate(() => selectedTrackIds.size), 0);
  assert.equal(await page.evaluate(() => window.__mediaPlayCalls), playsBefore, 'Checkbox clicks must never play a song');
  await page.evaluate(() => { selectedTrackIds = new Set(['a','b']); multiSelectionMode = true; render(); });
  await page.locator('#append-selected').click();
  assert.deepEqual(await page.evaluate(() => playbackQueueIds), ['c','a','b']);
  assert.match(await page.locator('#action-feedback').textContent(), /2 首歌曲.*添加到正在播放/);
  await page.evaluate(() => {playbackQueueIds = ['a','c','b']; selectedTrackIds = new Set(['a','c']); multiSelectionMode = true; render();});
  await page.locator('#next-selected').click();
  assert.deepEqual(await page.evaluate(() => playbackQueueIds), ['c','a','b'], 'Insert next while retaining the current song');
  await page.evaluate(() => {playbackQueueIds = ['c']; selectedTrackIds = new Set(['a','b']); multiSelectionMode = true; render();});
  await page.locator('#queue-selected').click();
  assert.equal(await page.locator('.playlist-picker-options button').first().textContent(), '创建新播放列表');
  assert.equal(await page.locator('.playlist-picker-options > :nth-child(2)').getAttribute('role'), 'separator');
  await page.locator('.playlist-picker-dialog footer button').click();
  assert.equal(await page.evaluate(() => selectedTrackIds.size),2);
  await page.locator('#queue-selected').click();
  await page.locator('.playlist-picker-options button').filter({hasText:'Target <safe>'}).click();
  assert.deepEqual(await page.evaluate(() => playlists[1].trackIds),['a','b']);
  assert.match(await page.locator('#action-feedback').textContent(), /已添加 1 首/);
  assert.deepEqual(await page.evaluate(() => playbackQueueIds),['c']);
  await page.evaluate(() => { selectedTrackIds = new Set(['a','b']); multiSelectionMode = true; render(); });
  await page.locator('#queue-selected').click();
  await page.getByRole('button', {name:'创建新播放列表',exact:true}).click();
  await page.locator('.playlist-name-dialog button[type="button"]').click();
  assert.deepEqual(await page.evaluate(() => [...selectedTrackIds]), ['a','b'], 'Cancel creation retains selection');
  assert.equal(await page.evaluate(() => playlists.length), 2);
  await page.locator('#queue-selected').click();
  await page.getByRole('button', {name:'创建新播放列表',exact:true}).click();
  await page.locator('.playlist-name-dialog input').fill('Source');
  await page.locator('.playlist-name-dialog button[type="submit"]').click();
  assert.match(await page.locator('#playlist-name-error').textContent(), /同名/);
  await page.locator('.playlist-name-dialog input').fill('批量新列表');
  await page.locator('.playlist-name-dialog button[type="submit"]').click();
  await page.waitForFunction(() => playlists.length === 3);
  assert.deepEqual(await page.evaluate(() => playlists[2].trackIds), ['a','b']);
  assert.deepEqual(await page.evaluate(() => ({selected:selectedTrackIds.size,mode:multiSelectionMode,queue:playbackQueueIds})),
    {selected:0,mode:false,queue:['c']});
  await page.evaluate(() => { selectedTrackIds = new Set(['a','b']); multiSelectionMode = true; render(); });
  await page.setViewportSize({width:960,height:720});
  const previousWidth = await page.evaluate(() => { const width = sidebarWidth; setSidebarWidth(360); return width; });
  await page.waitForTimeout(250);
  const toolbar = await page.locator('#selection-actions').evaluate(el => ({
    width:el.clientWidth, scroll:el.scrollWidth,
    rows:new Set([...el.querySelectorAll('button:not([hidden])')].map(button => button.offsetTop)).size
  }));
  assert.ok(toolbar.scroll <= toolbar.width + 1, 'Selection actions must fit a narrow window');
  assert.equal(toolbar.rows, 1, 'All batch commands fit one row even with the widest sidebar');
  await page.screenshot({path:require('node:path').join(__dirname,'artifacts','selection-toolbar.png')});
  await page.evaluate(width => setSidebarWidth(width), previousWidth);
  await page.locator('#remove-selected').click();
  assert.deepEqual(await page.evaluate(() => ({source:playlists[0].trackIds,target:playlists[1].trackIds,tracks:tracks.length,queue:playbackQueueIds,playing:tracks[currentIndex].id})),
    {source:['c'],target:['a','b'],tracks:3,queue:['c'],playing:'c'});
  await page.locator('#action-feedback button').click();
  assert.deepEqual(await page.evaluate(() => playlists[0].trackIds), ['a','b','c'], 'Undo restores original playlist order');
  assert.equal(await page.evaluate(() => tracks[0].playlists.includes('Source')), true);
  await page.evaluate(() => { selectedTrackIds = new Set(['a','b']); multiSelectionMode = true; render(); });
  await page.locator('#play-selected').click();
  assert.equal(await page.evaluate(() => multiSelectionMode), false, 'Playing selection exits multi-select');
  await page.evaluate(() => {currentPlaylist = null; selectedTrackIds = new Set(['a']); render();});
  assert.equal(await page.locator('#remove-selected').isVisible(),false);
  await page.setViewportSize({width:1280,height:820});
  console.log('Selection playlists passed: picker, cancel, deduplication, scoped removal and narrow toolbar');
};
