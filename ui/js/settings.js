// Settings: the app's, not the server's (no admin page here, ever -- an admin sees what everyone
// sees). Grouped, with the groups listed beside them: the account (the server and the app's
// sign-in), the agent and the folders it may work in, the language and theme, notifications, and
// this release.

import { $, h, clear, icon, ICONS } from "./dom.js"
import { invoke, listen, get, openLink } from "./bridge.js"
import { agentBlock, onAgentChange, link } from "./agent.js"
import { accountList, caRow, openAddAccount, switchAccount } from "./accounts.js"
import { localTheme, chooseTheme, accountTheme, accountThemes, chosenLanguage, chooseLanguage, accountLanguage } from "./look.js"
import { why } from "./bridge.js"
import { mayLeave } from "./viewer.js"
import { workspaceMayLeave } from "./workspace.js"

let folderError = ""
let current = () => null
const caProblems = new Map() // an account's id -> why the CA file just chosen for it cannot be used

const SECTIONS = [
  ["account", ICONS.user, () => t("Account")],
  ["agent", ICONS.terminal, () => t("Agent")],
  ["folders", ICONS.folder, () => t("Project folders")],
  ["mcp", ICONS.tools, () => t("MCP servers")],
  ["look", ICONS.contrast, () => t("Appearance")],
  ["notify", ICONS.bell, () => t("Notifications")],
  ["about", ICONS.info, () => t("About")],
]

/** Bring one group into view (the title bar's agent panel opens Settings at Agent). */
export function scrollToSection(id) {
  const el = $(`set-${id}`)
  if (!el) return
  // The scroll this causes must not mark another group (the last ones cannot reach the top).
  chosen = id
  clearTimeout(chosenTimer)
  chosenTimer = setTimeout(() => (chosen = ""), 400)
  el.scrollIntoView({ block: "start" })
  markNav(id)
  el.querySelector("button, select, input")?.focus({ preventScroll: true })
}

let chosen = "" // the group just asked for from the list: it stays marked while its own scroll settles
let chosenTimer = 0

function markNav(id) {
  for (const b of $("settings-nav").querySelectorAll("button")) b.setAttribute("aria-current", String(b.dataset.id === id))
}

function section(id, title, ...body) {
  return h("section", { class: "set", id: `set-${id}`, "aria-labelledby": `set-${id}-h` }, h("h2", { class: "set__title", id: `set-${id}-h`, text: title }), h("div", { class: "set__card" }, body))
}

/** One line of a group: its words on the left (a label and a hint), its control on the right. */
function line(label, hint, control) {
  return h("div", { class: "set__line" }, h("div", { class: "set__words" }, h("p", { class: "set__label", text: label }), h("p", { class: "set__hint", text: hint || "" })), h("div", { class: "set__control" }, control))
}

