import { gqlRaw } from '../api.js'
import { fromVodComment } from './message.js'
import { loadChannelBadges, loadGlobalBadges, releaseChannelBadges } from './badges.js'
import { loadChannelEmotes, loadGlobalEmotes, releaseChannelEmotes } from './emotes.js'

const QUERY = `query($id: ID!, $o: Int!) {
  video(id: $id) {
    comments(contentOffsetSeconds: $o) {
      edges { node {
        id contentOffsetSeconds createdAt
        commenter { login displayName }
        message { fragments { text emote { emoteID } } userColor userBadges { setID version } }
      } }
      pageInfo { hasNextPage }
    }
  }
}`

const LOOKAHEAD = 25
const SEEK_THRESHOLD = 12
const CONTEXT = 40
const CONTEXT_SECONDS = 30
const START_WAIT = 3500

export class VodChat {
  constructor(o) {
    this.o = o
    this.buffer = []
    this.known = new Set()
    this.shownUntil = -1
    this.cursor = 0
    this.fetchedUntil = -1
    this.hasMore = true
    this.fetching = false
    this.lastT = null
    this.generation = 0
    this.closed = false
    this.catchUp = null
    this.retryDelay = 0
  }

  async start(startAt = 0) {
    const gen = ++this.generation
    // on resume, the video often reports 0 s before jumping to the saved position
    this.awaitingStart = startAt > 1
    let waited
    await Promise.race([
      Promise.all([
        loadGlobalBadges(),
        loadChannelBadges(this.o.channelLogin, this),
        loadGlobalEmotes(),
        loadChannelEmotes(this.o.channelId, this.o.channelLogin, this),
      ]),
      new Promise((resolve) => {
        waited = setTimeout(resolve, START_WAIT)
      }),
    ])
    clearTimeout(waited)
    if (gen !== this.generation || this.closed) return
    this.ready = true
    this.emit('status', 'connected')
    this.reset(this.lastT ?? startAt)
  }

  stop() {
    this.closed = true
    this.generation += 1
    releaseChannelEmotes(this)
    releaseChannelBadges(this)
  }

  tick(t) {
    if (this.closed || !Number.isFinite(t)) return
    if (this.awaitingStart) {
      if (t < 1) return
      this.awaitingStart = false
    }
    if (!this.ready) {
      this.lastT = t
      return
    }
    if (this.lastT !== null && (t < this.lastT - 2 || t - this.lastT > SEEK_THRESHOLD)) {
      this.reset(t)
      return
    }
    this.lastT = t
    if (!this.catchUp) this.flush(t)
    if (this.hasMore && !this.fetching && t + LOOKAHEAD > this.fetchedUntil) {
      this.fetch(Math.floor(this.fetchedUntil < 0 ? t : this.fetchedUntil))
    }
  }

  reset(t) {
    this.generation += 1
    this.buffer = []
    this.known.clear()
    this.cursor = 0
    this.shownUntil = -1
    this.fetchedUntil = -1
    this.hasMore = true
    this.fetching = false
    this.lastT = t
    this.catchUp = { back: false }
    this.emit('clear')
    this.fetch(Math.max(0, Math.floor(t)))
  }

  // Twitch refuses cursor paging (integrity check), so pages are read by position
  async fetch(offset, back = false) {
    const gen = this.generation
    this.fetching = true
    let comments
    try {
      const res = await gqlRaw(QUERY, { id: this.o.videoId, o: offset })
      // Twitch errors come with http 200 and null fields: not the end of the chat
      const video = res?.data?.video
      comments = video === null && !res?.errors?.length ? { edges: [] } : video?.comments
      if (!Array.isArray(comments?.edges)) throw new Error('Commentaires absents')
    } catch {
      if (gen !== this.generation || this.closed) return
      if (back) {
        this.fetching = false
        this.endCatchUp()
        return
      }
      this.retryDelay = Math.min(Math.max(this.retryDelay * 2, 3000), 60_000)
      setTimeout(() => {
        if (gen === this.generation) this.fetching = false
      }, this.retryDelay)
      return
    }
    if (gen !== this.generation || this.closed) return
    this.fetching = false
    this.retryDelay = 0

    let added = 0
    let maxOffset = this.fetchedUntil
    let pageStart = Infinity
    for (const e of comments.edges) {
      const node = e?.node
      if (!node?.id) continue
      pageStart = Math.min(pageStart, Number(node.contentOffsetSeconds) || 0)
      if (this.known.has(node.id)) continue
      this.known.add(node.id)
      const msg = fromVodComment(node, this.o.channelId ?? null)
      maxOffset = Math.max(maxOffset, msg.offset)
      this.buffer.push(msg)
      added++
    }
    if (added) this.buffer.sort((a, b) => a.offset - b.offset)

    if (!back) {
      // one second only: a longer jump loses messages in a busy chat
      this.fetchedUntil = added ? maxOffset : Math.max(this.fetchedUntil, offset) + 1
      this.hasMore = Boolean(comments.pageInfo?.hasNextPage) || added > 0
    }

    if (this.catchUp) {
      const t = this.lastT ?? 0
      const before = this.buffer.filter((m) => m.offset <= t).length
      if (
        !this.catchUp.back &&
        before < CONTEXT &&
        Number.isFinite(pageStart) &&
        pageStart > 0 &&
        pageStart > Math.floor(t) - CONTEXT_SECONDS
      ) {
        this.catchUp.back = true
        this.fetch(pageStart - 1, true)
        return
      }
      this.endCatchUp()
      return
    }
    this.flush(this.lastT ?? 0)
  }

  endCatchUp() {
    const t = this.lastT ?? 0
    this.catchUp = null
    this.cursor = Math.max(0, this.buffer.filter((m) => m.offset <= t).length - CONTEXT)
    if (!this.buffer.length) this.emit('empty')
    this.flush(t)
  }

  flush(t) {
    const batch = []
    while (this.cursor < this.buffer.length && this.buffer[this.cursor].offset <= t) {
      batch.push(this.buffer[this.cursor])
      this.cursor++
    }
    if (batch.length) this.emit('batch', batch)
    if (this.cursor > 1000) {
      this.buffer.splice(0, this.cursor - 200)
      this.cursor = 200
    }
    // rebuilt, not emptied: the next page overlaps this one
    if (this.known.size > 20000) this.known = new Set(this.buffer.map((m) => m.id))
  }

  emit(type, payload) {
    this.o.onEvent(type, payload)
  }
}
