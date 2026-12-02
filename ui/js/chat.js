// One chat: its transcript, the reply being written (followed as the server streams it), the
// cards that wait for an answer, and the composer with the chat's settings as chips under the
// text (folder, mode, model, effort, agents). And a new chat, which is the same page empty: a
// greeting, the choice of an agent chat on this computer or a chat on the server, and the composer.
//
// The transcript is the server's /api/v2 serialisation (tests/fixtures/api_v2 in the server's
// repository is the contract): a person's message is their text as typed; a reply is its steps --
// thinking, text (markdown, model output), tool calls, messages taken in while it ran.

import { $, h, clear, append, icon, ICONS, bytes } from "./dom.js"
import { api, get, getText, post, patch, del, follow, why, invoke, openLink } from "./bridge.js"
import { markdown } from "./markdown.js"
import { openViewer, showKind } from "./viewer.js"
import { readLocal } from "./explorer.js"
import { menu, ask, showLine, popover, closePopover } from "./popup.js"
import { avatar, forChat, modelKey, modelOf, modelFor, findModel, modelLabel, agentsControl, teamPossible, namedOnly, subagentsCap, noteSubagentsCap, SUBAGENTS_HINT, SUBAGENTS_OWN, levelsOf, levelWord, picture } from "./models.js"
import { readyIds, sending, sent, discard } from "./attach.js"
import { watchActivity, activityChanged, planList, activityButton, treeChanged, showPanel, panelOpen, stateWord } from "./activity.js"
import { agentBlock, agentReady, agentState, onAgentChange } from "./agent.js"
import { folderName, listed, folderTree, newFolder } from "./list.js"
import { unarchive } from "./archived.js"
import { isProgress, progressLine, progressTicks } from "./progress.js"
import { ACTIONS, callDuration, callFacts, callTitle, changeText, count, diffCounts, drawn, endLine } from "./display.js"
import { DISPLAY } from "./spec.js"
import { initSlash, commandIn, commandTable, closeComposerMenu } from "./slash.js"
import { accountThemes, accountTheme, chooseTheme } from "./look.js"
import { pythonFor, pythonState, retryPython } from "./python.js"
import { pageMount, pageWriting } from "./pages.js"
import { aimTerminal, terminalButton, terminalOpen, toggleTerminal } from "./terminal.js"
import { scopePopover } from "./scope.js"
import { pickDirectory } from "./dirpick.js"
import { readAloudButton } from "./voice.js"
import { mediaCard, jobCard, pictureCard, attachmentTile, forgetMedia } from "./media.js"
import { hunksOf, hunkBlock, countOf } from "./diff.js"

const MODES = ["manual", "edit", "auto", "plan"]

let ctx = null // set by initChat: { status(), thisDevices(), devices(), models(), me(), changed(chat), opened(chat), gone(chat) }
let open = null // { chat, live, more, first }

export function openChatId() {
  return open?.chat?.id || null
}

/**
 * Which chat speech is for (voice.js): the open chat by its id, or -- while a new chat is being
 * written -- the model it will start on, as the app keeps it (its ref). The server answers with
 * the speech model of that chat's connection where it has one.
 */
export function mediaFor() {
  if (open?.chat?.id) return { chat: open.chat.id }
  if (draft?.model) return { model: draft.model }
  return {}
}

// --- Reading -----------------------------------------------------------------------------------

export function onThisComputer(chat) {
  return !!chat?.device && ctx.thisDevices().includes(chat.device.token_id)
}

/** A linked device, as `GET /devices` lists it (with `terminal`: whether it opens one). */
function deviceOf(id) {
  return (ctx.devices?.() || []).find((d) => d.id === id) || null
}

/** This computer's device: the one linked right now, else the last one it was. */
function hereDevice() {
  const mine = ctx.thisDevices()
  return mine.find((id) => deviceOf(id)) || mine[0] || ""
}

/**
 * The device a new agent chat goes to: the one chosen on its chip while it is still linked, else
 * this computer's.
 */
function draftDevice() {
  if (draft?.device && deviceOf(draft.device)) return draft.device
  return hereDevice()
}

/** Whether the new agent chat works here (the agent built into this app) or on another device. */
function draftHere() {
  const d = draftDevice()
  return !d || ctx.thisDevices().includes(d)
}

/** The other linked devices of this account: where else a new agent chat can work. */
function otherDevices() {
  const mine = ctx.thisDevices()
  return (ctx.devices?.() || []).filter((d) => !mine.includes(d.id))
}

/**
 * The folders an agent chat on another device has worked in: the sidebar's agent chats there,
 * newest first. Offered beside the computer's own listing (dirpick.js) and a typed path.
 */
export function knownFolders(device) {
  const out = []
  for (const c of listed()) {
    const dir = c.kind === "agent" && c.device?.token_id === device ? c.device.directory : ""
    if (dir && !out.includes(dir)) out.push(dir)
  }
  return out.slice(0, 8)
}

/**
 * Why the Terminal cannot be opened for the agent chat the page shows, or null where it can (or
 * where there is no agent chat with a folder to open one for): `{ words, how, here }` -- what
 * stands in the way, how to switch it on, and whether it is this computer's to switch.
 * The computer is not linked right now (it is not in `GET /devices`), or it is and does not open
 * terminals for this account (`terminal: false`).
 */
function terminalBlock() {
  let id = ""
  if (draft) {
    if (draft.kind !== "agent" || !draft.dir) return null
    id = draftDevice()
  } else {
    const chat = open?.chat
    if (chat?.kind !== "agent" || !chat.device) return null
    id = chat.device.token_id
  }
  const device = deviceOf(id)
  if (device?.terminal) return null
  const here = !id || ctx.thisDevices().includes(id)
  if (!device) {
    return {
      here,
      words: here ? t("This computer's agent is not linked to the server right now.") : t("That computer is not linked to the server right now."),
      how: t("The Terminal can be opened as soon as it is linked again."),
    }
  }
  // The server says which thing stands in the way (`terminal_reason`: permission, instance,
  // unlinked, device) and what to do about it, in a sentence (`terminal_hint`). Where it is this
  // computer's own switch, the way to it is here.
  const hint = typeof device.terminal_hint === "string" ? device.terminal_hint.trim() : ""
  const mine = here && (device.terminal_reason === "device" || !device.terminal_reason)
  if (mine) {
    return {
      here,
      off: true,
      words: t("The terminal is switched off for this computer."),
      how: t("Switch it on in Settings, under %(section)s: %(setting)s.", { section: t("Project folders"), setting: t("Let the server open a terminal here") }),
    }
  }
  return {
    here,
    words: hint || t("That computer does not open terminals for you."),
    how: hint ? "" : t("Switch it on there: in LLeMbas Desktop under Settings, or in the LLeMbas CLI's settings, remote.terminal. If it is on, your account may not be allowed the terminal: ask the administrator."),
  }
}

/** Whether the page waits for a computer to open terminals: its devices are then read again. */
export function terminalWaiting() {
  return !!terminalBlock()
}

/**
 * The header's Terminal control: the button; or, where the computer does not open one now, the
 * same button dimmed, which says why and how to switch it on instead of opening anything.
 */
function terminalControl() {
  if (terminalTarget()) return terminalButton()
  const block = terminalBlock()
  if (!block) return null
  const label = `${t("Terminal")}: ${block.words}`
  return h(
    "button",
    {
      type: "button",
      class: "tool is-off",
      "aria-label": label,
      title: label,
      "aria-haspopup": "dialog",
      "data-terminal-off": "",
      onclick: (e) =>
        popover(
          e.currentTarget,
          h(
            "div",
            { class: "pop__body" },
            h("p", { class: "pop__title", text: t("Terminal") }),
            h("p", { text: block.words }),
            block.how ? h("p", { class: "hint", text: block.how }) : null,
            block.off && ctx.nav?.settings ? h("div", { class: "pop__actions" }, h("button", { type: "button", class: "btn btn--sm btn--primary", text: t("Open Settings"), onclick: () => (closePopover(), ctx.nav.settings("folders")) })) : null,
          ),
          { align: "end", label: t("Terminal") },
        ),
    },
    icon(ICONS.terminal),
  )
}

/**
 * What the Terminal panel is for, as the page stands: a new agent chat whose device and folder
 * are chosen (the shell before the first message), an open agent chat on a device that opens
 * terminals, or nothing.
 */
function terminalTarget() {
  if (draft) {
    if (draft.kind !== "agent" || !draft.dir) return null
    const device = deviceOf(draftDevice())
    if (!device?.terminal) return null
    return { device: device.id, directory: draft.dir, name: device.name || (draftHere() ? t("This computer") : t("Another computer")) }
  }
  const chat = open?.chat
  if (chat?.kind !== "agent" || !chat.device) return null
  const device = deviceOf(chat.device.token_id)
  if (!device?.terminal) return null
  return { chat: chat.id, device: device.id, directory: chat.device.directory, name: device.name || t("Terminal") }
}

// A new agent chat's subagent facts (spec 3.4.0 §14): `/models?kind=agent&device=` -- each model's
// `subagents` for an agent chat, and `agent_subagents { offered, device_runs }` once. Read per
// device, again when a new chat starts; a server before 3.4.0 says nothing (no setting, as before).
const agentFacts = new Map() // device -> { at, models: Map(id -> subagents), offered, runs } | null

async function readAgentFacts(device) {
  if (!device) return null
  const known = agentFacts.get(device)
  if (known && Date.now() - known.at < 5000) return known
  try {
    const r = await get(`/models?kind=agent&device=${encodeURIComponent(device)}`)
    if (!r.agent_subagents) {
      agentFacts.set(device, { at: Date.now(), none: true })
      return agentFacts.get(device)
    }
    noteSubagentsCap(r.subagents_cap)
    const facts = { at: Date.now(), models: new Map((r.models || []).map((m) => [modelKey(m), m.subagents])), offered: !!r.agent_subagents.offered, runs: r.agent_subagents.device_runs }
    agentFacts.set(device, facts)
    return facts
  } catch {
    return null
  }
}

/** Whether a new agent chat on `model` is offered subagents: `{ cap, own }`, or null. */
function agentOffer(facts, model) {
  if (!facts || facts.none || !facts.offered || facts.runs === false) return null
  const said = facts.models.get(modelKey(model))
  if (said !== undefined && said !== null && !(typeof said === "object" ? said.offered : said)) return null
  return { cap: subagentsCap(), own: namedOnly(said) }
}

/** Text into the message box, after what is there, for the person to read before sending. */
export function intoComposer(text) {
  const box = $("composer-text")
  box.value = box.value.trim() ? `${box.value.replace(/\s*$/, "")}\n\n${text}` : text
  box.dispatchEvent(new Event("input"))
  box.focus()
}

// --- Where the thread stands ----------------------------------------------------------------------
//
// Two rules, and nothing else moves the thread. At its end, it keeps to its end as it grows:
// that is a state of its own (`following`), set by the person's scrolling and by nothing else --
// up, and it stays where they are; back at the end, and it follows again. It is never worked out
// from the distance to the end after the page's own changes: one frame of a reply can add more
// than any such distance. Anywhere else, what the person looks at stays where it is on the
// screen, whatever is added, taken away or given another size above or below it: the thing at
// the thread's top edge is kept (`held`: the message, and inside it the paragraph, the row or the
// card the edge runs through) and put back where it was after every change -- the page's own
// (`mark` before, `settle` after) and those nobody announces (a picture arriving, a block opened,
// the window or the composer another size: the observer in `initFollowing`). It is found again
// by what it is, not by where it was: a reply is drawn anew with every frame, and a chat read
// again may have other rows. A remembered `scrollTop` says nothing once anything above has
// changed, so none is relied on. No engine's scroll anchoring is relied on either
// (`overflow-anchor: none` in app.css): the engines do not agree on it.

let following = true
/** The thread as it last was: where it stood, and the sizes that stood for. */
const seen = { top: 0, height: 0, client: 0, width: 0 }
/** What is at the thread's top edge while the end is not followed (`placeOf`), else null. */
let held = null
/** How near the end (px) scrolling down has to come for following to begin again. */
const NEAR = 80
/** Until when (performance.now()) the wheel turned up counts as the person leaving the end. */
let leaving = 0
const LEAVING = 500

/** What is not looked into for a nearer thing at the edge: a block of text or a thing with one size of its own. */
const WHOLE = "p, pre, h1, h2, h3, h4, h5, h6, table, summary, figcaption, footer, button, img, video, audio, iframe, .tiles, .msg__bubble, .msg__actions, .mjob, .hpage, .md-code, .md-table"
/** So many of a thing's first characters are what it is known by when it is drawn anew. */
const KNOWN_BY = 64

/** A thing's first words -- `n` characters -- read from its start and no further: what it is known by, at the cost of that many characters however long it is. */
function firstWords(el, n = KNOWN_BY) {
  let out = ""
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walk.nextNode(); node && out.length < n; node = walk.nextNode()) out += node.data
  return out.slice(0, n)
}

/**
 * The first of `kids` that reaches under `edge` (and that `counts`), with where it is: `[index,
 * box]`, or null. Found by halving, not by going through them from the top -- they stand one
 * under another, so a long thread costs a handful of looks, not one for every row above the
 * window. (One that is not drawn at all says nothing of where it stands: the next drawn one is
 * asked in its place.)
 */
function firstUnder(kids, edge, counts = null) {
  let lo = 0
  let hi = kids.length
  let hit = null
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    let at = mid
    let box = null
    for (; at < hi; at++) {
      const b = counts && !counts(kids[at]) ? null : kids[at].getBoundingClientRect()
      if (b && b.height > 0) {
        box = b
        break
      }
    }
    if (!box) hi = mid
    else if (box.bottom > edge + 0.5) {
      hit = [at, box]
      hi = mid
    } else lo = at + 1
  }
  return hit
}

/**
 * What is at the thread's top edge, nearest first: the paragraph (row, card) the edge runs
 * through or that begins just under it, the step it is in, ... and last the message. Of each,
 * where its top is from the edge, its size, and what it is known by should it be drawn anew:
 * the way down to it from its message (`path`: which child, of which child, ...), its kind, and
 * the words it begins with.
 */
function placeOf() {
  const th = $("thread")
  const edge = th.getBoundingClientRect().top
  const place = []
  let base = 0
  let path = []
  for (let within = $("messages"), depth = 0; within && depth < 8; depth++) {
    // (Of the thread's own children only the messages: they are what is found again by a name.)
    const hit = firstUnder(within.children, edge, depth ? null : (el) => !!el.dataset.id)
    if (!hit) break
    const [index, box] = hit
    const at = within.children[index]
    if (!depth) base = box.top
    else path = [...path, index]
    const whole = at.matches(WHOLE) || !at.childElementCount
    place.unshift({
      el: at,
      id: depth ? "" : at.dataset.id || "",
      tag: at.tagName,
      path,
      text: depth && whole ? firstWords(at) : "",
      offset: box.top - edge,
      rel: box.top - base,
      width: box.width,
      height: box.height,
    })
    // Wholly under the edge, its top is the place; so is a thing that is one block.
    if (box.top >= edge - 0.5 || whole) break
    within = at
  }
  return place.length ? place : null
}

/** The way down from a message to a thing in it: which child, of which child, ... */
function pathIn(msg, el) {
  const path = []
  for (; el && el !== msg; el = el.parentElement) path.unshift(Array.prototype.indexOf.call(el.parentElement.children, el))
  return path
}

/**
 * A place's thing as the thread has it now: `[element, which of the place's entries it is]`,
 * the nearest that can be found -- itself where it is still drawn; else, drawn anew, what
 * stands where it stood in its message (the same way down), if that is the same kind of thing
 * beginning with the same words: so of several things that begin alike -- the rows of a list --
 * it is the one that was meant, and finding it costs no more than the way down. Only where the
 * message is built differently now (a step more above it) is it looked for by its words: of
 * those that begin with them, the one whose way down ends most like its own, then the nearest
 * to where it was. Else what it was in, and at last the message. Null where the message is no
 * longer drawn.
 */
function found(place) {
  const list = $("messages")
  const top = place.at(-1)
  const msg = top.el?.isConnected && top.el.parentElement === list ? top.el : top.id ? list.querySelector(`:scope > .msg[data-id="${CSS.escape(top.id)}"]`) : null
  if (!msg) return null
  const drawn = (el) => el.getBoundingClientRect().height > 0
  for (const e of place) {
    if (e === top) break
    if (e.el?.isConnected && msg.contains(e.el) && drawn(e.el)) return [e.el, e]
    let there = msg
    for (const i of e.path) there = there?.children[i]
    if (there && there !== msg && there.tagName === e.tag && firstWords(there, e.text.length) === e.text && drawn(there)) return [there, e]
    if (e.text.length < 12) continue
    const from = msg.getBoundingClientRect().top
    let best = null
    let alike = -1
    let far = Infinity
    for (const el of msg.querySelectorAll(e.tag)) {
      if (firstWords(el, e.text.length) !== e.text || !drawn(el)) continue
      const way = pathIn(msg, el)
      let n = 0
      while (n < way.length && n < e.path.length && way[way.length - 1 - n] === e.path[e.path.length - 1 - n]) n++
      const d = Math.abs(el.getBoundingClientRect().top - from - e.rel)
      if (n > alike || (n === alike && d < far)) [best, alike, far] = [el, n, d]
    }
    if (best) return [best, e]
  }
  return [msg, top]
}

/**
 * What was at the thread's top edge is put there again, `own` px further for what the person
 * scrolled themselves meanwhile. A thing the edge runs through that has another width now (the
 * window, a panel: its words run differently) is cut by the edge at the same part of its
 * height. False where there is nothing to go by.
 */
function keep(own = 0) {
  const th = $("thread")
  const at = held && found(held)
  if (!at) return false
  const [el, e] = at
  const box = el.getBoundingClientRect()
  const through = e.offset < 0 && e.height > 0 && Math.abs(box.width - e.width) > 0.5 ? (e.offset * box.height) / e.height : e.offset
  const want = through - own
  const off = box.top - th.getBoundingClientRect().top - want
  if (Math.abs(off) > 0.5) th.scrollTop += off
  // Held from here on by what is drawn now, at the very place meant: a thread that stands on
  // whole pixels is a part of one off each time, and that must not add up over a long reply.
  held = placeOf()
  if (held && held[0].el === el) held[0].offset = want
  return true
}

function remember(th, place = true) {
  seen.top = th.scrollTop
  seen.height = th.scrollHeight
  seen.client = th.clientHeight
  seen.width = th.clientWidth
  if (following) held = null
  else if (place) held = placeOf()
}

/**
 * The person's hand on the thread: when they last did something that moves it up -- the wheel
 * turned up over it, a key that scrolls it, the focus brought into it by Tab, a touch, a
 * pointer let go after dragging in it -- and whether a pointer is held down on it (its
 * scrollbar dragged, a selection drawn). A move up within HAND ms of that is theirs. Only what
 * is done to the thread counts: a click somewhere else, a key in a box that is typed into, Tab
 * that moves the focus anywhere but into the thread say nothing of it.
 */
const hand = { up: -Infinity, pressed: false, at: -Infinity, x: 0, y: 0, dragged: false, bar: false, tab: -Infinity }
const HAND = 1000
/** A pointer held down counts for so long (ms) after it was last heard of -- pressed, moved, the thread scrolled under it: a release that never reaches the page is not a press for ever. */
const PRESSED = 5000
/** The focus that comes into the thread within so long (ms) of Tab was brought there by it. */
const TABBED = 250

