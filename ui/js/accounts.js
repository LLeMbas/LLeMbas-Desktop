// Multiple accounts and instances: quick switching (from the title bar or command palette) and
// adding another account/instance in a modal dialog without disturbing the active session until
// the browser approval completes.

import { h, clear, icon, ICONS } from "./dom.js"
import { invoke, listen, why } from "./bridge.js"
import { menu } from "./popup.js"
import { mayLeave } from "./viewer.js"

let dialogEl = null
let addCode = null
let addError = ""
let addBusy = false
let addDiscovery = null
let addAddress = ""
let addCa = null // the CA file chosen in this dialog: a path, "" for none; null while untouched
let addCaProblem = ""
let getStatus = () => null

/**
 * A server's CA file as a row: where it is (or that there is none), Choose and Remove, and under
 * them why a chosen file cannot be used. `change(path)` is told the file chosen in the system's
 * dialog -- Rust has read it as a PEM file of certificates by then -- or "" for none;
 * `change(null, problem)` why the chosen one is not a CA file, in Rust's words.
 */
export function caRow(path, change, problem = "") {
  const choose = async () => {
    try {
      const picked = await invoke("choose_ca")
      if (picked) await change(picked)
    } catch (err) {
      await change(null, why(err))
    }
  }
  return h(
    "div",
    { class: "ca" },
    h("p", { class: "set__hint ca__path" }, path ? h("bdi", { text: path }) : t("No CA file: the certificates this computer trusts are used.")),
    h(
      "div",
      { class: "ca__actions" },
      h("button", { type: "button", class: "btn btn--sm", dataset: { ca: "choose" }, text: t("Choose a CA file…"), onclick: choose }),
      path ? h("button", { type: "button", class: "btn btn--sm", dataset: { ca: "remove" }, text: t("Remove"), onclick: () => change("") }) : null,
    ),
    problem ? h("p", { class: "status is-error", text: problem }) : null,
  )
}

/** The CA file under "Advanced", folded away unless one is chosen or one was just refused. */
export function advanced(path, change, problem = "") {
  return h(
    "details",
    { class: "adv", open: !!(path || problem) },
    h("summary", { text: t("Advanced") }),
    h(
      "div",
      { class: "adv__body" },
      h("p", { class: "set__label", text: t("CA file") }),
      h("p", { class: "set__hint", text: t("For a server whose certificate comes from an authority of its own: a PEM file with that authority's certificate. It is trusted for this server only.") }),
      caRow(path, change, problem),
    ),
  )
}

/** What a command that takes a server's address is given: the CA file too, once one was chosen or removed here. */
export function withCa(args, ca) {
  return ca === null ? args : { ...args, ca }
}

function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return url || ""
  }
}

/** Normalised list of saved accounts (falls back to the single active account in minimal mocks). */
export function accountList(s) {
  if (Array.isArray(s?.accounts) && s.accounts.length) return s.accounts
  if (!s?.account || !s?.server) return []
  return [
    {
      id: `${s.account.email || ""}@${s.server}`,
      server: s.server,
      instance_name: s.discovery?.name || "",
      email: s.account.email || "",
      name: s.account.name || "",
      active: true,
      default: true,
      agent_linked: !!s.linked,
    },
  ]
}

/** Switch to another saved account, guarding any unsaved viewer edits first (workspace tabs shelf per account). */
export async function switchAccount(id) {
  if (!(await mayLeave())) return false
  await invoke("switch_account", { id })
  return true
}

/** Open a quick-switcher menu anchored to `anchor` (the title bar host or a command button). */
export function openAccountSwitcher(anchor, s, openSettings) {
  const list = accountList(s)
  const items = list.map((a) => {
    const label = a.instance_name || hostOf(a.server) || a.server
    const parts = [a.email || a.name, hostOf(a.server)]
    if (a.default) parts.push(t("Default"))
    return {
      label,
      hint: parts.filter(Boolean).join(" · "),
      checked: !!a.active,
      run: () => {
        if (!a.active) switchAccount(a.id).catch(() => {})
      },
    }
  })
  if (items.length) items.push(null)
  items.push(
    {
      label: t("Add an account or a server…"),
      lead: icon(ICONS.plus),
      run: () => openAddAccount(),
    },
    {
      label: t("Manage accounts…"),
      lead: icon(ICONS.gear),
      run: () => openSettings("account"),
    },
  )
  menu(anchor, items)
}

function closeAddDialog() {
  if (!dialogEl) return
  if (addBusy) invoke("add_sign_in_cancel").catch(() => {})
  addBusy = false
  addCode = null
  addError = ""
  addDiscovery = null
  addCa = null
  addCaProblem = ""
  const el = dialogEl
  dialogEl = null
  el.close()
  el.remove()
}

