import { LiveChat } from './live.js'
import { fetchPinned } from './pinned.js'
import { fetchHypeTrain, hypeFromGQL, hypeFromHermes, hypeView, mergeHype } from './hype.js'
import { copyBotCommand, showBotCommands } from './botcmds.js'
import { VodChat } from './vod.js'
import { ConnectLive } from './connect-live.js'
import { badgeInfo, parseBadgeTag } from './badges.js'
import { emoteCatalog, findEmote, ownEmoteGroups, suggestEmotes } from './emotes.js'
import { plainText, resolveWords, systemMessage } from './message.js'
import { banUser, clipSlugFrom, deleteChatMessage, getChannelVips, getChatters, getUserId, gql, hasModScopes, unbanUser } from '../api.js'
import { lang, t } from '../i18n.js'
import { $, debounce, esc, formatClock, icon, isIOS, toast } from '../util.js'

const DROPS_QUERY = `query($l: String!) { user(login: $l) { channel { viewerDropCampaigns {
  id name endAt detailsURL game { displayName }
  timeBasedDrops { name requiredMinutesWatched benefitEdges { benefit { name imageAssetURL } } }
} } } }`
const DROPS_DISMISSED = 'tu_drops_dismissed'

function dismissedDrops() {
  try {
    return JSON.parse(localStorage.getItem(DROPS_DISMISSED) || '[]')
  } catch {
    return []
  }
}

function pickCampaign(list) {
  const gone = new Set(dismissedDrops())
  for (const c of list ?? []) {
    if (!c?.id || gone.has(c.id)) continue
    const end = Date.parse(c.endAt)
    if (Number.isFinite(end) && end < Date.now()) continue
    const drops = (c.timeBasedDrops ?? []).slice().sort((a, b) => (a.requiredMinutesWatched ?? 0) - (b.requiredMinutesWatched ?? 0))
    const first = drops[0]
    const benefit = first?.benefitEdges?.[0]?.benefit
    return {
      id: c.id,
      name: c.name ?? '',
      game: c.game?.displayName ?? '',
      endsAt: Number.isFinite(end) ? end : null,
      details: /^https:\/\//.test(c.detailsURL ?? '') ? c.detailsURL : '',
      reward: benefit?.name ?? first?.name ?? '',
      image: /^https:\/\//.test(benefit?.imageAssetURL ?? '') ? benefit.imageAssetURL : '',
      minutes: first?.requiredMinutesWatched ?? 0,
      more: Math.max(0, drops.length - 1),
    }
  }
  return null
}

function largeEmote(url, source) {
  if (source === 'twitch') return url.replace('/2.0', '/3.0')
  if (source === 'bttv') return url.replace(/\/2x$/, '/3x')
  if (source === '7tv') return url.replace('/2x.webp', '/4x.webp')
  return url
}

const EMOTE_PAGES = {
  bttv: ['BetterTTV', (id) => `https://betterttv.com/emotes/${id}`],
  ffz: ['FrankerFaceZ', (id) => `https://www.frankerfacez.com/emoticon/${id}`],
  '7tv': ['7TV', (id) => `https://7tv.app/emotes/${id}`],
}

const EMOTE_INFO_QUERY = `query($id: ID!) { emote(id: $id) { id token type subscriptionTier
  owner { id login displayName profileImageURL(width: 70) stream { id } subscriptionProducts { tier emotes { id token } } } } }`
const emoteInfoCache = new Map()
const EMOTE_INFO_TTL = 5 * 60_000
const EMOTE_INFO_MAX = 100

async function twitchEmoteInfo(id) {
  const hit = emoteInfoCache.get(id)
  if (hit && Date.now() - hit.at < EMOTE_INFO_TTL) return hit.info
  const data = await gql(EMOTE_INFO_QUERY, { id }).catch(() => null)
  if (!data) {
    const old = hit?.info
    return old?.owner ? { ...old, owner: { ...old.owner, stream: null } } : (old ?? null)
  }
  const info = data.emote ?? null
  emoteInfoCache.delete(id)
  emoteInfoCache.set(id, { info, at: Date.now() })
  if (emoteInfoCache.size > EMOTE_INFO_MAX) emoteInfoCache.delete(emoteInfoCache.keys().next().value)
  return info
}

function durationLabel(min) {
  const [n, unit] =
    min >= 1440 && min % 1440 === 0 ? [min / 1440, 'day'] : min >= 60 && min % 60 === 0 ? [min / 60, 'hour'] : [min, 'minute']
  try {
    return new Intl.NumberFormat(lang(), { style: 'unit', unit, unitDisplay: 'short' }).format(n)
  } catch {
    return `${min} min`
  }
}

function secondsLabel(total) {
  const units = [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ]
  const first = units.findIndex(([, n]) => total >= n)
  const parts = []
  for (const [unit, n] of units.slice(Math.max(0, first), Math.max(0, first) + 2)) {
    const v = Math.floor(total / n) % (unit === 'day' ? Infinity : unit === 'hour' ? 24 : 60)
    if (!v) continue
    try {
      parts.push(new Intl.NumberFormat(lang(), { style: 'unit', unit, unitDisplay: 'short' }).format(v))
    } catch {
      parts.push(`${v} ${unit[0]}`)
    }
  }
  return parts.join(' ') || `${Math.round(total)} s`
}

const RULES_KEY = 'tu_chat_rules'
const rulesMem = new Map()
function rulesAccepted(channel, rules) {
  const text = rules.join('\n')
  if (rulesMem.get(channel) === text) return true
  try {
    return (JSON.parse(localStorage.getItem(RULES_KEY) || '{}') || {})[channel] === text
  } catch {
    return false
  }
}
function acceptRules(channel, rules) {
  const text = rules.join('\n')
  rulesMem.set(channel, text)
  try {
    const all = JSON.parse(localStorage.getItem(RULES_KEY) || '{}') || {}
    all[channel] = text
    localStorage.setItem(RULES_KEY, JSON.stringify(all))
  } catch {}
}

// Safari can keep every decoded frame of animated emotes on the page, which crashes the tab
const MAX_NODES = isIOS ? 150 : 300
const MAX_GIFS = isIOS ? 6 : 20
// a hidden page draws no frames, so its queues must be bounded
const QUEUE_MAX = MAX_NODES * 5
const PAST_MAX = isIOS ? 3000 : 10_000
const RECENT_MAX = 800
const DELAYED_MAX = MAX_NODES * 10
const CHATTERS_MAX = 5000
const USERS_SHOWN = 300
const TIMEOUTS = [60, 600, 3600, 86400]
const MOD_BADGE = /(^|,)(broadcaster|lead_moderator|moderator)\//

const SYNC_MARGIN = 2
const SYNC_MAX = 60
const SYNC_RISE = 0.5
const SYNC_FALL = 1.5

function smoothDelay(cur, want, dt) {
  const k = 1 - Math.exp(-Math.max(0, dt) / (want > cur ? SYNC_RISE : SYNC_FALL))
  return cur + (want - cur) * k
}

function syncTarget(playerDelay) {
  return playerDelay > 0 ? Math.min(SYNC_MAX, Math.max(0, playerDelay - SYNC_MARGIN)) : 0
}

export const KNOWN_BOTS = new Set([
  'nightbot',
  'streamelements',
  'moobot',
  'fossabot',
  'streamlabs',
  'wizebot',
  'soundalerts',
  'sery_bot',
  'botisimo',
  'own3d',
  'kofistreambot',
  'pokemoncommunitygame',
  'deepbot',
  'coebot',
  'phantombot',
  'creatisbot',
  'blerp',
])

function formatPoints(n) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)
}

const PRED_COLORS = { BLUE: '#387aff', PINK: '#f5009b' }

function predFromHermes(ev) {
  if (!ev?.id) return null
  const created = Date.parse(ev.created_at)
  return {
    id: ev.id,
    title: ev.title ?? '',
    status: ev.status,
    endsAt: Number.isFinite(created) && ev.prediction_window_seconds ? created + ev.prediction_window_seconds * 1000 : null,
    winnerId: ev.winning_outcome_id ?? null,
    outcomes: (ev.outcomes ?? []).map((o) => ({
      id: o.id,
      title: o.title ?? '',
      color: o.color,
      points: o.total_points ?? 0,
      users: o.total_users ?? 0,
    })),
  }
}

const DEVICE_12H = (() => {
  try {
    const o = new Intl.DateTimeFormat(navigator.language, { hour: 'numeric' }).resolvedOptions()
    return o.hour12 ?? (o.hourCycle === 'h11' || o.hourCycle === 'h12')
  } catch {
    return false
  }
})()

export function timeLabel(ts, pref = 'auto') {
  const twelve = pref === '12' || (pref !== '24' && DEVICE_12H)
  return new Date(ts).toLocaleTimeString(lang(), { hour: twelve ? 'numeric' : '2-digit', minute: '2-digit', hour12: twelve })
}

// Twitch only notifies the login, not a localized display name
function mentionName(login, displayName) {
  return displayName && displayName.toLowerCase() === login ? displayName : login
}

