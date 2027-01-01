/* Theme-aware menus shared by track, playlist and select controls. */
function showTransientDialog(dialog) {
  for (const previous of document.querySelectorAll('dialog[data-transient]:not([open])')) {
    if (previous.className !== dialog.className || previous.getAttribute('aria-labelledby') !== dialog.getAttribute('aria-labelledby')) continue;
    const style = getComputedStyle(previous);
    if (style.display !== 'none') {
      dialog.style.setProperty('--resume-opacity', style.opacity);
      dialog.style.setProperty('--resume-transform', style.transform);
      dialog.style.setProperty('--resume-backdrop', getComputedStyle(previous, '::backdrop').opacity);
    }
    previous.remove();
  }
  dialog.dataset.transient = '';
  document.body.append(dialog);
  dialog.showModal();
}

function removeAfterFade(surface) {
  surface.inert = true;
  const transitions = surface.getAnimations().filter(animation =>
    ['opacity', 'transform', 'overlay'].includes(animation.transitionProperty));
  if (transitions.length) Promise.allSettled(transitions.map(animation => animation.finished)).then(() => surface.remove());
  else surface.remove();
}

window.MedoMenus = (() => {
  let dismiss = null;
  let activeAnchor = null;
  const action = (label, name) => ({ label, value: { action: name } });
  const targets = names => [
    action('创建新播放列表', 'create-playlist'),
    ...(names.length ? [{ separator: true }] : []),
    ...names.map(name => ({ label: name, value: { action: 'add-to-playlist', playlist: name } }))
  ];
  function show(items, anchor) {
    dismiss?.();
    activeAnchor = anchor;
    return new Promise(resolve => {
      const controller = new AbortController();
      const signal = controller.signal;
      const previousFocus = document.activeElement;
      const host = [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
      const panels = [];
      const trigger = anchor?.currentTarget || (anchor instanceof Element ? anchor : anchor?.target);
      const rect = trigger?.getBoundingClientRect?.();
      const keyboardContext = anchor?.type === 'contextmenu' && anchor.clientX === 0 && anchor.clientY === 0 && anchor.button !== 2;
      const pointer = Number.isFinite(anchor?.clientX) && Number.isFinite(anchor?.clientY) && !keyboardContext;
      const scrollOrigin = trigger || (pointer ? document.elementFromPoint(anchor.clientX, anchor.clientY) : previousFocus);
      const scrollOffsets = new Map();
      for (let element = scrollOrigin; element; element = element.parentElement) {
        scrollOffsets.set(element, [element.scrollLeft, element.scrollTop]);
      }
      let done = false;
      let submenuTimer = 0;
      const cancelSubmenuSwitch = () => clearTimeout(submenuTimer);
      const closePanel = panel => {
        panel.classList.remove('glass-menu');
        panel.hidePopover();
        removeAfterFade(panel);
      };
      const finish = (value, { restoreFocus = true, focusVisible = undefined } = {}) => {
        if (done) return;
        cancelSubmenuSwitch();
        done = true; controller.abort();
        panels.forEach(closePanel);
        dismiss = null;
        activeAnchor = null;
        if (restoreFocus && previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true, focusVisible });
        resolve(value);
      };
      dismiss = () => finish(null);
      const removeChildren = level => {
        cancelSubmenuSwitch();
        while (panels.length > level + 1) closePanel(panels.pop());
        panels[level]?.querySelectorAll('[aria-expanded]').forEach(button => button.setAttribute('aria-expanded', 'false'));
      };
      const place = (panel, x, y, parent) => {
        const width = panel.offsetWidth, height = panel.offsetHeight;
        let originX = x, originY = y;
        if (parent && x + width > innerWidth - 8) {
          x = parent.left - width - 4;
          originX = parent.left;
        } else if (!parent && !pointer && rect && y + height > innerHeight - 8 && rect.top - height >= 8) {
          y = rect.top - height - 4;
          originY = rect.top;
        }
        const left = Math.max(8, Math.min(x, innerWidth - width - 8));
        const top = Math.max(8, Math.min(y, innerHeight - height - 8));
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        panel.style.transformOrigin = `${Math.max(0, Math.min(width, originX - left))}px ${Math.max(0, Math.min(height, originY - top))}px`;
        panel.style.setProperty('--menu-x', parent ? (originX - left > width / 2 ? '5px' : '-5px') : '0px');
        panel.style.setProperty('--menu-y', parent ? '0px' : (originY - top > height / 2 ? '4px' : '-4px'));
      };
      const create = (entries, x, y, level = 0, parentButton = null, pointerOpened = pointer) => {
        const panel = document.createElement('div');
        panel.className = 'glass-menu menu-panel'; panel.popover = 'manual'; panel.tabIndex = -1;
        panel.classList.toggle('pointer-motion', Boolean(pointerOpened));
        panel.setAttribute('role', 'menu'); panel.setAttribute('aria-label', parentButton?.textContent || '操作菜单');
        const buttons = [];
        for (const item of entries) {
          if (item.separator) {
            const line = document.createElement('div'); line.setAttribute('role', 'separator'); panel.append(line); continue;
          }
          const button = document.createElement('button');
          button.type = 'button'; button.setAttribute('role', 'menuitem'); button.tabIndex = -1;
          button.textContent = item.label; button.setAttribute('aria-label', item.label); button.disabled = Boolean(item.disabled);
          if (item.value?.action === 'delete' || item.value?.action === 'remove-from-library') button.classList.add('destructive');
          if (item.checked) button.classList.add('checked');
          if ('checked' in item) { button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-checked', String(item.checked)); }
          if (item.children) { button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false'); }
          const openChild = focus => {
            cancelSubmenuSwitch();
            if (button.disabled) return;
            if (button.getAttribute('aria-expanded') !== 'true') {
              removeChildren(level);
              const rect = button.getBoundingClientRect();
              create(item.children, rect.right + 4, rect.top, level + 1, button, !focus);
              button.setAttribute('aria-expanded', 'true');
            }
            if (focus) panels[level + 1]?.querySelector('button:not(:disabled)')?.focus();
          };
          button.addEventListener('pointerenter', () => {
            cancelSubmenuSwitch();
            if (button.getAttribute('aria-expanded') === 'true') return;
            // Allow a diagonal path across sibling rows into a tall submenu.
            const switchItem = () => item.children && !button.disabled ? openChild(false) : removeChildren(level);
            if (panels[level + 1]) submenuTimer = window.setTimeout(switchItem, 130);
            else if (item.children) switchItem();
          });
          button.addEventListener('click', event => {
            if (item.children) return openChild(true);
            // Chromium can carry the menu's keyboard ring back to a mouse-picked select.
            finish(item.value, { focusVisible: trigger instanceof HTMLSelectElement ? event.detail === 0 : undefined });
          });
          if (item.contextMenu) button.addEventListener('contextmenu', event => {
            event.preventDefault(); event.stopPropagation(); finish(null); item.contextMenu(event);
          });
          button.addEventListener('keydown', event => {
            if (event.key === 'ArrowRight' && item.children) { event.preventDefault(); openChild(true); }
          });
          panel.append(button); buttons.push(button);
        }
        panel.addEventListener('pointerenter', cancelSubmenuSwitch);
        panel.addEventListener('keydown', event => {
          cancelSubmenuSwitch();
          const enabled = buttons.filter(button => !button.disabled);
          const index = enabled.indexOf(document.activeElement);
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            removeChildren(level);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
            enabled[next]?.focus();
          } else if (event.key === 'ArrowLeft' && parentButton) {
            event.preventDefault(); removeChildren(level - 1); parentButton.focus();
          } else if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation();
            if (parentButton) { removeChildren(level - 1); parentButton.focus(); } else finish(null);
          } else if (event.key === 'Tab') { finish(null); }
          else if (event.key.length === 1 && event.key !== ' ') {
            const match = enabled.find(button => button.textContent.toLowerCase().startsWith(event.key.toLowerCase()));
            if (match) { removeChildren(level); match.focus(); }
          }
        });
        panel.addEventListener('contextmenu', event => event.preventDefault());
        panel.addEventListener('scroll', () => removeChildren(level));
        host.append(panel); panels.push(panel); panel.showPopover();
        place(panel, x, y, parentButton?.getBoundingClientRect());
        return panel;
      };
      const root = create(items, pointer ? anchor.clientX : rect?.left ?? 8, pointer ? anchor.clientY : (rect?.bottom ?? 42) + 4,
        0, null, pointer || (trigger instanceof HTMLSelectElement && !trigger.matches(':focus-visible')));
      const initial = root.querySelector('button.checked:not(:disabled)') || root.querySelector('button:not(:disabled)') || root;
      initial.focus({ preventScroll: true });
      if (initial !== root && initial.offsetTop + initial.offsetHeight > root.clientHeight) {
        root.scrollTop = initial.offsetTop - (root.clientHeight - initial.offsetHeight) / 2;
      }
      document.addEventListener('pointerdown', event => {
        // Let the select click toggle its own menu before outside dismissal clears it.
        if (event.button === 0 && anchor instanceof HTMLSelectElement && event.target instanceof Node && anchor.contains(event.target)) return;
        if (!panels.some(panel => panel.contains(event.target))) finish(null, { restoreFocus: false });
      }, { capture: true, signal });
      window.addEventListener('blur', () => finish(null, { restoreFocus: false }), { signal });
      window.addEventListener('resize', () => finish(null), { signal });
      if (host instanceof HTMLDialogElement) host.addEventListener('close', () => finish(null), { signal });
      document.addEventListener('scroll', event => {
        const scroller = event.target === document ? document.scrollingElement : event.target;
        if (!(scroller instanceof Element)) return;
        const initial = scrollOffsets.get(scroller);
        // Focusing the trigger can queue a scroll event before this menu opens.
        if (initial && (scroller.scrollLeft !== initial[0] || scroller.scrollTop !== initial[1])) finish(null);
      }, { capture: true, signal });
    });
  }
  function playlist(options, anchor) {
    return show([action('播放', 'play'), action('播放下一首', 'play-next'),
      action('导出歌单…', 'export'),
      { label: '添加到', disabled: options.canSave === false, children: targets(options.playlists) },
      ...(!options.favorites ? [{ separator: true }, action('重命名', 'rename'), action('删除', 'delete')] : [])], anchor);
  }
  function track(options, anchor) {
    const addTo = { label: '添加到', disabled: options.canSave === false, children: targets(options.playlists) };
    const playNext = action(options.inQueue ? '移至下一首' : '添加到下一首播放', 'play-next');
    const details = [action('编辑信息', 'edit-info'), action('属性', 'properties'), action('打开歌曲位置', 'open-location')];
    if (options.inQueue) {
      return show([
        action('播放', 'play'), { ...playNext, disabled: options.isCurrent }, addTo,
        { ...action(options.favorite ? '取消收藏' : '收藏', 'toggle-favorite'), disabled: !options.favorite && options.canSave === false },
        { separator: true }, ...details,
        { separator: true }, action('从播放队列移除', 'remove-from-queue')
      ], anchor);
    }
    return show([action('播放', 'play'), action('添加到播放队列', 'add-to-queue'), playNext, addTo,
      action(options.currentPlaylist ? '从播放列表中删除' : '删除', options.currentPlaylist ? 'remove-from-playlist' : 'remove-from-library'),
      action('显示专辑', 'show-album'), ...details, { separator: true }, action('选择', 'select')], anchor);
  }
  function chooseTarget(names, anchor) {
    return show(targets(names), anchor);
  }
  // Keep the existing select/change contract while styling its popup in the same layer.
  document.querySelectorAll('select').forEach(select => {
    const open = async () => {
      if (select.disabled) return;
      if (activeAnchor === select) { dismiss?.(); return; }
      const value = await show([...select.options].map(option => ({
        label: option.textContent, value: option.value, disabled: option.disabled, checked: option.selected,
        contextMenu: select.id === 'sound-preset' ? event => option.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY
        })) : null
      })), select);
      if (value !== null && value !== select.value) {
        select.value = value; select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    select.addEventListener('pointerdown', event => { if (event.button === 0) { event.preventDefault(); select.focus({ focusVisible: false }); } });
    select.addEventListener('click', event => { event.preventDefault(); open(); });
    select.addEventListener('keydown', event => {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); open(); }
    });
  });
  return { show, playlist, track, chooseTarget, close: () => dismiss?.() };
})();
