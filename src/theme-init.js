(() => {
  const preference = localStorage.getItem("medo.theme") || "system";
  const resolved = preference === "system"
    ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
    : preference;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.backgroundColor = resolved === "light" ? "#f4f6f7" : "#111416";
})();