function pressed(now) {
  if (hand.pressed && now - hand.at > PRESSED) hand.pressed = false
  return hand.pressed
}

/**
 * What took another size around the thread a moment ago, and by how much (px), as measured:
 * the thread's own room, the header, the dock -- for good, or only while the page measured
 * something (the header unfolded to see whether it fits, the message box let go to see how
 * tall its text is).
 */
const shook = []
const SHAKEN = 250
function shake(by) {
  if (!(by > 0.5)) return
  shook.push({ at: performance.now(), by })
  if (shook.length > 12) shook.shift()
}
/**
 * When the header or the dock was last drawn into: something put into the header or taken out
 * of it, folded or unfolded; a part of the dock shown, hidden, added or removed. Not what is
 * typed, not the message box growing, not a line's words, not what goes on inside a part.
 */
let drawnInto = -Infinity
/** How near (px) a move has to be to a size for that size to be what explains it. */
const EXPLAINS = 2
/** Moves up nobody was seen to make, one soon after another: how many, and when the last. */
const unseen = { n: 0, at: -Infinity }
/** One soon after another: no more than so long (ms) apart -- and not in the same frame, which a person's scrolling never is. */
const UNSEEN_WITHIN = 100
const UNSEEN_FRAME = 8
const UNSEEN_THEIRS = 4

/**
 * Whether a size the page can point at explains a move up nobody was seen to make. An engine
 * that cuts the thread back while it lays the window out leaves it where its end would be were
 * its room taller: `amount` is how much taller that is. It is explained by a size that was
 * measured changing just now, by as much. Or, where the header or the dock was just drawn
 * into -- which measures as no change at all once it is over -- by being no more than the
 * header and the dock together: all the room the thread could have been given for a moment.
 * (Seen under WebKit: a thread at its end left 59 px above it at 1280 px, 95 at 390, when the
 * header was drawn into, every size as before. Neither is the height of anything on the page,
 * so no exact size is asked for; what WebKit lays out in between was not found.) A move
 * further than that is not the layout's, whatever is being drawn.
 */
function explained(amount, now) {
  if (shook.some((s) => now - s.at <= SHAKEN && Math.abs(amount - s.by) <= EXPLAINS)) return true
  if (now - drawnInto > SHAKEN) return false
  return amount <= $("chat-head").getBoundingClientRect().height + $("dock").getBoundingClientRect().height + EXPLAINS
}

/**
 * A move up by `moved` px that no layout need have made (the thread could still stand where it
 * stood): is it the person's? Yes with their hand on the thread. Yes too unless the page can
 * point at a size that explains it by its amount (`explained`): whatever else moved it -- a
 * reader's own way of scrolling, the browser's search, anything this page hears nothing of --
 * was not the layout, whatever is typed or written around the thread at that moment. A
 * move that is explained is the engine's: it is put back, and says nothing of what the person
 * wants. Even then a way of scrolling nothing is heard of is not held fast: the fourth such
 * move in a row, each a frame or a few after the one before, is taken for theirs.
 */
function theirsUp(moved) {
  const now = performance.now()
  if (pressed(now) || now - hand.up < HAND) {
    hand.up = now // a long scroll stays theirs for as long as it goes on
    if (hand.pressed) hand.at = now
    return true
  }
  if (!explained(Math.max(0, seen.height - seen.client - seen.top) - moved, now)) return true
  const since = now - unseen.at
  // (Several in one frame are the page's own changes, each laid out by itself: one move between them.)
  if (since >= UNSEEN_FRAME) unseen.n = since < UNSEEN_WITHIN ? unseen.n + 1 : 1
  unseen.at = now
  if (unseen.n < UNSEEN_THEIRS) return false
  hand.up = now
  return true
}

/**
 * The thread moved, or a size changed, or it is about to be changed: was that the person? A
 * move up is theirs when no layout need have made it -- the thread could still stand where it
 * stood (its furthest place is no nearer than that) and stands higher -- and their hand was on
 * the thread (`theirsUp`): however little, also at the very end, also when a size changed in
 * the same moment (a reply grows as they scroll). A move down is theirs; near the end, with the
 * sizes as they were, it is them coming back to it. Whatever else moved the thread is put right:
 * the end again while it is followed, else what was at the top edge put back there (less the
 * person's own move).
 */
function noticed() {
  const th = $("thread")
  if (!th.clientHeight) return // not on the screen: nothing to read
  const gap = th.scrollHeight - th.scrollTop - th.clientHeight
  const moved = th.scrollTop - seen.top
  const same = th.scrollHeight === seen.height && th.clientHeight === seen.client && th.clientWidth === seen.width
  // (The thread's own room another height: measured, for what may be laid out after it.)
  if (seen.client) shake(Math.abs(th.clientHeight - seen.client))
  const room = th.scrollHeight - th.clientHeight >= seen.top
  const up = moved < -0.5 && room
  const theirs = up && theirsUp(moved)
  if (theirs) following = false
  else if (gap <= 2) {
    // At the end is followed -- but not in the moment after the wheel was turned up, while the
    // scroll it asked for has not moved the thread yet, or only by its first pixel.
    // (A move down to the end is them coming back to it, whatever the wheel did a moment ago.)
    if (performance.now() > leaving || moved > 1) following = true
  } else if (same) {
    if (moved > 1 && gap < NEAR) following = true
  }
  let kept = false
  if (following) {
    if (gap > 2 && (!same || up)) th.scrollTop = th.scrollHeight
  } else if (up && !theirs) {
    // Not the person's and not at the end: what they look at is put back where it was.
    kept = keep()
  } else if (!same) {
    // (A thread cut shorter than where it stood was moved by that, not by the person.)
    kept = keep(room ? moved : 0)
  }
  // (Nothing moved and no size changed: what is held is still what is there, to the part of a pixel.)
  remember(th, !kept && !(same && held && Math.abs(moved) < 0.5))
}

/** Before the page changes the thread: what the person did meanwhile, and what they look at. */
function mark() {
  noticed()
}

/** After the page changed the thread: its end when followed, else what was at its top edge is there again. */
function settle() {
  const th = $("thread")
  if (!th.clientHeight) return
  let kept = false
  if (following) th.scrollTop = th.scrollHeight
  else {
    kept = keep()
    // Nothing to go by (no message drawn): where it stood.
    if (!kept && Math.abs(th.scrollTop - seen.top) > 0.5) th.scrollTop = seen.top
  }
  remember(th, !kept)
}

/** To the end, and following from here on: a chat opened, a message sent. */
function toBottom() {
  following = true
  leaving = 0
  settle()
}

/** Where each chat left while the person read it somewhere else than at its end: what was at the top edge, and its last message then. */
const places = new Map()

const lastDrawn = () => $("messages").lastElementChild?.dataset?.id || ""

/** The open chat is left for another: where the person was reading it is kept (nothing, at its end). */
function leavePlace() {
  const id = open?.chat?.id
  if (!id) return
  if (following || !held) places.delete(id)
  // (Without the elements themselves: they go with the chat, and are found again by what they were.)
  else places.set(id, { place: held.map((e) => ({ ...e, el: null })), last: lastDrawn() })
}

/**
 * A chat just opened and drawn: at its end, and followed -- or, where the person left it reading
 * somewhere else and nothing has been said in it since, where they left it.
 */
function arrive(id) {
  const was = places.get(id)
  places.delete(id)
  if (was && was.last && was.last === lastDrawn() && found(was.place)) {
    following = false
    leaving = 0
    held = was.place
    return settle()
  }
  toBottom()
}

function initFollowing() {
  const th = $("thread")
  th.addEventListener("scroll", noticed, { passive: true })
  // The wheel turned up over the thread is the person leaving the end, said before the thread
  // has moved: an engine that scrolls smoothly takes its first step a moment later, and a frame
  // drawn in between -- which would put the thread at its end again -- cancels that scroll
  // before it began, or after its first pixel (seen under WebKit). Not when something inside the thread takes the wheel
  // (a long block scrolled within itself), nor when the thread cannot go up at all.
  th.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaY < 0) hand.up = performance.now()
      if (e.deltaY > 0) leaving = 0
      if (!(e.deltaY < 0) || e.ctrlKey || th.scrollTop <= 0) return
      for (let el = e.target; el && el !== th; el = el.parentElement) {
        if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return
      }
      noticed()
      following = false
      // For a moment the end is not followed again merely for still being there: the scroll's
      // first step may be a frame away, and a wheel that moved nothing is forgotten after it.
      leaving = performance.now() + LEAVING
    },
    { passive: true },
  )
  // The person's hand on the thread otherwise (see `theirsUp`): a touch; a pointer held down on
  // it, which is how its scrollbar is dragged and a selection drawn past its edge -- and, let
  // go, a moment more where it was dragged or was on the thread's own edge (the scrollbar), not
  // where it was a click on something in it; a key that scrolls up, pressed anywhere but in a
  // box that is typed into (there it moves the caret) -- the thread scrolls for one pressed
  // after a click in it; and Tab where it brings the focus into the thread, which scrolls to it.
  const touch = () => (hand.up = performance.now())
  for (const type of ["touchstart", "touchmove"]) th.addEventListener(type, touch, { passive: true })
  for (const type of ["pointerdown", "mousedown"])
    th.addEventListener(
      type,
      (e) => {
        if (!hand.pressed) Object.assign(hand, { x: e.clientX, y: e.clientY, dragged: false, bar: e.target === th })
        hand.pressed = true
        hand.at = performance.now()
      },
      { passive: true },
    )
  for (const type of ["pointermove", "mousemove"])
    window.addEventListener(
      type,
      (e) => {
        if (!hand.pressed) return
        // No button is down any more: the release never reached the page (a selection or a
        // picture dragged out of the thread, an engine silent after its scrollbar was let go).
        if (e.buttons === 0) return void (hand.pressed = false)
        hand.at = performance.now()
        if (Math.abs(e.clientX - hand.x) + Math.abs(e.clientY - hand.y) > 4) hand.dragged = true
      },
      { passive: true },
    )
  for (const type of ["pointerup", "pointercancel", "mouseup"])
    window.addEventListener(type, () => {
      if (!hand.pressed) return
      hand.pressed = false
      if (hand.dragged || hand.bar) touch()
    })
  // A release the page never hears of (the window left with the button down; an engine that
  // tells of no release after its scrollbar was dragged): no hand is on the thread any more.
  const letGo = () => (hand.pressed = false)
  window.addEventListener("blur", letGo)
  document.addEventListener("visibilitychange", letGo)
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Tab") return void (hand.tab = performance.now())
      const typing = e.target instanceof HTMLElement && (e.target.matches("input, textarea, select") || e.target.isContentEditable)
      if (!typing && (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home" || (e.key === " " && e.shiftKey))) touch()
    },
    true,
  )
  th.addEventListener("focusin", () => performance.now() - hand.tab < TABBED && touch())
  // What is around the thread, changing (see `explained`): the header and the dock another
  // size, measured; and when either was last drawn into.
  const sizes = new Map()
  const around = new ResizeObserver((entries) => {
    for (const e of entries) {
      const h = e.target.getBoundingClientRect().height
      if (sizes.has(e.target)) shake(Math.abs(h - sizes.get(e.target)))
      sizes.set(e.target, h)
    }
  })
  const into = new MutationObserver(() => (drawnInto = performance.now()))
  for (const id of ["chat-head", "dock"]) around.observe($(id))
  // (The header: whatever is put into it or folded. The dock: its parts coming and going,
  // shown and hidden, and the cards -- not what happens inside the message box or a strip.)
  into.observe($("chat-head"), { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "data-fold", "data-unfold"] })
  into.observe($("dock"), { childList: true })
  for (const part of $("dock").children) into.observe(part, { attributes: true, attributeFilter: ["hidden", "data-open"] })
  into.observe($("cards"), { childList: true })
  // And the window itself laid out anew: another size, a panel beside the thread opened or closed.
  for (const id of ["shell", "main"]) into.observe($(id), { attributes: true })
  window.addEventListener("resize", () => (drawnInto = performance.now()))
  // What changes a size without a frame of a reply: a picture that arrived, a block opened, the
  // dock grown by a card or a longer message, the window; and the thread back on the screen
  // after another page, with what was written meanwhile.
  // Read as every other change is (`noticed`): the person's move up in the same moment ends
  // following here too; the end is kept while it is followed, and what is at the top edge otherwise.
  const sized = new ResizeObserver(noticed)
  for (const el of [th, $("messages"), $("new-chat")]) sized.observe(el)
}

/** A small icon button under a message. */
function action(ico, label, onclick, cls = "") {
  return h("button", { type: "button", class: `msg__act ${cls}`, "aria-label": label, title: label, onclick }, icon(ico))
}

/** How long (ms) a Copy button says it has copied. */
const COPIED_FOR = 1600

/**
 * Text onto the clipboard, and the button that asked says so: its icon becomes a tick and its
 * name "Copied" for a moment. Without that the click looks as if nothing happened.
 */
function copyText(text, button) {
  const done = navigator.clipboard?.writeText(text)
  if (!done) return
  done
    .then(() => {
      if (!button?.isConnected) return
      const name = button.getAttribute("aria-label") === t("Copied") ? button.dataset.name : button.getAttribute("aria-label")
      button.dataset.name = name
      clearTimeout(Number(button.dataset.copied))
      button.replaceChildren(icon(ICONS.check))
      button.setAttribute("aria-label", t("Copied"))
      button.title = t("Copied")
      button.classList.add("is-copied")
      button.dataset.copied = String(
        setTimeout(() => {
          button.replaceChildren(icon(ICONS.copy))
          button.setAttribute("aria-label", name)
          button.title = name
          button.classList.remove("is-copied")
          delete button.dataset.copied
        }, COPIED_FOR),
      )
    })
    .catch(() => {})
}

/**
 * A file a message carries, as a tile: a picture as its thumbnail (read through the bridge, as
 * a `data:` URL), sound and video with a player (media.js), anything else as its icon, name
 * and size.
 */
export function fileTile(a) {
  if ((a.kind === "audio" || a.kind === "video") && a.id) return attachmentTile(a)
  const tile = h(
    "li",
    { class: `tile${a.image ? " tile--image" : ""}`, title: a.name },
    h("span", { class: "tile__icon" }, icon(ICONS.file)),
    h("span", { class: "tile__name" }, h("bdi", { text: a.name })),
    h("span", { class: "tile__size", text: a.size ? bytes(a.size) : "" }),
  )
  if (a.image && a.id) {
    picture(`/attachments/${a.id}`).then((url) => {
      if (!url || !url.startsWith("data:image/")) return
      tile.classList.add("has-thumb")
      tile.prepend(h("img", { class: "tile__thumb", src: url, alt: "", draggable: "false" }))
    })
  }
  return tile
}

/** Why a message of the person's waits, in a line on it (`origin`: the server's word for why). */
function waitingWords(m) {
  if (m.origin === "unsure") return t("It is not known whether this reached the computer. Send it again, or discard it.")
  if (m.origin === "carried") return t("The computer has this message and takes it in with its next turn.")
  return t("Waiting for the reply before it")
}

/**
 * What can be done with a message that waits (`queued`: it has not been given to a model): sent
 * now, or discarded -- the server's two actions for it. Never edited: the server refuses that,
 * since on a linked computer the old words may still be held there. What the server says to a
 * refusal (a reply is being written; the message no longer waits) is said on the message.
 */
function waitingActions(el, m) {
  const said = h("p", { class: "msg__note is-error", role: "alert", hidden: true })
  const send = h("button", { type: "button", class: "btn btn--sm msg__send", text: t("Send now") })
  const discard = h("button", { type: "button", class: "btn btn--sm msg__discard", text: t("Discard") })
  const act = async (what) => {
    const id = open?.chat?.id
    if (!id) return
    if (what === "discard" && !(await ask({ title: t("Discard this message?"), ok: t("Discard"), cancel: t("Cancel"), danger: true }))) return
    send.disabled = discard.disabled = true
    said.hidden = true
    try {
      const r = await asking(post(`/chats/${encodeURIComponent(id)}/messages/${encodeURIComponent(m.id)}/${what}`), id)
      if (open?.chat?.id !== id) return
      mark()
      // The message's row as it is drawn now: a reading may have drawn it anew meanwhile (behind
      // the question, or while the request was on its way), and `el` is then no longer on the page.
      const now = drawnRow()
      if (what === "discard") now?.remove()
      else {
        // As a message just sent: the message as it now is, and its reply followed.
        if (r?.message && now) now.replaceWith(row(r.message, open.chat))
        if (r?.reply?.id) follower(open.chat, r.reply.id)
      }
      if (what === "send") toBottom()
      else settle()
      ctx.changed(open.chat)
    } catch (err) {
      if (open?.chat?.id !== id) return
      // Said on the message where its row is still the one drawn; else above the composer.
      if (el.isConnected) {
        mark()
        said.textContent = why(err)
        said.hidden = false
        send.disabled = discard.disabled = false
        settle()
      } else alertIn(why(err))
      // The server does not have it as a message that waits any more (taken into a reply, sent
      // or discarded from somewhere else: 409), or not at all (404): the row may be wrong, not
      // only the request. The chat is read again: a message that still waits keeps its row and
      // what was said on it; one that does not is drawn as it now is, or goes.
      if (err?.status === 404 || err?.status === 409) readAgain(id, true)
    }
  }
  const drawnRow = () => (el.isConnected ? el : $("messages").querySelector(`.msg[data-id="${CSS.escape(String(m.id))}"]:not(.is-live)`))
  send.addEventListener("click", () => act("send"))
  discard.addEventListener("click", () => act("discard"))
  return [h("div", { class: "msg__editbar msg__waitbar" }, discard, send), said]
}

function userMessage(m) {
  const el = h(
    "article",
    { class: `msg msg--user${m.queued ? " is-queued" : ""}${m.machine ? " is-machine" : ""}`, dataset: { id: m.id, ...(m.queued && m.origin ? { waits: String(m.origin) } : {}) } },
    m.attachments?.length ? h("ul", { class: "tiles msg__files" }, m.attachments.map(fileTile)) : null,
    m.text ? h("div", { class: "msg__bubble" }, h("div", { class: "msg__text", text: m.text })) : null,
    m.queued ? h("p", { class: "msg__note msg__waits", text: waitingWords(m) }) : null,
  )
  // A background job's report is not the person's to rewrite (the server refuses it too).
  if (!m.machine) {
    el.append(
      h(
        "div",
        { class: "msg__actions" },
        // (A message that waits is sent or discarded, not rewritten: the server refuses the edit.)
        m.queued ? null : action(ICONS.edit, t("Edit message"), () => startEdit(el, m)),
        action(ICONS.copy, t("Copy"), (e) => copyText(m.text || "", e.currentTarget)),
      ),
    )
    if (m.queued) el.append(...waitingActions(el, m))
  }
  return el
}

/**
 * Edit one of the person's messages in place. Saving rewrites it, drops everything after it and
 * starts the reply again (on the device too, for an agent chat): the server's rule, said first.
 */
