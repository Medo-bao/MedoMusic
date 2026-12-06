function createSettingsIndex(scroller, isOpen, stopPageMotion) {
  const index = scroller.querySelector(".settings-index");
  const sections = [...scroller.querySelectorAll("#settings-panel > .settings-group")];
  const maximumScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  let frame = 0;
  let selectedAtEnd = null;
  let wasAtEnd = false;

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
    for (const button of index.children) {
      if (button.getAttribute("aria-controls") === section?.id) button.setAttribute("aria-current", "location");
      else button.removeAttribute("aria-current");
    }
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

  scroller.addEventListener("scroll", schedule, { passive: true });
  const resize = new ResizeObserver(() => {
    if (!isOpen()) {
      selectedAtEnd = null;
      wasAtEnd = false;
      return;
    }
    scroller.style.setProperty("--settings-index-height", index.offsetHeight + "px");
    schedule();
  });
  resize.observe(index);
  resize.observe(scroller);
  return schedule;
}
