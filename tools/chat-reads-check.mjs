// node tools/chat-reads-check.mjs
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const storage = new Map()
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => {
    storage.set(k, String(v))
  },
  removeItem: (k) => {
    storage.delete(k)
  },
  key: (i) => [...storage.keys()][i] ?? null,
  get length() {
    return storage.size
  },
}
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {
    return true
  },
}
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

let calls = []
let held = null
const release = () => {
  const h = held
  held = null
  h?.forEach((go) => go())
}
globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  if (url === 'https://gql.twitch.tv/gql') {
    const { query, variables } = JSON.parse(init.body)
    calls.push({ url, query: query.replace(/\s+/g, ' '), variables })
    if (held) await new Promise((go) => held.push(go))
    if (query.includes('video(id: $id)'))
      return json({ data: { video: { id: variables.id, title: 'VOD', owner: { id: '1', login: 'chaine' } } } })
    if (query.includes('broadcastBadges'))
      return json({
        data: {
          user: {
            broadcastBadges: [{ setID: 'subscriber', version: '0', title: 'Abonné', imageURL: `https://example.test/${variables.l}.png` }],
          },
        },
      })
    if (query.includes('badges {')) return json({ data: { badges: [] } })
    return json({ data: null })
  }
  calls.push({ url })
  const id = /\/(?:twitch|room)\/([\w]+)$/.exec(url)?.[1]
  if (url.includes('betterttv.net') && id) return json({ channelEmotes: [{ id: `b${id}`, code: `Emote${id}` }], sharedEmotes: [] })
  if (url.includes('betterttv.net')) return json([])
  if (url.includes('frankerfacez.com')) return json({ sets: {} })
  if (url.includes('7tv.io')) return json({ emotes: [], emote_set: { emotes: [] } })
  return json({})
}

const api = await import('../public/assets/js/api.js')
const emotes = await import('../public/assets/js/chat/emotes.js')
const badges = await import('../public/assets/js/chat/badges.js')

beforeEach(() => {
  calls = []
  held = null
})

const gqlCalls = (part) => calls.filter((c) => c.query?.includes(part))
const urlCalls = (part) => calls.filter((c) => c.url.includes(part))

test('infos d’une VOD demandées en même temps (tuile et chat) : une seule requête', async () => {
  held = []
  const a = api.getVodMeta('2966548500')
  const b = api.getVodMeta('2966548500')
  const other = api.getVodMeta('111')
  await new Promise((go) => setTimeout(go, 0))
  release()
  const [ma, mb, mo] = await Promise.all([a, b, other])
  assert.equal(gqlCalls('video(id: $id)').length, 2, 'une par VOD')
  assert.equal(ma, mb, 'la même réponse')
  assert.equal(ma.id, '2966548500')
  assert.equal(mo.id, '111')
  await api.getVodMeta('2966548500')
  assert.equal(gqlCalls('video(id: $id)').length, 3)
})

test('emotes : une lecture par chaîne, gardée pour un chat rouvert', async () => {
  const chatA = {}
  const chatB = {}
  await Promise.all([emotes.loadChannelEmotes('10', 'chaine10', chatA), emotes.loadChannelEmotes('20', 'chaine20', chatB)])
  assert.equal(urlCalls('betterttv.net/3/cached/users/twitch/').length, 2)
  assert.equal(emotes.resolveEmote('Emote10', null, '10')?.id, 'b10')
  assert.equal(emotes.resolveEmote('Emote10', null, '20'), null)
  await emotes.loadChannelEmotes('20', 'chaine20', {})
  assert.equal(urlCalls('betterttv.net/3/cached/users/twitch/').length, 2)
  emotes.releaseChannelEmotes(chatA)
  await emotes.loadChannelEmotes('20', 'chaine20', chatB)
  await emotes.loadChannelEmotes('10', 'chaine10', chatA)
  assert.equal(urlCalls('betterttv.net/3/cached/users/twitch/').length, 2)
  assert.equal(emotes.resolveEmote('Emote10', null, '10')?.id, 'b10')
})

test('emotes : au plus 4 chaînes gardées sans chat, les plus anciennes oubliées', async () => {
  const chat = {}
  for (const id of ['31', '32', '33', '34', '35', '36']) await emotes.loadChannelEmotes(id, `c${id}`, chat)
  calls = []
  for (const id of ['35', '34', '33', '32']) {
    await emotes.loadChannelEmotes(id, `c${id}`, chat)
  }
  assert.equal(urlCalls('betterttv.net/3/cached/users/twitch/').length, 0)
  await emotes.loadChannelEmotes('31', 'c31', chat)
  assert.equal(urlCalls('betterttv.net/3/cached/users/twitch/').length, 1)
  await emotes.loadChannelEmotes(null, 'inconnue', chat)
  assert.equal(emotes.resolveEmote('Emote31'), null)
})

test('badges : une lecture par chaîne, gardée pour un chat rouvert', async () => {
  const chatA = {}
  const chatB = {}
  await Promise.all([badges.loadGlobalBadges(), badges.loadGlobalBadges()])
  assert.equal(gqlCalls('query { badges {').length, 1, 'globaux : une requête pour deux chats')
  await Promise.all([badges.loadChannelBadges('chaine10', chatA), badges.loadChannelBadges('chaine20', chatB)])
  assert.equal(gqlCalls('broadcastBadges').length, 2)
  assert.equal(badges.resolveBadge('subscriber', '0', 'chaine10'), 'https://example.test/chaine10.png')
  assert.equal(badges.resolveBadge('subscriber', '0', 'chaine20'), 'https://example.test/chaine20.png')
  badges.releaseChannelBadges(chatA)
  await badges.loadChannelBadges('chaine20', chatB)
  await badges.loadChannelBadges('chaine10', chatA)
  assert.equal(gqlCalls('broadcastBadges').length, 2, 'rouvert sans relecture')
  await badges.loadChannelBadges(null, chatA)
  assert.equal(badges.resolveBadge('subscriber', '0'), '')
})
