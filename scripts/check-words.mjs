#!/usr/bin/env node
// Every sentence the page says is in ui/i18n.js, in every language: a `t("…")` in ui/js/*.js and
// a `data-i18n` element or attribute in ui/index.html whose English has no entry shows in English
// whatever language was chosen. scripts/gen-i18n.py writes the catalogue but needs a checkout of
// the server, which CI has not; this reads only what is committed, so a sentence added to the
// page without a row in the generator fails here.
//
// Only a sentence written out where it is said can be seen: `t(variable)` is not looked into
// (the specification's sentences, which the generator reads from ui/js/spec.js itself).

import { readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8")

const generated = read("ui", "i18n.js")
const from = generated.indexOf("const LEMBAS_I18N = ")
const to = generated.indexOf("\n\n// Each language's name")
if (from < 0 || to < 0) {
  console.error("check-words: ui/i18n.js is not as scripts/gen-i18n.py writes it")
  process.exit(1)
}
const catalogue = JSON.parse(generated.slice(from + "const LEMBAS_I18N = ".length, to))
const key = (text) => text.replace(/\s+/g, " ").trim()

// file:line -> the sentence, for each one written out in the page.
const said = []
const CALL = /\bt\(\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.)*`)/g
for (const name of readdirSync(join(ROOT, "ui", "js")).filter((n) => n.endsWith(".js")).sort()) {
  const source = read("ui", "js", name)
  for (const m of source.matchAll(CALL)) {
    const raw = m[1]
    let text
    try {
      // A string as JavaScript reads it: the same escapes as JSON once the quotes are JSON's.
      text = raw[0] === '"' ? JSON.parse(raw) : JSON.parse(`"${raw.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`)
    } catch {
      console.error(`check-words: ui/js/${name}: cannot read the sentence ${raw}`)
      process.exit(1)
    }
    const line = source.slice(0, m.index).split("\n").length
    said.push([`ui/js/${name}:${line}`, key(text)])
  }
}
const unescape = (text) => text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
const html = read("ui", "index.html")
for (const m of html.matchAll(/<[a-zA-Z][^>]*\bdata-i18n[^>]*>/g)) {
  const tag = m[0]
  const line = html.slice(0, m.index).split("\n").length
  if (/\bdata-i18n(?![-\w])/.test(tag)) {
    const end = html.indexOf("<", m.index + tag.length)
    const text = key(unescape(html.slice(m.index + tag.length, end)))
    if (text) said.push([`ui/index.html:${line}`, text])
  }
  for (const attr of ["title", "aria-label", "placeholder"]) {
    if (!new RegExp(`\\bdata-i18n-${attr}\\b`).test(tag)) continue
    const value = new RegExp(`\\s${attr}="([^"]*)"`).exec(tag)
    if (value) said.push([`ui/index.html:${line}`, key(unescape(value[1]))])
  }
}

let bad = 0
for (const [lang, table] of Object.entries(catalogue)) {
  const missing = new Map()
  for (const [where, text] of said) {
    if (!Object.prototype.hasOwnProperty.call(table, text) && !missing.has(text)) missing.set(text, where)
  }
  for (const [text, where] of missing) {
    console.error(`check-words: ${lang}: ${where}: no translation of ${JSON.stringify(text)}: add it to scripts/gen-i18n.py and run it`)
    bad = 1
  }
}
if (!said.length || !Object.keys(catalogue).length) {
  console.error("check-words: found no sentence or no language: the check itself is broken")
  bad = 1
}
if (!bad) console.log(`check-words: ${new Set(said.map(([, text]) => text)).size} sentences written out in the page, each in ${Object.keys(catalogue).length} languages`)
process.exit(bad)