function startEdit(el, m) {
  if (!open?.chat?.id || el.querySelector(".msg__edit")) return
  const box = h("textarea", { class: "msg__edit", rows: "3", value: m.text || "", "aria-label": t("Edit message") })
  const note = h("p", { class: "hint", text: t("Saving starts the reply again; everything after this message is dropped.") })
  const said = h("p", { class: "msg__note is-error", hidden: true })
  const save = h("button", { type: "button", class: "btn btn--sm btn--primary", text: t("Save") })
  const cancel = h("button", { type: "button", class: "btn btn--sm", text: t("Cancel") })
  const form = h("div", { class: "msg__editor" }, box, note, said, h("div", { class: "msg__editbar" }, cancel, save))
  const parts = [...el.children]
  for (const c of parts) c.hidden = true
  el.append(form)
  const close = () => {
    form.remove()
    for (const c of parts) c.hidden = false
  }
  cancel.addEventListener("click", close)
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close()
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save.click()
  })
  save.addEventListener("click", async () => {
    const text = box.value.trim()
    if (!text && !m.attachments?.length) return box.focus()
    save.disabled = cancel.disabled = true
    try {
      await asking(post(`/chats/${encodeURIComponent(open.chat.id)}/messages/${encodeURIComponent(m.id)}/edit`, { text }), open.chat.id)
      readAgain()
    } catch (err) {
      said.textContent = why(err)
      said.hidden = false
      save.disabled = cancel.disabled = false
    }
  })
  box.focus()
  box.setSelectionRange(box.value.length, box.value.length)
}

/** The reply's words, as Markdown: what Copy puts on the clipboard. */
function replyText(m) {
  return (m.steps || [])
    .filter((s) => s.kind === "text")
    .map((s) => s.markdown || "")
    .join("\n\n")
}

async function regenerate(m) {
  if (!open?.chat?.id) return
  alertIn("")
  try {
    await asking(post(`/chats/${encodeURIComponent(open.chat.id)}/messages/${encodeURIComponent(m.id)}/regenerate`), open.chat.id)
    readAgain()
  } catch (err) {
    alertIn(why(err))
  }
}

function metricsLine(x) {
  if (!x) return null
  const parts = []
  if (x.total_tokens) parts.push(t("%(n)s tokens", { n: count(x.total_tokens) }))
  if (x.tok_s) parts.push(`${x.tok_s} tok/s`)
  if (x.elapsed_ms) parts.push(`${(x.elapsed_ms / 1000).toFixed(1)} s`)
  if (x.context_limit && x.percent !== undefined) parts.push(`${x.percent} % ctx`)
  return parts.length ? h("p", { class: "msg__metrics", text: parts.join(" · ") }) : null
}

/**
 * How a reply that did not finish ended, as a progress object (spec 3.7.0, display.md §4): the
 * one the server stored with it (`end`) or the last the stream sent, else what the message's
 * own `error` and `stopped` say -- a reason only where one is known. Null for a finished reply.
 */
function endOf(m, last) {
  if (endLine(m.end)) return m.end
  if (endLine(last)) return last
  if (m.error) return { phase: "failed", reason: String(m.error).trim().split("\n")[0] }
  if (m.stopped) return { phase: "stopped" }
  return null
}

/**
 * Whether the turn a reply answers (`before`) is one whose reply may have been lost: a turn
 * nobody typed, in an agent chat, kept by a server from before it followed the linked
 * computer's reply to such a turn -- it wrote the note and an empty reply, and what the computer
 * said was never written. Such a row carries no `origin`. A server that follows those replies
 * marks the turn (`origin: "harness"`): an empty reply to one of those is the reply.
 */
const maybeLost = (before) => !!before && before.role === "user" && !!before.machine && !before.origin

/**
 * A finished reply in an agent chat that holds nothing at all and answers a turn whose reply
 * may have been lost (`maybeLost`): the row says in one line that the reply was not recorded,
 * as the web interface does; no text is made up for it. Said of nothing else -- the app cannot
 * know of a loss, only that this is where the known one left its rows -- and never of an empty
 * reply to a turn the server has marked as followed.
 */
function unrecorded(m, chat, before) {
  if (chat?.kind !== "agent" || !maybeLost(before)) return false
  if (m.role !== "assistant" || !m.complete || m.stopped || m.error || endLine(m.end)) return false
  return !(m.steps || []).some((s) => (s.markdown || s.text || "").trim() || s.calls?.length || s.messages?.length)
}

function assistantMessage(m, chat, last = null, before = null) {
  const el = h("article", { class: "msg msg--assistant", dataset: { id: m.id } })
  const steps = h("div", { class: "msg__steps" })
  renderSteps(steps, m.steps || [], chat, false, m.id)
  el.append(steps)
  if (!endLine(last) && unrecorded(m, chat, before)) el.append(h("p", { class: "msg__note msg__unrecorded", text: t("The reply to this was not recorded.") }))
  const end = endOf(m, last)
  if (end) {
    el.append(h("p", { class: `msg__end is-${end.phase}`, text: endLine(end) }))
    // The line is the error's first line; the whole of a longer one is behind Details, not in a tooltip.
    const whole = end.phase === "failed" && m.error ? String(m.error).trim() : ""
    if (whole.includes("\n")) el.append(h("details", { class: "msg__error" }, h("summary", { text: t("Details") }), h("pre", { class: "call__pre", text: whole })))
  }
  const meta = metricsLine(m.metrics)
  // Which connection answered: the message's `model_ref`; its bare id only where there is none.
  const known = open?.models?.length ? open.models : ctx.models()
  const model = m.model ? modelFor(known, m) || modelFor(ctx.models(), m) || { id: m.model, name: m.model } : null
  el.append(
    h(
      "footer",
      { class: "msg__foot" },
      h(
        "div",
        { class: "msg__actions" },
        action(ICONS.copy, t("Copy"), (e) => copyText(replyText(m), e.currentTarget)),
        readAloudButton(m.id, () => replyText(m)),
        // Only the last reply: CSS shows it there and nowhere else (app.css, .msg__regen).
        action(ICONS.refresh, t("Regenerate reply"), () => regenerate(m), "msg__regen"),
      ),
      model ? h("span", { class: "msg__model", title: model.ref || model.id }, avatar(model), h("span", { text: modelLabel(known, model) })) : null,
      meta,
    ),
  )
  return el
}

function renderSteps(box, steps, chat, live = false, owner = "") {
  // What the person opened or closed stays so while the reply is written: a call is known by
  // its id (or its place), and the server sends every step again with each change.
  const was = new Map([...box.querySelectorAll("details[data-key]")].map((d) => [d.dataset.key, d.open]))
  clear(box)
  for (const s of steps) box.append(step(s, chat, live, owner))
  for (const d of box.querySelectorAll("details[data-key]")) if (was.has(d.dataset.key)) d.open = was.get(d.dataset.key)
}

function step(s, chat, live, owner) {
  switch (s.kind) {
    case "thinking":
      return h(
        "details",
        { class: "step step--thinking", open: s.open || null, dataset: { key: `think${s.index ?? ""}` } },
        h("summary", { class: "step__row" }, h("span", { class: "step__icon" }, icon(ICONS.bulb)), h("span", { class: "step__label" }, t("Thought"), s.label ? h("span", { class: "step__meta", text: ` · ${s.label}` }) : null), h("span", { class: "step__chev" }, icon(ICONS.chevron))),
        h("div", { class: "step__pre", text: s.text || "" }),
      )
    case "text":
      // A page the model wrote (`pages`: the server names each) is a sealed frame in its place;
      // while the reply is written, its title only.
      return h("div", { class: "step step--text md" }, markdown(s.markdown || "", live ? { writing: pageWriting } : s.pages?.length && owner ? { list: s.pages, mount: (pg, source) => pageMount({ kind: "m", owner, title: pg.title, digest: pg.digest, source }) } : null))
    case "tools":
      return h("div", { class: "step step--tools" }, (s.calls || []).map((c, i) => toolCall(c, chat, live, `call${s.index ?? ""}.${c.id || i}`)))
    case "steer":
      return h(
        "div",
        { class: "step step--steer" },
        h("p", { class: "muted", text: t("Taken in while it ran:") }),
        (s.messages || []).map((m) => h("p", { class: "steer__text", text: m.text })),
      )
    default:
      return h("div", { class: "step" })
  }
}

/**
 * Where the text of a file the agent showed comes from, or null when there is none to fetch:
 * - an agent chat on this computer: the file itself, read here (the card's path, or the call's
 *   own `args.path` for a step the card does not describe);
 * - otherwise the server, through the card (`show`): `?node=&version=` for a file in the tree,
 *   `?shown=` for the copy a device sent. The server checks the chat's access again then.
 */
function shownSource(call, chat) {
  if (onThisComputer(chat) && chat.device.directory) {
    const path = call.show?.path || call.args?.path || ""
    return path ? { local: true, path } : null
  }
  const s = call.show
  if (!s || !chat?.id) return null
  const q = s.shown_id
    ? `shown=${encodeURIComponent(s.shown_id)}`
    : s.node_id && s.version_id
      ? `node=${encodeURIComponent(s.node_id)}&version=${encodeURIComponent(s.version_id)}`
      : ""
  return q ? { local: false, path: s.path || "", url: `/chats/${encodeURIComponent(chat.id)}/show?${q}` } : null
}

// --- A tool call, as every LLeMbas client shows one (harness spec 3.7.0, display.md) ---------------
//
// One row: the state's mark, the kind's icon, what the tool is called, the call's one short
// title, the facts from its result (+3 −1, exit 2, 14 hits), how long it took. The server says
// the kind, the title and an edit's counts in the call's `block`; the page adds nothing of its
// own to them and falls back to the spec's rules (display.js) only where the server says nothing.

const KIND_ICONS = { shell: ICONS.terminal, edit: ICONS.edit, read: ICONS.fileText, search: ICONS.search, web: ICONS.link, task: ICONS.users, tool: ICONS.tools }
const STATE_WORDS = { running: () => t("Running"), done: () => t("Done"), failed: () => t("Failed"), denied: () => t("Denied") }

/**
 * Which of the four states a call is in: the server's word where it sends one, else from the
 * call's `status`. A call still "running" in a reply that is no longer being written never got
 * its result: failed, not left spinning.
 */
function callState(c, live) {
  const said = c.block?.state || c.state
  if (DISPLAY.states.includes(said)) return said === "running" && !live ? "failed" : said
  if (c.status === "denied" || c.denied) return "denied"
  if (c.status === "error" || c.error) return "failed"
  if (c.status === "running") return live ? "running" : "failed"
  return "done"
}

const firstLine = (x) => String(typeof x === "string" ? x : JSON.stringify(x)).trim().split("\n")[0]

/** A unified diff, a line a row: added, removed, a hunk's header, the rest. */
function diffBlock(diff) {
  const pre = h("pre", { class: "call__pre call__diff" })
  for (const line of String(diff).replace(/\n$/, "").split("\n")) {
    const cls = /^(\+\+\+ |--- |diff |index |Index: |=====)/.test(line) ? "is-meta" : line.startsWith("@@") ? "is-hunk" : line.startsWith("+") ? "is-add" : line.startsWith("-") ? "is-del" : ""
    pre.append(h("span", { class: `diff__line ${cls}`, text: line || " " }))
  }
  return pre
}

function toolCall(c, chat, live, key) {
  const block = c.block || {}
  const kind = block.kind || "tool"
  if (!drawn(kind)) return null
  const state = callState(c, live)
  const title = block.title || callTitle(c.args) || ""
  const label = block.label || c.label || c.name || ""
  // The facts after the title: from the server's own numbers, written the spec's way.
  const facts = []
  if (kind === "edit") {
    const n = block.added || block.removed ? { added: block.added || 0, removed: block.removed || 0 } : typeof c.diff === "string" && c.diff ? diffCounts(c.diff) : null
    if (n) facts.push(h("span", { class: "call__fact call__change", title: changeText(n) }, h("span", { class: "is-add", text: `+${count(n.added)}` }), " ", h("span", { class: "is-del", text: `−${count(n.removed)}` })))
  } else if ((kind === "shell" && typeof c.exit === "number") || (kind === "search" && typeof c.hits === "number")) {
    // From the call's own numbers, so a count is written as the page's language writes it.
    for (const f of callFacts({ block: kind, exit: c.exit, hits: c.hits })) facts.push(h("span", { class: `call__fact${kind === "shell" ? " is-bad" : ""}`, text: f }))
  } else {
    for (const x of block.chips || []) facts.push(h("span", { class: "call__fact", text: x }))
  }
  // How long it took: the server's own word (`block.duration`, written the one way), else from
  // the call's milliseconds; none while it runs or where it was not run.
  const took = callDuration(state, 0) === null ? null : typeof block.duration === "string" && block.duration ? block.duration : callDuration(state, c.ms ?? block.duration_ms ?? c.duration_ms)
  const why = state === "failed" || state === "denied" ? firstLine(c.error || c.reason || "") : ""
  const body = h("div", { class: "call__body" })
  if (c.purpose) body.append(h("p", { class: "muted", text: c.purpose }))
  if (c.args?.command) body.append(h("pre", { class: "call__pre", text: c.args.command }))
  if (c.diff) body.append(typeof c.diff === "string" ? diffBlock(c.diff) : h("pre", { class: "call__pre", text: JSON.stringify(c.diff, null, 2) }))
  if (c.text) body.append(h("pre", { class: "call__pre", text: c.text }))
  if (c.error) body.append(h("p", { class: "msg__note is-error", text: typeof c.error === "string" ? c.error : JSON.stringify(c.error) }))
  if (c.truncated) body.append(h("p", { class: "muted", text: t("Cut short here; the whole of it is in the web interface.") }))
  if (!body.childElementCount && state === "running") body.append(h("p", { class: "muted", text: t("Running") }))
  const isShow = c.name === "show" && state === "done" && shownSource(c, chat)
  const summary = h(
    "summary",
    { class: "call__head" },
    h("span", { class: `call__state dot${state === "failed" ? " is-error" : state === "running" ? " is-busy" : state === "denied" ? " is-denied" : " is-ok"}`, role: "img", "aria-label": STATE_WORDS[state](), title: STATE_WORDS[state]() }),
    h("span", { class: "call__icon", "aria-hidden": "true" }, icon(KIND_ICONS[kind] || ICONS.tools)),
    h("span", { class: "call__name", text: label }),
    h("span", { class: "call__title", title: title || null, text: title }),
    why ? h("span", { class: "call__why", title: why, text: why }) : null,
    h("span", { class: "call__facts" }, state === "denied" ? h("span", { class: "call__fact is-bad", text: t("Denied") }) : null, facts, took ? h("span", { class: "call__fact call__took", text: took }) : null),
    h("span", { class: "step__chev" }, icon(ICONS.chevron)),
  )
  // What the call made (a picture, a video, a track, a 3D model) is drawn under its row,
  // without a click; a long generation as its card, which follows the job (media.js).
  const made = state === "done" ? (c.media ? mediaCard(c.media) : c.media_job ? jobCard(c.media_job) : c.image?.id ? pictureCard(c.image, picture) : null) : null
  // An edit shows its change without a click, as the web and the phone do.
  const el = h("details", { class: `call call--${kind} is-${state}`, open: kind === "edit" && !!c.diff ? true : null, dataset: { key, state, kind } }, summary, body.childElementCount ? body : null)
  if (isShow) {
    el.append(h("button", { type: "button", class: "btn btn--sm call__open", text: t("Open in the viewer"), onclick: () => openShown(c, nowOf(chat)) }))
  }
  return made ? [el, h("div", { class: "call__made" }, made)] : el
}

/** A file the agent showed: from this computer when the chat runs here, else from the server. */
async function openShown(call, chat) {
  const src = shownSource(call, chat)
  if (!src) return
  const path = src.path
  const { language } = showKind(path)
  const line = call.show?.line || (src.local ? call.args?.line : 0) || 0
  const base = { name: call.show?.name || path.split("/").pop(), path, kind: call.show?.kind, language: call.show?.language || language, line }
  try {
    if (src.local) {
      const dir = chat.device.directory.replace(/\/+$/, "")
      const rel = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path
      const f = await readLocal(dir, rel)
      openViewer({ ...base, where: `${t("Shown by the agent")} · ${t("This computer")}`, text: f.text, withheld: f.withheld, size: f.size })
    } else {
      // Plain text, at most 1 MB; the server's 404 (no longer the chat's), 413 (too large) and
      // 415 (not text) come back as its own words. HTML is its source: the viewer seals it.
      const text = await getText(src.url)
      openViewer({ ...base, where: `${t("Shown by the agent")} · ${t("Server")}`, text })
    }
  } catch (err) {
    openViewer({ ...base, where: t("Shown by the agent"), error: why(err) })
  }
}

// --- The reply being written ---------------------------------------------------------------------

class Live {
  constructor(chat, messageId, from = null) {
    this.chat = chat
    this.id = messageId
    this.steps = h("div", { class: "msg__steps" })
    this.tail = h("div", { class: "step step--text md msg__tail" })
    this.thinking = h("p", { class: "msg__thinking muted" })
    this.status = h("p", { class: "msg__status muted", text: t("Writing…") })
    this.jobs = h("ul", { class: "msg__jobs", hidden: true })
    this.calls = h("div", { class: "step step--tools msg__running", hidden: true })
    this.el = h("article", { class: "msg msg--assistant is-live", dataset: { id: messageId } }, this.steps, this.thinking, this.tail, this.calls, this.jobs, this.status)
    this.done = false
    this.handle = null
    this.progress = null // the stream's `progress` (spec 3.4.0), drawn in place of `status` when it comes
    this.said = "" // the last `status` text, for a server that sends no progress
    this.clock = 0
    // The same reply, followed again (its stream ended and the chat was read anew): what was
    // drawn of it stays until the new stream's frames draw over it, so the thread keeps its height.
    if (from && from.id === messageId && from.chat?.id === chat.id) {
      for (const part of ["steps", "tail", "calls", "jobs"]) {
        this[part].append(...from[part].childNodes)
        this[part].hidden = from[part].hidden
      }
      this.thinking.textContent = from.thinking.textContent
      this.thinking.hidden = from.thinking.hidden
      if (!from.status.classList.contains("is-error")) this.status.textContent = from.status.textContent
    }
  }

  /** The status line: the progress object's line where the server sends one, else its text. */
  drawStatus() {
    const p = this.progress
    this.status.textContent = isProgress(p) ? progressLine(p) : this.said || t("Writing…")
    this.status.dataset.phase = isProgress(p) ? p.phase : ""
    const ticks = progressTicks(p)
    // The line may wrap as its seconds grow: drawn like any other change, the thread kept in place.
    if (ticks && !this.clock)
      this.clock = setInterval(() => {
        if (this.done) return this.stopClock()
        mark()
        this.drawStatus()
        settle()
      }, 1000)
    else if (!ticks) this.stopClock()
  }

  stopClock() {
    clearInterval(this.clock)
    this.clock = 0
  }

  async start() {
    this.opened = Date.now()
    this.frames = 0
    try {
      this.handle = await follow(`/chats/${encodeURIComponent(this.chat.id)}/messages/${encodeURIComponent(this.id)}/stream`, {
        onFrame: (event, data) => this.frame(event, data),
        onEnd: (err) => this.end(err),
      })
    } catch (err) {
      this.end(err)
    }
  }

  stop() {
    this.done = true
    this.stopClock()
    this.handle?.close()
  }

