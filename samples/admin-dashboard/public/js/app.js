// Theme: "system" (follow the OS), "light" or "dark", remembered in this
// browser. The <head> applies it before the page paints (see
// views/partials/theme-head.megh.html); this file wires up the toggle.
(function () {
  const ORDER = ["system", "light", "dark"];
  const ICONS = { system: "fa-circle-half-stroke", light: "fa-sun", dark: "fa-moon" };
  const LABELS = { system: "System", light: "Light", dark: "Dark" };

  function read() {
    try {
      return localStorage.getItem("theme") || "system";
    } catch {
      return "system";
    }
  }

  function apply(theme) {
    if (theme === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("theme", theme);
    } catch {}
    for (const button of document.querySelectorAll("[data-theme-toggle]")) {
      const icon = button.querySelector("i");
      if (icon) icon.className = "fas " + ICONS[theme];
      const label = button.querySelector("[data-theme-label]");
      if (label) label.textContent = LABELS[theme];
      button.title = "Theme: " + LABELS[theme] + " (click to change)";
    }
  }

  document.addEventListener("click", (e) => {
    const button = e.target.closest("[data-theme-toggle]");
    if (!button) return;
    const next = ORDER[(ORDER.indexOf(read()) + 1) % ORDER.length];
    apply(next);
  });

  // <form data-confirm="Delete Ada?">: ask before submitting. The message is
  // read from an attribute, never written into a script, so names can't break it.
  document.addEventListener("submit", (e) => {
    const message = e.target.dataset.confirm;
    if (message && !confirm(message)) e.preventDefault();
  });

  apply(read());
})();