export function renderSettings(s) {
  if (!s) return
  const nav = clear($("settings-nav"))
  for (const [id, ico, title] of SECTIONS) {
    if (id === "folders" && !(s.linked && s.remote)) continue
    if (id === "mcp" && !mcpShown(s)) continue
    nav.append(h("button", { type: "button", class: "navrow", dataset: { id }, onclick: () => scrollToSection(id) }, h("span", { class: "navrow__icon" }, icon(ico)), h("span", { text: title() })))
  }
  const box = clear($("settings-body"))
  const list = accountList(s)
  const accountRows = list.map((a) => {
    const label = a.instance_name || a.server
    const sub = [a.name, a.email, a.server].filter(Boolean).join(" · ")
    const badges = [
      a.default ? h("span", { class: "acc__badge acc__badge--def", text: t("Default") }) : null,
      a.active ? h("span", { class: "acc__badge", text: t("In use") }) : null,
    ]
    const controls = h(
      "div",
      { class: "acc__actions" },
      !a.active
        ? h("button", {
            type: "button",
            class: "btn btn--sm btn--primary",
            text: t("Switch to this account"),
            onclick: () => switchAccount(a.id).catch(() => {}),
          })
        : null,
      !a.default
        ? h("button", {
            type: "button",
            class: "btn btn--sm",
            text: t("Set as default"),
            onclick: () => invoke("set_default_account", { id: a.id }).catch(() => {}),
          })
        : null,
      a.active
        ? h("button", {
            type: "button",
            class: "btn btn--sm",
            id: "sign-out",
            text: t("Sign out"),
            onclick: async () => (await mayLeave()) && (await workspaceMayLeave()) && invoke("sign_out"),
          })
        : h("button", {
            type: "button",
            class: "btn btn--sm",
            text: t("Sign out"),
            onclick: () => invoke("remove_account", { id: a.id }).catch(() => {}),
          }),
    )
    // The server's CA file, for one with a certificate authority of its own: chosen here, read
    // by Rust before it is kept, and kept with every account of that server.
    const ca = h(
      "div",
      { class: "ca" },
      h("p", { class: "set__hint", text: t("CA file") }),
      caRow(
        a.ca || "",
        async (path, problem) => {
          caProblems.delete(a.id)
          if (path === null) caProblems.set(a.id, problem || "")
          else await invoke("set_account_ca", { id: a.id, ca: path }).catch((err) => caProblems.set(a.id, why(err)))
          renderSettings(current())
        },
        caProblems.get(a.id) || "",
      ),
    )
    return h(
      "div",
      { class: "acc__row", dataset: { account: a.id, active: String(!!a.active), default: String(!!a.default) } },
      h(
        "div",
        { class: "set__words" },
        h("p", { class: "set__label acc__meta" }, h("bdi", { text: label }), badges),
        h("p", { class: "set__hint", text: sub }),
        ca,
      ),
      controls,
    )
  })
  box.append(
    section(
      "account",
      t("Accounts"),
      h("p", {
        class: "set__intro",
        text: t("Switch between your accounts and LLeMbas servers. The default account opens when the app starts."),
      }),
      h("div", { class: "acc__list" }, accountRows),
      h(
        "div",
        { class: "set__buttons" },
        h("button", {
          type: "button",
          class: "btn btn--sm btn--primary",
          id: "add-account-btn",
          text: t("Add an account or a server…"),
          onclick: () => openAddAccount(),
        }),
      ),
    ),
  )

  // The agent: what it says, and the one thing to do about it; then start or stop, link again.
  // The CLI holds one login. Where it is not this account's -- another server's, or another
  // person's on this one -- the agent is left as it is and this says whose it is; linking this
  // account instead is the button below, asked for by itself.
  const other = s.agent_other || (!s.linked && s.agent_linked_server && s.agent_linked_server !== s.server ? { server: s.agent_linked_server, email: "", same_server: false } : null)
  box.append(
    section(
      "agent",
      t("Agent"),
      h("p", { class: "set__intro", text: t("The agent lets agent chats on your server work in this computer's projects. It is the LLeMbas CLI, built in, running in the background while the app runs.") }),
      other
        ? h("p", {
            class: "set__hint",
            id: "agent-other",
            text: other.same_server
              ? t("This computer's agent is currently linked as %(who)s. Linking here replaces that link.", { who: other.email || "…" })
              : t("This computer's agent is currently linked to %(server)s. Linking here replaces that link.", { server: other.server }),
          })
        : null,
      agentBlock(s),
      h(
        "div",
        { class: "set__buttons" },
        h("button", { type: "button", class: "btn btn--sm", text: s.agent_wanted ? t("Stop the agent") : t("Start the agent"), disabled: !s.linked && !s.agent_wanted, onclick: () => invoke("set_agent", { on: !s.agent_wanted }) }),
        s.linked && s.agent.state !== "refused" ? h("button", { type: "button", class: "btn btn--sm", text: t("Link again"), title: t("Link it again to give the agent a new token."), onclick: () => link() }) : null,
        // Linked as another person on this server: the agent's own block offers nothing to
        // press (agent.js), so the one explicit step is here.
        other?.same_server ? h("button", { type: "button", class: "btn btn--sm", id: "link-instead", text: t("Link this computer"), onclick: () => link() }) : null,
      ),
    ),
  )

  // The folders.
  const r = s.remote
  if (s.linked && r) {
    const list = h("ul", { class: "folders" })
    if (!r.enabled || !r.roots.length) list.append(h("li", { class: "empty", text: t("No folder yet: the agent can open nothing. Add the folder of a project.") }))
    for (const dir of r.enabled ? r.roots : []) {
      list.append(
        h(
          "li",
          null,
          h("span", { class: "folders__icon" }, icon(ICONS.folder)),
          h("span", { class: "path", title: dir }, h("bdi", { text: dir })),
          h("button", { type: "button", class: "btn btn--sm", text: t("Remove"), "aria-label": t("Remove %(dir)s", { dir }), onclick: () => invoke("remote_remove", { dir }) }),
        ),
      )
    }
    const mode = h(
      "select",
      { id: "max-mode", "aria-label": t("The most an agent chat may do here"), onchange: (e) => invoke("remote_mode", { mode: e.target.value }) },
      [
        ["manual", t("Manual — asks first")],
        ["edit", t("Edit — asks before commands")],
        ["auto", t("Auto — asks nothing")],
        ["plan", t("Plan — changes nothing")],
      ].map(([v, label]) => h("option", { value: v, text: label, selected: r.max_mode === v })),
    )
    const terminal = h("input", { type: "checkbox", role: "switch", id: "set-terminal", checked: r.terminal, "aria-label": t("Let the server open a terminal here"), onchange: (e) => invoke("remote_terminal", { on: e.target.checked }) })
    box.append(
      section(
        "folders",
        t("Project folders"),
        h("p", { class: "set__intro", text: t("Agent chats can work in these folders and anything inside them — nowhere else on this computer.") }),
        list,
        folderError ? h("p", { class: "status is-error", text: folderError }) : null,
        h("div", { class: "set__buttons" }, h("button", { type: "button", class: "btn btn--sm btn--primary", text: t("Add folder…"), onclick: () => invoke("remote_add") })),
        line(t("The most an agent chat may do here"), t("A chat asking for more is lowered to this."), mode),
        line(t("Let the server open a terminal here"), t("A shell as you, in one of these folders."), h("label", { class: "toggle" }, terminal)),
      ),
    )
  }

  const servers = mcpSection(s)
  if (servers) box.append(servers)

  box.append(lookSection())

  box.append(
    section(
      "notify",
      t("Notifications"),
      line(
        t("Tell me when a reply or an agent's work is finished while I am elsewhere"),
        t("Scheduled tasks tell you of a result, too, while the app runs."),
        h("label", { class: "toggle" }, h("input", { type: "checkbox", role: "switch", checked: s.notify, "aria-label": t("Notifications"), onchange: (e) => invoke("set_notify", { on: e.target.checked }) })),
      ),
    ),
  )

  const advised = recommendation(s)
  box.append(
    section(
      "about",
      t("About"),
      line(
        `LLeMbas Desktop ${s.version}`,
        s.update ? t("LLeMbas %(version)s is available (this is %(current)s)", { version: s.update, current: s.version }) : "",
        h("button", { type: "button", class: "btn btn--sm", text: s.update ? t("Install LLeMbas %(version)s…", { version: s.update }) : t("Check for updates…"), onclick: () => invoke("update_app") }),
      ),
      advised
        ? line(
            t("Your server recommends LLeMbas Desktop %(version)s", { version: advised.version }),
            t("The release that goes with the server's version. This is %(current)s.", { current: s.version }),
            h("button", { type: "button", class: "btn btn--sm", text: t("Open the release page"), onclick: () => openLink(advised.page) }),
          )
        : null,
    ),
  )
  const scopeKey = accountScope(s)
  if (s.account && appsFor !== scopeKey) askApps(scopeKey)
  if (s.account && mcpFor !== scopeKey) askMcp(scopeKey)
}