  frame(event, data) {
    // The chat's name from a model, which follows `done` on the same stream (server
    // 2.0.0-beta.11: the reply ends when it is saved, the naming a moment later).
    if (event === "title") return this.named(data?.chat)
    if (this.done) return
    mark()
    this.frames = (this.frames || 0) + 1
    // Any frame that carries `progress` (the status frame does, from server 2.0.0-beta.8 on):
    // the object, or null for nothing running -- then the status text again.
    if (data && typeof data === "object" && Object.prototype.hasOwnProperty.call(data, "progress")) {
      this.progress = isProgress(data.progress) ? data.progress : null
      if (event !== "status") this.drawStatus()
    }
    switch (event) {
      case "steps":
        renderSteps(this.steps, data.steps || [], this.chat, true, this.id)
        this.tailed(data.tail)
        break
      case "tail":
        this.tailed(data)
        break
      case "status":
        this.said = data.text || ""
        this.drawStatus()
        break
      case "ask":
        renderCards(this.chat, data.cards || [])
        break
      case "tree":
        // The subagent tree as it changed (spec 3.4.0): the activity panel draws it.
        treeChanged(this.chat.id, data.tree)
        break
      case "mode":
        // The chat's approval mode changed mid-run (by the device or another client).
        if (typeof data?.mode === "string" && data.mode && open?.chat?.id === this.chat.id && open.chat.mode !== data.mode) {
          open.chat = { ...open.chat, mode: data.mode }
          renderChips()
        }
        break
      case "jobs":
        this.jobs.hidden = !(data.jobs || []).length
        append(
          clear(this.jobs),
          (data.jobs || []).map((j) =>
            h("li", { class: `job job--${j.state}` }, h("span", { class: "chip", text: stateWord(j.state) }), h("span", { text: j.description || j.command || j.agent || "" })),
          ),
        )
        break
      case "steered":
        // Taken into the reply: they wait no longer, and are drawn as messages that were sent.
        for (const id of data.ids || []) {
          const el = $("messages").querySelector(`:scope > .msg--user[data-id="${CSS.escape(id)}"]`)
          const m = el && shownAs.get(el)
          if (m?.queued) el.replaceWith(row({ ...m, queued: false, origin: "", progress: null, complete: true }, this.chat))
          else el?.classList.remove("is-queued")
        }
        break
      case "done":
        this.done = true
        changedHere(this.chat.id) // (a reading on its way began while this was still being written)
        ended = { id: "", n: 0 }
        this.stopClock()
        // How it ended (stopped, failed) stays on the reply: the stream's last progress says why.
        // (What it answers is the row above it: a note of the machine's is drawn as one.)
        // (A reply followed to its end was written as it came: nothing of it was lost.)
        this.el.replaceWith(row(data.message, this.chat, this.progress, null))
        renderCards(this.chat, [])
        if (data.chat?.title) setTitle(data.chat.title)
        ctx.changed(this.chat)
        if (open?.live === this) open.live = null
        setRunning(false)
        // A message queued behind this reply has one of its own now: read the chat again.
        // (Nobody at the window asked for that: whatever they are in keeps the focus.)
        if (data.next) readAgain(this.chat.id, true)
        break
      default:
        break
    }
    settle()
  }

  named(chat) {
    if (!chat?.title || chat.id !== this.chat.id) return
    mark()
    if (open?.chat?.id === chat.id) {
      open.chat = { ...open.chat, title: chat.title }
      setTitle(chat.title)
    }
    ctx.changed(this.chat)
    settle()
  }

  tailed(tail) {
    if (!tail) return
    this.thinking.textContent = tail.thinking ? `${t("Thinking")} ${tail.label || ""}…` : ""
    this.thinking.hidden = !tail.thinking
    clear(this.tail).append(markdown(tail.text || "", { writing: pageWriting }))
    // The calls running right now (`tail.calls`), drawn as finished ones are; what the person
    // opened stays open as the frames come again.
    const calls = Array.isArray(tail.calls) ? tail.calls : []
    const was = new Set([...this.calls.querySelectorAll("details[open]")].map((d) => d.dataset.key))
    this.calls.replaceChildren(...calls.flatMap((c, i) => toolCall(c, this.chat, true, `tail.${c.id || i}`)).filter(Boolean))
    for (const d of this.calls.querySelectorAll("details")) if (was.has(d.dataset.key)) d.open = true
    this.calls.hidden = !this.calls.childElementCount
  }

  /** The reply cannot be followed: said on it, with a way to read the chat again. */
  lost(err) {
    mark()
    this.status.textContent = t("The connection to the reply was lost: %(why)s", { why: why(err) })
    this.status.classList.add("is-error")
    if (!this.el.querySelector(".msg__again")) this.el.append(h("button", { type: "button", class: "btn btn--sm msg__again", text: t("Read again"), onclick: () => readAgain() }))
    settle()
  }

  end(err) {
    if (this.done) return
    this.done = true
    this.stopClock()
    if (open?.live === this) open.live = null
    setRunning(false)
    // A stream that ends without `done` is read again -- but a reply whose stream keeps ending
    // so (the chat still says it is being written, the stream closes as it opens) would be read
    // and followed in a loop as fast as the server answers: after a few times it is said, and
    // the person reads again.
    // Only a stream that gave nothing counts: one that sent frames for a while and was then
    // closed (a proxy's time limit on a long reply) is simply followed again, however often.
    if (!err) {
      const empty = !this.frames || Date.now() - this.opened < QUICK_END
      if (!empty) ended = { id: "", n: 0 }
      else ended = ended.id === this.id ? { id: this.id, n: ended.n + 1 } : { id: this.id, n: 1 }
      if (ended.n > 3) err = { detail: t("The connection was lost.") }
    }
    if (err) this.lost(err)
    else {
      readAgain(this.chat.id, true)
      activityChanged()
    }
  }
}

/** While a reply is written, Stop takes Send's place (Send comes back beside it for a message typed meanwhile). */
function setRunning(on) {
  $("send").hidden = on && !$("composer-text").value.trim()
  $("stop").hidden = !on
  $("composer").dataset.running = String(on)
}

/** The reply whose stream last ended without `done` having given anything, and how many times running. */
let ended = { id: "", n: 0 }
/** A stream that ends sooner than this (ms) after it was opened gave nothing worth the name. */
const QUICK_END = 5000

/** The reply last followed, its stream ended or not: what is drawn of it, for when it is followed again. */
let lastLive = null

// --- A reply this window did not start -------------------------------------------------------------
//
// The server says every reply that starts in one of the person's chats (`reply` on GET /events:
// {chat_id, message_id, live}; Rust hands the frame on as it is) -- a subagent that woke its
// manager, a schedule's result, a finished generation's note, a turn the linked computer began
// by itself, and this window's own too. For the chat that is open, a reply not yet known here
// is one more reason to read the chat again (`readAgain`): the answer has the turn it answers
// and names the reply being written, which is then followed exactly as one asked for here --
// the same `Live`, the same stream, Stop in Send's place. Known already -- followed now, or
// drawn as finished -- the frame is nothing: no reply is read or followed twice.

/** This window's own requests that may start a reply, on their way, each with the chat it is for ("" for a chat being made): their answer names the reply. */
const asks = new Map()
const asksFor = (chat) => [...asks].filter(([, c]) => c === chat).map(([promise]) => promise)
/**
 * How often a chat was changed from this window in a way no reading that had already begun can
 * be trusted to know of: counted when a message is sent, edited, a reply asked for again or
 * carried on -- and again when that is answered -- and when a reply that was followed here
 * ends. A reading whose answer comes at another count than it began at saw the chat from before
 * (or from the middle of) one of those: it is asked again, never drawn (`read`). So no answer
 * of the server's is drawn over something newer the window already has.
 */
const own = new Map()
const changedHere = (chat) => own.set(chat, (own.get(chat) || 0) + 1)
function asking(promise, chat = "") {
  changedHere(chat)
  asks.set(promise, chat)
  const over = () => {
    changedHere(chat)
    asks.delete(promise)
  }
  promise.then(over, over)
  return promise
}

/** The reading of the open chat that is on its way, if one is. */
let reading = null

/** The server whose stream has said a reply: it says every one, and nothing else has to look for them. */
let saidBy = ""
const repliesSaid = () => !!saidBy && saidBy === (ctx.status()?.server || "")

/** Whether the open chat already has this reply: followed now, or drawn as finished. */
function knows(messageId) {
  if (open?.live && !open.live.done && open.live.id === messageId) return true
  return !!$("messages").querySelector(`.msg--assistant[data-id="${CSS.escape(messageId)}"]:not(.is-live)`)
}

/** Whether the open chat is following this reply right now. */
export function replyFollowed(messageId) {
  return !!open?.live && !open.live.done && open.live.id === messageId
}

/**
 * The stream's `reply` frame. For the open chat: read again unless the reply is known -- after
 * whatever of this window's is on its way that would bring it (a message being sent, a reading).
 * Answers whether the frame was the open chat's.
 */
export function replyStarted(frame) {
  const chat = frame?.chat_id
  const reply = frame?.message_id
  if (typeof chat !== "string" || typeof reply !== "string" || !chat || !reply) return false
  saidBy = ctx.status()?.server || ""
  if (open?.chat?.id !== chat) return false
  ;(async () => {
    // (A turn more after each: what ran on the answer -- `follower`, a reading begun -- has run.)
    while (asksFor(chat).length || reading) {
      await Promise.allSettled([...asksFor(chat), reading])
      await null
    }
    if (open?.chat?.id !== chat || knows(reply)) return
    await readAgain(chat, true)
  })()
  return true
}

/**
 * The events stream was opened anew (the app came back, the connection was lost for a while): a
 * reply that started and ended meanwhile was said to nobody. The open chat is read again, unless
 * it is being read or a reply is followed (whose end reads it anyway).
 */
export function eventsOpened() {
  if (!repliesSaid() || !open?.chat?.kind || open.live || reading || asksFor(open.chat.id).length) return
  readAgain(open.chat.id, true)
}

/** The reply being written is followed: its row at the thread's end, or before `next` (a message queued behind it). */
function follower(chat, messageId, from = null, next = null) {
  if (open?.live) open.live.stop()
  const live = new Live(chat, messageId, from)
  open.live = live
  lastLive = live
  $("messages").insertBefore(live.el, next?.parentElement === $("messages") ? next : null)
  setRunning(true)
  live.start()
}

// --- Cards ----------------------------------------------------------------------------------------

/**
 * The cards waiting for an answer, as the stream's `ask` frame lists them. A card already on the
 * screen is kept as it is -- the server sends the frame again whenever anything in it changes, its
 * countdown included, and drawing it again would take away a command being corrected or an option
 * already picked. New ones are added in the server's order; the ones no longer listed go.
 */
function renderCards(chat, cards) {
  const box = $("cards")
  const ids = cards.map((c) => String(c.id))
  for (const el of [...box.children]) if (el.dataset.chat !== chat.id || !ids.includes(el.dataset.card)) el.remove()
  cards.forEach((card, i) => {
    let el = [...box.children].find((x) => x.dataset.card === String(card.id))
    if (!el) {
      try {
        el = cardOf(chat, card)
      } catch (err) {
        // Never an empty box under a status that says the reply waits: say what went wrong.
        console.error("card", card, err)
        el = h("section", { class: "ask" }, h("p", { class: "msg__note is-error", text: String(err) }))
      }
      el.dataset.card = String(card.id)
      el.dataset.chat = chat.id
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null)
  })
  box.hidden = !box.children.length
}

/**
 * The files an approval's edit would change, as the card's item carries them (`diffs` on an
 * approval's item, the server's fixture event_ask_edit.json: each `{ path, old_text: string |
 * null, new_text, deleted? }` -- no old text for a new file). The device's own list
 * (`content`, harness spec 3.11.0 *Diffs*: `oldText`, `newText`) is read the same way. A card
 * without them is drawn as it always was. The one place that reads them.
 */
function editDiffs(item) {
  const list = Array.isArray(item.diffs) ? item.diffs : Array.isArray(item.content) ? item.content.filter((c) => c?.type === "diff") : []
  return list
    .map((d) => ({ path: String(d?.path ?? ""), before: d?.old_text ?? d?.oldText ?? null, after: d?.new_text ?? d?.newText, deleted: d?.deleted === true || d?._meta?.lembas?.deleted === true }))
    .filter((d) => d.path && typeof d.after === "string" && (d.before === null || typeof d.before === "string"))
}

/** One file's change on a card: its path, how much goes and comes, and every changed piece -- each line as text. */
function diffCard(d) {
  const hunks = hunksOf(d.before ?? "", d.after)
  const n = countOf(hunks)
  const words = d.before === null ? t("A new file, %(add)s lines", { add: n.add }) : d.deleted ? t("The file is deleted") : t("%(del)s lines out, %(add)s in", { del: n.del, add: n.add })
  return h(
    "div",
    { class: "ask__diff", dataset: { path: d.path } },
    h("p", { class: "ask__diff-head" }, h("bdi", { class: "ask__diff-path", title: d.path, text: d.path }), h("span", { class: "ask__diff-count", text: words })),
    hunks.length ? h("div", { class: "ask__diff-body", tabindex: "0", role: "region", "aria-label": d.path }, hunks.map(hunkBlock)) : null,
  )
}

// The server's mark for "the answer is what was typed beside it" (services/interaction.py OTHER):
// sent only where typed words go with picked options; alone, they are the answer as they are.
const OTHER = "__other__"

/**
 * One card, with what every LLeMbas client offers on it (harness spec 3.7.0, display.md §5, the
 * words `display.actions`), answered through POST /chats/{chat}/interactions/{card}:
 *  - an approval: Allow once, Always allow, Deny, and Deny, and say why (the words go to the
 *    model as `reason`); a command can be corrected before it is allowed (`texts[key]`);
 *  - a question: its options, the recommended first; Something else (typed: `texts[key]`) and a
 *    question asked back (`asks[key]`) where the item takes free text; Dismiss where the card may be;
 *  - a plan: Approve -- into Edit or Manual where the device offers the choice (`choices[key]`)
 *    -- Revise with what to change (`reason`, verdict deny), and Dismiss;
 *  - something to do on the phone: said, and Decline.
 */
function cardOf(chat, card) {
  const answers = { choices: {}, texts: {}, asks: {} }
  const kind = card.kind || (card.items.some((i) => i.kind === "plan") ? "plan" : card.items.some((i) => i.kind === "approval") ? "approval" : "question")
  const el = h("section", { class: `ask ask--${kind}`, "aria-label": t("Waiting for your answer") })
  if (card.why) el.append(h("p", { class: "muted", text: t("It says: %(purpose)s", { purpose: card.why }) }))
  for (const item of card.items) {
    const part = h("div", { class: "ask__item" })
    // A background subagent asks, not the conversation's own turn: said first (`job`).
    if (item.job) part.append(h("p", { class: "ask__header", text: t("%(job)s asks:", { job: item.job }) }))
    // A subagent of the tree asks, for a call nobody in the tree may allow (spec 3.4.0, §7).
    if (item.subagent) {
      const sub = item.subagent
      part.append(h("p", { class: "ask__header ask__subagent", text: t("Subagent %(name)s (%(id)s), %(position)s, asks:", { name: sub.name || sub.id, id: sub.id, position: sub.position || "—" }) }))
    }
    if (item.header) part.append(h("p", { class: "ask__header", text: item.header }))
    let detailShown = false
    if (item.kind === "approval") {
      part.append(h("p", { class: "ask__title", text: item.tool ? t("The agent asks to run %(tool)s:", { tool: item.tool }) : t("The agent asks:") }))
      if (item.editable) {
        // A command, correctable before it runs. The server says it in `detail` and puts a fixed
        // "Run a command" in the title (services/device_link.py); a corrected command goes back as
        // this item's text, and only when it differs -- an untouched one is not an edit.
        const command = item.detail || item.title
        detailShown = true
        const edit = h("textarea", { class: "ask__edit", rows: "2", spellcheck: "false", "aria-label": t("Command"), value: command })
        edit.addEventListener("input", () => {
          if (edit.value !== command) answers.texts[item.key] = edit.value
          else delete answers.texts[item.key]
        })
        part.append(edit)
      } else {
        // What it wants to do (a tool's own title), then -- an edit asked for in the mode where
        // every edit is asked -- what would change in each file, to accept or reject as it is
        // drawn; else its input as the device sent it.
        part.append(h("p", { class: "ask__what", text: item.title }))
        const diffs = editDiffs(item)
        if (diffs.length) part.append(...diffs.map(diffCard))
        else if (item.detail) part.append(h("pre", { class: "call__pre", text: item.detail }))
        detailShown = true
      }
    } else if (item.kind === "plan") {
      part.append(h("p", { class: "ask__title", text: item.plan?.title || item.title || t("The plan") }))
      if (item.plan) part.append(planList(item.plan))
      else if (item.detail) part.append(h("div", { class: "ask__plan md" }, markdown(item.detail)))
      detailShown = true
    } else if (item.kind === "phone_action") {
      part.append(h("p", { class: "ask__title", text: item.title }), h("p", { class: "muted", text: t("Confirm it on your phone, in the app. It is not done until you do.") }))
      detailShown = true
    } else {
      part.append(h("p", { class: "ask__title", text: item.title }))
    }
    if (item.detail && !detailShown) part.append(h("p", { class: "muted", text: item.detail }))
    // The model's account of what it is for, attributed to it; then the server's reason for asking.
    if (item.purpose) part.append(h("p", { class: "muted", text: t("It says: %(purpose)s", { purpose: item.purpose }) }))
    if (item.reason) part.append(h("p", { class: "muted ask__reason", text: item.reason }))
    if (item.kind === "question") part.append(questionOptions(item, answers))
    el.append(part)
  }
  const said = h("p", { class: "ask__said", "aria-live": "polite" })
  const send = async (verdict, more = {}) => {
    for (const b of el.querySelectorAll("button")) b.disabled = true
    const body = { verdict, choices: { ...answers.choices, ...(more.choices || {}) }, texts: answers.texts }
    if (Object.keys(answers.asks).length) body.asks = answers.asks
    if (more.reason) body.reason = more.reason
    try {
      await post(`/chats/${encodeURIComponent(chat.id)}/interactions/${encodeURIComponent(card.id)}`, body)
      el.remove()
      if (!$("cards").children.length) $("cards").hidden = true
    } catch (err) {
      if (err?.status === 409) {
        el.remove()
        readAgain()
        return
      }
      said.textContent = why(err)
      for (const b of el.querySelectorAll("button")) b.disabled = false
    }
  }
  const btn = (label, onclick, cls = "") => h("button", { type: "button", class: `btn ${cls}`, onclick }, h("span", { text: label }))
  const actions = h("div", { class: "ask__actions" })
  // A second step in the card's own place: words for the model with a refusal (why not; what to
  // change in the plan). The first row comes back with Cancel; nothing is sent until its button.
  const explain = ({ label, placeholder, sendLabel, cls }) => {
    const box = h("textarea", { class: "ask__reason-input", rows: "2", spellcheck: "false", "aria-label": label, placeholder })
    const go = btn(sendLabel, () => send("deny", { reason: box.value.trim() }), cls)
    const form = h("div", { class: "ask__explain" }, box, h("div", { class: "ask__actions" }, go, btn(t("Cancel"), () => (form.remove(), (actions.hidden = false)))))
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) go.click()
    })
    actions.hidden = true
    actions.after(form)
    box.focus()
  }
  if (kind === "plan") {
    const item = card.items.find((i) => i.kind === "plan") || card.items[0]
    if (item?.mode_choice) {
      // A device's plan: approved into the mode the work goes on in, never beyond these two.
      actions.append(
        btn(t(ACTIONS.plan.approve_edit), () => send("allow", { choices: { [item.key]: ["edit"] } }), "btn--primary"),
        btn(t(ACTIONS.plan.approve_manual), () => send("allow", { choices: { [item.key]: ["manual"] } })),
      )
    } else {
      el.append(h("p", { class: "muted ask__note", text: t("Approving ends Plan mode: the model carries the plan out in this reply, keeping it current above the message box.") }))
      actions.append(btn(t("Approve"), () => send("allow"), "btn--primary"))
    }
    actions.append(
      btn(t(ACTIONS.plan.revise), () => explain({ label: t("What to change"), placeholder: t("What to change in the plan…"), sendLabel: t("Send it back"), cls: "btn--primary" })),
      btn(t("Dismiss"), () => send("deny")),
    )
  } else if (kind === "approval") {
    append(
      actions,
      btn(t(ACTIONS.approval.once), () => send("allow"), "btn--primary"),
      // "Always allow" only where the server offers it (`always` on the item; a server that
      // does not say offers it): a call that may only ever be allowed once has none.
      card.items.some((i) => i.always === false) ? null : btn(t(ACTIONS.approval.always), () => send("allow_always")),
      btn(t(ACTIONS.approval.deny), () => send("deny")),
      btn(t(ACTIONS.approval.deny_reason), () => explain({ label: t("Why not, and what to do instead"), placeholder: t("Why not, and what to do instead…"), sendLabel: t(ACTIONS.approval.deny_reason), cls: "btn--danger" })),
    )
  } else if (kind === "phone_action") {
    actions.append(btn(t("Decline"), () => send("deny")))
  } else {
    actions.append(btn(card.items.length === 1 ? t("Answer") : t("Send answers"), () => send(""), "btn--primary"))
    if (card.dismissable) actions.append(btn(t("Dismiss"), () => send("deny")))
    el.append(h("p", { class: "muted ask__note", text: card.items.length > 1 ? t("All of them at once. Leave any blank to skip it.") : t("Leave any blank to skip it.") }))
  }
  el.append(actions, said)
  return el
}

