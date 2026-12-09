// The theme toggle in the header: Auto (the system's), Light or Dark. A choice is kept in
// localStorage as "theme"; Auto removes it. _head.html applies a kept choice before the
// first paint, so there is no flash.

const ICONS = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
}
const NEXT = { auto: "light", light: "dark", dark: "auto" }
const LABEL = { auto: "Theme: as the system", light: "Theme: light", dark: "Theme: dark" }

const stored = () => {
  try {
    const theme = localStorage.getItem("theme")
    return theme === "light" || theme === "dark" ? theme : "auto"
  } catch {
    return "auto"
  }
}

function apply(theme) {
  if (theme === "auto") delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  try {
    if (theme === "auto") localStorage.removeItem("theme")
    else localStorage.setItem("theme", theme)
  } catch {}
  for (const button of document.querySelectorAll(".theme-toggle")) {
    button.innerHTML = ICONS[theme]
    button.title = `${LABEL[theme]} (click for ${NEXT[theme] === "auto" ? "the system" : NEXT[theme]})`
    button.setAttribute("aria-label", button.title)
  }
}

for (const header of document.querySelectorAll(".site-header .wrap")) {
  const button = document.createElement("button")
  button.type = "button"
  button.className = "theme-toggle"
  button.addEventListener("click", () => apply(NEXT[stored()]))
  header.append(button)
}
apply(stored())

addEventListener("storage", (e) => {
  if (e.key === "theme") apply(stored())
})

// The deployed version, in the footer
const version = document.querySelector('meta[name="version"]')?.content
for (const el of document.querySelectorAll(".site-footer .version")) el.textContent = version ?? ""
