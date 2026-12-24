export type Theme = "system" | "light" | "dark"
export const themes: { value: Theme; label: string }[] = [
  { value: "system", label: "Wie das Gerät" }, { value: "light", label: "Hell" }, { value: "dark", label: "Dunkel" },
]
const key = "va-theme"
/** Runs in the head before the first paint and follows the device afterwards. */
export const themeScript = `(function(){var m=matchMedia("(prefers-color-scheme: dark)");function a(){var t=null;try{t=localStorage.getItem("${key}")}catch(e){}document.documentElement.classList.toggle("dark",t==="dark"||(t!=="light"&&m.matches))}window.addEventListener("va-theme",a);window.addEventListener("storage",a);m.addEventListener("change",a);a()})()`
export function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(key)
    return stored === "light" || stored === "dark" ? stored : "system"
  } catch { return "system" }
}
export function setTheme(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(key)
    else localStorage.setItem(key, theme)
  } catch { /* Without storage the device setting stays in use. */ }
  window.dispatchEvent(new Event("va-theme"))
}