/**
 * A question's answers: its options (the recommended first, marked), one or several as the
 * model said; and, where it takes free text, a row of the person's own -- Something else -- and
 * a question back to the model instead of an answer. Each row is the same two tracks, so the
 * typed rows line up with the options above them.
 */
function questionOptions(item, answers) {
  const picked = new Set()
  let typed = ""
  const opts = h("div", { class: "ask__options", role: item.multiple ? "group" : "radiogroup" })
  const settle = () => {
    // Typed words beside picked options need the server's mark to count; alone they are the answer.
    const picks = [...picked]
    if (typed && picks.length) picks.push(OTHER)
    if (picks.length) answers.choices[item.key] = picks
    else delete answers.choices[item.key]
    if (typed) answers.texts[item.key] = typed
    else delete answers.texts[item.key]
  }
  const options = [...(item.options || [])].sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended))
  const other = item.free_text ? h("input", { type: "text", class: "ask__text", autocomplete: "off", placeholder: t("Your own answer…"), "aria-label": t(ACTIONS.question.something_else) }) : null
  for (const o of options) {
    const b = h(
      "button",
      { type: "button", class: "opt", "aria-pressed": "false" },
      h("span", { class: "opt__label", text: o.label }),
      o.description ? h("span", { class: "opt__desc", text: o.description }) : null,
      o.recommended ? h("span", { class: "chip", text: t("Recommended") }) : null,
    )
    b.addEventListener("click", () => {
      if (!item.multiple) {
        const was = picked.has(o.label)
        picked.clear()
        for (const x of opts.querySelectorAll("button.opt")) x.setAttribute("aria-pressed", "false")
        if (was) picked.add(o.label)
        // One answer: choosing an option puts the typed one aside.
        if (other && !was) {
          other.value = ""
          typed = ""
          other.closest(".opt").dataset.on = "false"
        }
      }
      if (picked.has(o.label)) picked.delete(o.label)
      else picked.add(o.label)
      b.setAttribute("aria-pressed", String(picked.has(o.label)))
      settle()
    })
    opts.append(b)
  }
  if (other) {
    const row = h("label", { class: "opt opt--typed", dataset: { on: "false" } }, h("span", { class: "opt__label", text: t(ACTIONS.question.something_else) }), other)
    other.addEventListener("input", () => {
      typed = other.value.trim()
      row.dataset.on = String(!!typed)
      if (typed && !item.multiple) {
        picked.clear()
        for (const x of opts.querySelectorAll("button.opt")) x.setAttribute("aria-pressed", "false")
      }
      settle()
    })
    const back = h("input", { type: "text", class: "ask__text", autocomplete: "off", placeholder: t("Your question for the model…"), "aria-label": t("Ask it something back") })
    const backRow = h("label", { class: "opt opt--typed", dataset: { on: "false" } }, h("span", { class: "opt__label", text: t("Ask it something back") }), back)
    back.addEventListener("input", () => {
      const q = back.value.trim()
      backRow.dataset.on = String(!!q)
      if (q) answers.asks[item.key] = q
      else delete answers.asks[item.key]
    })
    opts.append(row, backRow)
  }
  return opts
}

// --- Opening a chat --------------------------------------------------------------------------------

function setTitle(title) {
  // The conversation that continues a report is headed by the report, whatever the chat is called.
  if (open?.chat?.kind === "report") title = `${t("Report")}: ${reportOf(open.chat)?.title || title || ""}`
  $("chat-title").textContent = title || t("New chat")
  $("chat-title").title = title || ""
}

/**
 * The report a chat continues: the server's own word on the chat (`report: { id, title }`). A
 * server from before it said so leaves what this window remembers of where it opened the chat from.
 */
function reportOf(chat) {
  if (chat?.kind !== "report") return null
  const said = chat.report
  return said && typeof said === "object" && said.id ? { id: String(said.id), title: String(said.title || "") } : ctx.reportOf?.(chat.id) || null
}

/**
 * The line a report's conversation opens with: written by the server in the person's place, so
 * that the report can be the first thing said. It is the conversation's very first message --
 * only that one, and only where the page of messages reaches the start (`more` false). Its id,
 * or "".
 */
function seedOf(chat, messages, more) {
  const first = messages[0]
  return chat?.kind === "report" && !more && first?.role === "user" && first.machine ? first.id : ""
}

/** The chat's header: its title, where it works (an agent chat's folder and device), and its tools. */
function renderHead(chat) {
  setTitle(chat.title)
  const place = clear($("chat-place"))
  const tools = clear($("chat-tools"))
  // The conversation that continues a report says which report, with the way back to Reports:
  // it is in no list of chats.
  if (chat.kind === "report") {
    const of = reportOf(chat)
    place.append(h("button", { type: "button", class: "place place--back", id: "chat-report-back", title: t("Back to Reports"), onclick: () => ctx.nav?.reports?.(of?.id || "") }, icon(ICONS.back), h("span", { class: "place__name", text: t("Back to Reports") })))
  }
  if (chat.kind === "agent" && chat.device) {
    const here = onThisComputer(chat)
    place.append(
      h(
        "span",
        { class: `place${here ? " is-here" : ""}`, title: chat.device.directory },
        icon(ICONS.folder),
        h("span", { class: "place__name", text: folderName(chat.device.directory) }),
        h("span", { class: "place__where", text: here ? t("This computer") : t("Another computer") }),
      ),
    )
    // The Terminal panel where the chat's device opens one (`GET /devices` says so per device);
    // "Continue in a terminal" stays in the chat's menu.
    const terminal = terminalControl()
    if (terminal) tools.append(terminal)
  }
  // A chat on the server whose Python runs here says so, quietly, beside its title.
  if (chat.kind === "chat") {
    place.append(h("span", { id: "chat-python", hidden: true }))
    renderPython()
  }
  // An archived chat says so where it is read, with the way back into the sidebar.
  if (chat.archived) tools.append(h("button", { type: "button", class: "btn btn--sm head__unarchive", text: t("Restore chat"), title: t("Archived"), onclick: () => unarchiveChat(open?.chat || chat) }))
  if (!chat.archived) tools.append(h("button", { type: "button", class: "tool", id: "scope-open", "aria-label": t("Tools and skills…"), title: t("Tools and skills…"), "aria-haspopup": "dialog", onclick: (e) => scopePopover(e.currentTarget, open?.chat || chat) }, icon(ICONS.tools)))
  tools.append(activityButton())
  tools.append(h("button", { type: "button", class: "tool", "aria-label": t("More"), title: t("More"), onclick: (e) => chatMenu(e.currentTarget, open?.chat || chat) }, icon(ICONS.more)))
  fitHead()
}

/**
 * Whether this window runs the chat's Python (python.js), beside the title: said in a few quiet
 * words where it does; where the runner could not be made ready, that -- a press says why and
 * tries again. Nothing where Python is off on the server, the chat is an agent's (its code runs
 * on its computer), or the runner is still being made ready.
 */
export function pythonChanged() {
  renderPython()
  fitHead()
}

function renderPython() {
  const at = $("chat-python")
  if (!at) return
  const { state, reason } = open?.chat?.kind === "chat" ? pythonState() : { state: "off", reason: "" }
  at.hidden = state === "off"
  if (state === "ready") {
    const words = t("Python runs in this window")
    at.replaceChildren(h("span", { class: "place place--python", title: words }, icon(ICONS.fileCode), h("span", { class: "place__where", text: words })))
  } else if (state === "failed") {
    const words = t("Python cannot run in this window")
    at.replaceChildren(
      h(
        "button",
        {
          type: "button",
          class: "place place--python is-warn",
          "aria-haspopup": "dialog",
          title: words,
          onclick: (e) =>
            popover(
              e.currentTarget,
              h(
                "div",
                { class: "pop__body" },
                h("p", { class: "pop__title", text: words }),
                reason ? h("p", { text: reason }) : null,
                h("p", { class: "hint", text: t("It is tried again by itself. Until it can, this chat's Python runs in a browser tab that has the chat open.") }),
                h("div", { class: "pop__actions" }, h("button", { type: "button", class: "btn btn--sm btn--primary", text: t("Try again"), onclick: () => (closePopover(), retryPython()) })),
              ),
              { label: words },
            ),
        },
        icon(ICONS.fileCode),
        h("span", { class: "place__where", text: words }),
      ),
    )
  } else at.replaceChildren()
}

// --- The chat's settings, top right ---------------------------------------------------------------
//
// The model, how hard it thinks, the subagents and an agent chat's mode sit in the chat's header,
// beside the Terminal, the activity panel, the tools and skills and the chat's menu; the composer
// keeps only what belongs to the message. Where the header has no room for them all on its line,
// they fold behind one button (Chat settings), which opens them as a row of their own under the
// header -- wrapped, every one reachable, never a line cut off at its end. Whether they fit is
// measured, not guessed: a long model name or one more chip folds them at any width.

function fitHead() {
  const head = $("chat-head")
  const box = $("chat-settings")
  if (!head || !box) return
  const any = box.childElementCount > 0
  // Measuring lays the header out unfolded for a moment, and where that is another height the
  // thread under it is another height too: a thread at its end was cut back by as much (its
  // furthest place came nearer), stood that far above its end once the header was as before,
  // and that read as the person having scrolled up -- seen under WebKit, where the settings
  // fold at widths they fit in elsewhere. So it is a change like any other: the thread is put
  // back where it stood (`mark`, `settle`).
  // (And the header is being drawn into now: the observer that says so is heard only after this.)
  drawnInto = performance.now()
  mark()
  const th = $("thread")
  const before = th.clientHeight
  head.dataset.fold = "false"
  // Folded when the settings are cut at their end, or when they leave where the chat works (its
  // folder) less than its own width or 10rem, whichever is less.
  const place = $("chat-place")
  const room = Math.min(place.scrollWidth, 10 * parseFloat(getComputedStyle(document.documentElement).fontSize))
  const squeezed = place.childElementCount > 0 && place.clientWidth + 1 < room
  const fold = any && (box.scrollWidth > box.clientWidth + 1 || squeezed)
  // (By how much the thread's room was another height while the header was laid out unfolded: measured.)
  shake(Math.abs(th.clientHeight - before))
  head.dataset.fold = String(fold)
  if (!fold) head.dataset.unfold = "false"
  $("chat-fold").hidden = !fold
  $("chat-fold").setAttribute("aria-expanded", String(head.dataset.unfold === "true"))
  settle()
}

function initHead() {
  $("chat-fold").replaceChildren(icon(ICONS.sliders))
  $("chat-fold").hidden = true
  $("chat-fold").addEventListener("click", () => {
    const head = $("chat-head")
    head.dataset.unfold = String(head.dataset.unfold !== "true")
    $("chat-fold").setAttribute("aria-expanded", head.dataset.unfold)
    if (head.dataset.unfold === "true") $("chat-settings").querySelector("button")?.focus()
  })
  new ResizeObserver(() => fitHead()).observe($("chat-head"))
}

/** The models this chat may switch to (its data group's), or the account's when that fails. */
async function chatModels(chat) {
  try {
    return forChat((await get(`/models?chat=${encodeURIComponent(chat.id)}`)).models)
  } catch {
    return ctx.models()
  }
}

/**
 * Whether this chat is offered subagents: `{ cap, own }` (the instance's most; whether only a model
 * the person names could serve them), or null. The chat's own `subagents` where the server gives
 * it (2.0.0-beta.7), else its team's word (`GET /chats/{chat}/team`) -- only a chat on the server.
 */
async function teamOffered(chat) {
  const said = chat.subagents
  if (said !== undefined && said !== null) {
    const offered = typeof said === "object" ? said.offered : said
    return offered ? { cap: subagentsCap(said), own: namedOnly(said) } : null
  }
  if (chat.kind !== "chat") return null
  try {
    const team = (await get(`/chats/${encodeURIComponent(chat.id)}/team`)).team
    return team?.offered ? { cap: subagentsCap(), own: false } : null
  } catch {
    return null
  }
}

// --- The chips under the text -------------------------------------------------------------------
//
// A chat's settings are small buttons under what is being written, each opening a menu: the
// folder and the mode (an agent chat), the model with its picture, how hard it thinks (as the
// model offers it: nothing for one level), and the team's size (where a team is offered). For a
// new chat they say what it will start with; for an open one, changing one changes the chat.

/** One chip: an icon or a lead (an avatar), its words, and a chevron when it opens a menu. */
function chip({ ico, lead, label, title, onclick, menuish = true, cls = "", disabled = false, name = "" }) {
  return h(
    "button",
    { type: "button", class: `cchip ${cls}`, title: title || label, "aria-haspopup": menuish ? "menu" : null, disabled, onclick },
    // What the chip is, in front of what it says: shown only where the bar's chips are a column.
    name ? h("span", { class: "target__name", text: name }) : null,
    lead || (ico ? icon(ico) : null),
    h("span", { class: "cchip__label", text: label }),
    menuish ? h("span", { class: "cchip__chev" }, icon(ICONS.chevronDown)) : null,
  )
}

const MODE_WORDS = {
  manual: () => t("Manual — asks first"),
  edit: () => t("Edit — asks before commands"),
  auto: () => t("Auto — asks nothing"),
  plan: () => t("Plan — changes nothing"),
}

// --- Draw a picture: the next message's reply is a picture (`force_tool: "image_generate"`) -------

let wantPicture = false // the next message, in a chat (not an agent chat), asks for a picture

/** Whether a chat here may be asked for a picture: the server draws for this account. */
function picturesOffered() {
  const me = ctx.me()
  return !!me?.services?.images && me?.permissions?.["tools.image"] !== false
}

function pictureChip() {
  const b = chip({
    ico: ICONS.picture,
    label: t("Draw a picture"),
    title: t("The reply to the next message is a picture drawn from it."),
    menuish: false,
    cls: "cchip--picture",
    onclick: () => {
      wantPicture = !wantPicture
      b.setAttribute("aria-pressed", String(wantPicture))
      $("composer-text").placeholder = wantPicture ? t("What to draw…") : t("Message")
      $("composer-text").focus()
    },
  })
  b.setAttribute("aria-pressed", String(wantPicture))
  return b
}

/** The message's body, asking for a picture while the switch is on. */
function takePicture(body) {
  return wantPicture ? { ...body, force_tool: "image_generate" } : body
}

/** The message went: the switch goes off with it. */
function pictureSent() {
  if (!wantPicture) return
  wantPicture = false
  $("composer-text").placeholder = t("Message")
  document.querySelector(".cchip--picture")?.setAttribute("aria-pressed", "false")
}

function modeChip(value, onChange, disabled) {
  return chip({
    ico: ICONS.shield,
    label: modeName(value),
    title: `${t("Mode")}: ${MODE_WORDS[value]?.() || value}`,
    cls: "cchip--mode",
    name: t("Mode"),
    disabled,
    onclick: (e) => menu(e.currentTarget, MODES.map((m) => ({ label: MODE_WORDS[m](), checked: m === value, run: () => m !== value && onChange(m) }))),
  })
}

function modelChip(models, value, onChange, mayPick, why = "") {
  // `value` is a ref (a draft's choice), or an open chat itself: its `model_ref`, else its id.
  const m = typeof value === "object" ? modelFor(models, value) || (value?.model ? { id: value.model, name: value.model } : null) : findModel(models, value) || (value ? { id: value, name: value } : null)
  const label = m ? modelLabel(models, m) : ""
  if (!m) return chip({ ico: ICONS.info, label: t("No model is available to this account."), menuish: false, disabled: true })
  return chip({
    lead: avatar(m),
    label,
    title: `${t("Model")}: ${label} (${m.id})${why ? ` · ${why}` : ""}`,
    menuish: mayPick && models.length > 1,
    cls: "cchip--model",
    onclick: (e) => {
      if (!mayPick || models.length < 2) return
      // Two models with one id are told apart by their connection, and chosen by their ref.
      menu(e.currentTarget, models.map((x) => ({ label: modelLabel(models, x), lead: avatar(x), checked: x === m, run: () => x !== m && onChange(modelKey(x)) })))
    },
  })
}

/** How hard the model thinks: nothing where it has one level; else its levels, in a menu. */
function effortChip(model, value, onChange) {
  const { levels, start, control } = levelsOf(model)
  if (control === "none") return null
  const current = levels.includes(value) ? value : start
  const words = (l) => (control === "switch" ? (l === "off" ? t("off") : t("Think before answering")) : levelWord(l))
  return chip({
    ico: ICONS.bulb,
    // A model with thinking on or off and nothing between: said as that, not as a level's name.
    label: control === "switch" ? (current === "off" ? `${t("Thinking")}: ${t("off")}` : t("Thinking")) : levelWord(current),
    title: control === "switch" ? `${t("Think before answering")}: ${current === "off" ? t("off") : levelWord(current)}` : `${t("Reasoning effort")}: ${levelWord(current)}`,
    cls: current === "off" ? "is-dim" : "",
    onclick: (e) => menu(e.currentTarget, levels.map((l) => ({ label: words(l), hint: control === "switch" && l !== "off" ? levelWord(l) : "", checked: l === current, run: () => l !== current && onChange(l) }))),
  })
}

/**
 * The subagents a chat may run: a chip saying Min–Max, opening one range with two handles.
 * `value` { min, max } or empty; `cap` the instance's most, where the server says it.
 */