const accountScope = (s) => (s?.account ? `${s.server || ""}|${s.account.email || s.account.name || ""}` : "")

// --- The MCP servers and their sign-ins (GET /mcp) --------------------------------------------------
//
//   GET /mcp  { servers: [{ id, slug, name, tools, auth: { kind, state, shared, account,
//                                                           expires_at, renews, signin_url } }] }
//
// The servers an administrator added whose tools the person's chats may be offered. One that
// has to be signed in to (`signed_out`), or whose sign-in the provider stopped honouring
// (`needs_signin`), offers none of its tools until somebody signs in -- which happens in a
// browser, against the instance, on the page the server names. The app never sees a token: it
// opens that page in the system's browser and asks again when the window is come back to.

let mcp = null // the servers; null: not known (an older server, no permission, not asked yet)
let mcpFor = null // the server it was asked of
let mcpAwaited = false // a sign-in page was opened: ask again when the window has the focus

async function askMcp(server) {
  mcpFor = server
  try {
    const r = await get("/mcp")
    // (An answer for the account before, come late: not this one's servers.)
    if (mcpFor !== server) return
    mcp = Array.isArray(r?.servers) ? r.servers : null
  } catch {
    if (mcpFor !== server) return
    mcp = null
  }
  if (!$("settings").hidden) renderSettings(current())
}

