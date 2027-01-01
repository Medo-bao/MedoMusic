// Listening time is derived from the media clock. The calendar and live
// counters read the same per-day totals.
let listeningCalendarSignature = "";
let nextListeningDisplay = 0;
let listeningCalendarRolloverTimer = null;
let listeningPickerYear = Number(AppState.listeningCalendarMonth.slice(0, 4));

function formatListeningTime(milliseconds) {
  const totalMinutes = Math.floor(milliseconds / 60000);
  const hours = Math.floor(totalMinutes / 60);
  return `${hours} 小时 ${String(totalMinutes % 60).padStart(2, "0")} 分钟`;
}

function updateListeningTimeDisplay(force = true) {
  if (!force && AppState.listeningTimeMs < nextListeningDisplay) return;
  const formatted = formatListeningTime(AppState.listeningTimeMs);
  nextListeningDisplay = AppState.listeningTimeMs ? AppState.listeningTimeMs + 60000 - AppState.listeningTimeMs % 60000 : 1;
  for (const id of ["recent-listening-time", "settings-listening-time"]) {
    const label = document.getElementById(String(id));
    if (label.textContent !== formatted) label.textContent = formatted;
  }
  document.querySelector("#reset-listening-time").disabled = AppState.listeningTimeMs <= 0;
  if (AppState.currentView === "settings") renderListeningCalendar();
}

function recordListeningTime(milliseconds, endedAt = Date.now()) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0 || !Number.isFinite(endedAt)) return;
  const duration = Math.floor(milliseconds + AppState.listeningFractionalMs);
  const end = Math.floor(endedAt);
  if (!Number.isFinite(new Date(end - duration).getTime()) || !Number.isFinite(new Date(end).getTime())) return;
  AppState.listeningFractionalMs = milliseconds + AppState.listeningFractionalMs - duration;
  let cursor = end - duration;
  while (cursor < end) {
    const date = new Date(cursor);
    const key = listeningDateKey(date);
    date.setHours(24, 0, 0, 0);
    const next = Math.min(end, date.getTime());
    if (!AppState.listeningDailyMs[key]) nextListeningDisplay = 0;
    AppState.listeningDailyMs[key] = (AppState.listeningDailyMs[key] || 0) + next - cursor;
    AppState.listeningTimeMs += next - cursor;
    cursor = next;
  }
}

function compactListeningTime(milliseconds) {
  if (!milliseconds) return "—";
  const minutes = Math.floor(milliseconds / 60000);
  if (minutes < 1) return "不足 1 分";
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
}

function showListeningMonth(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0, 4)) < 1) {
    return;
  }
  const today = listeningDateKey(new Date());
  AppState.listeningCalendarMonth = month > today.slice(0, 7) ? today.slice(0, 7) : month;
  if (!AppState.listeningSelectedDate.startsWith(AppState.listeningCalendarMonth)) {
    AppState.listeningSelectedDate = AppState.listeningCalendarMonth === today.slice(0, 7) ? today : `${AppState.listeningCalendarMonth}-01`;
  }
  renderListeningCalendar();
}

function positionListeningMonthPicker() {
  const picker = document.querySelector("#listening-month-picker");
  const anchor = document.querySelector("#listening-calendar-month").getBoundingClientRect();
  const width = picker.offsetWidth, height = picker.offsetHeight;
  const left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8));
  const below = anchor.bottom + height + 16 <= innerHeight;
  const top = below ? anchor.bottom + 8 : Math.max(8, anchor.top - height - 8);
  picker.style.transformOrigin = `${Math.max(0, Math.min(width, anchor.left + anchor.width / 2 - left))}px ${below ? "top" : "bottom"}`;
  picker.style.setProperty("--menu-y", below ? "-4px" : "4px");
  picker.style.left = `${left}px`;
  picker.style.top = `${top}px`;
}

