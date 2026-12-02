// The app's page: which view (the setup card, or the app), and the app itself -- the sidebar (New
// chat, search, Scheduled, Files, the chats, Settings), and in the main area one of: a chat (a new
// one is the same page, empty), the files, the scheduled tasks, or the settings; the activity
// panel and the viewer beside it. Everything it knows comes from Rust: `status` (the app, the
// agent, the server) and `api` (the server's /api/v2, as the signed-in account).

import { $, h, icon, ICONS } from "./dom.js"
import { invoke, listen, get, why } from "./bridge.js"
import { renderBar, initBar } from "./titlebar.js"
import { renderSetup, initSetup } from "./setup.js"
import { renderSettings, initSettings, scrollToSection } from "./settings.js"
import { initViewer, onViewer, closeViewer, closeViewerKeeping, keptEdit, dropKeptEdit, restoreEdit } from "./viewer.js"
import { initExplorer, showLocal, showFilesTab, openServerFile, revealServerFile } from "./explorer.js"
import { initList, refreshList, markCurrent, replySaid, noteChat, dropChat, resetList } from "./list.js"
import { chatFor, knownFolders } from "./chat.js"
import { initChat, openChat, readAgain, replyStarted, replyFollowed, eventsOpened, newChat, closeChat, openChatId, mediaFor, mediaJobEnded, alertIn, chatMenu, statusChanged, draftKind, onThisComputer, modelsChanged, intoComposer, terminalWaiting } from "./chat.js"
import { initPython } from "./python.js"
import { pythonChanged } from "./chat.js"
import { initTerminal, showTerminal, terminalOpen, terminalAvailable, toggleTerminal } from "./terminal.js"
import { applyTheme, noteMe } from "./look.js"
import { initAttach, allowAttach } from "./attach.js"
import { initPalette, openPalette } from "./palette.js"
import { initActivity, showPanel, togglePanel, panelOpen } from "./activity.js"
import { initAgent, link } from "./agent.js"
import { initAccounts, openAddAccount, openAccountSwitcher } from "./accounts.js"
import { initScheduled, showScheduled, scheduledCommands } from "./scheduled.js"
import { initReports, showReports, reportsCommands, reportOf, startReports, stopReports } from "./reports.js"
import { initArchived, showArchived } from "./archived.js"
import { showMemory } from "./memory.js"
import { initVoice, voiceFor } from "./voice.js"
import { canDraw, openDraw } from "./draw.js"
import { closePopover } from "./popup.js"
import { noteSubagentsCap, forChat } from "./models.js"
import { initMedia } from "./media.js"
import { initWorkspace, showWorkspace, workspaceChanged, workspaceTools, editorContext } from "./workspace.js"

let status = null
let view = "" // "setup" | "app"
let page = "chat" // "chat" | "workspace" | "files" | "scheduled" | "archived" | "memory" | "settings"
let me = null
let models = []
let devices = [] // this account's linked devices
let started = false
let currentChat = null

const SIDE_KEY = "lembas.side"

function devicesKey() {
  return who ? `lembas.thisDevices:${who}` : "lembas.thisDevices"
}

function readRemembered() {
  try {
    const scoped = localStorage.getItem(devicesKey())
    if (scoped) return JSON.parse(scoped)
    return JSON.parse(localStorage.getItem("lembas.thisDevices") || "[]")
  } catch {
    return []
  }
}

/**
 * The device ids that are this computer: a linked device whose host is this computer's name (the
 * CLI sends it at login). Remembered, so agent chats here are still known as here while the
 * agent is off and the device is not linked right now.
 */
function thisDevices() {
  const remembered = readRemembered()
  let changed = false
  for (const d of devices) {
    if (status?.host && d.host === status.host && !remembered.includes(d.id)) {
      remembered.push(d.id)
      changed = true
    }
  }
  if (changed) {
    remembered.splice(0, Math.max(0, remembered.length - 8))
    try {
      localStorage.setItem(devicesKey(), JSON.stringify(remembered))
    } catch {}
  }
  return remembered.slice()
}

// --- Views ------------------------------------------------------------------------------------

