import { parseIRC, prefixNick, ircText, unescapeTag } from './irc.js'
import { fromIRC, noticeMessages, systemMessage, selfMessage } from './message.js'
import { loadChannelBadges, loadGlobalBadges, releaseChannelBadges } from './badges.js'
import { joinBttvLive, leaveBttvLive, loadChannelEmotes, loadGlobalEmotes, loadOwnEmotes, releaseChannelEmotes } from './emotes.js'
import { isDetailed, trace } from '../journal.js'

const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443'
// Twitch reads ".ban" like "/ban", but ".." isn't a command
const COMMAND = /^(?:\/|\.(?!\.))(?!me\s)/i
const START_WAIT = 3500

const REJECTIONS = {
  msg_followersonly: 'chat_rej_followers',
  msg_followersonly_zero: 'chat_rej_followers',
  msg_followersonly_followed: 'chat_rej_followers_time',
  msg_subsonly: 'chat_rej_subs',
  msg_emoteonly: 'chat_rej_emotes',
  msg_slowmode: 'chat_rej_slow',
  msg_r9k: 'chat_rej_unique',
  msg_duplicate: 'chat_rej_duplicate',
  msg_verified_email: 'chat_rej_verified',
  msg_requires_verified_phone_number: 'chat_rej_verified',
  msg_timedout: 'chat_rej_timeout',
  msg_rejected: 'chat_rej_automod',
  msg_rejected_mandatory: 'chat_rej_automod',
  msg_ratelimit: 'chat_rej_ratelimit',
  msg_channel_suspended: 'chat_rej_suspended',
  msg_suspended: 'chat_rej_suspended',
}
const CAPS = 'twitch.tv/tags twitch.tv/commands twitch.tv/membership'
const PRESENT_MAX = 5000
function notePresent(set, name) {
  if (!name) return
  set.delete(name)
  if (set.size >= PRESENT_MAX) set.delete(set.values().next().value)
  set.add(name)
}

const READ_ONLY = new Set()
const readOnlyKey = (login, channel) => `${String(login).toLowerCase()}#${String(channel).toLowerCase()}`
const REJOIN_GAP = 5000

export class LiveChat {
  constructor(o) {
    this.o = o
    this.ws = null
    this.pingTimer = null
    this.retryTimer = null
    this.retryDelay = 2000
    this.generation = 0
    this.closed = false
    this.connected = false
    this.canSend = false
    this.present = new Set()
    this.me = {}
    this.modes = {}
    // Twitch answers each message in order: USERSTATE if accepted, NOTICE if refused
    this.pendingSelf = []
    this.joined = false
    this.readOnly = Boolean(o.token && o.login) && READ_ONLY.has(readOnlyKey(o.login, o.channel))
    this.lastRejoin = 0
    this.rejoinTimer = null
    this.scope = o.channelId ?? null
  }

  async start() {
    this.closed = false
    const gen = ++this.generation
    let waited
    const assets = Promise.all([
      loadGlobalBadges(),
      loadChannelBadges(this.o.channel, this),
      loadGlobalEmotes(),
      loadChannelEmotes(this.o.channelId, this.o.channel, this),
    ])
    await Promise.race([
      assets,
      new Promise((resolve) => {
        waited = setTimeout(resolve, START_WAIT)
      }),
    ])
    clearTimeout(waited)
    if (gen !== this.generation) return
    assets.then(
      () => {
        if (gen === this.generation) this.emit('emotes')
      },
      () => {},
    )
    joinBttvLive(this.o.channelId, this)
    if (this.o.loadRecent) this.loadRecent(gen)
    if (!this.ws) this.connect(gen)
  }