function redrawDialog() {
  if (!dialogEl) return
  const s = getStatus()
  const knownServers = [...new Set(accountList(s).map((a) => a.server).filter(Boolean))]
  const body = clear(dialogEl.querySelector(".dialog__body"))
  body.append(
    h("h2", { class: "dialog__title", text: t("Add an account or a server") }),
    h("p", { class: "muted", text: t("Sign in to another LLeMbas server, or to another account on a server you already use.") }),
  )

  if (knownServers.length && !addBusy) {
    body.append(
      h(
        "div",
        { class: "acc__known" },
        knownServers.map((url) =>
          h("button", {
            type: "button",
            class: "btn btn--sm",
            text: hostOf(url),
            title: url,
            onclick: () => {
              addAddress = url
              addDiscovery = null
              addError = ""
              redrawDialog()
            },
          }),
        ),
      ),
    )
  }

  const input = h("input", {
    type: "text",
    class: "dialog__input",
    id: "add-account-address",
    inputmode: "url",
    placeholder: "https://ai.example",
    spellcheck: "false",
    value: addAddress,
    disabled: addBusy,
    "aria-label": t("Address of your LLeMbas server"),
    oninput: (e) => {
      addAddress = e.target.value
      if (!addDiscovery || e.isComposing) return
      // What was found was found at the address before: its line and its Sign in go, and the
      // address as it now stands is looked up with Connect. The box is drawn again, so the
      // typing goes on where it was.
      addDiscovery = null
      const at = e.target.selectionStart
      redrawDialog()
      const again = dialogEl?.querySelector("#add-account-address")
      again?.focus()
      try {
        again?.setSelectionRange(at, at)
      } catch {}
    },
  })
  const probeBtn = h("button", {
    type: "submit",
    class: "btn btn--primary",
    text: t("Connect"),
    disabled: addBusy,
  })
  const form = h("form", { class: "row", novalidate: true }, input, probeBtn)
  form.addEventListener("submit", async (e) => {
    e.preventDefault()
    if (!addAddress.trim() || addBusy) return
    addError = ""
    probeBtn.disabled = true
    try {
      addDiscovery = await invoke("probe_server", withCa({ address: addAddress }, addCa))
      addAddress = addDiscovery.base || addAddress
    } catch (err) {
      addDiscovery = null
      addError = why(err)
    } finally {
      probeBtn.disabled = false
      redrawDialog()
    }
  })
  body.append(form)
  // A server with a certificate authority of its own: its CA file, given with the address.
  if (!addBusy) {
    body.append(
      advanced(
        addCa || "",
        (path, problem) => {
          addCaProblem = problem || ""
          if (path !== null) {
            addCa = path
            addDiscovery = null
          }
          redrawDialog()
        },
        addCaProblem,
      ),
    )
  }

  if (addDiscovery) {
    body.append(
      h("p", {
        class: "hint",
        text: t("%(name)s, LLeMbas %(version)s.", { name: addDiscovery.name, version: addDiscovery.version }),
      }),
    )
  }

  if (addBusy && addCode) {
    body.append(
      h("p", { text: t("Approve this code in the page that opened in your browser:") }),
      h("p", { class: "code", text: addCode.user_code }),
      h(
        "div",
        { class: "row--buttons" },
        h("button", {
          type: "button",
          class: "btn btn--sm",
          text: t("Open the page again"),
          onclick: () => invoke("open_external", { url: addCode.verification_uri_complete }).catch(() => {}),
        }),
      ),
    )
  }

  if (addError) body.append(h("p", { class: "status is-error", text: addError }))

  const actions = h("div", { class: "dialog__actions" })
  actions.append(h("button", { type: "button", class: "btn", text: t("Cancel"), onclick: closeAddDialog }))
  if (addDiscovery && !addCode) {
    actions.append(
      h("button", {
        type: "button",
        class: "btn btn--primary",
        text: addBusy ? t("Waiting for the browser…") : t("Sign in"),
        disabled: addBusy,
        onclick: () => {
          // (Signed in to where the server was found, said before the dialog is drawn again.)
          const address = addDiscovery?.base || addAddress
          addBusy = true
          addError = ""
          redrawDialog()
          invoke("add_sign_in", withCa({ address }, addCa)).catch((err) => {
            addBusy = false
            addError = why(err)
            redrawDialog()
          })
        },
      }),
    )
  }
  body.append(actions)
}

/** Open the modal dialog to add another account or server instance. */
export function openAddAccount(prefill = "") {
  closeAddDialog()
  addAddress = prefill || ""
  addDiscovery = null
  addCode = null
  addError = ""
  addBusy = false
  addCa = null
  addCaProblem = ""
  dialogEl = h("dialog", { class: "dialog", id: "add-account-dialog" }, h("div", { class: "dialog__body" }))
  dialogEl.addEventListener("cancel", (e) => {
    e.preventDefault()
    closeAddDialog()
  })
  dialogEl.addEventListener("click", (e) => {
    if (e.target === dialogEl) closeAddDialog()
  })
  document.body.append(dialogEl)
  redrawDialog()
  dialogEl.showModal()
  dialogEl.querySelector("#add-account-address")?.focus()
}

export function initAccounts(statusFn) {
  getStatus = statusFn
  listen("add-signin", (e) => {
    const p = e.payload
    if (!dialogEl) return
    if (p.state === "code") {
      addCode = p.code
      redrawDialog()
    } else if (p.state === "done") {
      addBusy = false
      closeAddDialog()
    } else if (p.state === "failed") {
      addBusy = false
      addCode = null
      addError = p.message || ""
      redrawDialog()
    }
  })
}