const mcpShown = (s) => !!s.account && mcpFor === accountScope(s) && !!mcp?.length

/** A sign-in page, only where it is a page of the instance the app is signed in to. */
function signinPage(s, url) {
  try {
    const page = new URL(String(url || ""))
    return page.origin === new URL(s.server).origin && /^https?:$/.test(page.protocol) ? page.href : ""
  } catch {
    return ""
  }
}

function mcpSection(s) {
  if (!mcpShown(s)) return null
  const rows = mcp.map((m) => {
    const auth = m.auth && typeof m.auth === "object" ? m.auth : {}
    const waits = auth.state === "needs_signin" || auth.state === "signed_out"
    const page = waits ? signinPage(s, auth.signin_url) : ""
    const tools = t("%(n)s tools", { n: Number(m.tools) || 0 })
    const state =
      auth.state === "needs_signin"
        ? t("Needs sign-in: its tools are not offered until somebody signs in again.")
        : auth.state === "signed_out"
          ? t("Not signed in: its tools are not offered until somebody signs in.")
          : auth.state === "signed_in"
            ? auth.account
              ? t("Signed in as %(who)s.", { who: String(auth.account) })
              : t("Signed in")
            : ""
    const control = page
      ? h("button", {
          type: "button",
          class: "btn btn--sm btn--primary",
          text: t("Sign in"),
          "aria-label": `${t("Sign in")}: ${m.name || m.slug || ""}`,
          onclick: () => {
            mcpAwaited = true
            openLink(page)
          },
        })
      : waits
        ? h("span", { class: "set__value", text: t("An administrator signs in to this one.") })
        : h("span", { class: "set__value", text: auth.state === "signed_in" ? t("Signed in") : t("Ready") })
    const row = line(String(m.name || m.slug || ""), [tools, state].filter(Boolean).join(" · "), control)
    row.dataset.mcp = String(m.id || "")
    row.dataset.state = String(auth.state || "")
    return row
  })
  return section(
    "mcp",
    t("MCP servers"),
    h("p", { class: "set__intro", text: t("Tools from other services that your chats on the server may use. Signing in to one happens in your browser, on your server.") }),
    rows,
    h("div", { class: "set__buttons" }, h("button", { type: "button", class: "btn btn--sm", id: "mcp-refresh", text: t("Read again"), onclick: () => askMcp(accountScope(s)) })),
  )
}

// --- The release the server recommends (GET /apps) --------------------------------------------------
//
//   GET /apps  { server: { version, channel }, apps: { desktop: { version, tag, channel, page } | null } }
//
// Shown when it is newer than this app. A stable install is never offered a beta; a beta install
// may be. Only the project's own release pages are opened.

let apps = null // the server's recommendation; null: none (an older server, or nothing newer)
let appsFor = null // the server it was asked of
const RELEASES = "https://github.com/LLeMbas/LLeMbas-Desktop/releases/tag/"
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/

/** A sortable key for `X.Y.Z` / `X.Y.Z-beta.N` (a release above its betas); null for anything else. */
export function versionKey(text) {
  const m = VERSION.exec(String(text || "").trim())
  return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]] : null
}