let who = "" // the server and the account the app last showed: `server|email`
let activeWho = "" // the account currently booted in startApp()
let keptFor = "" // whose the edit kept by the viewer is

function route() {
  const ready = status.checked && status.discovery && !status.refused && status.account
  const want = ready ? "app" : "setup"
  const nextWho = ready ? `${status.server || ""}|${status.account.email || status.account.name || ""}` : ""
  if (ready) who = nextWho
  if (want !== view) {
    view = want
    $("setup").hidden = want !== "setup"
    $("shell").hidden = want !== "app"
    // The sidebar's button keeps its place in the title bar, unseen while there is no sidebar.
    $("side-toggle").style.visibility = want === "app" ? "" : "hidden"
    if (want === "app") {
      activeWho = nextWho
      startApp()
    } else {
      activeWho = ""
      stopApp()
    }
  } else if (want === "app" && nextWho && nextWho !== activeWho) {
    // Switched directly from one signed-in account/instance to another.
    stopApp()
    activeWho = nextWho
    me = null
    models = []
    devices = []
    currentChat = null
    startApp()
  }
  if (view === "setup") renderSetup(status)
  if (view === "app") {
    if (page === "settings") renderSettings(status)
    localPane()
    statusChanged()
    accountButton()
    workspaceChanged()
  }
}

// Which sign-in the app was last started for. What is read for one is the server's answer to
// that account's token: an answer that comes after the window went on to another account (or to
// the sign-in page) is not the account's in the window, and is dropped.
let signIn = 0

async function startApp() {
  started = true
  const mine = ++signIn
  try {
    const read = await get("/me")
    if (mine !== signIn) return
    me = read
    noteMe(me)
    voiceFor(me)
    // An edit the last sign-out took the screen from under: back for the same person on the
    // same server, and nobody else's to see.
    if (keptEdit()) {
      if (keptFor && keptFor === who) restoreEdit()
      else dropKeptEdit()
      keptFor = ""
    }
  } catch (err) {
    if (mine !== signIn) return
    $("thread-note").textContent = why(err)
    $("thread-note").hidden = false
  }
  await Promise.all([loadModels(), loadDevices()])
  if (mine !== signIn) return
  $("new-chat-btn").disabled = me?.permissions && me.permissions["chat.create"] === false
  allowAttach(me?.permissions?.["files.upload"] !== false)
  accountButton()
  refreshList()
  startReports()
  if (!openChatId()) startNew()
  invoke("remote_refresh")
}

function stopApp() {
  started = false
  signIn += 1
  closeChat()
  // Nothing of the account's list is kept, and nothing is looked for in it.
  resetList()
  // The screen goes because the sign-in did -- by the server's word, not the person's (Sign out
  // asks first, and what it is told may go is gone). An edit that was not saved is kept for the
  // person it belongs to, and put back when they have signed in again.
  closeViewerKeeping()
  keptFor = keptEdit() ? who : ""
  stopReports()
  // (The workspace's tabs are one person's: it is entered anew, and shows them only to that person.)
  if (page === "reports" || page === "workspace") showPage("chat")
}

let modelsAt = 0 // when /models was last read

/** The account's models, with what a new chat on each is offered. `keep`: a failed read keeps the last list. */
async function loadModels({ keep = false } = {}) {
  const mine = signIn
  try {
    const r = await get("/models")
    if (mine !== signIn) return
    models = forChat(r.models)
    noteSubagentsCap(r.subagents_cap)
    modelsAt = Date.now()
  } catch {
    if (mine === signIn && !keep) models = []
  }
}

// How often the linked computers are read again while a chat waits for one to open terminals.
const DEVICES_EVERY = 5000

async function loadDevices() {
  const mine = signIn
  try {
    const read = (await get("/devices")).devices || []
    if (mine === signIn) devices = read
  } catch {
    if (mine === signIn) devices = []
  }
}

