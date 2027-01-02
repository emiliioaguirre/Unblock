// key names and formats are shared with the Worker's backup

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : JSON.parse(raw)
  } catch {
    return fallback
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {}
}

const WATCH_HALF_LIFE = 30 * 86_400_000
const WATCH_MAX = 300

export const DEFAULT_PREFS = {
  lang: null,
  topLang: null,
  homeList: false,
  followRail: true,
  followRailMini: false,
  localFollows: [],
  pinned: [],
  pinnedByViewers: true,
  followSort: 'viewers',
  timestamps: false,
  chatAltBg: null,
  fsChat: 'right-full',
  fsChatWidth: 0,
  fsChatHeight: 0,
  fsChatHide: false,
  chatOff: false,
  timeFormat: 'auto',
  keepDeleted: true,
  loadHistory: true,
  chatSize: 14,
  chatOpen: true,
  shareUsage: true,
  chatSync: true,
  multiChat: true,
  autoRaid: true,
  clickPause: true,
  theatreBar: false,
  lowLatency: true,
  channelPreview: true,
  bgDataSaver: false,
  bgAudioOnly: false,
  detailedLog: false,
  showRecent: true,
  showRecommendations: true,
  showTwitch: true,
  showKick: true,
  showYoutube: true,
  sidebarTime: true,
  miniPlayer: true,
  vodProgress: true,
  highlightWords: [],
  groupMessages: true,
  chatImages: false,
  hideBots: false,
  hideGiftSubs: false,
  hideWatchStreaks: false,
  plainHighlights: false,
  hideCommands: false,
  mutedWords: [],
  blockedUsers: [],
  hiddenEmotes: [],
  favoriteEmotes: [],
  volume: 1,
  muted: false,
  // same values as the iOS app's backup
  qualityPref: 'auto',
  higherQualities: false,
  audioCompressor: false,
  hideAccount: false,
  hiddenHeader: [],
  subAdFree: true,
  adBackup: true,
  vodSpeed: 1,
  hiddenChannels: [],
  hiddenCategories: [],
  hiddenTags: [],
  syncSettings: true,
  notifApp: null,
}

function readPrefs() {
  const saved = read('tu_prefs', {})
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
  if (typeof saved.quality === 'string') {
    if (saved.qualityPref === undefined) saved.qualityPref = qualityPrefOf(saved.quality)
    delete saved.quality
  }
  return saved
}

export function qualityPrefOf(name) {
  const s = String(name).toLowerCase()
  if (s === 'auto') return 'auto'
  if (s.includes('source') || s === 'chunked') return 'source'
  if (s.includes('audio')) return 'audio'
  const m = s.match(/(\d+)p/) || s.match(/\d+x(\d+)/)
  return m && Number(m[1]) > 0 ? String(Number(m[1])) : 'auto'
}

// the TV app has its own Twitch client, so its own token
const TOKEN_KEY = () => globalThis.TU_CONFIG?.tokenKey || 'twitch_token'

