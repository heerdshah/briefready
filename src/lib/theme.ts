/** Light / dark theme. Saved in this browser and applied as data-theme on <html>; globals.css holds the dark palette. */
export type Theme = "light" | "dark";
const KEY = "briefready:theme:v1";

export const getTheme = (): Theme => {
  try { return localStorage.getItem(KEY) === "dark" ? "dark" : "light"; } catch { return "light"; }
};

export function applyTheme(t: Theme) {
  document.documentElement.setAttribute("data-theme", t);
}

export function setTheme(t: Theme) {
  try { localStorage.setItem(KEY, t); } catch { /* storage unavailable: the choice lasts until reload */ }
  applyTheme(t);
}
