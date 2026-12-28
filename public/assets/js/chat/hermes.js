import { GQL_CLIENT_ID } from '../api.js'
import { uid } from '../util.js'

const URL_ = `wss://hermes.twitch.tv/v1?clientId=${GQL_CLIENT_ID}`

export class Hermes {
  /** @param {{ topics: string[], onEvent: (topic: string, data: any) => void }} o */
  constructor(o) {
    this.o = o
    this.closed = false
    this.retryDelay = 2000
    this.subs = new Map()
    this.connect(URL_)
  }

  connect(url) {
    if (this.closed) return
    let ws
    try {
      ws = new WebSocket(url)
    } catch {
      return this.retry()
    }
    this.ws = ws
    // reset, or the old socket's silence would make the watchdog cut a slow new connection
    this.lastSeen = Date.now()
    ws.onmessage = (ev) => {
      if (ws !== this.ws) return
      let msg
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      this.lastSeen = Date.now()
      if (msg.type === 'welcome') {
        this.retryDelay = 2000
        this.keepalive = (msg.welcome?.keepaliveSec ?? 15) * 1000
        this.recoveryUrl = msg.welcome?.recoveryUrl
        this.subscribeAll()
        this.watch()
      } else if (msg.type === 'notification') {
        const topic = this.subs.get(msg.notification?.subscription?.id)
        const raw = msg.notification?.pubsub
        if (!topic || typeof raw !== 'string') return
        let data
        try {
          data = JSON.parse(raw)
        } catch {
          return
        }
        try {
          this.o.onEvent(topic, data)
        } catch (e) {
          console.error(e)
        }
      } else if (msg.type === 'reconnect' && msg.reconnect?.url) {
        this.reopen(msg.reconnect.url)
      }
    }
    ws.onclose = () => {
      if (ws === this.ws) this.retry()
    }
  }

  subscribeAll() {
    this.subs.clear()
    for (const topic of this.o.topics) {
      const id = uid()
      this.subs.set(id, topic)
      this.ws.send(
        JSON.stringify({
          type: 'subscribe',
          id: uid(),
          subscribe: { id, type: 'pubsub', pubsub: { topic } },
          timestamp: new Date().toISOString(),
        }),
      )
    }
  }

  watch() {
    clearInterval(this.watchdog)
    this.watchdog = setInterval(() => {
      if (Date.now() - (this.lastSeen ?? 0) > this.keepalive * 2 + 5000) this.reopen(URL_)
    }, 5000)
  }

  reopen(url) {
    const old = this.ws
    this.ws = null
    try {
      old?.close()
    } catch {}
    this.connect(url)
  }

  retry() {
    if (this.closed) return
    clearInterval(this.watchdog)
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.connect(URL_), this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, 60_000)
  }

  stop() {
    this.closed = true
    clearInterval(this.watchdog)
    clearTimeout(this.retryTimer)
    const ws = this.ws
    this.ws = null
    try {
      ws?.close()
    } catch {}
  }
}