function renderListeningMonthPicker() {
  const today = listeningDateKey(new Date());
  const yearInput = document.querySelector("#listening-picker-year");
  yearInput.value = String(listeningPickerYear);
  yearInput.max = today.slice(0, 4);
  document.querySelector("#listening-picker-previous-year").disabled = listeningPickerYear <= 1;
  document.querySelector("#listening-picker-next-year").disabled = listeningPickerYear >= Number(today.slice(0, 4));
  const grid = document.querySelector("#listening-picker-months");
  if (!grid.children.length) {
    for (let month = 1; month <= 12; month += 1) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `${month} 月`;
      button.addEventListener("click", () => {
        showListeningMonth(`${String(listeningPickerYear).padStart(4, "0")}-${String(month).padStart(2, "0")}`);
        document.querySelector("#listening-month-picker").hidePopover();
        document.querySelector("#listening-calendar-month").focus({ preventScroll: true });
      });
      grid.append(button);
    }
  }
  for (const [index, button] of grid.querySelectorAll("button").entries()) {
    const key = `${String(listeningPickerYear).padStart(4, "0")}-${String(index + 1).padStart(2, "0")}`;
    button.dataset.listeningMonth = key;
    button.setAttribute("aria-label", `${listeningPickerYear} 年 ${index + 1} 月`);
    button.setAttribute("aria-pressed", String(key === AppState.listeningCalendarMonth));
    if (key === today.slice(0, 7)) button.setAttribute("aria-current", "date");
    else button.removeAttribute("aria-current");
    button.disabled = key > today.slice(0, 7);
  }
}

function moveListeningMonth(offset) {
  const date = new Date(`${AppState.listeningCalendarMonth}-01T12:00:00`);
  date.setMonth(date.getMonth() + offset);
  showListeningMonth(listeningDateKey(date).slice(0, 7));
}

function scheduleListeningCalendarRollover() {
  clearTimeout(listeningCalendarRolloverTimer);
  const nextDay = new Date();
  nextDay.setHours(24, 0, 0, 0);
  listeningCalendarRolloverTimer = setTimeout(() => {
    updateListeningTimeDisplay();
    scheduleListeningCalendarRollover();
  }, nextDay.getTime() - Date.now() + 50);
}

