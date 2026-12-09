// Syntax highlighting for JSONito and JSON. Each takes text and gives HTML, and never throws:
// the playground colours whatever is being typed, half-finished or not, and what can't be
// read is marked tk-bad. On load it colours every <code class="language-jito"> and
// <code class="language-json"> already in the page; a page that puts code in later calls
// highlightAll() itself.
//
// JSONito's tokens are a run of base64 digits and then a tag that says what they are
// (doc/syntax.ebnf): ' a short string, ~ a string of that many characters, . an integer,
// a:b. a decimal, ! true/false/null, * a reference, @ a dictionary. Containers are { } and [ ],
// and inside { } every other value is a key.

const B64 = new Set("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_")
const DIGIT = new Map([..."0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_"].map((c, i) => [c, i]))

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
const span = (cls, html, title) => `<span class="${cls}"${title ? ` title="${title}"` : ""}>${html}</span>`

function b64Value(text) {
  let n = 0
  for (const c of text) n = n * 64 + DIGIT.get(c)
  return n
}

export function highlightJito(text) {
  let html = ""
  let i = 0
  const len = text.length
  // One entry per open container: in a map, `count` says whether the next value is a key
  const stack = []
  const isKey = () => {
    const top = stack.at(-1)
    return top?.map && top.count % 2 === 0
  }
  const counted = () => {
    const top = stack.at(-1)
    if (top) top.count++
  }

  while (i < len) {
    const c = text[i]
    // Whitespace
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      let j = i
      while (j < len && " \t\n\r".includes(text[j])) j++
      html += text.slice(i, j)
      i = j
      continue
    }
    // Comments
    if (c === "/" && text[i + 1] === "/") {
      let j = text.indexOf("\n", i)
      if (j < 0) j = len
      html += span("tk-comment", escapeHtml(text.slice(i, j)))
      i = j
      continue
    }
    if (c === "/" && text[i + 1] === "*") {
      let j = text.indexOf("*/", i + 2)
      j = j < 0 ? len : j + 2
      html += span("tk-comment", escapeHtml(text.slice(i, j)))
      i = j
      continue
    }
    // Containers, and ; between the documents of a stream
    if (c === "{" || c === "[") {
      stack.push({ map: c === "{", count: 0 })
      html += span("tk-punct", c)
      i++
      continue
    }
    if (c === "}" || c === "]") {
      stack.pop()
      counted()
      html += span("tk-punct", c)
      i++
      continue
    }
    if (c === ";") {
      html += span("tk-punct", c)
      i++
      continue
    }
    // A base64 run, then its tag
    let j = i
    while (j < len && B64.has(text[j])) j++
    const digits = text.slice(i, j)
    const tag = text[j]
    const key = isKey()
    if (tag === "'") {
      html += span(key ? "tk-key" : "tk-str", `${escapeHtml(digits)}<span class="tk-tag">'</span>`)
      i = j + 1
      counted()
    } else if (tag === "~") {
      const n = b64Value(digits)
      const body = text.slice(j + 1, j + 1 + n)
      const title = `string of ${n} character${n === 1 ? "" : "s"}`
      html += span(key ? "tk-key" : "tk-str", `${escapeHtml(digits)}<span class="tk-tag">~</span>${escapeHtml(body)}`, title)
      i = j + 1 + body.length
      counted()
    } else if (tag === ".") {
      html += span("tk-num", `${escapeHtml(digits)}<span class="tk-tag">.</span>`)
      i = j + 1
      counted()
    } else if (tag === ":") {
      // exponent:base.
      let k = j + 1
      while (k < len && B64.has(text[k])) k++
      const end = text[k] === "." ? k + 1 : k
      html += span("tk-num", `${escapeHtml(digits)}<span class="tk-tag">:</span>${escapeHtml(text.slice(j + 1, end))}`, "decimal: exponent, then digits")
      i = end
      counted()
    } else if (tag === "!") {
      const word = { "": "true", F: "false", N: "null", I: "Infinity", i: "-Infinity", n: "NaN" }[digits]
      html += span(word ? "tk-lit" : "tk-bad", `${escapeHtml(digits)}<span class="tk-tag">!</span>`, word)
      i = j + 1
      counted()
    } else if (tag === "*") {
      html += span("tk-ref", `${escapeHtml(digits)}<span class="tk-tag">*</span>`, `reference to value ${b64Value(digits)}`)
      i = j + 1
      counted()
    } else if (tag === "@") {
      html += span("tk-dict", `${escapeHtml(digits)}<span class="tk-tag">@</span>`, "dictionary")
      i = j + 1
    } else {
      // Digits still being typed, or a character JSONito doesn't have
      const end = j > i ? j : j + 1
      html += span(j === len ? "tk-str" : "tk-bad", escapeHtml(text.slice(i, end)))
      i = end
    }
  }
  return html
}

const JSON_TOKEN = /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g

export function highlightJson(text) {
  let html = ""
  let at = 0
  for (const m of text.matchAll(JSON_TOKEN)) {
    html += escapeHtml(text.slice(at, m.index))
    at = m.index + m[0].length
    const [, string, colon, number, literal, punct] = m
    if (string) html += span(colon ? "tk-key" : "tk-str", escapeHtml(string)) + (colon ? span("tk-punct", escapeHtml(colon)) : "")
    else if (number) html += span("tk-num", number)
    else if (literal) html += span("tk-lit", literal)
    else html += span("tk-punct", escapeHtml(punct))
  }
  return html + escapeHtml(text.slice(at))
}

export function highlightAll(root = document) {
  for (const code of root.querySelectorAll("code.language-jito")) code.innerHTML = highlightJito(code.textContent)
  for (const code of root.querySelectorAll("code.language-json")) code.innerHTML = highlightJson(code.textContent)
}

highlightAll()
