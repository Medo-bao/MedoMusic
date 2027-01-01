// Transient UI messages keep a single live action and timer per surface.

function confirmAction(title, message, confirmLabel = "确认") {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "track-info-dialog playlist-name-dialog confirm-dialog";
    dialog.setAttribute("aria-labelledby", "playlist-confirm-title");
    dialog.setAttribute("aria-describedby", "playlist-confirm-message");
    dialog.innerHTML = `
      <form method="dialog">
        <header class="dialog-heading"><span class="glyph dialog-icon" aria-hidden="true">&#xE7BA;</span><h2 id="playlist-confirm-title"></h2></header>
        <p id="playlist-confirm-message"></p>
        <footer><button value="cancel" autofocus>取消</button><button class="primary" value="confirm">确认</button></footer>
      </form>`;
    dialog.querySelector("h2").textContent = title;
    dialog.querySelector("p").textContent = message;
    dialog.querySelector('button[value="confirm"]').textContent = confirmLabel;
    dialog.addEventListener("close", () => { removeAfterFade(dialog); resolve(dialog.returnValue === "confirm"); }, {once:true});
    showTransientDialog(dialog);
  });
}
let feedbackTimer = null;
function showActionFeedback(message, undo = null, actionLabel = "撤销") {
  let toast = document.getElementById("action-feedback");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "action-feedback";
    toast.className = "action-feedback";
    toast.setAttribute("role", "status");
    document.querySelector("#player-feedback").append(toast);
  }
  const dismiss = () => {
    clearTimeout(feedbackTimer);
    toast.hidden = true;
    toast.inert = true;
    // A hidden undo button must not retain the old library or queue.
    undo = null;
  };
  toast.replaceChildren();
  clearTimeout(feedbackTimer);
  const label = document.createElement("span");
  label.textContent = message;
  toast.append(label);
  if (undo) {
    const button = document.createElement("button");
    button.textContent = actionLabel;
    button.addEventListener("click", () => {
      // An action may immediately replace this notification with its own result.
      const action = undo;
      dismiss();
      action?.();
    }, { once: true });
    // Keep the action available while the user is reading or reaching it.
    const hold = () => clearTimeout(feedbackTimer);
    const resume = () => {
      if (toast.hidden || !toast.contains(button) || button.matches(":hover, :focus")) return;
      hold();
      feedbackTimer = setTimeout(dismiss, 3500);
    };
    button.addEventListener("focus", hold);
    button.addEventListener("blur", resume);
    button.addEventListener("pointerenter", hold);
    button.addEventListener("pointerleave", resume);
    toast.append(button);
  }
  toast.hidden = false;
  toast.inert = false;
  feedbackTimer = setTimeout(dismiss, undo ? 8000 : 3500);
}

AppEvents.on("feedback:show", showActionFeedback);

let playbackErrorTimer = null;
function showPlaybackError(track, message = "播放失败，已自动跳到下一首") {
  let toast = document.getElementById("playback-error-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "playback-error-toast";
    toast.className = "playback-error-toast";
    toast.setAttribute("role", "alert");
    document.querySelector("#player-feedback").append(toast);
  }
  const mediaError = AppState.audio.error;
  const errorNames = { 1: "播放已中止", 2: "文件读取错误", 3: "音频解码失败", 4: "格式不受支持" };
  const detail = mediaError ? `（${errorNames[mediaError.code] || `错误 ${mediaError.code}`}）` : "";
  toast.textContent = `${track?.title || "歌曲"}：${message}${detail}`;
  toast.classList.add("visible");
  clearTimeout(playbackErrorTimer);
  playbackErrorTimer = setTimeout(() => toast.classList.remove("visible"), 4200);
}