  connect(gen = this.generation) {
    if (this.closed || gen !== this.generation) return
    // one socket at a time: an old one left open would later reconnect twice
    const old = this.ws
    if (old && old.readyState <= WebSocket.OPEN) {
      old.onopen = old.onmessage = old.onclose = null
      try {
        old.close()
      } catch {}
    }
    this.emit('status', 'connecting')
    for (const p of this.pendingSelf) p.orphan = true
    this.joined = false
    let ws
    try {
      ws = new WebSocket(IRC_URL)
    } catch {
      this.scheduleRetry(gen)
      return
    }
    this.ws = ws

    ws.onopen = () => {
      if (gen !== this.generation) return ws.close()
      ws.send(`CAP REQ :${CAPS}`)
      const { token, login } = this.o
      if (token && login && !this.readOnly) {
        ws.send(`PASS oauth:${token}`)
        ws.send(`NICK ${login.toLowerCase()}`)
      } else {
        ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 89999)}`)
      }
      ws.send(`JOIN #${this.o.channel}`)
    }

    ws.onmessage = (ev) => {
      if (gen !== this.generation) return
      ws.lastSeen = Date.now()
      for (const line of String(ev.data).split('\r\n')) {
        // reopened mid-frame: the rest belongs to the closed socket
        if (this.ws !== ws) break
        if (line) this.handle(line)
      }
    }

    ws.onclose = () => {
      if (gen !== this.generation) return
      this.connected = false
      this.canSend = false
      this.emit('status', 'disconnected')
      this.scheduleRetry(gen)
    }