/** The sidebar's foot: Settings, with the account it is signed in as. */
function accountButton() {
  const who = status?.account?.name || me?.name || status?.account?.email || ""
  const initial = (who.trim()[0] || "?").toUpperCase()
  $("settings-btn").replaceChildren(
    h("span", { class: "navrow__avatar", "aria-hidden": "true", text: initial }),
    h("span", { class: "navrow__two" }, h("span", { class: "navrow__label", text: t("Settings") }), who ? h("span", { class: "navrow__sub", text: who }) : null),
    h("span", { class: "navrow__icon" }, icon(ICONS.gear)),
  )
}

// --- The pages ----------------------------------------------------------------------------------

/** Show one page in the main area: the chat, the files, the scheduled tasks, the archived chats, or the settings. */
function showPage(name) {
  page = name
  closePopover()
  $("shell").dataset.view = name
  // (The workspace has the chat beside its files: the same chat, in the panel's column.)
  $("main").hidden = name !== "chat" && name !== "workspace"
  $("page-workspace").hidden = name !== "workspace"
  $("page-files").hidden = name !== "files"
  $("page-scheduled").hidden = name !== "scheduled"
  $("page-reports").hidden = name !== "reports"
  if (name !== "reports") invoke("set_open_report", { report: null })
  $("page-archived").hidden = name !== "archived"
  $("page-memory").hidden = name !== "memory"
  $("settings").hidden = name !== "settings"
  for (const b of document.querySelectorAll(".navrow[data-view]")) b.setAttribute("aria-current", String(b.dataset.view === name))
  if (name !== "chat") showPanel(false)
  if (name !== "chat" && name !== "workspace") showTerminal(false)
  if (narrow()) sideOpen(false)
}

/** The workspace: a folder's files, tabs, chat and terminal in one view. */
function showWork() {
  showPage("workspace")
  showWorkspace()
}

/** This computer's tree: the open agent chat's folder when it runs here, else the one chosen. */
function localPane(chat) {
  const roots = status?.remote?.enabled ? status.remote.roots : []
  const c = chat || currentChat
  const here = c?.device && thisDevices().includes(c.device.token_id)
  showLocal({ roots, root: here && roots.includes(c.device.directory) ? c.device.directory : "", fixed: false })
}

/** A new chat in the main view, of the kind chosen last (an agent chat, at first). */
function startNew(kind) {
  showPage("chat")
  currentChat = null
  newChat(kind || draftKind())
  markCurrent()
  localPane()
  // What a new chat is offered (its models, Subagents) is the server's word now, not at sign-in:
  // an administrator may have switched subagents on or added a model while the app stayed open in
  // the tray. Drawn at once from the last list, then again from the fresh one.
  if (started && Date.now() - modelsAt > 5000) loadModels({ keep: true }).then(modelsChanged)
}

/** Open a chat, from the list or the palette. */
function showChat(id) {
  showPage("chat")
  openChat(id).then(markCurrent)
}

/**
 * The conversation that continues a report: the ordinary chat view, with the sidebar still on
 * Reports -- that chat is in no list of chats, and the way back is to where it came from.
 */
function showReportChat(id) {
  showPage("chat")
  $("nav-reports").setAttribute("aria-current", "true")
  openChat(id).then(markCurrent)
}

/** The Reports page: the list, or one report. */
function openReports(id = "") {
  showPage("reports")
  showReports(id)
}

function showSettings(on, section) {
  if (!on) {
    showPage("chat")
    return
  }
  showPage("settings")
  renderSettings(status)
  invoke("remote_refresh")
  if (section) scrollToSection(section)
}

function showArchivedPage() {
  showPage("archived")
  showArchived()
}

function showMemoryPage(focus) {
  showPage("memory")
  showMemory(focus || "")
}

function showFiles(which) {
  showPage("files")
  if (which) showFilesTab(which)
  invoke("remote_refresh")
}

