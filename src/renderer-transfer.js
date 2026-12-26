// Apply a confirmed restore before the player reads any persisted library settings.
function applyPendingBackup() {
  const pending = window.medo.pendingBackup?.();
  if (!pending) return null;
  const replace = values => {
    for (const key of Object.keys(values)) {
      if (!removeStoredValue(key, true)) throw new Error("storage-remove-failed");
    }
    for (const [key, value] of Object.entries(values)) {
      if (value !== null && !writeStoredValue(key, value, { sync: true, restoring: true })) {
        throw new Error("storage-write-failed");
      }
    }
  };
  try {
    replace(pending.storage);
    if (window.medo.finishBackup(pending.token, true)) return "restored";
  } catch { /* Restore the previous dataset if the profile cannot accept the backup. */ }
  try {
    replace(pending.previous);
    if (window.medo.finishBackup(pending.token, false)) return "reverted";
  } catch { /* Keep the transaction available if the profile is still unwritable. */ }
  return "pending";
}

const backupApplied = applyPendingBackup();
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
  const values = Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith("medo."))
    .map(key => [key, localStorage.getItem(key)]));
  Object.assign(values, exportFileBackedStorage());
  return values;
}

backupExport.addEventListener("click", async () => {
  backupExport.disabled = true;
  try {
    if (await window.medo.exportBackup(currentBackupValues())) AppEvents.emit("feedback:show", "换机备份已导出");
  } catch { AppEvents.emit("feedback:show", "导出备份失败，请检查保存位置和可用空间"); }
  finally { backupExport.disabled = false; }
});

backupImport.addEventListener("click", async () => {
  backupImport.disabled = true;
  try {
    const preview = await window.medo.openBackup();
    if (!preview) return;
    backupPreview = preview;
    document.querySelector("#backup-counts").textContent =
      preview.tracks + " 首歌曲 · " + preview.playlists + " 个歌单 · " + preview.favorites + " 首收藏";
    backupError.hidden = true;
    backupConfirm.textContent = "恢复并替换";
    /** @type {HTMLElement} */ (document.querySelector("#backup-roots-section")).hidden = !preview.roots.length;
    const roots = document.querySelector("#backup-roots");
    roots.replaceChildren();
    backupRows.clear();
    preview.roots.forEach(addBackupFolder);
    backupDialog.showModal();
  } catch { AppEvents.emit("feedback:show", "无法读取备份，请选择有效的 MedoMusic 换机备份"); }
  finally { backupImport.disabled = false; }
});

/** @type {HTMLButtonElement} */ (document.querySelector("#backup-cancel")).onclick = () => backupDialog.close();
backupDialog.addEventListener("cancel", event => { if (backupRestoring || choosingFolder) event.preventDefault(); });
backupDialog.addEventListener("close", () => {
  if (backupDialog.open) return;
  if (backupPreview && !backupRestoring) window.medo.cancelBackup(backupPreview.token);
  backupPreview = null;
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

if (backupApplied !== null) window.addEventListener("load", () =>
  AppEvents.emit("feedback:show", { restored: "换机备份已恢复", reverted: "恢复失败，已还原本机资料",
    pending: "恢复尚未完成。请检查资料目录的可用空间和写入权限，再重新打开播放器。" }[backupApplied]), { once: true });