function newer(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

async function askApps(server) {
  appsFor = server
  apps = null
  try {
    const r = (await get("/apps"))?.apps?.desktop || null
    if (appsFor === server) apps = r
  } catch {
    apps = null
  }
  if (!$("settings").hidden) renderSettings(current())
}

/** The recommended release, where it is newer than this one and on a channel this install takes. */
function recommendation(s) {
  if (!apps) return null
  const mine = versionKey(s.version)
  const theirs = versionKey(apps.version)
  if (!mine || !theirs) return null
  if (theirs[3] !== Infinity && mine[3] === Infinity) return null
  if (!newer(theirs, mine)) return null
  const page = String(apps.page || "")
  if (!page.startsWith(RELEASES) || !/^[A-Za-z0-9._-]+$/.test(page.slice(RELEASES.length))) return null
  return { version: apps.version, page }
}

let lookError = ""

/**
 * The language and the theme. The language: the account's (the default), this computer's, or one
 * the app has, kept here. The theme: the account's, saved to it; kept here where the server
 * cannot be told.
 */
function lookSection() {
  const named = (code) => LEMBAS_LANGS[code] || code
  const account = accountLanguage()
  const languages = [
    ["", t("The account's (%(language)s)", { language: named(account || LEMBAS_SYSTEM_LANG) })],
    ["system", t("This computer's (%(language)s)", { language: named(LEMBAS_SYSTEM_LANG) })],
    ...Object.keys(LEMBAS_LANGS).map((code) => [code, named(code)]),
  ]
  const language = h(
    "select",
    { id: "set-language", "aria-label": t("Language"), onchange: (e) => chooseLanguage(e.target.value) },
    languages.map(([v, label]) => h("option", { value: v, text: label, selected: chosenLanguage() === v, lang: v && v !== "system" ? v : undefined })),
  )
  const scheme = (s) => (s === "light" ? t("light") : t("dark"))
  const offered = accountThemes()
  const themes = offered
    ? offered.map((th) => [th.id, `${th.label || th.id} — ${scheme(th.scheme)}`])
    : [
        ["", t("The account's (%(theme)s)", { theme: accountTheme() === "shire" ? `Shire — ${t("light")}` : `Moria — ${t("dark")}` })],
        ["moria", `Moria — ${t("dark")}`],
        ["shire", `Shire — ${t("light")}`],
      ]
  const chosen = offered ? accountTheme() : localTheme()
  const theme = h(
    "select",
    {
      id: "set-theme",
      "aria-label": t("Theme"),
      onchange: async (e) => {
        const el = e.target
        el.disabled = true
        try {
          await chooseTheme(el.value)
          lookError = ""
        } catch (err) {
          lookError = why(err)
        }
        renderSettings(current())
      },
    },
    themes.map(([v, text]) => h("option", { value: v, text, selected: chosen === v })),
  )
  return section(
    "look",
    t("Appearance"),
    line(t("Language"), `${t("The interface only. Models answer in the language you write to them in, whatever this says.")} ${t("Kept in this app on this computer. The window opens again in the language chosen.")}`, language),
    line(t("Theme"), offered ? t("Saved to your account: the web interface and the phone follow it too.") : t("Kept in this app on this computer; the account's theme stays as it is."), theme),
    lookError ? h("p", { class: "status is-error", role: "alert", text: lookError }) : null,
  )
}

export function initSettings(getStatus) {
  current = getStatus
  listen("remote-error", (e) => {
    folderError = String(e.payload)
    if (!$("settings").hidden) renderSettings(current())
  })
  listen("status", () => {
    folderError = ""
  })
  onAgentChange(() => {
    if (!$("settings").hidden) renderSettings(current())
  })
  // Back from the browser a sign-in was opened in: how the servers stand is asked again.
  window.addEventListener("focus", () => {
    const s = current()
    if (!mcpAwaited || !s?.account) return
    mcpAwaited = false
    askMcp(accountScope(s))
  })
  $("settings-body").addEventListener("scroll", () => {
    // The group at the top is the one marked beside them.
    if (chosen) return
    const body = $("settings-body")
    const top = body.getBoundingClientRect().top
    const all = [...body.querySelectorAll(".set")]
    let at = ""
    for (const sec of all) if (sec.getBoundingClientRect().top - top < 64) at = sec.id.replace(/^set-/, "")
    // At the very end the last group is the one in view, though it never reaches the top.
    if (all.length && body.scrollTop + body.clientHeight >= body.scrollHeight - 2) at = all[all.length - 1].id.replace(/^set-/, "")
    if (at) markNav(at)
  })
}