function renderListeningCalendar() {
  const today = listeningDateKey(new Date());
  if (today !== AppState.listeningCalendarToday) {
    if (AppState.listeningSelectedDate === AppState.listeningCalendarToday) {
      AppState.listeningSelectedDate = today;
      AppState.listeningCalendarMonth = today.slice(0, 7);
    }
    AppState.listeningCalendarToday = today;
  }
  const [year, month] = AppState.listeningCalendarMonth.split("-").map(Number);
  let monthMilliseconds = 0;
  let yearMilliseconds = 0;
  const monthDays = [];
  for (const [key, milliseconds] of Object.entries(AppState.listeningDailyMs)) {
    if (key.startsWith(AppState.listeningCalendarMonth)) {
      monthMilliseconds += milliseconds;
      monthDays.push([key, Math.floor(milliseconds / 60000), milliseconds > 0]);
    }
    if (key.startsWith(`${String(year).padStart(4, "0")}-`)) yearMilliseconds += milliseconds;
  }
  // Only counters that can grow while this month is displayed set the next
  // refresh. A past month ending at 59.999s must not wake the grid every tick.
  const liveTotals = [AppState.listeningTimeMs];
  if (today.startsWith(AppState.listeningCalendarMonth)) liveTotals.push(AppState.listeningDailyMs[today] || 0, monthMilliseconds);
  if (year === Number(today.slice(0, 4))) liveTotals.push(yearMilliseconds);
  nextListeningDisplay = AppState.listeningTimeMs + 60000 - Math.max(...liveTotals.map(value => value % 60000));
  const signature = JSON.stringify([today, AppState.listeningCalendarMonth, AppState.listeningSelectedDate, monthDays,
    Math.floor(monthMilliseconds / 60000), Math.floor(yearMilliseconds / 60000)]);
  if (signature === listeningCalendarSignature) return;
  listeningCalendarSignature = signature;
  const grid = document.querySelector("#listening-calendar");
  if (grid.dataset.month !== AppState.listeningCalendarMonth) {
    grid.dataset.month = AppState.listeningCalendarMonth;
    const cells = document.createDocumentFragment();
    const firstDay = new Date(`${AppState.listeningCalendarMonth}-01T12:00:00`);
    const offset = (firstDay.getDay() + 6) % 7;
    const lastDay = new Date(firstDay);
    lastDay.setMonth(lastDay.getMonth() + 1, 0);
    const days = lastDay.getDate();
    const slots = Math.ceil((offset + days) / 7) * 7;
    for (let index = 0; index < slots; index += 1) {
      const day = index - offset + 1;
      if (day < 1 || day > days) {
        const blank = document.createElement("span");
        blank.setAttribute("aria-hidden", "true");
        cells.append(blank);
        continue;
      }
      const button = document.createElement("button");
      button.className = "listening-calendar-day";
      button.dataset.listeningDate = `${AppState.listeningCalendarMonth}-${String(day).padStart(2, "0")}`;
      button.innerHTML = `<span>${day}</span><small></small>`;
      button.addEventListener("click", () => {
        AppState.listeningSelectedDate = button.dataset.listeningDate;
        renderListeningCalendar();
      });
      cells.append(button);
    }
    grid.replaceChildren(cells);
  }
  for (const button of grid.querySelectorAll("[data-listening-date]")) {
    const key = button.dataset.listeningDate;
    const milliseconds = AppState.listeningDailyMs[key] || 0;
    const formatted = compactListeningTime(milliseconds);
    const label = button.querySelector("small");
    if (label.textContent !== formatted) label.textContent = formatted;
    button.classList.toggle("has-listening", milliseconds > 0);
    const selected = key === AppState.listeningSelectedDate;
    button.classList.toggle("selected", selected);
    button.tabIndex = selected ? 0 : -1;
    button.setAttribute("aria-pressed", String(selected));
    if (key === today) button.setAttribute("aria-current", "date");
    else button.removeAttribute("aria-current");
    button.disabled = key > today;
    button.setAttribute("aria-label", `${key}，${milliseconds ? "听歌 " + formatted : "未听歌"}`);
  }
  const monthLabel = `${year}年${String(month).padStart(2, "0")}月`;
  document.querySelector("#listening-calendar-month-label").textContent = monthLabel;
  document.querySelector("#listening-calendar-month").setAttribute("aria-label", `选择统计月份，当前 ${monthLabel}`);
  document.querySelector("#listening-calendar-previous").disabled = AppState.listeningCalendarMonth === "0001-01";
  document.querySelector("#listening-calendar-next").disabled = AppState.listeningCalendarMonth >= today.slice(0, 7);
  document.querySelector("#listening-day-label").textContent = AppState.listeningSelectedDate === today ? "今日" : `${Number(AppState.listeningSelectedDate.slice(5, 7))} 月 ${Number(AppState.listeningSelectedDate.slice(8))} 日`;
  document.querySelector("#listening-month-label").textContent = AppState.listeningCalendarMonth === today.slice(0, 7) ? "本月" : `${month} 月`;
  document.querySelector("#listening-year-label").textContent = String(year) === today.slice(0, 4) ? "今年" : `${year} 年`;
  for (const [id, milliseconds] of [
    ["listening-day-time", AppState.listeningDailyMs[AppState.listeningSelectedDate] || 0],
    ["listening-month-time", monthMilliseconds],
    ["listening-year-time", yearMilliseconds]
  ]) {
    const label = document.getElementById(String(id));
    const formatted = formatListeningTime(milliseconds);
    if (label.textContent !== formatted) label.textContent = formatted;
  }
}