/** The palette's commands: what the menus and buttons do, by name. */
function commands() {
  const out = [
    { label: t("New agent chat"), run: () => startNew("agent") },
    { label: t("New chat"), run: () => startNew("chat") },
    { label: t("Scheduled"), run: () => (showPage("scheduled"), showScheduled()) },
    ...scheduledCommands(),
    ...reportsCommands(),
    { label: t("Workspace"), run: showWork },
    { label: t("Files"), run: () => showFiles() },
    { label: t("Archived"), run: showArchivedPage },
    { label: t("Memory"), run: () => showMemoryPage() },
    { label: t("Settings"), run: () => showSettings(true) },
    { label: t("Switch account or server…"), run: () => openAccountSwitcher($("host"), status, (section) => showSettings(true, section)) },
    { label: t("Add an account or a server…"), run: () => openAddAccount() },
  ]
  if (canDraw(me)) out.push({ label: t("Draw a picture"), run: openDraw })
  if (openChatId()) out.push({ label: panelOpen() ? t("Close the activity panel") : t("Open the activity panel"), run: togglePanel })
  if (terminalAvailable()) out.push({ label: terminalOpen() ? t("Close terminal") : t("Terminal"), run: toggleTerminal })
  if (status?.linked) out.push({ label: status.agent_wanted ? t("Stop the agent") : t("Start the agent"), run: () => invoke("set_agent", { on: !status.agent_wanted }) })
  out.push(
    { label: status?.linked ? t("Link again") : t("Link this computer"), run: link },
    { label: status?.update ? t("Install LLeMbas %(version)s…", { version: status.update }) : t("Check for updates…"), run: () => invoke("update_app") },
  )
  return out
}

function narrow() {
  return window.matchMedia("(max-width: 48rem)").matches
}

/** The sidebar: shown or folded away (remembered); a drawer over the page on a narrow window. */
function sideOpen(on) {
  $("shell").dataset.side = String(on)
  $("side-toggle").setAttribute("aria-expanded", String(on))
  if (!narrow()) {
    try {
      localStorage.setItem(SIDE_KEY, on ? "open" : "closed")
    } catch {}
  }
}

// --- Start --------------------------------------------------------------------------------------

