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