// One tab stop for the grid. Arrows move by a day or a week across month
// boundaries, with the same local dates and future limit as pointer selection.
document.querySelector("#listening-calendar").addEventListener("keydown", event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest("[data-listening-date]");
  if (!(button instanceof HTMLButtonElement)) return;
  const date = new Date(button.dataset.listeningDate + "T12:00:00");
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  if (step) date.setDate(date.getDate() + step);
  else if (event.key === "Home") date.setDate(1);
  else if (event.key === "End") date.setMonth(date.getMonth() + 1, 0);
  else return;
  event.preventDefault();
  if (date.getFullYear() < 1) return;
  const today = listeningDateKey(new Date());
  const target = listeningDateKey(date);
  AppState.listeningSelectedDate = target > today ? today : target;
  showListeningMonth(AppState.listeningSelectedDate.slice(0, 7));
  const selected = document.querySelector('#listening-calendar [aria-pressed="true"]');
  if (selected instanceof HTMLButtonElement) selected.focus();
});

// Read the media clock once per tick or checkpoint. The caller decides if
// this sample needs a write. A checkpoint already includes a minute rollover.
function captureListeningDays(currentTime) {
  if (AppState.listeningPosition === null) return AppState.listeningDailyMs;
  const { playbackRate, seeking } = AppState.audio;
  const elapsed = currentTime - AppState.listeningPosition;
  const rate = AppState.listeningPlaybackRate;
  AppState.listeningPosition = currentTime;
  AppState.listeningPlaybackRate = playbackRate;
  // Buffering stops the media clock. A seek moves its baseline without
  // adding time. Replaying a section counts the new passage normally.
  if (!seeking && elapsed > 0 && rate > 0) {
    recordListeningTime(elapsed * 1000 / rate);
    updateListeningTimeDisplay(false);
  }
  return AppState.listeningDailyMs;
}

function accumulateListeningTime(currentTime = AppState.audio.currentTime) {
  const previousMinute = Math.floor(AppState.listeningTimeMs / 60000);
  const days = captureListeningDays(currentTime);
  if (Math.floor(AppState.listeningTimeMs / 60000) !== previousMinute) storeListeningDays(days, false);
}

AppEvents.on("profile:write", (key, saved) => {
  if (key === "medo.listeningStats") AppState.listeningStatsSaveFailed = !saved;
});

// An explicit save or reset must report a durable result. Routine playback
// checkpoints use the main process's coalescing writer and failure notification.
function persistListeningTime(sync = true, currentTime = AppState.audio.currentTime) {
  return storeListeningDays(captureListeningDays(currentTime), sync);
}

/**
 * @param {Record<string, number>} days
 * @returns {boolean}
 */
function storeListeningDays(days, sync = true) {
  if (profileReadOnly("medo.listeningStats")) return false;
  try {
    const saved = SettingsStore.setJson("medo.listeningStats", { dailyMs: days }, { sync });
    if (!saved) throw new Error("listening-stats-write-failed");
    if (sync || !hasProfileStore()) AppState.listeningStatsSaveFailed = false;
    return true;
  } catch {
    if (!AppState.listeningStatsSaveFailed) AppEvents.emit("feedback:show", "听歌统计保存失败，请检查可用存储空间");
    AppState.listeningStatsSaveFailed = true;
    return false;
  }
}

