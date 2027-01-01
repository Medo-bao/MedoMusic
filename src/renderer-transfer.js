const backupDialog = /** @type {HTMLDialogElement} */ (document.querySelector("#backup-restore-dialog"));
const backupExport = /** @type {HTMLButtonElement} */ (document.querySelector("#backup-export"));
const backupImport = /** @type {HTMLButtonElement} */ (document.querySelector("#backup-import"));
let backupPreview = null;
let backupRestoring = false;
let choosingFolder = false;
const backupConfirm = /** @type {HTMLButtonElement} */ (document.querySelector("#backup-confirm"));
const backupError = /** @type {HTMLElement} */ (document.querySelector("#backup-error"));
const backupRows = new Map();

function setBackupBusy(busy) {
  backupDialog.setAttribute("aria-busy", String(busy));
  for (const button of backupDialog.querySelectorAll("button")) button.disabled = busy;
}

function addBackupFolder(root) {
  const row = document.createElement("div");
  const paths = document.createElement("div");
  const source = document.createElement("strong");
  const destination = document.createElement("small");
  const actions = document.createElement("div");
  const choose = document.createElement("button"), reset = document.createElement("button");
  source.textContent = root;
  source.title = root;
  destination.textContent = "沿用原目录";
  choose.type = reset.type = "button";
  choose.textContent = "选目录";
  choose.setAttribute("aria-label", "为 " + root + " 选择新目录");
  reset.textContent = "撤销";
  reset.setAttribute("aria-label", "撤销 " + root + " 的目录选择");
  reset.hidden = true;
  choose.onclick = () => changeBackupFolder(root, false, choose);
  reset.onclick = () => changeBackupFolder(root, true, choose);
  paths.append(source, destination);
  actions.className = "backup-folder-actions";
  actions.append(choose, reset);
  row.append(paths, actions);
  backupRows.set(root, { destination, reset });
  document.querySelector("#backup-roots").append(row);
}

async function changeBackupFolder(root, reset, choose) {
  if (!backupPreview || backupRestoring || choosingFolder) return;
  choosingFolder = true;
  setBackupBusy(true);
  backupError.hidden = true;
  try {
    const locations = await window.medo.mapBackupFolder(backupPreview.token, root, { reset, preview: true });
    for (const { original, target, chosen } of locations || []) {
      const row = backupRows.get(original);
      const changed = target !== original;
      row.destination.textContent = changed ? "恢复到 " + target : "沿用原目录";
      row.destination.classList.toggle("remapped", changed);
      row.destination.title = target;
      row.reset.hidden = !chosen;
    }
  } catch {
    backupError.textContent = "未能更改音乐目录，请重试。";
    backupError.hidden = false;
  } finally {
    choosingFolder = false;
    setBackupBusy(false);
    choose.focus({ preventScroll: true });
  }
}

function currentBackupValues() {
  persist();
  return snapshotStoredValues();
}

function clearBackupPreview() {
  if (backupPreview && !backupRestoring) window.medo.cancelBackup(backupPreview.token);
  backupPreview = null;
  document.querySelector("#backup-roots").replaceChildren();
  backupRows.clear();
}

async function withBackupFile(button, progress, task) {
  if (button.disabled || backupPreview) return;
  const label = button.textContent;
  backupExport.disabled = backupImport.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = progress;
  try { await task(); }
  finally {
    button.textContent = label;
    button.removeAttribute("aria-busy");
    backupExport.disabled = false;
    backupImport.disabled = backupApplied === "pending";
  }
}

backupExport.addEventListener("click", () => withBackupFile(backupExport, "导出中…", async () => {
  try {
    if (await window.medo.exportBackup(currentBackupValues())) AppEvents.emit("feedback:show", "换机备份已导出");
  } catch { AppEvents.emit("feedback:show", "导出备份失败，请检查保存位置和可用空间"); }
}));

backupImport.addEventListener("click", () => withBackupFile(backupImport, "读取中…", async () => {
  try {
    const preview = await window.medo.openBackup();
    if (!preview) return;
    backupPreview = preview;
    document.querySelector("#backup-counts").textContent =
      preview.tracks + " 首歌曲 · " + preview.playlists + " 个歌单 · " + preview.favorites + " 首收藏";
    backupError.hidden = true;
    backupConfirm.textContent = "恢复并替换";
    /** @type {HTMLElement} */ (document.querySelector("#backup-roots-section")).hidden = !preview.roots.length;
    preview.roots.forEach(addBackupFolder);
    backupDialog.showModal();
  } catch {
    clearBackupPreview();
    AppEvents.emit("feedback:show", "无法读取备份，请选择有效的 MedoMusic 换机备份");
  }
}));

/** @type {HTMLButtonElement} */ (document.querySelector("#backup-cancel")).onclick = () => backupDialog.close();
backupDialog.addEventListener("cancel", event => { if (backupRestoring || choosingFolder) event.preventDefault(); });
backupDialog.addEventListener("close", () => {
  if (backupDialog.open) return;
  clearBackupPreview();
  backupImport.focus({ preventScroll: true });
});
backupConfirm.addEventListener("click", async () => {
  if (!backupPreview || backupRestoring || choosingFolder) return;
  backupRestoring = true;
  setBackupBusy(true);
  backupConfirm.textContent = "正在恢复…";
  backupError.hidden = true;
  try {
    await window.medo.restoreBackup(backupPreview.token, currentBackupValues());
    location.reload();
  } catch (error) {
    backupRestoring = false;
    setBackupBusy(false);
    backupConfirm.textContent = "恢复并替换";
    backupError.textContent = error.message?.includes("目录映射后") ? "多个记录指向了同一路径，请检查目录选择。" : "未能恢复备份，请检查可用空间并重试。";
    backupError.hidden = false;
    backupConfirm.focus();
  }
});

if (backupApplied === "pending") {
  backupImport.disabled = true;
  backupImport.title = "上次恢复尚未完成，请检查资料目录后重新启动播放器";
  document.getElementById("profile-import").hidden = true;
} else if (backupApplied) {
  window.addEventListener("load", () => AppEvents.emit("feedback:show",
    backupApplied === "restored" ? "换机备份已恢复" : "恢复失败，已还原本机资料"), { once: true });
}