function agentsChip(value, onChange, { cap, own } = {}) {
  const said = value?.min || value?.max ? `${value.min ?? "…"}–${value.max ?? "…"}` : t("default")
  return chip({
    ico: ICONS.users,
    label: `${t("Subagents")} ${said}`,
    title: own ? SUBAGENTS_OWN() : SUBAGENTS_HINT(),
    cls: `cchip--subagents${own ? " is-warn" : ""}`,
    onclick: (e) => {
      const fields = agentsControl({ value, id: "agents-min", cap })
      popover(
        e.currentTarget,
        h(
          "div",
          { class: "pop__body" },
          h("p", { class: "pop__title", text: t("Subagents") }),
          fields,
          own ? h("p", { class: "hint is-warn", text: SUBAGENTS_OWN() }) : null,
          h("p", { class: "hint", text: SUBAGENTS_HINT() }),
          h("div", { class: "pop__actions" }, h("button", { type: "button", class: "btn btn--sm btn--primary", text: t("Save"), onclick: () => (closePopover(), onChange(fields.value)) })),
        ),
        { up: true, label: t("Subagents") },
      )
    },
  })
}

/** The folder of a new agent chat: one of the agent's folders, or Add folder… where there is none. */
function folderChip(roots, value, onChange) {
  if (!roots.length) return chip({ ico: ICONS.folder, label: t("Add folder…"), name: t("Folder"), menuish: false, cls: "cchip--folder is-warn", onclick: () => invoke("remote_add") })
  return chip({
    ico: ICONS.folder,
    label: folderName(value),
    title: `${t("Folder")}: ${value}`,
    cls: "cchip--folder",
    name: t("Folder"),
    onclick: (e) =>
      menu(e.currentTarget, [
        ...roots.map((r) => ({ label: folderName(r), hint: r, checked: r === value, run: () => r !== value && onChange(r) })),
        null,
        { label: t("Add folder…"), run: () => invoke("remote_add") },
      ]),
  })
}

/**
 * Which computer a new agent chat works on: this one (the agent built into this app), or another
 * linked device of the account, as `GET /devices` lists them. Shown only where there is another.
 */
function deviceChip(others) {
  const here = draftHere()
  const current = deviceOf(draftDevice())
  const choose = (id) => {
    if (id === draftDevice()) return
    closeTarget()
    draft.device = id
    const elsewhere = !ctx.thisDevices().includes(id)
    draft.dir = elsewhere ? knownFolders(id)[0] || "" : ""
    renderChips()
    renderHello()
    renderNotice()
  }
  const items = [{ label: t("This computer"), hint: ctx.status()?.host || "", checked: here, run: () => choose(hereDevice() || "") }]
  // A computer's hint is what its name does not already say: one named after its host says the host once.
  const beside = (label, parts) => parts.filter((x) => x && String(x).toLowerCase() !== String(label).toLowerCase()).join(" · ")
  for (const d of others) items.push({ label: d.name || d.host || d.id, hint: beside(d.name || d.host || d.id, [d.host, d.platform]), checked: !here && current?.id === d.id, run: () => choose(d.id) })
  const label = deviceWord()
  return chip({ ico: ICONS.terminal, label, name: t("Computer"), title: `${t("Computer")}: ${label}`, cls: "cchip--device", onclick: (e) => menu(e.currentTarget, items) })
}

/** The computer a new agent chat works on, in a word: this one, or the other's name. */
function deviceWord() {
  const current = deviceOf(draftDevice())
  return draftHere() ? t("This computer") : current?.name || current?.host || t("Another computer")
}

// --- Where a new agent chat works: one slim bar above the composer --------------------------------
//
// Computer · folder · mode, as the server's Working notes describe the bar the web interface and
// this app both build ("The agent target bar"): three chips of the header's family on one line,
// each opening its menu upward. The line never scrolls and never cuts a chip off: the mode is
// its words' width, the two names give with an ellipsis (their whole text in the title). Where
// the bar itself is narrow (a container query in app.css, not a measurement) the three are one
// summary chip -- "studio · project · Edit" -- which opens them as a column above it, each with
// its label in front; choosing, or pressing it again, closes them. Only before the chat exists:
// once the first message is sent the three are facts, beside the title and in the settings.

/** A choice was made in the folded bar's column: it closes, back to the one summary chip. */
function closeTarget() {
  $("chat-target").dataset.open = "false"
}

function renderTarget(chips, words) {
  const bar = $("chat-target")
  if (!chips) {
    bar.hidden = true
    bar.dataset.open = "false"
    bar.replaceChildren()
    return
  }
  const open = bar.dataset.open === "true"
  const part = (text, cls = "") => h("span", { class: `target__word ${cls}`, text })
  const dot = () => h("span", { class: "target__dot", "aria-hidden": "true", text: "·" })
  const sum = h(
    "button",
    {
      type: "button",
      class: "cchip target__sum",
      id: "target-sum",
      "aria-expanded": String(open),
      "aria-controls": "target-chips",
      title: words.map((w) => w.text).join(" · "),
      onclick: () => {
        bar.dataset.open = String(bar.dataset.open !== "true")
        sum.setAttribute("aria-expanded", bar.dataset.open)
        if (bar.dataset.open === "true") bar.querySelector(".target__chips button")?.focus()
      },
    },
    icon(ICONS.terminal),
    words.flatMap((w, i) => (i ? [dot(), part(w.text, w.cls)] : [part(w.text, w.cls)])),
    h("span", { class: "cchip__chev" }, icon(ICONS.chevronDown)),
  )
  bar.replaceChildren(sum, h("div", { class: "target__chips", id: "target-chips", role: "group", "aria-label": t("Where the agent works") }, chips))
  bar.hidden = false
}

/**
 * The folder of a new agent chat on another device: browsed there (the computer lists its own
 * directories, dirpick.js), one it has worked in, or one typed.
 */
function elsewhereFolderChip(device, value, onChange) {
  const name = deviceOf(device)?.name || t("Another computer")
  // The chips are drawn again by a choice: the focus goes back to the folder's chip as it now is.
  // (Also after a dialog closed without one: the chip it was opened from may have been drawn anew.)
  const toChip = () => [...document.querySelectorAll("#chat-target .cchip--folder, #target-sum")].find((c) => c.offsetParent !== null)?.focus()
  const chosen = (dir) => {
    onChange(dir)
    toChip()
  }
  const type = async () => {
    const dir = await ask({ title: t("Folder on %(device)s", { device: name }), text: t("The folder's full path on that computer. Its agent opens only folders it has been given."), value: value || "", ok: t("Choose"), cancel: t("Cancel") })
    if (dir) chosen(dir)
    else toChip()
  }
  const known = knownFolders(device)
  const browse = async () => {
    const dir = await pickDirectory({ device, name, value: value || "", recent: known })
    if (dir) chosen(dir)
    else toChip()
  }
  if (!value && !known.length) return chip({ ico: ICONS.folder, label: t("Choose a folder…"), name: t("Folder"), menuish: false, cls: "cchip--folder is-warn", onclick: browse })
  return chip({
    ico: ICONS.folder,
    label: value ? folderName(value) : t("Choose a folder…"),
    title: value ? `${t("Folder")}: ${value}` : "",
    cls: `cchip--folder${value ? "" : " is-warn"}`,
    name: t("Folder"),
    onclick: (e) =>
      menu(e.currentTarget, [
        ...known.map((r) => ({ label: folderName(r), hint: r, checked: r === value, run: () => r !== value && onChange(r) })),
        known.length ? null : undefined,
        { label: t("Browse…"), run: browse },
        { label: t("Type a folder…"), run: type },
      ].filter((x) => x !== undefined)),
  })
}

// --- The model a new agent chat starts on ---------------------------------------------------------
//
// A linked computer remembers, per directory, the model last used there (harness spec 3.9.0); the
// server asks it and says the answer as `start { model, from }` of
// `/models?kind=agent&device=&directory=`: what `POST /chats` without a `model` starts on. The
// draft shows it as its model, asked again whenever the computer or the folder changes -- until
// the person picks a model in this draft, which is then theirs whatever the folder says (and is
// the only model sent). Nothing of it is kept: it lives in the draft, and goes with it.

/** The draft's model as before there was a folder to ask about: the account's default. */
function defaultModel() {
  const models = ctx.models()
  return models.find((m) => m.default) || models[0] || null
}

function draftModel(m, from) {
  const id = modelKey(m)
  const moved = draft.model !== id
  draft.model = id
  draft.from = from
  // Kept as the server described it: a folder's model the account's own list does not carry
  // is still shown as what it is, since that is what the chat will start on.
  draft.startModel = m && !findModel(ctx.models(), id) ? m : null
  // The effort goes with the model: one picked stays only while the model it is now offers it.
  if (moved && !(draft.effortPicked && levelsOf(m).levels.includes(draft.effort))) {
    draft.effort = levelsOf(m).start
    draft.effortPicked = false
  }
  return moved
}

/** Ask what the draft's computer and folder start on, once per pair; draw the chips again if it changed. */
function followFolder() {
  if (!draft || draft.picked) return
  const device = draft.kind === "agent" ? draftDevice() : ""
  const key = device && draft.dir ? `${device}\n${draft.dir}` : ""
  if (key === draft.asked) return
  const mine = draft
  draft.asked = key
  if (!key) {
    if (draftModel(defaultModel(), "")) renderChips()
    return
  }
  get(`/models?kind=agent&device=${encodeURIComponent(device)}&directory=${encodeURIComponent(draft.dir)}`)
    .catch(() => null)
    .then((r) => {
      // An answer for a draft, a folder or a computer since left is dropped; so is one that
      // comes after the person has picked.
      if (draft !== mine || draft.asked !== key || draft.picked) return
      const start = r?.start || null
      // The model the server says the chat starts on: looked up in the account's models, then
      // in the answer's own -- what is shown is what `POST /chats` without a model will do.
      // By its ref -- the folder's model on its own connection -- else by its id.
      const named = start?.ref || start?.model || ""
      const m = findModel(ctx.models(), named) || findModel(Array.isArray(r?.models) ? r.models : [], named)
      if (draftModel(m || defaultModel(), m ? start.from || "" : "")) renderChips()
      else if (m) renderChips()
    })
}

let chipsDrawn = 0 // which drawing is the latest: an older one's late answers are dropped

/** The chips for what the composer is writing to: a new chat (`draft`) or the open chat. */
async function renderChips() {
  const box = $("chat-settings")
  const message = $("composer-chips")
  const drawing = ++chipsDrawn
  const mayPick = ctx.me()?.permissions?.["chat.model_select"] !== false
  if (draft) {
    const s = ctx.status()
    const own = ctx.models()
    const models = draft.startModel && modelKey(draft.startModel) === draft.model && !findModel(own, draft.model) ? [...own, draft.startModel] : own
    const model = findModel(models, draft.model)
    const parts = []
    if (draft.kind === "agent") {
      // Computer, folder and mode: where and how the agent works, in the bar above the composer.
      const where = [deviceChip(otherDevices())]
      if (draftHere()) {
        const roots = s?.remote?.enabled ? s.remote.roots : []
        if (!roots.includes(draft.dir)) draft.dir = roots[0] || ""
        where.push(folderChip(roots, draft.dir, (d) => ((draft.dir = d), closeTarget(), renderChips())))
      } else {
        where.push(elsewhereFolderChip(draftDevice(), draft.dir, (d) => ((draft.dir = d), closeTarget(), renderChips())))
      }
      where.push(modeChip(draft.mode, (m) => ((draft.mode = m), closeTarget(), renderChips())))
      renderTarget(where, [
        { text: deviceWord() },
        { text: draft.dir ? folderName(draft.dir) : draftHere() ? t("Add folder…") : t("Choose a folder…"), cls: draft.dir ? "" : "is-warn" },
        { text: modeName(draft.mode) },
      ])
    } else renderTarget(null)
    $("chat-place").replaceChildren()
    const shell = terminalTarget()
    aimTerminal(shell)
    followFolder()
    parts.push(modelChip(models, draft.model, (id) => {
      // Picked here: the draft's own from now on, whatever its folder remembers.
      draft.model = id
      draft.picked = true
      draft.from = ""
      draft.startModel = null
      draft.effort = levelsOf(findModel(models, id)).start
      draft.effortPicked = false
      renderChips()
    }, mayPick, draft.from === "directory" ? t("the folder's usual model") : ""))
    if (model) parts.push(effortChip(model, draft.effort, (l) => ((draft.effort = l), (draft.effortPicked = true), renderChips())))
    if (draft.kind === "chat" && picturesOffered()) message.replaceChildren(pictureChip())
    else {
      wantPicture = false
      message.replaceChildren()
    }
    if (draft.kind === "chat" && teamPossible(model)) parts.push(agentsChip(draft.agents, (a) => ((draft.agents = a), renderChips()), { cap: subagentsCap(), own: namedOnly(model?.subagents) }))
    // An agent chat's subagents run on its device: offered as the server says for that device.
    const device = draft.kind === "agent" ? draftDevice() : ""
    const known = device ? agentFacts.get(device) : null
    const offer = device ? agentOffer(known, model) : null
    if (offer) parts.push(agentsChip(draft.agents, (a) => ((draft.agents = a), renderChips()), offer))
    if (device && (!known || Date.now() - known.at > 5000)) {
      readAgentFacts(device).then((f) => {
        if (f && drawing === chipsDrawn && draft?.kind === "agent") renderChips()
      })
    }
    // The Terminal, as an open chat has it: in the header's tools.
    const terminal = terminalControl()
    $("chat-tools").replaceChildren(...(terminal ? [terminal] : []))
    box.replaceChildren(...parts.filter(Boolean))
    fitHead()
    return
  }
  const chat = open?.chat
  renderTarget(null)
  aimTerminal(terminalTarget())
  if (!chat?.kind) {
    box.replaceChildren()
    message.replaceChildren()
    fitHead()
    return
  }
  const save = async (body) => {
    try {
      const r = await asking(patch(`/chats/${encodeURIComponent(chat.id)}`, body), chat.id)
      if (open?.chat?.id === chat.id) {
        open.chat = r.chat
        renderChips()
        if (body.model) activityChanged()
      }
      alertIn("")
    } catch (err) {
      alertIn(why(err))
    }
  }
  const models = await chatModels(chat)
  if (drawing !== chipsDrawn || open?.chat?.id !== chat.id) return
  const live = open.chat
  open.models = models // the models this chat may use, as /effort reads its levels
  const current = modelFor(models, live) || { id: live.model, name: live.model, efforts: [] }
  const parts = []
  if (live.kind === "agent") parts.push(modeChip(live.mode || "edit", (m) => save({ mode: m })))
  if (live.model) parts.push(modelChip(models, live, (id) => save({ model: id }), mayPick))
  parts.push(effortChip(current, live.effort || levelsOf(current).start, (l) => save({ effort: l })))
  if (live.kind === "chat" && picturesOffered() && !live.archived) message.replaceChildren(pictureChip())
  else {
    wantPicture = false
    message.replaceChildren()
  }
  box.replaceChildren(...parts.filter(Boolean))
  fitHead()
  const [offer, pages] = await Promise.all([teamOffered(chat), pagesOffered(chat)])
  if (drawing !== chipsDrawn || open?.chat?.id !== chat.id) return
  if (offer) box.append(agentsChip(open.chat.agents || chat.agents, (a) => save({ agents: a }), offer))
  if (pages) box.append(pagesChip(chat, pages))
  if (offer || pages) fitHead()
}

/**
 * Whether this chat is offered pages in its answers, and whether they are on: the server's own
 * word (`GET /chats/{id}/html-pages` -> { offered, on }: the instance's switch and the model's
 * flag, never in an agent chat). Null where it is not offered, or the server has no such route.
 */
async function pagesOffered(chat) {
  if (chat.kind !== "chat" || chat.archived) return null
  try {
    const r = await get(`/chats/${encodeURIComponent(chat.id)}/html-pages`)
    return r?.offered === true ? { on: r.on === true } : null
  } catch {
    return null
  }
}

/** The chat's switch for pages in answers (experimental on the server): said, and switched by a press. */
function pagesChip(chat, state) {
  const words = t("Pages in answers")
  return chip({
    ico: ICONS.fileCode,
    label: `${words}: ${state.on ? t("on") : t("off")}`,
    title: t("The model may add a page to an answer: a table, a chart or a layout, shown in a sealed frame. Experimental."),
    cls: `cchip--pages${state.on ? "" : " is-dim"}`,
    menuish: false,
    onclick: async () => {
      try {
        await post(`/chats/${encodeURIComponent(chat.id)}/html-pages`, { on: !state.on })
        alertIn("")
      } catch (err) {
        alertIn(why(err))
      }
      if (open?.chat?.id === chat.id) renderChips()
    },
  })
}

/**
 * Above the composer, what stands in the way of an agent chat on this computer: not linked, the
 * server refused the link, no folder. A new agent chat says it; an open one on this computer too.
 */
function renderNotice() {
  const box = $("link-notice")
  const s = ctx.status()
  const wants = draft ? draft.kind === "agent" && draftHere() : open?.chat?.kind === "agent" && onThisComputer(open.chat)
  const show = !!s && wants && !agentReady(s) && agentState(s).tone !== "busy"
  box.hidden = !show
  if (show) box.replaceChildren(agentBlock(s, { compact: !draft }))
  else box.replaceChildren()
}

/** The app's status changed (the agent, its folders): what depends on it is drawn again. */
export function statusChanged() {
  renderNotice()
  if (draft) {
    renderChips()
    renderHello()
  } else if (open?.chat?.kind) {
    // The devices were read again: whether this chat's opens a terminal may have changed.
    renderHead(open.chat)
    aimTerminal(terminalTarget())
  }
}

/** The chat's own menu, under its ⋯ button or a row of the sidebar: `chat` as the list has it. */
export function chatMenu(anchor, chat) {
  const base = ctx.status()?.server
  const mayDelete = ctx.me()?.permissions?.["chat.delete"] !== false
  // What can be done with a chat is the server's to say (`controls`: rename, delete, archive,
  // pin, folder). The conversation that continues a report is in no list, and has only rename
  // and delete -- which is also the rule for a server that does not say.
  const report = chat.kind === "report"
  const can = (what) => (Array.isArray(chat.controls) ? chat.controls.includes(what) : !report || what === "rename" || what === "delete")
  const items = []
  if (can("rename")) items.push({ label: t("Rename…"), run: () => renameChat(chat) })
  if (!chat.archived) {
    if (can("pin")) items.push({ label: chat.pinned ? t("Unpin chat") : t("Pin chat"), run: () => setChat(chat, { pinned: !chat.pinned }) })
    if (can("folder")) items.push({ label: t("Move to folder…"), run: () => moveMenu(anchor, chat) })
  }
  if (!chat.archived && !report) items.push({ label: t("Tools and skills…"), run: () => scopePopover(anchor, chat) })
  if (chat.kind === "agent" && chat.device_session_id) items.push({ label: t("Continue in a terminal…"), run: () => continueInTerminal(chat) })
  // On the web a report's conversation is under its report.
  const of = reportOf(chat)
  if (base && (!report || of?.id)) items.push({ label: t("Open in the web interface"), run: () => openLink(report ? `${base}/reports/${encodeURIComponent(of.id)}` : `${base}/chat/${encodeURIComponent(chat.id)}`) })
  const last = []
  if (can("archive")) last.push(chat.archived ? { label: t("Restore chat"), run: () => unarchiveChat(chat) } : { label: t("Archive chat"), run: () => archiveChat(chat) })
  if (mayDelete && can("delete")) last.push({ label: t("Delete chat"), danger: true, run: () => deleteChat(chat) })
  if (last.length) items.push(null, ...last)
  menu(anchor, items)
}