    clearInterval(this.pingTimer)
    this.pingTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (ws.pinged && (ws.lastSeen ?? 0) < ws.pinged) return ws.close()
      ws.pinged = Date.now()
      ws.send('PING :tmi.twitch.tv')
    }, 120_000)
  }

  scheduleRetry(gen) {
    if (this.closed) return
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.connect(gen), this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, 30_000)
  }

  reopen() {
    const old = this.ws
    if (old) {
      old.onopen = old.onmessage = old.onclose = null
      try {
        old.close()
      } catch {}
    }
    this.ws = null
    this.connected = false
    this.canSend = false
    clearTimeout(this.retryTimer)
    clearTimeout(this.rejoinTimer)
    this.connect(this.generation)
  }

  enterReadOnly() {
    if (this.readOnly) return
    this.readOnly = true
    READ_ONLY.add(readOnlyKey(this.o.login, this.o.channel))
    this.canSend = false
    clearTimeout(this.rejoinTimer)
    const now = Date.now()
    const ids = this.pendingSelf.filter((p) => now - p.at <= 20_000).map((p) => p.id)
    this.pendingSelf = []
    this.emit('readonly', { ids })
    this.reopen()
  }

  retryWithAccount() {
    if (!this.readOnly) return
    READ_ONLY.delete(readOnlyKey(this.o.login, this.o.channel))
    this.readOnly = false
    this.emit('readonly-off')
    this.reopen()
  }

  // a PART or CLEARCHAT isn't always a ban: rejoin and let Twitch's answer decide
  rejoin() {
    const wait = REJOIN_GAP - (Date.now() - this.lastRejoin)
    if (wait > 0) {
      clearTimeout(this.rejoinTimer)
      this.rejoinTimer = setTimeout(() => this.rejoin(), wait)
      return
    }
    this.lastRejoin = Date.now()
    this.reopen()
  }

  isSelf(who) {
    const { token, login } = this.o
    return Boolean(token && login && !this.readOnly && who && who.toLowerCase() === login.toLowerCase())
  }

  stop() {
    this.closed = true
    this.generation += 1
    leaveBttvLive(this)
    releaseChannelEmotes(this)
    releaseChannelBadges(this)
    clearInterval(this.pingTimer)
    clearTimeout(this.retryTimer)
    clearTimeout(this.rejoinTimer)
    this.ws?.close()
    this.ws = null
    this.connected = false
    this.canSend = false
    this.present.clear()
  }

  send(text, parent) {
    const body = String(text).trim()
    if (!body || !this.canSend || this.ws?.readyState !== WebSocket.OPEN) return false
    // comes from irc tags: a line break in it would inject another command
    let replyParentId = parent?.id ?? null
    if (replyParentId && !/^[0-9a-f-]{36}$/i.test(replyParentId)) replyParentId = null
    const prefix = replyParentId ? `@reply-parent-msg-id=${replyParentId} ` : ''
    this.ws.send(`${prefix}PRIVMSG #${this.o.channel} :${body}`)
    const msg = selfMessage(body, { ...this.me, login: this.o.login ?? '' }, replyParentId ? parent : null, this.scope)
    this.pendingSelf.push({ id: msg.id, at: Date.now(), command: COMMAND.test(body) })
    this.emit('add', msg)
    return true
  }

  nextSelf(command) {
    const now = Date.now()
    this.pendingSelf = this.pendingSelf.filter((p) => now - p.at <= 20_000)
    return this.pendingSelf.find((p) => !p.orphan && p.command === command) ?? null
  }

  takeSelf(command) {
    const p = this.nextSelf(command)
    if (p) this.pendingSelf.splice(this.pendingSelf.indexOf(p), 1)
    return p?.id ?? null
  }

  noteUser(tags) {
    const me = this.me
    if (tags['display-name']) me.displayName = unescapeTag(tags['display-name'])
    if (tags.color != null) me.color = tags.color || null
    if (tags.badges != null) me.badges = tags.badges
    if (tags['user-id']) me.userId = tags['user-id']
    if (tags['emote-sets'] && this.o.token && this.o.login && !this.readOnly) {
      const first = !me.emoteSets
      me.emoteSets = tags['emote-sets'].split(',').filter(Boolean)
      const gen = this.generation
      loadOwnEmotes(me.emoteSets).then((fresh) => {
        if ((fresh || first) && gen === this.generation && !this.closed) this.emit('ownemotes')
      })
    }
  }

  applyModes(tags) {
    const m = this.modes
    if (tags['followers-only'] != null) {
      const n = Number(tags['followers-only'])
      m.followers = n < 0 ? null : n
    }
    if (tags['subs-only'] != null) m.subs = tags['subs-only'] === '1'
    if (tags['emote-only'] != null) m.emotes = tags['emote-only'] === '1'
    if (tags.slow != null) m.slow = Number(tags.slow) || 0
    if (tags.r9k != null) m.unique = tags.r9k === '1'
    this.emit('modes', { ...m })
  }

  handle(line) {
    const irc = parseIRC(line)
    if (!irc) return

    switch (irc.command) {
      case '001':
        this.connected = true
        this.retryDelay = 2000
        break
      case 'ROOMSTATE':
        // the real sign we're in: a banned account gets GLOBALUSERSTATE before the refusal
        this.joined = true
        this.emit('status', 'connected')
        this.applyModes(irc.tags)
        break
      case 'GLOBALUSERSTATE':
        this.noteUser(irc.tags)
        this.canSend = Boolean(this.o.token) && !this.readOnly
        break
      case 'USERSTATE': {
        this.noteUser(irc.tags)
        if (!this.joined) break
        const local = this.takeSelf(false)
        if (local && irc.tags.id) this.emit('confirmed', { local, id: irc.tags.id })
        break
      }
      case 'PING':
        this.ws?.send('PONG :tmi.twitch.tv')
        break
      case 'RECONNECT':
        this.ws?.close()
        break
      case 'PRIVMSG': {
        const msg = fromIRC(irc, false, this.scope)
        if (msg) {
          this.noteTraffic()
          this.emit('add', msg)
        }
        break
      }
      case 'USERNOTICE': {
        for (const m of noticeMessages(irc, false, this.scope)) this.emit('add', m)
        break
      }
      case 'NOTICE': {
        const text = ircText(irc)
        if (/authentication failed|improperly formatted auth/i.test(text ?? '')) {
          this.o.token = null
          this.o.login = null
          this.canSend = false
          this.emit('status', 'auth-failed')
          this.ws?.close()
          return
        }
        const msgId = irc.tags['msg-id'] || ''
        if (msgId === 'msg_banned' && this.o.token && this.o.login && !this.readOnly) {
          this.enterReadOnly()
          break
        }
        const key = REJECTIONS[msgId] || (msgId.startsWith('msg_') ? 'chat_rej_generic' : null)
        if (key) {
          this.emit('rejected', { key, text: text ?? '', id: this.takeSelf(false) ?? this.takeSelf(true) })
          break
        }
        if (msgId) this.takeSelf(true)
        if (text) this.emit('add', systemMessage(text))
        break
      }
      case '353': {
        // the list is the last parameter: params[1] is "="
        const names = irc.params.length >= 4 ? irc.params[irc.params.length - 1] : null
        if (names) for (const n of names.split(' ')) notePresent(this.present, n.toLowerCase())
        break
      }
      case 'JOIN': {
        const who = irc.tags.login ?? prefixNick(irc)
        if (who) notePresent(this.present, who)
        break
      }
      case 'PART': {
        const who = irc.tags.login ?? prefixNick(irc)
        if (this.isSelf(who)) {
          this.rejoin()
          break
        }
        if (who) this.present.delete(who)
        break
      }
      case 'CLEARMSG': {
        const target = irc.tags['target-msg-id']
        if (target) this.emit('moderate', { id: target })
        break
      }
      case 'CLEARCHAT': {
        const target = irc.params[irc.params.length - 1]
        if (target && !target.startsWith('#')) {
          this.emit('moderate', { user: target.toLowerCase() })
          if (this.isSelf(target)) {
            const duration = irc.tags['ban-duration']
            if (duration == null || duration === '') this.rejoin()
            else if (Number(duration) > 0) this.emit('timeout', { seconds: Number(duration) })
          }
        } else this.emit('modclear')
        break
      }
    }
  }

  async loadRecent(gen) {
    const older = await this.readRecent(80)
    if (gen === this.generation && older.length) this.emit('prepend', older)
  }

  async readRecent(limit) {
    const older = []
    try {
      const res = await fetch(`https://recent-messages.robotty.de/api/v2/recent-messages/${this.o.channel}?limit=${limit}`)
      if (!res.ok) return older
      const json = await res.json()
      if (!Array.isArray(json?.messages)) return older
      for (const line of json.messages) {
        const irc = typeof line === 'string' ? parseIRC(line) : null
        if (!irc) continue
        if (irc.command === 'PRIVMSG') {
          const msg = fromIRC(irc, true, this.scope)
          if (msg) older.push(irc.tags['rm-deleted'] === '1' ? { ...msg, isDeleted: true } : msg)
        } else if (irc.command === 'USERNOTICE') {
          older.push(...noticeMessages(irc, true, this.scope))
        } else if (irc.command === 'CLEARCHAT') {
          const target = irc.params[irc.params.length - 1]?.toLowerCase()
          if (target && !target.startsWith('#')) {
            for (const m of older) if (m.userName === target) m.isDeleted = true
          } else if (older.length) {
            for (const m of older) m.isDeleted = true
            const ms = Number(irc.tags['tmi-sent-ts'])
            older.push(systemMessage('', { notice: 'clear', isHistorical: true, ...(ms > 0 ? { timestamp: ms } : {}) }))
          }
        } else if (irc.command === 'CLEARMSG') {
          const id = irc.tags['target-msg-id']
          for (const m of older) if (m.id === id) m.isDeleted = true
        }
      }
    } catch {}
    return older
  }

  noteTraffic() {
    if (!isDetailed()) return
    const now = Date.now()
    if (!this.trafficSince) {
      this.trafficSince = now
      this.trafficCount = 0
    }
    this.trafficCount++
    const elapsed = now - this.trafficSince
    if (elapsed < 60_000) return
    trace('chat', 'Débit du chat', `#${this.o.channel} · ${Math.round((this.trafficCount * 60_000) / elapsed)} messages/min`)
    this.trafficSince = now
    this.trafficCount = 0
  }

  emit(type, payload) {
    this.o.onEvent(type, payload)
  }
}