async function boot() {
  initAgent()
  initAccounts(() => status)
  initBar({ status: () => status, openSettings: (section) => showSettings(true, section) })
  initViewer()
  initExplorer()
  initSetup(() => status)
  initSettings(() => status)
  initList({
    thisDevices,
    current: () => openChatId(),
    open: (id) => {
      if (narrow()) sideOpen(false)
      showChat(id)
    },
    menu: (anchor, c) => chatMenu(anchor, c),
    note: (text) => {
      $("thread-note").textContent = text
      $("thread-note").hidden = !text
    },
  })
  initVoice({ where: mediaFor, alert: (text) => alertIn(text), note: (text) => alertIn(text, true) })
  initPython({ me: () => me, changed: () => pythonChanged() })
  // What a model made: "Open in Files" leads to the server's files, at the file where it is.
  initMedia({ openFile: (m) => openServerFile(m.path, m.name || ""), openInFiles: (m) => (showFiles("server"), revealServerFile(m.path || "", m.node_id || "")), woken: (job) => mediaJobEnded(job) })
  initChat({
    status: () => status,
    thisDevices,
    devices: () => devices,
    models: () => models,
    me: () => me,
    // The chat changed; `fresh`: and this is the server's own word of it, for its row at once.
    changed: (chat, fresh) => {
      if (fresh) noteChat(chat)
      refreshList()
    },
    opened: (chat) => {
      currentChat = chat
      localPane(chat)
      markCurrent()
    },
    // Where the composer's commands lead (/new, /temp, /sidebar, /devices, /scheduled).
    nav: {
      startNew: (kind) => startNew(kind),
      sidebar: () => sideOpen($("shell").dataset.side !== "true"),
      settings: (section) => showSettings(true, section),
      scheduled: () => (showPage("scheduled"), showScheduled()),
      reports: (id) => openReports(id),
    },
    // The report a chat continues, where this window opened it from one.
    reportOf: (chat) => reportOf(chat),
    // What is open in the workspace, told to the agent with a message sent from beside it.
    editor: () => editorContext(),
    // Archived or deleted: the list without it, and a new chat where it was open.
    gone: (chat) => {
      if (!openChatId() || openChatId() === chat.id) {
        currentChat = null
        newChat()
        localPane()
      }
      dropChat(chat.id)
      refreshList()
    },
  })
  initAttach({ chat: () => openChatId() || "", allowed: () => me?.permissions?.["files.upload"] !== false })
  initArchived({
    me: () => me,
    open: (id) => showChat(id),
    // Back in the sidebar: the list again.
    changed: () => refreshList(),
  })
  initPalette({
    commands,
    open: (c) => showChat(c.id),
    openFile: (path, name) => openServerFile(path, name),
    openMemory: (id) => showMemoryPage(id),
  })
  initScheduled({ status: () => status, models: () => models, me: () => me, thisDevices, openChat: (id) => showChat(id), openReport: (id) => openReports(id), show: () => showPage("scheduled") })
  initWorkspace({
    status: () => status,
    devices: () => devices,
    thisDevices,
    models: () => models,
    chatFor,
    knownFolders,
    shown: () => view === "app" && page === "workspace",
  })
  onViewer((on) => {
    $("shell").dataset.viewer = String(on)
  })
  // One panel column: the activity panel and the terminal take turns in it (the shell stays open).
  initTerminal({
    onLayout: (on) => {
      $("shell").dataset.terminal = String(on)
      if (on && panelOpen()) showPanel(false)
      workspaceTools()
    },
    composer: intoComposer,
    onAim: () => workspaceTools(),
    deviceName: (id) => devices.find((d) => d.id === id)?.name || "",
  })
  initActivity({
    onLayout: (on) => {
      $("shell").dataset.activity = String(on)
      if (on && terminalOpen()) showTerminal(false)
    },
    here: onThisComputer,
    // The conversation as it now stands: the summary's divider, read again, if it is still open.
    compacted: (id) => readAgain(id),
  })

  $("new-chat-btn").prepend(icon(ICONS.plus))
  $("new-chat-btn").addEventListener("click", () => {
    if (narrow()) sideOpen(false)
    startNew()
  })
  $("nav-scheduled").querySelector(".navrow__icon").replaceChildren(icon(ICONS.clock))
  initReports({
    show: () => showPage("reports"),
    openChat: (id) => showReportChat(id),
    openSchedule: (id) => (showPage("scheduled"), showScheduled(id)),
    // The count beside Reports; no row at all on a server without reports.
    count: (n, missing = false) => {
      $("nav-reports").hidden = missing
      $("reports-count").hidden = !n
      $("reports-count").textContent = n > 99 ? "99+" : String(n || "")
      $("reports-count").setAttribute("aria-label", n ? t("%(n)s unread", { n }) : "")
    },
  })
  $("nav-reports").querySelector(".navrow__icon").replaceChildren(icon(ICONS.bell))
  $("nav-reports").addEventListener("click", () => openReports())
  $("nav-scheduled").addEventListener("click", () => {
    showPage("scheduled")
    showScheduled()
  })
  $("nav-workspace").querySelector(".navrow__icon").replaceChildren(icon(ICONS.edit))
  $("nav-workspace").addEventListener("click", showWork)
  $("nav-files").querySelector(".navrow__icon").replaceChildren(icon(ICONS.folder))
  $("nav-files").addEventListener("click", () => showFiles())
  $("nav-archived").querySelector(".navrow__icon").replaceChildren(icon(ICONS.archive))
  $("nav-archived").addEventListener("click", showArchivedPage)
  $("archived-refresh").replaceChildren(icon(ICONS.refresh))
  $("archived-refresh").addEventListener("click", () => showArchived())
  $("nav-memory").querySelector(".navrow__icon").replaceChildren(icon(ICONS.bulb))
  $("nav-memory").addEventListener("click", () => showMemoryPage())
  $("memory-refresh").replaceChildren(icon(ICONS.refresh))
  $("memory-refresh").addEventListener("click", () => showMemory())
  accountButton()
  $("settings-btn").addEventListener("click", () => showSettings(page !== "settings"))
  $("settings-close").replaceChildren(icon(ICONS.close))
  $("settings-close").addEventListener("click", () => showSettings(false))
  $("side-toggle").addEventListener("click", () => sideOpen($("shell").dataset.side !== "true"))
  $("scrim").addEventListener("click", () => sideOpen(false))
  // A wide window starts with the sidebar as it was left; a narrow one with it closed.
  let saved = "open"
  try {
    saved = localStorage.getItem(SIDE_KEY) || "open"
  } catch {}
  sideOpen(!narrow() && saved !== "closed")
  window.matchMedia("(max-width: 48rem)").addEventListener("change", (e) => {
    if (e.matches) sideOpen(false)
  })
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && narrow() && $("shell").dataset.side === "true") sideOpen(false)
    if (view !== "app" || document.querySelector("dialog[open]")) return
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    // Ctrl+K: the palette. Ctrl+N: a new chat. Ctrl+,: the settings. Ctrl+B: the sidebar.
    if (mod && !e.shiftKey && !e.altKey && key === "k") {
      e.preventDefault()
      openPalette()
    } else if (mod && !e.shiftKey && !e.altKey && key === "n") {
      e.preventDefault()
      startNew()
    } else if (mod && e.key === ",") {
      e.preventDefault()
      showSettings(true)
    } else if (mod && !e.shiftKey && !e.altKey && key === "b") {
      e.preventDefault()
      sideOpen($("shell").dataset.side !== "true")
    }
  })

  invoke("set_words", { words: { reply: t("The reply is ready."), agent: t("The agent has finished."), scheduled: t("A scheduled task has a result."), reports_new: t("%(n)s new reports"), scheduled_failed: t("A scheduled task failed."), scheduled_pause: t("A scheduled task failed 3 times in a row. Pause it?") } })
  listen("status", (e) => {
    const before = status
    status = e.payload
    renderBar(status)
    route()
    // The agent came up or went: which devices are linked changes with it.
    if (started && before && before.agent.state !== status.agent.state) loadDevices().then(() => (refreshList(), statusChanged(), workspaceChanged()))
  })
  // A reply started in one of the person's chats (the server's `reply` frame, handed on by
  // Rust): the open chat's is the chat's to follow; any chat's shows in the list -- the running
  // mark, the order -- and nothing is opened or brought to the front for it.
  listen("reply", (e) => {
    if (view !== "app") return
    const mine = replyStarted(e.payload)
    // (The end of a reply the open chat follows is said by that reply's own stream, and the
    // list is read then: the frame costs no reading of its own.)
    replySaid(e.payload, !mine, !(mine && e.payload?.live === false && replyFollowed(e.payload.message_id)))
  })
  listen("events-open", () => {
    if (view === "app") eventsOpened()
  })
  listen("open-settings", () => {
    if (view === "app") showSettings(true)
  })
  // A notification clicked: the chat it told of, or the scheduled task whose run it was.
  listen("open-chat", (e) => {
    if (view === "app" && typeof e.payload === "string") showChat(e.payload)
  })
  listen("open-report", (e) => {
    if (view === "app" && typeof e.payload === "string") openReports(e.payload)
  })
  listen("open-schedule", (e) => {
    const id = e.payload?.schedule
    if (view !== "app" || typeof id !== "string") return
    showPage("scheduled")
    showScheduled(id)
  })
  status = await invoke("get_status")
  applyTheme(status.theme)
  renderBar(status)
  route()
  // An agent chat whose computer does not open a terminal now -- not linked, or switched off
  // there: its devices are read again every few seconds, so the Terminal comes alive the moment
  // the computer links or the switch is turned, without the chat being opened again.
  setInterval(async () => {
    if (view !== "app" || page !== "chat" || document.visibilityState !== "visible" || !terminalWaiting()) return
    const before = JSON.stringify(devices.map((d) => [d.id, d.terminal, d.terminal_reason, d.terminal_hint]))
    await loadDevices()
    if (JSON.stringify(devices.map((d) => [d.id, d.terminal, d.terminal_reason, d.terminal_hint])) !== before) statusChanged()
  }, DEVICES_EVERY)
  // The list keeps up with replies finished elsewhere (the web interface, the phone).
  setInterval(() => {
    if (view === "app" && document.visibilityState === "visible") refreshList()
  }, 30000)
}

boot()
