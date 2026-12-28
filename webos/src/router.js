import { focusEl, popLayer, pushLayer, restoreFocus, topLayer } from './nav.js'
import { exitApp } from './platform.js'

const $ = (sel, root = document) => root.querySelector(sel)

const stack = []
const tabs = new Map()
let factories = {}
let currentTab = null

const host = () => $('#screens')
const topbar = () => $('#topbar')

export function initRouter(make, first = 'home') {
  factories = make
  for (const b of topbar().querySelectorAll('[data-tab]')) {
    b.addEventListener('click', () => showTab(b.dataset.tab))
  }
  showTab(first, { focusTab: false })
}

function layerFor(screen, root) {
  return {
    root,
    initial: () => screen.initial?.() ?? null,
    onKey: (k, e) => Boolean(screen.onKey?.(k, e)),
    onBack: () => {
      if (!screen.onBack?.()) back()
    },
    onEdge: (dir) => screen.onEdge?.(dir),
  }
}

function paintTopbar() {
  const bar = topbar()
  const onTab = stack.length === 1
  bar.hidden = !onTab
  bar.classList.toggle('over', currentTab === 'home')
  for (const b of bar.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === currentTab)
}

export function showTab(name, { focusTab = true } = {}) {
  while (stack.length > 1) closeTop()
  const before = stack.pop()
  if (before) {
    popLayer(before.layer, { restore: false })
    before.screen.el.hidden = true
    before.screen.onHide?.()
  }
  let screen = tabs.get(name)
  if (!screen) {
    screen = factories[name]()
    tabs.set(name, screen)
    screen.el.classList.add('tab')
    for (const box of [screen.el, ...screen.el.querySelectorAll('[data-scroll="y"]')]) {
      if (box.dataset.scroll === 'y') box.dataset.pad = '150'
    }
    host().append(screen.el)
  }
  currentTab = name
  screen.el.hidden = false
  const layer = pushLayer(layerFor(screen, $('#app')))
  stack.push({ screen, layer })
  paintTopbar()
  screen.onShow?.()
  const tabBtn = topbar().querySelector(`[data-tab="${name}"]`)
  if (focusTab) focusEl(tabBtn)
  else restoreFocus()
}

export const tab = () => currentTab
export const tabScreen = (name) => tabs.get(name) ?? null
export const current = () => stack[stack.length - 1]?.screen ?? null

export function open(screen) {
  const prev = stack[stack.length - 1]
  if (prev) {
    prev.screen.el.hidden = true
    prev.screen.onHide?.()
  }
  host().append(screen.el)
  const layer = pushLayer(layerFor(screen, screen.el))
  stack.push({ screen, layer })
  paintTopbar()
  screen.onShow?.()
  restoreFocus()
  return screen
}

function closeTop() {
  const top = stack.pop()
  popLayer(top.layer, { restore: false })
  top.screen.destroy?.()
  top.screen.el.remove()
}

export function back() {
  if (stack.length > 1) {
    closeTop()
    const cur = stack[stack.length - 1]
    cur.screen.el.hidden = false
    paintTopbar()
    cur.screen.onShow?.()
    restoreFocus()
    return
  }
  if (currentTab !== 'home') {
    showTab('home')
    return
  }
  const home = stack[0]?.screen
  const homeBtn = topbar().querySelector('[data-tab="home"]')
  if (document.activeElement !== homeBtn) {
    home?.toTop?.()
    focusEl(homeBtn)
    return
  }
  exitApp()
}

export function close(screen) {
  if (current() === screen) back()
}

export const activeLayer = topLayer