export const store = {
  // blocked storage throws, the site must still start
  get token() {
    try {
      return localStorage.getItem(TOKEN_KEY())
    } catch {
      return null
    }
  },
  set token(v) {
    try {
      if (v) localStorage.setItem(TOKEN_KEY(), v)
      else localStorage.removeItem(TOKEN_KEY())
    } catch {}
  },

  prefs: { ...DEFAULT_PREFS, ...readPrefs() },
  applyDefaults(defaults, validators) {
    const saved = readPrefs()
    for (const [k, valid] of Object.entries(validators)) {
      if (!Object.hasOwn(defaults, k) || Object.hasOwn(saved, k)) continue
      const v = valid(defaults[k])
      if (v !== undefined) this.prefs[k] = v
    }
  },
  onPrefsSaved: null,
  savePrefs() {
    write('tu_prefs', this.prefs)
    this.onPrefsSaved?.()
  },

  history: read('twitch_vod_history', []),
  saveHistory() {
    if (this.history.length) write('twitch_vod_history', this.history)
    else {
      try {
        localStorage.removeItem('twitch_vod_history')
      } catch {}
    }
  },

  hiddenTypes() {
    const out = new Set()
    if (this.prefs.vodProgress === false) out.add('vod')
    if (this.prefs.showRecent === false) out.add('channel')
    return out
  },

  // or another open tab would write its old settings back
  reloadFrom(key) {
    if (key === 'tu_prefs') {
      const fresh = { ...DEFAULT_PREFS, ...readPrefs() }
      for (const k of Object.keys(this.prefs)) if (!Object.hasOwn(fresh, k)) delete this.prefs[k]
      Object.assign(this.prefs, fresh)
      return true
    }
    if (key === 'twitch_vod_history') {
      const h = read('twitch_vod_history', [])
      this.history = Array.isArray(h) ? h : []
      return true
    }
    return false
  },

  addHistory(term, type, display, extra = {}) {
    if (this.hiddenTypes().has(type)) return
    const key = String(term).toLowerCase()
    this.history = this.history.filter((h) => String(h.term).toLowerCase() !== key)
    // the iOS app needs addedAt to read the history
    this.history.unshift({ term: String(term), type, display: display || String(term), ...extra, addedAt: Date.now() })
    if (this.history.length > 30) this.history.length = 30
    this.saveHistory()
  },

  removeHistory(term) {
    this.history = this.history.filter((h) => h.term !== term)
    this.saveHistory()
  },

  clearHistory(type) {
    this.history = this.history.filter((h) => h.type !== type)
    this.saveHistory()
  },

  forgetHidden() {
    const hidden = this.hiddenTypes()
    const removed = this.history.filter((h) => hidden.has(h.type))
    if (removed.length) {
      this.history = this.history.filter((h) => !hidden.has(h.type))
      this.saveHistory()
    }
    if (!hidden.has('vod')) return removed
    try {
      const keys = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k?.startsWith('vod_progress_')) keys.push(k)
      }
      for (const k of keys) localStorage.removeItem(k)
      localStorage.removeItem('tu_lengths')
    } catch {}
    return removed
  },

  getProgress(vodId) {
    if (this.prefs.vodProgress === false) return 0
    let v = NaN
    try {
      v = Number.parseFloat(localStorage.getItem(`vod_progress_${vodId}`))
    } catch {}
    return Number.isFinite(v) ? v : 0
  },
  setProgress(vodId, seconds) {
    if (this.prefs.vodProgress === false) return
    try {
      localStorage.setItem(`vod_progress_${vodId}`, String(seconds))
    } catch {}
  },
  forgetProgress(vodId) {
    try {
      localStorage.removeItem(`vod_progress_${vodId}`)
    } catch {}
  },
  getLength(vodId) {
    return read('tu_lengths', {})[vodId] ?? 0
  },
  setLength(vodId, seconds) {
    if (this.prefs.vodProgress === false) return
    const all = read('tu_lengths', {})
    if (all[vodId] === Math.round(seconds)) return
    all[vodId] = Math.round(seconds)
    write('tu_lengths', all)
  },

  watchScores() {
    const all = read('tu_watch_time', {})
    const now = Date.now()
    const out = {}
    if (!all || typeof all !== 'object' || Array.isArray(all)) return out
    for (const [login, v] of Object.entries(all)) {
      if (!Array.isArray(v) || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) continue
      out[login] = v[0] * 0.5 ** (Math.max(0, now - v[1]) / WATCH_HALF_LIFE)
    }
    return out
  },
  // read again before writing, another tab may have counted
  addWatchTime(login, seconds) {
    const l = String(login || '').toLowerCase()
    if (!/^[a-z0-9_]{1,25}$/.test(l) || !(seconds > 0)) return
    const scores = this.watchScores()
    scores[l] = (scores[l] ?? 0) + seconds
    const now = Date.now()
    const kept = Object.entries(scores)
      .filter(([, s]) => s >= 1)
      .sort((a, b) => b[1] - a[1])
      .slice(0, WATCH_MAX)
    write('tu_watch_time', Object.fromEntries(kept.map(([k, s]) => [k, [Math.round(s), now]])))
  },

  allProgress() {
    const out = {}
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k?.startsWith('vod_progress_')) {
          const v = Number.parseFloat(localStorage.getItem(k))
          if (Number.isFinite(v)) out[k.slice('vod_progress_'.length)] = v
        }
      }
    } catch {}
    return out
  },
}