// \b ignores accented letters, so word edges are checked by hand
let watchedKey = null
let watchedRe = null
function watchedWords(words) {
  const key = words.join('\n')
  if (key !== watchedKey) {
    watchedKey = key
    watchedRe = null
    const parts = words
      .map((w) => w.trim())
      .filter(Boolean)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
    try {
      if (parts.length) watchedRe = new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${parts.join('|')})(?=$|[^\\p{L}\\p{N}_])`, 'u')
    } catch {}
  }
  return watchedRe
}

export const CHAT_ALT_COLORS = ['auto', 'purple', 'blue', 'green', 'orange', 'red']

export const HIDDEN_EMOTES_MAX = 200

export const FAVORITE_EMOTES_MAX = 100

export const validEmoteCode = (x) => typeof x === 'string' && /^\S{1,100}$/.test(x) && !/[\u0000-\u001f\u007f]/.test(x)

let hiddenList = null
let hiddenLen = 0
let hiddenSet = new Set()
function hiddenEmoteSet(list) {
  if (list !== hiddenList || (list?.length ?? 0) !== hiddenLen) {
    hiddenList = list
    hiddenLen = list?.length ?? 0
    hiddenSet = new Set(Array.isArray(list) ? list : [])
  }
  return hiddenSet
}

function watchText(tokens) {
  return tokens
    .map((tk) => (tk.kind === 'emote' ? tk.emote.name : tk.kind === 'mention' ? `@${tk.value}` : tk.kind === 'link' ? '' : tk.value))
    .join(' ')
    .toLowerCase()
}

const copyButton = (m) =>
  `<button class="icon-btn t-copy uc-copy" type="button" data-copy="${esc(plainText(m))}" aria-label="${esc(t('copy_message'))}" title="${esc(t('copy_message'))}">${icon('copy', 15)}${icon('check', 15)}</button>`

export class ChatView {
  constructor(root, o) {
    this.root = root
    this.o = o
    this.client = null
    this.mode = null
    this.messages = []
    this.past = []
    this.pastOf = null
    this.conv = null
    this.queue = []
    this.frame = 0
    this.stick = true
    this.pending = 0
    this.replyTo = null
    this.suggestIndex = 0
    this.suggestions = []
    this.suggestPicked = false
    this.delayed = []
    this.delayTimer = null
    this.syncCur = 0
    this.syncAt = 0
    this.infoSeq = 0
    this.pressedEmote = null
    this.hypeGen = 0
    this.pred = null
    this.chatters = new Map()
    this.helixUsers = null
    this.usersError = null
    this.usersLoading = false
    this.usersSeq = 0
    this.vips = null
    this.modChannelId = null
    this.build()
    this.cx = o.connect ? new ConnectLive(this, { connect: o.connect, isPlaying: o.isPlaying }) : null
  }

  get emoteScope() {
    return this.client?.o?.channelId ?? null
  }
  get badgeScope() {
    return this.channel ?? null
  }

  build() {
    this.root.classList.add('chat')
    this.root.innerHTML = `
      <header class="chat-head">
        <span class="chat-status"></span>
        <span class="cx-points" hidden></span>
        <button class="chat-sync" type="button" hidden></button>
        <button class="pin-chip" type="button" hidden>${icon('pin', 13)}<span data-i18n="pinned_short">${esc(t('pinned_short'))}</span></button>
        <button class="icon-btn sm chat-users-btn" type="button" hidden data-i18n-title="chat_users" title="${esc(t('chat_users'))}">${icon('users', 17)}</button>
        <button class="icon-btn sm chat-cmds-btn" type="button" data-i18n-title="bot_commands" title="${esc(t('bot_commands'))}">${icon('botCommands', 17)}</button>
        <button class="icon-btn sm chat-hide" type="button" data-i18n-title="close">${icon('x', 18)}</button>
      </header>
      <div class="bot-cmds" hidden role="dialog"></div>
      <div class="bot-cmds cx-rewards" hidden role="dialog"></div>
      <div class="bot-cmds chat-users" hidden role="dialog"></div>
      <div class="chat-pinned" hidden role="region"></div>
      <div class="chat-drops" hidden role="region"></div>
      <div class="chat-events"></div>
      <div class="chat-list" role="log" aria-live="off" tabindex="0"></div>
      <button class="chat-resume" type="button" hidden>${icon('arrowDown', 14)}<span></span></button>
      <div class="chat-empty" hidden></div>
      <div class="chat-info" hidden role="dialog"></div>
      <footer class="chat-composer" hidden>
        <div class="chat-suggest" role="listbox" hidden></div>
        <div class="emote-picker" hidden>
          <div class="emote-picker-head">
            <input class="emote-search" type="search" autocomplete="off" data-i18n-ph="emote_search_ph">
            <div class="segmented sm full emote-tabs" role="tablist" hidden></div>
          </div>
          <div class="emote-grid"></div>
        </div>
        <div class="chat-replying" hidden><span></span><button class="icon-btn xs" type="button">${icon('x', 14)}</button></div>
        <div class="chat-rules" hidden role="dialog"></div>
        <div class="chat-modes" hidden></div>
        <div class="chat-input-row">
          <input class="chat-input" type="text" maxlength="500" autocomplete="off" enterkeyhint="send" spellcheck="true">
          <button class="icon-btn sm chat-emote-btn" type="button" data-i18n-title="emotes">${icon('smile', 20)}</button>
          <button class="icon-btn sm chat-send" type="button" aria-label="send">${icon('send', 18)}</button>
        </div>
        <button class="chat-login" type="button" hidden></button>
        <div class="chat-banned" role="status" hidden><span></span><button class="btn sm ghost" type="button"></button></div>
      </footer>
      <div class="user-card" hidden role="dialog"></div>`

    this.el = {
      status: $('.chat-status', this.root),
      list: $('.chat-list', this.root),
      resume: $('.chat-resume', this.root),
      empty: $('.chat-empty', this.root),
      composer: $('.chat-composer', this.root),
      input: $('.chat-input', this.root),
      send: $('.chat-send', this.root),
      emoteBtn: $('.chat-emote-btn', this.root),
      picker: $('.emote-picker', this.root),
      grid: $('.emote-grid', this.root),
      emoteSearch: $('.emote-search', this.root),
      emoteTabs: $('.emote-tabs', this.root),
      suggest: $('.chat-suggest', this.root),
      replying: $('.chat-replying', this.root),
      login: $('.chat-login', this.root),
      banned: $('.chat-banned', this.root),
      card: $('.user-card', this.root),
      inputRow: $('.chat-input-row', this.root),
      modes: $('.chat-modes', this.root),
      rules: $('.chat-rules', this.root),
      pinned: $('.chat-pinned', this.root),
      pinBtn: $('.pin-chip', this.root),
      sync: $('.chat-sync', this.root),
      drops: $('.chat-drops', this.root),
      info: $('.chat-info', this.root),
      events: $('.chat-events', this.root),
      points: $('.cx-points', this.root),
      rewards: $('.cx-rewards', this.root),
      users: $('.chat-users', this.root),
      usersBtn: $('.chat-users-btn', this.root),
    }

    this.el.list.addEventListener('scroll', () => this.onScroll(), { passive: true })
    $('.chat-cmds-btn', this.root).addEventListener('click', () => this.toggleBotCommands())
    this.el.usersBtn.addEventListener('click', () => this.toggleUsers())
    this.el.users.addEventListener('click', (e) => this.onUsersClick(e))
    this.el.users.addEventListener('input', (e) => {
      if (e.target.matches('.cu-search')) this.renderUsers()
    })
    if ('ResizeObserver' in window) {
      new ResizeObserver(() => {
        if (this.stick) this.scrollToBottom()
      }).observe(this.el.list)
      new ResizeObserver(() => {
        this.root.style.setProperty('--composer-h', `${this.el.composer.offsetHeight}px`)
      }).observe(this.el.composer)
    }
    this.el.resume.addEventListener('click', () => this.scrollToBottom(true))
    this.el.list.addEventListener('click', (e) => this.onListClick(e))
    for (const box of [this.el.list, this.el.pinned, this.el.card]) this.pressForInfo(box)
    this.el.info.addEventListener('click', (e) => {
      if (e.target.closest('[data-ci-close]')) {
        this.el.info.hidden = true
        return
      }
      const hide = e.target.closest('[data-ci-hide]')
      if (hide) {
        this.el.info.hidden = true
        this.hideEmote(hide.dataset.ciHide)
        return
      }
      const fav = e.target.closest('[data-ci-fav]')
      if (fav) {
        this.el.info.hidden = true
        this.toggleFavEmote(fav.dataset.ciFav)
        return
      }
      if (e.target.closest('[data-channel]')) {
        if (!(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0)) this.el.info.hidden = true
        return
      }
      const copy = e.target.closest('[data-ci-copy]')
      if (copy) return copyBotCommand(copy.dataset.ciCopy, copy)
      const ins = e.target.closest('[data-ci-insert]')
      if (ins) {
        this.insertText(ins.dataset.ciInsert)
        this.el.info.hidden = true
        this.el.input.focus()
      }
    })
    document.addEventListener('pointerdown', (e) => {
      if (this.el.info.hidden || this.el.info.contains(e.target) || e.target.closest?.('img.emote, img.badge')) return
      this.el.info.hidden = true
    })
    this.el.drops.addEventListener('click', (e) => {
      if (!e.target.closest('[data-drops-close]')) return
      const id = this.el.drops.dataset.id
      try {
        localStorage.setItem(DROPS_DISMISSED, JSON.stringify([...dismissedDrops().filter((x) => x !== id), id].slice(-100)))
      } catch {}
      this.renderDrops(null)
    })
    $('.chat-hide', this.root).addEventListener('click', () => this.o.onHide?.())
    this.el.sync.addEventListener('click', () => {
      this.o.prefs.chatSync = !this.o.prefs.chatSync
      this.o.onPrefsChange?.()
      this.syncDelay()
    })
    this.el.pinBtn.addEventListener('click', () => {
      this.dismissedPin = null
      this.el.pinBtn.hidden = true
      if (this.pin) {
        this.el.pinned.hidden = true
        this.renderPinned(this.pin, true)
      }
    })
    this.el.pinned.addEventListener('click', (e) => {
      if (e.target.closest('a')) return
      const img = e.target.closest('img.emote, img.badge')
      if (img) {
        if (!this.takePress(img)) this.showInfo(img)
        return
      }
      const mention = e.target.closest('[data-user]')
      if (mention) {
        this.onListClick(e)
        return
      }
      if (e.target.closest('[data-pin-close]')) {
        this.dismissedPin = this.pin?.id ?? null
        this.el.pinned.hidden = true
        this.el.pinBtn.hidden = false
        return
      }
      if (!this.el.pinned.classList.contains('can-open')) return
      const box = this.el.pinned
      if (!box.classList.contains('open')) box.style.height = `${box.offsetHeight}px`
      const open = box.classList.toggle('open')
      if (!open) box.style.height = ''
      $('[data-pin-toggle]', this.el.pinned)?.setAttribute('aria-expanded', String(open))
    })

    this.el.input.addEventListener('keydown', (e) => this.onKey(e))
    this.el.input.addEventListener('input', () => this.updateSuggestions())
    this.el.input.addEventListener('blur', () => setTimeout(() => this.hideSuggestions(), 150))
    this.el.send.addEventListener('click', () => this.submit())
    this.el.emoteBtn.addEventListener('click', () => this.togglePicker())
    this.el.emoteSearch.addEventListener(
      'input',
      debounce(() => this.renderPicker(), 120),
    )
    this.el.emoteTabs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]')
      if (!b) return
      this.pickerTab = b.dataset.tab
      this.renderPicker()
      this.el.grid.scrollTop = 0
    })
    // Safari on iOS fires no `contextmenu` on long press, so it is timed here
    let pressTimer = 0
    let pressed = null
    this.el.grid.addEventListener('pointerdown', (e) => {
      pressed = null
      clearTimeout(pressTimer)
      const b = e.pointerType !== 'mouse' && e.target.closest('[data-emote]')
      if (b)
        pressTimer = setTimeout(() => {
          pressed = b
          this.showInfo(b)
        }, 500)
    })
    for (const type of ['pointerup', 'pointercancel']) this.el.grid.addEventListener(type, () => clearTimeout(pressTimer))
    this.el.grid.addEventListener('click', (e) => {
      const b = e.target.closest('[data-emote]')
      if (b && b === pressed) {
        pressed = null
        return
      }
      if (b) this.insertText(b.dataset.emote)
    })
    this.el.grid.addEventListener('contextmenu', (e) => {
      const b = e.target.closest('[data-emote]')
      if (!b) return
      e.preventDefault()
      clearTimeout(pressTimer)
      if (b !== pressed) this.showInfo(b)
      pressed = b
    })
    this.el.suggest.addEventListener('mousedown', (e) => {
      const b = e.target.closest('[data-i]')
      if (b) {
        e.preventDefault()
        this.applySuggestion(Number(b.dataset.i))
      }
    })
    $('button', this.el.replying).addEventListener('click', () => this.setReply(null))
    this.el.login.addEventListener('click', () => this.o.onLogin())
    $('button', this.el.banned).addEventListener('click', () => this.client?.retryWithAccount?.())
    this.el.card.addEventListener('click', (e) => this.onCardClick(e))
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      // a sheet open on top takes escape first
      if (document.querySelector('#sheet.open')) return
      if (!this.el.info.hidden) {
        this.el.info.hidden = true
        e.preventDefault()
        return
      }
      if (!this.el.rewards.hidden) {
        this.cx?.closeRewards()
        e.preventDefault()
        return
      }
      if (this.el.card.hidden && !this.el.users.hidden) {
        this.el.users.hidden = true
        e.preventDefault()
        return
      }
      const cmds = $('.bot-cmds', this.root)
      if (this.el.card.hidden && !cmds.hidden) {
        cmds.hidden = true
        e.preventDefault()
        return
      }
      if (!this.el.card.hidden) e.preventDefault()
      this.hideCard()
      this.hidePicker()
    })

    this.applyPrefs()
  }

  applyPrefs() {
    const p = this.o.prefs
    this.root.style.setProperty('--chat-size', `${p.chatSize}px`)
    this.root.classList.toggle('show-time', Boolean(p.timestamps))
    if (CHAT_ALT_COLORS.includes(p.chatAltBg)) this.root.dataset.alt = p.chatAltBg
    else delete this.root.dataset.alt
    this.root.classList.toggle('hide-gifts', Boolean(p.hideGiftSubs))
    this.root.classList.toggle('hide-streaks', Boolean(p.hideWatchStreaks))
    const plainHl = Boolean(p.plainHighlights)
    for (const n of this.el.list.querySelectorAll('.msg.hl-msg')) n.classList.toggle('hl', !plainHl)
    if (this.mode === 'live') this.syncDelay()
    this.applyHiddenEmotes()
  }

  // Safari on iOS fires no `contextmenu` on long press, so it is timed here
  pressForInfo(box) {
    let timer = 0
    box.addEventListener('pointerdown', (e) => {
      this.pressedEmote = null
      clearTimeout(timer)
      const img = e.pointerType !== 'mouse' && e.target.closest?.('img.emote')
      if (img)
        timer = setTimeout(() => {
          this.pressedEmote = img
          this.showInfo(img)
        }, 500)
    })
    for (const type of ['pointerup', 'pointercancel']) box.addEventListener(type, () => clearTimeout(timer))
    box.addEventListener('contextmenu', (e) => {
      const img = e.target.closest?.('img.emote')
      if (!img) return
      e.preventDefault()
      clearTimeout(timer)
      if (img !== this.pressedEmote) this.showInfo(img)
      this.pressedEmote = img
    })
  }

  takePress(img) {
    if (!img || img !== this.pressedEmote) return false
    this.pressedEmote = null
    return true
  }

  hideEmote(name) {
    if (!validEmoteCode(name)) return
    const p = this.o.prefs
    p.hiddenEmotes = [...(p.hiddenEmotes ?? []).filter((x) => x !== name), name].slice(-HIDDEN_EMOTES_MAX)
    this.o.onPrefsChange?.()
    this.applyHiddenEmotes()
    if (!this.el.picker.hidden) this.renderPicker()
    toast(t('emote_hidden_toast', { n: name }))
  }

  toggleFavEmote(name) {
    if (!validEmoteCode(name)) return
    const p = this.o.prefs
    const list = p.favoriteEmotes ?? []
    const add = !list.includes(name)
    p.favoriteEmotes = add ? [...list, name].slice(-FAVORITE_EMOTES_MAX) : list.filter((x) => x !== name)
    this.o.onPrefsChange?.()
    if (!this.el.picker.hidden) this.renderPicker()
    toast(t(add ? 'emote_fav_added' : 'emote_fav_removed', { n: name }))
  }

  applyHiddenEmotes() {
    const hidden = hiddenEmoteSet(this.o.prefs.hiddenEmotes)
    if (!hidden.size) return
    let changed = false
    for (const box of [this.el.list, this.el.pinned, this.el.card]) {
      for (const img of box.querySelectorAll('img.emote')) {
        if (!hidden.has(img.alt)) continue
        img.replaceWith(img.alt)
        changed = true
      }
    }
    if (changed && this.stick) this.scrollToBottom()
  }

  openLive({ channel, channelId, offline = false }) {
    this.close()
    this.mode = 'live'
    this.channel = channel
    this.offline = offline
    this.authFailed = false
    this.setStatus('connecting')
    const s = this.o.session()
    this.client = new LiveChat({
      channel,
      channelId,
      token: s.canChat ? s.token : null,
      login: s.canChat ? s.login : null,
      loadRecent: this.o.prefs.loadHistory,
      onEvent: (type, payload) => this.onEvent(type, payload),
    })
    this.refreshComposer()
    this.el.usersBtn.hidden = false
    this.client.start()
    this.startPinned(channel)
    if (!offline) {
      this.startHype(channel)
      this.startDrops(channel)
    }
    this.loadChatSettings(channel)
    if (!offline) this.cx?.start(channel)
  }

  stopConnect() {
    this.cx?.stop()
  }

  openOffline(channel, channelId = null) {
    this.openLive({ channel, channelId, offline: true })
    this.enqueue(systemMessage(t('chat_offline_hint')))
  }

  goLive(channel) {
    if (!this.isOffline(channel)) return false
    this.offline = false
    this.startHype(channel)
    this.startDrops(channel)
    this.cx?.start(channel)
    return true
  }

  isOffline(channel) {
    return this.mode === 'live' && this.offline === true && this.channel === channel
  }

  async loadChatSettings(channel) {
    try {
      const data = await gql(
        `query($l: String!) { user(login: $l) { chatSettings { rules followersOnlyDurationMinutes
        isSubscribersOnlyModeEnabled isEmoteOnlyModeEnabled slowModeDurationSeconds requireVerifiedAccount isUniqueChatModeEnabled } } }`,
        { l: channel },
      )
      const cs = data?.user?.chatSettings
      if (!cs || this.channel !== channel || this.mode !== 'live') return
      this.rules = (cs.rules ?? []).map((r) => String(r).trim()).filter(Boolean)
      this.renderModes({
        ...this.modes,
        followers: cs.followersOnlyDurationMinutes ?? null,
        subs: Boolean(cs.isSubscribersOnlyModeEnabled),
        emotes: Boolean(cs.isEmoteOnlyModeEnabled),
        slow: cs.slowModeDurationSeconds || 0,
        unique: Boolean(cs.isUniqueChatModeEnabled),
        verified: Boolean(cs.requireVerifiedAccount),
      })
    } catch {}
  }

  renderModes(m) {
    this.modes = m
    const chips = []
    if (m.followers != null)
      chips.push(['users', m.followers > 0 ? t('chat_mode_followers_min', { d: durationLabel(m.followers) }) : t('chat_mode_followers')])
    if (m.subs) chips.push(['sparkles', t('chat_mode_subs')])
    if (m.emotes) chips.push(['smile', t('chat_mode_emotes')])
    if (m.slow > 0) chips.push(['clock', t('chat_mode_slow', { s: m.slow })])
    if (m.unique) chips.push(['copy', t('chat_mode_unique')])
    if (m.verified) chips.push(['check', t('chat_mode_verified')])
    this.el.modes.innerHTML = chips
      .map(([ic, label]) => `<span class="chat-mode">${icon(ic, 12)}<span>${esc(label)}</span></span>`)
      .join('')
    this.el.modes.hidden = !chips.length
  }

  showRules() {
    const box = this.el.rules
    box.innerHTML = `<b>${esc(t('chat_rules_title', { c: this.channel }))}</b>
      ${this.rules.map((r) => `<p class="rule">${esc(r)}</p>`).join('')}
      <div class="chat-rules-actions">
        <button class="btn ghost sm" type="button" data-rules="no">${esc(t('cancel'))}</button>
        <button class="btn primary sm" type="button" data-rules="yes">${esc(t('chat_rules_accept'))}</button>
      </div>`
    box.hidden = false
    box.onclick = (e) => {
      const b = e.target.closest('[data-rules]')
      if (!b) return
      box.hidden = true
      if (b.dataset.rules === 'yes') {
        acceptRules(this.channel, this.rules)
        this.submit()
      }
    }
  }

  startPinned(channel) {
    clearInterval(this.pinTimer)
    const load = async () => {
      if (document.hidden && this.pin !== undefined) return
      let pin = null
      try {
        pin = await fetchPinned(channel, this.emoteScope)
      } catch {
        return
      }
      this.applyPin(pin, channel)
    }
    this.pin = undefined
    load()
    this.pinTimer = setInterval(load, 20_000)
  }

  applyPin(pin, channel) {
    if (this.mode !== 'live' || this.channel !== channel) return
    this.renderPinned(pin)
  }

  startDrops(channel) {
    clearInterval(this.dropsTimer)
    this.renderDrops(null)
    let first = true
    const load = async () => {
      if (document.hidden && !first) return
      first = false
      let list = null
      try {
        list = (await gql(DROPS_QUERY, { l: channel }))?.user?.channel?.viewerDropCampaigns
      } catch {
        return
      }
      if (this.mode !== 'live' || this.channel !== channel) return
      const pub = pickCampaign(list)
      if (pub) this.renderDrops(pub)
      else this.renderDrops(this.cx?.dropsFallback(new Set(dismissedDrops())) ?? null, true)
    }
    load()
    this.dropsTimer = setInterval(load, 600_000)
  }

  connectDrops() {
    if (this.dropsCard && !this.dropsFromCx) {
      this.cx?.dropsChanged()
      return
    }
    const c = this.cx?.dropsFallback(new Set(dismissedDrops())) ?? null
    if (c && c.id === this.dropsCard?.id) {
      this.cx?.dropsChanged()
      return
    }
    if (c || this.dropsCard) this.renderDrops(c, true)
  }

  renderDrops(c, fromCx = false) {
    const box = this.el.drops
    this.dropsCard = c ?? null
    this.dropsFromCx = Boolean(c) && fromCx
    if (!c) {
      box.hidden = true
      box.innerHTML = ''
      delete box.dataset.id
      return
    }
    const head = c.reward && c.minutes ? t('drops_notice_title', { m: c.minutes, r: c.reward }) : c.name
    const sub = [c.name, c.game].filter(Boolean).join(' · ') + (c.more ? ` · ${t('drops_notice_more', { n: c.more })}` : '')
    const ends = c.endsAt
      ? new Date(c.endsAt).toLocaleString(lang(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : ''
    box.innerHTML = `${c.image ? `<img src="${esc(c.image)}" alt="" loading="lazy">` : `<span class="drops-ic">${icon('sparkles', 18)}</span>`}
      <div class="drops-body">
        <strong>${esc(head)}</strong>
        <span class="muted">${esc(sub)}</span>
        <span class="drops-meta">${ends ? `<span>${esc(t('drops_notice_ends', { d: ends }))}</span>` : ''}${c.details ? `<a href="${esc(c.details)}" target="_blank" rel="noopener noreferrer">${esc(t('drops_notice_details'))}</a>` : ''}</span>
        <div class="drops-cx" hidden></div>
      </div>
      <button class="icon-btn xs" type="button" data-drops-close aria-label="${esc(t('close'))}">${icon('x', 14)}</button>`
    box.dataset.id = c.id
    box.hidden = false
    this.cx?.dropsChanged()
  }

  showInfo(el) {
    // a slow answer for a previous card must not fill this one
    const seq = ++this.infoSeq
    let html
    let small = ''
    let twitchId = null
    if (el.classList.contains('badge')) {
      const [set, version] = String(el.dataset.badge ?? '').split('/')
      const info = set ? badgeInfo(set, version, this.badgeScope) : null
      const title = info?.title || String(set ?? '').replace(/_/g, ' ')
      small = el.src
      html = `<img class="ci-img ci-badge" src="${esc(small.replace(/\/2$/, '/3'))}" alt="">
        <strong class="ci-title">${esc(title)}</strong>
        ${info?.description && info.description !== info.title ? `<p class="ci-src">${esc(info.description)}</p>` : ''}
        <p class="ci-src">${esc(t('chat_info_badge'))}</p>`
    } else {
      const pic = el.tagName === 'IMG' ? el : $('img', el)
      const name = el.dataset.emote ?? pic?.alt ?? ''
      const source = el.dataset.emoteSrc ?? ''
      const id = el.dataset.emoteId ?? ''
      small = pic?.src ?? ''
      const e = source && source !== 'twitch' ? findEmote(source, id, this.emoteScope) : null
      const personal = Boolean(el.dataset.personal || e?.personal)
      const brand = { bttv: 'BetterTTV', ffz: 'FrankerFaceZ', '7tv': '7TV' }[source]
      const scope = { global: t('emote_scope_global'), channel: t('emote_scope_channel') }[e?.scope]
      const label =
        source === 'twitch'
          ? t('emote_src_twitch')
          : source === 'bttv' && personal
            ? t('emote_src_bttv_personal')
            : brand
              ? [brand, scope].filter(Boolean).join(' · ')
              : ''
      const lines = [
        e?.by && t('emote_by', { u: e.by }),
        e?.orig && t('emote_original', { n: e.orig }),
        e?.zw && t('emote_zero_width'),
        e?.mod && t('emote_modifier'),
      ].filter(Boolean)
      const page = EMOTE_PAGES[source]
      const canInsert = !this.el.composer.hidden && !this.el.inputRow.hidden && !this.el.input.disabled
      if (source === 'twitch' && id) twitchId = id
      const fav = (this.o.prefs.favoriteEmotes ?? []).includes(name)
      html = `<img class="ci-img" src="${esc(e?.large ?? largeEmote(small, source))}" alt="${esc(name)}">
        <div class="ci-head"><strong class="ci-name">${esc(name)}</strong><button class="icon-btn t-copy" type="button" data-ci-copy="${esc(name)}" aria-label="${esc(t('chat_info_copy'))}" title="${esc(t('chat_info_copy'))}">${icon('copy', 16)}${icon('check', 16)}</button></div>
        ${label ? `<p class="ci-src ci-type">${esc(label)}</p>` : ''}
        ${lines.map((l) => `<p class="ci-src">${esc(l)}</p>`).join('')}
        ${twitchId ? '<div class="ci-twitch"></div>' : ''}
        ${page && id ? `<a class="ci-link" href="${esc(page[1](encodeURIComponent(id)))}" target="_blank" rel="noopener noreferrer">${esc(t('emote_view_on', { p: page[0] }))}${icon('external', 12)}</a>` : ''}
        ${canInsert ? `<div class="ci-btns"><button class="btn sm primary" type="button" data-ci-insert="${esc(name)}"><span>${esc(t('chat_info_insert'))}</span></button></div>` : ''}
        ${
          validEmoteCode(name)
            ? `<button class="btn sm ghost ci-fav${fav ? ' on' : ''}" type="button" data-ci-fav="${esc(name)}">${icon('star', 15)}<span>${esc(t(fav ? 'emote_fav_remove' : 'emote_fav_add'))}</span></button>
          <button class="btn sm ghost ci-hide" type="button" data-ci-hide="${esc(name)}">${icon('eyeOff', 15)}<span>${esc(t('emote_hide'))}</span></button>`
            : ''
        }`
    }
    this.el.info.innerHTML = `<button class="icon-btn xs ci-close" type="button" data-ci-close aria-label="${esc(t('close'))}">${icon('x', 14)}</button>${html}`
    const big = $('.ci-img', this.el.info)
    if (big && small)
      big.addEventListener(
        'error',
        () => {
          if (big.src !== small) big.src = small
        },
        { once: true },
      )
    this.el.info.scrollTop = 0
    this.el.info.hidden = false
    if (twitchId) this.fillTwitchInfo(twitchId, seq)
  }

  async fillTwitchInfo(id, seq) {
    let info
    try {
      info = await twitchEmoteInfo(id)
    } catch {
      return
    }
    if (!info || seq !== this.infoSeq || this.el.info.hidden) return
    const box = $('.ci-twitch', this.el.info)
    if (!box) return
    const tier = /^TIER_(\d)$/.exec(info.subscriptionTier ?? '')?.[1]
    const type =
      info.type === 'GLOBALS' || info.type === 'SMILIES'
        ? t('emote_type_global')
        : info.type === 'SUBSCRIPTIONS' && tier
          ? `Twitch · ${t('emote_type_sub', { n: tier })}`
          : info.type === 'CHANNEL_POINTS'
            ? `Twitch · ${t('emote_type_points')}`
            : ''
    const typeLine = $('.ci-type', this.el.info)
    if (type && typeLine) typeLine.textContent = type
    const o = info.owner
    if (!o?.login) return
    const name = o.displayName || o.login
    const avatar = /^https:\/\//.test(o.profileImageURL ?? '') ? `<img src="${esc(o.profileImageURL)}" alt="" loading="lazy">` : ''
    let html = `<a class="ci-owner" href="/${encodeURIComponent(o.login)}" data-channel="${esc(o.login)}">${avatar}
      <strong>${esc(name)}</strong>${o.stream ? `<span class="pill live sm">${esc(t('live_now'))}</span>` : ''}
      <span class="ci-owner-go">${esc(t('see_channel'))}${icon('chevronRight', 14)}</span></a>`
    if (info.type === 'SUBSCRIPTIONS' && tier) {
      const same = (o.subscriptionProducts ?? []).find((p) => String(p?.tier) === `${tier}000`)?.emotes ?? []
      const hidden = hiddenEmoteSet(this.o.prefs.hiddenEmotes)
      const others = same.filter((x) => x?.id && x.id !== info.id && !hidden.has(x.token)).slice(0, 8)
      if (same.length) html += `<p class="ci-src">${esc(t('emote_sub_count', { c: name, n: same.length }))}</p>`
      if (others.length) {
        html += `<div class="ci-more">${others.map((x) => `<img src="https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(x.id)}/static/dark/2.0" alt="${esc(x.token ?? '')}" title="${esc(x.token ?? '')}" loading="lazy" onerror="this.remove()">`).join('')}</div>`
      }
    }
    box.innerHTML = html
  }

  renderPinned(pin, force = false) {
    const box = this.el.pinned
    const changed = force || pin?.id !== this.pin?.id
    this.pin = pin
    clearTimeout(this.pinExpiry)
    this.el.pinBtn.hidden = !pin || pin.id !== this.dismissedPin
    if (!pin || pin.id === this.dismissedPin) {
      box.hidden = true
      this.pinResize?.disconnect()
      return
    }
    if (pin.endsAt) {
      const left = pin.endsAt - Date.now()
      if (left <= 0) {
        this.renderPinned(null)
        return
      }
      this.pinExpiry = setTimeout(() => {
        if (this.pin?.id === pin.id) this.renderPinned(null)
      }, left)
    }
    if (!changed && !box.hidden) {
      this.updatePinMeta()
      return
    }

    box.classList.remove('open', 'can-open')
    box.style.height = ''
    const badges = pin.badges
      .map(
        (b) =>
          `<img class="badge" src="${esc(b.url)}" alt="" title="${esc(badgeInfo(b.set, b.version, this.badgeScope)?.title || b.set)}" data-badge="${esc(b.version ? `${b.set}/${b.version}` : b.set)}">`,
      )
      .join('')
    const tokens = resolveWords(pin.tokens, undefined, this.emoteScope)
    box.innerHTML = `<div class="pin-panel">
      <div class="pin-row">
        <span class="pin-ic">${icon('pin', 14)}</span>
        <div class="pin-body">${badges}<span class="pin-sender" style="color:${esc(pin.color)}">${esc(pin.sender)}</span><span class="pin-colon">:</span> ${this.renderTokens(tokens, this.o.session().login)}</div>
        <button class="icon-btn xs pin-toggle" type="button" data-pin-toggle aria-expanded="false" aria-label="${esc(t('pinned'))}" hidden>${icon('chevronDown', 16)}</button>
        <button class="icon-btn xs" type="button" data-pin-close aria-label="${esc(t('close'))}">${icon('x', 14)}</button>
      </div>
      <div class="pin-meta"></div>
      ${pin.endsAt && pin.startsAt ? '<div class="pin-progress"><i></i></div>' : ''}</div>`
    for (const img of box.querySelectorAll('img.badge')) img.addEventListener('error', () => img.remove(), { once: true })
    box.hidden = false
    this.updatePinMeta()
    this.layoutPin(pin)
  }

  layoutPin(pin) {
    const box = this.el.pinned
    const body = $('.pin-body', box)
    const bar = $('.pin-progress i', box)
    const measure = () => {
      if (box.classList.contains('open')) return
      const cut = body.scrollWidth > body.clientWidth + 1
      box.classList.toggle('can-open', cut)
      $('[data-pin-toggle]', box).hidden = !cut
    }
    const runBar = () => {
      if (!bar) return
      const left = pin.endsAt - Date.now()
      bar.style.transition = 'none'
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, left / (pin.endsAt - pin.startsAt)))})`
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          bar.style.transition = `transform ${Math.max(0, left)}ms linear`
          bar.style.transform = 'scaleX(0)'
        }),
      )
    }
    this.pinResize?.disconnect()
    if (!('ResizeObserver' in window)) {
      requestAnimationFrame(measure)
      runBar()
      return
    }
    // measured on the next frame: doing it in the callback makes Safari report an observer loop
    let sized = false
    let frame = 0
    this.pinResize = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!body.isConnected) return
        if (!body.clientWidth) {
          sized = false
          return
        }
        measure()
        if (!sized) {
          sized = true
          runBar()
        }
      })
    })
    this.pinResize.observe(body)
  }

  refreshPinned() {
    if (this.mode !== 'live' || !this.channel) return
    const channel = this.channel
    fetchPinned(channel, this.emoteScope)
      .then((pin) => this.applyPin(pin, channel))
      .catch(() => {})
  }

  showRaid(raid, { onFollow, onCancel, auto }) {
    let box = $('.chat-raid', this.el.events)
    if (!box) {
      box = document.createElement('div')
      box.className = 'chat-raid'
      this.el.events.prepend(box)
    }
    const target = raid.target_display_name || raid.target_login || ''
    const avatar = /^https:\/\//.test(raid.target_profile_image ?? '') ? raid.target_profile_image.replace('%s', '70x70') : ''
    box.innerHTML = `
      ${avatar ? `<img class="raid-avatar" src="${esc(avatar)}" alt="">` : `<span class="raid-avatar">${icon('users', 16)}</span>`}
      <div class="raid-text">
        <b>${esc(t('raid_title', { u: target }))}</b>
        <span class="raid-sub">${esc(t('raid_viewers', { n: raid.viewer_count ?? 0 }))}${auto ? ` · <span class="raid-count"></span>` : ''}${this.cx?.raidBonusHtml(raid) ?? ''}</span>
      </div>
      <button class="btn primary sm" type="button" data-raid-follow>${esc(t('raid_follow'))}</button>
      ${auto ? `<button class="icon-btn xs" type="button" data-raid-cancel aria-label="${esc(t('cancel'))}">${icon('x', 14)}</button>` : ''}`
    $('[data-raid-follow]', box).onclick = () => onFollow()
    const cancel = $('[data-raid-cancel]', box)
    if (cancel)
      cancel.onclick = () => {
        onCancel()
        this.hideRaid()
      }
    clearInterval(this.raidTimer)
    const ends = Date.now() + (raid.force_raid_now_seconds ?? 90) * 1000
    const tickRaid = () => {
      const el = $('.raid-count', box)
      if (el) el.textContent = t('raid_in', { n: Math.max(0, Math.ceil((ends - Date.now()) / 1000)) })
    }
    tickRaid()
    this.raidTimer = setInterval(tickRaid, 1000)
  }

  hideRaid() {
    clearInterval(this.raidTimer)
    $('.chat-raid', this.el.events)?.remove()
  }

  joinRaid(raidId) {
    this.cx?.joinRaid(raidId)
  }

  startHype(channel) {
    const gen = ++this.hypeGen
    clearTimeout(this.hypePoll)
    this.hype = undefined
    let busy = false
    const load = async () => {
      if (busy || gen !== this.hypeGen) return
      busy = true
      clearTimeout(this.hypePoll)
      if (!document.hidden || this.hype === undefined) {
        let ht
        try {
          ht = await fetchHypeTrain(channel)
        } catch {}
        if (gen !== this.hypeGen) return
        if (ht !== undefined) {
          const now = Date.now()
          this.setHype(mergeHype(this.hype ?? null, hypeFromGQL(ht, now), now, this.hype === undefined))
        }
      }
      busy = false
      this.hypePoll = setTimeout(load, this.hype?.phase === 'approaching' ? 5000 : 20_000)
    }
    this.hypeLoad = load
    load()
  }

  applyHype(msg) {
    if (this.mode !== 'live') return
    const next = hypeFromHermes(msg, this.hype ?? null, Date.now())
    if (next !== undefined) this.setHype(next)
  }

  setHype(state) {
    this.hype = state
    clearTimeout(this.hypeDue)
    if (state && state.phase !== 'ended') {
      const gen = this.hypeGen
      // deadline already passed: GQL is late, so read again in 5 s rather than every second
      const wait = state.endsAt - Date.now()
      this.hypeDue = setTimeout(
        () => {
          if (gen === this.hypeGen) this.hypeLoad?.()
        },
        wait > 0 ? wait + 1000 : 5000,
      )
    }
    this.renderHype()
  }

  renderHype() {
    const now = Date.now()
    const s = this.hype
    const view = hypeView(s, now)
    let box = $('.chat-hype', this.el.events)
    if (!view) {
      box?.remove()
      clearInterval(this.hypeTimer)
      this.hypeTimer = null
      this.hypeSig = ''
      if (s?.phase === 'ended') this.hype = null
      return
    }
    if (!box) {
      box = document.createElement('div')
      box.className = 'chat-hype'
      box.setAttribute('role', 'button')
      box.tabIndex = 0
      box.setAttribute('aria-expanded', 'true')
      this.el.events.insertBefore(box, $('.chat-pred', this.el.events))
      const fold = () => box.setAttribute('aria-expanded', String(!box.classList.toggle('folded')))
      box.addEventListener('click', fold)
      box.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        fold()
      })
    }
    const title = t(s.variant === 'golden' ? 'hype_golden' : s.variant === 'treasure' ? 'hype_treasure' : 'hype_train')
    const pct = Math.round((s.percent ?? 0) * 100)
    const count = '<span class="hype-count" aria-hidden="true"></span>'
    let head
    let body = ''
    let label
    if (view === 'approaching' || view === 'kickoff') {
      const dots = s.bigGoal ? 3 : 2
      const empty = view === 'kickoff' ? 0 : Math.max(1, Math.min(dots - 1, s.left))
      const pills = Array.from({ length: dots }, (_, i) => {
        const on = i < dots - empty
        return `<i class="hype-dot${on ? ' on' : ''}${view === 'kickoff' && i === dots - 1 ? ' go' : ''}">${on ? icon('check', 10) : ''}</i>`
      }).join('')
      const kick = view === 'approaching' ? t('hype_kickoff', { n: s.left }) : ''
      head = `<b>${esc(title)}</b><span class="hype-tag">${esc(t('hype_incoming'))}</span>${view === 'approaching' ? count : ''}`
      body = `<span class="hype-dots">${pills}</span><span class="hype-sub">${esc(kick)}</span>`
      label = [title, t('hype_incoming'), kick].filter(Boolean).join(' · ')
    } else if (view === 'departed') {
      head = `<b>${esc(t('hype_departed'))}</b>`
      body = `<span class="hype-sub">${esc(t('hype_departed_sub'))}</span>`
      label = `${t('hype_departed')} ${t('hype_departed_sub')}`
    } else if (view === 'ended') {
      head = `<b>${esc(t('hype_ended', { n: s.level, p: pct }))}</b>`
      label = t('hype_ended', { n: s.level, p: pct })
    } else {
      const level = `${title} · ${t('hype_level', { n: s.level })}`
      const done = view === 'levelDone' ? t('hype_level_done', { n: s.flash.n }) : ''
      head = `<b>${esc(done || level)}</b>${count}`
      body = `<span class="hype-bar"><i style="width:${pct}%"></i></span><span class="hype-pct">${pct}%</span>`
      label = [done, level, `${pct}%`].filter(Boolean).join(' · ')
    }
    const html = `<div class="hype-head">${icon('train', 14)}${head}</div>${body ? `<div class="hype-body">${body}</div>` : ''}`
    if (html !== this.hypeSig) {
      box.innerHTML = html
      box.dataset.view = view
      box.setAttribute('aria-label', label)
      this.hypeSig = html
    }
    const el = $('.hype-count', box)
    if (el) {
      const sec = Math.ceil((s.endsAt - now) / 1000)
      el.textContent = sec > 0 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : ''
    }
    this.hypeTimer ??= setInterval(() => this.renderHype(), 1000)
  }

  setPrediction(ev) {
    this.showPrediction(predFromHermes(ev))
  }

  showPrediction(p) {
    clearInterval(this.predTimer)
    clearTimeout(this.predHide)
    let box = $('.chat-pred', this.el.events)
    if (!p || p.status === 'CANCELED' || p.status === 'CANCEL_PENDING') {
      const old = this.pred
      box?.remove()
      this.pred = null
      this.cx?.predChanged(null, p ?? old)
      return
    }
    if (!box) {
      box = document.createElement('div')
      box.className = 'chat-pred'
      box.innerHTML = '<div class="pred-head"></div><div class="pred-body"></div><div class="pred-act"></div>'
      this.el.events.append(box)
      box.addEventListener('click', (e) => {
        if (box.contains(e.target) && !e.target.closest('.pred-act')) box.classList.toggle('open')
      })
    }
    this.pred = p
    const total = Math.max(
      1,
      p.outcomes.reduce((n, o) => n + (o.points ?? 0), 0),
    )
    const winner = p.winnerId
    $('.pred-body', box).innerHTML = p.outcomes
      .map((o) => {
        const pct = Math.round(((o.points ?? 0) / total) * 100)
        const color = winner && winner !== o.id ? 'var(--muted)' : (PRED_COLORS[o.color] ?? 'var(--purple)')
        const users = o.users == null ? '' : ` · ${esc(String(o.users))} 👤`
        return `<div class="pred-row${winner === o.id ? ' win' : ''}">
        <div class="pred-label"><span>${winner === o.id ? '🏆 ' : ''}${esc(o.title)}</span><span>${pct}% · ${esc(formatPoints(o.points ?? 0))}${users}</span></div>
        <div class="pred-bar"><i style="width:${pct}%;background:${color}"></i></div>
      </div>`
      })
      .join('')
    this.paintPredHead(box)
    if (p.status === 'RESOLVED') this.predHide = setTimeout(() => this.showPrediction(null), 60_000)
    this.cx?.predChanged(box, p)
  }

  paintPredHead(box = $('.chat-pred', this.el.events)) {
    const p = this.pred
    if (!box || !p) return
    clearInterval(this.predTimer)
    const state =
      p.status === 'RESOLVED'
        ? t('pred_result')
        : p.status === 'LOCKED'
          ? t('pred_locked')
          : p.status === 'RESOLVE_PENDING'
            ? t('pred_pending')
            : ''
    $('.pred-head', box).innerHTML =
      `${icon('sparkles', 14)}<b>${esc(p.title)}</b>${this.cx?.predTag(p) ?? ''}<span class="pred-state">${esc(state)}</span>`
    if (p.status === 'ACTIVE' && p.endsAt) {
      const el = $('.pred-state', box)
      const tickPred = () => {
        const s = Math.max(0, Math.round((p.endsAt - Date.now()) / 1000))
        el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
      }
      tickPred()
      this.predTimer = setInterval(tickPred, 1000)
    }
  }

  updatePinMeta() {
    const pin = this.pin
    const meta = pin && $('.pin-meta', this.el.pinned)
    if (!meta) return
    const parts = [pin.pinnedBy ? t('pinned_by', { u: pin.pinnedBy }) : t('pinned')]
    const ago = (ms) => {
      const m = Math.floor(ms / 60000)
      return m < 1 ? t('just_now') : m < 60 ? t('minutes_ago', { n: m }) : t('hours_ago', { n: Math.floor(m / 60) })
    }
    if (pin.startsAt) parts.push(ago(Date.now() - pin.startsAt))
    if (pin.endsAt) parts.push(t('pin_left', { n: Math.max(1, Math.ceil((pin.endsAt - Date.now()) / 60000)) }))
    meta.textContent = parts.join(' · ')
  }

  openVod({ videoId, channelId, channelLogin, startAt }) {
    this.close()
    this.mode = 'vod'
    this.channel = channelLogin
    this.el.composer.hidden = true
    this.setStatus('connecting')
    this.client = new VodChat({
      videoId,
      channelId,
      channelLogin,
      onEvent: (type, payload) => this.onEvent(type, payload),
    })
    this.client.start(startAt || 0)
  }

  tick(seconds) {
    if (this.mode === 'vod') this.client?.tick(seconds)
    else if (this.mode === 'live') this.syncDelay()
  }

  close() {
    this.rules = []
    this.renderModes({})
    this.el.rules.hidden = true
    $('.bot-cmds', this.root).hidden = true
    this.el.users.hidden = true
    this.el.usersBtn.hidden = true
    this.chatters = new Map()
    this.helixUsers = null
    this.usersError = null
    this.usersLoading = false
    this.usersSeq++
    this.vips = null
    this.modChannelId = null
    clearInterval(this.pinTimer)
    clearTimeout(this.pinExpiry)
    this.pinResize?.disconnect()
    clearInterval(this.dropsTimer)
    this.renderDrops(null)
    this.el.info.hidden = true
    clearInterval(this.raidTimer)
    clearInterval(this.predTimer)
    clearTimeout(this.predHide)
    this.pred = null
    this.cx?.stop()
    this.hypeGen++
    clearTimeout(this.hypePoll)
    clearTimeout(this.hypeDue)
    clearInterval(this.hypeTimer)
    this.hypeTimer = null
    this.hypeSig = ''
    this.hype = undefined
    this.el.events.innerHTML = ''
    clearInterval(this.delayTimer)
    this.delayTimer = null
    this.delayed = []
    this.syncCur = 0
    this.syncAt = 0
    this.syncKey = null
    this.el.sync.hidden = true
    this.pin = null
    this.dismissedPin = null
    this.el.pinned.hidden = true
    this.el.pinBtn.hidden = true
    this.client?.stop()
    this.client = null
    this.mode = null
    this.channel = null
    cancelAnimationFrame(this.frame)
    // cleared after cancelling, or the next chat would never draw
    this.frame = 0
    this.queue = []
    this.messages = []
    this.past = []
    this.el.list.replaceChildren()
    this.el.empty.hidden = true
    this.pending = 0
    this.stick = true
    this.el.resume.hidden = true
    this.setReply(null)
    this.hideCard()
    this.hidePicker()
    this.hideSuggestions()
    this.el.info.hidden = true
  }

  sessionChanged() {
    if (this.mode === 'live' && this.channel) {
      const channelId = this.client?.o.channelId ?? null
      if (this.offline) this.openOffline(this.channel, channelId)
      else this.openLive({ channel: this.channel, channelId })
    }
  }

  onEvent(type, payload) {
    switch (type) {
      case 'status':
        this.setStatus(payload)
        if (payload === 'connected' && this.mode === 'vod' && !this.el.list.childElementCount) {
          this.el.empty.textContent = t('chat_vod_empty')
          this.el.empty.hidden = false
        }
        if (payload === 'auth-failed') {
          this.enqueue(systemMessage(t('chat_rescope')))
          this.refreshComposer(true)
        } else this.refreshComposer()
        break
      case 'add':
        this.el.empty.hidden = true
        this.noteChatter(payload)
        if (!this.isFiltered(payload)) this.deliver(payload)
        break
      case 'batch':
        this.el.empty.hidden = true
        for (const m of payload) if (!this.isFiltered(m)) this.enqueue(m)
        break
      case 'prepend':
        for (const m of payload) this.noteChatter(m)
        this.prepend(
          payload
            .filter((m) => (this.o.prefs.keepDeleted || !m.isDeleted) && !this.isFiltered(m))
            .map((m) => (m.notice === 'clear' ? { ...m, systemMsg: t('chat_cleared') } : m)),
        )
        break
      case 'moderate': {
        // waiting messages too, or a deleted one would show up seconds later
        const hit = (m) => (payload.id ? m.id === payload.id : m.userName === payload.user)
        for (const d of this.delayed) if (hit(d.msg)) d.msg.isDeleted = true
        for (const m of this.queue) if (hit(m)) m.isDeleted = true
        if (!this.o.prefs.keepDeleted) {
          this.delayed = this.delayed.filter((d) => !d.msg.isDeleted)
          this.queue = this.queue.filter((m) => !m.isDeleted)
        }
        this.moderate(payload)
        break
      }
      case 'clear':
        this.clearList()
        break
      case 'modclear':
        if (this.o.prefs.keepDeleted) {
          for (const m of [...this.past, ...this.messages, ...this.queue, ...this.delayed.map((d) => d.msg)]) m.isDeleted = true
          for (const n of this.el.list.querySelectorAll('.msg:not(.sys)')) n.classList.add('deleted')
          for (const d of this.delayed.splice(0)) this.enqueue(d.msg)
          this.redrawCard()
          this.enqueue(systemMessage(t('chat_cleared')))
        } else {
          this.clearList()
          this.enqueue(systemMessage(t('chat_cleared')))
        }
        break
      case 'confirmed': {
        const m = this.messages.find((x) => x.id === payload.local) ?? this.queue.find((x) => x.id === payload.local)
        if (m) {
          m.id = payload.id
          m.confirmed = true
        }
        for (const n of this.el.list.querySelectorAll(`.msg[data-id="${CSS.escape(payload.local)}"]`)) n.dataset.id = payload.id
        if (this.el.card.dataset.msg === payload.local) this.el.card.dataset.msg = payload.id
        break
      }
      case 'empty':
        this.el.empty.textContent = t('chat_vod_empty')
        this.el.empty.hidden = false
        break
      case 'modes':
        this.renderModes({ ...this.modes, ...payload })
        break
      case 'rejected': {
        this.dropOwn(payload.id)
        const f = this.modes.followers
        this.enqueue(systemMessage(t(payload.key, { d: f > 0 ? durationLabel(f) : '', t: payload.text })))
        break
      }
      case 'readonly':
        for (const id of payload.ids ?? []) this.dropOwn(id)
        this.enqueue(systemMessage(t('chat_ban_switched')))
        this.setReply(null)
        this.hidePicker()
        this.hideSuggestions()
        this.refreshComposer()
        break
      case 'readonly-off':
        this.refreshComposer()
        break
      case 'timeout':
        this.enqueue(systemMessage(t('chat_timed_out', { d: secondsLabel(payload.seconds) })))
        break
      case 'emotes': {
        const pin = this.pin
        if (pin && !this.el.pinned.hidden && resolveWords(pin.tokens, undefined, this.emoteScope).some((tk, i) => tk !== pin.tokens[i]))
          this.renderPinned(pin, true)
        break
      }
      case 'ownemotes':
        if (!this.el.picker.hidden) this.renderPicker()
        break
    }
  }

  clearList() {
    this.delayed = []
    this.messages = []
    this.past = []
    this.queue = []
    this.el.list.replaceChildren()
    if (this.conv) this.hideCard()
    else this.redrawCard()
    this.stick = true
    this.pending = 0
    this.el.resume.hidden = true
  }

  dropOwn(id) {
    if (!id) return
    for (const n of this.el.list.querySelectorAll(`[data-id="${CSS.escape(id)}"]`)) n.remove()
    this.messages = this.messages.filter((m) => m.id !== id)
    this.queue = (this.queue ?? []).filter((m) => m.id !== id)
    this.delayed = this.delayed.filter((d) => d.msg.id !== id)
    this.redrawCard()
  }

  setStatus(state) {
    const s = this.el.status
    s.dataset.state = state
    s.textContent = state === 'disconnected' ? t('chat_disconnected') : state === 'offline' ? t('offline') : ''
  }

  deliver(msg) {
    if (this.mode !== 'live' || msg.isSelf || (msg.systemMsg && !msg.notice)) {
      this.enqueue(msg)
      return
    }
    if (this.syncDelay() < 0.5 && !this.delayed.length) {
      this.enqueue(msg)
      return
    }
    this.delayed.push({ msg, at: Date.now() })
    // only when hidden: on a visible page this would put messages ahead of the picture
    if (document.hidden && this.delayed.length > DELAYED_MAX)
      for (const d of this.delayed.splice(0, this.delayed.length - DELAYED_MAX)) this.enqueue(d.msg)
    if (!this.delayTimer) this.delayTimer = setInterval(() => this.releaseDelayed(), 100)
  }

  releaseDelayed() {
    const due = Date.now() - this.syncDelay() * 1000
    let n = 0
    while (n < this.delayed.length && this.delayed[n].at <= due) n++
    if (n) for (const d of this.delayed.splice(0, n)) this.enqueue(d.msg)
    if (!this.delayed.length) {
      clearInterval(this.delayTimer)
      this.delayTimer = null
    }
  }

  syncDelay() {
    const player = this.mode === 'live' ? Number(this.o.getDelay?.()) || 0 : 0
    const on = Boolean(this.o.prefs.chatSync)
    const target = syncTarget(player)
    const now = Date.now()
    // no measure while a source reloads: keep the delay, or messages would outrun the picture
    const want = !on ? 0 : player > 0 ? target : this.syncCur
    this.syncCur = smoothDelay(this.syncCur, want, (now - this.syncAt) / 1000)
    this.syncAt = now
    this.renderSync(player > 0 || (on && this.syncCur >= 0.5), on, on ? this.syncCur : target)
    return this.syncCur
  }

  renderSync(known, on, delay) {
    const s = Math.round(delay)
    const key = known ? `${lang()}:${on}:${s}` : ''
    if (key === this.syncKey) return
    this.syncKey = key
    const b = this.el.sync
    b.hidden = !known
    if (!known) return
    // \uFE0E asks for the text glyph, not the color emoji
    b.textContent = `⏱\uFE0E ${s > 0 ? `−${s}` : '0'} s`
    b.classList.toggle('off', !on)
    b.setAttribute('aria-pressed', String(on))
    b.title = on ? t('chat_sync_on', { s }) : t('chat_sync_off')
    b.setAttribute('aria-label', b.title)
  }

  enqueue(msg) {
    this.queue.push(msg)
    if (this.queue.length > QUEUE_MAX) {
      const out = this.queue.splice(0, this.queue.length - QUEUE_MAX)
      this.shelve(out)
      this.addToCard(out)
    }
    if (!this.frame) this.frame = requestAnimationFrame(() => this.flush())
  }

  flush() {
    this.frame = 0
    if (!this.queue.length) return
    const all = this.queue.splice(0)
    const batch = this.stick && all.length > MAX_NODES ? all.slice(-MAX_NODES) : all
    this.shelve(all.slice(0, all.length - batch.length))
    const frag = document.createDocumentFragment()
    for (const m of batch) {
      const el = this.renderMessage(m)
      if (this.altNext) el.classList.add('alt')
      this.altNext = !this.altNext
      frag.appendChild(el)
    }
    this.messages.push(...batch)
    const conv = this.conv
    if (conv && !this.el.card.hidden && batch.some((m) => m.replyThreadId === conv.rootId || m.replyParentId === conv.rootId))
      this.renderConversation()
    if (this.messages.length > MAX_NODES * 2) this.shelve(this.messages.splice(0, this.messages.length - MAX_NODES * 2))
    this.addToCard(all)
    this.el.list.appendChild(frag)

    const extra = this.el.list.childElementCount - MAX_NODES
    // scrolled up: removing nodes would shift the text being read
    if (extra > 0 && this.stick) for (let i = 0; i < extra; i++) this.el.list.firstElementChild?.remove()
    else if (extra > MAX_NODES * 4) for (let i = 0; i < extra - MAX_NODES * 4; i++) this.el.list.firstElementChild?.remove()
    if (this.stick && batch.some((m) => m.tokens.some((tk) => tk.kind === 'gif'))) this.trimGifs()

    if (this.stick) this.scrollToBottom()
    else {
      this.pending += batch.filter((m) => !m.systemMsg).length
      this.showResume()
    }
  }

  shelve(out) {
    this.past.push(...out)
    if (this.past.length > PAST_MAX) this.past.splice(0, this.past.length - PAST_MAX)
  }

  trimGifs() {
    const gifs = this.el.list.querySelectorAll('img.chat-gif')
    for (let i = 0; i < gifs.length - MAX_GIFS; i++) gifs[i].replaceWith(gifs[i].alt)
  }

  prepend(older) {
    const known = new Set([...this.messages, ...this.queue, ...this.delayed.map((d) => d.msg)].map((m) => m.id))
    const fresh = older.filter((m) => !known.has(m.id))
    if (!fresh.length) return
    const frag = document.createDocumentFragment()
    const nodes = fresh.map((m) => this.renderMessage(m))
    let alt = !this.el.list.querySelector('.msg')?.classList.contains('alt')
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (alt) nodes[i].classList.add('alt')
      alt = !alt
    }
    for (const el of nodes) frag.appendChild(el)
    const sep = document.createElement('div')
    sep.className = 'msg-sep'
    sep.textContent = t('chat_history')
    frag.appendChild(sep)
    this.el.list.prepend(frag)
    this.messages.unshift(...fresh)
    this.redrawCard()
    if (this.stick) this.scrollToBottom()
  }

  mentionsMe(m) {
    if (m.isSelf || m.systemMsg) return false
    const me = this.client?.isKick ? null : this.o.session().login
    const words = this.o.prefs.highlightWords ?? []
    const watched = words.length ? watchedWords(words) : null
    return (
      m.tokens.some((tk) => {
        const v = String(tk.value ?? '')
          .toLowerCase()
          .replace(/^@/, '')
          .replace(/[.,!?:;]+$/, '')
        return me && (tk.kind === 'mention' || tk.kind === 'text') && v === me
      }) || Boolean(watched?.test(watchText(m.tokens)))
    )
  }

  renderMessage(m) {
    const div = document.createElement('div')
    if (m.notice === 'raid') {
      div.className = 'msg sys notice-raid'
      div.innerHTML =
        `${icon('users', 15)}<span>${esc(m.systemMsg || t('raid_incoming', { u: m.raiderName, n: m.viewers }))}</span>` +
        (m.raider
          ? `<button class="btn ghost xs" type="button" data-open-channel="${esc(m.raider)}">${esc(t('see_channel'))}</button>`
          : '')
      return div
    }
    if (m.systemMsg) {
      div.className = 'msg sys' + (m.notice === 'sub' ? ' notice-sub' : '') + (m.gift ? ' gift' : '') + (m.streak ? ' streak' : '')
      div.textContent = m.systemMsg
      return div
    }

    const me = this.client?.isKick ? null : this.o.session().login
    // not "announce": that class belongs to the site's banner
    div.className =
      'msg' +
      (m.announce ? ' msg-announce' : '') +
      (m.isHighlight && !(m.isHighlightedMsg && this.o.prefs.plainHighlights) ? ' hl' : '') +
      (m.isHighlightedMsg ? ' hl-msg' : '') +
      (m.streak ? ' streak' : '') +
      (m.isFirstMessage ? ' first' : '') +
      (this.mentionsMe(m) ? ' me' : '') +
      (m.isHistorical && this.mode === 'live' ? ' old' : '') +
      (m.isDeleted ? ' deleted' : '')
    div.dataset.id = m.id
    div.dataset.user = m.userName
    if (m.announce) div.style.setProperty('--announce', m.announce)

    let html = ''
    if (m.replyTo) {
      const parent = m.replyParentId ? ` data-parent="${esc(m.replyParentId)}"` : ''
      html += `<button class="msg-reply" type="button"${parent} title="${esc(t('reply_show_conversation'))}">${icon('reply', 12)}<span>${esc(t('reply_to', { u: m.replyTo }))}${m.replyBody ? ` : ${esc(m.replyBody)}` : ''}</span></button>`
    }
    const time = this.mode === 'vod' && m.offset !== null ? formatClock(m.offset) : timeLabel(m.timestamp, this.o.prefs.timeFormat)
    html += `<span class="msg-time">${esc(time)}</span>`
    m.badgeList ??= parseBadgeTag(m.badgeTag, this.badgeScope)
    for (const b of m.badgeList)
      html += `<img class="badge" src="${esc(b.url)}" alt="" title="${esc(b.title || b.set)}" data-badge="${esc(b.id)}" onerror="this.remove()">`
    html += `<button class="msg-name" type="button" style="color:${esc(m.color)}">${esc(m.displayName)}</button>`
    html += m.isAction ? ' ' : '<span class="msg-colon">: </span>'
    html += `<span class="msg-body"${m.isAction ? ` style="color:${esc(m.color)}"` : ''}>${this.renderTokens(m.tokens, me)}</span>`
    div.innerHTML = html
    return div
  }

  renderTokens(tokens, me) {
    const hidden = hiddenEmoteSet(this.o.prefs.hiddenEmotes)
    return tokens
      .map((tk) => {
        switch (tk.kind) {
          case 'emote':
            if (hidden.has(tk.emote.name)) return esc(tk.emote.name)
            return `<img class="emote" src="${esc(tk.emote.url)}" alt="${esc(tk.emote.name)}" title="${esc(tk.emote.name)}" data-emote-src="${esc(tk.emote.source ?? '')}" data-emote-id="${esc(tk.emote.id ?? '')}"${tk.emote.personal ? ' data-personal="1"' : ''} loading="lazy" decoding="async" onerror="this.replaceWith(this.alt)">`
          case 'mention': {
            const who = tk.value.replace(/[.,!?:;]+$/, '')
            if (!who) return esc(`@${tk.value}`)
            const self = me && who.toLowerCase() === me ? ' self' : ''
            return `<span class="mention${self}" data-user="${esc(who.toLowerCase())}">@${esc(who)}</span>${esc(tk.value.slice(who.length))}`
          }
          case 'gif':
            return `<img class="chat-gif" src="${esc(tk.url)}" alt="${esc(tk.value)}" title="${esc(tk.value)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.replaceWith(this.alt)">`
          case 'link': {
            const [, link, tail] = /^(.*?)([.,!?;:)\]}'"]*)$/.exec(tk.value)
            const href = /^https?:\/\//i.test(link) ? link : `https://${link}`
            const clip = clipSlugFrom(link)
            return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow"${clip ? ` data-clip-link="${esc(clip)}"` : ''}>${esc(link)}</a>${esc(tail)}`
          }
          default:
            return esc(tk.value)
        }
      })
      .join(' ')
  }

  moderate({ id, user }) {
    // messages only: @mentions carry `data-user` too
    const nodes = id
      ? this.el.list.querySelectorAll(`.msg[data-id="${CSS.escape(id)}"]`)
      : this.el.list.querySelectorAll(`.msg[data-user="${CSS.escape(user)}"]`)
    for (const n of nodes) {
      if (this.o.prefs.keepDeleted) n.classList.add('deleted')
      else n.remove()
    }
    const hit = [...this.past, ...this.messages].filter((m) => (id ? m.id === id : m.userName === user))
    for (const m of hit) m.isDeleted = true
    if (hit.length && (this.conv || hit.some((m) => m.userName === this.cardList()?.login))) this.redrawCard()
  }

  onScroll() {
    const l = this.el.list
    const atBottom = l.scrollHeight - l.scrollTop - l.clientHeight < 40
    if (atBottom && !this.stick) {
      this.stick = true
      this.pending = 0
      this.el.resume.hidden = true
    } else if (!atBottom && this.stick && !this.autoScrolling) {
      this.stick = false
      this.showResume()
    }
  }

  scrollToBottom(force = false) {
    const l = this.el.list
    this.autoScrolling = true
    l.scrollTop = l.scrollHeight
    requestAnimationFrame(() => {
      this.autoScrolling = false
    })
    if (force) {
      this.stick = true
      this.pending = 0
      this.el.resume.hidden = true
    }
  }

  showResume() {
    const span = $('span', this.el.resume)
    span.textContent = this.pending > 0 ? t('chat_new', { n: this.pending > 99 ? '99+' : this.pending }) : t('chat_paused')
    this.el.resume.hidden = false
  }

  refreshComposer(rescope = false) {
    if (this.mode !== 'live') {
      this.el.composer.hidden = true
      return
    }
    this.el.composer.hidden = false
    this.authFailed ||= rescope
    const s = this.o.session()
    const banned = Boolean(this.client?.readOnly)
    this.el.banned.hidden = !banned
    if (banned) {
      $('span', this.el.banned).textContent = t('chat_ban_banner')
      $('button', this.el.banned).textContent = t('chat_ban_retry')
      this.el.inputRow.hidden = true
      this.el.login.hidden = true
      return
    }
    const writable = s.canChat && !this.authFailed
    this.el.inputRow.hidden = !writable
    this.el.login.hidden = writable || Boolean(this.o.prefs.hideAccount && !s.login && !s.token)
    if (writable) {
      const ready = Boolean(this.client?.canSend)
      this.el.input.placeholder = t('chat_send_ph')
      this.el.input.disabled = !ready
      this.el.send.disabled = !ready
    } else {
      this.el.login.textContent = this.authFailed || s.needRescope ? t('chat_rescope') : t('chat_readonly')
    }
  }

  submit() {
    const text = this.el.input.value.trim()
    if (!text || !this.client?.send) return
    if (this.mode === 'live' && this.rules?.length && !rulesAccepted(this.channel, this.rules)) {
      this.showRules()
      return
    }
    if (this.client.send(text, this.replyTo)) {
      this.el.input.value = ''
      this.setReply(null)
      this.hideSuggestions()
      this.scrollToBottom(true)
    }
  }

  onKey(e) {
    // ime composition: enter picks a word, it doesn't send
    if (e.isComposing || e.keyCode === 229) return
    if (!this.el.suggest.hidden && this.suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const n = this.suggestions.length
        this.suggestIndex = (this.suggestIndex + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
        this.suggestPicked = true
        this.renderSuggestions()
        return
      }
      // enter sends, unless a suggestion was picked with the arrows
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && this.tabTakes()) {
        e.preventDefault()
        this.applySuggestion(this.suggestIndex)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && this.suggestPicked) {
        e.preventDefault()
        this.applySuggestion(this.suggestIndex)
        return
      }
      if (e.key === 'Escape') {
        this.hideSuggestions()
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      this.submit()
    }
  }

  currentWord() {
    const v = this.el.input.value
    const caret = this.el.input.selectionStart ?? v.length
    const start = v.lastIndexOf(' ', caret - 1) + 1
    return { word: v.slice(start, caret), start, end: caret }
  }

  updateSuggestions() {
    const { word } = this.currentWord()
    if (word.startsWith('@') && word.length >= 2) {
      const kw = word.slice(1).toLowerCase()
      const names = new Map()
      for (let i = this.messages.length - 1; i >= 0 && names.size < 40; i--) {
        const m = this.messages[i]
        if (m.userName && !names.has(m.userName)) names.set(m.userName, m)
      }
      for (const n of this.client?.present ?? []) if (!names.has(n)) names.set(n, null)
      this.suggestions = [...names.keys()]
        .filter((n) => n.startsWith(kw))
        .slice(0, 8)
        .map((n) => {
          const name = names.get(n)?.displayName || n
          const value = mentionName(n, name)
          return { kind: 'user', value: `@${value}`, label: value === name ? name : `${name} (${n})`, color: names.get(n)?.color }
        })
    } else if (word.length >= 2) {
      const hidden = hiddenEmoteSet(this.o.prefs.hiddenEmotes)
      this.suggestions = suggestEmotes(word, 8 + hidden.size, this.emoteScope)
        .filter((e) => !hidden.has(e.name))
        .slice(0, 8)
        .map((e) => ({ kind: 'emote', value: e.name, label: e.name, url: e.url }))
    } else {
      this.suggestions = []
    }
    this.suggestIndex = 0
    this.suggestPicked = false
    this.renderSuggestions()
  }

  tabTakes() {
    const s = this.suggestions[this.suggestIndex]
    if (!s) return false
    if (this.suggestPicked || s.kind !== 'emote') return true
    return s.value.toLowerCase().startsWith(this.currentWord().word.toLowerCase())
  }

  renderSuggestions() {
    if (!this.suggestions.length) return this.hideSuggestions()
    const key = this.tabTakes() ? '<kbd class="suggest-key" aria-hidden="true">Tab</kbd>' : ''
    this.el.suggest.innerHTML = this.suggestions
      .map(
        (s, i) => `
      <button type="button" class="suggest-item${i === this.suggestIndex ? ' active' : ''}" data-i="${i}" role="option">
        ${s.kind === 'emote' ? `<img src="${esc(s.url)}" alt="">` : `<span class="dot" style="background:${esc(s.color ?? '#bf94ff')}"></span>`}
        <span>${esc(s.label)}</span>${i === this.suggestIndex ? key : ''}
      </button>`,
      )
      .join('')
    this.el.suggest.hidden = false
  }

  hideSuggestions() {
    this.el.suggest.hidden = true
    this.suggestions = []
    this.suggestPicked = false
  }

  applySuggestion(i) {
    const s = this.suggestions[i]
    if (!s) return
    const { start, end } = this.currentWord()
    const v = this.el.input.value
    const next = `${v.slice(0, start)}${s.value} ${v.slice(end)}`
    this.el.input.value = next
    const caret = start + s.value.length + 1
    this.el.input.setSelectionRange(caret, caret)
    this.el.input.focus()
    this.hideSuggestions()
  }

  toggleBotCommands() {
    const box = $('.bot-cmds', this.root)
    if (!box.hidden) {
      box.hidden = true
      return
    }
    const channel = this.channel
    if (!channel) return
    this.cx?.closeRewards()
    this.el.users.hidden = true
    box.hidden = false
    box.innerHTML = `<div class="bot-cmds-head">${icon('botCommands', 16)}<b>${esc(t('bot_commands'))}</b>
        <button class="icon-btn xs" type="button" data-close>${icon('x', 16)}</button></div>`
    box.querySelector('[data-close]').onclick = () => {
      box.hidden = true
    }
    showBotCommands(box, channel, {
      alive: () => !box.hidden && this.channel === channel,
      onPick: (name, el) => {
        if (!this.el.composer.hidden && !this.el.inputRow.hidden && !this.el.input.disabled) {
          box.hidden = true
          this.insertText(name)
        } else copyBotCommand(name, el)
      },
    })
  }

  noteChatter(m) {
    if (this.mode !== 'live' || !m?.userName) return
    const login = String(m.userName).toLowerCase()
    const prev = this.chatters.get(login)
    this.chatters.set(login, {
      name: m.displayName || prev?.name || login,
      color: m.color || prev?.color || '',
      badges: m.badgeTag || prev?.badges || '',
      id: m.userId || prev?.id || '',
    })
    if (!prev && this.chatters.size > CHATTERS_MAX) this.chatters.delete(this.chatters.keys().next().value)
  }

  isModerator() {
    const c = this.client
    if (this.mode !== 'live' || !c?.canSend) return false
    return MOD_BADGE.test(c.me?.badges ?? '') || (c.o.login ?? '').toLowerCase() === this.channel
  }

  modReady() {
    return hasModScopes(this.o.session().scopes)
  }

  async modIds() {
    const moderator = this.o.session().userId
    const channel = this.channel
    let broadcaster = this.client?.o.channelId || this.modChannelId
    if (!broadcaster && channel) {
      broadcaster = await getUserId(channel)
      if (this.channel === channel) this.modChannelId = broadcaster
    }
    return broadcaster && moderator ? { broadcaster, moderator } : null
  }

  toggleUsers() {
    const box = this.el.users
    if (!box.hidden) {
      box.hidden = true
      return
    }
    if (this.mode !== 'live' || !this.channel) return
    $('.bot-cmds', this.root).hidden = true
    this.cx?.closeRewards()
    box.innerHTML = `<div class="bot-cmds-head">${icon('users', 16)}<b>${esc(t('chat_users'))}</b><span class="cu-count muted"></span>
        <button class="icon-btn xs" type="button" data-cu-refresh title="${esc(t('refresh'))}" aria-label="${esc(t('refresh'))}">${icon('refresh', 14)}</button>
        <button class="icon-btn xs" type="button" data-close aria-label="${esc(t('close'))}">${icon('x', 16)}</button></div>
      <input class="bot-cmds-filter cu-search" type="search" autocomplete="off" placeholder="${esc(t('cu_search_ph'))}">
      <div class="cu-note" hidden></div>
      <div class="bot-cmds-list cu-list"></div>`
    box.hidden = false
    this.loadUsers()
  }

  async loadUsers() {
    const seq = ++this.usersSeq
    const channel = this.channel
    this.helixUsers = null
    this.usersError = null
    this.usersLoading = this.isModerator() && this.modReady()
    this.renderUsers()
    if (!this.usersLoading) return
    const ids = await this.modIds()
    const [list, vips] = ids
      ? await Promise.all([getChatters(ids.broadcaster, ids.moderator), this.vips ?? getChannelVips(channel)])
      : [{ error: true, status: 0, message: '' }, this.vips ?? []]
    if (seq !== this.usersSeq || this.channel !== channel) return
    this.usersLoading = false
    this.vips = vips
    if (list.error) this.usersError = list
    else this.helixUsers = list
    this.renderUsers()
  }

  renderUsers() {
    const box = this.el.users
    const list = $('.cu-list', box)
    if (box.hidden || !list) return
    const num = (n) => {
      try {
        return new Intl.NumberFormat(lang()).format(n)
      } catch {
        return String(n)
      }
    }
    const channel = this.channel
    const kw = ($('.cu-search', box)?.value || '').trim().toLowerCase().replace(/^@/, '')
    const mod = this.isModerator()
    const ready = mod && this.modReady()
    const note = $('.cu-note', box)
    const err = this.usersError
    note.innerHTML =
      mod && !ready
        ? `<p class="small">${esc(t('cu_mod_hint'))}</p><button class="btn sm primary" type="button" data-mod-enable>${esc(t('cu_mod_enable'))}</button>`
        : err
          ? `<p class="small">${esc(this.modError(err))}</p><p class="muted small">${esc(t('cu_note'))}</p>`
          : !ready
            ? `<p class="muted small">${esc(t('cu_note'))}</p>`
            : ''
    note.hidden = !note.innerHTML
    const count = $('.cu-count', box)
    if (this.usersLoading) {
      count.textContent = ''
      list.innerHTML = `<p class="muted small">${esc(t('loading'))}</p>`
      return
    }
    const vips = new Set((this.vips ?? []).map((v) => v.login))
    const helix = this.helixUsers
    const people = helix
      ? helix.users.map((u) => ({ login: u.login, name: u.name, id: u.id, seen: this.chatters.get(u.login) }))
      : [...this.chatters].map(([login, c]) => ({ login, name: c.name, id: c.id, seen: c }))
    const groups = { broadcaster: [], mod: [], vip: [], viewer: [] }
    for (const p of people) {
      if (kw && !p.login.includes(kw) && !String(p.name).toLowerCase().includes(kw)) continue
      const badges = p.seen?.badges ?? ''
      const role =
        p.login === channel || /(^|,)broadcaster\//.test(badges)
          ? 'broadcaster'
          : /(^|,)(lead_moderator|moderator)\//.test(badges)
            ? 'mod'
            : vips.has(p.login) || /(^|,)vip\//.test(badges)
              ? 'vip'
              : 'viewer'
      groups[role].push(p)
    }
    count.textContent =
      helix && helix.users.length < helix.total
        ? t('cu_count_partial', { n: num(helix.users.length), t: num(helix.total) })
        : num(helix ? helix.total : people.length)
    const row = (p) => {
      const color = p.seen?.color ? ` style="color:${esc(p.seen.color)}"` : ''
      const login = String(p.name).toLowerCase() !== p.login ? ` <span class="muted">${esc(p.login)}</span>` : ''
      return `<button type="button" class="cu-row" data-cu="${esc(p.login)}" data-cu-id="${esc(p.id ?? '')}"><b${color}>${esc(p.name)}</b>${login}</button>`
    }
    const sections = [
      ['broadcaster', 'cu_broadcaster'],
      ['mod', 'cu_mods'],
      ['vip', 'cu_vips'],
      ['viewer', helix ? 'cu_viewers' : 'cu_chatters'],
    ]
      .filter(([k]) => groups[k].length)
      .map(([k, key]) => {
        const all = groups[k].sort((a, b) => a.login.localeCompare(b.login))
        const rest = all.length - USERS_SHOWN
        return `<section><h4>${esc(t(key))} <span class="muted">${num(all.length)}</span></h4>
          ${all.slice(0, USERS_SHOWN).map(row).join('')}
          ${rest > 0 ? `<p class="muted small">${esc(t('cu_more', { n: num(rest) }))}</p>` : ''}</section>`
      })
    list.innerHTML = sections.join('') || `<p class="muted small">${esc(t(kw ? 'no_result' : 'cu_empty'))}</p>`
  }

  onUsersClick(e) {
    if (e.target.closest('[data-close]')) {
      this.el.users.hidden = true
      return
    }
    if (e.target.closest('[data-cu-refresh]')) {
      this.loadUsers()
      return
    }
    if (e.target.closest('[data-mod-enable]')) {
      this.o.onLogin?.({ mod: true })
      return
    }
    const row = e.target.closest('[data-cu]')
    if (row) this.showCard(row.dataset.cu, null, { id: row.dataset.cuId })
  }

  modActions(login, msg) {
    if (!this.isModerator()) return ''
    if (login === (this.client?.o.login ?? '').toLowerCase() || login === this.channel) return ''
    if (!this.modReady()) {
      return `<div class="user-card-mod"><button class="btn sm ghost" type="button" data-act="mod-enable">${esc(t('cu_mod_enable'))}</button></div>`
    }
    const canDelete = msg && !msg.isSelf && !msg.isDeleted && !msg.systemMsg
    return `<div class="user-card-label">${esc(t('mod_title'))}</div>
      <div class="user-card-mod">
        ${canDelete ? `<button class="btn sm" type="button" data-act="mod-delete">${icon('trash', 14)} ${esc(t('mod_delete'))}</button>` : ''}
        ${TIMEOUTS.map((s) => `<button class="btn sm" type="button" data-act="mod-timeout" data-secs="${s}" title="${esc(t('mod_timeout_for', { d: secondsLabel(s) }))}">${icon('clock', 14)} ${esc(secondsLabel(s))}</button>`).join('')}
        <button class="btn sm danger" type="button" data-act="mod-ban">${esc(t('mod_ban'))}</button>
        <button class="btn sm ghost" type="button" data-act="mod-unban">${esc(t('mod_unban'))}</button>
      </div>`
  }

  async moderateUser(act, btn) {
    const card = this.el.card
    const login = card.dataset.login
    if (!login || !btn || btn.disabled) return
    if (act === 'mod-ban' && !btn.classList.contains('armed')) {
      btn.classList.add('armed')
      btn.textContent = t('mod_ban_confirm')
      setTimeout(() => {
        if (btn.isConnected) {
          btn.classList.remove('armed')
          btn.textContent = t('mod_ban')
        }
      }, 4000)
      return
    }
    btn.disabled = true
    const msgId = card.dataset.msg
    const name = this.chatters.get(login)?.name || login
    const ids = await this.modIds()
    let uid = card.dataset.uid
    if (!uid && act !== 'mod-delete') uid = (await getUserId(login)) ?? ''
    let r = { ok: false, status: 0, message: '' }
    let done = ''
    if (ids && act === 'mod-delete' && msgId) {
      r = await deleteChatMessage(ids.broadcaster, ids.moderator, msgId)
      done = t('mod_done_delete')
    } else if (ids && uid && act === 'mod-timeout') {
      const s = Number(btn.dataset.secs)
      r = await banUser(ids.broadcaster, ids.moderator, uid, s)
      done = t('mod_done_timeout', { u: name, d: secondsLabel(s) })
    } else if (ids && uid && act === 'mod-ban') {
      r = await banUser(ids.broadcaster, ids.moderator, uid)
      done = t('mod_done_ban', { u: name })
    } else if (ids && uid && act === 'mod-unban') {
      r = await unbanUser(ids.broadcaster, ids.moderator, uid)
      done = t('mod_done_unban', { u: name })
    }
    if (btn.isConnected) btn.disabled = false
    if (!r.ok) {
      toast(this.modError(r), 'error')
      return
    }
    toast(done)
    if (act === 'mod-delete') btn.remove()
    else if (act !== 'mod-unban' && card.dataset.login === login) this.hideCard()
  }

  modError(r) {
    if (r?.status === 401) return t('mod_err_scope')
    if (r?.status === 403) return t('mod_err_forbidden')
    if (r?.status === 429) return t('mod_err_rate')
    return t('mod_err_generic', { m: r?.message || (r?.status ? `HTTP ${r.status}` : '—') })
  }

  insertText(text) {
    const input = this.el.input
    const v = input.value
    const caret = input.selectionStart ?? v.length
    const before = v.slice(0, caret)
    const pad = before && !before.endsWith(' ') ? ' ' : ''
    input.value = `${before}${pad}${text} ${v.slice(caret)}`
    const pos = caret + pad.length + text.length + 1
    input.setSelectionRange(pos, pos)
    input.focus()
  }

  setReply(msg) {
    this.replyTo = msg
    this.el.replying.hidden = !msg
    if (msg) {
      $('span', this.el.replying).textContent = t('reply_to', { u: msg.displayName })
      this.el.input.focus()
    }
  }

  togglePicker() {
    if (this.el.picker.hidden) {
      this.el.picker.hidden = false
      this.el.emoteSearch.value = ''
      this.pickerTab = null
      this.renderPicker()
    } else this.hidePicker()
  }

  // emptied, or its animated emotes would stay in the page
  hidePicker() {
    this.el.picker.hidden = true
    this.el.grid.replaceChildren()
  }

  renderPicker() {
    const kw = this.el.emoteSearch.value.trim().toLowerCase()
    const { channel, global } = emoteCatalog(this.emoteScope)
    const hidden = hiddenEmoteSet(this.o.prefs.hiddenEmotes)
    const keep = (e) => !hidden.has(e.name) && (!kw || e.name.toLowerCase().includes(kw))
    const mine = ownEmoteGroups(this.client?.me?.emoteSets, this.client?.o?.channelId, this.channel)
      .map((g) => ({ ...g, emotes: g.emotes.filter(keep) }))
      .filter((g) => g.emotes.length)
    const chan = channel.filter(keep)
    const glob = global.filter(keep)
    const here = new Map()
    for (const e of [...mine.flatMap((g) => g.emotes), ...chan, ...glob]) if (!here.has(e.name)) here.set(e.name, e)
    const fav = (this.o.prefs.favoriteEmotes ?? []).map((n) => here.get(n)).filter(Boolean)
    const cells = (list) =>
      `<div class="emote-cells">${list
        .slice(0, 400)
        .map(
          (e) =>
            `<button type="button" data-emote="${esc(e.name)}" data-emote-src="${esc(e.source ?? '')}" data-emote-id="${esc(e.id ?? '')}" title="${esc(e.name)}"><img src="${esc(e.url)}" alt="${esc(e.name)}" loading="lazy" decoding="async"></button>`,
        )
        .join('')}</div>`
    const section = (title, list, avatar) =>
      list.length
        ? `
      <div class="emote-section">${avatar ? `<img src="${esc(avatar)}" alt="" loading="lazy" decoding="async">` : ''}${esc(title)}</div>
      ${cells(list)}`
        : ''
    if (kw) {
      const shown = new Set()
      const once = (list) =>
        list.filter((e) => {
          if (shown.has(e.name)) return false
          shown.add(e.name)
          return true
        })
      this.el.emoteTabs.hidden = true
      this.el.grid.innerHTML =
        section(t('emotes_fav'), once(fav)) +
        section(t('emotes_mine'), once(mine.flatMap((g) => g.emotes))) +
        section(t('emotes_channel'), once(chan)) +
        section(t('emotes_global'), once(glob))
      return
    }
    const tabs = [
      ['fav', 'emotes_fav', fav.length],
      ['mine', 'emotes_mine', mine.length],
      ['channel', 'emotes_channel', chan.length],
      ['global', 'emotes_global', glob.length],
    ].filter(([, , n]) => n > 0)
    const tab = (tabs.find(([id]) => id === (this.pickerTab ?? (fav.length ? 'fav' : 'channel'))) ?? tabs[0])?.[0]
    this.el.emoteTabs.hidden = tabs.length < 2
    this.el.emoteTabs.innerHTML = tabs
      .map(
        ([id, key]) =>
          `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === tab}" class="${id === tab ? 'active' : ''}">${esc(t(key))}</button>`,
      )
      .join('')
    const alone = tabs.length < 2
    if (tab === 'fav') this.el.grid.innerHTML = alone ? section(t('emotes_fav'), fav) : cells(fav)
    else if (tab === 'mine') this.el.grid.innerHTML = mine.map((g) => section(g.name, g.emotes, g.avatar)).join('')
    else if (tab === 'channel') this.el.grid.innerHTML = alone ? section(t('emotes_channel'), chan) : cells(chan)
    else if (tab === 'global') this.el.grid.innerHTML = alone ? section(t('emotes_global'), glob) : cells(glob)
    else this.el.grid.replaceChildren()
  }

  onListClick(e) {
    // not on the release of a long press, which just opened it
    const img = e.target.closest('img.emote, img.badge')
    if (img) return this.takePress(img) ? undefined : this.showInfo(img)
    const clip = e.target.closest('[data-clip-link]')
    if (clip && this.o.onOpenClip) {
      e.preventDefault()
      return this.o.onOpenClip(clip.dataset.clipLink)
    }
    const open = e.target.closest('[data-open-channel]')
    if (open) return this.o.onOpenChannel?.(open.dataset.openChannel)
    const mention = e.target.closest('.mention')
    if (mention) return this.showCard(mention.dataset.user, null)
    const reply = e.target.closest('.msg-reply')
    if (reply) return this.showConversation(reply)
    const row = e.target.closest('.msg:not(.sys)')
    if (!row || e.target.closest('a')) return
    const msg = this.findMessage(row.dataset.id)
    this.showCard(row.dataset.user, msg)
  }

  showConversation(reply) {
    const id = reply.closest('.msg')?.dataset.id
    const msg = id ? this.messages.find((m) => m.id === id) : null
    if (!msg) {
      reply.classList.toggle('open')
      return
    }
    this.conv = { rootId: msg.replyThreadId || msg.replyParentId || msg.id, ref: msg }
    this.renderConversation(true)
  }

  conversation() {
    const { rootId, ref } = this.conv
    const thread = this.messages
      .filter((m) => (m.id === rootId || m.replyThreadId === rootId || m.replyParentId === rootId) && !this.isFiltered(m))
      .sort((a, b) => a.timestamp - b.timestamp)
    let origin = null
    if (!thread.some((m) => m.id === rootId)) {
      const direct = thread.find((m) => m.replyParentId === rootId && m.replyTo)
      if (direct) origin = { name: direct.replyTo, body: direct.replyBody }
      else if (ref.replyTo && !thread.some((m) => m.id === ref.replyParentId)) origin = { name: ref.replyTo, body: ref.replyBody }
    }
    return { thread, origin }
  }

  renderConversation(first = false) {
    const card = this.el.card
    const old = card.hidden ? null : $('.conv-msgs', card)
    const atBottom = !first && old && old.scrollHeight - old.scrollTop - old.clientHeight < 24
    const keep = old?.scrollTop ?? 0
    const { thread, origin } = this.conversation()
    const refId = this.conv.ref.id
    card.dataset.login = ''
    card.dataset.msg = ''
    card.innerHTML = `
      <div class="user-card-head">
        <div class="user-card-id"><strong>${esc(t('conversation_title'))}</strong></div>
        <span class="muted">${thread.length + (origin ? 1 : 0)}</span>
        <button class="icon-btn sm" type="button" data-act="close">${icon('x', 18)}</button>
      </div>
      <div class="user-card-msgs conv-msgs">${
        origin
          ? `<div class="uc-msg conv-gone"><span class="muted">${esc(t('conversation_origin_gone'))}</span><b>${esc(origin.name)}</b>${origin.body ? ` : ${esc(origin.body)}` : ''}</div>`
          : ''
      }${thread.map((m) => `<div class="uc-msg conv-msg${m.id === refId ? ' on' : ''}${m.isDeleted ? ' deleted' : ''}" data-conv="${esc(m.id)}"><span class="msg-time">${esc(timeLabel(m.timestamp, this.o.prefs.timeFormat))}</span> <b style="color:${esc(m.color)}">${esc(m.displayName || m.userName)}</b> : ${this.renderTokens(m.tokens, null)}${copyButton(m)}</div>`).join('')}</div>`
    card.hidden = false
    const list = $('.conv-msgs', card)
    if (!first || !this.centerOn(list)) list.scrollTop = atBottom ? list.scrollHeight : keep
  }

  centerOn(list) {
    const on = $('.uc-msg.on', list)
    if (!on) return false
    const lb = list.getBoundingClientRect()
    const pb = on.getBoundingClientRect()
    list.scrollTop += pb.top - lb.top - (list.clientHeight - pb.height) / 2
    return true
  }

  messagesOf(login) {
    const all = [...this.past, ...this.messages].filter((m) => m.userName === login && m.tokens.length)
    return [...new Map(all.map((m) => [m.id, m])).values()].sort((a, b) => a.timestamp - b.timestamp)
  }

  cardRows(messages, onId) {
    return messages
      .map(
        (m) =>
          `<div class="uc-msg${m.id === onId ? ' on' : ''}${m.isDeleted ? ' deleted' : ''}"><span class="msg-time">${esc(this.mode === 'vod' && m.offset !== null ? formatClock(m.offset) : timeLabel(m.timestamp, this.o.prefs.timeFormat))}</span> ${this.renderTokens(m.tokens, null)}${copyButton(m)}</div>`,
      )
      .join('')
  }

  cardList() {
    const { card } = this.el
    return card.hidden || !card.dataset.login ? null : { login: card.dataset.login, list: $('.user-card-msgs', card) }
  }

  addToCard(batch) {
    const open = this.cardList()
    const theirs = open ? batch.filter((m) => m.userName === open.login && m.tokens.length) : []
    if (!theirs.length) return
    const { list } = open
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 24
    list.insertAdjacentHTML('beforeend', this.cardRows(theirs))
    if (atBottom) list.scrollTop = list.scrollHeight
  }

  findMessage(id) {
    return this.messages.find((m) => m.id === id) ?? this.past.find((m) => m.id === id)
  }

  redrawCard() {
    if (this.conv && !this.el.card.hidden) return this.renderConversation()
    const open = this.cardList()
    if (!open) return
    const { login, list } = open
    const fromBottom = list.scrollHeight - list.scrollTop
    list.innerHTML = this.cardRows(this.messagesOf(login), this.el.card.dataset.msg)
    list.scrollTop = list.scrollHeight - fromBottom
  }

  async loadPast() {
    const { client } = this
    if (this.mode !== 'live' || !client || this.pastOf === client || !this.o.prefs.loadHistory) return
    this.pastOf = client
    const recent = await client.readRecent(RECENT_MAX)
    if (this.client !== client) return
    if (!recent.length) {
      this.pastOf = null
      return
    }
    const known = new Set([...this.past, ...this.messages, ...this.queue, ...this.delayed.map((d) => d.msg)].map((m) => m.id))
    const older = recent.filter((m) => !known.has(m.id) && (this.o.prefs.keepDeleted || !m.isDeleted) && !this.isFiltered(m))
    this.past.unshift(...older)
    this.redrawCard()
  }

  isFiltered(m) {
    if (m.gift && this.o.prefs.hideGiftSubs) return true
    if (m.streak && this.o.prefs.hideWatchStreaks) return true
    if (m.isSelf || (m.userId === 'system' && !m.userName)) return false
    const p = this.o.prefs
    const login = String(m.userName || '').toLowerCase()
    if (login && !this.client?.isKick && p.blockedUsers?.includes(login)) return true
    if (p.hideBots && KNOWN_BOTS.has(login)) return true
    const text = m.tokens.map((tk) => tk.value ?? tk.emote?.name ?? '').join(' ')
    if (p.hideCommands && text.trimStart().startsWith('!')) return true
    if (p.mutedWords?.length) {
      const low = text.toLowerCase()
      if (p.mutedWords.some((w) => low.includes(w))) return true
    }
    return false
  }

  toggleBlocked(login) {
    const p = this.o.prefs
    const list = new Set(p.blockedUsers ?? [])
    const hide = !list.has(login)
    if (hide) list.add(login)
    else list.delete(login)
    p.blockedUsers = [...list].slice(-500)
    this.o.onPrefsChange?.()
    if (hide) {
      for (const n of this.el.list.querySelectorAll('.msg[data-user]')) if (n.dataset.user === login) n.remove()
      const theirs = (m) => m.userName === login
      this.delayed = this.delayed.filter((d) => !theirs(d.msg))
      this.queue = this.queue.filter((m) => !theirs(m))
      this.messages = this.messages.filter((m) => !theirs(m))
      this.past = this.past.filter((m) => !theirs(m))
    }
    return hide
  }

  async showCard(login, msg, extra = {}) {
    if (!login) return
    this.conv = null
    const theirs = this.messagesOf(login)
    const ref = msg ?? theirs[theirs.length - 1]
    const seen = this.chatters.get(login)
    const name = ref?.displayName ?? seen?.name ?? login
    const color = ref?.color || seen?.color || '#bf94ff'
    const canReply = this.mode === 'live' && this.client?.canSend
    const card = this.el.card
    card.dataset.login = login
    card.dataset.msg = msg?.id ?? ''
    card.dataset.uid = extra.id || msg?.userId || ref?.userId || seen?.id || ''
    card.innerHTML = `
      <div class="user-card-head">
        <img class="avatar" alt="" hidden>
        <div class="user-card-id">
          <strong style="color:${esc(color)}">${esc(name)}</strong>
          <span class="muted">@${esc(login)}</span>
        </div>
        <button class="icon-btn sm" type="button" data-act="close">${icon('x', 18)}</button>
      </div>
      <div class="user-card-actions">
        ${
          canReply
            ? `<button class="btn sm" type="button" data-act="mention">@ ${esc(t('mention'))}</button>
        ${msg && (!msg.isSelf || msg.confirmed) ? `<button class="btn sm" type="button" data-act="reply">${icon('reply', 14)} ${esc(t('reply'))}</button>` : ''}`
            : ''
        }
        <button class="btn sm ghost" type="button" data-act="block">${icon(this.o.prefs.blockedUsers?.includes(login) ? 'eye' : 'eyeOff', 14)} ${esc(t(this.o.prefs.blockedUsers?.includes(login) ? 'unhide_user' : 'hide_user'))}</button>
      </div>
      ${this.modActions(login, msg)}
      <div class="user-card-label">${esc(t('user_messages'))}</div>
      <div class="user-card-msgs">${this.cardRows(theirs, msg?.id)}</div>`
    card.hidden = false
    const list = $('.user-card-msgs', card)
    if (!this.centerOn(list)) list.scrollTop = list.scrollHeight
    this.loadPast()

    // on Kick, this username belongs to someone else on Twitch
    if (this.client?.isKick) return
    try {
      const d = await gql('query($l: String!) { user(login: $l) { id profileImageURL(width: 70) } }', { l: login })
      const url = d?.user?.profileImageURL
      const img = $('.avatar', card)
      if (card.dataset.login === login && !card.dataset.uid && d?.user?.id) card.dataset.uid = d.user.id
      if (url && card.dataset.login === login && img) {
        img.src = url
        img.hidden = false
      }
    } catch {}
  }

  onCardClick(e) {
    const img = e.target.closest('img.emote, img.badge')
    if (img) return this.takePress(img) ? undefined : this.showInfo(img)
    const copy = e.target.closest('[data-copy]')
    if (copy) return copyBotCommand(copy.dataset.copy, copy)
    const conv = e.target.closest('[data-conv]')
    if (conv && !e.target.closest('a')) {
      const mention = e.target.closest('.mention')
      if (mention) return this.showCard(mention.dataset.user, null)
      const m = this.messages.find((x) => x.id === conv.dataset.conv)
      if (m?.userName) return this.showCard(m.userName, m)
    }
    const act = e.target.closest('[data-act]')?.dataset.act
    if (!act) return
    const card = this.el.card
    if (act === 'close') return this.hideCard()
    if (act === 'mod-enable') return this.o.onLogin?.({ mod: true })
    if (act.startsWith('mod-')) return this.moderateUser(act, e.target.closest('[data-act]'))
    if (act === 'block') {
      const hidden = this.toggleBlocked(card.dataset.login)
      toast(t(hidden ? 'user_hidden' : 'user_unhidden', { u: card.dataset.login }))
      return this.hideCard()
    }
    if (act === 'mention') {
      const m = this.messages.find((x) => x.userName === card.dataset.login)
      this.insertText(`@${mentionName(card.dataset.login, m?.displayName)}`)
      this.hideCard()
    }
    if (act === 'reply') {
      const m = this.findMessage(card.dataset.msg)
      if (m) this.setReply(m)
      this.hideCard()
    }
  }

  hideCard() {
    this.conv = null
    this.el.card.hidden = true
  }
}

export { plainText }