/**
 * Continue an agent chat in a terminal: the CLI's own session on the device it works on
 * (`device_session_id`), opened with `lembas -s <id>` in the chat's folder. Shown to copy rather
 * than run: a terminal is not something every desktop opens the same way, and the command is the
 * person's to run where they want it. On this computer the first word is the CLI as it is
 * started here (`lembas` on PATH, else the app's own copy by its path).
 */
export async function continueInTerminal(chat) {
  const session = String(chat.device_session_id || "")
  if (!/^[A-Za-z0-9_-]+$/.test(session)) return
  const here = onThisComputer(chat)
  let word = "lembas"
  if (here) word = await invoke("terminal_word").catch(() => "lembas")
  const dir = chat.device?.directory || ""
  const quoted = /^[A-Za-z0-9/._+:@%=-]+$/.test(dir) ? dir : `'${dir.replace(/'/g, "'\\''")}'`
  const code = `${dir ? `cd ${quoted} && ` : ""}${word} -s ${session}`
  await showLine({
    title: t("Continue in a terminal"),
    text: here
      ? t("Run this in a terminal: the agent's session goes on there, in this chat's folder, and the chat keeps it.")
      : t("Run this in a terminal on the computer this chat works on: the agent's session goes on there, and the chat keeps it."),
    code,
    copy: t("Copy"),
    copied: t("Copied"),
    close: t("Close"),
  })
}

/** Where a chat can go: no folder, any of the account's, or a new one. */
function moveMenu(anchor, chat) {
  const here = chat.folder_id || ""
  menu(anchor, [
    { label: t("No folder"), checked: !here, run: () => here && setChat(chat, { folder_id: null }) },
    ...folderTree().map(({ folder, depth }) => ({ label: `${"\u2003".repeat(depth)}${folder.name}`, checked: folder.id === here, run: () => folder.id !== here && setChat(chat, { folder_id: folder.id }) })),
    null,
    {
      label: t("New folder…"),
      run: async () => {
        const id = await newFolder()
        if (id) setChat(chat, { folder_id: id })
      },
    },
  ])
}

/** A change to a chat from its menu (pinned, its folder): the list drawn again from the server. */
async function setChat(chat, body) {
  try {
    const r = await patch(`/chats/${encodeURIComponent(chat.id)}`, body)
    if (open?.chat?.id === chat.id && r?.chat) open.chat = r.chat
    ctx.changed(r?.chat, true)
  } catch (err) {
    alertIn(why(err))
  }
}

async function renameChat(chat) {
  const title = await ask({ title: t("Rename chat"), value: chat.title || "", ok: t("Rename"), cancel: t("Cancel") })
  if (!title || title === chat.title) return
  try {
    const r = await patch(`/chats/${encodeURIComponent(chat.id)}`, { title })
    if (open?.chat?.id === chat.id) {
      open.chat = r.chat
      setTitle(r.chat.title)
    }
    ctx.changed(r.chat, true)
  } catch (err) {
    alertIn(why(err))
  }
}

async function archiveChat(chat) {
  try {
    await patch(`/chats/${encodeURIComponent(chat.id)}`, { archived: true })
    ctx.gone(chat)
  } catch (err) {
    alertIn(why(err))
  }
}

/** An archived chat, open or in its page's menu, back into the sidebar. */
async function unarchiveChat(chat) {
  if (!(await unarchive(chat))) return
  if (open?.chat?.id === chat.id) {
    open.chat = { ...open.chat, archived: false }
    renderHead(open.chat)
  }
}

async function deleteChat(chat) {
  const yes = await ask({
    title: t("Delete this chat?"),
    text: t("“%(title)s” is deleted on the server, with its messages and files. This cannot be undone.", { title: chat.title || t("New chat") }),
    ok: t("Delete"),
    cancel: t("Cancel"),
    danger: true,
  })
  if (!yes) return
  try {
    await del(`/chats/${encodeURIComponent(chat.id)}`)
    // A report's conversation: back to the report it continued.
    if (chat.kind === "report") return ctx.nav?.reports?.(reportOf(chat)?.id || "")
    ctx.gone(chat)
  } catch (err) {
    alertIn(why(err))
  }
}

function modeName(m) {
  return { manual: "Manual", edit: "Edit", auto: "Auto", plan: "Plan" }[m] || m
}

let noteTimer = 0

/** A line above the composer: something that went wrong (it stays), or `info` (it goes by itself). */
export function alertIn(text, info = false) {
  const box = $("thread-note")
  clearTimeout(noteTimer)
  box.textContent = text
  box.hidden = !text
  box.classList.toggle("is-error", !info)
  box.classList.toggle("is-info", info)
  if (text && info) noteTimer = setTimeout(() => box.classList.contains("is-info") && alertIn(""), 6000)
}
const note = (text) => alertIn(text, true)

/** Which reading of a chat is the latest: an older one's answer, or its failure, is dropped. */
let reads = 0

/** The message a row shows, as it was drawn from. */
const shownAs = new WeakMap()

/** A row was drawn from this: the message as the server sent it. A chat read again keeps the rows that still say the same. */
const drawnFrom = new WeakMap()

/** The chat as it is now, for a row drawn when it was another object: what a press in a kept row acts on. */
const nowOf = (chat) => (chat?.id && open?.chat?.id === chat.id ? open.chat : chat)

/**
 * What a row is drawn from: the message as the server sent it, and what else its drawing looks
 * at -- where the chat works (a shown file is read from this computer or from the server), and
 * whether what it answers is a turn whose reply may have been lost (`unrecorded`). A row is
 * kept only while all of that is the same.
 */
function drawnOf(m, chat, before) {
  const where = [chat?.id || "", chat?.kind || "", chat?.device?.token_id || "", chat?.device?.directory || "", onThisComputer(chat)]
  return `${JSON.stringify(m)}\n${JSON.stringify(where)}\n${maybeLost(before) ? "lost" : ""}`
}

/** A message's row, as the server sent the message; `before` is the message it follows (what a reply answers). */
function row(m, chat, last = null, before = null) {
  const el = m.role === "user" ? userMessage(m) : assistantMessage(m, chat, last, before)
  drawnFrom.set(el, drawnOf(m, chat, before))
  shownAs.set(el, m)
  return el
}

/** Open a chat by id: its newest page, and the reply being written, if one is. */
export function openChat(id, quiet = false) {
  const mine = read(id, quiet)
  reading = mine
  const over = () => reading === mine && (reading = null)
  mine.then(over, over)
  return mine
}

/** What the header and the chips are drawn from: the chat, without what changes with every reply. */
const headOf = (chat) => JSON.stringify({ ...chat, unread: null, running: null, updated_at: null })

async function read(id, quiet) {
  const mine = ++reads
  const began = own.get(id) || 0
  // The chat that is open, read again (a reply's stream ended, a message was edited, the summary
  // was made): what is on the screen stays there until the answer has come -- the thread, the
  // cards waiting for an answer, the chat itself as `open` has it, the reply being followed --
  // and the thread stays where the person has it. Cleared first, it shrank to one line and stood
  // at its top. Only a chat read whole counts: while its first reading is on its way, a second
  // is a first one too.
  const again = open?.chat?.id === id && !!open.chat.kind && !!$("messages").querySelector(".msg")
  // Read again for something nobody at the window did (`quiet`: a frame of the events stream,
  // that stream opened anew, a reply's stream ended): only what the answer says has changed is
  // changed. What the person has open stays open -- a chip's menu or panel, the composer's
  // menu, a line that says what went wrong, a page of an answer in its frame.
  const calm = again && quiet
  // Another chat: where the person was reading this one is kept for when they come back to it.
  if (open?.chat?.id !== id) leavePlace()
  if (!again && open?.chat?.id !== id) lastLive = null
  const was = again && lastLive?.chat?.id === id ? lastLive : null
  if (open?.chat?.id !== id) discard()
  // Another chat: the cards of what this one made, their frames and their jobs' timers go.
  if (open?.chat?.id !== id) forgetMedia()
  if (open?.chat?.id !== id) pythonFor(null)
  if (!again) {
    if (open?.live) open.live.stop()
    open = { chat: { id }, live: null, more: false }
  }
  draft = null
  if (!calm) {
    closePopover()
    closeComposerMenu()
  }
  invoke("set_open_chat", { chat: id })
  showComposer(true)
  $("new-chat").hidden = true
  $("main").dataset.new = "false"
  const list = $("messages")
  if (!again) {
    // What is drawn next is asked of the server afresh: no page of an answer from what was held.
    invoke("pages_clear")
    clear($("composer-chips"))
    renderNotice()
    renderCards({ id }, [])
    alertIn("")
    clear(list).append(h("p", { class: "muted thread__loading", text: t("Loading…") }))
  }
  let r
  try {
    r = await get(`/chats/${encodeURIComponent(id)}`)
  } catch (err) {
    if (mine !== reads || open?.chat?.id !== id) return
    // The chat read again and not had: what is drawn stays -- a card waiting for an answer
    // too -- the chat is what it was, and the error is said beside it: on the reply that was
    // being written, where there is one. A reply still followed goes on; where nobody asked
    // for the reading, nothing is said over it (its end reads the chat again).
    if (again) {
      const follows = open.live && !open.live.done
      if (!follows) setRunning(false)
      renderNotice()
      if (!follows && was?.el.isConnected) was.lost(err)
      else if (!follows || !calm) alertIn(why(err))
      return
    }
    clear(list)
    alertIn(why(err))
    return
  }
  if (mine !== reads || open?.chat?.id !== id) return
  // The answer is of a chat from before something this window has done to it since (`own`), or
  // from the middle of it: a message whose answer has come and is drawn, with its reply being
  // followed, is not in it -- or is, and its own answer would draw it a second time. Nothing of
  // such an answer is drawn: once what is on its way has been answered, the chat is asked again.
  if ((own.get(id) || 0) !== began || asksFor(id).length) {
    while (asksFor(id).length) {
      await Promise.allSettled(asksFor(id))
      await null
    }
    if (mine !== reads || open?.chat?.id !== id) return
    return read(id, quiet)
  }
  // What they look at, before anything of the answer is drawn (the head and the dock may take another size too).
  mark()
  const same = calm && headOf(open.chat) === headOf(r.chat)
  open.chat = r.chat
  // This window is the chat's page for the `python` tool (a chat on the server, Python on there).
  pythonFor(r.chat)
  watchActivity(r.chat)
  // (The header and the chips are drawn from the chat: the same chat, they stay the elements they are.)
  if (!same) {
    renderHead(r.chat)
    renderChips()
    renderNotice()
  }
  const seed = seedOf(r.chat, r.messages, r.more)
  // A report's conversation opens with a line the server wrote in the person's place: not shown.
  const shown = r.messages.filter((m) => m.id !== r.live && m.id !== seed)
  // Read again with earlier pages drawn above the newest one: they stay, and what is looked at
  // anew begins at the newest page's first message. Where that message is not on the screen (the
  // summary replaced the messages), the thread is the newest page alone, as when it is opened.
  const first = again && shown[0] ? list.querySelector(`.msg[data-id="${CSS.escape(shown[0].id)}"]`) : null
  const above = first?.previousElementSibling || null
  if (!again) clear(list)
  // The reply followed now, where the answer says it is still the one being written: it goes
  // on as it is -- the same row, the same stream. (A reading is never drawn from before this
  // window's last word, so a reply the answer does not name is one the server no longer writes.)
  const live = again && open.live && !open.live.done && open.live.el.parentElement === list ? open.live : null
  const follows = !!live && live.id === r.live
  // A chat read again is not drawn again: a row whose message the server sends as it sent it
  // before stays as it is -- the same element, with what the person opened in it, its pictures
  // and its players -- and only what changed is drawn anew, what is gone taken away, what is new
  // put in its place. (The reply being written is the stream's: its row is made by `follower`.
  // Where the person asked for the reading, a row with a page of an answer in it is drawn anew
  // all the same: what was held of the pages is let go below, and each is asked of the server
  // afresh -- its box has one height, so nothing moves for it.)
  const have = new Map()
  for (let el = above ? first : list.firstElementChild; el; el = el.nextElementSibling) if (el.matches(".msg[data-id]:not(.is-live)")) have.set(el.dataset.id, el)
  const rows = shown.map((m, i) => {
    const el = have.get(m.id)
    return el && (calm || !el.querySelector(".hpage")) && drawnFrom.get(el) === drawnOf(m, r.chat, shown[i - 1]) ? el : row(m, r.chat, null, shown[i - 1])
  })
  const stay = new Set(rows)
  if (follows) stay.add(live.el)
  // (The way to the earlier messages stays the button it is.)
  let before = above
  const button = !above && r.more ? (calm && list.firstElementChild?.matches(".thread__earlier") ? list.firstElementChild : earlier()) : null
  if (button) stay.add(button)
  for (let el = above ? first : list.firstElementChild, next; el; el = next) {
    next = el.nextElementSibling
    if (!stay.has(el)) el.remove()
  }
  if (!above) {
    if (button) {
      if (list.firstElementChild !== button) list.prepend(button)
      before = button
    }
    open.more = r.more
  }
  for (const el of rows) {
    // (The reply being written is not one of the rows: a row that stands behind it stands where
    // it should, and is not moved -- moved, it lost the focus and anything playing in it.)
    let at = before ? before.nextSibling : list.firstChild
    if (follows && at === live.el) at = at.nextSibling
    if (at !== el) list.insertBefore(el, at)
    before = el
  }
  // The reply being written stands where the server has it: before a message queued behind it.
  const at = r.live ? r.messages.findIndex((m) => m.id === r.live) : -1
  const behind = at < 0 ? null : rows[shown.indexOf(r.messages.slice(at + 1).find((m) => m.id !== seed))] || null
  if (again) {
    if (!calm) {
      invoke("pages_clear")
      alertIn("")
    }
    // The cards are the stream's to say (its `ask` frame); with no reply being written, none waits.
    if (!r.live) renderCards(r.chat, [])
  }
  ctx.opened(r.chat)
  if (follows) {
    live.chat = r.chat
    if (live.el.nextElementSibling !== behind) list.insertBefore(live.el, behind)
    setRunning(true)
  } else {
    if (open.live) open.live.stop()
    open.live = null
    if (r.live) follower(r.chat, r.live, was, behind)
    else setRunning(false)
  }
  // A chat opened is at its end and followed (what the reply's first frames bring included) --
  // or where the person left it; one read again is where it was: what was at the top of the
  // window is there again, and where that message is gone, the thread is at its end.
  if (!again) arrive(id)
  else if (!following && !(held && found(held))) toBottom()
  else settle()
  // (Read for a reply nobody here asked for, the chat takes the focus from nothing the person is in: a terminal, a field.)
  if (!quiet || !document.activeElement || document.activeElement === document.body) $("composer-text").focus({ preventScroll: true })
}

function earlier() {
  return h("button", {
    type: "button",
    class: "btn btn--sm thread__earlier",
    text: t("Earlier messages"),
    onclick: async (e) => {
      const first = $("messages").querySelector(".msg")?.dataset.id
      if (!first || !open) return
      e.target.disabled = true
      try {
        const r = await get(`/chats/${encodeURIComponent(open.chat.id)}/messages?before=${encodeURIComponent(first)}`)
        // Asked for at the thread's top, the person is not at its end any more: what they look
        // at -- the first message there was -- stays where it is, the earlier ones above it.
        mark()
        following = false
        held = placeOf()
        const frag = document.createDocumentFragment()
        if (r.more) frag.append(earlier())
        const seed = seedOf(open.chat, r.messages, r.more)
        r.messages.forEach((m, i) => m.id !== seed && frag.append(row(m, open.chat, null, r.messages[i - 1])))
        e.target.replaceWith(frag)
        settle()
      } catch (err) {
        e.target.disabled = false
        alertIn(why(err))
      }
    },
  })
}

/**
 * The chat that is open, read again from the server -- the one way it is: a reply's stream that
 * ended, a message edited, a generation that woke the chat, the summary made, and whatever else
 * says the chat has something this window did not start. `id` names the chat meant (the open one
 * where none is named); another chat than the open one is nobody's to read. The thread stays
 * where the person has it (see `openChat`).
 */
export function readAgain(id = open?.chat?.id, quiet = false) {
  if (!id || open?.chat?.id !== id) return Promise.resolve()
  return openChat(id, quiet)
}

/**
 * A long generation of this chat ended by itself (media.js saw its job end): the server wakes
 * the chat with a reply nobody here asked for. A server that says its replies as they start
 * (`replyStarted`) says this one too, and the card has nothing to read the chat for. One that
 * does not: read the chat again -- now, and once more a moment later where the server had not
 * yet told the chat -- unless a reply is being followed.
 */
export function mediaJobEnded(job) {
  const id = open?.chat?.id
  if (!id || (job?.chat_id && job.chat_id !== id)) return
  const again = () => open?.chat?.id === id && !open.live && !repliesSaid() && readAgain(id, true)
  again()
  if (job?.told !== true) setTimeout(again, 4000)
}

export function closeChat() {
  leavePlace()
  if (open?.live) open.live.stop()
  forgetMedia()
  lastLive = null
  open = null
  pythonFor(null)
  watchActivity(null)
  invoke("set_open_chat", { chat: null })
}


// --- A new chat ------------------------------------------------------------------------------------

// { kind, device, dir, mode, model, effort, agents } while a new chat is being written; and how
// its model came to be: `picked` (the person chose it here), `effortPicked` (its effort too),
// `from` ("directory": the folder's usual model), `asked` (the computer and folder it was last
// asked for), `startModel` (the folder's model as the server described it, where the account's
// list does not have it).
let draft = null
let lastKind = "agent"

/** The kind a new chat starts as: the last one chosen (an agent chat, at first). */
export function draftKind() {
  return draft?.kind || lastKind
}

/** `/models` was read again: a new chat being written is drawn with what it says now. */
export function modelsChanged() {
  if (!draft) return
  const models = ctx.models()
  // (A folder's model the account's list does not have is the server's to say: asked again.)
  if (!findModel(models, draft.model)) {
    const start = models.find((m) => m.default) || models[0]
    draft.model = modelKey(start)
    draft.effort = levelsOf(start).start
    // The model is not the person's pick any more, and the folder is asked again.
    draft.picked = false
    draft.effortPicked = false
    draft.from = ""
    draft.startModel = null
    draft.asked = ""
  }
  renderChips()
}

