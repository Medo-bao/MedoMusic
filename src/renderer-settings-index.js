function createSettingsIndex(scroller, isOpen, stopPageMotion) {
  const index = scroller.querySelector(".settings-index");
  const sections = [...scroller.querySelectorAll("#settings-panel > .settings-group")];
  const maximumScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  let frame = 0;
  let selectedAtEnd = null;
  let wasAtEnd = false;
  let currentButton = null;
  let resized = true;

  function update() {
    frame = 0;
    if (!isOpen()) {
      selectedAtEnd = null;
      wasAtEnd = false;
      return;
    }
    const limit = maximumScroll();
    const atEnd = limit > 2 && scroller.scrollTop >= limit - 2;
    if (!atEnd && wasAtEnd) selectedAtEnd = null;
    wasAtEnd = atEnd;
    const threshold = index.getBoundingClientRect().bottom + 12;
    const section = atEnd ? selectedAtEnd || sections.at(-1)
      : sections.findLast(group => group.getBoundingClientRect().top <= threshold) || sections[0];
    const button = index.children[sections.indexOf(section)];
    if (!button || (button === currentButton && !resized)) return;
    const x = button.offsetLeft + button.offsetWidth / 2;
    const y = button.offsetTop + button.offsetHeight - 4;
    index.style.setProperty("--index-x", x + "px");
    index.style.setProperty("--index-y", y + "px");
    resized = false;
    if (currentButton === button) return;
    currentButton?.removeAttribute("aria-current");
    button.setAttribute("aria-current", "location");
    currentButton = button;
  }

  function schedule() {
    if (!frame && isOpen()) frame = requestAnimationFrame(update);
  }

  for (const section of sections) {
    const heading = document.getElementById(section.getAttribute("aria-labelledby"));
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = heading.textContent;
    button.setAttribute("aria-controls", section.id);
    heading.tabIndex = -1;
    button.addEventListener("click", event => {
      stopPageMotion();
      const top = scroller.scrollTop + section.getBoundingClientRect().top
        - scroller.getBoundingClientRect().top - index.offsetHeight - 10;
      const limit = maximumScroll();
      selectedAtEnd = limit > 2 && top >= limit - 2 ? section : null;
      scroller.scrollTo({ top, behavior: event.detail > 0 ? "smooth" : "instant" });
      if (!event.detail) heading.focus({ preventScroll: true });
      schedule();
    });
    index.append(button);
  }

  index.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const buttons = [...index.children];
    const from = buttons.indexOf(event.target);
    if (from < 0) return;
    event.preventDefault();
    buttons[(from + step + buttons.length) % buttons.length].focus({ preventScroll: true });
  });
  scroller.addEventListener("scroll", schedule, { passive: true });
  const resize = new ResizeObserver(() => {
    if (!isOpen()) {
      selectedAtEnd = null;
      wasAtEnd = false;
      return;
    }
    resized = true;
    scroller.style.setProperty("--settings-index-height", index.offsetHeight + "px");
    schedule();
  });
  resize.observe(index);
  resize.observe(scroller);
  return schedule;
}