function startListeningTime() {
  if (AppState.audio.paused || AppState.audio.ended || AppState.audio.seeking || AppState.audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return;
  if (AppState.listeningPosition !== null) return accumulateListeningTime();
  AppState.listeningPosition = AppState.audio.currentTime;
  AppState.listeningPlaybackRate = AppState.audio.playbackRate;
}

function stopListeningTime() {
  // A single pause or source switch can emit pause, emptied and abort.
  if (AppState.listeningPosition === null && !AppState.listeningStatsSaveFailed) return;
  persistListeningTime(false);
  AppState.listeningPosition = null;
}

function resetListeningTime() {
  captureListeningDays(AppState.audio.currentTime);
  if (!storeListeningDays({})) return false;
  AppState.listeningTimeMs = 0;
  AppState.listeningDailyMs = {};
  AppState.listeningFractionalMs = 0;
  if (AppState.listeningPosition !== null) AppState.listeningPosition = AppState.audio.currentTime;
  updateListeningTimeDisplay();
  return true;
}

document.querySelector("#reset-listening-time").addEventListener("click", async () => {
  if (AppState.listeningTimeMs <= 0 || document.querySelector("dialog[open]")) return;
  if (!await confirmAction("重置听歌统计", "确认清空每日、每月、每年和总累计听歌时长？\n此操作不可撤销，最近播放记录和播放次数会保留。", "确认重置")) return;
  if (resetListeningTime()) showActionFeedback("听歌时长统计已重置");
});
const listeningMonthTrigger = document.querySelector("#listening-calendar-month");
const listeningMonthPicker = document.querySelector("#listening-month-picker");
listeningMonthPicker.addEventListener("beforetoggle", event => {
  if (event.newState === "open") {
    listeningPickerYear = Number(AppState.listeningCalendarMonth.slice(0, 4));
    renderListeningMonthPicker();
    requestAnimationFrame(() => {
      if (listeningMonthPicker.matches(":popover-open")) positionListeningMonthPicker();
    });
  }
});
listeningMonthPicker.addEventListener("toggle", event => {
  listeningMonthTrigger.setAttribute("aria-expanded", String(event.newState === "open"));
  if (event.newState === "open") {
    const selected = listeningMonthPicker.querySelector('[aria-pressed="true"]:not(:disabled)') ||
      listeningMonthPicker.querySelector("#listening-picker-months button:not(:disabled)");
    selected?.focus({ preventScroll: true });
  }
});
document.querySelector("#listening-picker-previous-year").addEventListener("click", () => {
  listeningPickerYear -= 1;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-next-year").addEventListener("click", () => {
  listeningPickerYear += 1;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-year").addEventListener("change", function () {
  const year = this.valueAsNumber;
  if (Number.isInteger(year) && year >= 1 && year <= new Date().getFullYear()) listeningPickerYear = year;
  renderListeningMonthPicker();
});
document.querySelector("#listening-picker-year").addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  event.stopPropagation();
  event.target.dispatchEvent(new Event("change"));
  listeningMonthPicker.querySelector("#listening-picker-months button:not(:disabled)")?.focus();
});
listeningMonthPicker.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    listeningMonthPicker.hidePopover();
    listeningMonthTrigger.focus({ preventScroll: true });
    return;
  }
  const buttons = [...listeningMonthPicker.querySelectorAll("#listening-picker-months button")];
  const index = buttons.findIndex(button => button === document.activeElement);
  if (index < 0) return;
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 };
  if (event.key in offsets || event.key === "Home" || event.key === "End") {
    event.preventDefault();
    let next = event.key === "Home" ? 0 : event.key === "End" ? buttons.findLastIndex(button => !button.disabled) : index + offsets[event.key];
    next = Math.max(0, Math.min(buttons.length - 1, next));
    if (!buttons[next].disabled) buttons[next].focus();
  }
});
document.querySelector("#listening-picker-current").addEventListener("click", () => {
  AppState.listeningSelectedDate = listeningDateKey(new Date());
  showListeningMonth(AppState.listeningSelectedDate.slice(0, 7));
  listeningMonthPicker.hidePopover();
  listeningMonthTrigger.focus({ preventScroll: true });
});
document.addEventListener("scroll", event => {
  if (listeningMonthPicker.matches(":popover-open") && event.target instanceof Node && !listeningMonthPicker.contains(event.target)) listeningMonthPicker.hidePopover();
}, { capture: true });
window.addEventListener("resize", () => {
  if (listeningMonthPicker.matches(":popover-open")) listeningMonthPicker.hidePopover();
});
window.addEventListener("blur", () => {
  if (listeningMonthPicker.matches(":popover-open")) listeningMonthPicker.hidePopover();
});
document.querySelector("#listening-calendar-previous").addEventListener("click", () => moveListeningMonth(-1));
document.querySelector("#listening-calendar-next").addEventListener("click", () => moveListeningMonth(1));
document.querySelector("#listening-calendar-today").addEventListener("click", () => {
  AppState.listeningSelectedDate = listeningDateKey(new Date());
  showListeningMonth(AppState.listeningSelectedDate.slice(0, 7));
});
