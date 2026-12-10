const assert = require('node:assert/strict');
module.exports = async function(page) {
  const measurements = await page.evaluate(async () => {
    async function signal(settings, frequency, compare=false, amplitude=.5, sampleRate=48000) {
      const context = new OfflineAudioContext(2, sampleRate, sampleRate);
      const buffer = context.createBuffer(2,sampleRate,sampleRate);
      for (let ch=0; ch<2; ch++) {
        const data=buffer.getChannelData(ch);
        for(let i=0;i<data.length;i++) data[i]=amplitude*Math.sin(2*Math.PI*frequency*i/sampleRate);
      }
      const source=context.createBufferSource(); source.buffer=buffer;
      await MedoSound.prepare(context);
      const engine=MedoSound.create(context,source,context.destination);
      engine.update(settings,compare,true); source.start();
      const rendered=await context.startRendering();
      const data=rendered.getChannelData(0).slice(Math.floor(sampleRate/4));
      let harmonicSin=0,harmonicCos=0;
      for(let i=0;i<data.length;i++) { harmonicSin+=data[i]*Math.sin(2*Math.PI*frequency*3*i/sampleRate); harmonicCos+=data[i]*Math.cos(2*Math.PI*frequency*3*i/sampleRate); }
      return {rms:Math.sqrt(data.reduce((sum,x)=>sum+x*x,0)/data.length),peak:Math.max(...data.map(Math.abs)),finite:data.every(Number.isFinite),third:2*Math.hypot(harmonicSin,harmonicCos)/data.length};
    }
    const off=await signal({enabled:false,bass:100},100);
    const flat=await signal({enabled:true},100);
    const recommended=await signal({...MedoSound.presets.recommended,enabled:true},1000);
    const surroundOnly=await signal({enabled:true,surround:100},1000);
    const ambienceOnly=await signal({enabled:true,ambience:100},1000);
    const nativeRoom=new FxSoundCore.Reverb(48000,FxSoundCore.reverbParameters(48000,FxSoundCore.ambienceMidi(127)));
    const nativeMax=new FxSoundCore.Maximizer(48000),nativePair=new Float32Array(2);
    let nativeRoomEnergy=0;
    for(let i=0;i<48000;i++) {
      const sample=Math.fround(.5*Math.sin(2*Math.PI*1000*i/48000));
      nativeRoom.processStereo(sample,sample,nativePair);
      nativeMax.processStereo(nativePair[0],nativePair[1],1,nativePair);
      if(i>=12000)nativeRoomEnergy+=nativePair[0]*nativePair[0];
    }
    const nativeRoomRms=Math.sqrt(nativeRoomEnergy/36000);
    const hot=await signal({enabled:true,bass:100,clarity:100,eq:Array(10).fill(12),ambience:100,surround:100,dynamics:100},1000,false,.99);
    const noLimiter=await signal({enabled:true,eq:[12,0,0,0,0,0,0,0,0,0]},31,false,.5);
    const unrelatedBoost=await signal({enabled:true,eq:[12,0,0,0,0,0,0,0,0,0]},1000);
    const clarityOff=await signal({enabled:true},4000);
    const clarityOn=await signal({enabled:true,clarity:100},4000);
    const bass=await signal({enabled:true,bass:100},90,false,.05);
    const treble=await signal({enabled:true,bass:100},6000,false,.05);
    const compare=await signal({enabled:true,bass:100},100,true);
    const extreme=await signal({enabled:true,bass:100,clarity:100,eq:Array(10).fill(12),dynamics:100},1000);
    const dynamic=await signal({enabled:true,dynamics:100},1000);
    const dynamicLow=await signal({enabled:true,dynamics:1},1000);
    const quietOff=await signal({enabled:true},1000,false,.01);
    const quietDynamic=await signal({enabled:true,dynamics:100},1000,false,.01);
    const clarityBass=await signal({enabled:true,clarity:100},60);
    const rates = await Promise.all([44100,96000].map(rate => signal({enabled:true,clarity:100},4000,false,.5,rate)));
    const eq = Array(10).fill(0); eq[4] = 6;
    const originalCenter = await signal({enabled:true,eq},700);
    const centers = [...MedoSound.frequencies]; centers[4] = 700;
    const movedCenter = await signal({enabled:true,eq,centers},700);
    async function spatial(ambience, surround, mono=false, compare=false) {
      const context=new OfflineAudioContext(2,48000,48000);
      const source=context.createBufferSource();
      const buffer=context.createBuffer(mono ? 1 : 2,48000,48000);
      buffer.getChannelData(0)[0]=.1;
      source.buffer=buffer;
      await MedoSound.prepare(context);
      MedoSound.create(context,source,context.destination).update({enabled:true,ambience,surround},compare,true);
      source.start();
      const rendered=await context.startRendering();
      const left=rendered.getChannelData(0), right=rendered.getChannelData(1);
      return {sum:left.reduce((s,x)=>s+x,0),late:left.slice(24000).reduce((s,x)=>s+x*x,0),tail:left.slice(2000).reduce((s,x)=>s+x*x,0),right:right.reduce((s,x)=>s+x*x,0),
        difference:left.reduce((s,x,i)=>s+Math.abs(x-right[i]),0), peak:Math.max(...left.map(Math.abs),...right.map(Math.abs))};
    }
    return {off,flat,recommended,surroundOnly,ambienceOnly,nativeRoomRms,hot,noLimiter,unrelatedBoost,clarityOff,clarityOn,bass,treble,compare,extreme,dynamic,dynamicLow,quietOff,quietDynamic,clarityBass,rates,originalCenter,movedCenter,
      shortRoom:await spatial(20,0),
      spatialOff:await spatial(0,0),room:await spatial(100,0),wide:await spatial(0,100),
      mono:await spatial(0,100,true),original:await spatial(100,100,false,true)};
  });
  assert.ok(Math.abs(measurements.off.rms-Math.SQRT1_2*.5)<.002,'Bypass preserves level');
  assert.ok(Math.abs(measurements.flat.rms/measurements.off.rms-.966051)<.001,'Flat enhancement follows original output ceiling gain');
  assert.ok(20*Math.log10(measurements.recommended.rms/measurements.off.rms)>-1,'Recommended preset does not attenuate midrange by more than 1 dB');
  assert.ok(Math.abs(measurements.surroundOnly.rms/measurements.flat.rms-.79)<.001,'Stereo widening follows native center compensation');
  assert.ok(Math.abs(measurements.ambienceOnly.rms-measurements.nativeRoomRms)<1e-6,'Ambience level follows native Music2 mapping and wet/dry mix');
  assert.ok(measurements.hot.finite,'High settings produce finite samples');
  assert.ok(measurements.noLimiter.peak<=.966052 && measurements.noLimiter.peak>.8,'Original Maximizer bounds boosted EQ output');
  assert.ok(Math.abs(20*Math.log10(measurements.unrelatedBoost.rms/measurements.flat.rms))<.1,'Boosting bass does not attenuate unrelated frequencies');
  assert.ok(measurements.clarityOn.third>measurements.clarityOff.third+.001,'Clarity generates high-frequency harmonics');
  assert.ok(Math.abs(measurements.compare.rms-measurements.off.rms)<.001,'Original comparison bypasses effects');
  assert.ok(measurements.bass.rms>measurements.treble.rms*4,'Bass boost is concentrated around its 90 Hz center');
  assert.ok(measurements.dynamic.rms>measurements.flat.rms && measurements.dynamic.peak<=.966052,'Native dynamics boosts detail within original peak ceiling');
  assert.ok(Math.abs(20*Math.log10(measurements.dynamicLow.rms/measurements.flat.rms))<.1,'Dynamic effect starts near unity without a level jump');
  assert.ok(measurements.quietDynamic.rms>measurements.quietOff.rms*1.1,'Dynamics lifts quiet detail');
  assert.ok(Math.abs(20*Math.log10(measurements.clarityBass.rms/measurements.flat.rms))<.1,'Clarity leaves deep bass level intact');
  assert.ok(measurements.rates.every(result=>result.finite && result.third>.001),'Harmonic processing works at 44.1 and 96 kHz');
  assert.ok(Math.abs(20*Math.log10(measurements.rates[0].rms/measurements.rates[1].rms))<.5,'Clarity has consistent level across sample rates');
  assert.ok(measurements.room.late>measurements.shortRoom.late+1e-9,'Higher ambience extends decay');
  assert.ok(Math.abs(measurements.wide.sum/measurements.spatialOff.sum-1.945)<.001,'Maximum widening follows side gain 3.1 with native center compensation');
  assert.ok(measurements.movedCenter.rms > measurements.originalCenter.rms * 1.1, 'Changing center frequency moves the audible EQ boost');
  assert.ok(measurements.extreme.finite,'Maximum settings produce finite samples');
  assert.ok(measurements.room.tail>measurements.spatialOff.tail+1e-7,'Ambience generates a reflection tail');
  assert.ok(measurements.wide.right>measurements.spatialOff.right,'Surround changes stereo separation');
  assert.ok(measurements.mono.difference<1e-5,'Mono keeps a centered image');
  assert.equal(measurements.original.right,0,'Original comparison bypasses spatial processing');
  await page.evaluate(()=>{currentView='settings';render();});
  assert.equal(await page.locator('#settings-panel > .settings-group').first().locator('h2').textContent(),'音乐库');
  assert.equal(await page.locator('#settings-panel > .settings-group').nth(2).getAttribute('id'),'settings-sound');
  assert.equal(await page.locator('#settings-sound #sound-settings-entry').count(),1);
  assert.match(await page.locator('#open-sound-settings').textContent(),/声音增强（实验功能）/);
  assert.equal(await page.locator('#sound-dialog').isVisible(),false);
  await page.locator('#sound-quick-enabled').check();
  assert.equal(await page.locator('#sound-dialog').isVisible(),false,'Quick switch does not open the dialog');
  assert.equal(await page.locator('#sound-enabled').isChecked(),true);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('medo.sound')).enabled),true);
  await page.locator('#sound-quick-enabled').uncheck();
  assert.equal(await page.locator('#sound-enabled').isChecked(),false);
  await page.locator('#open-sound-settings').click();
  assert.equal(await page.locator('#sound-dialog').isVisible(),true);
  assert.equal(await page.locator('#sound-save').isDisabled(),true);
  assert.equal(await page.locator('#sound-save-as').isDisabled(),true);
  assert.deepEqual(await page.locator('.sound-controls input').evaluateAll(nodes=>nodes.map(n=>n.id)),
    ['sound-clarity','sound-ambience','sound-surround','sound-dynamics','sound-bass']);
  assert.deepEqual(await page.locator('.sound-trim-controls input').evaluateAll(nodes=>nodes.map(n=>n.id)),
    ['sound-master-gain','sound-balance']);
  for (const id of ['sound-ambience','sound-surround']) {
    await page.locator(`#${id}`).evaluate(input=>{input.value='65';});
    await page.locator(`#${id}`).dispatchEvent('input');
  }
  assert.equal(await page.locator('#sound-preset').inputValue(),'flat');
  assert.match(await page.locator('#sound-preset option:checked').textContent(), /\*$/);
  assert.equal(await page.locator('#sound-save').isEnabled(),true);
  assert.equal(await page.locator('#sound-save-as').isEnabled(),true);
  await page.locator('#sound-save').click();
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'默认');
  assert.equal(await page.locator('#sound-save').isDisabled(),true);
  assert.equal(await page.locator('#sound-save-as').isDisabled(),true);
  await page.locator('#sound-reset').click();
  await page.locator('#sound-preset').selectOption('flat');
  assert.equal(await page.locator('#sound-ambience').inputValue(),'65');
  await page.locator('#sound-enabled').check();
  assert.equal(await page.locator('#sound-quick-enabled').isChecked(),true);
  assert.equal(await page.locator('#sound-save').isDisabled(),true,'Enabling alone does not modify the preset');
  await page.locator('#sound-preset').selectOption('recommended');
  assert.equal(await page.locator('#sound-bass').inputValue(),'10');
  assert.equal(await page.locator('#sound-bass-value').textContent(),'10%');
  await page.locator('#sound-preset').selectOption('custom');
  await page.locator('#sound-compare').click();
  assert.equal(await page.locator('#sound-compare').getAttribute('aria-pressed'),'true');
  await page.locator('#sound-enabled').uncheck();
  assert.equal(await page.locator('#sound-compare').isDisabled(),true);
  const band = page.locator('.sound-band input').first();
  await band.fill('12'); await band.dispatchEvent('input');
  assert.equal(await page.evaluate(()=>soundSettings.eq[0]),12);
  await band.fill('-12'); await band.dispatchEvent('input');
  assert.equal(await page.evaluate(()=>soundSettings.eq[0]),-12);
  const knob = page.locator('.frequency-knob').first();
  await knob.focus(); await knob.press('ArrowUp');
  assert.equal(await knob.getAttribute('aria-valuenow'),'32');
  const box = await knob.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+3);
  await page.mouse.down();
  assert.equal(await knob.getAttribute('aria-valuenow'),'32','Pointer down preserves the current frequency');
  await page.mouse.move(box.x+box.width-3,box.y+box.height/2);
  await page.mouse.up();
  assert.ok(Number(await knob.getAttribute('aria-valuenow'))>32,'Circular mouse movement updates frequency');
  await knob.press('End');
  const pointAt = degrees => ({x:box.x+box.width/2+17*Math.cos(degrees*Math.PI/180),y:box.y+box.height/2+17*Math.sin(degrees*Math.PI/180)});
  const startPoint = pointAt(60);
  await page.mouse.move(startPoint.x,startPoint.y); await page.mouse.down();
  for (const angle of [80,100,120,140]) { const point = pointAt(angle); await page.mouse.move(point.x,point.y); }
  assert.equal(await knob.getAttribute('aria-valuenow'),await knob.getAttribute('aria-valuemax'),'Dragging through the lower gap does not wrap to minimum');
  await page.mouse.up();
  assert.equal(await knob.evaluate(node=>node.classList.contains('is-dragging')),false);
  await knob.click({button:'right'});
  assert.equal(await knob.getAttribute('aria-valuenow'),'31');
  await knob.press('ArrowUp');
  await page.locator('#sound-rename').click();
  await page.locator('#sound-preset-name').fill('耳机');
  await page.locator('#sound-rename-form button[type=submit]').click();
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'耳机 *');
  await page.locator('#sound-save').click();
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'耳机');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('medo.soundPresets')).custom.settings.centers[0]),32);
  await page.locator('#sound-preset').selectOption('flat');
  await page.locator('#sound-preset').selectOption('custom');
  assert.equal(await knob.getAttribute('aria-valuenow'),'32');
  assert.equal(await band.inputValue(),'-12');
  await page.locator('#sound-eq-reset').click();
  assert.equal(await knob.getAttribute('aria-valuenow'),'31');
  assert.equal(await band.inputValue(),'0');
  await page.locator('.frequency-knob').evaluateAll(nodes => nodes.forEach(node => node.dispatchEvent(new KeyboardEvent('keydown', {key:'End', bubbles:true}))));
  await page.locator('#sound-reset').click();
  const resetFrequencies = await page.evaluate(() => ({
    actual:soundSettings.centers, expected:MedoSound.frequencies,
    centered:[...document.querySelectorAll('.knob-dot')].every(dot => Math.abs(Number(dot.getAttribute('cx'))-22)<.001 && Math.abs(Number(dot.getAttribute('cy'))-5)<.001)
  }));
  assert.deepEqual(resetFrequencies.actual,resetFrequencies.expected);
  assert.ok(resetFrequencies.centered,'Reset all returns every frequency knob to its midpoint');
  const frequencyText = page.locator('.sound-frequency').first();
  const frequencyInput = page.locator('.sound-frequency-input').first();
  await frequencyText.dblclick();
  await frequencyInput.fill('35'); await frequencyInput.press('Enter');
  assert.equal(await knob.getAttribute('aria-valuenow'),'35');
  await frequencyText.dblclick();
  await frequencyInput.fill('99999'); await frequencyInput.press('Enter');
  assert.equal(await knob.getAttribute('aria-valuenow'),'35','Out-of-range entry is rejected');
  assert.equal(await frequencyInput.isVisible(),true);
  await frequencyInput.press('Escape');
  assert.equal(await page.locator('#sound-dialog').isVisible(),true);
  assert.equal(await knob.getAttribute('aria-valuenow'),'35');
  await frequencyText.dblclick();
  await frequencyInput.fill(''); await frequencyInput.press('Tab');
  assert.equal(await knob.getAttribute('aria-valuenow'),'35','Empty entry preserves frequency');
  await knob.hover();
  assert.deepEqual(await knob.evaluate(node=>({background:getComputedStyle(node).backgroundColor,cursor:getComputedStyle(node).cursor})),{background:'rgba(0, 0, 0, 0)',cursor:'default'});
  await page.locator('#sound-reset').click();
  assert.deepEqual(await page.locator('#sound-preset option').evaluateAll(nodes=>nodes.map(node=>node.value)),['flat','recommended','custom']);
  assert.deepEqual(await page.locator('.sound-preset-actions > button').evaluateAll(nodes=>nodes.map(node=>node.id)),['sound-save','sound-save-as','sound-rename','sound-delete']);
  await page.locator('#sound-preset').selectOption('recommended');
  assert.equal(await page.locator('#sound-save-as').isDisabled(),true);
  const recommended = await page.evaluate(()=>({
    eq:soundSettings.eq, centers:soundSettings.centers,
    effects:[...document.querySelectorAll('.sound-controls output')].map(el=>el.textContent),
    trim:[...document.querySelectorAll('.sound-trim-controls output')].map(el=>el.textContent)
  }));
  assert.deepEqual(recommended,{eq:[2,2,1.5,1,0,0,0,0,.5,1],centers:[31,63,109,267,354,1000,2000,4000,8600,16000],effects:['10%','18%','13%','15%','10%'],trim:['0 dB','居中']});
  await band.fill('3'); await band.dispatchEvent('input');
  await page.locator('#sound-save-as').click();
  await page.locator('#sound-preset-name').fill('作者推荐');
  await page.locator('#sound-rename-form button[type=submit]').click();
  assert.equal(await page.locator('#sound-rename-dialog').isVisible(),true,'Save as rejects duplicate names');
  await page.locator('#sound-preset-name').fill('我的试听');
  await page.locator('#sound-rename-form button[type=submit]').click();
  const newId = await page.locator('#sound-preset').inputValue();
  assert.ok(newId.startsWith('user-'));
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'我的试听');
  assert.equal(await page.locator('#sound-save').isDisabled(),true);
  assert.equal(await page.locator('#sound-save-as').isDisabled(),true);
  await page.locator('#sound-preset').selectOption('recommended');
  assert.equal(await band.inputValue(),'2','Save as preserves the source preset');
  await page.locator('#sound-preset').selectOption(newId);
  assert.equal(await band.inputValue(),'3','New preset restores its own settings');
  assert.equal(await page.evaluate(id=>MedoSound.normalize(JSON.parse(localStorage.getItem('medo.soundPresets'))[id].settings).preset,newId),newId);
  await page.locator('#sound-rename').click();
  await page.locator('#sound-preset-name').fill('我的新预设');
  await page.locator('#sound-rename-form button[type=submit]').click();
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'我的新预设');
  await page.locator('#sound-preset').selectOption('recommended');
  const pairedPanels = await page.locator('.sound-workspace').evaluate(workspace => {
    const effects = workspace.firstElementChild.getBoundingClientRect();
    const equalizer = workspace.querySelector('.sound-equalizer').getBoundingClientRect();
    return effects.right <= equalizer.left && Math.abs(effects.top - equalizer.top) < 2;
  });
  assert.ok(pairedPanels, 'Effects and EQ align in the same visible layout');
  await page.setViewportSize({width:960,height:720});
  assert.equal(await page.locator('#sound-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  const aligned = await page.evaluate(() => {
    const left = document.querySelector('.sound-controls').getBoundingClientRect();
    const right = document.querySelector('.sound-eq-plot').getBoundingClientRect();
    const dialog = document.querySelector('#sound-dialog');
    return Math.abs(left.top-right.top)<1 && Math.abs(left.bottom-right.bottom)<1 && dialog.scrollHeight <= dialog.clientHeight;
  });
  assert.ok(aligned,'Control regions align and fit without vertical scrolling at 960×720');
  assert.ok(await page.locator('.sound-controls label').first().getAttribute('title'));
  assert.ok(await knob.getAttribute('title'));
  for (const themeName of ['light','dark']) {
    await page.evaluate(name=>applyTheme(name),themeName);
    await page.screenshot({path:require('node:path').join(__dirname,'artifacts',`sound-console-${themeName}.png`)});
    await page.locator('#sound-preset').click();
    await page.waitForTimeout(160);
    await page.screenshot({path:require('node:path').join(__dirname,'artifacts',`sound-presets-${themeName}.png`)});
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#sound-dialog').isVisible(),true,'Escape closes only the preset menu');
  }
  await page.screenshot({path:require('node:path').join(__dirname,'artifacts','sound-settings.png')});
  await page.keyboard.press('Escape');
  await page.locator('#sound-dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('#open-sound-settings').evaluate(el=>el===document.activeElement),true);
  await page.setViewportSize({width:1280,height:820});
  for (const themeName of ['light','dark']) {
    await page.evaluate(name=>applyTheme(name),themeName);
    await page.locator('#open-sound-settings').scrollIntoViewIfNeeded();
    await page.evaluate(()=>document.getAnimations().forEach(animation=>animation.finish()));
    assert.notEqual(await page.locator('#sound-quick-enabled').evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)','Quick switch has a visible off track');
    await page.screenshot({path:require('node:path').join(__dirname,'artifacts',`sound-entry-${themeName}.png`)});
  }
  await page.evaluate(id=>{ soundSettings = MedoSound.normalize({...savedSoundPreset(id),preset:id}); updateSoundSettings(); },newId);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#sound-preset').value.startsWith('user-'));
  assert.equal(await page.locator('#sound-preset').inputValue(),newId);
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'我的新预设');
  assert.equal(await page.evaluate(()=>soundSettings.eq[0]),3,'Saved custom preset survives reload');
  await page.evaluate(()=>{currentView='settings';render();});
  await page.locator('#open-sound-settings').click();
  await page.locator('#sound-delete').click();
  await page.locator('#sound-delete-cancel').click();
  assert.equal(await page.locator('#sound-preset').inputValue(),newId);
  await page.locator('#sound-delete').click();
  await page.locator('#sound-delete-confirm').click();
  assert.equal(await page.locator('#sound-preset').inputValue(),'flat');
  assert.equal(await page.locator('#sound-delete').isDisabled(),true);
  assert.equal(await page.locator(`#sound-preset option[value="${newId}"]`).count(),0);
  await page.locator('#sound-preset').click();
  await page.getByRole('menuitemradio', {name:'作者推荐', exact:true}).click({button:'right'});
  await page.locator('#sound-preset-menu').waitFor({state:'visible'});
  await page.locator('[data-preset-action="copy"]').click();
  const copiedId = await page.locator('#sound-preset').inputValue();
  assert.ok(copiedId.startsWith('user-'));
  assert.equal(await band.inputValue(),'2');
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'作者推荐 副本');
  await page.locator('#sound-preset').click({button:'right'});
  await page.locator('[data-preset-action="rename"]').click();
  await page.locator('#sound-preset-name').fill('右键重命名');
  await page.locator('#sound-rename-form button[type=submit]').click();
  assert.equal(await page.locator('#sound-preset option:checked').textContent(),'右键重命名');
  await page.locator('#sound-preset').click({button:'right'});
  await page.locator('[data-preset-action="delete"]').click();
  await page.locator('#sound-delete-confirm').click();
  assert.equal(await page.locator(`#sound-preset option[value="${copiedId}"]`).count(),0);
  assert.equal(await page.evaluate(id=>JSON.parse(localStorage.getItem('medo.soundPresets'))[id] === undefined,newId),true);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#sound-preset').value==='flat');
  assert.equal(await page.locator(`#sound-preset option[value="${newId}"]`).count(),0);
  console.log('Sound enhancement passed: real offline audio, bypass, EQ response, native output ceiling, harmonics, presets, persistence and layout');
};
