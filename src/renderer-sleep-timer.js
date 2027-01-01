(() => {
  const form = /** @type {HTMLFormElement} */ (document.querySelector('#sleep-timer-form'));
  const duration = /** @type {HTMLSelectElement} */ (document.querySelector('#sleep-timer-duration'));
  const custom = /** @type {HTMLElement} */ (document.querySelector('#sleep-timer-custom-control'));
  const minutes = /** @type {HTMLInputElement} */ (document.querySelector('#sleep-timer-minutes'));
  const start = /** @type {HTMLButtonElement} */ (document.querySelector('#sleep-timer-start'));
  const cancel = /** @type {HTMLButtonElement} */ (document.querySelector('#sleep-timer-cancel'));
  const status = /** @type {HTMLElement} */ (document.querySelector('#sleep-timer-status'));
  const remaining = /** @type {HTMLElement} */ (document.querySelector('#sidebar-sleep-time'));
  const settings = document.querySelector('#settings-button');
  let exitTime = '';
  let deadline = null;
  let interval = null;
  let busy = true;

  const updateClock = () => {
    if (deadline === null) return;
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const hours = Math.floor(seconds / 3600);
    const clock = `${hours ? `${hours}:` : ''}${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    remaining.textContent = clock;
    status.textContent = seconds ? `剩余 ${clock} · 将于 ${exitTime} 退出` : '定时已结束，正在退出';
  };
  const render = () => {
    const active = deadline !== null;
    start.disabled = busy;
    cancel.disabled = busy;
    cancel.hidden = !active;
    start.textContent = active ? '重新计时' : '开始定时';
    status.dataset.active = String(active);
    remaining.hidden = !active;
    if (active) {
      settings.setAttribute('aria-describedby', status.id);
      remaining.title = `定时关闭 · 将于 ${exitTime} 退出`;
      updateClock();
    } else {
      settings.removeAttribute('aria-describedby');
      remaining.textContent = '';
      status.textContent = '未开启定时关闭';
    }
  };
  const sync = state => {
    deadline = state.deadline;
    clearInterval(interval);
    if (deadline === null) exitTime = '';
    else {
      const date = new Date(deadline);
      const day = date.toDateString() === new Date().toDateString() ? '' : `${date.getMonth() + 1} 月 ${date.getDate()} 日 `;
      exitTime = day + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    interval = deadline === null ? null : setInterval(updateClock, 1000);
    render();
  };
  duration.addEventListener('change', () => {
    const enabled = duration.value === 'custom';
    custom.hidden = !enabled;
    minutes.disabled = !enabled;
    if (enabled) minutes.focus();
  });
  const update = async operation => {
    if (busy) return;
    busy = true;
    render();
    try {
      sync(await operation());
      AppEvents.emit('feedback:show', deadline === null ? '已取消定时关闭' : '已设置定时关闭');
    } catch {
      AppEvents.emit('feedback:show', '定时关闭设置失败，请重试');
    } finally {
      busy = false;
      render();
    }
  };
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    update(() => window.medo.startSleepTimer(Number(duration.value === 'custom' ? minutes.value : duration.value)));
  });
  cancel.addEventListener('click', () => update(() => window.medo.cancelSleepTimer()));
  window.medo.onSleepTimer(sync);
  window.medo.getSleepTimer().then(sync).catch(() => {
    AppEvents.emit('feedback:show', '无法读取定时关闭状态，请重试');
  }).finally(() => { busy = false; render(); });
})();
