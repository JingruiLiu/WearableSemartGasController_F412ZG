// Dark/light theme. With no saved choice the page follows the OS setting;
// clicking the button saves an explicit choice (per browser, in localStorage).
// Every change fires a "themechange" event on window: canvas-drawn widgets (plots) read
// their colours once, so they listen for it and redraw.

const KEY = "ecls-remote.theme";
const root = document.documentElement;
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

export function currentTheme() {
  return root.dataset.theme || (darkQuery.matches ? "dark" : "light");
}

export function initTheme(button) {
  // The button shows what you will switch TO.
  const render = () => { button.innerHTML = currentTheme() === "dark" ? SUN : MOON; };
  const changed = () => { render(); window.dispatchEvent(new Event("themechange")); };
  button.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    // Fade the colours over instead of snapping (class removed when the fade is over).
    root.classList.add("theme-anim");
    button.classList.toggle("spin");
    clearTimeout(button._animTimer);
    button._animTimer = setTimeout(() => root.classList.remove("theme-anim"), 450);
    root.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch (e) { /* private window: just don't remember */ }
    changed();
  });
  darkQuery.addEventListener("change", changed);  // OS theme changed while open
  render();
}
