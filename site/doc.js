// The sidebars of a prose page (/_layout.html): "Contents" on the left, the page's sections
// (h2, which revision writes as {{toc}}), and "On this page" on the right, the parts (h3) of
// the section being read. Both follow the reader as they scroll.

const article = document.querySelector(".doc > article")
const contents = document.querySelector(".doc .contents nav")
const outline = document.querySelector(".doc .outline nav")

const list = (headings) => {
  const ol = document.createElement("ol")
  for (const h of headings) {
    const li = document.createElement("li")
    const a = document.createElement("a")
    a.href = `#${h.id}`
    a.textContent = h.textContent.replace(/^#\s*/, "").trim()
    li.append(a)
    ol.append(li)
  }
  return ol
}

for (const h of article.querySelectorAll("h2[id], h3[id], h4[id]")) {
  const a = document.createElement("a")
  a.className = "anchor"
  a.href = `#${h.id}`
  a.textContent = "#"
  a.setAttribute("aria-hidden", "true")
  h.prepend(a)
}

const h2s = [...article.querySelectorAll("h2[id]")]
if (h2s.length === 0) document.querySelector(".doc .contents").hidden = true
const above = (headings) => headings.filter((h) => h.getBoundingClientRect().top < 100).at(-1)

function follow() {
  for (const a of document.querySelectorAll(".doc aside a.here")) a.classList.remove("here")
  const current = above(h2s)
  if (current) contents.querySelector(`a[href="#${CSS.escape(current.id)}"]`)?.classList.add("here")
  const parts = []
  for (let el = current?.nextElementSibling; el && el.tagName !== "H2"; el = el.nextElementSibling) {
    if (el.tagName === "H3" && el.id) parts.push(el)
  }
  const key = current?.id ?? ""
  if (outline.dataset.section !== key) {
    outline.dataset.section = key
    outline.replaceChildren(list(parts))
    outline.parentElement.hidden = parts.length === 0
  }
  const part = above(parts)
  if (part) outline.querySelector(`a[href="#${CSS.escape(part.id)}"]`)?.classList.add("here")
}
let pending = false
addEventListener("scroll", () => {
  if (pending) return
  pending = true
  requestAnimationFrame(() => {
    pending = false
    follow()
  })
}, { passive: true })
follow()

// On a phone the contents start folded
if (matchMedia("(max-width: 860px)").matches) document.querySelector(".doc .contents details").open = false
