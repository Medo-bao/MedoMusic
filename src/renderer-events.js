// Lightweight synchronous event bus for decoupling renderer modules without
// circular direct calls between storage, domain logic, and UI layers.

/** @type {AppEventsApi} */
const AppEvents = (() => {
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map();

  /**
   * @param {string} event
   * @param {Function} handler
   * @returns {() => void}
   */
  function on(event, handler) {
    if (typeof event !== "string" || typeof handler !== "function") return () => {};
    let bucket = listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      listeners.set(event, bucket);
    }
    bucket.add(handler);
    return () => off(event, handler);
  }

  /**
   * @param {string} event
   * @param {Function} handler
   */
  function off(event, handler) {
    const bucket = listeners.get(event);
    if (!bucket) return;
    bucket.delete(handler);
    if (!bucket.size) listeners.delete(event);
  }

  /**
   * @param {string} event
   * @param {Function} handler
   * @returns {() => void}
   */
  function once(event, handler) {
    /** @param {...any} args */
    const wrapped = (...args) => {
      off(event, wrapped);
      return handler(...args);
    };
    return on(event, wrapped);
  }

  /**
   * @param {string} event
   * @param {...any} args
   */
  function emit(event, ...args) {
    const bucket = listeners.get(event);
    if (!bucket || !bucket.size) return;
    for (const handler of [...bucket]) handler(...args);
  }

  return { on, off, once, emit };
})();

window.AppEvents = AppEvents;

// Observe a single press even if it ends outside the original control.
// Only a real release may commit a drop or a seek. Capture can move from
// a touch target to its parent, so ignore capture loss on descendants.
/**
 * @param {HTMLElement} source
 * @param {number} pointerId
 * @param {(release: PointerEvent | null) => void} onEnd
 */
function watchPointerEnd(source, pointerId, onEnd) {
  const controller = new AbortController();
  const { signal } = controller;
  const finish = release => {
    if (signal.aborted) return;
    controller.abort();
    if (!release && source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
    onEnd(release);
  };
  const cancel = () => finish(null);
  window.addEventListener("pointerup", event => {
    if (event.pointerId === pointerId) finish(event);
  }, { capture: true, signal });
  window.addEventListener("pointercancel", event => {
    if (event.pointerId === pointerId) cancel();
  }, { capture: true, signal });
  source.addEventListener("lostpointercapture", event => {
    if (event.target === source && event.pointerId === pointerId) cancel();
  }, { signal });
  window.addEventListener("blur", cancel, { signal });
  return { signal, cancel };
}