/** The greeting of a new chat, and the choice of what it is. */
function renderHello() {
  const box = $("new-chat")
  if (!draft) return
  const me = ctx.me()
  const first = String(me?.name || "").trim().split(/\s+/)[0]
  const kind = draft.kind
  const s = ctx.status()
  const server = (() => {
    try {
      return new URL(s?.server || "").host
    } catch {
      return ""
    }
  })()
  const tab = (k, ico, label) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        class: "kind__tab",
        "aria-selected": String(kind === k),
        onclick: () => {
          if (draft.kind === k) return
          draft.kind = lastKind = k
          renderHello()
          renderChips()
          renderNotice()
          ctx.drafted?.(k)
          $("composer-text").focus()
        },
      },
      icon(ico),
      h("span", { text: label }),
    )
  box.replaceChildren(
    h("img", { class: "hello__mark", src: "logo-mark.svg", alt: "", width: "40", height: "40" }),
    h("h2", { class: "hello__title", text: first ? t("Hello, %(name)s", { name: first }) : t("Hello") }),
    h(
      "p",
      { class: "hello__sub" },
      kind === "agent" && !draftHere()
        ? t("An agent chat works in a folder on %(device)s, through the LLeMbas agent there.", { device: deviceOf(draftDevice())?.name || t("Another computer") })
        : kind === "agent"
        ? t("An agent chat works in a folder on this computer, through the agent built into this app.")
        : t("A chat on %(server)s, with your account's models and files.", { server: server || t("Server") }),
    ),
    h("div", { class: "kind", role: "tablist", "aria-label": t("New chat") }, tab("agent", ICONS.terminal, t("Agent")), tab("chat", ICONS.chat, t("Chat"))),
  )
}

/** A new chat in the main view: the page empty, the greeting, and the composer ready. */
export function newChat(kind) {
  closeChat()
  discard()
  closePopover()
  const models = ctx.models()
  const start = models.find((m) => m.default) || models[0]
  lastKind = kind || lastKind
  draft = { kind: lastKind, device: "", dir: "", mode: "edit", model: modelKey(start), effort: levelsOf(start).start, agents: null, picked: false, effortPicked: false, from: "", asked: "", startModel: null }
  clear($("messages"))
  renderCards({ id: "" }, [])
  alertIn("")
  setTitle(t("New chat"))
  clear($("chat-place"))
  clear($("chat-tools"))
  $("main").dataset.new = "true"
  $("new-chat").hidden = false
  renderHello()
  renderChips()
  renderNotice()
  showComposer(true)
  setRunning(false)
  invoke("set_open_chat", { chat: null })
  $("composer-text").focus()
}

/**
 * What the person has in front of them in the workspace, with the message: the open file, where
 * the cursor is, what is selected, the other open files (harness spec 3.11.0, *Editor context in
 * a prompt*: lines from 1, the range inclusive). The agent is told it as data beside the
 * message; nothing is written into the person's words.
 *
 * The server takes it as `editor` in the body of a message and of `POST /chats` (its fixture
 * message_editor.json; this editor tells of no diagnostics) and hands it on to the computer. A
 * server from before the field ignores it. The one place that sends it.
 */
function withEditor(body) {
  const editor = ctx.editor?.()
  if (editor && typeof editor === "object" && Object.keys(editor).length) body.editor = editor
  return body
}

/**
 * The chat for a folder (the workspace's, beside its files): the newest agent chat that works
 * in `dir` on `device` ("" for this computer) where the list has one, else a new one there; for
 * the server's files (`kind: "chat"`) a new chat on the server unless one is open already.
 */
export function chatFor({ kind, device = "", dir = "" }) {
  if (kind !== "agent") {
    if (open?.chat?.kind === "chat" || (draft && draft.kind === "chat")) return Promise.resolve()
    newChat("chat")
    return Promise.resolve()
  }
  const ids = device ? [device] : ctx.thisDevices()
  const same = (c) => c?.kind === "agent" && !!c.device && ids.includes(c.device.token_id) && c.device.directory === dir
  if (same(open?.chat)) return Promise.resolve()
  const found = listed().find(same)
  if (found) return openChat(found.id)
  if (draft && draft.kind === "agent" && draft.dir === dir && (device ? draft.device === device : draftHere())) return Promise.resolve()
  newChat("agent")
  draft.device = device && !ctx.thisDevices().includes(device) ? device : ""
  draft.dir = dir
  renderHello()
  renderChips()
  renderNotice()
  return Promise.resolve()
}

async function createChat(text, attachments) {
  const body = withEditor({ text })
  if (attachments.length) body.attachments = attachments
  // An agent chat names a model only when the person picked one: without it the server starts on
  // the folder's usual model, asking the computer itself -- and has the last word. An effort is
  // sent with a model it belongs to, or when it was chosen.
  const named = draft.kind !== "agent" || draft.picked
  if (draft.model && named) body.model = draft.model
  if (typeof draft.effort === "string" && draft.effort && (named || draft.effortPicked)) body.effort = draft.effort
  const agents = draft.agents
  if (agents && (agents.min || agents.max)) body.agents = agents
  if (draft.temporary && draft.kind === "chat") body.temporary = true
  if (draft.kind === "agent") {
    const device = draftDevice()
    if (draftHere()) {
      if (!device || !agentReady(ctx.status())) {
        renderNotice()
        throw { detail: agentState(ctx.status()).sentence }
      }
      if (!draft.dir) throw { detail: t("No folder yet: add one under Settings, Project folders.") }
    } else {
      if (!deviceOf(device)) throw { detail: t("This device is not linked right now.") }
      if (!draft.dir) throw { detail: t("Choose a folder first.") }
    }
    Object.assign(body, { kind: "agent", device, directory: draft.dir, mode: draft.mode || "edit" })
  }
  const r = await asking(post("/chats", draft.kind === "chat" ? takePicture(body) : body))
  pictureSent()
  draft = null
  $("new-chat").hidden = true
  $("main").dataset.new = "false"
  open = { chat: r.chat, live: null, more: false }
  invoke("set_open_chat", { chat: r.chat.id })
  pythonFor(r.chat)
  watchActivity(r.chat)
  renderHead(r.chat)
  renderChips()
  renderNotice()
  clear($("messages"))
  if (r.message) $("messages").append(row(r.message, r.chat))
  ctx.changed(r.chat)
  ctx.opened(r.chat)
  if (r.reply) follower(r.chat, r.reply.id)
}

// --- The composer ------------------------------------------------------------------------------------

/** The person's message, as the server answered it: a row at the thread's end (once: not where it is already drawn). */
function appendSent(m) {
  if (!m || $("messages").querySelector(`:scope > .msg[data-id="${CSS.escape(m.id)}"]`)) return
  $("messages").append(row(m, open.chat))
}

function showComposer(on) {
  $("composer").hidden = !on
}

async function submit() {
  const box = $("composer-text")
  const text = box.value.trim()
  closeComposerMenu()
  // One of the app's own commands, sent with the button rather than Enter: run, never posted.
  const command = commandIn(box.value)
  if (command) {
    box.value = ""
    grow()
    slashCommands().find((c) => c.name === command.name)?.run(command.rest)
    return
  }
  if (sending()) {
    alertIn(t("Wait until the files are sent."))
    return
  }
  const files = readyIds()
  if (!text && !files.length) return
  $("send").disabled = true
  alertIn("")
  try {
    if (draft) await createChat(text, files)
    else if (open?.chat?.id) {
      const id = open.chat.id
      let body = withEditor({ text })
      if (files.length) body.attachments = files
      if (open.chat.kind === "chat") body = takePicture(body)
      const r = await asking(post(`/chats/${encodeURIComponent(id)}/messages`, body), id)
      pictureSent()
      // The chat was left while the message was on its way: it is that chat's, and nothing of
      // it is drawn into this one. What was sent is not left in the box to be sent again.
      if (open?.chat?.id !== id) {
        if (box.value.trim() === text) {
          box.value = ""
          grow()
        }
        ctx.changed()
        return
      }
      appendSent(r.message)
      if (r.reply) follower(open.chat, r.reply.id)
    } else return
    sent()
    box.value = ""
    grow()
    toBottom()
  } catch (err) {
    alertIn(why(err))
  } finally {
    $("send").disabled = false
    setRunning(!!open?.live)
  }
}

// --- The composer's commands: the web's set, each wired to what this app has ------------------------
//
// `when` says whether a command makes sense now; one that does not is not a command at all -- it
// is neither listed nor taken, and what was typed is sent as the message it is. `run(rest)` gets
// what follows the name. The device's own commands (an agent chat) are slash.js's: they are
// sent as the literal message.

const chatId = () => (draft ? "" : open?.chat?.id || "")
const isAgent = () => (draft ? draft.kind === "agent" : open?.chat?.kind === "agent")
const chatModel = () => {
  if (draft) return findModel(open?.models || [], draft.model) || findModel(ctx.models(), draft.model) || (draft.model ? { id: draft.model, name: draft.model, efforts: [] } : null)
  const chat = open?.chat
  return modelFor(open?.models || [], chat) || modelFor(ctx.models(), chat) || (chat?.model ? { id: chat.model, name: chat.model, efforts: [] } : null)
}

async function saveChat(body, done) {
  const chat = open?.chat
  if (!chat?.id) return
  try {
    const r = await asking(patch(`/chats/${encodeURIComponent(chat.id)}`, body), chat.id)
    if (open?.chat?.id === chat.id && r?.chat) {
      open.chat = r.chat
      setTitle(r.chat.title)
      renderChips()
    }
    ctx.changed(r?.chat, true)
    if (done) note(done)
  } catch (err) {
    alertIn(why(err))
  }
}

function setEffort(rest) {
  const model = chatModel()
  const { levels, control } = levelsOf(model)
  if (!model || control === "none") return alertIn(t("This model offers no choice of effort. An administrator sets what it takes on the model's page."))
  const current = draft ? draft.effort : open?.chat?.effort || levelsOf(model).start
  let wanted = rest.trim().toLowerCase()
  const listed = levels.join(", ")
  if (!wanted) return note(t("Effort is %(level)s. /effort %(levels)s.", { level: current, levels: listed }))
  // Words fingers will type: "none" is off, and "on" the first level that is not off.
  if (wanted === "none") wanted = "off"
  else if (wanted === "on") wanted = levels.find((l) => l !== "off") || wanted
  if (!levels.includes(wanted)) return alertIn(t("“%(level)s” is not a level this model offers. Try %(levels)s.", { level: wanted, levels: listed }))
  const said = wanted === "off" ? t("Thinking switched off.") : t("Effort set to %(level)s.", { level: wanted })
  if (draft) {
    draft.effort = wanted
    draft.effortPicked = true
    renderChips()
    note(said)
  } else saveChat({ effort: wanted }, said)
}

function setMode(rest) {
  const wanted = rest.trim().toLowerCase()
  if (!wanted) return note(t("Modes: manual, edit, auto, plan."))
  if (!MODES.includes(wanted)) return alertIn(t("“%(mode)s” is not a mode.", { mode: wanted }))
  const said = t("Mode set to %(mode)s.", { mode: modeName(wanted) })
  if (draft) {
    draft.mode = wanted
    renderChips()
    note(said)
  } else saveChat({ mode: wanted }, said)
}

async function compactNow() {
  const id = chatId()
  if (!id) return
  const yes = await ask({
    title: t("Compact this chat"),
    text: t("Summarise everything before the last reply? The messages stay in the transcript; they just stop being sent to the model."),
    ok: t("Compact"),
    cancel: t("Cancel"),
  })
  if (!yes) return
  note(t("Summarising the earlier messages…"))
  try {
    await post(`/chats/${encodeURIComponent(id)}/compact`)
    alertIn("")
    readAgain(id)
    activityChanged()
  } catch (err) {
    alertIn(why(err))
  }
}

async function continueReply() {
  const id = chatId()
  if (!id || !$("messages").querySelector(".msg--assistant")) return note(t("There is no reply to continue yet."))
  try {
    const r = await asking(post(`/chats/${encodeURIComponent(id)}/continue`), id)
    if (openChatId() !== id) return
    appendSent(r.message)
    if (r.reply) follower(open.chat, r.reply.id)
    toBottom()
  } catch (err) {
    alertIn(why(err))
  }
}

function drawPicture(rest) {
  const wanted = rest.trim()
  if (!wanted) return note(t("Say what to draw: /image a red bicycle in the rain."))
  wantPicture = true
  $("composer-text").value = wanted
  submit()
}

function themeNames() {
  const offered = accountThemes()
  return offered ? offered.map((x) => (typeof x === "string" ? x : x.id || x.name || x.value)).filter(Boolean) : ["moria", "shire"]
}

async function setTheme(rest) {
  const names = themeNames()
  const wanted = rest.trim().toLowerCase()
  const now = document.documentElement.dataset.theme
  // A name the server offers, else the other of the two looks.
  const next = names.includes(wanted) ? wanted : names[(names.indexOf(accountThemes() ? accountTheme() : now) + 1) % names.length]
  try {
    await chooseTheme(next)
  } catch (err) {
    alertIn(why(err))
  }
}

/** Commands and keyboard shortcuts, as a sheet. Everything in it is text. */
function helpSheet() {
  const row = (a, b) => h("tr", null, h("td", { class: "sheet__key", text: a }), h("td", { text: b }))
  const keys = [
    ["Ctrl + K", t("Search chats, files and commands")],
    ["Ctrl + N", t("New chat")],
    ["Ctrl + B", t("Sidebar")],
    ["Ctrl + ,", t("Settings")],
    ["Enter", t("Send")],
    ["Shift + Enter", t("A new line")],
    ["/", t("Open the command menu")],
    ["@", t("Mention a file, or attach one")],
    ["Esc", t("Close what is open")],
  ]
  const close = h("button", { type: "button", class: "btn btn--primary", text: t("Close") })
  const dlg = h(
    "dialog",
    { class: "dialog dialog--wide", "aria-label": t("Commands and shortcuts") },
    h(
      "div",
      { class: "dialog__body" },
      h("h2", { class: "dialog__title", text: t("Commands and shortcuts") }),
      h("div", { class: "sheet__scroll" }, h("table", { class: "sheet" }, h("tbody", null, commandTable().map((c) => row(`/${c.name}${c.argument ? ` ${c.argument}` : ""}`, c.summary)))), h("h3", { class: "sheet__title", text: t("Keyboard") }), h("table", { class: "sheet" }, h("tbody", null, keys.map(([a, b]) => row(a, b))))),
      h("p", { class: "muted", text: t("A message that starts with a slash but is not a command is sent as written.") }),
      h("div", { class: "dialog__actions" }, close),
    ),
  )
  const done = () => {
    dlg.close()
    dlg.remove()
    $("composer-text").focus()
  }
  close.addEventListener("click", done)
  dlg.addEventListener("cancel", (e) => (e.preventDefault(), done()))
  dlg.addEventListener("click", (e) => e.target === dlg && done())
  document.body.append(dlg)
  dlg.showModal()
  close.focus()
}

function slashCommands() {
  const nav = ctx.nav || {}
  return [
    { name: "help", summary: t("Commands and keyboard shortcuts"), run: helpSheet },
    { name: "usage", summary: t("Tokens and context used by this chat"), when: () => !!chatId(), run: () => showPanel(true) },
    { name: "compact", summary: t("Summarise the earlier turns so they stop costing context"), when: () => !!chatId() && !!$("messages").querySelector(".msg"), run: compactNow },
    { name: "effort", summary: t("How hard a reasoning model should think"), argument: () => levelsOf(chatModel()).levels.join(" | ") || "low | medium | high | off", when: () => !!chatModel(), run: setEffort },
    { name: "mode", summary: t("Approval mode: manual, edit, auto or plan"), argument: "manual | edit | auto | plan", when: isAgent, run: setMode },
    {
      name: "title",
      summary: t("Rename this chat"),
      argument: t("the new title"),
      when: () => !!chatId(),
      run: (rest) => (rest.trim() ? saveChat({ title: rest.trim() }, t("Renamed.")) : note(t("Give it a title: /title Something."))),
    },
    { name: "terminal", summary: t("Show or hide the terminal"), when: () => !!terminalTarget(), run: () => toggleTerminal() },
    { name: "activity", summary: t("Show or hide the activity panel"), when: () => !!chatId(), run: () => showPanel(!panelOpen()) },
    { name: "sidebar", summary: t("Show or hide the sidebar"), when: () => !!nav.sidebar, run: () => nav.sidebar() },
    { name: "theme", summary: t("Switch theme"), argument: () => themeNames().join(" | "), run: setTheme },
    { name: "image", summary: t("Draw a picture"), argument: t("what to draw"), when: () => !isAgent() && picturesOffered() && !open?.chat?.archived, run: drawPicture },
    { name: "new", summary: t("Start a new chat"), when: () => !!nav.startNew, run: () => nav.startNew() },
    {
      name: "temp",
      summary: t("Start a temporary chat that saves nothing"),
      when: () => !!nav.startNew,
      run: () => {
        nav.startNew("chat")
        if (draft) draft.temporary = true
        setTitle(t("Temporary chat"))
        note(t("A temporary chat: nothing of it is kept once it is closed."))
      },
    },
    { name: "continue", summary: t("Carry on from where the reply stopped"), when: () => !!chatId() && !open?.live, run: continueReply },
    { name: "stop", summary: t("Stop the reply being written"), run: () => (open?.live ? $("stop").click() : note(t("Nothing is being written."))) },
    { name: "devices", summary: t("Your devices: the LLeMbas CLI signed in as you"), when: () => !!nav.settings, run: () => nav.settings("agent") },
    { name: "scheduled", summary: t("Your scheduled tasks"), when: () => !!nav.scheduled, run: () => nav.scheduled() },
  ]
}

/** What slash.js needs to know of the page: where the composer writes to, and how to act on it. */
function menuContext() {
  return {
    commands: slashCommands,
    where: () => {
      if (draft) {
        const device = draft.kind === "agent" ? draftDevice() : ""
        return { chat: "", device, cwd: device ? draft.dir || "" : "", deviceName: device ? deviceWord() : "", model: draft.model || "" }
      }
      const chat = open?.chat
      const device = chat?.kind === "agent" ? chat.device?.token_id || "" : ""
      return { chat: chat?.id || "", device, cwd: device ? chat.device.directory || "" : "", deviceName: device ? deviceOf(device)?.name || (onThisComputer(chat) ? t("This computer") : "") : "" }
    },
    send: (text) => {
      $("composer-text").value = text
      submit()
    },
    changed: () => {
      grow()
      if (open?.live) $("send").hidden = !$("composer-text").value.trim()
    },
  }
}

function grow() {
  const box = $("composer-text")
  // Measuring the box takes its height away for a moment, and the thread above it is laid out
  // taller meanwhile: it is put back where it stood.
  mark()
  const th = $("thread")
  const before = th.clientHeight
  box.style.height = "auto"
  const wants = box.scrollHeight
  // (By how much the thread's room was another height while the box was measured: see `explained`.)
  shake(Math.abs(th.clientHeight - before))
  box.style.height = `${Math.min(wants, window.innerHeight * 0.4)}px`
  settle()
}

export function initChat(context) {
  ctx = context
  $("send").replaceChildren(icon(ICONS.send))
  $("stop").replaceChildren(icon(ICONS.stop))
  $("composer").addEventListener("submit", (e) => {
    e.preventDefault()
    submit()
  })
  $("composer-text").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      submit()
    }
  })
  $("composer-text").addEventListener("input", () => {
    grow()
    if (open?.live) $("send").hidden = !$("composer-text").value.trim()
  })
  $("stop").addEventListener("click", async () => {
    const live = open?.live
    if (!live) return
    try {
      await api("POST", `/chats/${encodeURIComponent(live.chat.id)}/messages/${encodeURIComponent(live.id)}/stop`)
    } catch (err) {
      alertIn(why(err))
    }
  })
  onAgentChange(renderNotice)
  initSlash(menuContext())
  initHead()
  initFollowing()
  showComposer(false)
}
